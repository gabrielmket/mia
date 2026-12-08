/**
 * IMPORTAR CONTATOS — a lista de pessoas de outro CRM.
 *
 * ── De onde vem cada regra ────────────────────────────────────────────────
 *
 * A plataforma já importa contatos por planilha (`POST /api/v1/contacts/import`),
 * e esta ferramenta usa as MESMAS peças que ela, para não existir uma segunda
 * régua do que é um contato:
 *
 *  - o TELEFONE passa por `normalizePhoneBR` (`lib/webhooks/inbound.ts`), a
 *    regra da casa: 10 ou 11 dígitos são DDD + número e ganham +55; celular
 *    brasileiro é guardado sempre COM o nono dígito;
 *  - a BUSCA do contato existente usa `phoneLookupVariants`
 *    (`lib/channels/phone-variants.ts`): o mesmo número com e sem o nono dígito
 *    é a mesma pessoa, e é essa a função que a ingestão do WhatsApp usa;
 *  - o que é um contato VÁLIDO é o `contactCreateSchema`, o schema do cadastro
 *    pela tela;
 *  - o insert é linha a linha, porque `contacts` tem índices únicos parciais e
 *    um insert em lote viraria tudo ou nada.
 *
 * ── No que ela difere da planilha, e por quê ──────────────────────────────
 *
 *  1. Quem já existe é ATUALIZADO, não pulado. Uma migração traz o que o CRM
 *     antigo sabia sobre quem já falou com o cliente pelo WhatsApp.
 *  2. Ela NÃO emite `contact.created` nem `contact.tag_added`. A planilha emite
 *     o primeiro, e a edição pela tela emite o segundo, que é gatilho de
 *     automação: uma regra "quando ganhar a etiqueta X, enviar mensagem"
 *     dispararia para a base inteira. Sem evento não há consumidor: nem os de
 *     hoje, nem os que nascerem depois.
 *  3. Ela não abre conversa. O cadastro pela tela abre uma (`ensureConversation`)
 *     para o atendente já poder escrever; numa migração isso encheria a caixa
 *     de entrada de conversas vazias.
 *
 * ── Opt-out ───────────────────────────────────────────────────────────────
 *
 * Quem veio marcado como opt-out entra BLOQUEADO (`contacts.is_blocked`), que é
 * o veto que todo envio do produto respeita. E a importação só bloqueia: quem
 * já está bloqueado na base continua bloqueado, mesmo que a lista diga o
 * contrário. Quem pediu para sair não é "reativado" por uma planilha.
 *
 * ── O dono do contato (o vendedor responsável) ────────────────────────────
 *
 * Desde o upstream 1.79 (0622, #2591) o contato pode ter um vendedor dono: o
 * negócio novo daquele cliente nasce com ele, e ele é avisado por tarefa quando
 * o cliente escreve numa conversa que está com outro vendedor. A única porta de
 * escrita do upstream (`fn_definir_carteira_do_cliente`) exige um gerente
 * MEMBRO da empresa como ator, e o token de plataforma não é membro; a gravação
 * vai pela função do fork `fn_mia_definir_dono_do_contato_pela_plataforma`
 * (migration 9022), com o mesmo corpo e o token como ator, origem
 * `importacao`. Ela também passa para o dono os negócios ABERTOS sem dono
 * daquele contato. O dono que já existe segue a régua de `quando_ja_existe`.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { audit } from "@/lib/audit";
import { contatosDonosDosExtras, escolherContatoCanonico } from "@/lib/channels/contato-por-telefone";
import { canonicalPhoneBR, phoneLookupVariants } from "@/lib/channels/phone-variants";
import { normalizarTags } from "@/lib/contacts/tag-normalizada";
import { papelContaDeCarteira } from "@/lib/carteira/dono";
import { contactCreateSchema } from "@/lib/schemas/contacts";
import { formaDoCnpj } from "@/lib/empresas/formato";
import { buscaEmLotes } from "@/lib/supabase/em-lotes";
import { normalizePhoneBR } from "@/lib/webhooks/inbound";

import {
  Coletor,
  dataDeOrigem,
  ehObjeto,
  explicarProblemaDoSchema,
  listaDeItens,
  mesmoValor,
  modoQuandoJaExiste,
  organizacaoDaImportacao,
  origemDaImportacao,
  registrarImportacao,
  requestIdDe,
  semCorte,
  somarEtiquetas,
  sourceDaImportacao,
  texto,
  type RespostaDaFatia,
} from "./base";
import { redigirLote } from "./auditoria";
import { EmpresasDaBase } from "./empresas";
import { OPERACAO_IMPORTAR_BASE } from "./operacoes";
import type { ContextoDaFerramenta, FerramentaDeImportacao, QuandoJaExiste, ResultadoDoLote } from "./tipos";

export const TETO_DE_CONTATOS = 200;

/** O mesmo corte da importação por planilha. */
export const TETO_DE_ETIQUETAS = 20;

/** Como o opt-out importado fica registrado em `contacts.blocked_reason`. */
export const MOTIVO_DO_OPT_OUT_IMPORTADO = "opt_out_importado";

const PAPEIS = ["decisor", "financeiro", "usuario", "influenciador", "outro"] as const;

const COLUNAS =
  "id, name, display_name, email, email_normalized, phone_number, tags, custom_fields, consent, " +
  "is_blocked, is_anonymized, is_merged_into, empresa_id, cargo, setor, papel_na_empresa, principal_na_empresa, carteira_user_id, ai_opt_out";

export interface ContatoNaBase {
  id: string;
  name: string | null;
  display_name: string | null;
  email: string | null;
  email_normalized: string | null;
  phone_number: string | null;
  tags: string[] | null;
  custom_fields: Record<string, unknown> | null;
  consent: Record<string, unknown> | null;
  is_blocked: boolean;
  is_anonymized: boolean;
  is_merged_into: string | null;
  empresa_id: string | null;
  cargo: string | null;
  setor: string | null;
  papel_na_empresa: string | null;
  principal_na_empresa: boolean;
  /** O vendedor dono do contato (0622). Ausente = sem dono. */
  carteira_user_id?: string | null;
  /** .81 — "sempre atendimento humano" (upstream 0624, issue 2379). */
  ai_opt_out?: boolean;
}

/** A função do fork que grava o dono do contato pelo token de plataforma (9022). */
export const FUNCAO_DO_DONO_DO_CONTATO = "fn_mia_definir_dono_do_contato_pela_plataforma";

export const EXEMPLO_DE_CONTATO = {
  nome: "Ana Souza",
  telefone: "(11) 99999-8888",
  email: "ana.souza@exemplo.invalid",
  etiquetas: ["cliente antigo"],
  canal: "indicação",
  campos: { cidade: "Belo Horizonte" },
  observacao: "Prefere contato à tarde.",
  empresa: { cnpj: "12.345.678/0001-90", nome: "Padaria Modelo LTDA", cargo: "Compradora", papel: "decisor", principal: true },
  consentimento_marketing: "concedido",
  consentimento_em: "2026-03-14",
  opt_out: false,
  sempre_atendimento_humano: false,
  vendedor_responsavel: "vendedora@exemplo.invalid",
  id_de_origem: "c-1042",
};

const CAMPO_DO_CONTATO: Record<string, string> = {
  name: "nome",
  phone_number: "telefone",
  email: "email",
  tags: "etiquetas",
  custom_fields: "campos",
  cargo: "empresa.cargo",
  setor: "empresa.setor",
  papel_na_empresa: "empresa.papel",
  principal_na_empresa: "empresa.principal",
};

const EXEMPLO_POR_CAMPO: Record<string, string> = {
  nome: '"Ana Souza"',
  telefone: '"(11) 99999-8888" ou "+5511999998888"',
  email: '"ana.souza@exemplo.invalid"',
  etiquetas: '["cliente antigo", "atacado"]',
  campos: '{ "cidade": "Belo Horizonte" }',
  "empresa.papel": `"decisor" (aceita: ${PAPEIS.join(", ")})`,
};

// ── achar quem já existe ──────────────────────────────────────────────────

/**
 * O contato VIVO que tem este telefone, com ou sem o nono dígito.
 *
 * Mesmo filtro e mesma escolha de `encontrarContatoPorTelefone`
 * (`lib/channels/contato-por-telefone.ts`); a diferença é só o conjunto de
 * colunas, que aqui precisa do contato inteiro para comparar.
 */
export async function acharContatoPorTelefone(
  admin: SupabaseClient,
  orgId: string,
  telefone: string,
): Promise<ContatoNaBase | null> {
  const variantes = phoneLookupVariants(telefone);
  if (variantes.length === 0) return null;
  const { data, error } = await admin
    .from("contacts")
    .select(COLUNAS)
    .eq("organization_id", orgId)
    .in("phone_number", variantes)
    .is("is_merged_into", null)
    .limit(4);
  if (error) throw new Error(`não consegui procurar o contato pelo telefone: ${error.message}`);
  const peloPrincipal = escolherContatoCanonico((data ?? []) as unknown as ContatoNaBase[], telefone);
  if (peloPrincipal) return peloPrincipal;
  // Upstream v1.95 (vários telefones na ficha): o número pode ser EXTRA de uma
  // ficha viva (`contact_phones`). Sem esta busca a importação tentava criar a
  // ficha, o banco recusava com 23505 e a recusa mandava "repetir a chamada",
  // que nunca acharia o contato.
  const donos = await contatosDonosDosExtras(admin, orgId, variantes);
  const donoId = [...donos.values()][0];
  if (!donoId) return null;
  const { data: dona, error: erroDaDona } = await admin
    .from("contacts")
    .select(COLUNAS)
    .eq("organization_id", orgId)
    .eq("id", donoId)
    .is("is_merged_into", null)
    .maybeSingle();
  if (erroDaDona) throw new Error(`não consegui procurar o contato pelo telefone: ${erroDaDona.message}`);
  return (dona as unknown as ContatoNaBase | null) ?? null;
}

/** O contato VIVO que tem este e-mail, sem diferenciar maiúsculas. */
export async function acharContatoPorEmail(
  admin: SupabaseClient,
  orgId: string,
  email: string,
): Promise<ContatoNaBase | null> {
  const { data, error } = await admin
    .from("contacts")
    .select(COLUNAS)
    .eq("organization_id", orgId)
    .eq("email_normalized", chaveDoEmail(email))
    .is("is_merged_into", null)
    .order("created_at", { ascending: true })
    .limit(1);
  if (error) throw new Error(`não consegui procurar o contato pelo e-mail: ${error.message}`);
  return ((data ?? []) as unknown as ContatoNaBase[])[0] ?? null;
}

/** A forma do e-mail em `contacts.email_normalized` (coluna gerada: `lower(trim(email))`). */
export function chaveDoEmail(email: string): string {
  return email.trim().toLowerCase();
}

/**
 * Teto, em bytes já codificados na URL, dos e-mails de uma leitura do lote.
 * E-mail não é uuid (até 320 caracteres, com `@` e `+`): sem o teto em bytes,
 * 100 deles podiam passar dos 8.192 B de URL do Kong (`lib/supabase/em-lotes.ts`).
 */
export const BYTES_DE_EMAILS_POR_LEITURA = 4096;

/** A linha que a leitura do lote traz: o contato inteiro e a pessoa dele. */
interface ContatoDoLote extends ContatoNaBase {
  person_id: string | null;
}

/** Só a leitura do lote pede a pessoa; as outras consultas seguem com `COLUNAS`. */
const COLUNAS_DO_LOTE = `${COLUNAS}, person_id`;

/** O que a porta da 9034 espelha em todas as fichas da mesma pessoa (`fn_mia_contato_empresa_vira_vinculo`). */
const COLUNAS_DA_EMPRESA = ["empresa_id", "cargo", "setor", "papel_na_empresa", "principal_na_empresa"] as const;

/** A nota que guarda a observação trazida de uma origem. */
interface NotaDaObservacao {
  id: string;
  body: string;
}

function semRepetir(valores: Iterable<string>): string[] {
  return [...new Set(valores)];
}

/**
 * QUEM JÁ ESTÁ NA BASE, lido UMA vez por chamada (dívida 24, MIA-495 e MIA-729).
 *
 * Sem isto, cada contato custava de 3 a 4 idas ao banco só nas buscas: o
 * telefone, o telefone extra (`contact_phones`), o e-mail (mesmo quando o
 * telefone já achou, porque a resposta compara os dois: `emailLivre`,
 * `telefoneLivre`) e a nota da observação antes de decidir. Com 200 por
 * chamada, centenas de idas numa chamada só, e repetir a chamada, o que a
 * migração manda fazer sempre que vem aviso, custava quase o mesmo de novo.
 * Aqui as buscas viram uma leitura por TIPO para o lote inteiro, em fatias que
 * cabem na URL: os contatos vivos pelas grafias do telefone, pelos números
 * extras e pelo e-mail, com a linha INTEIRA (`COLUNAS` e a pessoa), e as notas
 * da observação desses contatos.
 *
 * A escolha é a mesma da busca por item: o principal pela régua de
 * `escolherContatoCanonico`, o dono do número extra quando o principal não
 * acha, a única ficha viva com o e-mail (o índice único garante uma) e a nota
 * mais antiga com a manchete da origem.
 *
 * ── A linha do lote vale até a primeira escrita que a toque ────────────────
 *
 * Ela pode envelhecer durante a própria chamada, e por mais do que o item
 * pediu: a porta da 9034 espelha a empresa do cartão, o cargo, o setor, o papel
 * e o principal em todas as fichas da mesma pessoa, e marcar o principal de uma
 * empresa tira o principal de quem era, que é OUTRA pessoa. Por isso cada
 * escrita, antes de ir ao banco, deixa "sujo" o que pode mudar (a mesma régua
 * dos vínculos, `vinculos.ts`):
 *
 *  - o `update` em `contacts` suja o contato e a pessoa dele; se mexe na
 *    empresa, no cargo, no setor, no papel ou no principal, suja também as
 *    empresas envolvidas (toda ficha do lote que mostra uma delas no cartão);
 *  - o contato criado com empresa suja a empresa, pela mesma razão;
 *  - `fn_mia_vincular_pessoa` suja o contato, a pessoa e a empresa;
 *  - `fn_mia_definir_dono_do_contato_pela_plataforma` (9022) suja o contato e a
 *    pessoa. Pode ser exagero, mas custa pouco;
 *  - a nota gravada suja a nota daquele contato.
 *
 * Item que encosta em algo sujo faz a busca por item, que é sempre a resposta
 * certa. Contato que a leitura não trouxe e que a chamada não criou, ao ser
 * gravado, desliga a leitura inteira: não há como saber o que ele toca.
 *
 * O "NÃO existe" continua valendo do mesmo jeito: dentro da chamada, só ganha
 * telefone ou e-mail quem a própria chamada gravou, e esse fica em
 * `JaVistosNoLote`, que é consultado ANTES. O contato que a chamada acabou de
 * criar não tem nota, e isso também é sabido sem ler.
 *
 * Por isso a resposta, item por item e na mesma ordem, é a mesma da busca por
 * item (`tests/unit/mcp-de-migracao-contatos-lote.test.ts` compara as duas).
 *
 * Três saídas de volta para a busca por item: a leitura que falha (o lote segue
 * como antes, item a item), a fatia que volta no teto de linhas do PostgREST
 * (`semCorte`, em `base.ts`: conta como leitura que falhou) e o item que
 * estoura no meio da gravação (`desligar`): o contato pode ter sido criado ou
 * alterado sem chegar a `JaVistosNoLote`.
 *
 * O que ela não cobre, como a busca por item também não cobria: alguém gravar
 * o mesmo telefone por outro caminho enquanto a chamada roda. O insert recusa
 * com 23505 e a resposta já manda repetir a chamada.
 */
class QuemPodeJaEstarNaBase {
  private ligada = true;
  private readonly contatosSujos = new Set<string>();
  private readonly pessoasSujas = new Set<string>();
  private readonly empresasSujas = new Set<string>();
  private readonly notasSujas = new Set<string>();
  /** Os contatos que esta chamada criou: a pessoa deles é nova, e nota eles não têm. */
  private readonly criados = new Set<string>();

  private constructor(
    private readonly admin: SupabaseClient,
    private readonly orgId: string,
    /** Todo contato vivo da organização que o lote leu, pelo id. */
    private readonly contatos: ReadonlyMap<string, ContatoDoLote>,
    /** Os contatos vivos por `phone_number` (o principal da ficha). */
    private readonly porTelefone: ReadonlyMap<string, ContatoDoLote[]>,
    /** Número extra (forma canônica) → a ficha viva dona dele. */
    private readonly donoDoExtra: ReadonlyMap<string, string>,
    /** `email_normalized` → as fichas vivas com ele (o índice único deixa uma). */
    private readonly porEmail: ReadonlyMap<string, ContatoDoLote[]>,
    /** A nota da observação de cada contato lido (`null`: não tem). Só quando algum item traz observação. */
    private readonly notas: Map<string, NotaDaObservacao | null>,
  ) {}

  /**
   * Lê o lote. `null` quando a leitura falha: aí cada item faz a própria busca, como antes.
   * `manchete`: a da observação desta origem, quando algum item traz observação.
   */
  static async ler(
    admin: SupabaseClient,
    orgId: string,
    lidos: readonly ContatoLido[],
    manchete: string | null,
  ): Promise<QuemPodeJaEstarNaBase | null> {
    const variantes = semRepetir(lidos.flatMap((c) => (c.phone_number ? phoneLookupVariants(c.phone_number) : [])));
    const canonicos = semRepetir(variantes.map((v) => canonicalPhoneBR(v)).filter((n) => n !== ""));
    const emails = semRepetir(lidos.flatMap((c) => (c.email ? [chaveDoEmail(c.email)] : [])));

    const contatosPor = (coluna: string, valores: readonly string[], opcoes?: { bytesPorLote?: number }) =>
      buscaEmLotes<ContatoDoLote>(
        valores,
        semCorte(
          (lote) =>
            admin
              .from("contacts")
              .select(COLUNAS_DO_LOTE)
              .eq("organization_id", orgId)
              .in(coluna, lote)
              .is("is_merged_into", null) as unknown as PromiseLike<RespostaDaFatia<ContatoDoLote>>,
        ),
        opcoes,
      );
    // O extra e a ficha dona, encadeados: a dona só conta se estiver viva (`contatosDonosDosExtras`).
    const donasDosExtras = async () => {
      const extras = await buscaEmLotes<{ phone_number: string; contact_id: string }>(
        canonicos,
        semCorte((lote) =>
          admin.from("contact_phones").select("phone_number, contact_id").eq("organization_id", orgId).in("phone_number", lote),
        ),
      );
      if (extras.error) return { extras: [], donas: { data: [] as ContatoDoLote[], error: extras.error } };
      return { extras: extras.data, donas: await contatosPor("id", semRepetir(extras.data.map((e) => e.contact_id))) };
    };

    try {
      const [principais, comEmail, doExtra] = await Promise.all([
        contatosPor("phone_number", variantes),
        contatosPor("email_normalized", emails, { bytesPorLote: BYTES_DE_EMAILS_POR_LEITURA }),
        donasDosExtras(),
      ]);
      if (principais.error || comEmail.error || doExtra.donas.error) return null;

      const contatos = new Map<string, ContatoDoLote>();
      for (const c of [...principais.data, ...comEmail.data, ...doExtra.donas.data]) contatos.set(c.id, c);
      const porTelefone = new Map<string, ContatoDoLote[]>();
      for (const c of principais.data) {
        if (!c.phone_number) continue;
        const lista = porTelefone.get(c.phone_number) ?? [];
        if (!lista.some((x) => x.id === c.id)) lista.push(c);
        porTelefone.set(c.phone_number, lista);
      }
      const donoDoExtra = new Map<string, string>();
      for (const e of doExtra.extras) if (contatos.has(e.contact_id)) donoDoExtra.set(e.phone_number, e.contact_id);
      const porEmail = new Map<string, ContatoDoLote[]>();
      for (const c of comEmail.data) {
        if (!c.email_normalized) continue;
        const lista = porEmail.get(c.email_normalized) ?? [];
        if (!lista.some((x) => x.id === c.id)) lista.push(c);
        porEmail.set(c.email_normalized, lista);
      }

      const notas = new Map<string, NotaDaObservacao | null>();
      if (manchete) {
        const ids = [...contatos.keys()];
        const lidas = await buscaEmLotes<NotaDaObservacao & { contact_id: string }>(
          ids,
          semCorte(
            (lote) =>
              admin
                .from("lead_notes")
                .select("id, body, contact_id")
                .eq("organization_id", orgId)
                .eq("headline", manchete)
                .in("contact_id", lote)
                .order("created_at", { ascending: true }) as unknown as PromiseLike<
                RespostaDaFatia<NotaDaObservacao & { contact_id: string }>
              >,
          ),
        );
        if (lidas.error) return null;
        for (const id of ids) notas.set(id, null);
        // A mais antiga, como o `order("created_at").limit(1)` de `lerObservacao`.
        for (const n of lidas.data) if (notas.get(n.contact_id) === null) notas.set(n.contact_id, { id: n.id, body: n.body });
      }

      return new QuemPodeJaEstarNaBase(admin, orgId, contatos, porTelefone, donoDoExtra, porEmail, notas);
    } catch {
      return null;
    }
  }

  private sujo(c: ContatoDoLote): boolean {
    return (
      this.contatosSujos.has(c.id) ||
      (c.person_id !== null && this.pessoasSujas.has(c.person_id)) ||
      (c.empresa_id !== null && this.empresasSujas.has(c.empresa_id))
    );
  }

  /** O contato VIVO com este telefone: a escolha de `acharContatoPorTelefone`, sobre o que o lote leu. */
  async contatoPeloTelefone(telefone: string): Promise<ContatoNaBase | null> {
    const buscar = () => acharContatoPorTelefone(this.admin, this.orgId, telefone);
    if (!this.ligada) return buscar();
    const variantes = phoneLookupVariants(telefone);
    const candidatos = semRepetir(variantes).flatMap((v) => this.porTelefone.get(v) ?? []);
    if (candidatos.some((c) => this.sujo(c))) return buscar();
    const principal = escolherContatoCanonico(candidatos, telefone);
    if (principal) return principal;
    // O dono do extra na ordem das variantes, como `[...donos.values()][0]`.
    for (const canonico of semRepetir(variantes.map((v) => canonicalPhoneBR(v)).filter((n) => n !== ""))) {
      const dono = this.contatos.get(this.donoDoExtra.get(canonico) ?? "");
      if (dono) return this.sujo(dono) ? buscar() : dono;
    }
    return null;
  }

  /** O contato VIVO com este e-mail: a escolha de `acharContatoPorEmail`, sobre o que o lote leu. */
  async contatoPeloEmail(email: string): Promise<ContatoNaBase | null> {
    const buscar = () => acharContatoPorEmail(this.admin, this.orgId, email);
    if (!this.ligada) return buscar();
    const linhas = this.porEmail.get(chaveDoEmail(email)) ?? [];
    if (linhas.length === 0) return null;
    // Duas fichas vivas com o mesmo e-mail o índice único não deixa; se houver, quem desempata é o banco.
    return linhas.length > 1 || this.sujo(linhas[0]!) ? buscar() : linhas[0]!;
  }

  /** A nota da observação do contato, do lote quando ele a leu e nenhuma escrita a tocou. */
  async observacao(contatoId: string, ler: () => Promise<NotaDaObservacao | null>): Promise<NotaDaObservacao | null> {
    if (!this.ligada || this.notasSujas.has(contatoId) || !this.notas.has(contatoId)) return ler();
    return this.notas.get(contatoId) ?? null;
  }

  // ── avisos de escrita, dados ANTES da escrita ─────────────────────────────

  vaiAtualizar(contato: ContatoNaBase, patch: Record<string, unknown>): void {
    this.sujarContato(contato.id);
    if (COLUNAS_DA_EMPRESA.some((coluna) => coluna in patch)) {
      this.sujarEmpresa(contato.empresa_id);
      this.sujarEmpresa(typeof patch.empresa_id === "string" ? patch.empresa_id : null);
    }
  }

  vaiVincular(contato: ContatoNaBase, empresaId: string): void {
    this.sujarContato(contato.id);
    this.sujarEmpresa(empresaId);
  }

  vaiDefinirDono(contato: ContatoNaBase): void {
    this.sujarContato(contato.id);
  }

  vaiGravarNota(contatoId: string): void {
    this.notasSujas.add(contatoId);
  }

  vaiCriar(empresaId: string | null): void {
    this.sujarEmpresa(empresaId);
  }

  /** O contato que esta chamada acabou de criar: não tem nota (`lead_notes` aponta para o contato). */
  criou(contatoId: string): void {
    this.criados.add(contatoId);
    this.notas.set(contatoId, null);
  }

  /** Daqui em diante, cada item faz a própria busca. */
  desligar(): void {
    this.ligada = false;
  }

  /** O contato e a pessoa dele. Contato que o lote não leu e a chamada não criou: não há como saber o que ele toca. */
  private sujarContato(contatoId: string): void {
    this.contatosSujos.add(contatoId);
    const lido = this.contatos.get(contatoId);
    if (lido) {
      if (lido.person_id) this.pessoasSujas.add(lido.person_id);
    } else if (!this.criados.has(contatoId)) {
      this.desligar();
    }
  }

  /** O cartão de quem mostra esta empresa pode mudar (o principal passa de pessoa): essas fichas e as pessoas delas. */
  private sujarEmpresa(empresaId: string | null): void {
    if (!empresaId) return;
    this.empresasSujas.add(empresaId);
    for (const c of this.contatos.values()) if (c.empresa_id === empresaId && c.person_id) this.pessoasSujas.add(c.person_id);
  }
}

// ── consentimento ─────────────────────────────────────────────────────────

type Consentimento = "concedido" | "recusado";

interface Finalidade {
  granted_at?: string | null;
  declined_at?: string | null;
  source?: string | null;
  version?: string | null;
}

function finalidadeDeMarketing(consent: Record<string, unknown> | null | undefined): Finalidade {
  const m = consent?.marketing;
  return ehObjeto(m) ? (m as Finalidade) : {};
}

const FINALIDADE_VAZIA = { granted_at: null, source: null, version: null };

/**
 * O `consent` que a importação grava, na forma que o produto já lê.
 *
 * Concedido é `marketing.granted_at`; RECUSADO é `marketing.declined_at`, um
 * fato positivo, que é o que as guardas de envio consultam
 * (`lib/automation/guarda-do-contato.ts`). As outras duas finalidades ficam
 * como o banco as cria: a importação só sabe de marketing.
 */
export function consentDaImportacao(
  estado: Consentimento,
  quando: string,
  origem: string,
  atual: Record<string, unknown> | null,
): Record<string, unknown> {
  const base = {
    transactional: FINALIDADE_VAZIA,
    profiling: FINALIDADE_VAZIA,
    ...(atual ?? {}),
  };
  const fonte = sourceDaImportacao(origem);
  return {
    ...base,
    marketing:
      estado === "concedido"
        ? { granted_at: quando, source: fonte, version: null }
        : { granted_at: null, declined_at: quando, source: fonte, version: null },
  };
}

// ── ler um item ───────────────────────────────────────────────────────────

interface EmpresaDoItem {
  nome: string | null;
  cnpj: string | null;
}

export interface ContatoLido {
  name: string | null;
  phone_number: string | null;
  email: string | null;
  tags: string[];
  custom_fields: Record<string, unknown>;
  canal: string | null;
  observacao: string | null;
  empresa: EmpresaDoItem | null;
  cargo: string | null;
  setor: string | null;
  papel_na_empresa: string | null;
  principal_na_empresa: boolean | null;
  consentimento: Consentimento | null;
  consentimento_em: string | null;
  opt_out: boolean;
  /**
   * .81 — a marca permanente "sempre atendimento humano" do upstream
   * (`contacts.ai_opt_out`, 0624): a IA nunca atende este contato, e a devolução
   * ao automático não a desfaz. Como o opt-out, a importação só LIGA.
   */
  sempre_atendimento_humano: boolean;
  /** O e-mail (ou id) do vendedor dono do contato, como veio. */
  vendedor_responsavel: string | null;
  id_de_origem: string | null;
  avisos: string[];
}

type Leitura =
  | { ok: true; contato: ContatoLido }
  | { ok: false; campo: string; esperado: string; exemplo?: string };

const emailValido = z.string().email();

function booleano(valor: unknown): boolean | null {
  if (typeof valor === "boolean") return valor;
  if (typeof valor !== "string") return null;
  const v = valor.trim().toLowerCase();
  if (["sim", "s", "true", "1", "yes"].includes(v)) return true;
  if (["nao", "não", "n", "false", "0", "no"].includes(v)) return false;
  return null;
}

/**
 * Lê e valida UM contato. Puro: não toca o banco.
 *
 * Telefone inválido com e-mail válido NÃO recusa o contato: ele entra pelo
 * e-mail e a resposta avisa. O que recusa é não sobrar identificador nenhum,
 * porque um contato sem telefone e sem e-mail não pode ser reconhecido na
 * próxima rodada e viraria duplicata de si mesmo.
 */
export function lerContato(item: unknown): Leitura {
  if (!ehObjeto(item)) {
    return {
      ok: false,
      campo: "(item)",
      esperado: "cada contato é um objeto com telefone ou e-mail.",
      exemplo: JSON.stringify({ nome: "Ana Souza", telefone: "(11) 99999-8888" }),
    };
  }
  const avisos: string[] = [];

  const telefoneBruto = texto(item.telefone, 60);
  const telefone = telefoneBruto ? normalizePhoneBR(telefoneBruto) : null;
  const emailBruto = texto(item.email, 320);
  const email = emailBruto && emailValido.safeParse(emailBruto).success ? emailBruto : null;

  if (!telefone && !email) {
    if (telefoneBruto) {
      return {
        ok: false,
        campo: "telefone",
        esperado:
          "o telefone não é um número válido e o contato não tem e-mail. Esperado DDD + número " +
          "(10 ou 11 dígitos), com ou sem +55 e com ou sem máscara; número de outro país precisa do + e do DDI.",
        exemplo: EXEMPLO_POR_CAMPO.telefone,
      };
    }
    if (emailBruto) {
      return {
        ok: false,
        campo: "email",
        esperado: "o e-mail não é válido e o contato não tem telefone.",
        exemplo: EXEMPLO_POR_CAMPO.email,
      };
    }
    return {
      ok: false,
      campo: "telefone",
      esperado: "o contato precisa de um telefone válido ou de um e-mail: sem nenhum dos dois ele não é reconhecido numa próxima importação.",
      exemplo: EXEMPLO_POR_CAMPO.telefone,
    };
  }
  if (telefoneBruto && !telefone) {
    avisos.push("O telefone não é um número válido e foi ignorado: o contato entrou só com o e-mail.");
  }
  if (emailBruto && !email) {
    avisos.push("O e-mail não é válido e foi ignorado: o contato entrou só com o telefone.");
  }

  // Etiquetas: a mesma normalização da tela (minúsculas, até 40 caracteres) e o
  // mesmo teto da planilha. O que passa do teto é DITO, não descartado calado.
  let tags: string[] = [];
  if (item.etiquetas !== undefined && item.etiquetas !== null) {
    if (!Array.isArray(item.etiquetas) || item.etiquetas.some((e) => typeof e !== "string")) {
      return { ok: false, campo: "etiquetas", esperado: "deveria ser uma lista de textos.", exemplo: EXEMPLO_POR_CAMPO.etiquetas };
    }
    tags = normalizarTags(item.etiquetas as string[]);
    if (tags.length > TETO_DE_ETIQUETAS) {
      avisos.push(`Vieram ${tags.length} etiquetas e o teto é ${TETO_DE_ETIQUETAS} por contato: as últimas ficaram de fora.`);
      tags = tags.slice(0, TETO_DE_ETIQUETAS);
    }
  }

  if (item.campos !== undefined && item.campos !== null && !ehObjeto(item.campos)) {
    return { ok: false, campo: "campos", esperado: "deveria ser um objeto de campo e valor.", exemplo: EXEMPLO_POR_CAMPO.campos };
  }

  // A empresa do contato: quem ela é (para ligar) e o que a pessoa é nela.
  let empresa: EmpresaDoItem | null = null;
  let cargo: string | null = null;
  let setor: string | null = null;
  let papel: string | null = null;
  let principal: boolean | null = null;
  if (item.empresa !== undefined && item.empresa !== null) {
    if (!ehObjeto(item.empresa)) {
      return {
        ok: false,
        campo: "empresa",
        esperado: "deveria ser um objeto com `cnpj` e/ou `nome` da empresa.",
        exemplo: JSON.stringify(EXEMPLO_DE_CONTATO.empresa),
      };
    }
    const e = item.empresa;
    // A forma da 9184 (letras e dígitos, maiúsculas): o alfanumérico acha a empresa (MIA-715).
    const cnpj = formaDoCnpj(texto(e.cnpj, 40));
    const nomeDaEmpresa = texto(e.nome, 200);
    if (cnpj && cnpj.length !== 14) {
      avisos.push("O CNPJ da empresa não tem 14 dígitos e foi ignorado" + (nomeDaEmpresa ? ": procurei a empresa pelo nome." : "."));
    }
    const cnpjUsavel = cnpj.length === 14 ? cnpj : null;
    if (cnpjUsavel || nomeDaEmpresa) empresa = { nome: nomeDaEmpresa, cnpj: cnpjUsavel };
    cargo = texto(e.cargo, 120);
    setor = texto(e.setor, 120);
    const papelBruto = texto(e.papel, 40)?.toLowerCase() ?? null;
    if (papelBruto) {
      const semAcento = papelBruto.normalize("NFD").replace(/[̀-ͯ]/g, "");
      if (!(PAPEIS as readonly string[]).includes(semAcento)) {
        return {
          ok: false,
          campo: "empresa.papel",
          esperado: `aceita só: ${PAPEIS.join(", ")}.`,
          exemplo: EXEMPLO_POR_CAMPO["empresa.papel"],
        };
      }
      papel = semAcento;
    }
    principal = e.principal === undefined || e.principal === null ? null : booleano(e.principal);
  }

  let consentimento: Consentimento | null = null;
  const consentBruto = texto(item.consentimento_marketing, 40)?.toLowerCase() ?? null;
  if (consentBruto) {
    if (consentBruto !== "concedido" && consentBruto !== "recusado") {
      return {
        ok: false,
        campo: "consentimento_marketing",
        esperado: 'aceita só "concedido" ou "recusado". Sem informação no CRM de origem, não mande o campo.',
        exemplo: '"concedido"',
      };
    }
    consentimento = consentBruto;
  }
  let consentimentoEm: string | null = null;
  if (item.consentimento_em !== undefined && item.consentimento_em !== null && item.consentimento_em !== "") {
    consentimentoEm = dataDeOrigem(item.consentimento_em);
    if (!consentimentoEm) {
      return {
        ok: false,
        campo: "consentimento_em",
        esperado: "deveria ser uma data.",
        exemplo: '"2026-03-14" ou "14/03/2026"',
      };
    }
  }

  let optOut = false;
  if (item.opt_out !== undefined && item.opt_out !== null && item.opt_out !== "") {
    const lido = booleano(item.opt_out);
    if (lido === null) {
      return {
        ok: false,
        campo: "opt_out",
        esperado: "deveria ser verdadeiro ou falso (true = a pessoa pediu para não receber mensagens).",
        exemplo: "true",
      };
    }
    optOut = lido;
  }

  let sempreHumano = false;
  if (
    item.sempre_atendimento_humano !== undefined &&
    item.sempre_atendimento_humano !== null &&
    item.sempre_atendimento_humano !== ""
  ) {
    const lido = booleano(item.sempre_atendimento_humano);
    if (lido === null) {
      return {
        ok: false,
        campo: "sempre_atendimento_humano",
        esperado: "deveria ser verdadeiro ou falso (true = este contato é sempre atendido por uma pessoa, nunca pela IA).",
        exemplo: "true",
      };
    }
    sempreHumano = lido;
  }

  const nome = texto(item.nome, 400);
  const candidato: Record<string, unknown> = {
    ...(nome ? { name: nome } : {}),
    ...(telefone ? { phone_number: telefone } : {}),
    ...(email ? { email } : {}),
    tags,
    ...(item.campos ? { custom_fields: item.campos } : {}),
    ...(cargo ? { cargo } : {}),
    ...(setor ? { setor } : {}),
  };
  // O MESMO schema do cadastro pela tela: tamanho do nome, forma do telefone,
  // teto de 32 KB nos campos personalizados.
  const parsed = contactCreateSchema.safeParse(candidato);
  if (!parsed.success) {
    const problema = explicarProblemaDoSchema(parsed.error.issues[0]!, CAMPO_DO_CONTATO);
    return { ok: false, ...problema, exemplo: EXEMPLO_POR_CAMPO[problema.campo] };
  }

  return {
    ok: true,
    contato: {
      name: parsed.data.name ?? null,
      phone_number: parsed.data.phone_number ?? null,
      email: parsed.data.email ?? null,
      tags: parsed.data.tags ?? [],
      custom_fields: (parsed.data.custom_fields as Record<string, unknown> | undefined) ?? {},
      canal: texto(item.canal, 120),
      observacao: texto(item.observacao, 4000),
      empresa,
      cargo: parsed.data.cargo ?? null,
      setor: parsed.data.setor ?? null,
      papel_na_empresa: papel,
      principal_na_empresa: principal,
      consentimento,
      consentimento_em: consentimentoEm,
      opt_out: optOut,
      sempre_atendimento_humano: sempreHumano,
      vendedor_responsavel: texto(item.vendedor_responsavel, 320),
      id_de_origem: texto(item.id_de_origem, 200),
      avisos,
    },
  };
}

// ── o que muda num contato que já existe ──────────────────────────────────

/**
 * O patch de um contato que já está na base, e o que ficou de fora.
 *
 * Três coisas não seguem o modo, porque errar nelas não tem volta barata:
 *
 *  - o TELEFONE de um contato que já tem um nunca é trocado. Ele é a identidade
 *    da pessoa no WhatsApp; trocar ligaria a conversa de alguém ao cadastro de
 *    outro;
 *  - o OPT-OUT só liga. Quem está bloqueado continua bloqueado;
 *  - a RECUSA de marketing vale sempre, e a concessão nunca passa por cima de
 *    uma recusa registrada.
 */
export function mudancasDoContato(
  atual: ContatoNaBase,
  novo: ContatoLido,
  modo: QuandoJaExiste,
  contexto: { empresaId: string | null; origem: string; agora: string; emailLivre: boolean; telefoneLivre: boolean },
): {
  patch: Record<string, unknown>;
  naoAplicados: string[];
  avisos: string[];
  /**
   * FORK MIA (.79, empresa única): a empresa da linha é OUTRA que a do cartão,
   * e o modo é completar. Contato pode estar em várias empresas (decisão do
   * protótipo aprovado em 15/10/2026): ela entra como MAIS UMA empresa dele,
   * com o cargo, o setor, o papel e o principal da linha, e a do cartão fica.
   */
  tambemNaEmpresa: string | null;
} {
  const patch: Record<string, unknown> = {};
  const naoAplicados: string[] = [];
  const avisos: string[] = [];
  let tambemNaEmpresa: string | null = null;

  const escalar = (coluna: keyof ContatoNaBase, veio: string | null, rotulo: string) => {
    if (!veio) return;
    const havia = (typeof atual[coluna] === "string" ? (atual[coluna] as string) : "").trim();
    if (veio === havia) return;
    if (!havia || modo === "atualizar") patch[coluna] = veio;
    else naoAplicados.push(rotulo);
  };

  escalar("name", novo.name, "nome");

  if (novo.email && (atual.email_normalized ?? atual.email ?? "").toLowerCase() !== novo.email.toLowerCase()) {
    if (!contexto.emailLivre) {
      avisos.push(
        "O e-mail desta linha já é de OUTRO contato da base: não foi gravado aqui. Podem ser a mesma pessoa cadastrada " +
          "duas vezes; confira em Contatos › Duplicados.",
      );
    } else if (!atual.email || modo === "atualizar") {
      patch.email = novo.email;
    } else {
      naoAplicados.push("email");
    }
  }

  if (novo.phone_number && !atual.phone_number) {
    if (contexto.telefoneLivre) patch.phone_number = novo.phone_number;
    else {
      avisos.push(
        "O telefone desta linha já é de OUTRO contato da base: não foi gravado aqui. Podem ser a mesma pessoa cadastrada " +
          "duas vezes; confira em Contatos › Duplicados.",
      );
    }
  } else if (
    novo.phone_number &&
    atual.phone_number &&
    !phoneLookupVariants(atual.phone_number).includes(novo.phone_number)
  ) {
    avisos.push(
      "O contato já tem outro telefone na base, e o telefone de um contato nunca é trocado pela importação. Troque pela tela, se for o caso.",
    );
  }

  const etiquetas = somarEtiquetas(atual.tags ?? [], novo.tags);
  if (etiquetas.length !== (atual.tags ?? []).length) patch.tags = etiquetas;

  const camposAtuais = atual.custom_fields ?? {};
  const camposNovos: Record<string, unknown> = { ...camposAtuais };
  let mudouCampo = false;
  for (const [chave, valor] of Object.entries(novo.custom_fields)) {
    if (!(chave in camposAtuais)) {
      camposNovos[chave] = valor;
      mudouCampo = true;
    } else if (!mesmoValor(camposAtuais[chave], valor)) {
      if (modo === "atualizar") {
        camposNovos[chave] = valor;
        mudouCampo = true;
      } else {
        naoAplicados.push(`campos.${chave}`);
      }
    }
  }
  if (mudouCampo) patch.custom_fields = camposNovos;

  const outraEmpresa = Boolean(contexto.empresaId && atual.empresa_id && contexto.empresaId !== atual.empresa_id);
  if (outraEmpresa && modo !== "atualizar") {
    // O vínculo novo é gravado pela porta da 9034; o cartão e o vínculo de
    // antes ficam como estavam.
    tambemNaEmpresa = contexto.empresaId;
  } else {
    if (contexto.empresaId && contexto.empresaId !== atual.empresa_id) {
      // Sem empresa, ou "atualizar": a da linha passa a ser a do cartão (o
      // gatilho da 9034 cria o vínculo; o de antes continua lá).
      patch.empresa_id = contexto.empresaId;
    }
    // O cargo, o setor, o papel e o principal são do vínculo com a empresa do
    // cartão: numa empresa NOVA no cartão, entram como vieram.
    const empresaNova = outraEmpresa && modo === "atualizar";
    const daLinha = (coluna: "cargo" | "setor" | "papel_na_empresa", veio: string | null, rotulo: string) => {
      if (empresaNova) {
        if (veio) patch[coluna] = veio;
        return;
      }
      escalar(coluna, veio, rotulo);
    };
    daLinha("cargo", novo.cargo, "empresa.cargo");
    daLinha("setor", novo.setor, "empresa.setor");
    daLinha("papel_na_empresa", novo.papel_na_empresa, "empresa.papel");
    if (novo.principal_na_empresa !== null && (empresaNova || novo.principal_na_empresa !== atual.principal_na_empresa)) {
      // `false` é o valor de quem nunca foi marcado: ligar o principal é
      // completar; desligar é trocar, e só o modo "atualizar" troca.
      if (novo.principal_na_empresa || modo === "atualizar") patch.principal_na_empresa = novo.principal_na_empresa;
      else naoAplicados.push("empresa.principal");
    }
  }

  if (novo.consentimento) {
    const marketing = finalidadeDeMarketing(atual.consent);
    const quando = novo.consentimento_em ?? contexto.agora;
    if (novo.consentimento === "recusado") {
      if (!marketing.declined_at) patch.consent = consentDaImportacao("recusado", quando, contexto.origem, atual.consent);
    } else if (marketing.declined_at) {
      avisos.push(
        "A base registra que esta pessoa RECUSOU receber comunicação de marketing. A recusa foi mantida: a importação não a desfaz.",
      );
    } else if (!marketing.granted_at) {
      patch.consent = consentDaImportacao("concedido", quando, contexto.origem, atual.consent);
    }
  }

  if (novo.opt_out && !atual.is_blocked) {
    patch.is_blocked = true;
    patch.blocked_reason = MOTIVO_DO_OPT_OUT_IMPORTADO;
    patch.blocked_at = contexto.agora;
  }

  // .81 — "sempre atendimento humano" só liga: quem já tem a marca continua com
  // ela, e a importação nunca a tira (tirar é decisão da equipe, na ficha).
  if (novo.sempre_atendimento_humano && atual.ai_opt_out !== true) {
    patch.ai_opt_out = true;
  }

  return { patch, naoAplicados, avisos, tambemNaEmpresa };
}

// ── a observação ──────────────────────────────────────────────────────────

/** A manchete da nota que guarda a observação trazida do outro sistema. */
export function mancheteDaObservacao(origem: string): string {
  return `Observação trazida de ${origem}`;
}

/** A nota da observação desta origem no contato: a mais antiga com a manchete. */
async function lerObservacao(
  admin: SupabaseClient,
  orgId: string,
  contatoId: string,
  manchete: string,
): Promise<NotaDaObservacao | null> {
  const { data, error } = await admin
    .from("lead_notes")
    .select("id, body")
    .eq("organization_id", orgId)
    .eq("contact_id", contatoId)
    .eq("headline", manchete)
    .order("created_at", { ascending: true })
    .limit(1);
  if (error) throw new Error(`não consegui ler as notas do contato: ${error.message}`);
  return ((data ?? []) as NotaDaObservacao[])[0] ?? null;
}

/**
 * Grava a observação do CRM de origem como nota do contato (`lead_notes`).
 *
 * É a ÚNICA caixa de texto livre sobre uma pessoa que o produto já mostra na
 * ficha do contato, já inclui no relatório da LGPD e já apaga na anonimização.
 * É também a memória que o agente de IA lê sobre aquela pessoa: a observação do
 * CRM antigo passa a ser contexto do atendimento, e nunca é enviada a ninguém.
 *
 * Uma nota por contato e por origem: repetir a importação não empilha notas.
 */
async function gravarObservacao(
  admin: SupabaseClient,
  orgId: string,
  contatoId: string,
  origem: string,
  corpo: string,
  modo: QuandoJaExiste,
  jaNaBase: QuemPodeJaEstarNaBase | null,
): Promise<"criou" | "atualizou" | "igual" | "manteve"> {
  const manchete = mancheteDaObservacao(origem);
  const ler = () => lerObservacao(admin, orgId, contatoId, manchete);
  const existente = jaNaBase ? await jaNaBase.observacao(contatoId, ler) : await ler();

  if (!existente) {
    jaNaBase?.vaiGravarNota(contatoId);
    const { error: erroInsert } = await admin
      .from("lead_notes")
      .insert({ organization_id: orgId, contact_id: contatoId, headline: manchete, body: corpo });
    if (erroInsert) throw new Error(`não consegui gravar a observação: ${erroInsert.message}`);
    return "criou";
  }
  if (existente.body === corpo) return "igual";
  if (modo !== "atualizar") return "manteve";
  jaNaBase?.vaiGravarNota(contatoId);
  const { error: erroUpdate } = await admin
    .from("lead_notes")
    .update({ body: corpo, updated_at: new Date().toISOString() })
    .eq("organization_id", orgId)
    .eq("id", existente.id);
  if (erroUpdate) throw new Error(`não consegui atualizar a observação: ${erroUpdate.message}`);
  return "atualizou";
}

// ── o dono do contato ─────────────────────────────────────────────────────

/**
 * Quem pode ser DONO de contato, por e-mail e por id: a régua de
 * `fn_definir_carteira_do_cliente` (`lib/carteira/dono.ts`): vínculo aceito e
 * não revogado, papel `agent`, `manager` ou `admin`. Quem só lê e quem ainda
 * não aceitou o convite não conta.
 */
async function equipeQuePodeSerDona(ctx: ContextoDaFerramenta, orgId: string): Promise<Map<string, string>> {
  const { data, error } = await ctx.admin
    .from("user_organizations")
    .select("user_id, role, accepted_at")
    .eq("organization_id", orgId)
    .is("revoked_at", null);
  if (error) throw new Error(`não consegui ler a equipe: ${error.message}`);
  const quem = new Map<string, string>();
  for (const membro of (data ?? []) as Array<{ user_id: string; role: string; accepted_at: string | null }>) {
    if (!papelContaDeCarteira(membro.role) || !membro.accepted_at) continue;
    quem.set(membro.user_id, membro.user_id);
    const { data: achado } = await ctx.admin.auth.admin.getUserById(membro.user_id);
    const email = achado?.user?.email?.trim().toLowerCase();
    if (email) quem.set(email, membro.user_id);
  }
  return quem;
}

/** A recusa da função do banco, em frase. */
function fraseDaRecusaDoDono(mensagem: string): string {
  if (mensagem.includes("carteira_dono_invalido")) {
    return "o vendedor precisa ser da equipe desta empresa como atendente, gerente ou administrador (quem só lê, quem saiu e quem ainda não aceitou o convite não contam)";
  }
  if (mensagem.includes("dono_sem_token_de_plataforma") || mensagem.includes("dono_sem_admin_de_plataforma")) {
    return "o banco recusou o token desta chamada como ator (ele precisa estar vivo, carregar a operação importar_base e ter sido criado por um admin de plataforma)";
  }
  return `o banco recusou: ${mensagem}`;
}

/**
 * Grava o vendedor dono do contato, pela função do fork (9022). Devolve se
 * gravou, e o aviso quando não gravou. O dono que já existe só é trocado com
 * `quando_ja_existe: "atualizar"`.
 */
async function aplicarDono(
  ctx: ContextoDaFerramenta,
  orgId: string,
  contato: ContatoNaBase,
  pedido: string,
  modo: QuandoJaExiste,
  equipe: Map<string, string>,
  jaNaBase: QuemPodeJaEstarNaBase | null,
): Promise<{ gravou: boolean; aviso?: string }> {
  const ref = pedido.trim();
  const dono = equipe.get(ref.toLowerCase()) ?? equipe.get(ref);
  if (!dono) {
    return {
      gravou: false,
      aviso:
        `O vendedor responsável «${ref}» não é da equipe desta empresa como atendente, gerente ou administrador (quem só lê e quem ainda não aceitou o convite não contam): ` +
        "o contato ficou sem dono. Convide a pessoa (plataforma_convidar_pessoas) e repita quando ela tiver aceitado.",
    };
  }
  const atual = contato.carteira_user_id ?? null;
  if (atual === dono) return { gravou: false };
  if (atual !== null && modo !== "atualizar") {
    return {
      gravou: false,
      aviso: 'O contato já tem outro vendedor responsável, e ele foi mantido. Para trocar, repita com quando_ja_existe: "atualizar".',
    };
  }
  jaNaBase?.vaiDefinirDono(contato);
  const { error } = await ctx.admin.rpc(FUNCAO_DO_DONO_DO_CONTATO, {
    p_org: orgId,
    p_token: ctx.tokenId,
    p_contact: contato.id,
    p_dono: dono,
    p_origem: "importacao",
  });
  if (error) {
    return { gravou: false, aviso: `O vendedor responsável não foi gravado: ${fraseDaRecusaDoDono(error.message ?? "")}.` };
  }
  // A mesma linha da rota da tela (`PATCH /api/v1/contacts/[id]/carteira`).
  void audit({
    action: "contact.carteira_changed",
    actorUserId: ctx.autorUserId,
    organizationId: orgId,
    resourceType: "contact",
    resourceId: contato.id,
    requestId: requestIdDe(ctx),
    metadata: { antes: atual, depois: dono, origem: "importacao", adotados: true, via: "mcp_plataforma" },
  });
  return { gravou: true };
}

// ── a importação ──────────────────────────────────────────────────────────

/** Os contatos que esta chamada já gravou: a mesma pessoa duas vezes na lista é UM contato. */
class JaVistosNoLote {
  private readonly porTelefone = new Map<string, ContatoNaBase>();
  private readonly porEmail = new Map<string, ContatoNaBase>();

  lembrar(contato: ContatoNaBase): void {
    if (contato.phone_number) {
      for (const v of phoneLookupVariants(contato.phone_number)) this.porTelefone.set(v, contato);
    }
    const email = (contato.email_normalized ?? contato.email ?? "").toLowerCase();
    if (email) this.porEmail.set(email, contato);
  }

  doTelefone(telefone: string): ContatoNaBase | null {
    for (const v of phoneLookupVariants(telefone)) {
      const achado = this.porTelefone.get(v);
      if (achado) return achado;
    }
    return null;
  }

  doEmail(email: string): ContatoNaBase | null {
    return this.porEmail.get(email.toLowerCase()) ?? null;
  }
}

export async function importarContatos(
  ctx: ContextoDaFerramenta,
  args: Record<string, unknown>,
): Promise<ResultadoDoLote> {
  return importar(ctx, args, { lerOLote: true });
}

/**
 * A mesma importação SEM a leitura do lote: cada item faz as próprias buscas,
 * como era antes da MIA-495. Não é ferramenta: é a régua da equivalência
 * (`tests/unit/mcp-de-migracao-contatos-lote.test.ts`), e é também o que a
 * importação faz sozinha quando a leitura do lote falha.
 */
export async function importarContatosItemAItem(
  ctx: ContextoDaFerramenta,
  args: Record<string, unknown>,
): Promise<ResultadoDoLote> {
  return importar(ctx, args, { lerOLote: false });
}

async function importar(
  ctx: ContextoDaFerramenta,
  args: Record<string, unknown>,
  opcoes: { lerOLote: boolean },
): Promise<ResultadoDoLote> {
  const organizacao = await organizacaoDaImportacao(ctx.admin, args.organization_id);
  const itens = listaDeItens(args, "contatos", TETO_DE_CONTATOS, EXEMPLO_DE_CONTATO);
  const modo = modoQuandoJaExiste(args.quando_ja_existe);
  const origem = origemDaImportacao(args.origem, true) as string;
  const requestId = requestIdDe(ctx);
  const orgId = organizacao.id;

  const coletor = new Coletor();
  const vistos = new JaVistosNoLote();
  // As empresas só são lidas se algum item pedir vínculo; a equipe, se algum item trouxer vendedor.
  let empresas: EmpresasDaBase | null = null;
  let equipe: Map<string, string> | null = null;

  // `lerContato` é puro: ler tudo antes dá a lista de telefones e e-mails do
  // lote e não muda o que cada item recebe.
  const leituras = itens.map((item) => lerContato(item));
  const validos = leituras.flatMap((l) => (l.ok ? [l.contato] : []));
  const jaNaBase = opcoes.lerOLote
    ? await QuemPodeJaEstarNaBase.ler(
        ctx.admin,
        orgId,
        validos,
        validos.some((c) => c.observacao) ? mancheteDaObservacao(origem) : null,
      )
    : null;

  for (let i = 0; i < itens.length; i += 1) {
    const posicao = i + 1;
    const lido = leituras[i]!;
    if (!lido.ok) {
      coletor.recusar(posicao, lido.campo, lido.esperado, lido.exemplo);
      continue;
    }
    const novo = lido.contato;
    const avisos = [...novo.avisos];
    const agora = new Date().toISOString();

    try {
      // A empresa precisa EXISTIR: a importação de contatos não cria empresa.
      // Criar aqui faria uma ficha nascer de um nome digitado numa coluna de
      // contato, sem CNPJ e sem os dados que a lista de empresas traria.
      let empresaId: string | null = null;
      if (novo.empresa) {
        empresas ??= await EmpresasDaBase.carregar(ctx, orgId);
        const achada = empresas.achar(novo.empresa.nome, novo.empresa.cnpj).empresa;
        if (achada) empresaId = achada.id;
        else {
          avisos.push(
            "A empresa deste contato não está na base, e o contato entrou sem o vínculo. Importe a empresa com " +
              "plataforma_importar_empresas e repita esta chamada: a reexecução faz a ligação.",
          );
        }
      }

      const telefone = novo.phone_number;
      const email = novo.email;
      // Quem esta chamada já gravou vem antes da leitura do lote: a linha dela é a de depois da escrita.
      const peloTelefone = telefone
        ? (vistos.doTelefone(telefone) ??
          (await (jaNaBase?.contatoPeloTelefone(telefone) ?? acharContatoPorTelefone(ctx.admin, orgId, telefone))))
        : null;
      const peloEmail = email
        ? (vistos.doEmail(email) ?? (await (jaNaBase?.contatoPeloEmail(email) ?? acharContatoPorEmail(ctx.admin, orgId, email))))
        : null;
      // O telefone manda: é a identidade da pessoa no canal em que o produto atende.
      const existente = peloTelefone ?? peloEmail;

      if (existente?.is_anonymized) {
        coletor.recusar(
          posicao,
          novo.phone_number ? "telefone" : "email",
          "este contato foi ANONIMIZADO a pedido do titular (LGPD) e não é reimportado. Tire-o da lista.",
        );
        continue;
      }

      if (existente) {
        const { patch, naoAplicados, avisos: avisosDoPatch, tambemNaEmpresa } = mudancasDoContato(existente, novo, modo, {
          empresaId,
          origem,
          agora,
          emailLivre: !peloEmail || peloEmail.id === existente.id,
          telefoneLivre: !peloTelefone || peloTelefone.id === existente.id,
        });
        avisos.push(...avisosDoPatch);
        if (naoAplicados.length > 0) {
          avisos.push(
            `A base já tem outro valor em: ${naoAplicados.join(", ")}. Mantive o que estava. ` +
              'Para substituir, repita com quando_ja_existe: "atualizar".',
          );
        }
        if (existente.is_blocked && !novo.opt_out) {
          avisos.push("Este contato está BLOQUEADO na base (pediu para não receber mensagens) e continua bloqueado.");
        }

        let mudou = false;
        let naBase: ContatoNaBase = existente;
        if (Object.keys(patch).length > 0) {
          jaNaBase?.vaiAtualizar(existente, patch);
          const { data, error } = await ctx.admin
            .from("contacts")
            .update({ ...patch, updated_at: agora })
            .eq("organization_id", orgId)
            .eq("id", existente.id)
            .select(COLUNAS)
            .maybeSingle();
          if (error || !data) {
            coletor.recusar(
              posicao,
              "(gravação)",
              error?.code === "23505"
                ? "o telefone ou o e-mail desta linha já pertence a outro contato da base."
                : `o banco recusou a atualização: ${error?.message ?? "o contato não está mais na base"}.`,
            );
            continue;
          }
          naBase = data as unknown as ContatoNaBase;
          mudou = true;
          if (patch.ai_opt_out === true) auditarSempreHumano(ctx, orgId, existente.id, requestId);
        }
        if (tambemNaEmpresa) {
          // FORK MIA (.79): mais uma empresa da pessoa, pela porta da 9034.
          jaNaBase?.vaiVincular(existente, tambemNaEmpresa);
          const { error: erroDoVinculo } = await ctx.admin.rpc("fn_mia_vincular_pessoa", {
            p_organization_id: orgId,
            p_contato_id: existente.id,
            p_empresa_id: tambemNaEmpresa,
            p_dados: {
              ...(novo.cargo ? { cargo: novo.cargo } : {}),
              ...(novo.setor ? { setor: novo.setor } : {}),
              ...(novo.papel_na_empresa ? { papel: novo.papel_na_empresa } : {}),
              ...(novo.principal_na_empresa !== null ? { principal: novo.principal_na_empresa } : {}),
            },
          });
          if (erroDoVinculo) {
            avisos.push(`Não consegui ligar o contato a esta empresa: ${erroDoVinculo.message}.`);
          } else {
            mudou = true;
            avisos.push(
              "O contato já estava em outra empresa: esta entrou como mais uma empresa dele, e a que aparece no cartão continua a mesma. " +
                'Para trocar a do cartão, repita com quando_ja_existe: "atualizar".',
            );
          }
        }
        if (novo.observacao) {
          const nota = await gravarObservacao(ctx.admin, orgId, existente.id, origem, novo.observacao, modo, jaNaBase);
          if (nota === "criou" || nota === "atualizou") mudou = true;
          if (nota === "manteve") {
            avisos.push(
              'A observação trazida deste sistema já existe com outro texto e foi mantida. Para trocar, repita com quando_ja_existe: "atualizar".',
            );
          }
        }
        if (novo.vendedor_responsavel) {
          equipe ??= await equipeQuePodeSerDona(ctx, orgId);
          const dono = await aplicarDono(ctx, orgId, naBase, novo.vendedor_responsavel, modo, equipe, jaNaBase);
          if (dono.gravou) mudou = true;
          if (dono.aviso) avisos.push(dono.aviso);
        }
        vistos.lembrar(naBase);
        coletor.registrar(posicao, mudou ? "atualizou" : "ja_estava", { id: existente.id, avisos });
        continue;
      }

      jaNaBase?.vaiCriar(empresaId);
      const { data, error } = await ctx.admin
        .from("contacts")
        .insert({
          organization_id: orgId,
          created_by_user_id: ctx.autorUserId,
          name: novo.name,
          email: novo.email,
          phone_number: novo.phone_number,
          tags: novo.tags,
          source: sourceDaImportacao(origem),
          source_metadata: {
            importacao: {
              origem,
              ...(novo.id_de_origem ? { id_de_origem: novo.id_de_origem } : {}),
              ...(novo.canal ? { canal: novo.canal } : {}),
              importado_em: agora,
            },
          },
          custom_fields: novo.custom_fields,
          empresa_id: empresaId,
          cargo: novo.cargo,
          setor: novo.setor,
          papel_na_empresa: novo.papel_na_empresa,
          principal_na_empresa: novo.principal_na_empresa ?? false,
          // Sem informação de consentimento, a coluna fica com o padrão do banco.
          ...(novo.consentimento
            ? { consent: consentDaImportacao(novo.consentimento, novo.consentimento_em ?? agora, origem, null) }
            : {}),
          ...(novo.opt_out
            ? { is_blocked: true, blocked_reason: MOTIVO_DO_OPT_OUT_IMPORTADO, blocked_at: agora }
            : {}),
          ...(novo.sempre_atendimento_humano ? { ai_opt_out: true } : {}),
        })
        .select(COLUNAS)
        .single();
      if (error || !data) {
        coletor.recusar(
          posicao,
          "(gravação)",
          error?.code === "23505"
            ? "já existe um contato com este telefone ou e-mail, gravado enquanto esta importação rodava. Repita a chamada: ele será reconhecido."
            : `o banco recusou a criação: ${error?.message ?? "sem linha"}.`,
        );
        continue;
      }
      const criado = data as unknown as ContatoNaBase;
      jaNaBase?.criou(criado.id);
      if (novo.sempre_atendimento_humano) auditarSempreHumano(ctx, orgId, criado.id, requestId);
      if (novo.observacao) await gravarObservacao(ctx.admin, orgId, criado.id, origem, novo.observacao, modo, jaNaBase);
      if (novo.vendedor_responsavel) {
        equipe ??= await equipeQuePodeSerDona(ctx, orgId);
        const dono = await aplicarDono(ctx, orgId, criado, novo.vendedor_responsavel, modo, equipe, jaNaBase);
        if (dono.aviso) avisos.push(dono.aviso);
      }
      vistos.lembrar(criado);
      coletor.registrar(posicao, "criou", { id: criado.id, avisos });
    } catch (err) {
      // O item pode ter gravado o contato antes de estourar, sem chegar a
      // `vistos`: o "não existe" e as linhas da leitura do lote deixam de valer.
      jaNaBase?.desligar();
      coletor.recusar(posicao, "(gravação)", err instanceof Error ? `${err.message}.` : "falha inesperada.");
    }
  }

  await registrarImportacao(ctx, {
    organizacao,
    ferramenta: "plataforma_importar_contatos",
    tipo: "contatos",
    origem,
    coletor,
    requestId,
    extra: { quando_ja_existe: modo },
  });

  return coletor.resultado(organizacao);
}

/**
 * A linha da tela do upstream quando a marca é ligada na ficha
 * (`contacts.always_human_marked`), com a origem. Nunca derruba a importação.
 */
function auditarSempreHumano(ctx: ContextoDaFerramenta, orgId: string, contatoId: string, requestId: string): void {
  void audit({
    action: "contacts.always_human_marked",
    actorUserId: ctx.autorUserId,
    organizationId: orgId,
    resourceType: "contact",
    resourceId: contatoId,
    requestId,
    metadata: { via: "mcp_plataforma", origem: "importacao" },
  });
}

export const FERRAMENTA_IMPORTAR_CONTATOS: FerramentaDeImportacao = {
  name: "plataforma_importar_contatos",
  description:
    "Importa CONTATOS (as pessoas) da base de outro CRM para um cliente da plataforma. É o passo 4 de uma migração: " +
    "equipe → funis → empresas → contatos → negócios → materiais. Importe as empresas antes, se os contatos têm empresa.\n\n" +
    `Teto: ${TETO_DE_CONTATOS} contatos por chamada. Lista maior: chame várias vezes; a resposta traz as contagens.\n\n` +
    "Pode ser repetida sem duplicar. O contato é reconhecido pelo TELEFONE (o mesmo número com e sem o nono dígito, com e " +
    "sem +55, com e sem máscara é a mesma pessoa) e, sem telefone, pelo E-MAIL (maiúsculas não diferenciam). Quem já existe " +
    "é atualizado, não duplicado. A resposta diz, item a item (posição começando em 1), se criou, atualizou, já estava igual " +
    "ou recusou e por quê. Contato sem telefone válido E sem e-mail é recusado. Um item ruim não derruba os outros.\n\n" +
    "O que NÃO faz: não envia mensagem, não inscreve em follow-up, não dispara automação (nem a de etiqueta), não abre conversa, " +
    "não cria empresa, não troca o telefone de quem já tem um e nunca tira o bloqueio de quem pediu para sair. Quem vier com " +
    "opt_out: true entra bloqueado para todo envio. sempre_atendimento_humano: true marca o contato para NUNCA ser atendido pela IA " +
    "(a devolução ao automático não desfaz; a importação só liga a marca, nunca a tira).\n\n" +
    "O DONO DO CONTATO: `vendedor_responsavel` (o e-mail de uma pessoa que JÁ é da equipe como atendente, gerente ou administrador) grava o vendedor " +
    "responsável pelo cliente: o negócio novo desse cliente nasce com ele, os negócios abertos sem dono passam para ele, e ele é avisado por tarefa quando o " +
    "cliente escreve numa conversa que está com outro vendedor. O dono que já existe só é trocado com quando_ja_existe: \"atualizar\".\n\n" +
    "A PESSOA (módulo Vendas B2B): o contato que vem com `empresa` é também a pessoa daquela empresa, com cargo, setor, papel e " +
    "principal (a mesma linha que a tela Pessoas cria); é por aqui que se cadastra uma pessoa pelo MCP. Pessoa sem telefone e sem " +
    "e-mail não entra. Para a planilha da tela Importações (empresas, pessoas e contatos num CSV), use plataforma_importar_planilha.\n\n" +
    "Só importe base que o cliente tem direito de usar (LGPD): pessoas com quem ele tem relação ou que consentiram.",
  inputSchema: {
    organization_id: z.string().describe("O id do cliente que recebe a base (de plataforma_listar_clientes)."),
    origem: z
      .string()
      .describe(
        'De qual sistema a base vem, em minúsculas e sem espaço (ex.: "rdstation", "pipedrive", "planilha"). ' +
          "Use sempre o mesmo nome: ele marca a origem do contato e da observação.",
      ),
    contatos: z
      .array(z.unknown())
      .describe(
        `Até ${TETO_DE_CONTATOS} contatos. Cada um: nome, telefone e/ou email (pelo menos um dos dois), etiquetas (lista), ` +
          "canal (por onde a pessoa chegou no CRM antigo), campos (objeto com campos personalizados), observacao (texto livre; " +
          "vira nota do contato, que a equipe e o agente de IA leem), empresa ({ cnpj e/ou nome, cargo, setor, papel: " +
          `${PAPEIS.join("|")}, principal: true|false }), consentimento_marketing ("concedido"|"recusado"), consentimento_em (data), ` +
          "opt_out (true = pediu para não receber mensagens), sempre_atendimento_humano (true = só uma pessoa atende, nunca a IA), vendedor_responsavel (o e-mail de quem é o DONO do contato na equipe: " +
          "o negócio novo do cliente nasce com ele, e os negócios abertos sem dono passam para ele) e id_de_origem. " +
          `Exemplo: ${JSON.stringify(EXEMPLO_DE_CONTATO)}`,
      ),
    quando_ja_existe: z
      .string()
      .optional()
      .describe(
        '"completar" (padrão): só preenche o que está vazio no contato que já existe. "atualizar": o que veio preenchido ' +
          "substitui o que havia. Nos dois, etiqueta só soma, telefone nunca é trocado e nada é apagado.",
      ),
  },
  operacao: OPERACAO_IMPORTAR_BASE,
  exemplo: { organization_id: "00000000-0000-4000-8000-000000000001", origem: "rdstation", contatos: [EXEMPLO_DE_CONTATO] },
  handler: importarContatos,
  redigirParaAuditoria: redigirLote(["organization_id", "origem", "quando_ja_existe"], ["contatos"]),
};

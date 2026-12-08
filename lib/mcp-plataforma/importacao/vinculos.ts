/**
 * VINCULAR PESSOAS A EMPRESAS — os vínculos de uma base que vem de outro CRM (.79).
 *
 * ── Por que esta ferramenta existe ────────────────────────────────────────
 *
 * Desde a empresa única (docs/fork/empresa-unica.md, protótipo aprovado em
 * 15/10/2026) uma pessoa pode estar em VÁRIAS empresas, com papel e cargo em
 * cada uma, e vários números da mesma pessoa são uma pessoa só. A importação de
 * contatos liga cada contato a UMA empresa (a da linha); CRM de origem que
 * exporta os vínculos à parte (a planilha "contatos × empresas", o contador que
 * atende três clientes, o telefone da recepção e o celular do dono) precisa de
 * uma porta própria, e a regra da casa é que peça nova do sistema ganha
 * ferramenta no MCP de plataforma na mesma versão.
 *
 * ── O que cada item faz ───────────────────────────────────────────────────
 *
 * Acha o contato (id, telefone ou e-mail) e:
 *
 *  - com `empresa_*`: liga a pessoa à empresa (id, CNPJ ou nome; a empresa
 *    precisa EXISTIR: importe com `plataforma_importar_empresas` antes), com
 *    papel, cargo, setor, principal e se é a empresa do cartão. A porta é a
 *    mesma da tela, `fn_mia_vincular_pessoa` (9034): um principal por empresa,
 *    papel na lista fechada;
 *  - com `outro_numero_*`: diz que outro contato é a MESMA pessoa
 *    (`fn_mia_juntar_numeros`): os vínculos dos dois se somam, e cada número
 *    segue com a sua conversa.
 *
 * `completar` (padrão) só preenche o que o vínculo não tem; `atualizar` troca.
 * Nos dois, nada é apagado e nenhuma mensagem sai.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { escolherContatoCanonico } from "@/lib/channels/contato-por-telefone";
import { canonicalPhoneBR, phoneLookupVariants } from "@/lib/channels/phone-variants";
import { buscaEmLotes } from "@/lib/supabase/em-lotes";
import { normalizePhoneBR } from "@/lib/webhooks/inbound";

import {
  Coletor,
  ehObjeto,
  listaDeItens,
  modoQuandoJaExiste,
  organizacaoDaImportacao,
  origemDaImportacao,
  pareceUuid,
  registrarImportacao,
  requestIdDe,
  texto,
} from "./base";
import { redigirLote } from "./auditoria";
import {
  acharContatoPorEmail,
  acharContatoPorTelefone,
  BYTES_DE_EMAILS_POR_LEITURA,
  chaveDoEmail,
  type ContatoNaBase,
} from "./contatos";
import { formaDoCnpj } from "@/lib/empresas/formato";
import { EmpresasDaBase } from "./empresas";
import { OPERACAO_IMPORTAR_BASE } from "./operacoes";
import type { ContextoDaFerramenta, FerramentaDeImportacao, ResultadoDoLote } from "./tipos";

export const TETO_DE_VINCULOS = 200;

const PAPEIS = ["decisor", "financeiro", "usuario", "influenciador", "outro"] as const;

export const EXEMPLO_DE_VINCULO = {
  contato_telefone: "(31) 90000-0700",
  empresa_cnpj: "12.345.678/0001-90",
  papel: "financeiro",
  cargo: "Contador externo",
  principal: false,
  empresa_do_cartao: false,
};

export const EXEMPLO_DE_MESMA_PESSOA = {
  contato_telefone: "(31) 90000-0101",
  outro_numero_telefone: "(31) 90000-0109",
};

interface VinculoLido {
  contato: { id: string | null; telefone: string | null; email: string | null };
  empresa: { id: string | null; cnpj: string | null; nome: string | null } | null;
  outro: { id: string | null; telefone: string | null; email: string | null } | null;
  papel: string | null;
  cargo: string | null;
  setor: string | null;
  principal: boolean | null;
  noCartao: boolean;
}

function booleano(v: unknown): boolean | null {
  if (v === true || v === "true" || v === "sim" || v === 1) return true;
  if (v === false || v === "false" || v === "nao" || v === "não" || v === 0) return false;
  return null;
}

function lerVinculo(
  item: unknown,
): { ok: true; vinculo: VinculoLido } | { ok: false; campo: string; esperado: string; exemplo?: string } {
  if (!ehObjeto(item)) {
    return { ok: false, campo: "(item)", esperado: "cada item é um objeto.", exemplo: JSON.stringify(EXEMPLO_DE_VINCULO) };
  }
  const telefoneBruto = texto(item.contato_telefone, 40);
  const contato = {
    id: pareceUuid(item.contato_id) ? (item.contato_id as string).trim() : null,
    telefone: telefoneBruto ? normalizePhoneBR(telefoneBruto) : null,
    email: texto(item.contato_email, 200)?.toLowerCase() ?? null,
  };
  if (!contato.id && !contato.telefone && !contato.email) {
    return {
      ok: false,
      campo: telefoneBruto ? "contato_telefone" : "contato",
      esperado: telefoneBruto
        ? "o telefone do contato não é um número válido (DDD + número)."
        : "diga quem é o contato: `contato_id`, `contato_telefone` ou `contato_email`.",
      exemplo: JSON.stringify(EXEMPLO_DE_VINCULO),
    };
  }

  // A forma da 9184 (letras e dígitos, maiúsculas): o alfanumérico acha a empresa (MIA-715).
  const cnpj = formaDoCnpj(texto(item.empresa_cnpj, 40));
  const empresa =
    pareceUuid(item.empresa_id) || cnpj || texto(item.empresa_nome, 200)
      ? {
          id: pareceUuid(item.empresa_id) ? (item.empresa_id as string).trim() : null,
          cnpj: cnpj.length === 14 ? cnpj : null,
          nome: texto(item.empresa_nome, 200),
        }
      : null;

  const outroTelefone = texto(item.outro_numero_telefone, 40);
  const outro =
    pareceUuid(item.outro_numero_id) || outroTelefone || texto(item.outro_numero_email, 200)
      ? {
          id: pareceUuid(item.outro_numero_id) ? (item.outro_numero_id as string).trim() : null,
          telefone: outroTelefone ? normalizePhoneBR(outroTelefone) : null,
          email: texto(item.outro_numero_email, 200)?.toLowerCase() ?? null,
        }
      : null;

  if (!empresa && !outro) {
    return {
      ok: false,
      campo: "empresa",
      esperado:
        "diga a empresa (`empresa_id`, `empresa_cnpj` ou `empresa_nome`) e/ou o outro número da mesma pessoa " +
        "(`outro_numero_telefone`, `outro_numero_email` ou `outro_numero_id`).",
      exemplo: JSON.stringify(EXEMPLO_DE_VINCULO),
    };
  }

  let papel: string | null = null;
  const papelBruto = texto(item.papel, 40)?.toLowerCase() ?? null;
  if (papelBruto) {
    const semAcento = papelBruto.normalize("NFD").replace(/[̀-ͯ]/g, "");
    if (!(PAPEIS as readonly string[]).includes(semAcento)) {
      return { ok: false, campo: "papel", esperado: `o papel é um destes: ${PAPEIS.join(", ")}.`, exemplo: '"financeiro"' };
    }
    papel = semAcento;
  }

  return {
    ok: true,
    vinculo: {
      contato,
      empresa,
      outro,
      papel,
      cargo: texto(item.cargo, 120),
      setor: texto(item.setor, 120),
      principal: item.principal === undefined || item.principal === null ? null : booleano(item.principal),
      noCartao: booleano(item.empresa_do_cartao) === true,
    },
  };
}

/** Quem o item aponta: o contato da linha, ou o outro número da mesma pessoa. */
type Quem = VinculoLido["contato"];

/** O que o item usa do contato achado. */
interface ContatoAchado {
  id: string;
  is_anonymized: boolean;
}

/** O vínculo que a pessoa já tem com a empresa, para "completar" não trocar nada. */
interface VinculoAtual {
  job_title: string | null;
  department: string | null;
  papel: string | null;
  is_primary: boolean;
}

/**
 * As LEITURAS de um item, separadas do que o item decide e grava. São duas
 * réguas com a mesma resposta: a busca por item (`buscaPorItem`, o caminho de
 * sempre) e a leitura do lote (`LeituraDoLote`, MIA-707). O laço não sabe qual
 * das duas está lendo.
 */
interface Leitor {
  acharContato(quem: Quem): Promise<ContatoAchado | null>;
  /** A pessoa de cada um dos dois números, antes de juntar. */
  pessoasDosDois(contatoId: string, outroId: string): Promise<Array<string | null>>;
  empresaPorId(id: string): Promise<string | null>;
  /** A pessoa do contato e a empresa do cartão dele. */
  pessoaECartao(contatoId: string): Promise<{ pessoaId: string | null; doCartao: string | null }>;
  vinculoAtual(empresaId: string, pessoaId: string | null): Promise<VinculoAtual | null>;
  /** Avisos de escrita, dados ANTES da escrita: a leitura do lote para de valer para o que ela toca. */
  vaiJuntar(contatoId: string, outroId: string, pessoas: ReadonlyArray<string | null>): void;
  vaiVincular(contatoId: string, pessoaId: string | null, empresaId: string, dados: Record<string, unknown>): void;
}

async function acharContato(admin: SupabaseClient, orgId: string, quem: Quem): Promise<ContatoNaBase | null> {
  if (quem.id) {
    const { data, error } = await admin
      .from("contacts")
      .select("id, is_anonymized, is_merged_into, person_id, empresa_id")
      .eq("organization_id", orgId)
      .eq("id", quem.id)
      .is("is_merged_into", null)
      .maybeSingle();
    if (error) throw new Error(`não consegui procurar o contato: ${error.message}`);
    return (data as unknown as ContatoNaBase | null) ?? null;
  }
  if (quem.telefone) {
    const achado = await acharContatoPorTelefone(admin, orgId, quem.telefone);
    if (achado) return achado;
  }
  return quem.email ? acharContatoPorEmail(admin, orgId, quem.email) : null;
}

/** A busca por item: cada leitura vai ao banco na hora. É o caminho de antes da MIA-707. */
function buscaPorItem(admin: SupabaseClient, orgId: string): Leitor {
  return {
    acharContato: (quem) => acharContato(admin, orgId, quem),
    async pessoasDosDois(contatoId, outroId) {
      const { data: antes } = await admin
        .from("contacts")
        .select("person_id")
        .eq("organization_id", orgId)
        .in("id", [contatoId, outroId]);
      return ((antes ?? []) as Array<{ person_id: string | null }>).map((p) => p.person_id);
    },
    async empresaPorId(id) {
      const { data } = await admin.from("companies").select("id").eq("organization_id", orgId).eq("id", id).maybeSingle();
      return (data as { id: string } | null)?.id ?? null;
    },
    async pessoaECartao(contatoId) {
      const { data: pessoaAtual } = await admin
        .from("contacts")
        .select("person_id, empresa_id")
        .eq("organization_id", orgId)
        .eq("id", contatoId)
        .maybeSingle();
      return {
        pessoaId: (pessoaAtual as { person_id: string | null } | null)?.person_id ?? null,
        doCartao: (pessoaAtual as { empresa_id: string | null } | null)?.empresa_id ?? null,
      };
    },
    async vinculoAtual(empresaId, pessoaId) {
      if (!pessoaId) return null;
      const { data: atual } = await admin
        .from("company_people")
        .select("job_title, department, papel, is_primary")
        .eq("organization_id", orgId)
        .eq("company_id", empresaId)
        .eq("person_id", pessoaId)
        .maybeSingle();
      return (atual as VinculoAtual | null) ?? null;
    },
    vaiJuntar: () => {},
    vaiVincular: () => {},
  };
}

const COLUNAS_DO_LOTE = "id, phone_number, email_normalized, created_at, is_anonymized, person_id, empresa_id";

interface ContatoDoLote extends ContatoAchado {
  phone_number: string | null;
  email_normalized: string | null;
  created_at: string | null;
  person_id: string | null;
  empresa_id: string | null;
}

interface VinculoDoLote extends VinculoAtual {
  person_id: string;
  company_id: string;
}

function semRepetir(valores: Iterable<string>): string[] {
  return [...new Set(valores)];
}

/**
 * O LOTE LIDO UMA VEZ por chamada (MIA-707, no padrão da MIA-495 e da MIA-505).
 *
 * Sem isto, cada item custava umas 3 idas ao banco só para ler: achar o
 * contato (uma ou duas, e o e-mail depois), reler o MESMO contato para saber a
 * pessoa e a empresa do cartão, e o vínculo da pessoa com a empresa. E repetir
 * a chamada, o que a migração manda fazer, custava quase o mesmo de novo.
 * Aqui são uma leitura por TIPO para o lote inteiro, em fatias que cabem na URL
 * (`buscaEmLotes`): os contatos pelo id, pelas grafias do telefone, pelos
 * números extras e pelo e-mail; as empresas pelo id; e os vínculos das
 * pessoas desses contatos.
 *
 * A escolha do contato é a mesma da busca por item: o principal pela régua de
 * `escolherContatoCanonico`, o dono do número extra quando o principal não
 * acha, e o e-mail mais antigo por último (`acharContato`).
 *
 * ── A linha do lote vale até a primeira escrita que a toque ────────────────
 *
 * É a mesma razão do cabeçalho de `QuemPodeJaEstarNaBase` (contatos.ts): as
 * portas da 9034 mexem em mais do que o item pediu.
 *
 *  - `fn_mia_juntar_numeros` troca a pessoa dos dois números e de todos os
 *    números da pessoa que sai, e o cartão de todos eles;
 *  - `fn_mia_vincular_pessoa` pode criar a pessoa e espelha a empresa do
 *    cartão em todas as fichas da mesma pessoa;
 *  - marcar o principal de uma empresa tira o principal de quem era (o
 *    gatilho `fn_mia_vinculo_antes`), que é OUTRA pessoa, e o espelho dela
 *    roda de novo.
 *
 * Por isso cada escrita, antes de ir ao banco, deixa "sujo" o que pode mudar:
 * os contatos, as pessoas (a de antes; a de depois, quando é nova, nunca foi
 * lida) e, no principal, a empresa e quem tem vínculo com ela. Item que
 * encosta em algo sujo faz a busca por item, que é sempre a resposta certa. O
 * que NÃO envelhece dentro da chamada: qual contato tem cada id, telefone ou
 * e-mail (nenhuma das duas portas cria, funde ou renumera contato) e quais
 * empresas existem (a ferramenta não cria empresa).
 *
 * Se a leitura do lote falhar, a chamada inteira segue item a item, como antes.
 * Fatia que volta no teto de linhas do PostgREST conta como falha
 * (`LINHAS_POR_RESPOSTA_DO_POSTGREST`).
 *
 * O que ela não cobre, como a busca por item também não cobria: outro caminho
 * gravar na mesma pessoa enquanto a chamada roda.
 */
/**
 * O teto de linhas por resposta do PostgREST: `max_rows = 1000` em
 * `supabase/config.toml`. Passou dele, a resposta vem CORTADA, sem erro e sem
 * aviso, e `buscaEmLotes` não pagina. Uma fatia que volta com tantas linhas
 * pode ter perdido algumas, e uma linha perdida aqui é pior que uma leitura que
 * falha: o vínculo que existe e não veio vira "vínculo novo", e a gravação
 * passa por cima do cargo, do setor e do papel que "completar" preservaria. O
 * caso é a pessoa com vínculo em muitas empresas (o contador, o sócio de várias),
 * numa fatia de 100 pessoas. Por isso a fatia no teto conta como leitura que
 * falhou, e a chamada segue item a item, que lê uma linha por consulta.
 */
const LINHAS_POR_RESPOSTA_DO_POSTGREST = 1000;

type RespostaDaFatia<T> = { data: T[] | null; error: { message: string } | null };

/** A consulta de uma fatia, que devolve erro quando a resposta chega no teto do PostgREST. */
function semCorte<T>(consulta: (lote: string[]) => PromiseLike<RespostaDaFatia<T>>) {
  return async (lote: string[]): Promise<RespostaDaFatia<T>> => {
    const r = await consulta(lote);
    if (!r.error && (r.data?.length ?? 0) >= LINHAS_POR_RESPOSTA_DO_POSTGREST) {
      return { data: null, error: { message: `a fatia voltou com ${r.data!.length} linhas, no teto do PostgREST` } };
    }
    return r;
  };
}

class LeituraDoLote implements Leitor {
  private readonly contatosSujos = new Set<string>();
  private readonly pessoasSujas = new Set<string>();
  private readonly empresasSujas = new Set<string>();

  private constructor(
    private readonly porItem: Leitor,
    /** Todo contato vivo da organização que o lote leu, pelo id. */
    private readonly contatos: ReadonlyMap<string, ContatoDoLote>,
    /** Os contatos vivos por `phone_number` (o principal da ficha). */
    private readonly porTelefone: ReadonlyMap<string, ContatoDoLote[]>,
    /** Número extra (forma canônica) → a ficha viva dona dele. */
    private readonly donoDoExtra: ReadonlyMap<string, string>,
    /** E-mail → o contato vivo mais antigo com ele. */
    private readonly porEmail: ReadonlyMap<string, ContatoDoLote>,
    private readonly empresas: ReadonlySet<string>,
    /** As pessoas cujos vínculos foram lidos, e os vínculos de cada uma por empresa. */
    private readonly vinculos: ReadonlyMap<string, ReadonlyMap<string, VinculoDoLote>>,
  ) {}

  /** Lê o lote. `null` quando a leitura falha: aí cada item faz a própria busca, como antes. */
  static async ler(
    admin: SupabaseClient,
    orgId: string,
    lidos: readonly VinculoLido[],
    porItem: Leitor,
  ): Promise<LeituraDoLote | null> {
    const quens = lidos.flatMap((v) => (v.outro ? [v.contato, v.outro] : [v.contato]));
    // Com id, a busca por item não olha o telefone nem o e-mail: o lote também não.
    const semId = quens.filter((q) => !q.id);
    const ids = semRepetir(quens.flatMap((q) => (q.id ? [q.id] : [])));
    const variantes = semRepetir(semId.flatMap((q) => (q.telefone ? phoneLookupVariants(q.telefone) : [])));
    const canonicos = semRepetir(variantes.map((v) => canonicalPhoneBR(v)).filter((n) => n !== ""));
    const emails = semRepetir(semId.flatMap((q) => (q.email ? [chaveDoEmail(q.email)] : [])));
    const idsDeEmpresa = semRepetir(lidos.flatMap((v) => (v.empresa?.id ? [v.empresa.id] : [])));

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
    // O extra e a ficha dona, encadeados: a dona só conta se estiver viva.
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
      const [porId, principais, comEmail, doExtra, empresas] = await Promise.all([
        contatosPor("id", ids),
        contatosPor("phone_number", variantes),
        contatosPor("email_normalized", emails, { bytesPorLote: BYTES_DE_EMAILS_POR_LEITURA }),
        donasDosExtras(),
        buscaEmLotes<{ id: string }>(
          idsDeEmpresa,
          semCorte((lote) => admin.from("companies").select("id").eq("organization_id", orgId).in("id", lote)),
        ),
      ]);
      if (porId.error || principais.error || comEmail.error || doExtra.donas.error || empresas.error) return null;

      const contatos = new Map<string, ContatoDoLote>();
      for (const c of [...porId.data, ...principais.data, ...comEmail.data, ...doExtra.donas.data]) contatos.set(c.id, c);

      const porTelefone = new Map<string, ContatoDoLote[]>();
      for (const c of principais.data) {
        if (!c.phone_number) continue;
        const lista = porTelefone.get(c.phone_number) ?? [];
        if (!lista.some((x) => x.id === c.id)) lista.push(c);
        porTelefone.set(c.phone_number, lista);
      }
      const donoDoExtra = new Map<string, string>();
      for (const e of doExtra.extras) if (contatos.has(e.contact_id)) donoDoExtra.set(e.phone_number, e.contact_id);
      // O mais antigo, como o `order("created_at").limit(1)` da busca por item.
      const porEmail = new Map<string, ContatoDoLote>();
      for (const c of comEmail.data) {
        if (!c.email_normalized) continue;
        const antes = porEmail.get(c.email_normalized);
        if (!antes || (c.created_at ?? "") < (antes.created_at ?? "")) porEmail.set(c.email_normalized, c);
      }

      const pessoas = semRepetir([...contatos.values()].flatMap((c) => (c.person_id ? [c.person_id] : [])));
      // A leitura que chega no teto de verdade: todos os vínculos de até 100 pessoas.
      const lidosDoBanco = await buscaEmLotes<VinculoDoLote>(
        pessoas,
        semCorte(
          (lote) =>
            admin
              .from("company_people")
              .select("person_id, company_id, job_title, department, papel, is_primary")
              .eq("organization_id", orgId)
              .in("person_id", lote) as unknown as PromiseLike<RespostaDaFatia<VinculoDoLote>>,
        ),
      );
      if (lidosDoBanco.error) return null;
      const vinculos = new Map<string, Map<string, VinculoDoLote>>(pessoas.map((p) => [p, new Map()]));
      for (const v of lidosDoBanco.data) vinculos.get(v.person_id)?.set(v.company_id, v);

      return new LeituraDoLote(
        porItem,
        contatos,
        porTelefone,
        donoDoExtra,
        porEmail,
        new Set(empresas.data.map((e) => e.id)),
        vinculos,
      );
    } catch {
      return null;
    }
  }

  /** A mesma escolha de `acharContatoPorTelefone`, sobre o que o lote leu. */
  private peloTelefone(telefone: string): ContatoDoLote | null {
    const variantes = phoneLookupVariants(telefone);
    if (variantes.length === 0) return null;
    const candidatos = semRepetir(variantes).flatMap((v) => this.porTelefone.get(v) ?? []);
    const principal = escolherContatoCanonico(candidatos, telefone);
    if (principal) return principal;
    for (const canonico of semRepetir(variantes.map((v) => canonicalPhoneBR(v)).filter((n) => n !== ""))) {
      const donoId = this.donoDoExtra.get(canonico);
      if (donoId) return this.contatos.get(donoId) ?? null;
    }
    return null;
  }

  private achar(quem: Quem): ContatoDoLote | null {
    if (quem.id) return this.contatos.get(quem.id) ?? null;
    if (quem.telefone) {
      const achado = this.peloTelefone(quem.telefone);
      if (achado) return achado;
    }
    return quem.email ? (this.porEmail.get(chaveDoEmail(quem.email)) ?? null) : null;
  }

  private sujo(c: ContatoDoLote): boolean {
    return this.contatosSujos.has(c.id) || (c.person_id !== null && this.pessoasSujas.has(c.person_id));
  }

  /** A linha do lote, só se nenhuma escrita a tocou. */
  private limpo(contatoId: string): ContatoDoLote | null {
    const c = this.contatos.get(contatoId);
    return c && !this.sujo(c) ? c : null;
  }

  async acharContato(quem: Quem): Promise<ContatoAchado | null> {
    const achado = this.achar(quem);
    return achado && this.sujo(achado) ? this.porItem.acharContato(quem) : achado;
  }

  async pessoasDosDois(contatoId: string, outroId: string): Promise<Array<string | null>> {
    const [a, b] = [this.limpo(contatoId), this.limpo(outroId)];
    return a && b ? [a.person_id, b.person_id] : this.porItem.pessoasDosDois(contatoId, outroId);
  }

  async empresaPorId(id: string): Promise<string | null> {
    return this.empresas.has(id) ? id : null;
  }

  async pessoaECartao(contatoId: string): Promise<{ pessoaId: string | null; doCartao: string | null }> {
    const c = this.limpo(contatoId);
    return c ? { pessoaId: c.person_id, doCartao: c.empresa_id } : this.porItem.pessoaECartao(contatoId);
  }

  async vinculoAtual(empresaId: string, pessoaId: string | null): Promise<VinculoAtual | null> {
    if (!pessoaId) return null;
    const daPessoa = this.vinculos.get(pessoaId);
    if (!daPessoa || this.pessoasSujas.has(pessoaId) || this.empresasSujas.has(empresaId)) {
      return this.porItem.vinculoAtual(empresaId, pessoaId);
    }
    const v = daPessoa.get(empresaId);
    return v ? { job_title: v.job_title, department: v.department, papel: v.papel, is_primary: v.is_primary } : null;
  }

  vaiJuntar(contatoId: string, outroId: string, pessoas: ReadonlyArray<string | null>): void {
    this.contatosSujos.add(contatoId);
    this.contatosSujos.add(outroId);
    for (const pessoa of pessoas) {
      if (!pessoa) continue;
      this.pessoasSujas.add(pessoa);
      // Os vínculos das duas se somam, e o principal de uma pode passar à outra.
      for (const empresaId of this.vinculos.get(pessoa)?.keys() ?? []) this.sujarEmpresa(empresaId);
    }
  }

  vaiVincular(contatoId: string, pessoaId: string | null, empresaId: string, dados: Record<string, unknown>): void {
    this.contatosSujos.add(contatoId);
    if (pessoaId) this.pessoasSujas.add(pessoaId);
    if (dados.principal === true) this.sujarEmpresa(empresaId);
  }

  /** O principal da empresa pode ter mudado de pessoa: os vínculos dela e quem os tem voltam ao banco. */
  private sujarEmpresa(empresaId: string): void {
    this.empresasSujas.add(empresaId);
    for (const [pessoa, daPessoa] of this.vinculos) if (daPessoa.has(empresaId)) this.pessoasSujas.add(pessoa);
  }
}

export async function vincularPessoasAEmpresas(
  ctx: ContextoDaFerramenta,
  args: Record<string, unknown>,
): Promise<ResultadoDoLote> {
  return vincular(ctx, args, { lerOLote: true });
}

/**
 * Os mesmos vínculos SEM a leitura do lote: cada item faz as próprias buscas,
 * como era antes da MIA-707. Não é ferramenta: é a régua da equivalência
 * (`tests/unit/mcp-de-migracao-vinculos-lote.test.ts`), e é também o que a
 * ferramenta faz sozinha quando a leitura do lote falha.
 */
export async function vincularPessoasAEmpresasItemAItem(
  ctx: ContextoDaFerramenta,
  args: Record<string, unknown>,
): Promise<ResultadoDoLote> {
  return vincular(ctx, args, { lerOLote: false });
}

async function vincular(
  ctx: ContextoDaFerramenta,
  args: Record<string, unknown>,
  opcoes: { lerOLote: boolean },
): Promise<ResultadoDoLote> {
  const organizacao = await organizacaoDaImportacao(ctx.admin, args.organization_id);
  const itens = listaDeItens(args, "vinculos", TETO_DE_VINCULOS, EXEMPLO_DE_VINCULO);
  const modo = modoQuandoJaExiste(args.quando_ja_existe);
  const origem = origemDaImportacao(args.origem, false);
  const requestId = requestIdDe(ctx);
  const orgId = organizacao.id;

  const coletor = new Coletor();
  let empresas: EmpresasDaBase | null = null;

  // `lerVinculo` é puro: ler tudo antes dá os contatos e as empresas do lote
  // e não muda o que cada item recebe.
  const leituras = itens.map((item) => lerVinculo(item));
  const porItem = buscaPorItem(ctx.admin, orgId);
  const leitor: Leitor =
    (opcoes.lerOLote
      ? await LeituraDoLote.ler(
          ctx.admin,
          orgId,
          leituras.flatMap((l) => (l.ok ? [l.vinculo] : [])),
          porItem,
        )
      : null) ?? porItem;

  for (let i = 0; i < itens.length; i += 1) {
    const posicao = i + 1;
    const lido = leituras[i]!;
    if (!lido.ok) {
      coletor.recusar(posicao, lido.campo, lido.esperado, lido.exemplo);
      continue;
    }
    const v = lido.vinculo;
    const avisos: string[] = [];

    try {
      const contato = await leitor.acharContato(v.contato);
      if (!contato) {
        coletor.recusar(
          posicao,
          "contato",
          "o contato não está na base. Importe-o com plataforma_importar_contatos e repita esta chamada.",
        );
        continue;
      }
      if (contato.is_anonymized) {
        coletor.recusar(posicao, "contato", "este contato foi ANONIMIZADO a pedido do titular (LGPD) e não recebe vínculo.");
        continue;
      }

      let mudou = false;

      // ── o outro número da mesma pessoa ──
      if (v.outro) {
        const outro = await leitor.acharContato(v.outro);
        if (!outro) {
          avisos.push("O outro número não está na base: os dois não foram juntados. Importe o contato e repita.");
        } else if (outro.id === contato.id) {
          avisos.push("O outro número é o mesmo contato: nada a juntar.");
        } else if (outro.is_anonymized) {
          avisos.push("O outro número foi anonimizado (LGPD) e não entra numa pessoa.");
        } else {
          const antes = await leitor.pessoasDosDois(contato.id, outro.id);
          const pessoas = new Set(antes);
          const jaEra = pessoas.size === 1 && !pessoas.has(null);
          if (!jaEra) {
            leitor.vaiJuntar(contato.id, outro.id, antes);
            const { error } = await ctx.admin.rpc("fn_mia_juntar_numeros", {
              p_organization_id: orgId,
              p_contato_id: contato.id,
              p_outro_contato_id: outro.id,
            });
            if (error) {
              coletor.recusar(posicao, "outro_numero", `o banco recusou juntar os números: ${error.message}.`);
              continue;
            }
            mudou = true;
          }
        }
      }

      // ── a empresa ──
      if (v.empresa) {
        let empresaId: string | null = null;
        if (v.empresa.id) {
          empresaId = await leitor.empresaPorId(v.empresa.id);
        } else {
          empresas ??= await EmpresasDaBase.carregar(ctx, orgId);
          empresaId = empresas.achar(v.empresa.nome, v.empresa.cnpj).empresa?.id ?? null;
        }
        if (!empresaId) {
          coletor.recusar(
            posicao,
            "empresa",
            "a empresa não está na base. Importe-a com plataforma_importar_empresas e repita esta chamada.",
          );
          continue;
        }

        // O que o vínculo já tem, para "completar" não trocar nada.
        const { pessoaId, doCartao } = await leitor.pessoaECartao(contato.id);
        const vinculo = await leitor.vinculoAtual(empresaId, pessoaId);

        const dados: Record<string, unknown> = {};
        const naoAplicados: string[] = [];
        const escalar = (chave: "cargo" | "setor" | "papel", veio: string | null, havia: string | null) => {
          if (!veio || veio === havia) return;
          if (!havia || modo === "atualizar") dados[chave] = veio;
          else naoAplicados.push(chave);
        };
        escalar("cargo", v.cargo, vinculo?.job_title ?? null);
        escalar("setor", v.setor, vinculo?.department ?? null);
        escalar("papel", v.papel, vinculo?.papel ?? null);
        if (v.principal !== null && v.principal !== (vinculo?.is_primary ?? false)) {
          // Ligar o principal é completar; desligar é trocar.
          if (v.principal || modo === "atualizar") dados.principal = v.principal;
          else naoAplicados.push("principal");
        }
        if (v.noCartao && doCartao !== empresaId) dados.no_cartao = true;

        if (naoAplicados.length > 0) {
          avisos.push(
            `O vínculo já tem outro valor em: ${naoAplicados.join(", ")}. Mantive o que estava. ` +
              'Para substituir, repita com quando_ja_existe: "atualizar".',
          );
        }
        if (!vinculo || Object.keys(dados).length > 0) {
          leitor.vaiVincular(contato.id, pessoaId, empresaId, dados);
          const { error } = await ctx.admin.rpc("fn_mia_vincular_pessoa", {
            p_organization_id: orgId,
            p_contato_id: contato.id,
            p_empresa_id: empresaId,
            p_dados: dados,
          });
          if (error) {
            coletor.recusar(posicao, "(gravação)", `o banco recusou o vínculo: ${error.message}.`);
            continue;
          }
          coletor.registrar(posicao, vinculo ? "atualizou" : "criou", { id: contato.id, avisos });
          continue;
        }
      }

      coletor.registrar(posicao, mudou ? "atualizou" : "ja_estava", { id: contato.id, avisos });
    } catch (err) {
      coletor.recusar(posicao, "(gravação)", err instanceof Error ? `${err.message}.` : "falha inesperada.");
    }
  }

  await registrarImportacao(ctx, {
    organizacao,
    ferramenta: "plataforma_vincular_pessoas_a_empresas",
    tipo: "vinculos",
    origem,
    coletor,
    requestId,
    extra: { quando_ja_existe: modo },
  });

  return coletor.resultado(organizacao);
}

export const FERRAMENTA_VINCULAR_PESSOAS_A_EMPRESAS: FerramentaDeImportacao = {
  name: "plataforma_vincular_pessoas_a_empresas",
  description:
    "Liga CONTATOS a EMPRESAS de um cliente, com papel, cargo, setor e o contato principal, e junta números que são da " +
    "MESMA pessoa. Para a base que vem de outro CRM com os vínculos à parte (a pessoa que está em duas empresas, o " +
    "contador que atende vários clientes, o telefone da recepção e o celular do dono). É um passo da migração depois " +
    "de empresas e contatos: equipe → funis → empresas → contatos → vínculos → negócios.\n\n" +
    `Teto: ${TETO_DE_VINCULOS} itens por chamada.\n\n` +
    "Cada item acha o contato pelo id, telefone ou e-mail e: (1) com a empresa (id, CNPJ ou nome; ela precisa existir), " +
    "liga a pessoa a ela: uma pessoa pode estar em várias empresas, e uma delas aparece no cartão " +
    "(`empresa_do_cartao: true` troca qual); o papel é um destes: " +
    `${PAPEIS.join(", ")}; há um principal por empresa (marcar outro tira o de antes); (2) com o outro número ` +
    "(telefone, e-mail ou id de OUTRO contato), diz que os dois são a mesma pessoa: as empresas dos dois se somam e cada " +
    "número segue com a sua conversa.\n\n" +
    "Pode ser repetida sem duplicar: a resposta diz, item a item, se criou o vínculo, atualizou, já estava ou recusou e " +
    "por quê. ANTES DE usar: as empresas e os contatos precisam estar na base (plataforma_importar_empresas e " +
    "plataforma_importar_contatos). O que NÃO faz: não cria contato nem empresa, não consulta a Receita, não apaga " +
    "vínculo e não envia nada.",
  inputSchema: {
    organization_id: z.string().describe("O id do cliente (de plataforma_listar_clientes)."),
    vinculos: z
      .array(z.unknown())
      .describe(
        `Até ${TETO_DE_VINCULOS} itens. Cada um: contato_id, contato_telefone ou contato_email (quem é); ` +
          "empresa_id, empresa_cnpj ou empresa_nome (a empresa), com papel, cargo, setor, principal (true|false) e " +
          "empresa_do_cartao (true|false); e/ou outro_numero_telefone, outro_numero_email ou outro_numero_id (outro " +
          `contato da mesma pessoa). Exemplos: ${JSON.stringify(EXEMPLO_DE_VINCULO)} e ${JSON.stringify(EXEMPLO_DE_MESMA_PESSOA)}`,
      ),
    origem: z
      .string()
      .optional()
      .describe('De qual sistema a base vem, em minúsculas e sem espaço (ex.: "rdstation"). Vai para o registro da importação.'),
    quando_ja_existe: z
      .string()
      .optional()
      .describe(
        '"completar" (padrão): só preenche o que o vínculo não tem. "atualizar": o que veio preenchido substitui o que havia. ' +
          "Nos dois, nada é apagado.",
      ),
  },
  operacao: OPERACAO_IMPORTAR_BASE,
  exemplo: {
    organization_id: "00000000-0000-4000-8000-000000000001",
    origem: "rdstation",
    vinculos: [EXEMPLO_DE_VINCULO, EXEMPLO_DE_MESMA_PESSOA],
  },
  handler: vincularPessoasAEmpresas,
  redigirParaAuditoria: redigirLote(["organization_id", "origem", "quando_ja_existe"], ["vinculos"]),
};

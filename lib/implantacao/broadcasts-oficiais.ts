/**
 * FORK MIA (MIA-552) · O BROADCAST PELO NÚMERO OFICIAL de um cliente pelo MCP
 * de plataforma, em RASCUNHO: criar, editar e tirar o rascunho, e ler os
 * disparos com o andamento. Nada daqui dispara, agenda ou cobra.
 *
 * ── O caminho da tela que isto espelha ────────────────────────────────────
 *
 *  - `app/api/v1/broadcasts/route.ts` (POST): o rascunho novo. O contrato é o
 *    `criarBroadcastSchema` (`lib/broadcast/esquemas.ts`, o mesmo da rota); a
 *    lista sai de `quemEntraNaLista` e de `peneirar`, com o nome do contato por
 *    `nomeDoContato`; o aviso de "pode disparar" sai de `podeComecar`, com o
 *    saldo de `lerSaldoDaCarteira` e o preço de `precoPorMensagemDaEmpresa`; a
 *    lista entra em blocos de 500 e, se um bloco falha, o rascunho é desfeito;
 *    a trilha é `broadcast.criado`. Criar NÃO reserva nem cobra nada: o preço
 *    gravado é a foto do que vale hoje, e o débito só nasce no envio.
 *  - `app/api/v1/broadcasts/[id]/route.ts` (PATCH, DELETE): SÓ rascunho. O
 *    contrato é o `edicaoDoBroadcastSchema`; modelo novo tem de estar
 *    APROVADO; a lista nova é lida ANTES de qualquer escrita; a velha sai antes
 *    de a nova entrar; bloco que falha zera a lista; trilhas `broadcast.editado`
 *    e `broadcast.excluido`.
 *  - `app/api/v1/broadcasts/route.ts` (GET): a leitura, com o andamento
 *    contado das linhas (`contarAndamento`).
 *
 * ── Onde o MCP diverge da rota, e por quê ─────────────────────────────────
 *
 *  - A VARIÁVEL DO NOME na remontagem: a rota usa a gravada em
 *    `valores_padrao.variavel_do_nome`, que a criação nunca grava (então
 *    remonta sem nome). Aqui vale a do pedido, senão a mesma da criação ("1"):
 *    sem isso, chamar de novo com o mesmo pedido tiraria o nome da mensagem.
 *  - Os VALORES FIXOS não se editam (a rota não aceita o campo no PATCH). O
 *    pedido com valores diferentes dos gravados é recusado, ensinando a tirar
 *    o rascunho e criar de novo.
 *  - O filtro (etiquetas, etapas, funil) não é gravado na campanha, só a lista
 *    que ele produziu. A reexecução compara a LISTA: a mesma gente com os
 *    mesmos valores é `ja_estava`, sem regravar.
 *  - // FORK MIA (M12, MIA-846) A LEITURA QUE FALHA (saldo, preço combinado,
 *    modelo) é erro da chamada, sem nada gravado PARA O ITEM, como na rota
 *    depois da D25: não há divergência nova. O que os itens anteriores da
 *    mesma chamada já gravaram fica, e a reexecução acha como `ja_estava`.
 *    Sem isso, o banco que falha viraria "saldo insuficiente", "sem preço" ou
 *    "modelo não aprovado" no rascunho.
 *
 * ── A porta do módulo e o filtro por organização ──────────────────────────
 *
 * As rotas recusam quem não tem o módulo `disparador` (`moduloLiberado`); aqui
 * é a mesma função. Toda leitura e toda escrita filtram pela organização: o
 * cliente é o `service_role`.
 *
 * ── O que fica de fora ────────────────────────────────────────────────────
 *
 * Disparar e agendar (`broadcasts/[id]/disparar`), a mídia do disparo
 * (`broadcasts/midia`, arquivo binário de até 16 MB que sobe para a Meta), o
 * preço por mensagem, o saldo e a franquia: continuam na tela ou com a Time.
 */
import { audit } from "@/lib/audit";
import { contarAndamento } from "@/lib/broadcast/andamento";
import { criarBroadcastSchema, edicaoDoBroadcastSchema } from "@/lib/broadcast/esquemas";
import { peneirar, podeComecar, type ContatoParaDisparo, type DestinatarioPlanejado, type Peneira } from "@/lib/broadcast/plano";
import { quemEntraNaLista } from "@/lib/broadcast/quem-entra-na-lista";
import { lerSaldoDaCarteira } from "@/lib/carteira/ler-saldo";
import { nomeDoContato } from "@/lib/contacts/rotulo-do-contato";
import { FRASE_DA_DEMONSTRACAO } from "@/lib/demonstracao/trava";
import { lerTodasAsPaginas } from "@/lib/leitura/todas-as-paginas";
import { Recusa } from "@/lib/mcp-plataforma/recusa";
import { moduloLiberado } from "@/lib/modulos/liberacao";
import { precoPorMensagemDaEmpresa } from "@/lib/planos-mia/preco-por-mensagem";

import { acharPorNomeOuId, chaveDoNome, mesmoConteudo, pareceUuid, type Implantacao } from "./base";

/** Quantos rascunhos (somados aos que saem) uma chamada aceita. Cada um pode montar uma lista de 50 mil. */
export const TETO_DE_BROADCASTS = 10;
/** Quantos disparos a leitura devolve: os mesmos 100 da rota. */
const TETO_DA_LEITURA = 100;
/** O bloco de destinatários por insert, o mesmo da rota (o PostgREST recusa listas enormes numa tacada). */
const BLOCO = 500;
/** A variável do nome quando o pedido não diz: o padrão do `criarBroadcastSchema`. */
const VARIAVEL_DO_NOME_PADRAO = "1";

const COLUNAS_DO_DISPARO =
  "id, nome, template_name, template_language, valores_padrao, status, preco_cents, agendado_para, iniciado_em, concluido_em, motivo_da_parada, created_at";

interface LinhaDoDisparo {
  id: string;
  nome: string;
  template_name: string;
  template_language: string;
  valores_padrao: Record<string, string> | null;
  status: string;
  preco_cents: number | null;
  agendado_para: string | null;
  iniciado_em: string | null;
  concluido_em: string | null;
  motivo_da_parada: string | null;
  created_at: string;
}

export interface BroadcastPedido {
  nome: string;
  id?: string;
  modelo?: { nome: string; idioma: string };
  valores_fixos?: Record<string, string>;
  etiquetas?: string[];
  etapas?: string[];
  funil?: string | null;
  variavel_do_nome?: string | null;
}

export interface PedidoDosBroadcasts {
  broadcasts?: BroadcastPedido[];
  tirar?: string[];
}

export interface ItemDoBroadcast {
  posicao: number;
  nome: string;
  desfecho: "criou" | "atualizou" | "ja_estava" | "tirou" | "ja_nao_estava" | "recusado";
  id?: string;
  mudancas?: string[];
  motivo?: string;
  [extra: string]: unknown;
}

/**
 * O que criar e editar devolvem, antes de ganhar posição e nome. Não sai de
 * `Omit<ItemDoBroadcast, ...>`: sobre a assinatura de índice, o `Omit` apaga
 * o `desfecho` obrigatório.
 */
interface DesfechoDoRascunho {
  desfecho: ItemDoBroadcast["desfecho"];
  id?: string;
  mudancas?: string[];
  [extra: string]: unknown;
}

// ---------------------------------------------------------------------------
// leituras
// ---------------------------------------------------------------------------

async function lerDisparos(c: Implantacao, limite = 500): Promise<LinhaDoDisparo[]> {
  const { data, error } = await c.admin
    .from("broadcasts")
    .select(COLUNAS_DO_DISPARO)
    .eq("organization_id", c.orgId)
    .order("created_at", { ascending: false })
    .limit(limite);
  if (error) throw new Error(`não consegui ler os disparos: ${error.message}`);
  return (data ?? []) as unknown as LinhaDoDisparo[];
}

async function broadcastContratado(c: Implantacao): Promise<boolean> {
  return moduloLiberado(c.admin, c.orgId, "disparador");
}

async function exigirBroadcast(c: Implantacao): Promise<void> {
  if (await broadcastContratado(c)) return;
  throw new Recusa(
    "O Broadcast (módulo `disparador`) não está contratado para esta empresa: a tela e a API recusam o disparo oficial. " +
      "Libere o módulo com plataforma_liberar_modulo (ou pelo plano da assinatura) e chame de novo. Nada foi gravado.",
  );
}

interface Referencias {
  funis: Array<{ id: string; name: string }>;
  etapas: Array<{ id: string; name: string; pipeline_id: string }>;
}

async function lerReferencias(c: Implantacao, itens: readonly BroadcastPedido[]): Promise<Referencias> {
  const precisa = itens.some((i) => (i.etapas?.length ?? 0) > 0 || (i.funil !== undefined && i.funil !== null));
  if (!precisa) return { funis: [], etapas: [] };
  const [funis, etapas] = await Promise.all([
    c.admin.from("crm_pipelines").select("id, name").eq("organization_id", c.orgId).eq("is_archived", false),
    c.admin.from("crm_stages").select("id, name, pipeline_id").eq("organization_id", c.orgId).eq("is_archived", false),
  ]);
  if (funis.error) throw new Error(`não consegui ler os funis: ${funis.error.message}`);
  if (etapas.error) throw new Error(`não consegui ler as etapas: ${etapas.error.message}`);
  return {
    funis: (funis.data ?? []) as Referencias["funis"],
    etapas: (etapas.data ?? []) as Referencias["etapas"],
  };
}

/** O filtro do pedido em ids, como a rota recebe. O funil e as etapas vêm por nome ou id. */
function filtroEmIds(item: BroadcastPedido, refs: Referencias): { tags?: string[]; etapas?: string[]; funil?: string | null } {
  const filtro: { tags?: string[]; etapas?: string[]; funil?: string | null } = {};
  if (item.etiquetas !== undefined) filtro.tags = item.etiquetas;
  let funilId: string | null | undefined;
  if (item.funil === null) funilId = null;
  else if (item.funil !== undefined) {
    funilId = acharPorNomeOuId(refs.funis, item.funil, (f) => f.name, {
      singular: "funil",
      comoListar: "Veja os funis em plataforma_ver_funis.",
    }).id;
  }
  if (funilId !== undefined) filtro.funil = funilId;
  if (item.etapas !== undefined) {
    const daqui = funilId ? refs.etapas.filter((e) => e.pipeline_id === funilId) : refs.etapas;
    filtro.etapas = item.etapas.map(
      (ref) =>
        acharPorNomeOuId(daqui, ref, (e) => e.name, {
          singular: "etapa",
          comoListar: funilId
            ? "Veja as etapas deste funil em plataforma_ver_funis."
            : "Diga também o `funil`: com ele a etapa é achada pelo nome só dentro daquele funil (plataforma_ver_funis).",
        }).id,
    );
  }
  return filtro;
}

/** A primeira falha do contrato, em português, com o campo do pedido. */
const CAMPO_DO_PEDIDO: Record<string, string> = {
  nome: "nome",
  template_name: "modelo.nome",
  template_language: "modelo.idioma",
  valores_padrao: "valores_fixos",
  tags: "etiquetas",
  etapas: "etapas",
  funil: "funil",
  variavel_do_nome: "variavel_do_nome",
};

function primeiraFalha(erro: { issues: ReadonlyArray<{ path: ReadonlyArray<PropertyKey>; message: string }> }): string {
  const i = erro.issues[0];
  if (!i) return "o pedido não passou no contrato da tela.";
  const campo = CAMPO_DO_PEDIDO[String(i.path[0] ?? "")] ?? i.path.join(".");
  return campo ? `\`${campo}\`: ${i.message}` : i.message;
}

// ---------------------------------------------------------------------------
// a lista (a mesma conta das duas rotas)
// ---------------------------------------------------------------------------

async function montarLista(
  c: Implantacao,
  filtro: { tags: string[]; etapas: string[]; funil?: string | null },
  variavel: string | null,
): Promise<{ peneira: Peneira; semNegocioNaEtapa: number }> {
  const lista = await quemEntraNaLista(c.admin, c.orgId, filtro);
  if (!lista.ok) {
    // Acima do teto não é falha do banco: é pedido que tem de ser dividido.
    if (lista.acimaDoTeto) throw new Recusa(`${lista.erro} Nada foi gravado.`);
    throw new Error(`não consegui montar a lista: ${lista.erro}`);
  }
  // O nome que vai na mensagem é o de `nomeDoContato`, nunca um identificador técnico: este texto chega ao contato.
  const peneira = peneirar((lista.contatos ?? []) as ContatoParaDisparo[], (ct) =>
    variavel ? { [variavel]: nomeDoContato(ct) ?? "tudo bem" } : {},
  );
  return { peneira, semNegocioNaEtapa: lista.semNegocioNaEtapa ?? 0 };
}

function foraDaLista(peneira: Peneira, semNegocioNaEtapa: number) {
  return {
    sem_telefone: peneira.semTelefone,
    repetidos: peneira.repetidos,
    pediram_para_sair: peneira.semConsentimento,
    pessoais: peneira.pessoais,
    sem_negocio_na_etapa: semNegocioNaEtapa,
  };
}

/** A lista como conjunto comparável: quem, para qual telefone, com quais valores. */
function assinaturaDaLista(linhas: ReadonlyArray<{ contactId: string | null; phoneE164: string; valores: unknown }>): string[] {
  return linhas.map((l) => JSON.stringify([l.contactId ?? null, l.phoneE164, l.valores ?? {}])).sort();
}

async function lerListaGravada(c: Implantacao, broadcastId: string): Promise<DestinatarioPlanejado[]> {
  const lido = await lerTodasAsPaginas<{ contact_id: string | null; phone_e164: string; valores: Record<string, string> | null }>(
    (de, ate, pedirContagem) =>
      c.admin
        .from("broadcast_recipients")
        .select("id, contact_id, phone_e164, valores", pedirContagem ? { count: "exact" } : undefined)
        .eq("organization_id", c.orgId)
        .eq("broadcast_id", broadcastId)
        .order("id")
        .range(de, ate),
    { paginasMaximas: 60 },
  );
  if (lido.erro) throw new Error(`não consegui ler a lista gravada: ${lido.erro}`);
  return lido.linhas.map((l) => ({ contactId: l.contact_id, phoneE164: l.phone_e164, valores: l.valores ?? {} }));
}

/** Grava a lista em blocos. Devolve `false` se um bloco foi recusado (quem chama decide o que desfazer). */
async function gravarLista(c: Implantacao, broadcastId: string, enviar: readonly DestinatarioPlanejado[]): Promise<boolean> {
  for (let i = 0; i < enviar.length; i += BLOCO) {
    const bloco = enviar.slice(i, i + BLOCO).map((d) => ({
      organization_id: c.orgId,
      broadcast_id: broadcastId,
      contact_id: d.contactId,
      phone_e164: d.phoneE164,
      valores: d.valores,
    }));
    const { error } = await c.admin.from("broadcast_recipients").insert(bloco);
    if (error) return false;
  }
  return true;
}

async function apagarLista(c: Implantacao, broadcastId: string) {
  return c.admin.from("broadcast_recipients").delete().eq("organization_id", c.orgId).eq("broadcast_id", broadcastId);
}

// ---------------------------------------------------------------------------
// criar (o POST)
// ---------------------------------------------------------------------------

const FRASE_DO_MOTIVO: Record<string, string> = {
  lista_vazia: "a lista ficou vazia: ninguém passou no filtro e na peneira.",
  sem_canal: "a empresa não tem o número oficial conectado.",
  template_nao_aprovado:
    "o modelo não está APROVADO no espelho da Meta (ou ainda não foi sincronizado). Veja plataforma_ver_configuracao, seção modelos_aprovados.",
  numero_em_risco: "o número oficial está com a qualidade em vermelho na Meta.",
  sem_preco_acordado: "a empresa não tem preço por mensagem (nem combinado, nem do plano). Preço é decisão da Time, fora desta ferramenta.",
  saldo_insuficiente: "o saldo da carteira não cobre a lista. Crédito é com a empresa, em Configurações › Créditos.",
};

interface Contexto {
  saldoCents?: number;
  precoCents?: number | null;
}

async function saldoEPreco(c: Implantacao, ctx: Contexto): Promise<{ saldoCents: number; precoCents: number | null }> {
  if (ctx.saldoCents === undefined) {
    const [saldo, { data: preco, error: erroDoPreco }] = await Promise.all([
      lerSaldoDaCarteira(c.admin, c.orgId),
      c.admin.from("tenant_broadcast_pricing").select("preco_por_mensagem_cents").eq("organization_id", c.orgId).maybeSingle(),
    ]);
    // A leitura que falha não vira "saldo insuficiente" nem "sem preço": quem implanta repassaria o conselho errado.
    if (saldo.erro) throw new Error(`não consegui ler o saldo da carteira: ${saldo.erro}`);
    if (erroDoPreco) throw new Error(`não consegui ler o preço combinado: ${erroDoPreco.message}`);
    const combinado = (preco as { preco_por_mensagem_cents?: number | null } | null)?.preco_por_mensagem_cents;
    const precoCents = (
      await precoPorMensagemDaEmpresa(c.admin, c.orgId, combinado === null || combinado === undefined ? null : Number(combinado))
    ).cents;
    // O cache só guarda o que foi lido de verdade.
    ctx.saldoCents = saldo.saldo_cents;
    ctx.precoCents = precoCents;
  }
  return { saldoCents: ctx.saldoCents, precoCents: ctx.precoCents ?? null };
}

async function statusDoModelo(c: Implantacao, nome: string, idioma: string): Promise<string | null> {
  const { data, error } = await c.admin
    .from("meta_templates")
    .select("status")
    .eq("organization_id", c.orgId)
    .eq("name", nome)
    .eq("language", idioma)
    .maybeSingle();
  // `Error`, não `Recusa`: o pedido não está errado, e o modelo não foi reprovado.
  if (error) throw new Error(`não consegui ler o modelo «${nome}»: ${error.message}`);
  return ((data as { status?: string } | null)?.status ?? null) as string | null;
}

async function criarRascunho(
  c: Implantacao,
  item: BroadcastPedido,
  refs: Referencias,
  ctx: Contexto,
): Promise<DesfechoDoRascunho> {
  if (!item.modelo) {
    throw new Recusa(
      "diga o `modelo` (nome e idioma de um modelo aprovado da Meta): o disparo oficial só sai com modelo aprovado. " +
        "Veja os aprovados em plataforma_ver_configuracao, seção modelos_aprovados.",
    );
  }
  const filtro = filtroEmIds(item, refs);
  const lido = criarBroadcastSchema.safeParse({
    nome: item.nome,
    template_name: item.modelo.nome,
    template_language: item.modelo.idioma,
    ...(item.valores_fixos !== undefined ? { valores_padrao: item.valores_fixos } : {}),
    ...filtro,
    ...(item.variavel_do_nome !== undefined ? { variavel_do_nome: item.variavel_do_nome } : {}),
  });
  if (!lido.success) throw new Recusa(primeiraFalha(lido.error));
  const dados = lido.data;

  const status = await statusDoModelo(c, dados.template_name, dados.template_language);
  const { peneira, semNegocioNaEtapa } = await montarLista(
    c,
    { tags: dados.tags, etapas: dados.etapas, funil: dados.funil },
    dados.variavel_do_nome,
  );
  const { saldoCents, precoCents } = await saldoEPreco(c, ctx);
  const veredicto = podeComecar({
    destinatarios: peneira.enviar.length,
    saldoCents,
    precoPorMensagemCents: precoCents,
    templateAprovado: status === "APPROVED",
    temCanal: true, // o motor confere de novo na hora; aqui é só o aviso cedo, como na rota
    qualidade: "UNKNOWN",
  });

  const { data: criada, error } = await c.admin
    .from("broadcasts")
    .insert({
      organization_id: c.orgId,
      nome: dados.nome,
      template_name: dados.template_name,
      template_language: dados.template_language,
      valores_padrao: dados.valores_padrao,
      status: "rascunho",
      preco_cents: precoCents,
      created_by: c.autorUserId,
    })
    .select("id")
    .single();
  if (error || !criada) throw new Error(`não consegui criar o rascunho: ${error?.message ?? "sem linha"}`);
  const id = (criada as { id: string }).id;

  if (!(await gravarLista(c, id, peneira.enviar))) {
    // Lista pela metade deixaria o rascunho com MENOS gente do que a resposta diz: desfaz tudo, como a rota.
    await apagarLista(c, id);
    await c.admin.from("broadcasts").delete().eq("organization_id", c.orgId).eq("id", id);
    throw new Recusa("não consegui gravar a lista de destinatários, e o rascunho não foi criado. Chame de novo.");
  }

  const fora = foraDaLista(peneira, semNegocioNaEtapa);
  void audit({
    action: "broadcast.criado",
    actorUserId: c.autorUserId,
    organizationId: c.orgId,
    requestId: c.requestId,
    metadata: {
      broadcast_id: id,
      destinatarios: peneira.enviar.length,
      template: dados.template_name,
      filtro: { etiquetas: dados.tags, etapas: dados.etapas, ...(dados.funil ? { funil: dados.funil } : {}) },
      fora,
      via: "mcp_plataforma",
    },
  });

  return {
    desfecho: "criou",
    id,
    destinatarios: peneira.enviar.length,
    fora,
    pode_disparar: veredicto.pode,
    ...(veredicto.motivo ? { por_que_nao_pode: FRASE_DO_MOTIVO[veredicto.motivo] ?? veredicto.motivo } : {}),
    falta_cents: veredicto.trava?.falta_cents ?? null,
    custo_estimado_cents: precoCents === null ? null : precoCents * peneira.enviar.length,
  };
}

// ---------------------------------------------------------------------------
// editar (o PATCH, só rascunho)
// ---------------------------------------------------------------------------

async function editarRascunho(
  c: Implantacao,
  atual: LinhaDoDisparo,
  item: BroadcastPedido,
  refs: Referencias,
): Promise<DesfechoDoRascunho> {
  if (item.valores_fixos !== undefined && !mesmoConteudo(item.valores_fixos, atual.valores_padrao ?? {})) {
    throw new Recusa(
      `os valores fixos de «${atual.nome}» não se editam (a tela também não edita). Tire o rascunho com \`tirar\` e crie de novo com os valores novos.`,
    );
  }
  const filtro = filtroEmIds(item, refs);
  const remonta = filtro.tags !== undefined || filtro.etapas !== undefined || filtro.funil !== undefined;
  if (!remonta && item.variavel_do_nome !== undefined) {
    throw new Recusa(
      "a variável do nome só muda remontando a lista: mande também o filtro (`etiquetas`, `etapas` ou `funil`), mesmo que seja o de antes.",
    );
  }

  const corpo: Record<string, unknown> = {};
  if (item.nome.trim() !== atual.nome) corpo.nome = item.nome.trim();
  if (item.modelo && (item.modelo.nome !== atual.template_name || item.modelo.idioma !== atual.template_language)) {
    corpo.template_name = item.modelo.nome;
    corpo.template_language = item.modelo.idioma;
  }
  if (remonta) {
    // `null` é "sem nome na mensagem", e vale; ausente é o padrão da criação.
    Object.assign(corpo, filtro, {
      variavel_do_nome: item.variavel_do_nome === undefined ? VARIAVEL_DO_NOME_PADRAO : item.variavel_do_nome,
    });
  }
  if (Object.keys(corpo).length === 0) return { desfecho: "ja_estava", id: atual.id };

  const lido = edicaoDoBroadcastSchema.safeParse(corpo);
  if (!lido.success) throw new Recusa(primeiraFalha(lido.error));
  const dados = lido.data;

  // Modelo novo tem de estar APROVADO, conferido aqui como na rota: a Meta reprova depois de aprovar.
  if (dados.template_name && dados.template_language) {
    const status = await statusDoModelo(c, dados.template_name, dados.template_language);
    if (status !== "APPROVED") {
      throw new Recusa(
        status
          ? `o modelo «${dados.template_name}» está ${status}, e só aprovado pode ser disparado. Nada foi gravado.`
          : `o modelo «${dados.template_name}» (${dados.template_language}) não está no espelho da Meta: sincronize os modelos antes. Nada foi gravado.`,
      );
    }
  }

  // A lista nova é lida ANTES de qualquer escrita: recusada, nada da edição é gravado.
  let novaLista: { peneira: Peneira; semNegocioNaEtapa: number } | null = null;
  let mudouALista = false;
  if (remonta) {
    novaLista = await montarLista(
      c,
      { tags: dados.tags ?? [], etapas: dados.etapas ?? [], funil: dados.funil },
      dados.variavel_do_nome ?? null,
    );
    const gravada = await lerListaGravada(c, atual.id);
    mudouALista = !mesmoConteudo(assinaturaDaLista(gravada), assinaturaDaLista(novaLista.peneira.enviar));
  }

  const patch: Record<string, unknown> = {};
  if (dados.nome !== undefined) patch.nome = dados.nome;
  if (dados.template_name !== undefined) patch.template_name = dados.template_name;
  if (dados.template_language !== undefined) patch.template_language = dados.template_language;
  if (Object.keys(patch).length === 0 && !mudouALista) return { desfecho: "ja_estava", id: atual.id };

  if (Object.keys(patch).length > 0) {
    const { error } = await c.admin.from("broadcasts").update(patch).eq("organization_id", c.orgId).eq("id", atual.id);
    if (error) throw new Error(`não consegui salvar o rascunho: ${error.message}`);
  }

  if (mudouALista && novaLista) {
    // A velha SAI antes de a nova entrar: sem isso o remonte viraria acréscimo.
    const { error: erroAoLimpar } = await apagarLista(c, atual.id);
    if (erroAoLimpar) throw new Error(`não consegui remontar a lista: ${erroAoLimpar.message}`);
    if (!(await gravarLista(c, atual.id, novaLista.peneira.enviar))) {
      // A velha já saiu: o lado seguro é ficar sem ninguém (rascunho vazio não dispara), como a rota.
      await apagarLista(c, atual.id);
      throw new Recusa(
        "não consegui gravar a lista nova, e o rascunho ficou sem destinatários. Chame de novo com o mesmo filtro para remontar.",
      );
    }
  }

  const mudancas = [
    ...(patch.nome !== undefined ? ["nome"] : []),
    ...(patch.template_name !== undefined ? ["modelo"] : []),
    ...(mudouALista ? ["lista"] : []),
  ];
  void audit({
    action: "broadcast.editado",
    actorUserId: c.autorUserId,
    organizationId: c.orgId,
    requestId: c.requestId,
    metadata: { broadcast_id: atual.id, campos: Object.keys(dados), remontou: mudouALista, via: "mcp_plataforma" },
  });

  return {
    desfecho: "atualizou",
    id: atual.id,
    mudancas,
    ...(mudouALista && novaLista
      ? { destinatarios: novaLista.peneira.enviar.length, fora: foraDaLista(novaLista.peneira, novaLista.semNegocioNaEtapa) }
      : {}),
  };
}

// ---------------------------------------------------------------------------
// garantir (criar, editar e tirar)
// ---------------------------------------------------------------------------

function recusaPorEstado(d: LinhaDoDisparo): Recusa {
  return new Recusa(
    d.status === "pausada"
      ? `«${d.nome}» está pausado, e pausado é disparo que já enviou parte: o que saiu não volta atrás. O MCP só mexe em rascunho.`
      : `«${d.nome}» está ${d.status}: já saiu mensagem e já houve cobrança, então ele virou a explicação do extrato. O MCP só mexe em rascunho; para um disparo novo, use outro nome.`,
  );
}

/** O disparo pelo `id` ou pelo nome. Com o nome, o rascunho vence; dois rascunhos de mesmo nome pedem o id. */
function acharDisparo(existentes: readonly LinhaDoDisparo[], nome: string, id?: string): LinhaDoDisparo | undefined {
  if (id !== undefined) {
    if (!pareceUuid(id)) throw new Recusa("`id` precisa ser o id do disparo, de plataforma_ver_configuracao, seção broadcasts.");
    const porId = existentes.find((x) => x.id === id);
    if (!porId) throw new Recusa("não há disparo com esse `id` neste cliente. Veja em plataforma_ver_configuracao, seção broadcasts.");
    return porId;
  }
  const chave = chaveDoNome(nome);
  const mesmoNome = existentes.filter((x) => chaveDoNome(x.nome) === chave);
  const rascunhos = mesmoNome.filter((x) => x.status === "rascunho");
  if (rascunhos.length > 1) {
    throw new Recusa(`há ${rascunhos.length} rascunhos chamados «${nome}». Diga qual em \`id\`: ${rascunhos.map((x) => x.id).join(", ")}.`);
  }
  return rascunhos[0] ?? mesmoNome[0];
}

export async function garantirBroadcastsOficiais(
  c: Implantacao,
  pedido: PedidoDosBroadcasts,
  demonstracao: boolean,
): Promise<Record<string, unknown>> {
  const itens = pedido.broadcasts ?? [];
  const tirar = pedido.tirar ?? [];
  if (itens.length === 0 && tirar.length === 0) {
    throw new Recusa(
      "Informe `broadcasts` (os rascunhos a criar ou editar) ou `tirar` (nomes ou ids de rascunhos a apagar). " +
        "Veja o que já existe em plataforma_ver_configuracao, seção broadcasts.",
    );
  }
  if (itens.length + tirar.length > TETO_DE_BROADCASTS) {
    throw new Recusa(`\`broadcasts\` e \`tirar\` aceitam até ${TETO_DE_BROADCASTS} itens por chamada, somados. Nada foi gravado.`);
  }
  await exigirBroadcast(c);

  const existentes = await lerDisparos(c);
  const refs = await lerReferencias(c, itens);
  const ctx: Contexto = {};
  const vistos = new Set<string>();
  const saida: ItemDoBroadcast[] = [];

  for (const [i, item] of itens.entries()) {
    const nome = typeof item.nome === "string" ? item.nome.trim() : "";
    const base = { posicao: i + 1, nome };
    try {
      if (demonstracao) {
        throw new Recusa(
          `${FRASE_DA_DEMONSTRACAO} A demonstração não tem número oficial, e o disparo não teria por onde sair.`,
        );
      }
      if (!nome) throw new Recusa("diga o `nome` do disparo: é por ele que a segunda chamada acha o mesmo rascunho.");
      const chave = chaveDoNome(nome);
      if (vistos.has(chave)) throw new Recusa(`o nome «${nome}» aparece duas vezes nesta lista.`);
      vistos.add(chave);

      const atual = acharDisparo(existentes, nome, item.id);
      if (atual && atual.status !== "rascunho") throw recusaPorEstado(atual);
      if (!atual) {
        const r = await criarRascunho(c, { ...item, nome }, refs, ctx);
        existentes.unshift({ id: r.id, nome, status: "rascunho" } as LinhaDoDisparo);
        saida.push({ ...base, ...r });
        continue;
      }
      saida.push({ ...base, ...(await editarRascunho(c, atual, { ...item, nome }, refs)) });
    } catch (err) {
      if (!(err instanceof Recusa)) throw err;
      saida.push({ ...base, desfecho: "recusado", motivo: `broadcast ${i + 1}: ${err.message}` });
    }
  }

  const tirados: ItemDoBroadcast[] = [];
  for (const [i, ref] of tirar.entries()) {
    const nome = typeof ref === "string" ? ref.trim() : "";
    const base = { posicao: i + 1, nome };
    try {
      const alvo = pareceUuid(nome) ? existentes.find((x) => x.id === nome) : acharDisparo(existentes, nome);
      if (!alvo) {
        tirados.push({ ...base, desfecho: "ja_nao_estava" });
        continue;
      }
      if (alvo.status !== "rascunho") throw recusaPorEstado(alvo);
      // Destinatários primeiro, como a rota: não depender do cascade para a ordem.
      await apagarLista(c, alvo.id);
      const { error } = await c.admin.from("broadcasts").delete().eq("organization_id", c.orgId).eq("id", alvo.id);
      if (error) throw new Error(`não consegui apagar o rascunho: ${error.message}`);
      existentes.splice(existentes.indexOf(alvo), 1);
      void audit({
        action: "broadcast.excluido",
        actorUserId: c.autorUserId,
        organizationId: c.orgId,
        requestId: c.requestId,
        metadata: { broadcast_id: alvo.id, nome: alvo.nome, via: "mcp_plataforma" },
      });
      tirados.push({ ...base, desfecho: "tirou", id: alvo.id });
    } catch (err) {
      if (!(err instanceof Recusa)) throw err;
      tirados.push({ ...base, desfecho: "recusado", motivo: `tirar ${i + 1}: ${err.message}` });
    }
  }

  const todos = [...saida, ...tirados];
  const conta = (d: ItemDoBroadcast["desfecho"]) => todos.filter((x) => x.desfecho === d).length;
  return {
    criados: conta("criou"),
    atualizados: conta("atualizou"),
    ja_estavam: conta("ja_estava"),
    tirados: conta("tirou"),
    recusados: conta("recusado"),
    ...(saida.length > 0 ? { broadcasts: saida } : {}),
    ...(tirados.length > 0 ? { tirar: tirados } : {}),
    lembrete:
      "Nada foi enviado nem cobrado. O rascunho só sai pela tela (Broadcast › Número oficial): disparar ou agendar é de uma pessoa da empresa, " +
      "e a mídia do disparo (imagem, vídeo ou PDF) também se sobe por lá.",
  };
}

// ---------------------------------------------------------------------------
// ver (o GET)
// ---------------------------------------------------------------------------

export async function verBroadcastsOficiais(c: Implantacao): Promise<Record<string, unknown>> {
  if (!(await broadcastContratado(c))) {
    return {
      broadcast_contratado: false,
      aviso: "O Broadcast (módulo `disparador`) não está contratado: a empresa não vê o disparo oficial. Libere com plataforma_liberar_modulo.",
      disparos: [],
    };
  }
  const disparos = await lerDisparos(c, TETO_DA_LEITURA);
  // O andamento sai das LINHAS, contado no banco, como na rota.
  const andamento = await contarAndamento(c.admin, c.orgId, disparos.map((d) => d.id));
  if (!andamento.ok) throw new Error(`não consegui contar o andamento: ${andamento.erro}`);
  return {
    broadcast_contratado: true,
    ...(disparos.length >= TETO_DA_LEITURA ? { aviso: `Só os ${TETO_DA_LEITURA} mais recentes.` } : {}),
    disparos: disparos.map((d) => ({
      id: d.id,
      nome: d.nome,
      situacao: d.status,
      editavel_pelo_mcp: d.status === "rascunho",
      modelo: { nome: d.template_name, idioma: d.template_language },
      valores_fixos: d.valores_padrao ?? {},
      preco_cents: d.preco_cents,
      agendado_para: d.agendado_para,
      iniciado_em: d.iniciado_em,
      concluido_em: d.concluido_em,
      motivo_da_parada: d.motivo_da_parada,
      criado_em: d.created_at,
      andamento: andamento.porCampanha.get(d.id) ?? { total: 0 },
    })),
  };
}

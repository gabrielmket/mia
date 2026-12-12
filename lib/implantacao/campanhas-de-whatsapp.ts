/**
 * FORK MIA (MIA-547) · AS CAMPANHAS DE WHATSAPP de um cliente pelo MCP de
 * plataforma: o RASCUNHO, os TEXTOS SALVOS (os modelos de campanha), a PRÉVIA
 * do público e a LISTA DE EXCLUSÃO. Nada daqui dispara, agenda, pausa ou cancela.
 *
 * ── O caminho da tela que isto espelha ────────────────────────────────────
 *
 *  - `app/api/v1/campaigns/route.ts` (POST): o rascunho novo. O contrato é o
 *    `criarCampanhaSchema`; o conteúdo segue o número (`lerModoDoCanal` e
 *    `decidirConteudo`: texto livre no número por QR, modelo aprovado e
 *    conferido no oficial); a velocidade segue o conteúdo (`decidirVelocidade`:
 *    rápida e broadcast só com modelo); o rodízio por `gravarPool`; a trilha
 *    `campaign.created`.
 *  - `app/api/v1/campaigns/[id]/route.ts` (PATCH): a edição, SÓ de rascunho
 *    (`ehEditavel`). A rota aceita mudar o ritmo de uma campanha que já saiu do
 *    rascunho; o MCP não (a regra da MIA-547: o que muda o envio é decisão de
 *    pessoa, na tela). O resto é o mesmo: `editarCampanhaSchema`, a base legal
 *    com LIA, a versão do conteúdo que sobe quando o texto ou o modelo mudam, e
 *    o comparar-e-trocar no estado conferido. Editar rascunho não audita, como
 *    na rota.
 *  - `app/api/v1/campaigns/preview/route.ts` (POST, não grava): `previaSchema`
 *    e `preverAudiencia`, a mesma conta da preparação. Da resposta da rota sai
 *    a AMOSTRA de nomes: o MCP devolve só contagens (nome de contato não sai
 *    pelo MCP de plataforma).
 *  - `app/api/v1/campaign-templates/route.ts` (POST) e `[id]` (PATCH, DELETE):
 *    os textos salvos, com `criarTemplateSchema` e `editarTemplateSchema`.
 *  - `app/api/v1/campaign-suppressions/route.ts` (POST): o número na lista de
 *    exclusão, como HASH (`hashDoEndereco`), com os últimos dígitos
 *    (`finalDoEndereco`), o contato conferido na organização e a trilha
 *    `campaign.suppression_added` sem o telefone.
 *
 * ── A porta do módulo (FORK MIA, .58) ─────────────────────────────────────
 *
 * As rotas de campanha passam o `resource` (`campaigns`, `campaign_templates`,
 * `campaign_suppressions`) ao `requireRole`, e a trava do fork
 * (`recusaPorModulo`) recusa com 403 quem não tem o Broadcast contratado
 * (`moduloExigidoPeloRecurso` e `moduloLiberado`). Aqui é a mesma pergunta, com
 * as mesmas duas funções: sem o módulo, escrever e a prévia recusam ensinando a
 * liberar; a leitura responde vazia com `broadcast_contratado: false`.
 *
 * A rota escreve com o cliente admin e `organization_id` explícito; aqui
 * também (o cliente é o `service_role`): toda leitura e toda escrita filtram
 * pela organização.
 *
 * ── A chave da reexecução ─────────────────────────────────────────────────
 *
 * Rascunho e texto salvo são achados pelo NOME (sem acento e sem caixa). O
 * mesmo pedido de novo responde `ja_estava` sem escrever. O nome de campanha
 * não é único no banco: com dois rascunhos de mesmo nome, a recusa pede o `id`.
 * O número da lista de exclusão é achado pelo hash: já estar lá é `ja_estava`.
 *
 * ── O que fica de fora ────────────────────────────────────────────────────
 *
 * Preparar, iniciar, agendar, pausar, retomar, cancelar, duplicar e testar
 * (`campaigns/[id]/[acao]`), o ritmo de campanha fora do rascunho e tirar
 * número da lista de exclusão (`campaign-suppressions/[id]`): continuam na
 * tela. Quem pediu para sair não volta pelo MCP.
 */
import { audit } from "@/lib/audit";
import { FILTRO_VAZIO } from "@/lib/campanhas/audiencia";
import {
  camposDeGravacao,
  decidirConteudo,
  decidirVelocidade,
  fraseDaRecusa,
  lerModoDoCanal,
} from "@/lib/campanhas/conteudo-do-canal";
import { enderecoValido, finalDoEndereco, hashDoEndereco } from "@/lib/campanhas/exclusoes";
import { ehEditavel } from "@/lib/campanhas/maquina-de-estados";
import { colunasDaMidia, lerMidiaDaCampanha } from "@/lib/campanhas/midia";
import { variaveisDaCampanhaSchema } from "@/lib/campanhas/modelo";
import { conferirModeloDaCampanha } from "@/lib/campanhas/modelo-da-conexao";
import { gravarPool, lerPoolExtra } from "@/lib/campanhas/pool-de-numeros";
import { filtroGuardado, preverAudiencia, type ModeloPreparado } from "@/lib/campanhas/preparacao";
import {
  criarCampanhaSchema,
  criarExclusaoSchema,
  criarTemplateSchema,
  editarCampanhaSchema,
  editarTemplateSchema,
  LIMITE_DO_TEXTO_DO_WHATSAPP,
  previaSchema,
} from "@/lib/campanhas/schemas";
import { TEXTO_DA_EXCLUSAO, ehVelocidadeDaCampanha, type MotivoDeExclusao } from "@/lib/campanhas/tipos";
import { moduloExigidoPeloRecurso } from "@/lib/broadcast/canais-do-disparo";
import { listSelectableChannels, type SelectableChannel } from "@/lib/channels/selectable";
import { FRASE_DA_DEMONSTRACAO } from "@/lib/demonstracao/trava";
import { Recusa } from "@/lib/mcp-plataforma/recusa";
import { moduloLiberado } from "@/lib/modulos/liberacao";

import { acharPorNomeOuId, chaveDoNome, mesmoConteudo, pareceUuid, type Implantacao } from "./base";

/** Quantos itens cada lista aceita por chamada. */
export const TETO_DE_CAMPANHAS = 20;
export const TETO_DE_TEXTOS_SALVOS = 50;
export const TETO_DA_LISTA_DE_EXCLUSAO = 200;
/** Até quantas linhas da lista de exclusão a leitura conta (a rota lê 500). */
const TETO_DA_LEITURA_DA_EXCLUSAO = 500;

/** A base legal em português e o valor que o banco guarda. */
export const BASE_LEGAL = { consentimento: "consent", interesse_legitimo: "legitimate_interest" } as const;
const BASE_LEGAL_LIDA: Record<string, string> = { consent: "consentimento", legitimate_interest: "interesse_legitimo" };

const COLUNAS_DA_CAMPANHA =
  "id, name, description, status, channel_session_id, message_body, base_legal, lia_ref, " +
  "audience_filter, content_version, intervalo_segundos, janela_inicio_hora, janela_fim_hora, " +
  "teto_diario, teto_horario, pipeline_id, stage_id, agent_id, message_mode, email_subject, " +
  "provider_template_name, provider_template_language, provider_template_variables, velocidade, " +
  "provider_broadcast_id, split_messages, snapshot_total, snapshot_eligible, snapshot_excluded, " +
  "scheduled_at, started_at, completed_at, cancelled_at, created_at, " +
  "midia_storage_path, midia_media_mime, midia_media_size_bytes";

interface LinhaDaCampanha {
  id: string;
  name: string;
  description: string | null;
  status: string;
  channel_session_id: string | null;
  message_body: string | null;
  base_legal: string;
  lia_ref: string | null;
  audience_filter: unknown;
  content_version: number;
  intervalo_segundos: number | null;
  janela_inicio_hora: number | null;
  janela_fim_hora: number | null;
  teto_diario: number | null;
  teto_horario: number | null;
  pipeline_id: string | null;
  stage_id: string | null;
  agent_id: string | null;
  message_mode: string;
  email_subject: string | null;
  provider_template_name: string | null;
  provider_template_language: string | null;
  provider_template_variables: unknown;
  velocidade: string;
  provider_broadcast_id: string | null;
  split_messages: boolean;
  snapshot_total: number | null;
  snapshot_eligible: number | null;
  snapshot_excluded: number | null;
  scheduled_at: string | null;
  started_at: string | null;
  completed_at: string | null;
  cancelled_at: string | null;
  created_at: string;
  /** A mídia da campanha por QR (v1.133, #5310, 9630), posta pela tela. O MCP não grava mídia. */
  midia_storage_path?: string | null;
  midia_media_mime?: string | null;
  midia_media_size_bytes?: number | null;
}

export interface ModeloPedido {
  nome: string;
  idioma: string;
  variaveis?: Record<string, unknown>;
}

export interface CampanhaPedida {
  nome: string;
  /** Para mirar um rascunho quando há dois com o mesmo nome. */
  id?: string;
  descricao?: string | null;
  numero?: string;
  numeros_extras?: string[];
  texto?: string | null;
  modelo?: ModeloPedido | null;
  base_legal?: keyof typeof BASE_LEGAL;
  referencia_lia?: string | null;
  publico?: Record<string, unknown>;
  intervalo_segundos?: number | null;
  janela_inicio_hora?: number | null;
  janela_fim_hora?: number | null;
  teto_diario?: number | null;
  teto_horario?: number | null;
  velocidade?: "gradual" | "rapida" | "transmissao";
  dividir_em_baloes?: boolean;
  funil?: string | null;
  etapa?: string | null;
  agente?: string | null;
}

export interface TextoSalvoPedido {
  nome: string;
  texto: string;
}

export interface PedidoDasCampanhas {
  campanhas?: CampanhaPedida[];
  textos_salvos?: TextoSalvoPedido[];
  tirar_textos_salvos?: string[];
}

export interface ItemDaResposta {
  posicao: number;
  nome: string;
  desfecho: "criou" | "atualizou" | "ja_estava" | "tirou" | "ja_nao_estava" | "recusado";
  id?: string;
  mudancas?: string[];
  motivo?: string;
  aviso?: string;
}

// ---------------------------------------------------------------------------
// leituras e nomes
// ---------------------------------------------------------------------------

async function lerCampanhas(c: Implantacao): Promise<LinhaDaCampanha[]> {
  const { data, error } = await c.admin
    .from("campaigns")
    .select(COLUNAS_DA_CAMPANHA)
    .eq("organization_id", c.orgId)
    .order("created_at", { ascending: false })
    .limit(500);
  if (error) throw new Error(`não consegui ler as campanhas: ${error.message}`);
  return (data ?? []) as unknown as LinhaDaCampanha[];
}

/**
 * A porta do fork: o Broadcast contratado? `null` = o recurso não exige módulo
 * (interruptor `QR_EXIGE_O_MODULO` desligado). Leitura que falha conta como não
 * contratado, como no `moduloLiberado`.
 */
async function broadcastContratado(c: Implantacao, recurso: "campaigns" | "campaign_templates" | "campaign_suppressions"): Promise<boolean> {
  const modulo = moduloExigidoPeloRecurso(recurso);
  if (!modulo) return true;
  return moduloLiberado(c.admin, c.orgId, modulo);
}

async function exigirBroadcast(c: Implantacao, recurso: "campaigns" | "campaign_templates" | "campaign_suppressions"): Promise<void> {
  if (await broadcastContratado(c, recurso)) return;
  throw new Recusa(
    "O Broadcast (módulo `disparador`) não está contratado para esta empresa: a tela e a API recusam campanhas, textos salvos e a lista de exclusão. " +
      "Libere o módulo com plataforma_liberar_modulo (ou pelo plano da assinatura) e chame de novo. Nada foi gravado.",
  );
}

/** O número de WhatsApp pelo nome, pelo telefone (8 últimos dígitos) ou pelo id, entre os conectáveis da tela. */
function acharNumeroDaCampanha(canais: readonly SelectableChannel[], referencia: string): string {
  const ref = referencia.trim();
  const porId = canais.find((x) => x.id === ref);
  if (porId) return porId.id;
  const digitos = ref.replace(/\D/g, "");
  const candidatos = canais.filter(
    (x) =>
      chaveDoNome(x.display_name) === chaveDoNome(ref) ||
      (digitos.length >= 8 && x.phone_number !== null && x.phone_number.replace(/\D/g, "").endsWith(digitos.slice(-8))),
  );
  if (candidatos.length === 1) return candidatos[0]!.id;
  const lista = canais.map((x) => `«${x.display_name}» id ${x.id}`);
  throw new Recusa(
    candidatos.length > 1
      ? `mais de um número casa com «${ref}». Informe o id: ${lista.join("; ")}.`
      : canais.length === 0
        ? "este cliente ainda não tem número de WhatsApp conectado. Conectar é com uma pessoa, em Conexões (/app/connections); o rascunho da campanha precisa do número que vai enviar."
        : `não achei o número «${ref}». Os números deste cliente: ${lista.join("; ")}.`,
  );
}

interface Referencias {
  canais: SelectableChannel[];
  funis: Array<{ id: string; name: string }>;
  etapas: Array<{ id: string; name: string; pipeline_id: string }>;
  agentes: Array<{ id: string; name: string }>;
}

async function lerReferencias(c: Implantacao, pedido: readonly CampanhaPedida[]): Promise<Referencias> {
  const precisa = (campo: keyof CampanhaPedida) => pedido.some((p) => p[campo] !== undefined && p[campo] !== null);
  const canais = precisa("numero") || precisa("numeros_extras") ? await listSelectableChannels(c.admin, c.orgId) : [];
  const funis =
    precisa("funil") || precisa("etapa")
      ? (((await c.admin.from("crm_pipelines").select("id, name, is_archived").eq("organization_id", c.orgId)).data ?? []) as Array<{
          id: string;
          name: string;
          is_archived?: boolean;
        }>).filter((f) => !f.is_archived)
      : [];
  const etapas = precisa("etapa")
    ? (((await c.admin.from("crm_stages").select("id, name, pipeline_id, is_archived").eq("organization_id", c.orgId)).data ?? []) as Array<{
        id: string;
        name: string;
        pipeline_id: string;
        is_archived?: boolean;
      }>).filter((e) => !e.is_archived)
    : [];
  const agentes = precisa("agente")
    ? (((await c.admin.from("ai_agents").select("id, name, archived_at").eq("organization_id", c.orgId)).data ?? []) as Array<{
        id: string;
        name: string;
        archived_at?: string | null;
      }>).filter((a) => !a.archived_at)
    : [];
  return { canais, funis, etapas, agentes };
}

/** A primeira falha do schema da rota, em uma frase: o campo em português e a mensagem. */
const CAMPO_EM_PORTUGUES: Record<string, string> = {
  name: "nome",
  description: "descricao",
  channel_session_id: "numero",
  channel_session_ids: "numeros_extras",
  message_body: "texto",
  provider_template_name: "modelo.nome",
  provider_template_language: "modelo.idioma",
  provider_template_variables: "modelo.variaveis",
  base_legal: "base_legal",
  lia_ref: "referencia_lia",
  audience_filter: "publico",
  split_messages: "dividir_em_baloes",
  pipeline_id: "funil",
  stage_id: "etapa",
  agent_id: "agente",
  body: "texto",
  address: "telefone",
  reason: "motivo",
};

function primeiraFalha(
  issues: ReadonlyArray<{ path: ReadonlyArray<PropertyKey>; message: string; code?: string; minimum?: unknown; maximum?: unknown; origin?: string }>,
): string {
  const p = issues[0];
  if (!p) return "o pedido não passou na conferência.";
  const [raiz, ...resto] = p.path.map(String);
  const campo = raiz ? [CAMPO_EM_PORTUGUES[raiz] ?? raiz, ...resto].join(".") : "(item)";
  // As frases escritas nos schemas da rota já são em português; as do validador, não.
  const unidade = p.origin === "string" ? " caractere(s)" : p.origin === "array" ? " item(ns)" : "";
  const frase =
    p.code === "too_small"
      ? `precisa de pelo menos ${String(p.minimum)}${unidade}.`
      : p.code === "too_big"
        ? `aceita no máximo ${String(p.maximum)}${unidade}.`
        : /^Invalid|^Too |^Unrecognized/i.test(p.message)
          ? "não foi aceito. Confira o formato na descrição da ferramenta."
          : p.message;
  return `\`${campo}\`: ${frase}`;
}

// ---------------------------------------------------------------------------
// o pedido em português vira o corpo da rota
// ---------------------------------------------------------------------------

function corpoDaCampanha(item: CampanhaPedida, refs: Referencias): Record<string, unknown> {
  const corpo: Record<string, unknown> = {};
  if (item.nome !== undefined) corpo.name = typeof item.nome === "string" ? item.nome.trim() : item.nome;
  if (item.descricao !== undefined) corpo.description = item.descricao;
  if (item.numero !== undefined) corpo.channel_session_id = acharNumeroDaCampanha(refs.canais, item.numero);
  if (item.numeros_extras !== undefined) {
    corpo.channel_session_ids = item.numeros_extras.map((n) => acharNumeroDaCampanha(refs.canais, n));
  }
  if (item.modelo != null && typeof item.texto === "string" && item.texto.trim() !== "") {
    throw new Recusa(
      "mande `texto` (número por QR) ou `modelo` (número oficial), não os dois: o conteúdo segue o número.",
    );
  }
  // O modo pedido vai junto, como a tela manda: é ele que faz `decidirConteudo` recusar o
  // modelo no número por QR e o texto no oficial, em vez de descartar calado.
  if (item.modelo != null) corpo.message_mode = "template";
  else if (typeof item.texto === "string") corpo.message_mode = "text";
  if (item.texto !== undefined) corpo.message_body = item.texto;
  if (item.modelo !== undefined) {
    corpo.provider_template_name = item.modelo?.nome ?? null;
    corpo.provider_template_language = item.modelo?.idioma ?? null;
    corpo.provider_template_variables = item.modelo?.variaveis ?? {};
  }
  if (item.base_legal !== undefined) {
    const valor = BASE_LEGAL[item.base_legal];
    if (!valor) throw new Recusa("`base_legal` aceita consentimento ou interesse_legitimo.");
    corpo.base_legal = valor;
  }
  if (item.referencia_lia !== undefined) corpo.lia_ref = item.referencia_lia;
  if (item.publico !== undefined) corpo.audience_filter = item.publico;
  for (const k of ["intervalo_segundos", "janela_inicio_hora", "janela_fim_hora", "teto_diario", "teto_horario", "velocidade"] as const) {
    if (item[k] !== undefined) corpo[k] = item[k];
  }
  if (item.dividir_em_baloes !== undefined) corpo.split_messages = item.dividir_em_baloes;
  const comoListar = "Veja os nomes em plataforma_ver_configuracao.";
  let funilId: string | null | undefined;
  if (item.funil !== undefined) {
    funilId = item.funil === null ? null : acharPorNomeOuId(refs.funis, item.funil, (f) => f.name, { singular: "o funil", comoListar }).id;
    corpo.pipeline_id = funilId;
  }
  if (item.etapa !== undefined) {
    if (item.etapa === null) corpo.stage_id = null;
    else {
      const daEtapa = funilId ? refs.etapas.filter((e) => e.pipeline_id === funilId) : refs.etapas;
      corpo.stage_id = acharPorNomeOuId(daEtapa, item.etapa, (e) => e.name, { singular: "a etapa", comoListar }).id;
    }
  }
  if (item.agente !== undefined) {
    corpo.agent_id =
      item.agente === null
        ? null
        : acharPorNomeOuId(refs.agentes, item.agente, (a) => a.name, {
            singular: "o agente",
            comoListar: "Veja os agentes em plataforma_ver_agentes.",
          }).id;
  }
  return corpo;
}

/** As colunas em português, para a resposta dizer o que mudou. */
const COLUNA_LIDA: Record<string, string> = {
  ...CAMPO_EM_PORTUGUES,
  message_mode: "modo",
  email_subject: "assunto",
  velocidade: "velocidade",
  intervalo_segundos: "intervalo_segundos",
  janela_inicio_hora: "janela_inicio_hora",
  janela_fim_hora: "janela_fim_hora",
  teto_diario: "teto_diario",
  teto_horario: "teto_horario",
};

/**
 * A janela do dia como o banco a aceita (`campaigns_janela_check`): sem janela, ou
 * início e fim juntos, com o fim depois do início. Conferida com os valores que
 * ficariam gravados, para a recusa sair por item e não como erro do banco.
 */
function conferirJanela(inicio: number | null, fim: number | null): void {
  if (inicio === null && fim === null) return;
  if (inicio === null || fim === null) {
    throw new Recusa(
      "a janela do dia precisa de `janela_inicio_hora` e `janela_fim_hora` juntas (ou as duas nulas, para enviar a qualquer hora).",
    );
  }
  if (fim <= inicio) {
    throw new Recusa(`\`janela_fim_hora\`: A janela precisa terminar depois de começar (começa às ${inicio}h e terminaria às ${fim}h).`);
  }
}

/** A recusa do banco que o pedido ainda pode corrigir; o resto é erro de verdade. */
function erroDaGravacao(error: { code?: string; message: string }, acao: string): Error {
  if (error.code === "23514") {
    return new Recusa("o banco recusou um dos valores do ritmo (janela, intervalo ou tetos). Confira os limites na descrição da ferramenta.");
  }
  return new Error(`não consegui ${acao} a campanha: ${error.message}`);
}

// ---------------------------------------------------------------------------
// criar (POST de campaigns)
// ---------------------------------------------------------------------------

async function criarRascunho(c: Implantacao, corpo: Record<string, unknown>): Promise<{ id: string; aviso?: string }> {
  if (corpo.channel_session_id === undefined) {
    throw new Recusa("diga em `numero` o número de WhatsApp que vai enviar (nome, telefone ou id; veja em plataforma_ver_configuracao, seção `canais`).");
  }
  if (corpo.base_legal === undefined) {
    throw new Recusa(
      "diga a `base_legal`: consentimento (a pessoa aceitou receber) ou interesse_legitimo (com `referencia_lia`, a avaliação que responde a quem perguntar).",
    );
  }
  const lido = criarCampanhaSchema.safeParse(corpo);
  if (!lido.success) throw new Recusa(primeiraFalha(lido.error.issues));
  const entrada = lido.data;
  conferirJanela(entrada.janela_inicio_hora ?? null, entrada.janela_fim_hora ?? null);

  const canal = await lerModoDoCanal(c.admin, c.orgId, entrada.channel_session_id ?? null);
  if (!canal.existe) throw new Recusa("escolha uma conexão de WhatsApp deste cliente.");
  const conteudo = await decidirConteudo(c.admin, {
    organizationId: c.orgId,
    channelSessionId: entrada.channel_session_id ?? null,
    extras: entrada.channel_session_ids ?? [],
    modoDoCanal: canal.modo,
    pedido: entrada,
  });
  if (!conteudo.ok) throw new Recusa(conteudo.mensagem);
  const velocidade = decidirVelocidade({
    pedida: entrada.velocidade,
    atual: "gradual",
    modo: conteudo.modo,
    transmissao: canal.transmissao,
    variaveis: conteudo.colunas.provider_template_variables,
  });
  if (!velocidade.ok) throw new Recusa(fraseDaRecusa(velocidade, (t) => t));

  const { data, error } = await c.admin
    .from("campaigns")
    .insert({
      organization_id: c.orgId,
      name: entrada.name,
      description: entrada.description ?? null,
      channel_session_id: entrada.channel_session_id ?? null,
      ...camposDeGravacao(conteudo, entrada.message_body),
      base_legal: entrada.base_legal,
      lia_ref: entrada.lia_ref ?? null,
      audience_filter: entrada.audience_filter ?? FILTRO_VAZIO,
      intervalo_segundos: entrada.intervalo_segundos ?? null,
      janela_inicio_hora: entrada.janela_inicio_hora ?? null,
      janela_fim_hora: entrada.janela_fim_hora ?? null,
      teto_diario: entrada.teto_diario ?? null,
      teto_horario: entrada.teto_horario ?? null,
      velocidade: velocidade.velocidade,
      split_messages: entrada.split_messages ?? false,
      pipeline_id: entrada.pipeline_id ?? null,
      stage_id: entrada.stage_id ?? null,
      agent_id: entrada.agent_id ?? null,
      // O rascunho nasce em `draft` (o default da coluna), dito aqui para não depender dele.
      status: "draft",
      created_by: c.autorUserId,
    })
    .select("id")
    .single();
  if (error) throw erroDaGravacao(error, "criar");
  if (!data) throw new Error("não consegui criar a campanha: sem resposta");
  const id = (data as { id: string }).id;

  let aviso: string | undefined;
  if ((entrada.channel_session_ids ?? []).length > 0 && entrada.channel_session_id) {
    // Como na rota: a falha do rodízio não desfaz o rascunho (ele fala pelo número principal).
    try {
      const r = await gravarPool(c.admin, {
        organizationId: c.orgId,
        campanhaId: id,
        principal: entrada.channel_session_id,
        extras: entrada.channel_session_ids ?? [],
      });
      if (!r.ok) aviso = "um dos números extras não foi aceito; o rascunho fala pelo número principal. Confira em plataforma_ver_campanhas_de_whatsapp.";
    } catch {
      aviso = "o rodízio de números não foi gravado; o rascunho fala pelo número principal. Chame de novo com os mesmos `numeros_extras`.";
    }
  }

  await audit({
    action: "campaign.created",
    actorUserId: c.autorUserId,
    organizationId: c.orgId,
    resourceType: "campaign",
    resourceId: id,
    requestId: c.requestId,
    metadata: {
      base_legal: entrada.base_legal,
      numeros: 1 + (entrada.channel_session_ids ?? []).length,
      modo: conteudo.modo,
      ...(conteudo.colunas.provider_template_name ? { modelo: conteudo.colunas.provider_template_name } : {}),
      via: "mcp_plataforma",
    },
  });
  return aviso ? { id, aviso } : { id };
}

// ---------------------------------------------------------------------------
// editar o rascunho (PATCH de campaigns/[id], só em `draft`)
// ---------------------------------------------------------------------------

async function editarRascunho(
  c: Implantacao,
  atual: LinhaDaCampanha,
  corpo: Record<string, unknown>,
): Promise<{ mudancas: string[] }> {
  const { name: _nome, ...semNome } = corpo;
  const lido = editarCampanhaSchema.safeParse(semNome);
  if (!lido.success) throw new Recusa(primeiraFalha(lido.error.issues));
  const entrada = lido.data;

  const baseLegal = entrada.base_legal ?? atual.base_legal;
  const liaRef = entrada.lia_ref === undefined ? atual.lia_ref : entrada.lia_ref;
  if (baseLegal === "legitimate_interest" && (liaRef ?? "").trim() === "") {
    throw new Recusa("interesse legítimo exige a referência da avaliação (LIA) em `referencia_lia`.");
  }
  conferirJanela(
    entrada.janela_inicio_hora === undefined ? atual.janela_inicio_hora : entrada.janela_inicio_hora,
    entrada.janela_fim_hora === undefined ? atual.janela_fim_hora : entrada.janela_fim_hora,
  );

  const mudanca: Record<string, unknown> = {};
  for (const campo of [
    "description",
    "message_body",
    "audience_filter",
    "intervalo_segundos",
    "janela_inicio_hora",
    "janela_fim_hora",
    "teto_diario",
    "teto_horario",
    "split_messages",
    "channel_session_id",
    "pipeline_id",
    "stage_id",
    "agent_id",
    "base_legal",
    "lia_ref",
  ] as const) {
    if (entrada[campo] !== undefined) mudanca[campo] = entrada[campo];
  }

  // Funil e etapa são um par (v1.133, a rota): uma etapa do funil antigo não pode
  // ser gravada num funil novo, e o cartão de resposta nasceria num destino impossível.
  if (entrada.pipeline_id !== undefined || entrada.stage_id !== undefined) {
    const funilAlvo = entrada.pipeline_id !== undefined ? entrada.pipeline_id : atual.pipeline_id;
    const etapaAlvo = entrada.stage_id !== undefined ? entrada.stage_id : atual.stage_id;
    if (etapaAlvo !== null && funilAlvo === null) throw new Recusa("escolha o `funil` antes da `etapa`.");
    if (etapaAlvo !== null && funilAlvo !== null) {
      const { data: etapa, error: erroDaEtapa } = await c.admin
        .from("crm_stages")
        .select("id")
        .eq("organization_id", c.orgId)
        .eq("id", etapaAlvo)
        .eq("pipeline_id", funilAlvo)
        .maybeSingle();
      if (erroDaEtapa) throw new Error(`não consegui conferir a etapa: ${erroDaEtapa.message}`);
      if (!etapa) throw new Recusa("a `etapa` escolhida não pertence ao funil da campanha.");
    }
  }

  // #5310 (v1.133): com mídia salva pela tela, o texto é legenda e tem teto próprio,
  // então mexer só no texto também passa pela conferência do conteúdo.
  const midiaSalva = lerMidiaDaCampanha(atual);
  const tocaConteudo =
    (
      [
        "channel_session_id",
        "channel_session_ids",
        "message_mode",
        "provider_template_name",
        "provider_template_language",
        "provider_template_variables",
      ] as const
    ).some((campo) => entrada[campo] !== undefined) ||
    (midiaSalva !== null && entrada.message_body !== undefined);
  if (tocaConteudo) {
    const canalAlvo = entrada.channel_session_id ?? atual.channel_session_id;
    const canal = await lerModoDoCanal(c.admin, c.orgId, canalAlvo);
    if (!canal.existe) throw new Recusa("escolha uma conexão de WhatsApp deste cliente.");
    const trocouDeNumero = canalAlvo !== atual.channel_session_id;
    const antigo = <T,>(novo: T | undefined, velho: T): T | null => (novo !== undefined ? novo : trocouDeNumero ? null : velho);
    const variaveisAntigas = variaveisDaCampanhaSchema.safeParse(atual.provider_template_variables ?? {});
    const decisao = await decidirConteudo(c.admin, {
      organizationId: c.orgId,
      channelSessionId: canalAlvo,
      extras: entrada.channel_session_ids ?? (await lerPoolExtra(c.admin, c.orgId, atual.id)),
      modoDoCanal: canal.modo,
      pedido: {
        message_mode: entrada.message_mode,
        message_body: entrada.message_body !== undefined ? entrada.message_body : atual.message_body,
        // A mídia salva segue enquanto o número for por QR; no oficial ela não vale e é limpa abaixo.
        midia: canal.modo === "text" ? midiaSalva : null,
        email_subject: antigo(undefined, atual.email_subject),
        provider_template_name: antigo(entrada.provider_template_name, atual.provider_template_name),
        provider_template_language: antigo(entrada.provider_template_language, atual.provider_template_language),
        provider_template_variables:
          entrada.provider_template_variables ?? (trocouDeNumero || !variaveisAntigas.success ? {} : variaveisAntigas.data),
      },
    });
    if (!decisao.ok) throw new Recusa(decisao.mensagem);
    Object.assign(mudanca, decisao.colunas);
    if (decisao.modo === "template") mudanca.message_body = null;
    // Fora do número por QR a mídia sai (o CHECK do banco recusa mídia fora de `text`), como na rota.
    if (decisao.modo !== "text") Object.assign(mudanca, colunasDaMidia(null));
  }

  // O mesmo teto do criar (o schema da edição não o tem): o envio não leva mais que isso.
  const modoFinal = mudanca.message_mode ?? atual.message_mode;
  const textoNovo = mudanca.message_body;
  if (modoFinal !== "email" && typeof textoNovo === "string" && textoNovo.length > LIMITE_DO_TEXTO_DO_WHATSAPP) {
    throw new Recusa(`\`texto\`: O texto do WhatsApp passa de ${LIMITE_DO_TEXTO_DO_WHATSAPP} caracteres.`);
  }

  if (entrada.velocidade !== undefined || tocaConteudo) {
    const canalAlvo = (mudanca.channel_session_id as string | null | undefined) ?? atual.channel_session_id;
    const canal = await lerModoDoCanal(c.admin, c.orgId, canalAlvo);
    const variaveis = variaveisDaCampanhaSchema.safeParse(mudanca.provider_template_variables ?? atual.provider_template_variables ?? {});
    const modo = mudanca.message_mode ?? atual.message_mode;
    const velocidade = decidirVelocidade({
      pedida: entrada.velocidade,
      atual: ehVelocidadeDaCampanha(atual.velocidade) ? atual.velocidade : "gradual",
      modo: modo === "template" ? "template" : modo === "email" ? "email" : "text",
      transmissao: canal.existe && canal.transmissao,
      variaveis: variaveis.success ? variaveis.data : {},
    });
    if (!velocidade.ok) throw new Recusa(fraseDaRecusa(velocidade, (t) => t));
    mudanca.velocidade = velocidade.velocidade;
  }

  // Só o que MUDOU vai para o banco: a reexecução igual não escreve.
  const campos = Object.fromEntries(
    Object.entries(mudanca).filter(([k, v]) => !mesmoConteudo((atual as unknown as Record<string, unknown>)[k] ?? null, v ?? null)),
  );
  const mudouOTexto =
    campos.message_body !== undefined ||
    campos.provider_template_name !== undefined ||
    campos.provider_template_language !== undefined ||
    campos.provider_template_variables !== undefined;
  if (mudouOTexto) campos.content_version = atual.content_version + 1;

  let mudouORodizio = false;
  if (entrada.channel_session_ids !== undefined) {
    const principal = (campos.channel_session_id as string | undefined) ?? atual.channel_session_id;
    const desejados = [...new Set(entrada.channel_session_ids)].filter((x) => x !== principal).sort();
    const atuais = (await lerPoolExtra(c.admin, c.orgId, atual.id)).sort();
    mudouORodizio = !mesmoConteudo(desejados, atuais);
  }

  if (Object.keys(campos).length === 0 && !mudouORodizio) return { mudancas: [] };

  if (Object.keys(campos).length > 0) {
    const { data, error } = await c.admin
      .from("campaigns")
      .update({ ...campos, updated_by: c.autorUserId })
      .eq("organization_id", c.orgId)
      .eq("id", atual.id)
      .eq("status", "draft")
      .select("id, channel_session_id")
      .maybeSingle();
    if (error) throw erroDaGravacao(error, "gravar");
    if (!data) throw new Recusa("a campanha saiu do rascunho enquanto esta chamada rodava. Veja em plataforma_ver_campanhas_de_whatsapp.");
  }
  if (mudouORodizio && entrada.channel_session_ids !== undefined) {
    const principal = (campos.channel_session_id as string | undefined) ?? atual.channel_session_id;
    const r = await gravarPool(c.admin, {
      organizationId: c.orgId,
      campanhaId: atual.id,
      principal: principal ?? "",
      extras: entrada.channel_session_ids,
    });
    if (!r.ok) throw new Recusa("um dos números extras não é uma conexão deste cliente.");
  }
  const mudancas = Object.keys(campos)
    .filter((k) => k !== "content_version")
    .map((k) => COLUNA_LIDA[k] ?? k);
  if (mudouORodizio) mudancas.push("numeros_extras");
  return { mudancas: [...new Set(mudancas)] };
}

const ROTULO_DO_ESTADO: Record<string, string> = {
  draft: "rascunho",
  preparing: "preparando",
  ready: "pronta",
  scheduled: "agendada",
  running: "enviando",
  paused: "pausada",
  completed: "concluída",
  cancelled: "cancelada",
  failed: "falhou",
};

async function garantirCampanhasDaLista(
  c: Implantacao,
  itens: readonly CampanhaPedida[],
  demonstracao: boolean,
): Promise<ItemDaResposta[]> {
  const existentes = await lerCampanhas(c);
  const refs = await lerReferencias(c, itens);
  const vistos = new Set<string>();
  const saida: ItemDaResposta[] = [];

  for (const [i, item] of itens.entries()) {
    const nome = typeof item.nome === "string" ? item.nome.trim() : "";
    const base = { posicao: i + 1, nome };
    try {
      if (demonstracao) {
        throw new Recusa(
          `${FRASE_DA_DEMONSTRACAO} A demonstração não tem número de WhatsApp conectado, e a campanha não teria por onde sair. ` +
            "Os textos salvos e a lista de exclusão podem ser montados.",
        );
      }
      if (!nome) throw new Recusa("diga o `nome` da campanha: é por ele que a segunda chamada acha o mesmo rascunho.");
      const chave = chaveDoNome(nome);
      if (vistos.has(chave)) throw new Recusa(`o nome «${nome}» aparece duas vezes nesta lista.`);
      vistos.add(chave);

      let atual: LinhaDaCampanha | undefined;
      if (item.id !== undefined) {
        if (!pareceUuid(item.id)) throw new Recusa("`id` precisa ser o id da campanha, de plataforma_ver_campanhas_de_whatsapp.");
        atual = existentes.find((x) => x.id === item.id);
        if (!atual) throw new Recusa("não há campanha com esse `id` neste cliente. Veja as campanhas em plataforma_ver_campanhas_de_whatsapp.");
      } else {
        const mesmoNome = existentes.filter((x) => chaveDoNome(x.name) === chave);
        const rascunhos = mesmoNome.filter((x) => x.status === "draft");
        if (rascunhos.length > 1) {
          throw new Recusa(`há ${rascunhos.length} rascunhos chamados «${nome}». Diga qual em \`id\`: ${rascunhos.map((x) => x.id).join(", ")}.`);
        }
        atual = rascunhos[0] ?? mesmoNome[0];
      }

      if (atual && !ehEditavel(atual.status as never)) {
        throw new Recusa(
          `a campanha «${atual.name}» já saiu do rascunho (${ROTULO_DO_ESTADO[atual.status] ?? atual.status}). O MCP só monta e edita rascunho: ` +
            "o ritmo, a pausa e o cancelamento de campanha em andamento são pela tela (Broadcast › Campanhas). Para uma campanha nova, use outro nome.",
        );
      }

      const corpo = corpoDaCampanha(item, refs);
      if (!atual) {
        const criada = await criarRascunho(c, corpo);
        existentes.unshift({ id: criada.id, name: nome, status: "draft" } as LinhaDaCampanha);
        saida.push({ ...base, desfecho: "criou", id: criada.id, ...(criada.aviso ? { aviso: criada.aviso } : {}) });
        continue;
      }
      const { mudancas } = await editarRascunho(c, atual, corpo);
      saida.push(
        mudancas.length === 0
          ? { ...base, desfecho: "ja_estava", id: atual.id }
          : { ...base, desfecho: "atualizou", id: atual.id, mudancas },
      );
    } catch (err) {
      if (!(err instanceof Recusa)) throw err;
      saida.push({ ...base, desfecho: "recusado", motivo: `campanha ${i + 1}: ${err.message}` });
    }
  }
  return saida;
}

// ---------------------------------------------------------------------------
// os textos salvos (campaign-templates)
// ---------------------------------------------------------------------------

interface LinhaDoTexto {
  id: string;
  name: string;
  body: string;
}

async function lerTextosSalvos(c: Implantacao): Promise<LinhaDoTexto[]> {
  const { data, error } = await c.admin
    .from("campaign_templates")
    .select("id, name, body, created_at, updated_at")
    .eq("organization_id", c.orgId)
    .order("name", { ascending: true })
    .limit(200);
  if (error) throw new Error(`não consegui ler os textos salvos: ${error.message}`);
  return (data ?? []) as unknown as LinhaDoTexto[];
}

function recusaDoTexto(error: { code?: string; message: string }): Error {
  if (error.code === "23505") return new Recusa("já existe um texto salvo com esse nome.");
  return new Error(`não consegui gravar o texto salvo: ${error.message}`);
}

async function garantirTextosSalvos(
  c: Implantacao,
  itens: readonly TextoSalvoPedido[],
  tirar: readonly string[],
): Promise<{ textos_salvos?: ItemDaResposta[]; tirados?: ItemDaResposta[] }> {
  const textos = await lerTextosSalvos(c);
  const r: { textos_salvos?: ItemDaResposta[]; tirados?: ItemDaResposta[] } = {};
  const vistos = new Set<string>();

  if (itens.length > 0) {
    r.textos_salvos = [];
    for (const [i, item] of itens.entries()) {
      const nome = typeof item.nome === "string" ? item.nome.trim() : "";
      const base = { posicao: i + 1, nome };
      try {
        const chave = chaveDoNome(nome);
        if (nome && vistos.has(chave)) throw new Recusa(`o nome «${nome}» aparece duas vezes nesta lista.`);
        vistos.add(chave);
        if (tirar.some((t) => chaveDoNome(t) === chave)) {
          throw new Recusa(`«${nome}» está em \`textos_salvos\` e em \`tirar_textos_salvos\` na mesma chamada. Escolha um dos dois.`);
        }
        const atual = textos.find((x) => chaveDoNome(x.name) === chave);
        if (!atual) {
          const lido = criarTemplateSchema.safeParse({ name: nome, body: item.texto });
          if (!lido.success) throw new Recusa(primeiraFalha(lido.error.issues));
          const { data, error } = await c.admin
            .from("campaign_templates")
            .insert({ organization_id: c.orgId, name: lido.data.name, body: lido.data.body, created_by: c.autorUserId, updated_by: c.autorUserId })
            .select("id, name, body")
            .single();
          if (error || !data) throw error ? recusaDoTexto(error) : new Error("não consegui gravar o texto salvo.");
          textos.push(data as unknown as LinhaDoTexto);
          r.textos_salvos.push({ ...base, desfecho: "criou", id: (data as { id: string }).id });
          continue;
        }
        // O nome é a chave: achado sem acento e sem caixa, o nome gravado fica como está.
        const lido = editarTemplateSchema.safeParse({ body: item.texto });
        if (!lido.success) throw new Recusa(primeiraFalha(lido.error.issues));
        if (lido.data.body === undefined || lido.data.body === atual.body) {
          r.textos_salvos.push({ ...base, desfecho: "ja_estava", id: atual.id });
          continue;
        }
        const { data, error } = await c.admin
          .from("campaign_templates")
          .update({ body: lido.data.body, updated_by: c.autorUserId })
          .eq("organization_id", c.orgId)
          .eq("id", atual.id)
          .select("id")
          .maybeSingle();
        if (error) throw recusaDoTexto(error);
        if (!data) throw new Recusa("o texto salvo saiu da lista enquanto esta chamada rodava. Chame de novo.");
        atual.body = lido.data.body;
        r.textos_salvos.push({ ...base, desfecho: "atualizou", id: atual.id, mudancas: ["texto"] });
      } catch (err) {
        if (!(err instanceof Recusa)) throw err;
        r.textos_salvos.push({ ...base, desfecho: "recusado", motivo: `texto salvo ${i + 1}: ${err.message}` });
      }
    }
  }

  if (tirar.length > 0) {
    r.tirados = [];
    for (const [i, ref] of tirar.entries()) {
      const nome = String(ref ?? "").trim();
      const base = { posicao: i + 1, nome };
      if (itens.some((t) => chaveDoNome(String(t.nome ?? "")) === chaveDoNome(nome))) {
        r.tirados.push({ ...base, desfecho: "recusado", motivo: `tirar ${i + 1}: «${nome}» também está em \`textos_salvos\`.` });
        continue;
      }
      const atual = textos.find((x) => x.id === nome || chaveDoNome(x.name) === chaveDoNome(nome));
      if (!atual) {
        r.tirados.push({ ...base, desfecho: "ja_nao_estava" });
        continue;
      }
      // Como na rota: tirar o texto salvo não alcança campanha nenhuma (o texto de cada uma é dela).
      const { error } = await c.admin.from("campaign_templates").delete().eq("organization_id", c.orgId).eq("id", atual.id);
      if (error) throw new Error(`não consegui tirar o texto salvo: ${error.message}`);
      textos.splice(textos.indexOf(atual), 1);
      r.tirados.push({ ...base, desfecho: "tirou", id: atual.id });
    }
  }
  return r;
}

/** Rascunhos de campanha, textos salvos e textos a tirar, numa chamada. */
export async function garantirCampanhasDeWhatsapp(
  c: Implantacao,
  pedido: PedidoDasCampanhas,
  demonstracao: boolean,
): Promise<Record<string, unknown>> {
  const campanhas = pedido.campanhas ?? [];
  const textos = pedido.textos_salvos ?? [];
  const tirar = pedido.tirar_textos_salvos ?? [];
  if (campanhas.length === 0 && textos.length === 0 && tirar.length === 0) {
    throw new Recusa(
      "Informe ao menos uma lista: `campanhas` (os rascunhos), `textos_salvos` (os modelos de campanha) ou `tirar_textos_salvos`. " +
        "Veja o que já existe em plataforma_ver_campanhas_de_whatsapp.",
    );
  }
  if (campanhas.length > TETO_DE_CAMPANHAS) throw new Recusa(`\`campanhas\` aceita até ${TETO_DE_CAMPANHAS} por chamada. Nada foi gravado.`);
  if (textos.length + tirar.length > TETO_DE_TEXTOS_SALVOS) {
    throw new Recusa(`\`textos_salvos\` e \`tirar_textos_salvos\` aceitam até ${TETO_DE_TEXTOS_SALVOS} itens por chamada, somados. Nada foi gravado.`);
  }

  await exigirBroadcast(c, campanhas.length > 0 ? "campaigns" : "campaign_templates");

  // Os textos antes das campanhas: a recusa de uma campanha não depende deles, e a ordem fica a da tela.
  const r: Record<string, ItemDaResposta[]> = {};
  if (textos.length > 0 || tirar.length > 0) Object.assign(r, await garantirTextosSalvos(c, textos, tirar));
  if (campanhas.length > 0) r.campanhas = await garantirCampanhasDaLista(c, campanhas, demonstracao);

  const todos = Object.values(r).flat();
  const recusados = todos.filter((x) => x.desfecho === "recusado").length;
  return {
    criados: todos.filter((x) => x.desfecho === "criou").length,
    atualizados: todos.filter((x) => x.desfecho === "atualizou").length,
    ja_estavam: todos.filter((x) => x.desfecho === "ja_estava").length,
    tirados: todos.filter((x) => x.desfecho === "tirou").length,
    recusados,
    ...r,
    lembrete:
      "Nada foi enviado. O rascunho só sai pela tela (Broadcast › Campanhas): preparar, conferir a lista e iniciar ou agendar são de uma pessoa da empresa.",
  };
}

// ---------------------------------------------------------------------------
// a lista de exclusão (POST de campaign-suppressions)
// ---------------------------------------------------------------------------

export interface ExclusaoPedida {
  telefone: string;
  motivo?: string | null;
  contato_id?: string | null;
}

export async function porNaListaDeExclusao(c: Implantacao, itens: readonly ExclusaoPedida[]): Promise<Record<string, unknown>> {
  if (itens.length === 0) throw new Recusa("Informe em `numeros` ao menos um telefone, com DDI e DDD (ex.: +55 31 900000002).");
  if (itens.length > TETO_DA_LISTA_DE_EXCLUSAO) {
    throw new Recusa(`\`numeros\` aceita até ${TETO_DA_LISTA_DE_EXCLUSAO} por chamada. Divida em mais chamadas. Nada foi gravado.`);
  }
  await exigirBroadcast(c, "campaign_suppressions");
  const saida: Array<{ posicao: number; final: string; desfecho: ItemDaResposta["desfecho"]; id?: string; motivo?: string }> = [];
  const vistos = new Set<string>();

  for (const [i, item] of itens.entries()) {
    const final = finalDoEndereco(String(item.telefone ?? ""));
    const base = { posicao: i + 1, final };
    try {
      const lido = criarExclusaoSchema.safeParse({ address: item.telefone, reason: item.motivo, contact_id: item.contato_id });
      if (!lido.success) throw new Recusa(primeiraFalha(lido.error.issues));
      const { address, reason, contact_id } = lido.data;
      if (!enderecoValido(address)) throw new Recusa("telefone fora do formato de envio: use o número com DDI e DDD (ex.: +55 31 900000002).");
      const hash = hashDoEndereco(address);
      if (vistos.has(hash)) throw new Recusa("o mesmo telefone aparece duas vezes nesta lista.");
      vistos.add(hash);

      // O contato é conferido NESTA organização antes de gravar, como na rota.
      if (contact_id) {
        const { data: contato, error } = await c.admin
          .from("contacts")
          .select("id")
          .eq("organization_id", c.orgId)
          .eq("id", contact_id)
          .maybeSingle();
        if (error) throw new Error(`não consegui conferir o contato: ${error.message}`);
        if (!contato) throw new Recusa("o `contato_id` não é um contato deste cliente. Mande sem ele, ou com o id certo.");
      }

      const { data: ja } = await c.admin
        .from("campaign_suppressions")
        .select("id")
        .eq("organization_id", c.orgId)
        .eq("recipient_address_hash", hash)
        .maybeSingle();
      if (ja) {
        saida.push({ ...base, desfecho: "ja_estava", id: (ja as { id: string }).id });
        continue;
      }
      const { data, error } = await c.admin
        .from("campaign_suppressions")
        .insert({
          organization_id: c.orgId,
          contact_id: contact_id ?? null,
          recipient_address_hash: hash,
          address_tail: finalDoEndereco(address),
          reason: reason ?? null,
          source: "manual",
          created_by: c.autorUserId,
        })
        .select("id")
        .single();
      if (error) {
        // Já estar na lista é o resultado pedido (a rota responde ok `ja_estava`).
        if (error.code === "23505") {
          saida.push({ ...base, desfecho: "ja_estava" });
          continue;
        }
        throw new Error(`não consegui gravar na lista de exclusão: ${error.message}`);
      }
      const id = (data as { id: string }).id;
      await audit({
        action: "campaign.suppression_added",
        actorUserId: c.autorUserId,
        organizationId: c.orgId,
        resourceType: "campaign_suppression",
        resourceId: id,
        requestId: c.requestId,
        // Sem telefone na trilha: os últimos dígitos bastam para reconhecer a linha.
        metadata: { final: finalDoEndereco(address), via: "mcp_plataforma" },
      });
      saida.push({ ...base, desfecho: "criou", id });
    } catch (err) {
      if (!(err instanceof Recusa)) throw err;
      saida.push({ ...base, desfecho: "recusado", motivo: `número ${i + 1}: ${err.message}` });
    }
  }
  return {
    criados: saida.filter((x) => x.desfecho === "criou").length,
    ja_estavam: saida.filter((x) => x.desfecho === "ja_estava").length,
    recusados: saida.filter((x) => x.desfecho === "recusado").length,
    numeros: saida,
  };
}

// ---------------------------------------------------------------------------
// ver e a prévia (GETs e POST de campaigns/preview)
// ---------------------------------------------------------------------------

export interface PreviaPedida {
  /** Nome ou id de uma campanha: a prévia usa o público e o texto gravados nela. */
  campanha?: string;
  publico?: Record<string, unknown>;
  texto?: string;
}

async function previa(c: Implantacao, pedido: PreviaPedida, campanhas: readonly LinhaDaCampanha[]): Promise<Record<string, unknown>> {
  let corpo: Record<string, unknown>;
  let campanhaId: string | undefined;
  let modelo: ModeloPreparado | undefined;

  if (pedido.campanha !== undefined) {
    const alvo = acharPorNomeOuId(campanhas, pedido.campanha, (x) => x.name, {
      singular: "a campanha",
      comoListar: "As campanhas estão em `campanhas`, nesta mesma resposta sem a prévia.",
    });
    campanhaId = alvo.id;
    corpo = {
      audience_filter: pedido.publico ?? alvo.audience_filter,
      message_body: pedido.texto ?? alvo.message_body ?? "",
      campaign_id: alvo.id,
    };
    if (alvo.message_mode === "template" && alvo.channel_session_id && alvo.provider_template_name && alvo.provider_template_language) {
      const variaveis = variaveisDaCampanhaSchema.safeParse(alvo.provider_template_variables ?? {});
      const conferencia = await conferirModeloDaCampanha(
        c.admin,
        {
          organizationId: c.orgId,
          channelSessionId: alvo.channel_session_id,
          name: alvo.provider_template_name,
          language: alvo.provider_template_language,
        },
        variaveis.success ? variaveis.data : {},
      );
      // Como na rota: modelo que ainda não serve não derruba a prévia, ela conta pelo público.
      if (conferencia.ok) {
        modelo = { definicao: conferencia.definicao, contrato: conferencia.contrato, variaveis: variaveis.success ? variaveis.data : {} };
      }
    }
    if (pedido.publico === undefined && filtroGuardado(alvo.audience_filter) === FILTRO_VAZIO) {
      throw new Recusa(
        `a campanha «${alvo.name}» ainda não tem público. Mande \`previa.publico\` para contar, ou grave o público no rascunho com plataforma_garantir_campanhas_de_whatsapp.`,
      );
    }
  } else {
    if (pedido.publico === undefined) {
      throw new Recusa("a prévia precisa de `previa.campanha` (o nome do rascunho) ou de `previa.publico` (o recorte).");
    }
    corpo = { audience_filter: pedido.publico, message_body: pedido.texto ?? "" };
  }

  const lido = previaSchema.safeParse(corpo);
  if (!lido.success) throw new Recusa(primeiraFalha(lido.error.issues));
  const resumo = await preverAudiencia(c.admin, {
    organizationId: c.orgId,
    filtro: lido.data.audience_filter,
    corpo: lido.data.message_body,
    agora: new Date(),
    ...(campanhaId ? { campanhaId } : {}),
    ...(modelo ? { modelo } : {}),
  });
  // Só contagens: a amostra de nomes da tela não sai pelo MCP de plataforma.
  const motivos = Object.entries(resumo.motivos).map(([motivo, quantos]) => ({
    motivo,
    texto: TEXTO_DA_EXCLUSAO[motivo as MotivoDeExclusao] ?? motivo,
    quantos,
  }));
  return {
    total: resumo.total,
    elegiveis: resumo.elegiveis,
    excluidos: resumo.excluidos,
    motivos,
    truncado: resumo.truncado,
    nada_foi_gravado: true,
  };
}

export async function verCampanhasDeWhatsapp(
  c: Implantacao,
  pedido: { previa?: PreviaPedida },
): Promise<Record<string, unknown>> {
  if (!(await broadcastContratado(c, "campaigns"))) {
    if (pedido.previa) await exigirBroadcast(c, "campaigns");
    return {
      broadcast_contratado: false,
      aviso: "O Broadcast (módulo `disparador`) não está contratado: a empresa não vê campanhas. Libere com plataforma_liberar_modulo.",
      campanhas: [],
      textos_salvos: [],
      lista_de_exclusao: { total: 0, ultimos: [] },
    };
  }
  const [campanhas, textos, exclusoes] = await Promise.all([
    lerCampanhas(c),
    lerTextosSalvos(c),
    (async () => {
      const { data, error } = await c.admin
        .from("campaign_suppressions")
        .select("id, address_tail, reason, source, created_at")
        .eq("organization_id", c.orgId)
        .order("created_at", { ascending: false })
        .limit(TETO_DA_LEITURA_DA_EXCLUSAO);
      if (error) throw new Error(`não consegui ler a lista de exclusão: ${error.message}`);
      return (data ?? []) as Array<Record<string, unknown>>;
    })(),
  ]);

  const resposta: Record<string, unknown> = {
    broadcast_contratado: true,
    campanhas: campanhas.map((x) => ({
      id: x.id,
      nome: x.name,
      estado: ROTULO_DO_ESTADO[x.status] ?? x.status,
      editavel_pelo_mcp: x.status === "draft",
      numero_id: x.channel_session_id,
      modo: x.message_mode === "template" ? "modelo" : x.message_mode === "email" ? "email" : "texto",
      texto: x.message_body,
      modelo: x.provider_template_name ? { nome: x.provider_template_name, idioma: x.provider_template_language } : null,
      base_legal: BASE_LEGAL_LIDA[x.base_legal] ?? x.base_legal,
      referencia_lia: x.lia_ref,
      tem_publico: filtroGuardado(x.audience_filter) !== FILTRO_VAZIO,
      velocidade: x.velocidade,
      ritmo: {
        intervalo_segundos: x.intervalo_segundos,
        janela_inicio_hora: x.janela_inicio_hora,
        janela_fim_hora: x.janela_fim_hora,
        teto_diario: x.teto_diario,
        teto_horario: x.teto_horario,
        dividir_em_baloes: x.split_messages,
      },
      lista: { total: x.snapshot_total, elegiveis: x.snapshot_eligible, excluidos: x.snapshot_excluded },
      agendada_para: x.scheduled_at,
      criada_em: x.created_at,
    })),
    textos_salvos: textos.map((x) => ({ id: x.id, nome: x.name, texto: x.body })),
    // O telefone mora em hash: daqui sai só o final, como na tela.
    lista_de_exclusao: {
      total: exclusoes.length,
      ...(exclusoes.length >= TETO_DA_LEITURA_DA_EXCLUSAO ? { mais_que_isso: true } : {}),
      ultimos: exclusoes.slice(0, 100).map((x) => ({
        id: x.id,
        final: x.address_tail,
        motivo: x.reason,
        origem: x.source,
        criado_em: x.created_at,
      })),
    },
  };
  if (pedido.previa) resposta.previa = await previa(c, pedido.previa, campanhas);
  return resposta;
}


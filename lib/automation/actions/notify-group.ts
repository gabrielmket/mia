/**
 * Ação `notify_group` — o "Aviso no grupo": o aviso que vai para o TIME, num
 * grupo do WhatsApp, e não para o lead.
 *
 * Toda ação de mensagem que existia aqui fala com o contato do evento: elas
 * atravessam consentimento, janela de 24h, limite diário e espaçamento, porque
 * do outro lado há um cliente que pode marcar como spam. Este aviso é outra
 * coisa — é o recado interno de "marcaram reunião com fulano", no grupo em que
 * o time comercial já trabalha. Tratá-lo com a régua do contato o faria ser
 * adiado para a manhã seguinte por causa de uma janela que não é dele; tratá-lo
 * como mensagem de cliente o faria contar contra o limite diário do número.
 *
 * O que ele NÃO faz, de propósito:
 *  - não abre conversa nem grava mensagem no inbox. O grupo do time não é
 *    atendimento; virar thread no inbox encheria a fila de quem atende cliente.
 *
 * O que ele FAZ desde a .57 (`lib/avisos/registro-do-aviso.ts`):
 *  - põe a FICHA mais recente do contato ao alcance do texto — `{{nota.headline}}`
 *    e `{{nota.body}}` —, só aqui, nunca na mensagem ao cliente;
 *  - registra no HISTÓRICO do negócio o que foi mandado e quando, e também
 *    quando NÃO saiu, com o porquê. Antes, a única evidência era a linha da
 *    regra na aba Atividade, que quem cuida do cliente não abre.
 *
 * ─── Um caminho só para o destino (MIA-487) ────────────────────────────────
 *
 * O canal é da PRÓPRIA empresa (`channel_session_id`) e o grupo é o id escrito
 * na regra (`chat_id`). Os dois são obrigatórios: o schema
 * (`lib/schemas/webhooks.ts`) recusa a regra sem eles, e o executor recusa de
 * novo com `canal_e_grupo_obrigatorios` a regra antiga que chegue sem os dois.
 *
 * Antes da MIA-487 havia o modo PADRÃO (sem canal e sem grupo): o aviso saía pelo
 * número da PLATAFORMA, no grupo escolhido para o cliente no painel do admin.
 * Saiu na fronteira da MIA-480: o aviso de caso no WhatsApp é o do upstream
 * (`lib/escalacao/`, `notify_team`), e o nosso ficou sendo só o "Aviso no
 * grupo", que o upstream não tem de propósito (ele recusa destino livre na
 * regra). O número da plataforma ficou para o que é nosso por dentro: o report
 * interno e o aviso da queda. Nenhuma regra em produção usava o modo padrão.
 *
 * Por que não cair calado no número da plataforma quando faltar canal: mudaria
 * o remetente de um aviso que o cliente montou, e é a categoria de mudança que
 * ninguém percebe até chegar no grupo errado.
 */
import { registerAction } from "@/lib/automation/actions";
import type { ActionCtx, ActionResultDetail } from "@/lib/automation/types";
import { renderTemplate } from "@/lib/automation/template";
import { pareceGrupo } from "@/lib/avisos/destino-do-aviso";
import {
  fichaMaisRecente,
  negocioDoAviso,
  registrarAvisoNoHistorico,
  type AvisoParaRegistrar,
} from "@/lib/avisos/registro-do-aviso";
import { entregaEmGrupo, getAdapter } from "@/lib/channels";
import {
  CHANNEL_SESSION_REF_COLUMNS,
  resolveSessionRef,
  type ChannelSessionRef,
} from "@/lib/channels/session-ref";

const TIPO = "notify_group";

type Destino = { sessao: ChannelSessionRef; chatId: string } | { erro: string };

/** O destino: canal da própria org e id do grupo escrito na regra. */
async function destinoConfigurado(
  ctx: ActionCtx,
  sessionId: string,
  chatId: string,
): Promise<Destino> {
  if (!pareceGrupo(chatId)) return { erro: "destino_nao_e_grupo" };

  // O filtro por organização é explícito: o client é admin e a RLS não vale.
  const { data: sessao, error } = await ctx.admin
    .from("channel_sessions")
    .select(CHANNEL_SESSION_REF_COLUMNS)
    .eq("id", sessionId)
    .eq("organization_id", ctx.organizationId)
    .maybeSingle();
  if (error) return { erro: error.message };
  if (!sessao) return { erro: "canal_nao_encontrado" };

  const ref = sessao as unknown as ChannelSessionRef;
  // Pergunta a CAPACIDADE (`groups: "full"`), nunca o nome do canal: deixar o
  // adapter falhar lá embaixo devolveria um erro de HTTP no lugar da frase que
  // explica por que este canal não serve.
  if (!entregaEmGrupo(ref.provider)) return { erro: "canal_sem_grupo" };

  return { sessao: ref, chatId: chatId.trim() };
}

/**
 * Registra o desfecho no histórico do negócio e devolve o resultado da ação com
 * o que aconteceu com o registro — "sem_negocio" também é resposta, e fica
 * visível na linha da regra.
 */
async function comHistorico(
  ctx: ActionCtx,
  resultado: ActionResultDetail,
  aviso: Omit<AvisoParaRegistrar, "organizationId" | "leadId" | "contactId" | "ruleId" | "ruleName">,
): Promise<ActionResultDetail> {
  const negocio = await negocioDoAviso(ctx.admin, ctx.organizationId, ctx.context).catch(() => ({
    leadId: null,
    motivo: "leitura_falhou",
  }));
  let historico: string;
  if (negocio.leadId === null) {
    historico = `sem_negocio:${"motivo" in negocio ? negocio.motivo : "desconhecido"}`;
  } else {
    const gravou = await registrarAvisoNoHistorico(ctx.admin, {
      ...aviso,
      organizationId: ctx.organizationId,
      leadId: negocio.leadId,
      contactId: negocio.contactId,
      ruleId: ctx.ruleId,
      ruleName: ctx.ruleName,
    });
    historico = gravou ? "registrado" : "falhou";
  }
  return { ...resultado, detail: { ...(resultado.detail ?? {}), historico, ficha: aviso.ficha } };
}

async function execute(ctx: ActionCtx, config: Record<string, unknown>): Promise<ActionResultDetail> {
  const sessionId = typeof config.channel_session_id === "string" ? config.channel_session_id : null;
  const chatIdConfig = typeof config.chat_id === "string" ? config.chat_id.trim() : null;
  const template = typeof config.template === "string" ? config.template : null;
  if (!template) {
    return comHistorico(
      ctx,
      { type: TIPO, status: "failed", error: "missing_config" },
      { grupo: null, texto: null, ok: false, erro: "missing_config", ficha: "nao_pedida" },
    );
  }

  // A FICHA só é lida quando o texto a pede: é uma consulta a mais, e a maioria
  // dos avisos (reunião marcada) não a usa.
  const pedeFicha = /\{\{\s*nota\./.test(template);
  const contatoId =
    (ctx.context.lead as { contact_id?: string | null } | undefined)?.contact_id ??
    (ctx.context.contact as { id?: string } | undefined)?.id ??
    null;
  const ficha = pedeFicha ? await fichaMaisRecente(ctx.admin, ctx.organizationId, contatoId) : null;
  const estadoDaFicha = !pedeFicha ? "nao_pedida" : ficha ? "usada" : "ausente";
  const texto = renderTemplate(template, { ...ctx.context, nota: ficha ?? { headline: "", body: "" } });

  // Sem canal ou sem grupo, a ação não sai — e o motivo diz o que falta, na
  // linha da regra e no histórico do negócio.
  const destino: Destino =
    sessionId && chatIdConfig
      ? await destinoConfigurado(ctx, sessionId, chatIdConfig)
      : { erro: "canal_e_grupo_obrigatorios" };

  if ("erro" in destino) {
    return comHistorico(
      ctx,
      { type: TIPO, status: "failed", error: destino.erro },
      { grupo: null, texto, ok: false, erro: destino.erro, ficha: estadoDaFicha },
    );
  }
  const grupo = destino.chatId;

  try {
    const { externalId } = await getAdapter(destino.sessao.provider).send({
      organizationId: ctx.organizationId,
      sessionRef: resolveSessionRef(destino.sessao),
      to: destino.chatId,
      kind: "text",
      body: texto,
    });
    return comHistorico(
      ctx,
      { type: TIPO, status: "success", detail: { chat_id: destino.chatId, external_id: externalId } },
      { grupo, texto, ok: true, externalId, ficha: estadoDaFicha },
    );
  } catch (err) {
    const erro = err instanceof Error ? err.message : String(err);
    return comHistorico(
      ctx,
      { type: TIPO, status: "failed", error: erro },
      { grupo, texto, ok: false, erro: "envio_falhou", ficha: estadoDaFicha },
    );
  }
}

registerAction({ type: TIPO, execute });

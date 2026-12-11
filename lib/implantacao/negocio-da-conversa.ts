/**
 * FORK MIA (upstream 1.124, 9459, #4670, MIA-410) — "CONVERSAS NOVAS CRIAM
 * NEGÓCIO NO FUNIL" de um número (`channel_sessions.conversa_nova_cria_negocio`,
 * `not null default true`). Ligada é o comportamento de sempre: a conversa nova
 * do número vira card. Desligada, o contato nasce, a conversa aparece no Inbox e
 * o agente atende; só o card não nasce (quem aplica é `garantirLeadDaConversa`).
 *
 * ── O caminho da tela que isto espelha ────────────────────────────────────
 *
 * `PATCH /api/v1/channel-sessions/[id]/negocio-da-conversa` (Conexões › o número
 * › Negócio da conversa). A leitura e a gravação já moram em
 * `lib/channels/negocio-da-conversa.ts` (`lerNegocioDoCanal` e
 * `salvarNegocioDoCanal`), com a organização no filtro: as duas são chamadas
 * aqui, sem cópia. Da rota fica só a trilha, `channel.negocio_da_conversa_updated`
 * com o valor gravado, e por isso ela está na lista de espelhos
 * (`tests/unit/mcp-de-implantacao-espelhos.test.ts`).
 *
 * ── O que é diferente da tela, e por quê ──────────────────────────────────
 *
 * O valor igual ao gravado responde `ja_estava` e não escreve nem audita (a tela
 * grava a cada clique). O número vem pelo id, nome ou telefone, achado DENTRO da
 * organização pedida (`acharCanal`): o número de outra empresa não é achado, e a
 * gravação ainda leva `organization_id` no filtro.
 */
import { audit } from "@/lib/audit";
import { COLUNA_DA_CHAVE, lerNegocioDoCanal, salvarNegocioDoCanal } from "@/lib/channels/negocio-da-conversa";
import { Recusa } from "@/lib/mcp-plataforma/recusa";

import type { Implantacao } from "./base";

/** "Essa coluna não existe" (a mesma dupla de `lib/channels/negocio-da-conversa.ts`). */
const COLUNA_AUSENTE = new Set(["42703", "PGRST204"]);

/**
 * O valor de cada número da organização, para a seção `canais` de
 * plataforma_ver_configuracao. Número fora do mapa lê `true` (o padrão do banco).
 * Banco sem a 9459 lê tudo ligado, que é o comportamento dele.
 */
export async function lerNegocioDasConversas(c: Pick<Implantacao, "admin" | "orgId">): Promise<Map<string, boolean>> {
  const { data, error } = await c.admin
    .from("channel_sessions")
    .select(`id, ${COLUNA_DA_CHAVE}`)
    .eq("organization_id", c.orgId)
    .is("archived_at", null);
  if (error) {
    if (COLUNA_AUSENTE.has(error.code ?? "") && (error.message ?? "").includes(COLUNA_DA_CHAVE)) return new Map();
    throw new Error(`não consegui ler se as conversas novas das conexões criam negócio: ${error.message}`);
  }
  return new Map(
    ((data ?? []) as unknown as Array<Record<string, unknown>>).map((l) => [String(l.id), l[COLUNA_DA_CHAVE] !== false]),
  );
}

/** Grava a opção de UM número já achado (`acharCanal`) nesta organização. */
export async function definirNegocioDaConversa(
  c: Implantacao,
  canal: { id: string },
  cria: boolean,
): Promise<{ cria: boolean; desfecho: "atualizou" | "ja_estava" }> {
  const antes = await lerNegocioDoCanal(c.admin, c.orgId, canal.id);
  if (antes === null) throw new Recusa("A conexão foi arquivada ou não existe mais nesta organização.");
  if (antes === cria) return { cria, desfecho: "ja_estava" };

  const salvo = await salvarNegocioDoCanal(c.admin, c.orgId, canal.id, cria);
  if (salvo === null) throw new Recusa("A conexão foi arquivada ou não existe mais nesta organização.");

  void audit({
    action: "channel.negocio_da_conversa_updated",
    actorUserId: c.autorUserId,
    organizationId: c.orgId,
    resourceType: "channel_session",
    resourceId: canal.id,
    requestId: c.requestId,
    metadata: { [COLUNA_DA_CHAVE]: salvo, via: "mcp_plataforma" },
  });
  return { cria: salvo, desfecho: "atualizou" };
}

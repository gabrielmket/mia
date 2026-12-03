/**
 * FORK MIA (MIA-546) — COPIAR um agente de IA de um cliente para um nome novo:
 * o `copiar_de` de `plataforma_garantir_agente`. É o "Duplicar" da tela e de
 * `POST /api/v1/ai/agents/[id]/duplicate`, com UMA diferença: o nome da cópia é o
 * que o pedido escolheu (o destino), e não "X (cópia)".
 *
 * ── Por que pelo nome de destino ──────────────────────────────────────────
 *
 * A rota cria uma cópia nova a cada chamada ("X (cópia)", "X (cópia 2)"…). Pelo
 * MCP, a mesma chamada repetida (uma rodada da implantação que caiu no meio)
 * criaria dois agentes iguais. Aqui o destino é a chave: se já existe um agente
 * com aquele nome, nada é copiado, e o resto do pedido vale para ele.
 *
 * ── O caminho da tela que isto reusa ──────────────────────────────────────
 *
 * `duplicateAgentWithVersion` (`lib/ai/agents/duplicate.ts`), o mesmo da rota e
 * do botão: a versão de origem é o rascunho mais novo (sem rascunho, a
 * publicada), a cópia nasce com a versão 1 em RASCUNHO e não vai ao ar. A IA da
 * cópia é a atual da origem (`iaDaCopia`, quem pede não escolhe IA), o limite de
 * agentes do plano vale (o gatilho da 9174) e a auditoria é a da rota
 * (`ai_agent.duplicated`), com `via: "mcp_plataforma"`.
 */
import { duplicateAgentWithVersion } from "@/lib/ai/agents/duplicate";
import { MENSAGEM_PROVEDOR_DESLIGADO } from "@/lib/ai/pontos/provedores-oferecidos";
import { iaDaCopia } from "@/lib/ai/trava-da-ia";
import { audit } from "@/lib/audit";
import { Recusa } from "@/lib/mcp-plataforma/recusa";
import { lerLimiteDeAgentesEstourado, recusaDoLimiteDeAgentesNoMcp } from "@/lib/planos-mia/limite-de-agentes";

import { lerAgentes, QUEM_NAO_ESCOLHE_IA } from "./agente";
import { acharPorNomeOuId, chaveDoNome, type Implantacao } from "./base";

export interface AgenteCopiado {
  /** `copiou`: a cópia nasceu agora. `ja_existia`: já havia um agente com o nome de destino, e nada foi copiado. */
  desfecho: "copiou" | "ja_existia";
  /** A origem, quando a cópia nasceu agora. */
  origem: { id: string; nome: string; versao_copiada: string | null } | null;
  /** O número da versão copiada, quando ela apontava para um (a cópia fica com ele). */
  numero_da_origem: string | null;
}

export async function copiarAgenteSeFaltar(
  c: Implantacao,
  pedido: { nome: string; agente_id?: string; copiar_de: string },
): Promise<AgenteCopiado> {
  if (pedido.agente_id) {
    throw new Recusa(
      "`copiar_de` cria um agente NOVO, com o `nome` de destino; `agente_id` é para renomear um que já existe. Mande um ou outro. " +
        'Ex.: { "nome": "Bia Unidade Sul", "copiar_de": "Bia" }.',
    );
  }
  const agentes = await lerAgentes(c.admin, c.orgId);
  const nome = pedido.nome.trim();
  // A CHAVE é o destino: repetir a chamada acha a cópia e não cria outra.
  if (agentes.some((a) => chaveDoNome(a.name) === chaveDoNome(nome))) {
    return { desfecho: "ja_existia", origem: null, numero_da_origem: null };
  }
  const origem = acharPorNomeOuId(
    agentes.filter((a) => !a.archived_at),
    pedido.copiar_de,
    (a) => a.name,
    { singular: "o agente de origem", comoListar: "Use plataforma_ver_agentes para ver os agentes da organização." },
  );

  const resultado = await duplicateAgentWithVersion(c.admin, {
    orgId: c.orgId,
    agentId: origem.id,
    actorUserId: c.autorUserId,
    requireVersion: true,
    ia: await iaDaCopia(c.admin, { user: QUEM_NAO_ESCOLHE_IA, orgId: c.orgId, agentId: origem.id }),
    nome,
  });
  if (!resultado.ok) {
    switch (resultado.error) {
      case "not_found":
        throw new Recusa(`O agente de origem «${origem.name}» não foi achado nesta organização. Use plataforma_ver_agentes.`);
      case "provedor_desligado":
        throw new Recusa(`${MENSAGEM_PROVEDOR_DESLIGADO} Nada foi copiado.`);
      case "no_version_to_duplicate":
        throw new Recusa(
          `O agente «${origem.name}» não tem versão para copiar. Crie o agente novo sem \`copiar_de\` (com \`prompt\`), ou monte a origem antes com plataforma_garantir_agente.`,
        );
      case "agent_insert_failed": {
        const teto = lerLimiteDeAgentesEstourado(resultado.message);
        if (teto !== null) throw new Recusa(recusaDoLimiteDeAgentesNoMcp(teto));
        if ((resultado.message ?? "").includes("ai_agents_name_unique")) {
          throw new Recusa(`Outro agente chamado «${nome}» acabou de ser criado nesta organização. Chame de novo: ele será usado, sem cópia nova.`);
        }
        throw new Error(`não consegui copiar o agente: ${resultado.message ?? "sem detalhe"}`);
      }
      default:
        throw new Error(`não consegui copiar a versão do agente: ${resultado.message ?? "sem detalhe"}`);
    }
  }

  const novo = resultado.agent as { id: string };
  void audit({
    action: "ai_agent.duplicated",
    actorUserId: c.autorUserId,
    organizationId: c.orgId,
    resourceType: "ai_agent",
    resourceId: novo.id,
    requestId: c.requestId,
    metadata: {
      source_agent_id: origem.id,
      source_version_id: resultado.sourceVersionId,
      source_version_copied: resultado.version !== null,
      via: "mcp_plataforma",
    },
  });
  const numero = (resultado.version as { channel_session_id?: unknown } | null)?.channel_session_id;
  return {
    desfecho: "copiou",
    origem: { id: origem.id, nome: origem.name, versao_copiada: resultado.sourceVersionId },
    numero_da_origem: typeof numero === "string" ? numero : null,
  };
}

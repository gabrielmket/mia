/**
 * GET /api/v1/cron/kb-conversations-batch
 *
 * Daily cron entry point for the conversations RAG ingestion (S-06.07).
 * Iterates active agents (one per org) and runs the anonymizer + chunker +
 * embedder + KB version build for each.
 *
 * Auth: `Authorization: Bearer <INTERNAL_CRON_SECRET>`. The secret is
 * env-gated and OPTIONAL: when absent, the endpoint refuses every request
 * (fail-closed) so a misconfigured deploy does not silently expose the cron.
 *
 * The legacy `INTERNAL_SECRET` is also accepted to keep parity with other
 * internal cron callers.
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";

import { ok, fail } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { ingestConversationsBatch } from "@/lib/ai/rag/ingest/conversations";
import { lerTodasAsPaginas } from "@/lib/leitura/todas-as-paginas";
import { createAdminClient } from "@/lib/supabase/admin";
import { autorizaCron } from "@/lib/auth/cron-auth";
import { STATUS_OPERANTE, ehOperante, statusDaOrgEmbutida } from "@/lib/organizacao/operante";

export const dynamic = "force-dynamic";

const LOOKBACK_HOURS = 24;

/**
 * FORK MIA (MIA-383) — quantas páginas de 1000 os agentes ativos da instalação
 * inteira podem ocupar. 20 mil é folga larga. Passou disso, a rodada falha
 * FECHADA (500, nenhuma empresa ingerida).
 */
const PAGINAS_DOS_AGENTES = 20;

interface AgentRow {
  id: string;
  organization_id: string;
  /** Status da org embutido — quem decide é `ehOperante`, não uma lista de ids. */
  organizations?: { status?: string | null } | Array<{ status?: string | null }> | null;
}

export async function GET(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();

  if (!autorizaCron(req)) {
    return fail("forbidden", "Cron secret missing or invalid.", 403, { requestId });
  }

  const admin = createAdminClient();
  const sinceTs = new Date(Date.now() - LOOKBACK_HOURS * 60 * 60 * 1000);

  // FORK MIA (MIA-383) — os agentes ativos INTEIROS, página a página. Antes era
  // uma leitura só, sem `range`: o PostgREST corta em 1000 linhas sem avisar, e a
  // empresa cujos agentes caíssem depois da linha 1000 nunca era ingerida. A
  // ordem é `created_at` com desempate por `id`: o "primeiro ativo" de cada
  // empresa (abaixo) é o mais antigo, e não o que a ordem física desse. Erro ou
  // leitura cortada: 500 antes de qualquer ingestão.
  const lidos = await lerTodasAsPaginas<AgentRow>(
    (de, ate, pedirContagem) =>
      admin
        .from("ai_agents")
        .select(
          "id, organization_id, organizations:organization_id!inner(status)",
          pedirContagem ? { count: "exact" } : undefined,
        )
        .eq("is_active", true)
        .eq("organizations.status", STATUS_OPERANTE)
        .order("created_at", { ascending: true })
        .order("id", { ascending: true })
        .range(de, ate),
    { paginasMaximas: PAGINAS_DOS_AGENTES },
  );

  if (lidos.erro) {
    console.error("[kb-conversations-cron] agent list failed", lidos.erro);
    return fail("internal_error", lidos.erro, 500, { requestId });
  }
  if (lidos.truncado) {
    console.error("[kb-conversations-cron] agent list truncated", lidos.linhas.length);
    return fail("internal_error", "Failed to list agents.", 500, { requestId });
  }

  // Organização parada (suspensa, redigida, arquivada) não gasta embedding: o
  // provedor cobra por token, e quem paga é o dono da instalação. O corte sai no
  // banco (o embed `!inner` + o filtro de status); o `ehOperante` abaixo é
  // cinto. Nunca uma lista de ids de paradas negada na URL.

  const agents = lidos.linhas;
  // Pick one agent per org (first active wins) to avoid double-ingesting.
  const seenOrgs = new Set<string>();
  const unique: AgentRow[] = [];
  for (const a of agents) {
    if (seenOrgs.has(a.organization_id) || !ehOperante(statusDaOrgEmbutida(a.organizations))) continue;
    seenOrgs.add(a.organization_id);
    unique.push(a);
  }

  let totalProcessed = 0;
  let totalFlagged = 0;
  let totalSkipped = 0;
  let orgsProcessed = 0;
  const failures: string[] = [];

  for (const agent of unique) {
    try {
      const result = await ingestConversationsBatch({
        organizationId: agent.organization_id,
        agentId: agent.id,
        sinceTs,
      });
      orgsProcessed++;
      totalProcessed += result.processed;
      totalFlagged += result.flaggedReview;
      totalSkipped += result.skipped;
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      console.error(
        "[kb-conversations-cron] org failed",
        agent.organization_id,
        detail,
      );
      failures.push(`${agent.organization_id}:${detail}`);
    }
  }

  // Rodada que não ingeriu, não sinalizou, não pulou e não falhou nada não é
  // mutação e não ocupa linha de auditoria (mesmo critério do snooze-watcher e
  // do recover-stuck-messages). `orgsProcessed` fica de propósito FORA da
  // condição: ele conta organizações VISITADAS, e visitar uma organização sem
  // conversa nova é exatamente o nada que esta guarda existe para não registrar.
  //
  // `failures` entra: uma rodada em que toda organização estourou tem os três
  // contadores em zero, e sem esta cláusula ficaria idêntica, na trilha, à
  // rodada de uma instalação sem conversa nenhuma.
  const houveEfeito =
    totalProcessed > 0 || totalFlagged > 0 || totalSkipped > 0 || failures.length > 0;
  if (houveEfeito) {
    await audit({
      action: "rag.conversations_batch_run",
      organizationId: null,
      metadata: {
        orgs_processed: orgsProcessed,
        total_processed: totalProcessed,
        total_flagged: totalFlagged,
        total_skipped: totalSkipped,
        failures: failures.length,
        since_ts: sinceTs.toISOString(),
      },
      requestId,
    });
  }

  return ok(
    {
      orgs_processed: orgsProcessed,
      total_processed: totalProcessed,
      total_flagged: totalFlagged,
      total_skipped: totalSkipped,
      failures,
    },
    { requestId },
  );
}

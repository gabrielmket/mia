import { requireSupportWrite } from "@/lib/impersonate/support";
/**
 * FORK MIA — POST /api/v1/obrigacoes/[id]/feita — "Marcar feita".
 *
 * A atividade recorrente foi feita: o ciclo vai para o histórico e o próximo
 * nasce sozinho, um período adiante da data do ciclo que terminou (e não de
 * hoje: o relatório do dia 5 feito no dia 8 continua vencendo todo dia 5).
 * Atividade que não se repete fica "feita" e sem próxima data.
 */
import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { logger } from "@/lib/logger";
import { paraATela } from "@/lib/obrigacoes/leitura";
import { ErroDepoisDaGravacao, marcarFeita } from "@/lib/obrigacoes/operacoes";
import { prepararRota, registrarAto, respostaDoErro } from "@/lib/obrigacoes/rota";
import type { ObrigacaoNaTela } from "@/lib/obrigacoes/tipos";

export const dynamic = "force-dynamic";

interface RouteCtx {
  params: Promise<{ id: string }>;
}

export async function POST(_req: NextRequest, ctx: RouteCtx): Promise<Response> {
  const bloqueio = await requireSupportWrite();
  if (bloqueio) return bloqueio;

  const requestId = randomUUID();
  const rota = await prepararRota("agent", requestId);
  if (!rota.ok) return rota.resposta;
  const { id } = await ctx.params;
  if (!z.string().uuid().safeParse(id).success) {
    return fail("not_found", rota.t("Item não encontrado."), 404, { requestId });
  }

  // Depois que o ciclo fechou, o sucesso não depende da releitura (o `proxima_em`
  // foi calculado antes de gravar). Responder erro aqui faria a pessoa clicar de
  // novo, e o segundo clique fecharia o ciclo seguinte, pulando um período.
  const avisarReleitura = (error: unknown) =>
    logger.warn("[obrigacoes] releitura depois de marcar feita", {
      organization_id: rota.orgId,
      obrigacao_id: id,
      error: String(error instanceof Error ? error.message : error),
    });

  try {
    const { item, proxima_em: proxima } = await marcarFeita(rota.ctx, id);
    await registrarAto(rota, {
      acao: "obrigacao.feita",
      item,
      porque: "Marcou uma atividade recorrente como feita",
      metadata: { feita_em: item.feita_em, proxima_em: proxima },
    });
    let naTela: ObrigacaoNaTela | null = null;
    try {
      naTela = (await paraATela(rota.supabase, rota.orgId, [item]))[0] ?? null;
    } catch (error) {
      avisarReleitura(error);
    }
    return ok({ item: naTela, proxima_em: proxima, hoje: rota.hoje }, { requestId });
  } catch (err) {
    if (err instanceof ErroDepoisDaGravacao && err.gravado) {
      const { anterior, proxima_em: proxima } = err.gravado;
      try {
        await registrarAto(rota, {
          acao: "obrigacao.feita",
          item: anterior,
          porque: "Marcou uma atividade recorrente como feita",
          metadata: { feita_em: rota.hoje, proxima_em: proxima },
        });
      } catch (erroDoRastro) {
        return respostaDoErro(erroDoRastro, rota);
      }
      avisarReleitura(err.causa);
      return ok({ item: null, proxima_em: proxima, hoje: rota.hoje }, { requestId });
    }
    return respostaDoErro(err, rota);
  }
}

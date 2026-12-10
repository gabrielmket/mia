import type { SupabaseClient } from "@supabase/supabase-js";

import { estornarSeCobrada } from "@/lib/broadcast/desfecho-da-campanha";
import { logger } from "@/lib/logger";

/**
 * QUEM REFAZ O ESTORNO QUE FICOU PARA TRÁS (D24).
 *
 * O desfecho do webhook devolve o crédito da mensagem que a Meta admitiu não
 * ter entregue (`estornarSeCobrada`). Quando o banco falha no meio dessa
 * devolução, a linha fica `falhou` com o preço, e ninguém voltava a ela: o
 * webhook não repete, e o desfecho não sai de `falhou`. O cliente ficava sem
 * o crédito.
 *
 * O cron do `broadcast-worker` chama esta varredura a cada minuto. Ela pega as
 * linhas `falhou` com preço e passa cada uma pela MESMA `estornarSeCobrada`:
 * um caminho só para devolver. Cada linha sai daqui de um de três jeitos:
 * `estornada` (o crédito voltou), "não cobrada" (`preco_cents` nulo, o débito
 * nunca veio) ou do jeito que estava (o banco falhou de novo, ou o débito
 * ainda pode chegar), e aí a volta seguinte confere outra vez.
 *
 * `falhou` sem preço é a recusa da Meta no envio: nunca foi cobrada e não
 * entra na leitura. No normal a leitura não acha nada; com 50 por volta, um
 * acúmulo se esvazia em poucos minutos, a mais antiga primeiro.
 */

/** Quantas linhas por volta do cron. */
const POR_VOLTA = 50;

export interface ResultadoDaVarredura {
  examinadas: number;
  estornadas: number;
  sem_debito: number;
  falhas: number;
}

/**
 * Lança se a LEITURA falhar (quem chama decide o que fazer com isso). Uma linha
 * que falha não para as outras: `estornarSeCobrada` não lança, e cada `"erro"`
 * dela conta em `falhas`.
 */
export async function refazerEstornosPendentes(admin: SupabaseClient): Promise<ResultadoDaVarredura> {
  const { data, error } = await admin
    .from("broadcast_recipients")
    .select("id, organization_id, preco_cents")
    .eq("status", "falhou")
    .gt("preco_cents", 0)
    .order("atualizado_em", { ascending: true })
    .limit(POR_VOLTA);
  if (error) {
    throw new Error(`não consegui ler os estornos pendentes do disparo: ${error.message}`);
  }

  const resultado: ResultadoDaVarredura = { examinadas: 0, estornadas: 0, sem_debito: 0, falhas: 0 };
  for (const linha of (data ?? []) as Array<{ id: string; organization_id: string; preco_cents: number | null }>) {
    resultado.examinadas += 1;
    let desfecho: Awaited<ReturnType<typeof estornarSeCobrada>>;
    try {
      desfecho = await estornarSeCobrada(admin, {
        organizationId: linha.organization_id,
        recipientId: linha.id,
        precoCents: Number(linha.preco_cents ?? 0),
      });
    } catch (e) {
      // `estornarSeCobrada` não lança; o cinto é para uma linha esquisita não
      // derrubar a volta das outras.
      logger.error("[broadcast] a varredura de estornos falhou numa linha", {
        recipient_id: linha.id,
        error: e instanceof Error ? e.message : String(e),
      });
      desfecho = "erro";
    }
    if (desfecho === "estornado") resultado.estornadas += 1;
    else if (desfecho === "sem_debito") resultado.sem_debito += 1;
    else resultado.falhas += 1;
  }
  return resultado;
}

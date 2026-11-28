/**
 * Cron — fecha as propostas que ninguém decidiu (spec 17 §4b).
 *
 * Duas filas, um relógio: `contact_field_proposals` (o dado do cliente que a IA
 * ouviu na conversa) e `lead_field_proposals` (o campo do CARD que a IA leu num
 * documento, #3316). As duas nasceram com `expires_at` obrigatório e as duas
 * precisam de quem cobre o prazo.
 *
 * A 0123 fez `expires_at` obrigatório. **Prazo que ninguém cobre é pior que
 * prazo nenhum**: promete um limite que não existe, e a pendência fica na ficha
 * para sempre — um badge permanente que simula atenção e adia a decisão em vez
 * de cobrá-la. Esta rota é quem cumpre a promessa daquela coluna.
 *
 * ⚠️ AS ORGS SAEM DE `contact_field_proposals`, NÃO DE `crm_leads`.
 *
 * A tentação era pendurar isto no `risk-watcher`, que já varre organizações no
 * mesmo tick. Mas ele lista quem tem LEAD ABERTO — e uma organização pode ter
 * proposta pendente sem nenhum negócio no funil (contato que só conversou).
 * Nessas, a proposta nunca venceria, e o sintoma seria invisível: "nada
 * venceu" tem a mesma cara de "nada vencia ainda".
 *
 * Rota própria e AGENDADA no mesmo commit: `tests/unit/cron-routes-scheduled.test.ts`
 * compara o diretório de rotas com o crontab e fica vermelho se alguma ficar
 * órfã. O comentário do `risk-watcher` conta o que acontece sem isso — uma rota
 * com teste e doc que ninguém chamava, por meses.
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";

import { ok, fail } from "@/lib/api/wrappers";
import { vencePropostasDeDado } from "@/lib/contacts/proposta-de-dado";
import { vencePropostasDeCampo } from "@/lib/leads/proposta-de-campos-por-documento";
import { lerTodasAsPaginas } from "@/lib/leitura/todas-as-paginas";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";
import { autorizaCron } from "@/lib/auth/cron-auth";

export const dynamic = "force-dynamic";

/** Teto por invocação — a próxima passada pega o resto. */
const ORG_LIMIT = 50;

/**
 * FORK MIA (MIA-383) — quantas páginas de 1000 as propostas vencidas de CADA
 * fila podem ocupar. A rodada de hora em hora vence o que acha, então a fila
 * fica perto de zero; 50 mil é folga para uma parada longa do agendador.
 * Passou disso, a rodada falha FECHADA (500, nada vence).
 */
const PAGINAS_DAS_PROPOSTAS = 50;

async function handle(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();

  if (!autorizaCron(req)) {
    return fail("forbidden", "Cron secret missing or invalid.", 403, { requestId });
  }

  const admin = createAdminClient();
  const agora = new Date();

  // Só quem TEM proposta vencida. Varrer todas as organizações a cada hora para
  // não achar nada é custo sem informação.
  //
  // FORK MIA (MIA-383) — as duas filas são lidas INTEIRAS, página a página, na
  // ordem de `id`. Antes eram leituras sem `range`: o PostgREST corta em 1000
  // linhas sem avisar, e a empresa cujas propostas vencidas caíssem todas depois
  // da linha 1000 nunca entrava na lista (a mesma forma do observador de risco,
  // MIA-320). Leitura cortada, de qualquer das duas filas: 500 antes de vencer
  // qualquer proposta, em vez de tratar as primeiras empresas como todas.
  const vencidasDaFila = (tabela: "contact_field_proposals" | "lead_field_proposals") =>
    lerTodasAsPaginas<{ organization_id: string }>(
      (de, ate, pedirContagem) =>
        admin
          .from(tabela)
          .select("organization_id", pedirContagem ? { count: "exact" } : undefined)
          .eq("status", "pending")
          .lt("expires_at", agora.toISOString())
          .order("id", { ascending: true })
          .range(de, ate),
      { paginasMaximas: PAGINAS_DAS_PROPOSTAS },
    );
  const doContato = await vencidasDaFila("contact_field_proposals");

  if (doContato.erro) {
    logger.error("[contact-proposals-watcher] query falhou", { error: doContato.erro, requestId });
    return fail("internal_error", "Failed to list organizations.", 500, { requestId });
  }

  // ⏳ A fila do CARD (#3316) entra na MESMA varredura, e não numa rota nova.
  //
  // `lead_field_proposals` nasceu com `expires_at` obrigatório e — no head do
  // #3415 — sem NENHUM consumidor: a proposta vencida continuava `pending`,
  // continuava aparecendo na tela e continuava bloqueando o índice único
  // parcial. O consumidor é este cron, que já existe, já está agendado no
  // entrypoint do scheduler e já paga o custo de acordar de hora em hora; uma
  // rota nova custaria uma linha de crontab, um teste de rota agendada e mais
  // uma coisa para o self-hoster esquecer.
  const doCard = await vencidasDaFila("lead_field_proposals");

  if (doCard.erro) {
    // Falha aqui NÃO derruba o vencimento das propostas de dado do contato (as
    // de cima já foram lidas): uma tabela que ainda não existe num clone antigo
    // não pode congelar a fila que já rodava.
    logger.error("[contact-proposals-watcher] query do card falhou", {
      error: doCard.erro,
      requestId,
    });
  }

  // FORK MIA (MIA-383) — cortada não é o mesmo que ilegível: a tabela existe e
  // tem mais do que coube, e seguir com o recorte trataria metade como tudo.
  if (doContato.truncado || doCard.truncado) {
    logger.error("[contact-proposals-watcher] leitura das propostas cortada", {
      contato: doContato.linhas.length,
      card: doCard.linhas.length,
      requestId,
    });
    return fail("internal_error", "Failed to list organizations.", 500, { requestId });
  }

  const orgs = [
    ...new Set([
      ...doContato.linhas.map((r) => r.organization_id),
      ...doCard.linhas.map((r) => r.organization_id),
    ]),
  ].slice(0, ORG_LIMIT);

  let vencidas = 0;
  let itens = 0;
  let vencidasNoCard = 0;
  const comErro: string[] = [];

  for (const org of orgs) {
    try {
      const r = await vencePropostasDeDado(admin, org, agora);
      vencidas += r.vencidas;
      itens += r.itensDeCaixa;
    } catch (e) {
      // Uma org que falha NÃO derruba as outras: um tenant com dado estranho
      // congelaria o vencimento de todos, e o sintoma ("nada venceu") seria
      // indistinguível de "não havia o que vencer".
      comErro.push(org);
      logger.error("[contact-proposals-watcher] org falhou", {
        organizationId: org,
        error: e instanceof Error ? e.message : String(e),
        requestId,
      });
    }

    try {
      const r = await vencePropostasDeCampo(admin, org, agora);
      vencidasNoCard += r.vencidas;
    } catch (e) {
      comErro.push(org);
      logger.error("[contact-proposals-watcher] vencimento do card falhou", {
        organizationId: org,
        error: e instanceof Error ? e.message : String(e),
        requestId,
      });
    }
  }

  return ok(
    {
      organizations: orgs.length,
      proposals_expired: vencidas,
      inbox_items: itens,
      // Nome próprio, e não somado em `proposals_expired`: uma varredura que
      // vence 0 propostas de contato e 7 do card tem de poder dizer isso. Somar
      // os dois faria "a fila do card parou de vencer" parecer tráfego normal.
      lead_field_proposals_expired: vencidasNoCard,
      orgs_with_error: comErro.length,
    },
    { requestId },
  );
}

export async function GET(req: NextRequest): Promise<Response> {
  return handle(req);
}

export async function POST(req: NextRequest): Promise<Response> {
  return handle(req);
}

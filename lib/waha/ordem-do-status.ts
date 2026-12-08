/**
 * FORK MIA (MIA-648) · A ORDEM DOS EVENTOS `session.status`.
 *
 * ─── O defeito, medido (MIA-647) ────────────────────────────────────────────
 *
 * Em 04/12, com o app reiniciando, o WAHA reenviou os eventos de status fora de
 * ordem: o `WORKING` das 04:21:29 chegou antes do `STARTING` das 04:21:24, e o
 * ingest gravou `STARTING` por último nos 5 números de uma empresa. Os números
 * estavam de pé, recebendo e enviando; o espelho dizia "Conectando…" até o
 * reconciliador corrigir. E `handleSessionStatus` regravava
 * `last_status_change_at` a cada evento, até o repetido, então o "conectado
 * desde" e a idade do status voltavam a zero sem o estado ter mudado.
 *
 * ─── A regra ────────────────────────────────────────────────────────────────
 *
 * Cada evento traz a hora em que o WAHA o emitiu (`timestamp` do envelope, em
 * milissegundos; medido na produção em 06/12). A hora do último evento APLICADO
 * fica em `channel_sessions.mia_status_do_evento_em` (migration 9182). Evento
 * com hora ANTERIOR à aplicada é ignorado inteiro: nem status, nem carimbo, nem
 * aviso. A mesma hora não é "mais velho" (o reenvio do mesmo evento passa, e
 * não muda nada porque o status é o mesmo).
 *
 * Não dá para comparar com `last_status_change_at`: ele é a hora em que o
 * status MUDOU, no nosso relógio, e não anda no evento repetido. No caso de
 * 04/12 o `WORKING` repetido não o moveria, e o `STARTING` velho passaria.
 *
 * Evento sem hora legível segue o caminho de sempre: quem não sabe a ordem não
 * descarta nada.
 *
 * ─── Onde se liga (`handleSessionStatus`, `lib/waha/ingest.ts`) ─────────────
 *
 * O miolo mora aqui e o ingest só chama, na ordem em que acontece:
 *   1. a leitura da linha, que já existia para o apelido e o número, traz também
 *      `COLUNAS_DA_ORDEM_DO_STATUS` (status, motivo e hora do último evento
 *      aplicado). É a linha do BANCO agora, e não a que a rota guarda por 30 s
 *      (`lib/waha/sessao-do-webhook.ts`): é com ela que se decide se o evento é
 *      velho e se o status mudou;
 *   2. `eventoDeStatusVelhoIgnorado`: o evento mais velho que o aplicado sai
 *      inteiro, antes de qualquer gravação;
 *   3. `camposDoStatus`: o carimbo só na mudança de status e a hora do evento;
 *   4. `soSeAHoraNaoForMaisVelha` e `gravouNaOrdem`: a mesma regra no UPDATE;
 *   5. `motivoGravado` e `defeitosQueOStatusNaoMede`: o que vai para
 *      `sincronizarSaudeDaConexao`, para o "não recebe" aberto pela varredura
 *      não ser fechado pelo evento de status.
 */
import type { DefeitoDoNumero } from "@/lib/channels/defeito-do-numero";
import { logger } from "@/lib/logger";

/** A coluna NOSSA com a hora (do WAHA) do último `session.status` aplicado. */
export const COLUNA_DA_HORA_DO_STATUS = "mia_status_do_evento_em";

/** A hora em que o WAHA emitiu o evento, em ISO, ou `null` quando ela não veio ou é ilegível. */
export function horaDoEventoDeStatus(envelope: { [chave: string]: unknown } | null | undefined): string | null {
  const bruto = envelope?.timestamp;
  if (typeof bruto !== "number" || !Number.isFinite(bruto) || bruto <= 0) return null;
  // A unidade pela ordem de grandeza, como `dataDoTimestamp` (ingest.ts), sem
  // importar dele (o ingest importa este módulo): o envelope traz milissegundos,
  // mas um proxy pode mandar segundos ou nanossegundos.
  const ms = bruto >= 1e16 ? bruto / 1e6 : bruto >= 1e11 ? bruto : bruto * 1000;
  const d = new Date(ms);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/** O evento é mais VELHO que o último aplicado? Sem uma das duas horas, não é. */
export function eventoMaisVelhoQueOAplicado(
  horaDoEvento: string | null,
  ultimaAplicada: string | null | undefined,
): boolean {
  if (!horaDoEvento || !ultimaAplicada) return false;
  const evento = Date.parse(horaDoEvento);
  const aplicada = Date.parse(ultimaAplicada);
  if (!Number.isFinite(evento) || !Number.isFinite(aplicada)) return false;
  return evento < aplicada;
}

// ─── O caminho do evento em `handleSessionStatus` ───────────────────────────

/** O que a leitura de `handleSessionStatus` pede a mais, depois de `display_name, phone_number`. */
export const COLUNAS_DA_ORDEM_DO_STATUS = `status, status_reason, ${COLUNA_DA_HORA_DO_STATUS}`;

/**
 * O evento é mais velho que o último aplicado e foi ignorado?
 *
 * O WAHA reenvia fora de ordem quando o app reinicia (04/12: o `STARTING` velho
 * chegou depois do `WORKING` novo e ficou gravado). Ignorado inteiro: nem
 * status, nem carimbo, nem aviso. `true` = quem chama sai sem fazer nada.
 */
export function eventoDeStatusVelhoIgnorado(
  linha: unknown,
  horaDoEvento: string | null,
  sessao: { id: string; organization_id: string },
  status: string,
): boolean {
  const ultimaAplicada = (linha as Record<string, unknown> | null)?.[COLUNA_DA_HORA_DO_STATUS] as
    | string
    | null
    | undefined;
  if (!eventoMaisVelhoQueOAplicado(horaDoEvento, ultimaAplicada)) return false;
  logger.info("waha.ingest: session.status mais velho que o último aplicado, ignorado", {
    channel_session_id: sessao.id,
    organization_id: sessao.organization_id,
    status,
  });
  return true;
}

/**
 * Os campos do UPDATE de `channel_sessions` que vêm do evento de status.
 *
 * O carimbo é da MUDANÇA de status, não do evento. O WAHA reconecta sozinho a
 * cada 50 min (MIA-647) e manda o mesmo `WORKING`; regravar
 * `last_status_change_at` a cada um zerava o "conectado desde" e a idade do
 * status. O status de referência é o do banco (a `linha` lida em
 * `handleSessionStatus`); sem ela, o da rota (`statusDaRota`). Sem nenhum dos
 * dois, é o primeiro carimbo. O `status` segue gravado sempre: o espelho nunca
 * congela. A hora do evento vai junto quando veio. (O upstream fez o mesmo na
 * v1.136, #5522, comparando só com o da rota; ao fundir, fica uma versão só.)
 */
export function camposDoStatus(
  status: string,
  agora: string,
  linha: unknown,
  statusDaRota: string | null | undefined,
  horaDoEvento: string | null,
): Record<string, unknown> {
  const statusAtual =
    linha && typeof linha === "object" && "status" in linha
      ? ((linha as { status: string | null }).status ?? null)
      : (statusDaRota ?? null);
  const mudouDeStatus = statusAtual == null || status !== statusAtual;
  const campos: Record<string, unknown> = mudouDeStatus ? { status, last_status_change_at: agora } : { status };
  if (horaDoEvento) campos[COLUNA_DA_HORA_DO_STATUS] = horaDoEvento;
  return campos;
}

/**
 * A regra da ordem no próprio UPDATE, para dois eventos processados ao mesmo
 * tempo (os dois leram a linha antes de qualquer um gravar): só grava se a hora
 * aplicada é vazia ou não é mais nova que a deste evento. Sem hora, a consulta
 * volta como veio.
 */
export function soSeAHoraNaoForMaisVelha<Q extends { or(filtro: string): Q }>(
  consulta: Q,
  horaDoEvento: string | null,
): Q {
  if (!horaDoEvento) return consulta;
  return consulta.or(
    `${COLUNA_DA_HORA_DO_STATUS}.is.null,${COLUNA_DA_HORA_DO_STATUS}.lte.${horaDoEvento}`,
  );
}

/**
 * Executa o UPDATE (já com `soSeAHoraNaoForMaisVelha`) e diz se o evento segue.
 *
 * Com hora, pede a linha de volta: nenhuma quer dizer que um evento mais novo
 * gravou primeiro, e este não avisa nada (`false`). Erro na gravação não cala o
 * aviso. Sem hora, grava como sempre e segue.
 */
export async function gravouNaOrdem(
  consulta: PromiseLike<unknown> & {
    select(colunas: string): PromiseLike<{ data: unknown; error: unknown }>;
  },
  horaDoEvento: string | null,
): Promise<boolean> {
  if (!horaDoEvento) {
    await consulta;
    return true;
  }
  const { data, error } = await consulta.select("id");
  return !(!error && Array.isArray(data) && data.length === 0);
}

/** O motivo gravado na linha lida, para o "não recebe" aberto pela varredura não ser fechado pelo evento. */
export function motivoGravado(linha: unknown): string | null | undefined {
  return (linha as { status_reason?: string | null } | null)?.status_reason;
}

/**
 * O que o evento de status NÃO mede: se o número RECEBE (quem mede é a
 * varredura, `lib/channels/entrada-atrasada.ts`). Sem isto, cada reconexão de
 * 50 min (`WORKING` de novo) fechava o aviso "não recebe", e a varredura
 * seguinte abria outro: um aviso novo na Central a cada ciclo.
 */
export function defeitosQueOStatusNaoMede(): DefeitoDoNumero["tipo"][] {
  return ["nao_recebe"];
}

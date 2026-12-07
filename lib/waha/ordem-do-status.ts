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
 */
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

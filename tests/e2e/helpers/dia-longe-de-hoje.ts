/**
 * O DIA LONGE DE HOJE — conta pura, sem `@playwright/test`, para o teste de
 * unidade (`tests/unit/agenda-dia-longe-de-hoje.test.ts`) poder pôr o relógio
 * em qualquer instante. Quem lê o relógio do navegador e chama esta conta é
 * `diasLongeDeHojeNoNavegador`, em `agenda-semana-integra.ts`.
 */

/** Um formatador por fuso: montar `Intl.DateTimeFormat` custa caro. */
const formatadores = new Map<string, Intl.DateTimeFormat>();

/** O dia (`yyyy-MM-dd`) em que um instante cai, lido no `fuso` pedido. */
function diaNoFuso(instanteMs: number, fuso: string): string {
  let formatador = formatadores.get(fuso);
  if (!formatador) {
    formatador = new Intl.DateTimeFormat("en-US", {
      timeZone: fuso,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    });
    formatadores.set(fuso, formatador);
  }
  const partes = formatador.formatToParts(instanteMs);
  const parte = (tipo: string) => partes.find((p) => p.type === tipo)!.value;
  return `${parte("year")}-${parte("month")}-${parte("day")}`;
}

/** O dia de calendário seguinte a `dia` (`yyyy-MM-dd`), sem fuso nem horário de verão. */
function diaSeguinte(dia: string): string {
  const [ano, mes, d] = dia.split("-").map(Number);
  return diaNoFuso(Date.UTC(ano!, mes! - 1, d! + 1, 12), "UTC");
}

/**
 * Os `dias` que caem DEPOIS DE AMANHÃ em todos os `fusos` — nenhum deles é hoje,
 * nem amanhã, em fuso nenhum da lista. Função pura: o instante é parâmetro.
 *
 * ═══ O defeito que este filtro existe para fechar ═══════════════════════════
 *
 * `cliente-pela-agenda` prova que "Cliente desde" mostra o dia em que se
 * COMBINOU (`created_at`, agora) e não o dia do horário (`starts_at`), e o faz
 * comparando os dois em `dd/MM/yyyy` no fuso do navegador. Reprovou em quatro
 * rodadas seguidas na noite de domingo, 2026-12-06 (runs 47718211016,
 * 47718799768, 47724602962, 47724989297), com
 * `not.toContainText("07/12/2026")` recebendo `"Cliente desde07/12/2026"`.
 *
 * A grade ancora no dia de hoje da ORGANIZAÇÃO (Brasília) e a semana começa na
 * segunda. Das 21h à meia-noite de domingo em Brasília, a semana seguinte começa
 * AMANHÃ em Brasília — e amanhã em Brasília já é HOJE em UTC, o fuso do
 * navegador da CI. O primeiro dia com vaga da semana desenhada era o próprio
 * dia do `created_at`, e as duas datas ficavam iguais na ficha.
 *
 * Por que "depois de amanhã" e não só "não é hoje": o instante é lido ANTES de
 * marcar, e o `created_at` nasce segundos depois. Se a meia-noite de algum fuso
 * passar entre os dois, "hoje" anda um dia; a folga de um dia cobre isso.
 *
 * Prova sem esperar a janela: `tests/unit/agenda-dia-longe-de-hoje.test.ts`,
 * com o instante de domingo 21h30 em Brasília.
 */
export function diasLongeDeHoje(
  dias: readonly string[],
  agoraMs: number,
  fusos: readonly string[],
): string[] {
  const amanhaMaisTarde = fusos
    .map((fuso) => diaSeguinte(diaNoFuso(agoraMs, fuso)))
    .sort()
    .at(-1)!;
  // `yyyy-MM-dd` compara como texto na mesma ordem em que compara como data.
  return dias.filter((dia) => dia > amanhaMaisTarde);
}

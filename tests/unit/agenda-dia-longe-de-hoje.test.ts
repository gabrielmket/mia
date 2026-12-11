/**
 * O DIA LONGE DE HOJE — a prova, sem esperar a janela, de que
 * `cliente-pela-agenda.spec.ts` não escolhe mais um horário no dia de hoje.
 *
 * A spec reprovou em quatro rodadas seguidas na noite de domingo, 2026-12-06,
 * com `not.toContainText("07/12/2026")` recebendo `"Cliente desde07/12/2026"`:
 * o primeiro dia com vaga da semana seguinte (escolhida em Brasília) era o
 * próprio dia do `created_at` no navegador da CI (UTC). O cabeçalho de
 * `diasLongeDeHoje`, em `tests/e2e/helpers/agenda-semana-integra.ts`, tem a
 * conta inteira.
 *
 * O e2e não tem como pôr o relógio nessa hora: `page.clock` muda só o navegador,
 * e o `created_at` sai do banco e a semana da grade sai do servidor, os dois no
 * relógio real. Por isso o instante é parâmetro aqui.
 */
import { describe, expect, it } from "vitest";

import { diasLongeDeHoje } from "../e2e/helpers/dia-longe-de-hoje";

const BRASILIA = "America/Sao_Paulo";
const FUSOS_DA_CI = ["UTC", "UTC", BRASILIA]; // navegador, UTC, organização

const formatadores = new Map<string, Intl.DateTimeFormat>();
function diaNoFuso(instante: Date, fuso: string): string {
  let f = formatadores.get(fuso);
  if (!f) formatadores.set(fuso, (f = new Intl.DateTimeFormat("en-CA", { timeZone: fuso })));
  return f.format(instante);
}

/** Os sete dias (seg→dom) da semana SEGUINTE à de `instante`, contada em Brasília. */
function semanaSeguinteEmBrasilia(instante: Date): string[] {
  const [ano, mes, dia] = diaNoFuso(instante, BRASILIA).split("-").map(Number);
  const hoje = new Date(Date.UTC(ano!, mes! - 1, dia!, 12));
  const desdeSegunda = (hoje.getUTCDay() + 6) % 7;
  return Array.from({ length: 7 }, (_, i) => {
    const d = new Date(hoje);
    d.setUTCDate(d.getUTCDate() - desdeSegunda + 7 + i);
    return d.toISOString().slice(0, 10);
  });
}

describe("diasLongeDeHoje", () => {
  // Domingo, 2026-12-06, 21h30 em Brasília = segunda, 2026-12-07, 00h30 UTC.
  const domingoNoite = new Date("2026-12-07T00:30:00Z");
  const semana = semanaSeguinteEmBrasilia(domingoNoite);

  it("controle: sem o filtro, domingo às 21h30 de Brasília o horário cai no dia do combinado em UTC", () => {
    expect(semana).toEqual([
      "2026-12-07",
      "2026-12-08",
      "2026-12-09",
      "2026-12-10",
      "2026-12-11",
      "2026-12-12",
      "2026-12-13",
    ]);
    // A regra de antes: o primeiro dia da semana desenhada (seg a sex têm vaga).
    const escolhidoAntes = [...semana].sort()[0];
    // O `created_at` é agora; a ficha o formata no fuso do navegador da CI.
    expect(escolhidoAntes).toBe(diaNoFuso(domingoNoite, "UTC"));
  });

  it("com o filtro, o dia escolhido não é hoje nem amanhã em nenhum dos fusos", () => {
    const longe = diasLongeDeHoje(semana, domingoNoite.getTime(), FUSOS_DA_CI);
    expect(longe[0]).toBe("2026-12-09");
    for (const fuso of FUSOS_DA_CI) {
      expect(longe).not.toContain(diaNoFuso(domingoNoite, fuso));
    }
  });

  it("a meia-noite passando entre ler o relógio e marcar não traz o dia de volta", () => {
    // Lido 1 min antes da meia-noite UTC (20h59 de domingo em Brasília); o
    // `created_at` nasce 2 min depois, já na segunda em UTC.
    const lido = new Date("2026-12-06T23:59:00Z");
    const marcado = new Date(lido.getTime() + 2 * 60_000);
    const longe = diasLongeDeHoje(semanaSeguinteEmBrasilia(lido), lido.getTime(), FUSOS_DA_CI);
    for (const fuso of FUSOS_DA_CI) {
      expect(longe).not.toContain(diaNoFuso(marcado, fuso));
    }
  });

  it("varrendo a semana inteira de hora em hora, sobra dia útil e nenhum é o dia do combinado", () => {
    const navegadores = ["UTC", BRASILIA, "Pacific/Kiritimati", "Pacific/Pago_Pago"];
    const inicio = Date.UTC(2026, 11, 6); // domingo
    for (let t = inicio; t < inicio + 8 * 86_400_000; t += 60 * 60_000) {
      const agora = new Date(t);
      const semanaDesenhada = semanaSeguinteEmBrasilia(agora);
      for (const navegador of navegadores) {
        const fusos = [navegador, "UTC", BRASILIA];
        const longe = diasLongeDeHoje(semanaDesenhada, t, fusos);
        // seg a sex são os dias com vaga da jornada da spec
        const uteis = longe.filter((d) => semanaDesenhada.indexOf(d) < 5);
        expect(uteis.length, `${agora.toISOString()} em ${navegador}`).toBeGreaterThan(0);
        const combinado = diaNoFuso(new Date(t + 5 * 60_000), navegador);
        expect(longe, `${agora.toISOString()} em ${navegador}`).not.toContain(combinado);
      }
    }
  });
});

/**
 * O relógio adiantado faz o que o cabeçalho de tests/setup/relogio-adiantado.ts
 * promete (MIA-462).
 *
 * O setup só roda na rodada semanal (relogio-adiantado.yml). Sem este teste, um
 * bump do vitest que mude como `useRealTimers`, `spyOn` ou os fake timers devolvem
 * o `Date` viraria vermelho falso na segunda-feira, e ninguém saberia se é bomba
 * de data ou defeito do relógio. Aqui ele roda na suíte normal, em todo PR.
 *
 * O setup é importado com `RELOGIO_ADIANTADO_DIAS=14` e liga o Proxy para este
 * arquivo só: o `afterAll` devolve o `Date` real. Na própria rodada semanal o
 * arquivo é pulado, porque lá o setup já está carregado com os dias do disparo e
 * o "Date real" daqui já seria o adiantado.
 */
import { afterAll, describe, expect, it, vi } from "vitest";

const DIA_MS = 24 * 60 * 60 * 1000;
const DIAS = 14;
const FOLGA_MS = 2_000;

const naRodadaDoRelogio = process.env.RELOGIO_ADIANTADO_DIAS !== undefined;
const DataReal = globalThis.Date;

let diasDeAdiantamento: (valor: string | undefined) => number = () => NaN;
if (!naRodadaDoRelogio) {
  process.env.RELOGIO_ADIANTADO_DIAS = String(DIAS);
  // Import no topo do arquivo: o `beforeEach` do setup fica preso a este arquivo.
  ({ diasDeAdiantamento } = await import("../setup/relogio-adiantado"));
  delete process.env.RELOGIO_ADIANTADO_DIAS;
}

afterAll(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  globalThis.Date = DataReal;
});

const adiantadoAgora = () => DataReal.now() + DIAS * DIA_MS;
const pertoDe = (valor: number, esperado: number) => expect(Math.abs(valor - esperado)).toBeLessThan(FOLGA_MS);

describe.skipIf(naRodadaDoRelogio)("relógio adiantado (tests/setup/relogio-adiantado.ts)", () => {
  it("lê RELOGIO_ADIANTADO_DIAS: padrão 14, inteiro com sinal, recusa o resto", () => {
    expect(diasDeAdiantamento(undefined)).toBe(14);
    expect(diasDeAdiantamento("  ")).toBe(14);
    expect(diasDeAdiantamento("0")).toBe(0);
    expect(diasDeAdiantamento("-3")).toBe(-3);
    expect(diasDeAdiantamento("30")).toBe(30);
    expect(() => diasDeAdiantamento("1.5")).toThrow(/inteiro/);
    expect(() => diasDeAdiantamento("dez")).toThrow(/inteiro/);
    expect(() => diasDeAdiantamento("4000")).toThrow(/inteiro/);
  });

  it("troca o Date global por um que anda N dias à frente", () => {
    expect(globalThis.Date).not.toBe(DataReal);
    pertoDe(Date.now(), adiantadoAgora());
    pertoDe(new Date().getTime(), adiantadoAgora());
    pertoDe(DataReal.parse(Date()), adiantadoAgora());
    expect(typeof Date()).toBe("string");
  });

  it("data com argumento continua literal", () => {
    expect(new Date(0).getTime()).toBe(0);
    expect(new Date("2026-12-01T10:00:00Z").toISOString()).toBe("2026-12-01T10:00:00.000Z");
    expect(new Date(2026, 0, 2).getTime()).toBe(new DataReal(2026, 0, 2).getTime());
  });

  it("instanceof, prototype, estáticos e subclasse continuam os do Date real", () => {
    const agora = new Date();
    expect(agora).toBeInstanceOf(Date);
    expect(agora).toBeInstanceOf(DataReal);
    expect(new DataReal()).toBeInstanceOf(Date);
    expect(Date.prototype).toBe(DataReal.prototype);
    expect(Date.UTC(2026, 11, 1)).toBe(DataReal.UTC(2026, 11, 1));
    expect(Date.parse("2026-12-01T00:00:00Z")).toBe(DataReal.parse("2026-12-01T00:00:00Z"));
    expect(Object.prototype.toString.call(agora)).toBe("[object Date]");
    expect(structuredClone(agora).getTime()).toBe(agora.getTime());

    class Prazo extends Date {
      venceu(): boolean {
        return this.getTime() < Date.now();
      }
    }
    const prazo = new Prazo();
    expect(prazo).toBeInstanceOf(Prazo);
    expect(prazo).toBeInstanceOf(Date);
    pertoDe(prazo.getTime(), adiantadoAgora());
    expect(new Prazo(0).venceu()).toBe(true);
  });

  it("limitação conhecida: o constructor da instância é o Date real, não o Proxy", () => {
    // Documentada no cabeçalho do setup. Se um dia isto mudar, atualize os dois.
    expect(new Date().constructor).toBe(DataReal);
    expect(new Date().constructor).not.toBe(Date);
  });

  it("vi.spyOn(Date, 'now') vale sem os N dias por cima, não mexe no new Date() e o mockRestore devolve o adiantado", () => {
    const espiao = vi.spyOn(Date, "now").mockReturnValue(1_000);
    expect(Date.now()).toBe(1_000);
    pertoDe(new Date().getTime(), adiantadoAgora());
    espiao.mockRestore();
    pertoDe(Date.now(), adiantadoAgora());
    expect(globalThis.Date).not.toBe(DataReal);
  });

  it("Date.now atribuído à mão e apagado volta ao adiantado", () => {
    Date.now = () => 7;
    expect(Date.now()).toBe(7);
    delete (Date as { now?: unknown }).now;
    pertoDe(Date.now(), adiantadoAgora());
  });

  it("useFakeTimers sem setSystemTime parte do agora adiantado e o useRealTimers devolve este Date", () => {
    vi.useFakeTimers();
    try {
      pertoDe(Date.now(), adiantadoAgora());
      pertoDe(new Date().getTime(), adiantadoAgora());
      vi.advanceTimersByTime(DIA_MS);
      pertoDe(Date.now(), adiantadoAgora() + DIA_MS);
    } finally {
      vi.useRealTimers();
    }
    pertoDe(Date.now(), adiantadoAgora());
  });

  it("useFakeTimers com setSystemTime usa a data pedida e o useRealTimers devolve o adiantado", () => {
    const fixa = DataReal.UTC(2026, 11, 1, 10);
    vi.useFakeTimers();
    try {
      vi.setSystemTime(fixa);
      expect(Date.now()).toBe(fixa);
      expect(new Date().getTime()).toBe(fixa);
    } finally {
      vi.useRealTimers();
    }
    pertoDe(Date.now(), adiantadoAgora());
  });

  it("setSystemTime sem fake timers usa a data pedida (o useRealTimers devolve o Date real)", () => {
    const fixa = DataReal.UTC(2026, 11, 1, 10);
    vi.setSystemTime(fixa);
    expect(Date.now()).toBe(fixa);
    vi.useRealTimers();
    // Aqui o vitest devolve o Date que guardou ao carregar, que é o real.
    expect(globalThis.Date).toBe(DataReal);
  });

  it("o beforeEach religa o adiantado no teste seguinte", () => {
    expect(globalThis.Date).not.toBe(DataReal);
    pertoDe(Date.now(), adiantadoAgora());
  });
});

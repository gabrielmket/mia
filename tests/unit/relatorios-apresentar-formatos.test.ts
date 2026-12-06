// @vitest-environment node
/**
 * FORK MIA (MIA-645, P6) · OS NÚMEROS QUE O MONTADOR MOSTRA.
 *
 * A conta é do banco (`motor-de-conta-dos-relatorios`); o que vem DEPOIS dela
 * (arredondar, dividir os centavos por 100, o sinal da variação, "dia" ou
 * "dias", a data no fuso da empresa) mora em `lib/relatorios/apresentar.ts`,
 * que as telas do montador e do painel, a planilha e o MCP importam. Até aqui
 * só `modeloDoGrafico` e `rotuloDaChave` tinham teste: trocar um `Math.round`
 * ou o `/100` passava verde.
 *
 * Duas bordas saíam erradas e ficam presas aqui:
 * - `tempoDeEspera(59.6)` dava "60 s" (comparava com 60 antes de arredondar);
 * - a variação em taxa que arredonda para zero dava "-0 pontos" com seta para
 *   baixo, sem diferença nenhuma (o ramo de porcentagem já dava "+0%").
 */
import { describe, expect, it } from "vitest";

import { dataCurta, formatarValor, tempoDeEspera, variacao, type Formato } from "@/lib/relatorios/apresentar";

const t = (s: string) => s;
const F: Formato = { tag: "pt-BR", moeda: "BRL", t };

/** O `Intl` separa moeda e número com espaço inquebrável; o teste compara o texto. */
const txt = (s: string) => s.replace(/\s/g, " ");

describe("formatarValor", () => {
  it.each([null, undefined, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY])("%s dá \"sem dado\"", (v) => {
    for (const formato of ["n", "r", "%", "d", "t"] as const) expect(formatarValor(formato, v, F)).toBe("sem dado");
  });

  it("\"n\" arredonda, com o separador do idioma", () => {
    expect(formatarValor("n", 1234.4, F)).toBe("1.234");
    expect(formatarValor("n", 1234.5, F)).toBe("1.235");
    expect(formatarValor("n", 0, F)).toBe("0");
  });

  it("⭐ \"r\" recebe CENTAVOS e mostra reais sem centavos", () => {
    expect(txt(formatarValor("r", 123456, F))).toBe("R$ 1.235");
    expect(txt(formatarValor("r", 800000, F))).toBe("R$ 8.000");
    expect(txt(formatarValor("r", 0, F))).toBe("R$ 0");
  });

  it("\"r\" curto passa a compacto a partir de 1.000.000 de centavos (R$ 10 mil)", () => {
    expect(txt(formatarValor("r", 999_999, F, true))).toBe("R$ 10.000");
    // O ICU muda de versão para versão: o Node 22 (CI e imagem `node:22-alpine`)
    // dá "R$ 10,0 mil" e o Node 24 dá "R$ 10 mil". O que importa aqui é o corte
    // para o compacto; a casa decimal fica com o Node da imagem.
    expect(txt(formatarValor("r", 1_000_000, F, true))).toMatch(/^R\$ 10(,0)? mil$/);
    expect(txt(formatarValor("r", 12_345_678, F, true))).toBe("R$ 123,5 mil");
    // Fora do eixo, o mesmo valor sai inteiro.
    expect(txt(formatarValor("r", 12_345_678, F))).toBe("R$ 123.457");
  });

  it("\"%\" arredonda e põe o símbolo", () => {
    expect(formatarValor("%", 57.14, F)).toBe("57%");
    expect(formatarValor("%", 57.5, F)).toBe("58%");
  });

  it("⭐ \"d\" diz \"dia\" entre 0,95 e 1,04 e \"dias\" fora disso", () => {
    expect(formatarValor("d", 0.94, F)).toBe("0,9 dias");
    expect(formatarValor("d", 0.95, F)).toBe("1 dia");
    expect(formatarValor("d", 1, F)).toBe("1 dia");
    expect(formatarValor("d", 1.04, F)).toBe("1 dia");
    expect(formatarValor("d", 1.05, F)).toBe("1,1 dias");
    expect(formatarValor("d", 12.5, F)).toBe("12,5 dias");
    expect(formatarValor("d", 0, F)).toBe("0 dias");
  });

  it("\"d\" curto vira \"d\"", () => {
    expect(formatarValor("d", 12.5, F, true)).toBe("12,5 d");
    expect(formatarValor("d", 1, F, true)).toBe("1 d");
  });

  it("\"t\" delega a `tempoDeEspera`", () => {
    expect(formatarValor("t", 420, F)).toBe(tempoDeEspera(420, t));
    expect(formatarValor("t", 420, F)).toBe("7 min");
  });
});

describe("tempoDeEspera", () => {
  it.each([
    [0, "0 s"],
    [12, "12 s"],
    [59, "59 s"],
    [59.4, "59 s"],
    [59.6, "1 min"],
    [60, "1 min"],
    [420, "7 min"],
    [3_599, "1 h"],
    [3_600, "1 h"],
    [3_660, "1 h 1 min"],
    [4_800, "1 h 20 min"],
    [47 * 3600 + 59 * 60, "47 h 59 min"],
    [48 * 3600, "2 dias"],
    [72 * 3600, "3 dias"],
  ])("⭐ %s s dá %j", (segundos, esperado) => {
    expect(tempoDeEspera(segundos, t)).toBe(esperado);
  });
});

describe("variacao", () => {
  it("nulo de qualquer lado dá nulo", () => {
    expect(variacao(null, 10, "n", F)).toBeNull();
    expect(variacao(10, null, "n", F)).toBeNull();
    expect(variacao(null, null, "%", F)).toBeNull();
  });

  it("anterior 0: \"igual\" se o atual também é 0, \"sem base anterior\" se cresceu", () => {
    expect(variacao(0, 0, "n", F)).toEqual({ texto: "igual", sobe: true });
    expect(variacao(5, 0, "n", F)).toEqual({ texto: "sem base anterior", sobe: true });
    expect(variacao(500000, 0, "r", F)).toEqual({ texto: "sem base anterior", sobe: true });
  });

  it("⭐ porcentagem contra o anterior, com o sinal", () => {
    expect(variacao(112, 100, "n", F)).toEqual({ texto: "+12%", sobe: true });
    expect(variacao(88, 100, "n", F)).toEqual({ texto: "-12%", sobe: false });
    expect(variacao(100, 100, "r", F)).toEqual({ texto: "+0%", sobe: true });
    // A queda que arredonda para zero já saía "+0%".
    expect(variacao(999, 1000, "n", F)).toEqual({ texto: "+0%", sobe: true });
  });

  it("⭐ em taxa, a diferença em pontos", () => {
    expect(variacao(40, 36.5, "%", F)).toEqual({ texto: "+3,5 pontos", sobe: true });
    expect(variacao(36.5, 40, "%", F)).toEqual({ texto: "-3,5 pontos", sobe: false });
    expect(variacao(40, 40, "%", F)).toEqual({ texto: "+0 pontos", sobe: true });
  });

  it("⭐ em taxa, a diferença que arredonda para zero sai \"+0 pontos\", sem seta para baixo", () => {
    expect(variacao(10.02, 10.05, "%", F)).toEqual({ texto: "+0 pontos", sobe: true });
    expect(variacao(10.05, 10.02, "%", F)).toEqual({ texto: "+0 pontos", sobe: true });
    // Logo acima do arredondamento, a queda continua queda.
    expect(variacao(10, 10.2, "%", F)).toEqual({ texto: "-0,2 pontos", sobe: false });
  });
});

describe("dataCurta", () => {
  it("⭐ `AAAA-MM-DD` não passa por fuso nenhum", () => {
    for (const fuso of ["America/Sao_Paulo", "UTC", "Asia/Tokyo", "Pacific/Honolulu"]) {
      expect(dataCurta("2026-10-05", fuso)).toBe("05/10/2026");
    }
  });

  it("⭐ o instante cai no dia do fuso da empresa", () => {
    // 01h de 01/11 em UTC são 22h de 31/10 em Brasília.
    expect(dataCurta("2026-11-01T01:00:00Z", "America/Sao_Paulo")).toBe("31/10/2026");
    expect(dataCurta("2026-11-01T01:00:00Z", "UTC")).toBe("01/11/2026");
  });

  it("vazio e texto inválido dão \"\"", () => {
    expect(dataCurta("", "America/Sao_Paulo")).toBe("");
    expect(dataCurta(null, "America/Sao_Paulo")).toBe("");
    expect(dataCurta(undefined, "America/Sao_Paulo")).toBe("");
    expect(dataCurta("ontem", "America/Sao_Paulo")).toBe("");
  });
});

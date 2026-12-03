// @vitest-environment node
/**
 * A marca PADRÃO do produto desenha a MIA, nunca o "D" do Deskcomm (MIA-435, MIA-437).
 *
 * Arquivo nosso, de propósito: o desenho mora em `lib/branding/desenho.ts`, que
 * é do upstream, e a fusão pode trazer o "D" de volta "pegando o lado dele" num
 * conflito. Pino que mora no arquivo que a fusão edita não é pino, por isso a
 * geometria da MIA está escrita aqui por extenso, copiada do favicon do site
 * (https://iamia.com.br/favicon.svg, fundo #141519 e desenho #5ECBA8).
 *
 * O defeito que isto cobre (relato do Gabriel, 01/12/2026): o fork trocou o
 * NOME padrão para "MIA" e deixou o DESENHO do upstream. Sem marca configurada,
 * ou com a leitura da marca falhando (`marcaDaSaida` cai no padrão do produto),
 * a aba dizia "MIA" no título e mostrava o "D" no ícone.
 *
 * Mede o PNG de verdade (o mesmo `ImageResponse` que a produção usa), e não só
 * o fonte: a cor dos pixels é o que o cliente vê na aba e no app instalado.
 */
import fs from "node:fs";
import path from "node:path";

import { beforeEach, describe, expect, it, vi } from "vitest";

import { lerPng } from "../helpers/png-sintetico";

vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/env", () => ({ env: {} }));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => {
    throw new Error("banco fora do ar");
  },
}));
/** A leitura da marca da instalação falha: é o caminho da hipótese da MIA-435. */
vi.mock("@/lib/branding/instalacao", () => ({
  marcaDaInstalacao: async () => {
    throw new Error("banco fora do ar");
  },
}));

const RAIZ = process.cwd();

/** O "M" do favicon do site, por extenso. Não importe de `desenho.ts`. */
const M_DA_MIA =
  "M 187.0625 -16.453125 L 154.578125 -16.453125 L 272.796875 -138.5625 L 326.921875 -138.5625 L 326.921875 0 L 272.796875 0 L 272.796875 -94.390625 L 289.03125 -87.6875 L 203.515625 0 L 138.5625 0 L 52.828125 -87.46875 L 69.28125 -94.171875 L 69.28125 0 L 15.15625 0 L 15.15625 -138.5625 L 69.28125 -138.5625 Z M 187.0625 -16.453125";
const GRAFITE = [0x14, 0x15, 0x19];
const MENTA = [0x5e, 0xcb, 0xa8];
/** O começo do "D" aberto do upstream e a sálvia dele: nenhum dos dois pode voltar. */
const D_DO_UPSTREAM = "M26 108V43";
const SALVIA_DO_UPSTREAM = [0x50, 0x6d, 0x48];

const COMO_RESOLVER =
  "O desenho padrão voltou a ser o do upstream (o D do Deskcomm). Numa fusão, fique com o " +
  "lado da MIA em lib/branding/desenho.ts e nos arquivos que desenham o símbolo. " +
  "Ver tests/unit/marca-padrao-e-a-da-mia.test.ts.";

function perto(a: readonly number[], b: readonly number[], tolerancia = 24): boolean {
  return a.every((v, i) => Math.abs(v - (b[i] ?? 0)) <= tolerancia);
}

/** Conta os pixels opacos de cada cor no PNG. */
function contar(png: Buffer) {
  const { rgba, largura, altura } = lerPng(png);
  let grafite = 0;
  let menta = 0;
  let salvia = 0;
  let opacos = 0;
  for (let i = 0; i < largura * altura; i++) {
    const alfa = rgba[4 * i + 3] ?? 0;
    if (alfa < 200) continue;
    opacos++;
    const cor = [...rgba.subarray(4 * i, 4 * i + 3)];
    if (perto(cor, GRAFITE)) grafite++;
    if (perto(cor, MENTA)) menta++;
    // Tolerância curta: a borda antisserrilhada entre grafite e menta passa
    // perto da sálvia, mas sempre com mais azul que vermelho (a sálvia, não).
    if (perto(cor, SALVIA_DO_UPSTREAM, 8)) salvia++;
  }
  const total = largura * altura;
  return { largura, altura, rgba, total, opacos, grafite, menta, salvia };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("o desenho padrão é o da MIA", () => {
  it("o símbolo é o M do site sobre o ladrilho grafite, sem o módulo do D", async () => {
    const { SIMBOLO, CORES_DA_MARCA } = await import("@/lib/branding/desenho");
    expect(SIMBOLO.d, COMO_RESOLVER).toBe(M_DA_MIA);
    expect(SIMBOLO.viewBox, COMO_RESOLVER).toBe("-23.5 -65.5 390 390");
    expect(SIMBOLO.fundo, COMO_RESOLVER).toEqual({ x: -23.5, y: -65.5, width: 390, height: 390, rx: 86 });
    expect(CORES_DA_MARCA.simbolo, COMO_RESOLVER).toEqual({ fundo: "#141519", desenho: "#5ecba8" });
    expect("modulo" in SIMBOLO, COMO_RESOLVER).toBe(false);
  });

  it("o logotipo é a palavra MIa, que começa pelo mesmo M, sem o sufixo CRM", async () => {
    const { LOGOTIPO } = await import("@/lib/branding/desenho");
    expect(LOGOTIPO.nome, COMO_RESOLVER).toHaveLength(3);
    expect(LOGOTIPO.nome[0]?.d, COMO_RESOLVER).toBe(M_DA_MIA);
    expect("sufixo" in LOGOTIPO, COMO_RESOLVER).toBe(false);
    expect("simbolo" in LOGOTIPO, COMO_RESOLVER).toBe(false);
  });

  it("nenhum arquivo que desenha a marca do produto traz o D ou o módulo de volta", () => {
    const arquivos = [
      "lib/branding/desenho.ts",
      "components/branding/MarcaDoProduto.tsx",
      "app/icon.tsx",
      "lib/branding/icone-do-app.tsx",
    ];
    for (const arquivo of arquivos) {
      const fonte = fs.readFileSync(path.join(RAIZ, arquivo), "utf8");
      expect(fonte.includes(D_DO_UPSTREAM), `${arquivo}: ${COMO_RESOLVER}`).toBe(false);
      expect(/\bmodulo\b/.test(fonte), `${arquivo}: ${COMO_RESOLVER}`).toBe(false);
      expect(/#506d48|#82a077/i.test(fonte), `${arquivo}: ${COMO_RESOLVER}`).toBe(false);
    }
  });
});

describe("com a leitura da marca falhando, o ícone continua o da MIA", () => {
  it("a falha cai no padrão do produto, que é a marca da MIA", async () => {
    const { marcaDaSaida } = await import("@/lib/branding/saida");
    const { marcaEhADoProduto } = await import("@/lib/branding");
    const marca = await marcaDaSaida(null);
    expect(marca.nome).toBe("MIA");
    expect(marca.logoUrl).toBeNull();
    expect(marcaEhADoProduto({ name: marca.nome, logoUrl: marca.logoUrl })).toBe(true);
  });

  it("a aba (/icon) desenha o ladrilho da MIA, com os cantos transparentes", async () => {
    const { default: Icon } = await import("@/app/icon");
    const resposta = await Icon();
    const png = Buffer.from(await resposta.arrayBuffer());
    const medida = contar(png);
    expect([medida.largura, medida.altura]).toEqual([64, 64]);
    // O canto do ladrilho é arredondado, como no favicon do site.
    expect(medida.rgba[3], "canto superior esquerdo devia ser transparente").toBeLessThan(40);
    expect(medida.grafite / medida.total, COMO_RESOLVER).toBeGreaterThan(0.4);
    expect(medida.menta / medida.total, COMO_RESOLVER).toBeGreaterThan(0.1);
    expect(medida.salvia, COMO_RESOLVER).toBe(0);
  });

  it.each([
    ["180", 180, 0.8],
    ["192", 192, 1],
    ["512", 512, 1],
    ["maskable", 512, 0.56],
  ] as const)("o ícone do app %s é o M da MIA sobre grafite de ponta a ponta", async (_nome, lado, conteudo) => {
    const { marcaDaSaida } = await import("@/lib/branding/saida");
    const { gerarIconeDoApp } = await import("@/lib/branding/icone-do-app");
    const marca = await marcaDaSaida(null);
    const png = Buffer.from(await gerarIconeDoApp(lado, marca, null, conteudo));
    const medida = contar(png);
    expect([medida.largura, medida.altura]).toEqual([lado, lado]);
    // Opaco e grafite até a borda: o iPhone e o Android recortam por cima.
    expect(medida.opacos).toBe(medida.total);
    expect(perto([...medida.rgba.subarray(0, 3)], GRAFITE), COMO_RESOLVER).toBe(true);
    expect(medida.menta, COMO_RESOLVER).toBeGreaterThan(0);
    expect(medida.salvia, COMO_RESOLVER).toBe(0);
  });
});

describe("a aba larga o ícone guardado", () => {
  it("o /icon desenhado leva a versão do desenho na URL", async () => {
    const { ICONE_DESENHADO } = await import("@/lib/branding/icone");
    const { versaoDoSimbolo } = await import("@/lib/branding/desenho");
    expect(ICONE_DESENHADO).toBe(`/icon?v=${versaoDoSimbolo()}`);
  });
});

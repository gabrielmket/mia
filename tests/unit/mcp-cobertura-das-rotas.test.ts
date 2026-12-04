// @vitest-environment node
/**
 * FORK MIA (MIA-463, dívida 19) · TODA ROTA DE ESCRITA TEM LUGAR DIANTE DO MCP DE PLATAFORMA.
 *
 * Lista todo `app/api/v1/**\/route.ts` que exporta POST, PATCH, PUT ou DELETE e
 * confere contra `lib/mcp-plataforma/cobertura-das-rotas.ts`: prefixo de
 * infraestrutura, classe declarada ou a lista congelada `AINDA_SEM_CLASSE`.
 * Rota nova sem classe reprova, com a mensagem dizendo onde classificar.
 *
 * Banco nenhum: lê arquivo e a lista de ferramentas.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it, vi } from "vitest";

import { arquivosDeCodigo, caminhoRelativo } from "./helpers/varrer-codigo";

vi.mock("@/lib/audit", () => ({
  audit: vi.fn(async () => undefined),
  auditForOrganizations: vi.fn(async () => undefined),
  isServiceRoleConfigured: () => true,
  hashEmail: (e: string) => e,
}));

const { FERRAMENTA_POR_NOME } = await import("@/lib/mcp-plataforma/ferramentas");
const { AINDA_SEM_CLASSE, CLASSE_DA_ROTA, julgarCoberturaDasRotas } =
  await import("@/lib/mcp-plataforma/cobertura-das-rotas");

/**
 * A CATRACA. Só desce: quem classifica uma rota tira ela de `AINDA_SEM_CLASSE`
 * e baixa este número junto. Subir para caber rota nova desfaz a regra.
 */
const TETO_AINDA_SEM_CLASSE = 190;

const ESCRITA =
  /export\s+(?:async\s+)?(?:function|const|let)\s+(?:POST|PATCH|PUT|DELETE)\b|export\s*\{[^}]*\b(?:POST|PATCH|PUT|DELETE)\b[^}]*\}/;

function rotasDeEscrita(): string[] {
  return arquivosDeCodigo(["app/api/v1"])
    .filter((a) => path.basename(a) === "route.ts")
    .filter((a) => ESCRITA.test(readFileSync(a, "utf8")))
    .map((a) =>
      caminhoRelativo(a)
        .replace(/^app\/api\/v1\//, "")
        .replace(/\/route\.ts$/, ""),
    )
    .sort();
}

const ROTAS = rotasDeEscrita();

describe("a varredura acha as rotas de escrita", () => {
  it("controle positivo: centenas de rotas, entre elas as conhecidas", () => {
    expect(ROTAS.length).toBeGreaterThan(500);
    // POST, PATCH e uma rota com colchetes, para provar o formato da chave.
    for (const r of ["messages", "ai/budget", "settings/api-tokens/[id]/revoke"])
      expect(ROTAS).toContain(r);
  });

  it("rota que só tem GET fica de fora", () => {
    expect(ROTAS).not.toContain("health");
  });
});

describe("a árvore de hoje está coberta", () => {
  it("nenhum problema", () => {
    expect(julgarCoberturaDasRotas({ rotas: ROTAS, ferramentas: FERRAMENTA_POR_NOME })).toEqual([]);
  });

  it("a catraca: AINDA_SEM_CLASSE não passa do teto, e quem diminui baixa o teto", () => {
    expect(
      AINDA_SEM_CLASSE.length,
      `AINDA_SEM_CLASSE passou do teto (${TETO_AINDA_SEM_CLASSE}). Rota nova ganha classe em CLASSE_DA_ROTA, não entra na lista.`,
    ).toBeLessThanOrEqual(TETO_AINDA_SEM_CLASSE);
    expect(
      AINDA_SEM_CLASSE.length,
      `AINDA_SEM_CLASSE diminuiu para ${AINDA_SEM_CLASSE.length}: baixe TETO_AINDA_SEM_CLASSE neste teste.`,
    ).toBe(TETO_AINDA_SEM_CLASSE);
  });

  it("toda ferramenta apontada no mapa existe", () => {
    for (const c of Object.values(CLASSE_DA_ROTA)) {
      if (c.classe === "ferramenta")
        for (const n of c.ferramentas) expect(FERRAMENTA_POR_NOME.has(n), n).toBe(true);
    }
  });
});

describe("o juiz com uma árvore inventada", () => {
  const ferramentas = new Set(["plataforma_criar_coisa"]);
  const prefixos = [{ prefixo: "cron", motivo: "agendador" }];
  const base = { ferramentas, prefixos, semClasse: ["velha"] };
  const rotas = ["cron/limpar", "velha", "coisas"];

  it("rota nova sem classe reprova, dizendo onde classificar", () => {
    const problemas = julgarCoberturaDasRotas({ ...base, rotas, classes: {} });
    expect(problemas).toHaveLength(1);
    expect(problemas[0]).toContain("/api/v1/coisas");
    expect(problemas[0]).toContain("CLASSE_DA_ROTA");
    expect(problemas[0]).toContain("lib/mcp-plataforma/cobertura-das-rotas.ts");
  });

  it("'ferramenta' com nome inexistente reprova", () => {
    const problemas = julgarCoberturaDasRotas({
      ...base,
      rotas,
      classes: { coisas: { classe: "ferramenta", ferramentas: ["plataforma_criar_coiza"] } },
    });
    expect(problemas).toHaveLength(1);
    expect(problemas[0]).toContain("plataforma_criar_coiza");
    expect(problemas[0]).toContain("FERRAMENTA_POR_NOME");
  });

  it("cada classe válida passa", () => {
    for (const classe of [
      { classe: "ferramenta", ferramentas: ["plataforma_criar_coisa"] },
      { classe: "fica_na_tela", motivo: "ato de pessoa com MFA" },
      { classe: "credencial" },
      { classe: "dia_a_dia" },
      { classe: "pendente", tarefa: "MIA-999" },
    ] as const) {
      expect(
        julgarCoberturaDasRotas({ ...base, rotas, classes: { coisas: classe } }),
        classe.classe,
      ).toEqual([]);
    }
  });

  it("'fica_na_tela' sem motivo e 'pendente' sem tarefa reprovam", () => {
    expect(
      julgarCoberturaDasRotas({
        ...base,
        rotas,
        classes: { coisas: { classe: "fica_na_tela", motivo: " " } },
      }),
    ).toHaveLength(1);
    expect(
      julgarCoberturaDasRotas({
        ...base,
        rotas,
        classes: { coisas: { classe: "pendente", tarefa: "depois" } },
      }),
    ).toHaveLength(1);
  });

  it("a catraca cobra a limpeza: rota congelada que ganhou classe ou sumiu sai da lista", () => {
    const classes = {
      coisas: { classe: "dia_a_dia" } as const,
      velha: { classe: "credencial" } as const,
    };
    expect(julgarCoberturaDasRotas({ ...base, rotas, classes }).join("\n")).toContain(
      "tire de AINDA_SEM_CLASSE",
    );
    expect(
      julgarCoberturaDasRotas({
        ...base,
        rotas: ["cron/limpar", "coisas"],
        classes: { coisas: classes.coisas },
      }).join("\n"),
    ).toContain('AINDA_SEM_CLASSE tem "velha"');
  });

  it("classe de rota que não existe e prefixo que não casa com nada reprovam", () => {
    const problemas = julgarCoberturaDasRotas({
      ...base,
      prefixos: [...prefixos, { prefixo: "webhooks", motivo: "provedor" }],
      rotas,
      classes: { coisas: { classe: "dia_a_dia" }, sumiu: { classe: "credencial" } },
    });
    expect(problemas.join("\n")).toContain('CLASSE_DA_ROTA tem "sumiu"');
    expect(problemas.join("\n")).toContain('"webhooks" não casa');
  });

  it("o prefixo casa por segmento", () => {
    const problemas = julgarCoberturaDasRotas({
      ...base,
      rotas: [...rotas, "cronograma"],
      classes: { coisas: { classe: "dia_a_dia" } },
    });
    expect(problemas.join("\n")).toContain("/api/v1/cronograma");
  });
});

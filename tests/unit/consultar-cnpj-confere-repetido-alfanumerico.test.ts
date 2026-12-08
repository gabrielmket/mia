// @vitest-environment node
/**
 * MIA-704 · a conferência de CNPJ repetido da Empresas (`GET
 * /api/v1/empresas/consultar-cnpj`) usa a régua `normalizeCnpj`, a mesma da
 * consulta e da coluna `companies.normalized_cnpj` (14 posições, dígito ou
 * letra em MAIÚSCULA). A régua antiga (só dígitos) pulava o CNPJ alfanumérico
 * que a Receita emite desde julho de 2026: o repetido saía para a Receita como
 * se fosse novo.
 *
 * Dado fictício: Academia Alfa; `11.222.333/0001-81` (numérico de teste) e
 * `12.ABC.345/01DE-35` (o exemplo da Nota Técnica da Receita, sem dono real).
 * A consulta é a de verdade (`consultarReceita`), só com o cliente da BrasilAPI
 * trocado por um dublê, para provar que o inválido continua no caminho de hoje.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const ORG = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const EMPRESA = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

const mocks = vi.hoisted(() => ({
  requireRole: vi.fn(),
  audit: vi.fn(async () => undefined),
  lookupCnpj: vi.fn(),
  /** O que está gravado em `companies.normalized_cnpj` da organização. */
  cadastradas: [] as Array<{ id: string; organization_id: string; trade_name: string; legal_name: string | null; normalized_cnpj: string }>,
  /** Cada `.eq("normalized_cnpj", ...)` que a rota fez. */
  conferidos: [] as unknown[],
}));

vi.mock("@/lib/auth/require-role", () => ({ requireRole: mocks.requireRole }));
vi.mock("@/lib/audit", () => ({ audit: mocks.audit }));
vi.mock("@/lib/demonstracao/trava", () => ({ travaDaDemonstracao: async () => ({ travado: false }) }));
vi.mock("@/lib/empresas/receita", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/empresas/receita")>();
  return {
    ...real,
    consultarReceita: (db: Parameters<typeof real.consultarReceita>[0], org: string, cnpj: string) =>
      real.consultarReceita(db, org, cnpj, { lookupCnpj: mocks.lookupCnpj } as never),
  };
});
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    rpc: async () => ({ data: null, error: null }),
    from(tabela: string) {
      if (tabela !== "companies") throw new Error(`Leitura inesperada: ${tabela}`);
      const filtros: Record<string, unknown> = {};
      const consulta = {
        select: () => consulta,
        eq(coluna: string, valor: unknown) {
          filtros[coluna] = valor;
          if (coluna === "normalized_cnpj") mocks.conferidos.push(valor);
          return consulta;
        },
        async maybeSingle() {
          const achou = mocks.cadastradas.find(
            (c) => c.organization_id === filtros.organization_id && c.normalized_cnpj === filtros.normalized_cnpj,
          );
          return { data: achou ?? null, error: null };
        },
      };
      return consulta;
    },
  }),
}));

import { GET } from "@/app/api/v1/empresas/consultar-cnpj/route";

function consultar(cnpj: string) {
  return GET(new NextRequest(`http://localhost/api/v1/empresas/consultar-cnpj?cnpj=${encodeURIComponent(cnpj)}`));
}

function cadastrar(normalized_cnpj: string) {
  mocks.cadastradas.push({ id: EMPRESA, organization_id: ORG, trade_name: "Academia Alfa", legal_name: "Academia Alfa Ltda", normalized_cnpj });
}

beforeEach(() => {
  mocks.cadastradas.length = 0;
  mocks.conferidos.length = 0;
  mocks.lookupCnpj.mockReset();
  mocks.lookupCnpj.mockResolvedValue({
    ok: true,
    data: { cnpj: "12ABC34501DE35", razao_social: "Academia Alfa Ltda", nome_fantasia: "Academia Alfa" },
    raw: { cnpj: "12ABC34501DE35", razao_social: "Academia Alfa Ltda", nome_fantasia: "Academia Alfa", qsa: [] },
  });
  mocks.requireRole.mockReset();
  mocks.requireRole.mockResolvedValue({ ok: true, user: { id: "u-1" }, org: { orgId: ORG } });
});

describe("consultar-cnpj · CNPJ repetido pela régua normalizeCnpj (MIA-704)", () => {
  it("numérico já cadastrado: 409 com a empresa que existe, sem sair para a Receita", async () => {
    cadastrar("11222333000181");
    const r = await consultar("11.222.333/0001-81");
    expect(r.status).toBe(409);
    const corpo = await r.json();
    expect(corpo.error.code).toBe("cnpj_ja_cadastrado");
    expect(corpo.error.details.existente).toEqual({ id: EMPRESA, nome: "Academia Alfa", cnpj: "11222333000181" });
    expect(mocks.lookupCnpj).not.toHaveBeenCalled();
  });

  it("alfanumérico já cadastrado (com máscara e em minúsculas): 409, sem sair para a Receita", async () => {
    cadastrar("12ABC34501DE35");
    for (const digitado of ["12.ABC.345/01DE-35", "12.abc.345/01de-35", "12ABC34501DE35"]) {
      const r = await consultar(digitado);
      expect(r.status, digitado).toBe(409);
      const corpo = await r.json();
      expect(corpo.error.code).toBe("cnpj_ja_cadastrado");
      expect(corpo.error.details.existente.id).toBe(EMPRESA);
    }
    // Comparado no formato que a coluna guarda: MAIÚSCULA, sem máscara.
    expect(mocks.conferidos).toEqual(["12ABC34501DE35", "12ABC34501DE35", "12ABC34501DE35"]);
    expect(mocks.lookupCnpj).not.toHaveBeenCalled();
  });

  it("alfanumérico novo: confere o repetido e vai à consulta", async () => {
    cadastrar("11222333000181");
    const r = await consultar("12.ABC.345/01DE-35");
    expect(r.status).toBe(200);
    expect(mocks.conferidos).toEqual(["12ABC34501DE35"]);
    expect(mocks.lookupCnpj).toHaveBeenCalledWith("12ABC34501DE35");
    const corpo = await r.json();
    expect(corpo.data.normalized_cnpj).toBe("12ABC34501DE35");
  });

  it.each([
    ["numérico com o DV errado", "11.222.333/0001-00"],
    ["alfanumérico com o DV errado", "12ABC34501DE36"],
    ["curto", "123"],
    ["vazio", ""],
  ])("inválido (%s): não confere repetido e a consulta recusa com 422, como hoje", async (_caso, digitado) => {
    const r = await consultar(digitado);
    expect(r.status).toBe(422);
    const corpo = await r.json();
    expect(corpo.error.code).toBe("cnpj_invalido");
    expect(mocks.conferidos).toEqual([]);
    expect(mocks.lookupCnpj).not.toHaveBeenCalled();
  });
});

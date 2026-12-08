/**
 * O SELETOR DE EMPRESA ACHA PELO CNPJ ALFANUMÉRICO (MIA-715).
 *
 * `GET /api/v1/empresas?simples=1&q=...` é a busca do seletor de empresa
 * (negócio, contato, obrigação). Ela casava o CNPJ só pelos dígitos da busca:
 * `12.ABC.345/01DE-35` virava `1234501 35` e não achava a empresa. Agora casa
 * pela forma da 9184 (letras e dígitos, maiúsculas, sem máscara), e o só de
 * dígitos acha como antes. A guarda é a da lista (`trechoDeCnpjNaBusca`): uma
 * busca de menos de 3 posições ou sem dígito não procura no CNPJ.
 *
 * Só CNPJ fictício: o exemplo da Nota Técnica da Receita e o numérico dos
 * testes de `normalizeCnpj`. Empresas fictícias.
 *
 *     npx vitest run tests/unit/empresas-seletor-acha-o-cnpj-alfanumerico.test.ts
 */
import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";

const ORG = "00000000-0000-4000-8000-0000000007a1";
const ACADEMIA = "00000000-0000-4000-8000-00000000f715";
const CONSTRUTORA = "00000000-0000-4000-8000-00000000f716";

vi.mock("@/lib/auth/require-role", () => ({
  requireRole: vi.fn(async () => ({
    ok: true,
    user: { id: "u1", email: "ana@exemplo.invalid", full_name: "Ana", idioma: "pt-BR" },
    org: { orgId: ORG, role: "viewer", timezone: "America/Sao_Paulo" },
  })),
}));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn(async () => ({})) }));
vi.mock("@/lib/empresas/fonte-unica", async (original) => ({
  ...(await original<typeof import("@/lib/empresas/fonte-unica")>()),
  lerTodasAsEmpresas: vi.fn(async () => ({
    linhas: [
      { id: ACADEMIA, organization_id: ORG, trade_name: "Academia Alfa", legal_name: null, cnpj: "12.ABC.345/01DE-35", normalized_cnpj: "12ABC34501DE35" },
      { id: CONSTRUTORA, organization_id: ORG, trade_name: "Construtora Delta", legal_name: null, cnpj: "11.222.333/0001-81", normalized_cnpj: "11222333000181" },
    ],
    truncado: false,
    erro: null,
  })),
}));

const { GET } = await import("@/app/api/v1/empresas/route");

async function buscar(q: string): Promise<string[]> {
  const res = await GET(new NextRequest(`http://localhost/api/v1/empresas?simples=1&q=${encodeURIComponent(q)}`));
  expect(res.status).toBe(200);
  const corpo = (await res.json()) as { data: Array<{ id: string }> };
  return corpo.data.map((e) => e.id);
}

describe("GET /api/v1/empresas?simples=1 — a busca do seletor pelo CNPJ (MIA-715)", () => {
  it.each(["12.ABC.345/01DE-35", "12.abc.345/01de-35", "12ABC34501DE35", "12abc34501de35", "abc.345"])(
    "acha o alfanumérico escrito como %j",
    async (q) => {
      expect(await buscar(q)).toEqual([ACADEMIA]);
    },
  );

  it("o só de dígitos acha como antes", async () => {
    expect(await buscar("11.222.333/0001-81")).toEqual([CONSTRUTORA]);
    expect(await buscar("11222333")).toEqual([CONSTRUTORA]);
  });

  it.each(["ab", "abc", "C3"])(
    "a busca %j (curta ou sem dígito) não procura no CNPJ, como na lista",
    async (q) => {
      expect(await buscar(q)).toEqual([]);
    },
  );

  it("o nome continua achando pelo nome", async () => {
    expect(await buscar("construtora")).toEqual([CONSTRUTORA]);
  });
});

/**
 * FORK MIA (MIA-730) — `GET /api/v1/paineis`, os números dos painéis prontos
 * que o montador de relatórios mostra, pela rota.
 *
 * A conta já tem teste (`paineis-calcular.test.ts` e os do link do dono); a
 * porta não tinha. Ela só lê, mas segura três coisas que uma limpeza pode
 * trocar sem vermelho nenhum:
 *  - o cliente é o da SESSÃO: o motor (`fn_mia_relatorio`, 9030) é `security
 *    invoker`, então cada um vê o que a RLS deixa ver. Com `createAdminClient`,
 *    o atendente veria os negócios de todo mundo;
 *  - a empresa vem do cookie (`requireRole`), nunca da query;
 *  - `valores: true` só aqui. O link do dono pede sem valores.
 * E as três recusas de entrada: período, funil e painel.
 *
 * Sem rede e sem banco: `requireRole`, `createClient`, `createAdminClient` e
 * `calcularPaineis` são de mentira; o catálogo, o dicionário e os embrulhos
 * `ok`/`fail` são os de verdade (a rota é a de verdade). Os casos seguem a
 * ordem das guardas.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { RoleCheck } from "@/lib/auth/require-role";
import type { PaineisCalculados } from "@/lib/paineis/calcular";

const mocks = vi.hoisted(() => ({
  requireRole: vi.fn(),
  createClient: vi.fn(),
  createAdminClient: vi.fn(),
  calcularPaineis: vi.fn(),
}));

vi.mock("@/lib/auth/require-role", () => ({ requireRole: mocks.requireRole }));
vi.mock("@/lib/supabase/server", () => ({ createClient: mocks.createClient }));
// A rota não importa o cliente de serviço; o dublê existe para provar que
// ninguém o chama (se uma limpeza passar a importá-lo, é este que ela pega).
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: mocks.createAdminClient }));
vi.mock("@/lib/paineis/calcular", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/paineis/calcular")>();
  return { ...real, calcularPaineis: mocks.calcularPaineis };
});

import { GET } from "@/app/api/v1/paineis/route";
import { fail } from "@/lib/api/wrappers";
import { traduzir } from "@/lib/i18n/dicionario";
import { PERIODO_PADRAO } from "@/lib/paineis/catalogo";

// Academia Alfa (a empresa da sessão) e Academia Beta (a outra).
const ALFA = "00000000-0000-4000-8000-00000000a1fa";
const BETA = "00000000-0000-4000-8000-00000000be7a";
// Ana Exemplo, a atendente que abre o painel.
const ANA = "00000000-0000-4000-8000-0000000000a1";
const FUNIL = "00000000-0000-4000-8000-00000000f001";

const db = { cliente: "da sessão" } as unknown as SupabaseClient;
const admin = { cliente: "de serviço" } as unknown as SupabaseClient;

const FRASE_DO_PERIODO = "Período inválido: use 7, 30, 90 ou mes.";
const FRASE_DO_FUNIL = "Funil inválido.";
const FRASE_DO_PAINEL = "Painel desconhecido.";

function sessao(idioma = "pt-BR", orgId = ALFA): RoleCheck {
  return {
    ok: true,
    user: { id: ANA, idioma } as never,
    org: { orgId, name: "Academia Alfa", role: "agent", org_status: "active" } as never,
  };
}

const CALCULADOS: PaineisCalculados = {
  organizationId: ALFA,
  empresa: { nome: "Academia Alfa", demonstracao: false, fuso: "America/Sao_Paulo", moeda: "BRL" },
  periodo: "30",
  janela: { de: "2026-11-08", ate: "2026-12-08", hoje: "2026-12-08" },
  funil: null,
  funis: [{ id: FUNIL, nome: "Matrículas" }],
  valores: true,
  paineis: [],
  calculadoEm: "2026-12-08T12:00:00.000Z",
};

function pedido(busca = ""): NextRequest {
  return new NextRequest(`http://localhost/api/v1/paineis${busca ? `?${busca}` : ""}`);
}

async function corpoDe(r: Response): Promise<{ data?: unknown; error?: { code: string; message: string } }> {
  return (await r.json()) as never;
}

/** As opções que a rota passou a `calcularPaineis` (a única chamada). */
function opcoes(): Record<string, unknown> {
  expect(mocks.calcularPaineis).toHaveBeenCalledTimes(1);
  return mocks.calcularPaineis.mock.calls[0]![1] as Record<string, unknown>;
}

/** O `requestId` que a rota gerou e passou a `requireRole`. */
function requestIdDaRota(): string {
  return (mocks.requireRole.mock.calls[0]![1] as { requestId: string }).requestId;
}

function nadaCalculado() {
  expect(mocks.calcularPaineis).not.toHaveBeenCalled();
  expect(mocks.createClient).not.toHaveBeenCalled();
  expect(mocks.createAdminClient).not.toHaveBeenCalled();
}

beforeEach(() => {
  mocks.requireRole.mockReset();
  mocks.createClient.mockReset();
  mocks.createAdminClient.mockReset();
  mocks.calcularPaineis.mockReset();
  mocks.requireRole.mockResolvedValue(sessao());
  mocks.createClient.mockResolvedValue(db);
  mocks.createAdminClient.mockReturnValue(admin);
  mocks.calcularPaineis.mockResolvedValue(CALCULADOS);
});

describe("GET /api/v1/paineis — quem vê", () => {
  it('a guarda é de leitor: requireRole com "viewer" e resource "paineis"', async () => {
    await GET(pedido());

    expect(mocks.requireRole).toHaveBeenCalledTimes(1);
    expect(mocks.requireRole).toHaveBeenCalledWith("viewer", { requestId: expect.any(String), resource: "paineis" });
  });

  it.each([
    ["sem sessão", 401, "unauthenticated"],
    ["empresa suspensa", 403, "org_suspended"],
  ])("%s: a recusa de requireRole volta como está, e nada é calculado", async (_caso, status, codigo) => {
    const recusa = fail(codigo, "recusado", status);
    mocks.requireRole.mockResolvedValue({ ok: false, response: recusa });

    const r = await GET(pedido("periodo=7"));

    expect(r).toBe(recusa);
    nadaCalculado();
  });
});

describe("GET /api/v1/paineis — o período", () => {
  it("sem periodo, vale PERIODO_PADRAO", async () => {
    await GET(pedido());

    expect(opcoes().periodo).toBe(PERIODO_PADRAO);
  });

  it.each(["7", "30", "90", "mes"])("periodo=%s passa como veio", async (periodo) => {
    const r = await GET(pedido(`periodo=${periodo}`));

    expect(r.status).toBe(200);
    expect(opcoes().periodo).toBe(periodo);
  });

  it.each([
    ["hoje", "é período do motor, não dos painéis"],
    ["tudo", "é período do motor, não dos painéis"],
    ["365", "não existe"],
  ])("periodo=%s (%s) dá 422, e nada é calculado", async (periodo) => {
    const r = await GET(pedido(`periodo=${periodo}`));
    const corpo = await corpoDe(r);

    expect(r.status).toBe(422);
    expect(corpo.error).toEqual({ code: "validation_failed", message: FRASE_DO_PERIODO });
    expect(r.headers.get("X-Request-Id")).toBe(requestIdDaRota());
    nadaCalculado();
  });
});

describe("GET /api/v1/paineis — o funil", () => {
  it("sem funil, vai pipelineId null (o funil principal da empresa)", async () => {
    await GET(pedido());

    expect(opcoes().pipelineId).toBeNull();
  });

  it("funil uuid passa como veio", async () => {
    await GET(pedido(`funil=${FUNIL}`));

    expect(opcoes().pipelineId).toBe(FUNIL);
  });

  it.each(["matriculas", "123", `${FUNIL}x`])('funil="%s" (não é uuid) dá 422, e nada é calculado', async (funil) => {
    const r = await GET(pedido(`funil=${funil}`));
    const corpo = await corpoDe(r);

    expect(r.status).toBe(422);
    expect(corpo.error).toEqual({ code: "validation_failed", message: FRASE_DO_FUNIL });
    nadaCalculado();
  });
});

describe("GET /api/v1/paineis — os painéis pedidos", () => {
  it("paineis=resultado,xyz dá 422, e nada é calculado (um desconhecido recusa o pedido todo)", async () => {
    const r = await GET(pedido("paineis=resultado,xyz"));
    const corpo = await corpoDe(r);

    expect(r.status).toBe(422);
    expect(corpo.error).toEqual({ code: "validation_failed", message: FRASE_DO_PAINEL });
    nadaCalculado();
  });

  it.each([
    ["paineis= vazio", "paineis="],
    ["sem paineis", ""],
  ])("%s vai paineis: [], para a lib usar os prontos", async (_caso, busca) => {
    await GET(pedido(busca));

    expect(opcoes().paineis).toEqual([]);
  });

  it("paineis=resultado,meta vai na ordem pedida, sem item vazio", async () => {
    await GET(pedido("paineis=resultado,,meta"));

    expect(opcoes().paineis).toEqual(["resultado", "meta"]);
  });
});

describe("GET /api/v1/paineis — o cálculo", () => {
  it("calcularPaineis recebe o cliente da SESSÃO, a empresa da sessão e valores: true; a resposta é o que a lib devolveu", async () => {
    const r = await GET(pedido(`periodo=90&funil=${FUNIL}&paineis=resultado,meta`));
    const corpo = await corpoDe(r);

    expect(r.status).toBe(200);
    expect(mocks.createClient).toHaveBeenCalledTimes(1);
    expect(mocks.calcularPaineis).toHaveBeenCalledTimes(1);
    expect(mocks.calcularPaineis).toHaveBeenCalledWith(db, {
      organizationId: ALFA,
      periodo: "90",
      pipelineId: FUNIL,
      paineis: ["resultado", "meta"],
      valores: true,
    });
    expect(mocks.calcularPaineis.mock.calls[0]![0]).not.toBe(admin);
    expect(mocks.createAdminClient).not.toHaveBeenCalled();
    expect(corpo.data).toEqual(CALCULADOS);
    expect(r.headers.get("X-Request-Id")).toBe(requestIdDaRota());
  });

  it("organization_id na query é ignorado: a empresa é a da sessão", async () => {
    await GET(pedido(`organization_id=${BETA}&organizationId=${BETA}&org=${BETA}`));

    expect(opcoes().organizationId).toBe(ALFA);
    expect(mocks.calcularPaineis.mock.calls.flat().flatMap((a) => Object.values(a as object))).not.toContain(BETA);
  });

  it("a empresa segue a sessão: na Beta, calcula a Beta", async () => {
    mocks.requireRole.mockResolvedValue(sessao("pt-BR", BETA));

    await GET(pedido());

    expect(opcoes().organizationId).toBe(BETA);
  });

  it("valores: true sempre, mesmo que a query peça valores=false (o link do dono é que pede sem valores)", async () => {
    await GET(pedido("valores=false"));

    expect(opcoes().valores).toBe(true);
  });

  // Registro, sem mudar a rota (MIA-730): não há `try` em volta de
  // `calcularPaineis`. A lib que lança vira o 500 genérico do Next, enquanto as
  // rotas irmãs de `app/api/v1/relatorios/` devolvem `internal_error`. Se a rota
  // ganhar o `try`, este caso muda para esperar o 500 `internal_error`.
  it("a lib que lança: o erro sobe da rota (sem try), sem virar 200 vazio", async () => {
    mocks.calcularPaineis.mockRejectedValue(new Error("conexão caiu"));

    await expect(GET(pedido())).rejects.toThrow("conexão caiu");
    expect(mocks.createAdminClient).not.toHaveBeenCalled();
  });
});

describe("GET /api/v1/paineis — as recusas no idioma da sessão", () => {
  it.each([
    ["periodo=hoje", FRASE_DO_PERIODO],
    ["funil=matriculas", FRASE_DO_FUNIL],
    ["paineis=xyz", FRASE_DO_PAINEL],
  ])('com idioma "es", %s recusa com a frase traduzida', async (busca, frase) => {
    mocks.requireRole.mockResolvedValue(sessao("es"));

    const corpo = await corpoDe(await GET(pedido(busca)));

    const traduzida = traduzir(frase, "es");
    expect(traduzida).not.toBe(frase);
    expect(corpo.error).toEqual({ code: "validation_failed", message: traduzida });
  });
});

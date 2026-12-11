/**
 * FORK MIA (MIA-728, D8) — o PRODUTO NO NEGÓCIO pela rota (docs/fork/produto-no-negocio.md).
 *
 *   GET /api/v1/leads/[id]/itens                  os itens do negócio e o funil
 *   PUT /api/v1/leads/[id]/itens                  a lista inteira do bloco e o modo do valor
 *   GET /api/v1/pipelines/[id]/produto-no-negocio a palavra e as opções do funil
 *
 * A conta (soma, desconto, valor à mão) já tem teste na lib
 * (`produto-no-negocio-servidor.test.ts`, `-regras.test.ts` e o invariante
 * `valor-do-negocio-segue-os-itens.test.ts`). Aqui a lib é de mentira e o teste
 * prova só o que a PORTA segura:
 *
 *  - a escrita vai pelo `service_role`, com a empresa da SESSÃO; o corpo não
 *    escolhe empresa nem preço (o zod descarta o que não está no schema);
 *  - `requireSupportWrite` vem antes de tudo no PUT: o modo suporte só lê;
 *  - ler é de qualquer papel (`viewer`), gravar é de `agent` para cima;
 *  - a auditoria só sai quando mudou, e `antes` não volta na resposta.
 *
 * Sem rede e sem banco: os clientes do Supabase são dois objetos marcados, e o
 * teste confere qual deles chegou à lib.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireRole: vi.fn(),
  suporte: vi.fn(async (): Promise<Response | null> => null),
  createClient: vi.fn(),
  createAdminClient: vi.fn(),
  audit: vi.fn(async () => undefined),
  lerNegocioComItens: vi.fn(),
  lerFunilDoProduto: vi.fn(),
  gravarItensDoNegocio: vi.fn(),
}));

vi.mock("@/lib/auth/require-role", () => ({ requireRole: mocks.requireRole }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: mocks.suporte }));
vi.mock("@/lib/supabase/server", () => ({ createClient: mocks.createClient }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: mocks.createAdminClient }));
vi.mock("@/lib/audit", () => ({ audit: mocks.audit, isServiceRoleConfigured: () => true }));
vi.mock("@/lib/produto-no-negocio/servidor", () => ({
  lerNegocioComItens: mocks.lerNegocioComItens,
  lerFunilDoProduto: mocks.lerFunilDoProduto,
  gravarItensDoNegocio: mocks.gravarItensDoNegocio,
}));

import { GET as lerItens, PUT as gravarItens } from "@/app/api/v1/leads/[id]/itens/route";
import { GET as lerFunil } from "@/app/api/v1/pipelines/[id]/produto-no-negocio/route";
import { ApiError } from "@/lib/api/types";

// ── dados fictícios ──────────────────────────────────────────────────────────

const ORG = "a1a1a1a1-0000-4000-8000-000000000001";
const OUTRA_ORG = "b2b2b2b2-0000-4000-8000-000000000002";
const USUARIO = "c3c3c3c3-0000-4000-8000-000000000003";
const NEGOCIO = "d4d4d4d4-0000-4000-8000-000000000004";
const FUNIL = "e5e5e5e5-0000-4000-8000-000000000005";
const PRODUTO = "f6f6f6f6-0000-4000-8000-000000000006";
const ITEM = "a7a7a7a7-0000-4000-8000-000000000007";

/** Os dois clientes: a rota tem de entregar o certo a cada chamada da lib. */
const CLIENTE_DA_SESSAO = { quem: "sessao" } as const;
const CLIENTE_ADMIN = { quem: "service_role" } as const;

const NEGOCIO_LIDO = {
  lead_id: NEGOCIO,
  pipeline_id: FUNIL,
  updated_at: "2026-12-01T12:00:00.000Z",
  moeda: "BRL",
  itens: [{ id: ITEM, product_id: PRODUTO, origem: "negocio", quantidade: 1 }],
  valor: { modo: "soma", valorCents: 15000 },
};

const FUNIL_LIDO = { pipeline_id: FUNIL, palavra: "Plano", pedir_no_ganho: true, mostrar_recorrente: false };

function entrar(idioma: "pt-BR" | "es" = "pt-BR") {
  mocks.requireRole.mockResolvedValue({
    ok: true,
    user: { id: USUARIO, idioma },
    org: { orgId: ORG, role: "agent" },
  });
}

function recusarPapel(): Response {
  const recusa = new Response(JSON.stringify({ error: { code: "forbidden_role" } }), { status: 403 });
  mocks.requireRole.mockResolvedValue({ ok: false, response: recusa });
  return recusa;
}

const comId = (id: string) => ({ params: Promise.resolve({ id }) });

function pedido(metodo: "GET" | "PUT", corpo?: unknown): NextRequest {
  const init: { method: string; headers?: Record<string, string>; body?: string } = { method: metodo };
  if (corpo !== undefined) {
    init.headers = { "content-type": "application/json" };
    init.body = typeof corpo === "string" ? corpo : JSON.stringify(corpo);
  }
  return new NextRequest(`http://localhost/api/v1/leads/${NEGOCIO}/itens`, init);
}

interface Corpo {
  data?: Record<string, unknown>;
  error?: { code: string; message: string; details?: Record<string, unknown> };
}

async function corpoDe(r: Response): Promise<Corpo> {
  return (await r.json()) as Corpo;
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.suporte.mockResolvedValue(null);
  mocks.createClient.mockResolvedValue(CLIENTE_DA_SESSAO);
  mocks.createAdminClient.mockReturnValue(CLIENTE_ADMIN);
  entrar();
});

// ── GET /leads/[id]/itens ────────────────────────────────────────────────────

describe("GET /api/v1/leads/[id]/itens", () => {
  it("pede `viewer` em crm_leads: ler é de qualquer papel", async () => {
    mocks.lerNegocioComItens.mockResolvedValue(NEGOCIO_LIDO);
    mocks.lerFunilDoProduto.mockResolvedValue(FUNIL_LIDO);
    await lerItens(pedido("GET"), comId(NEGOCIO));
    expect(mocks.requireRole).toHaveBeenCalledTimes(1);
    expect(mocks.requireRole).toHaveBeenCalledWith("viewer", expect.objectContaining({ resource: "crm_leads" }));
  });

  it("a recusa do papel volta como está, e a lib não é chamada", async () => {
    const recusa = recusarPapel();
    const r = await lerItens(pedido("GET"), comId(NEGOCIO));
    expect(r).toBe(recusa);
    expect(mocks.lerNegocioComItens).not.toHaveBeenCalled();
    expect(mocks.lerFunilDoProduto).not.toHaveBeenCalled();
  });

  it("id que não é uuid dá 404 sem chamar a lib", async () => {
    const r = await lerItens(pedido("GET"), comId("nao-e-um-uuid"));
    expect(r.status).toBe(404);
    const corpo = await corpoDe(r);
    expect(corpo.error).toMatchObject({ code: "not_found", message: "Negócio não encontrado." });
    expect(mocks.lerNegocioComItens).not.toHaveBeenCalled();
  });

  it("negócio que a lib não acha (null) dá 404", async () => {
    mocks.lerNegocioComItens.mockResolvedValue(null);
    const r = await lerItens(pedido("GET"), comId(NEGOCIO));
    expect(r.status).toBe(404);
    expect((await corpoDe(r)).error).toMatchObject({ code: "not_found", message: "Negócio não encontrado." });
    expect(mocks.lerFunilDoProduto).not.toHaveBeenCalled();
  });

  it("ok: lê pelo cliente da SESSÃO com a empresa da sessão, e o funil é o do negócio", async () => {
    mocks.lerNegocioComItens.mockResolvedValue(NEGOCIO_LIDO);
    mocks.lerFunilDoProduto.mockResolvedValue(FUNIL_LIDO);
    const r = await lerItens(pedido("GET"), comId(NEGOCIO));
    expect(r.status).toBe(200);
    expect(mocks.lerNegocioComItens).toHaveBeenCalledWith(CLIENTE_DA_SESSAO, ORG, NEGOCIO);
    expect(mocks.lerFunilDoProduto).toHaveBeenCalledWith(CLIENTE_DA_SESSAO, ORG, FUNIL);
    expect(mocks.createAdminClient).not.toHaveBeenCalled();
    expect((await corpoDe(r)).data).toEqual({ ...NEGOCIO_LIDO, funil: FUNIL_LIDO });
  });

  it("a lib que lança dá 500 internal_error", async () => {
    mocks.lerNegocioComItens.mockRejectedValue(new Error("itens: conexão caiu"));
    const r = await lerItens(pedido("GET"), comId(NEGOCIO));
    expect(r.status).toBe(500);
    expect((await corpoDe(r)).error?.code).toBe("internal_error");
  });
});

// ── PUT /leads/[id]/itens ────────────────────────────────────────────────────

const CORPO_VALIDO = {
  itens: [{ product_id: PRODUTO, quantidade: 2, desconto_cents: 500 }],
  valor: { modo: "soma" },
};

/** O que a lib devolve numa gravação: dois itens do bloco e um da proposta. */
function resultado(mudou: boolean) {
  return {
    lead_id: NEGOCIO,
    pipeline_id: FUNIL,
    updated_at: "2026-12-01T12:05:00.000Z",
    moeda: "BRL",
    itens: [
      { id: ITEM, product_id: PRODUTO, origem: "negocio", quantidade: 2 },
      { id: "a8a8a8a8-0000-4000-8000-000000000008", product_id: PRODUTO, origem: "negocio", quantidade: 1 },
      { id: "a9a9a9a9-0000-4000-8000-000000000009", product_id: PRODUTO, origem: "proposta", quantidade: 1 },
    ],
    valor: { modo: "soma", valorCents: 29500 },
    mudou,
    antes: { itens: 1, value_cents: 15000, modo: "a_mao" },
  };
}

describe("PUT /api/v1/leads/[id]/itens", () => {
  it("o modo suporte (só leitura) recusa antes de tudo: `requireRole` nem é chamado", async () => {
    const bloqueio = new Response(JSON.stringify({ error: { code: "support_read_only" } }), { status: 403 });
    mocks.suporte.mockResolvedValue(bloqueio);
    const r = await gravarItens(pedido("PUT", CORPO_VALIDO), comId(NEGOCIO));
    expect(r).toBe(bloqueio);
    expect(mocks.requireRole).not.toHaveBeenCalled();
    expect(mocks.gravarItensDoNegocio).not.toHaveBeenCalled();
    expect(mocks.audit).not.toHaveBeenCalled();
  });

  it("pede `agent` em crm_leads, depois da guarda do suporte", async () => {
    mocks.gravarItensDoNegocio.mockResolvedValue(resultado(false));
    await gravarItens(pedido("PUT", CORPO_VALIDO), comId(NEGOCIO));
    expect(mocks.requireRole).toHaveBeenCalledWith("agent", expect.objectContaining({ resource: "crm_leads" }));
    expect(mocks.suporte.mock.invocationCallOrder[0]).toBeLessThan(mocks.requireRole.mock.invocationCallOrder[0]!);
  });

  it("a recusa do papel volta como está, e nada é gravado", async () => {
    const recusa = recusarPapel();
    const r = await gravarItens(pedido("PUT", CORPO_VALIDO), comId(NEGOCIO));
    expect(r).toBe(recusa);
    expect(mocks.gravarItensDoNegocio).not.toHaveBeenCalled();
  });

  it("id que não é uuid dá 404 sem chamar a lib", async () => {
    const r = await gravarItens(pedido("PUT", CORPO_VALIDO), comId("nao-e-um-uuid"));
    expect(r.status).toBe(404);
    expect((await corpoDe(r)).error).toMatchObject({ code: "not_found", message: "Negócio não encontrado." });
    expect(mocks.gravarItensDoNegocio).not.toHaveBeenCalled();
  });

  const item = (extra: Record<string, unknown> = {}) => ({ product_id: PRODUTO, quantidade: 1, desconto_cents: 0, ...extra });

  const CORPOS_INVALIDOS: Array<[string, unknown]> = [
    ["quantidade 0", { itens: [item({ quantidade: 0 })], valor: { modo: "soma" } }],
    ["quantidade 100", { itens: [item({ quantidade: 100 })], valor: { modo: "soma" } }],
    ["desconto negativo", { itens: [item({ desconto_cents: -1 })], valor: { modo: "soma" } }],
    ["item sem id nem product_id", { itens: [{ quantidade: 1, desconto_cents: 0 }], valor: { modo: "soma" } }],
    ["101 itens", { itens: Array.from({ length: 101 }, () => item()), valor: { modo: "soma" } }],
    ["modo desconhecido", { itens: [item()], valor: { modo: "media" } }],
    ["a_mao sem value_cents", { itens: [item()], valor: { modo: "a_mao" } }],
    ["corpo que não é JSON", "isto não é json"],
  ];

  it.each(CORPOS_INVALIDOS)("corpo inválido (%s) dá 422 com details.issues, e nada é gravado", async (_nome, corpo) => {
    const r = await gravarItens(pedido("PUT", corpo), comId(NEGOCIO));
    expect(r.status).toBe(422);
    const { error } = await corpoDe(r);
    expect(error?.code).toBe("validation_failed");
    expect(Array.isArray(error?.details?.issues)).toBe(true);
    expect((error?.details?.issues as unknown[]).length).toBeGreaterThan(0);
    expect(mocks.gravarItensDoNegocio).not.toHaveBeenCalled();
    expect(mocks.audit).not.toHaveBeenCalled();
  });

  it("ok: grava pelo cliente ADMIN, com a empresa da sessão; empresa e preço do corpo não chegam à lib", async () => {
    mocks.gravarItensDoNegocio.mockResolvedValue(resultado(false));
    entrar("es");
    const corpo = {
      organization_id: OUTRA_ORG,
      preco_cents: 1,
      itens: [{ product_id: PRODUTO, quantidade: 2, desconto_cents: 500, organization_id: OUTRA_ORG, preco_cents: 1 }],
      valor: { modo: "a_mao", value_cents: 40000, organization_id: OUTRA_ORG },
    };
    const r = await gravarItens(pedido("PUT", corpo), comId(NEGOCIO));
    expect(r.status).toBe(200);

    expect(mocks.gravarItensDoNegocio).toHaveBeenCalledTimes(1);
    const [cliente, args] = mocks.gravarItensDoNegocio.mock.calls[0]!;
    expect(cliente).toBe(CLIENTE_ADMIN);
    expect(args).toEqual({
      organizationId: ORG,
      leadId: NEGOCIO,
      userId: USUARIO,
      idioma: "es",
      pedido: {
        itens: [{ product_id: PRODUTO, quantidade: 2, desconto_cents: 500 }],
        valor: { modo: "a_mao", value_cents: 40000 },
      },
    });
    expect(JSON.stringify(args)).not.toContain(OUTRA_ORG);
    expect(JSON.stringify(args)).not.toContain("preco_cents");
  });

  it("mudou: uma auditoria `negocio.itens_alterados`, contando só os itens do bloco", async () => {
    mocks.gravarItensDoNegocio.mockResolvedValue(resultado(true));
    const r = await gravarItens(pedido("PUT", CORPO_VALIDO), comId(NEGOCIO));
    expect(r.status).toBe(200);
    expect(mocks.audit).toHaveBeenCalledTimes(1);
    expect(mocks.audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "negocio.itens_alterados",
        actorUserId: USUARIO,
        organizationId: ORG,
        resourceType: "crm_lead",
        resourceId: NEGOCIO,
        bypassedRls: true,
        metadata: {
          itens_antes: 1,
          itens_depois: 2,
          modo_antes: "a_mao",
          modo_depois: "soma",
          value_cents_antes: 15000,
          value_cents_depois: 29500,
        },
      }),
    );
  });

  it("não mudou: nenhuma auditoria", async () => {
    mocks.gravarItensDoNegocio.mockResolvedValue(resultado(false));
    const r = await gravarItens(pedido("PUT", CORPO_VALIDO), comId(NEGOCIO));
    expect(r.status).toBe(200);
    expect(mocks.audit).not.toHaveBeenCalled();
  });

  it("a resposta traz o negócio e `mudou`, mas não `antes`", async () => {
    mocks.gravarItensDoNegocio.mockResolvedValue(resultado(true));
    const r = await gravarItens(pedido("PUT", CORPO_VALIDO), comId(NEGOCIO));
    const { data } = await corpoDe(r);
    const { antes: _antes, ...semAntes } = resultado(true);
    expect(data).toEqual(semAntes);
    expect(data).not.toHaveProperty("antes");
    expect(data?.updated_at).toBe("2026-12-01T12:05:00.000Z");
  });

  it("ApiError da lib volta com o código, o status e os detalhes dela", async () => {
    mocks.gravarItensDoNegocio.mockRejectedValue(
      new ApiError(409, "produto_em_outra_moeda", { product_id: PRODUTO }, "req-ficticio", "Produto em outra moeda."),
    );
    const r = await gravarItens(pedido("PUT", CORPO_VALIDO), comId(NEGOCIO));
    expect(r.status).toBe(409);
    expect((await corpoDe(r)).error).toEqual({
      code: "produto_em_outra_moeda",
      message: "Produto em outra moeda.",
      details: { product_id: PRODUTO },
    });
    expect(mocks.audit).not.toHaveBeenCalled();
  });

  it("outro erro da lib dá 500 internal_error", async () => {
    mocks.gravarItensDoNegocio.mockRejectedValue(new Error("itens: conexão caiu"));
    const r = await gravarItens(pedido("PUT", CORPO_VALIDO), comId(NEGOCIO));
    expect(r.status).toBe(500);
    expect((await corpoDe(r)).error?.code).toBe("internal_error");
    expect(mocks.audit).not.toHaveBeenCalled();
  });
});

// ── GET /pipelines/[id]/produto-no-negocio ───────────────────────────────────

describe("GET /api/v1/pipelines/[id]/produto-no-negocio", () => {
  const pedidoDoFunil = () => new NextRequest(`http://localhost/api/v1/pipelines/${FUNIL}/produto-no-negocio`);

  it("pede `viewer` em crm_pipelines, e a recusa volta como está", async () => {
    const recusa = recusarPapel();
    const r = await lerFunil(pedidoDoFunil(), comId(FUNIL));
    expect(r).toBe(recusa);
    expect(mocks.requireRole).toHaveBeenCalledWith("viewer", expect.objectContaining({ resource: "crm_pipelines" }));
    expect(mocks.lerFunilDoProduto).not.toHaveBeenCalled();
  });

  it("id que não é uuid dá 404 sem chamar a lib", async () => {
    const r = await lerFunil(pedidoDoFunil(), comId("nao-e-um-uuid"));
    expect(r.status).toBe(404);
    expect((await corpoDe(r)).error).toMatchObject({ code: "not_found", message: "Funil não encontrado." });
    expect(mocks.lerFunilDoProduto).not.toHaveBeenCalled();
  });

  it("funil que a lib não acha (null) dá 404", async () => {
    mocks.lerFunilDoProduto.mockResolvedValue(null);
    const r = await lerFunil(pedidoDoFunil(), comId(FUNIL));
    expect(r.status).toBe(404);
    expect((await corpoDe(r)).error).toMatchObject({ code: "not_found", message: "Funil não encontrado." });
  });

  it("ok: devolve o funil, lido pela sessão com a empresa da sessão", async () => {
    mocks.lerFunilDoProduto.mockResolvedValue(FUNIL_LIDO);
    const r = await lerFunil(pedidoDoFunil(), comId(FUNIL));
    expect(r.status).toBe(200);
    expect(mocks.lerFunilDoProduto).toHaveBeenCalledWith(CLIENTE_DA_SESSAO, ORG, FUNIL);
    expect((await corpoDe(r)).data).toEqual(FUNIL_LIDO);
  });

  it("a lib que lança dá 500 internal_error", async () => {
    mocks.lerFunilDoProduto.mockRejectedValue(new Error("funil: conexão caiu"));
    const r = await lerFunil(pedidoDoFunil(), comId(FUNIL));
    expect(r.status).toBe(500);
    expect((await corpoDe(r)).error?.code).toBe("internal_error");
  });
});

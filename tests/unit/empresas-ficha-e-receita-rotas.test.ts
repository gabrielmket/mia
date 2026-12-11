// @vitest-environment node
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * FORK MIA (MIA-796, D18) · A FICHA DA EMPRESA E O "ATUALIZAR PELA RECEITA",
 * pelas rotas.
 *
 * A pergunta central: a leitura da empresa que FALHA é erro (500), nunca "não
 * encontrada" (404) nem ficha pela metade; e, depois de uma gravação que deu
 * certo, a releitura que falha responde sucesso sem a empresa, como sempre.
 *
 * O cliente da sessão é `bancoEmMemoria` envolvido aqui mesmo: `from(tabela)`
 * pode falhar na leitura escolhida (por tabela e pela ordem da leitura) e cada
 * tabela lida fica registrada, para provar o que a rota NÃO leu (a lápide) e o
 * que ela não chamou (a Receita, a porta de escrita). Dado fictício.
 */
const estado = vi.hoisted(() => ({
  bloqueioDoSuporte: null as Response | null,
}));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn(async () => estado.bloqueioDoSuporte) }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined), isServiceRoleConfigured: () => false }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/auth/require-role", () => ({
  requireRole: vi.fn(async () => ({
    ok: true,
    user: { id: "U1", idioma: "pt-BR" },
    org: { orgId: ORG, id: ORG, name: "Org", role: "manager" },
  })),
}));
vi.mock("@/lib/cartoes/fichas-servidor", () => ({ montarFichaDaEmpresa: vi.fn() }));
vi.mock("@/lib/empresas/receita", () => ({ consultarReceita: vi.fn() }));

import { audit } from "@/lib/audit";
import { montarFichaDaEmpresa } from "@/lib/cartoes/fichas-servidor";
import { consultarReceita } from "@/lib/empresas/receita";
import { createClient } from "@/lib/supabase/server";
import { DELETE, GET, PATCH } from "@/app/api/v1/empresas/[id]/route";
import { POST as atualizarPelaReceita } from "@/app/api/v1/empresas/[id]/receita/route";
import { bancoEmMemoria, type Linha, type RpcDeMentira } from "../helpers/banco-em-memoria";

const ORG = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const OUTRA = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
// A de outra organização tem o MENOR id: se o filtro da organização faltasse,
// a dica `parece_com` acharia ela primeiro.
const ALFA_DE_FORA = "cccccccc-cccc-4ccc-8ccc-cccccccccc00";
const ALFA = "cccccccc-cccc-4ccc-8ccc-cccccccccc01";
const ALFA_CENTRO = "cccccccc-cccc-4ccc-8ccc-cccccccccc02";
const DELTA = "cccccccc-cccc-4ccc-8ccc-cccccccccc03";
const DELTA_DE_FORA = "cccccccc-cccc-4ccc-8ccc-cccccccccc04";
const JUNTADA = "cccccccc-cccc-4ccc-8ccc-cccccccccc05";
const CNPJ_DELTA = "11222333000181";

function empresa(id: string, nome: string, extra: Partial<Linha> = {}): Linha {
  return {
    id,
    organization_id: ORG,
    trade_name: nome,
    legal_name: null,
    cnpj: null,
    normalized_cnpj: null,
    created_at: "2026-10-01T12:00:00Z",
    updated_at: "2026-10-01T12:00:00Z",
    ...extra,
  };
}

/** Uma leitura que o banco não respondeu: toda a corrente devolve o erro. */
function consultaQueFalha() {
  const erro = { data: null, error: { message: "tempo esgotado" }, count: null };
  const q: Record<string, unknown> = {};
  for (const m of ["select", "eq", "in", "is", "order", "range", "limit", "neq", "not", "filter"]) q[m] = () => q;
  q.maybeSingle = async () => erro;
  q.single = async () => erro;
  q.then = (ok: (v: typeof erro) => unknown) => Promise.resolve(ok(erro));
  return q;
}

let banco: ReturnType<typeof bancoEmMemoria>;
let lidas: string[];

/**
 * `falhar(tabela, n)`: a n-ésima leitura (a partir de 1) daquela tabela falha.
 * `rpcs`: as funções do banco que o caso precisa.
 */
function montar(
  opcoes: {
    falhar?: (tabela: string, n: number) => boolean;
    rpcs?: Record<string, RpcDeMentira>;
  } = {},
) {
  banco = bancoEmMemoria(
    {
      companies: [
        empresa(ALFA_DE_FORA, "Academia Alfa Matriz", { organization_id: OUTRA }),
        empresa(ALFA, "Academia Alfa"),
        empresa(ALFA_CENTRO, "Academia Alfa Centro"),
        empresa(DELTA, "Construtora Delta", { cnpj: CNPJ_DELTA, normalized_cnpj: CNPJ_DELTA }),
        empresa(DELTA_DE_FORA, "Construtora Delta Sul", { organization_id: OUTRA }),
      ],
      mia_companies_extra: [
        {
          company_id: ALFA,
          organization_id: ORG,
          site: "https://alfa.exemplo.invalid",
          endereco: null,
          observacoes: null,
          tags: ["academia"],
          custom_fields: {},
        },
      ],
      mia_companies_mescladas: [{ id: JUNTADA, organization_id: ORG, mesclada_com: ALFA }],
    },
    opcoes.rpcs ?? {},
  );
  lidas = [];
  const vezes = new Map<string, number>();
  const cliente = {
    from: (tabela: string) => {
      lidas.push(tabela);
      const n = (vezes.get(tabela) ?? 0) + 1;
      vezes.set(tabela, n);
      if (opcoes.falhar?.(tabela, n)) return consultaQueFalha();
      return banco.cliente.from(tabela);
    },
    rpc: (nome: string, args: unknown) => banco.cliente.rpc(nome, args),
  };
  vi.mocked(createClient).mockResolvedValue(cliente as never);
}

const gravarDeCerto: RpcDeMentira = (args) => ({ data: { id: args.p_empresa_id, criada: false }, error: null });

function req(url: string, metodo: string, corpo?: unknown) {
  return new NextRequest(`http://localhost${url}`, {
    method: metodo,
    ...(corpo !== undefined ? { body: JSON.stringify(corpo), headers: { "content-type": "application/json" } } : {}),
  });
}
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const chamadasDe = (nome: string) => banco.chamadasRpc.filter((c) => c.nome === nome);

beforeEach(() => {
  vi.clearAllMocks();
  estado.bloqueioDoSuporte = null;
  vi.mocked(montarFichaDaEmpresa).mockResolvedValue({
    negocios: [
      { status: "won", valorCents: 120000 },
      { status: "open", valorCents: 50000 },
      { status: "won", valorCents: 30000 },
      { status: "lost", valorCents: 99900 },
    ],
  } as never);
});

describe("GET /api/v1/empresas/[id]", () => {
  it("empresa existe: 200, o ganho soma só negócio ganho, a dica aparece sem CNPJ e a organização vem do papel", async () => {
    montar();
    const r = await GET(req(`/api/v1/empresas/${ALFA}?organization_id=${OUTRA}`, "GET"), ctx(ALFA));
    expect(r.status).toBe(200);
    const { data } = await r.json();
    expect(data.id).toBe(ALFA);
    expect(data.nome).toBe("Academia Alfa");
    expect(data.site).toBe("https://alfa.exemplo.invalid");
    expect(data.total_ganho_cents).toBe(150000);
    // A parecida da MESMA organização, não a de fora (que tem o menor id).
    expect(data.parece_com).toEqual({ id: ALFA_CENTRO, nome: "Academia Alfa Centro" });
    expect(vi.mocked(montarFichaDaEmpresa).mock.calls[0]?.slice(1, 3)).toEqual([ORG, ALFA]);
  });

  it("empresa com CNPJ não ganha a dica", async () => {
    montar();
    const r = await GET(req(`/api/v1/empresas/${DELTA}`, "GET"), ctx(DELTA));
    expect(r.status).toBe(200);
    expect((await r.json()).data.parece_com).toBeNull();
  });

  it("a empresa de outra organização é 404, mesmo com a organização dela na URL", async () => {
    montar();
    const r = await GET(req(`/api/v1/empresas/${DELTA_DE_FORA}?organization_id=${OUTRA}`, "GET"), ctx(DELTA_DE_FORA));
    expect(r.status).toBe(404);
    expect((await r.json()).error.details).toBeUndefined();
  });

  it("não existe e tem lápide: 404 com o destino", async () => {
    montar();
    const r = await GET(req(`/api/v1/empresas/${JUNTADA}`, "GET"), ctx(JUNTADA));
    expect(r.status).toBe(404);
    const corpo = await r.json();
    expect(corpo.error.code).toBe("not_found");
    expect(corpo.error.details).toEqual({ mesclada_com: ALFA });
  });

  it("a leitura de companies falha: 500 db_error, nunca 404, e a lápide não é lida", async () => {
    montar({ falhar: (t) => t === "companies" });
    const r = await GET(req(`/api/v1/empresas/${ALFA}`, "GET"), ctx(ALFA));
    expect(r.status).toBe(500);
    const corpo = await r.json();
    expect(corpo.error.code).toBe("db_error");
    expect(corpo.error.message).toContain("não consegui ler a empresa");
    expect(lidas).not.toContain("mia_companies_mescladas");
    expect(montarFichaDaEmpresa).not.toHaveBeenCalled();
  });

  it("a leitura de mia_companies_extra falha: 500, nunca a ficha pela metade", async () => {
    montar({ falhar: (t) => t === "mia_companies_extra" });
    const r = await GET(req(`/api/v1/empresas/${ALFA}`, "GET"), ctx(ALFA));
    expect(r.status).toBe(500);
    const corpo = await r.json();
    expect(corpo.error.code).toBe("db_error");
    expect(corpo.error.message).toContain("não consegui ler o que é só nosso da empresa");
    expect(montarFichaDaEmpresa).not.toHaveBeenCalled();
  });
});

describe("PATCH /api/v1/empresas/[id]", () => {
  it("só as chaves que vieram chegam à porta, texto vazio vira null e a auditoria leva os nomes, nunca os valores", async () => {
    montar({ rpcs: { fn_mia_gravar_empresa: gravarDeCerto } });
    const r = await PATCH(
      req(`/api/v1/empresas/${ALFA}`, "PATCH", {
        nome: "Academia Alfa",
        telefone: "   ",
        site: "",
        observacoes: "Prefere contato pela manhã",
      }),
      ctx(ALFA),
    );
    expect(r.status).toBe(200);
    expect((await r.json()).data.id).toBe(ALFA);

    const gravacoes = chamadasDe("fn_mia_gravar_empresa");
    expect(gravacoes).toHaveLength(1);
    expect(gravacoes[0]!.args).toEqual({
      p_organization_id: ORG,
      p_empresa_id: ALFA,
      p_dados: { nome: "Academia Alfa", telefone: null, site: null, observacoes: "Prefere contato pela manhã" },
    });

    expect(audit).toHaveBeenCalledTimes(1);
    const auditoria = vi.mocked(audit).mock.calls[0]![0];
    expect(auditoria).toMatchObject({ action: "empresas.editada", organizationId: ORG, resourceId: ALFA });
    expect(auditoria.metadata).toEqual({ campos: ["nome", "telefone", "site", "observacoes"] });
    expect(JSON.stringify(auditoria)).not.toContain("Prefere contato");
  });

  it("cnpj_ja_cadastrado responde 409 com a empresa que já tem o CNPJ, sem auditoria", async () => {
    montar({
      rpcs: {
        fn_mia_gravar_empresa: () => ({ data: null, error: { message: "cnpj_ja_cadastrado", details: DELTA } as never }),
      },
    });
    const r = await PATCH(req(`/api/v1/empresas/${ALFA}`, "PATCH", { cnpj: CNPJ_DELTA }), ctx(ALFA));
    expect(r.status).toBe(409);
    const corpo = await r.json();
    expect(corpo.error.code).toBe("cnpj_ja_cadastrado");
    expect(corpo.error.details.existente).toEqual({ id: DELTA, nome: "Construtora Delta", cnpj: CNPJ_DELTA });
    expect(audit).not.toHaveBeenCalled();
  });

  it("grava e a releitura falha: 200 com data null e uma auditoria", async () => {
    montar({ rpcs: { fn_mia_gravar_empresa: gravarDeCerto }, falhar: (t) => t === "companies" });
    const r = await PATCH(req(`/api/v1/empresas/${ALFA}`, "PATCH", { nome: "Academia Alfa" }), ctx(ALFA));
    expect(r.status).toBe(200);
    expect((await r.json()).data).toBeNull();
    expect(chamadasDe("fn_mia_gravar_empresa")).toHaveLength(1);
    expect(audit).toHaveBeenCalledTimes(1);
  });
});

describe("DELETE /api/v1/empresas/[id]", () => {
  it("empresa_com_negocio_aberto: 409 com quantos negócios abertos", async () => {
    montar({
      rpcs: {
        fn_mia_excluir_empresa: () => ({ data: null, error: { message: "empresa_com_negocio_aberto", details: "2" } as never }),
      },
    });
    const r = await DELETE(req(`/api/v1/empresas/${ALFA}`, "DELETE"), ctx(ALFA));
    expect(r.status).toBe(409);
    const corpo = await r.json();
    expect(corpo.error.code).toBe("empresa_com_negocio_aberto");
    expect(corpo.error.details).toEqual({ negocios_abertos: 2 });
    expect(audit).not.toHaveBeenCalled();
  });

  it("insufficient_role: 403", async () => {
    montar({ rpcs: { fn_mia_excluir_empresa: () => ({ data: null, error: { message: "insufficient_role" } }) } });
    const r = await DELETE(req(`/api/v1/empresas/${ALFA}`, "DELETE"), ctx(ALFA));
    expect(r.status).toBe(403);
    expect((await r.json()).error.code).toBe("forbidden");
    expect(audit).not.toHaveBeenCalled();
  });

  it("caminho bom: 200 com o resultado da função e uma auditoria", async () => {
    montar({ rpcs: { fn_mia_excluir_empresa: () => ({ data: { pessoas_soltas: 1 }, error: null }) } });
    const r = await DELETE(req(`/api/v1/empresas/${ALFA}`, "DELETE"), ctx(ALFA));
    expect(r.status).toBe(200);
    expect((await r.json()).data).toEqual({ id: ALFA, pessoas_soltas: 1 });
    expect(chamadasDe("fn_mia_excluir_empresa")[0]!.args).toEqual({ p_organization_id: ORG, p_empresa_id: ALFA });
    expect(audit).toHaveBeenCalledTimes(1);
    expect(vi.mocked(audit).mock.calls[0]![0]).toMatchObject({ action: "empresas.excluida", resourceId: ALFA });
  });
});

describe("POST /api/v1/empresas/[id]/receita", () => {
  const camposDaReceita = { razao_social: "Construtora Delta Ltda", situacao: "ATIVA" };

  it("sem CNPJ: 422 e a Receita não é consultada", async () => {
    montar({ rpcs: { fn_mia_gravar_empresa: gravarDeCerto } });
    const r = await atualizarPelaReceita(req(`/api/v1/empresas/${ALFA}/receita`, "POST"), ctx(ALFA));
    expect(r.status).toBe(422);
    expect(consultarReceita).not.toHaveBeenCalled();
    expect(chamadasDe("fn_mia_gravar_empresa")).toHaveLength(0);
  });

  it("a leitura que falha: 500 e a Receita não é consultada", async () => {
    montar({ rpcs: { fn_mia_gravar_empresa: gravarDeCerto }, falhar: (t) => t === "companies" });
    const r = await atualizarPelaReceita(req(`/api/v1/empresas/${DELTA}/receita`, "POST"), ctx(DELTA));
    expect(r.status).toBe(500);
    expect((await r.json()).error.code).toBe("db_error");
    expect(consultarReceita).not.toHaveBeenCalled();
    expect(chamadasDe("fn_mia_gravar_empresa")).toHaveLength(0);
  });

  it("demonstração: 403 e nada é gravado", async () => {
    montar({ rpcs: { fn_mia_gravar_empresa: gravarDeCerto } });
    vi.mocked(consultarReceita).mockResolvedValue({
      ok: false,
      motivo: "demonstracao",
      mensagem: "A empresa de demonstração não consulta a Receita.",
    });
    const r = await atualizarPelaReceita(req(`/api/v1/empresas/${DELTA}/receita`, "POST"), ctx(DELTA));
    expect(r.status).toBe(403);
    expect((await r.json()).error.code).toBe("demonstracao");
    expect(chamadasDe("fn_mia_gravar_empresa")).toHaveLength(0);
    expect(audit).not.toHaveBeenCalled();
  });

  it("caminho bom: grava só receita e receita_bruta e audita uma vez", async () => {
    montar({ rpcs: { fn_mia_gravar_empresa: gravarDeCerto } });
    vi.mocked(consultarReceita).mockResolvedValue({
      ok: true,
      cnpj: CNPJ_DELTA,
      normalizado: CNPJ_DELTA,
      campos: camposDaReceita as never,
      bruta: { razao_social: "Construtora Delta Ltda" },
    });
    const r = await atualizarPelaReceita(req(`/api/v1/empresas/${DELTA}/receita`, "POST"), ctx(DELTA));
    expect(r.status).toBe(200);
    expect((await r.json()).data.id).toBe(DELTA);
    expect(vi.mocked(consultarReceita).mock.calls[0]?.slice(1)).toEqual([ORG, CNPJ_DELTA]);
    const gravacoes = chamadasDe("fn_mia_gravar_empresa");
    expect(gravacoes).toHaveLength(1);
    expect(gravacoes[0]!.args).toEqual({
      p_organization_id: ORG,
      p_empresa_id: DELTA,
      p_dados: { receita: camposDaReceita, receita_bruta: { razao_social: "Construtora Delta Ltda" } },
    });
    expect(audit).toHaveBeenCalledTimes(1);
    expect(vi.mocked(audit).mock.calls[0]![0]).toMatchObject({ action: "empresas.consultada_na_receita", resourceId: DELTA });
  });

  it("grava e a releitura falha: 200 com data null e uma auditoria", async () => {
    // A primeira leitura de companies (antes de consultar) vai; a segunda (a releitura) falha.
    montar({ rpcs: { fn_mia_gravar_empresa: gravarDeCerto }, falhar: (t, n) => t === "companies" && n === 2 });
    vi.mocked(consultarReceita).mockResolvedValue({
      ok: true,
      cnpj: CNPJ_DELTA,
      normalizado: CNPJ_DELTA,
      campos: camposDaReceita as never,
      bruta: null,
    });
    const r = await atualizarPelaReceita(req(`/api/v1/empresas/${DELTA}/receita`, "POST"), ctx(DELTA));
    expect(r.status).toBe(200);
    expect((await r.json()).data).toBeNull();
    expect(chamadasDe("fn_mia_gravar_empresa")).toHaveLength(1);
    expect(audit).toHaveBeenCalledTimes(1);
  });
});

describe("suporte só de leitura", () => {
  const recusa = () =>
    new Response(JSON.stringify({ error: { code: "forbidden", message: "Suporte só de leitura." } }), {
      status: 403,
      headers: { "content-type": "application/json" },
    });

  it.each([
    ["PATCH", () => PATCH(req(`/api/v1/empresas/${ALFA}`, "PATCH", { nome: "Academia Alfa" }), ctx(ALFA))],
    ["DELETE", () => DELETE(req(`/api/v1/empresas/${ALFA}`, "DELETE"), ctx(ALFA))],
    ["Receita", () => atualizarPelaReceita(req(`/api/v1/empresas/${DELTA}/receita`, "POST"), ctx(DELTA))],
  ])("%s responde a recusa sem chamar o banco", async (_nome, chamar) => {
    montar({ rpcs: { fn_mia_gravar_empresa: gravarDeCerto, fn_mia_excluir_empresa: gravarDeCerto } });
    estado.bloqueioDoSuporte = recusa();
    const r = await chamar();
    expect(r.status).toBe(403);
    expect((await r.json()).error.message).toBe("Suporte só de leitura.");
    expect(createClient).not.toHaveBeenCalled();
    expect(lidas).toEqual([]);
    expect(banco.chamadasRpc).toEqual([]);
    expect(consultarReceita).not.toHaveBeenCalled();
    expect(audit).not.toHaveBeenCalled();
  });
});

/**
 * FORK MIA (MIA-652) — as ESCRITAS do link do dono, pela rota: quem pode
 * gravar o quê.
 *
 *   POST /api/v1/paineis/links        criar um link (prontos OU um painel do montador)
 *   POST /api/v1/paineis/links/[id]   revogar ou renovar
 *
 * Aqui a guarda da empresa é só do código: `mia_paineis_links` não tem
 * política (só o servidor lê e grava, pelo cliente de SERVIÇO), então o filtro
 * por `organization_id` em `lib/paineis/link.ts` é o que impede a Academia Alfa
 * de alcançar o link, o painel ou o funil da Academia Beta. A rota e o
 * `link.ts` são os de verdade; o banco é o `banco-do-montador`.
 *
 * Em cada rota: sem sessão (401), suporte só leitura, papel abaixo de gestor
 * (403 `forbidden_role`), corpo que não é JSON e corpo fora do schema (422),
 * `organization_id` no corpo (422), a outra empresa e o caminho feliz.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  ALFA,
  ANA,
  BETA,
  BRUNO,
  FUNIL_ALFA,
  FUNIL_BETA,
  GIL,
  LINK_ALFA,
  LINK_BETA,
  PAINEL_ALFA,
  PAINEL_BETA,
  bancoDoMontador,
  sessaoDeMentira,
  type BancoDoMontador,
  type SessaoDeMentira,
} from "../helpers/banco-do-montador";

const mocks = vi.hoisted(() => ({
  banco: null as unknown as { cliente: unknown },
  sessao: null as unknown as SessaoDeMentira,
  suporte: vi.fn(async (): Promise<Response | null> => null),
  audit: vi.fn(async () => undefined),
}));

vi.mock("@/lib/auth/require-role", () => ({
  requireRole: (...args: Parameters<SessaoDeMentira["requireRole"]>) => mocks.sessao.requireRole(...args),
}));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: mocks.suporte }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => mocks.banco.cliente }));
vi.mock("@/lib/audit", () => ({ audit: mocks.audit, isServiceRoleConfigured: () => true }));

import { POST as criarLink } from "@/app/api/v1/paineis/links/route";
import { POST as acaoNoLink } from "@/app/api/v1/paineis/links/[id]/route";
import { fail } from "@/lib/api/wrappers";

function pedido(corpo?: unknown): NextRequest {
  return new NextRequest("http://localhost/api/v1/paineis/links", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: typeof corpo === "string" ? corpo : JSON.stringify(corpo),
  });
}
const comId = (id: string) => ({ params: Promise.resolve({ id }) });

let banco: BancoDoMontador;

function entrar(userId: string, role: "viewer" | "agent" | "manager" | "admin", orgId = ALFA) {
  mocks.sessao.estado.atual = { userId, orgId, role };
}

beforeEach(() => {
  vi.clearAllMocks();
  banco = bancoDoMontador();
  mocks.banco = banco;
  mocks.sessao = sessaoDeMentira();
  mocks.suporte.mockResolvedValue(null);
  entrar(GIL, "manager");
});

function nadaGravado() {
  expect(banco.tentativas).toEqual([]);
  expect(banco.escritas).toEqual([]);
}

const CORPO_DO_LINK = { para_quem: "Dono da academia", paineis: ["resultado", "funil"], periodo: "30", mostrar_valores: false };

interface RotaDoLink {
  nome: string;
  chamar: (corpo?: unknown) => Promise<Response>;
  corpoValido: Record<string, unknown>;
  corpoForaDoSchema: unknown;
}

const ROTAS: RotaDoLink[] = [
  {
    nome: "POST /paineis/links",
    chamar: (c) => criarLink(pedido(c)),
    corpoValido: CORPO_DO_LINK,
    // Os prontos E um painel do montador ao mesmo tempo: o schema pede um OU outro.
    corpoForaDoSchema: { ...CORPO_DO_LINK, painel_id: PAINEL_ALFA },
  },
  {
    nome: "POST /paineis/links/[id]",
    chamar: (c) => acaoNoLink(pedido(c), comId(LINK_ALFA)),
    corpoValido: { acao: "revogar" },
    corpoForaDoSchema: { acao: "apagar" },
  },
];

describe.each(ROTAS)("$nome: a porta e o corpo", (rota) => {
  it("sem sessão: 401 e nada gravado", async () => {
    mocks.sessao.estado.atual = null;
    const r = await rota.chamar(rota.corpoValido);
    expect(r.status).toBe(401);
    nadaGravado();
  });

  it("acompanhamento só leitura do suporte: a recusa dele e nada gravado", async () => {
    mocks.suporte.mockResolvedValue(fail("forbidden", "Acompanhamento somente leitura.", 403));
    const r = await rota.chamar(rota.corpoValido);
    expect(r.status).toBe(403);
    expect(mocks.sessao.estado.pedidos).toEqual([]);
    nadaGravado();
  });

  it.each(["viewer", "agent"] as const)("papel %s: 403 forbidden_role e nada gravado (é de gestor)", async (papel) => {
    entrar(BRUNO, papel);
    const r = await rota.chamar(rota.corpoValido);
    expect(r.status).toBe(403);
    expect(((await r.json()) as { error: { code: string } }).error.code).toBe("forbidden_role");
    expect(mocks.sessao.estado.pedidos).toEqual(["manager"]);
    nadaGravado();
  });

  it("corpo que não é JSON: 422, não 500, e nada gravado", async () => {
    const r = await rota.chamar("{isto não é json");
    expect(r.status).toBe(422);
    nadaGravado();
  });

  it("corpo fora do schema: 422 e nada gravado", async () => {
    const r = await rota.chamar(rota.corpoForaDoSchema);
    expect(r.status).toBe(422);
    nadaGravado();
  });

  it("organization_id no corpo não é aceito: 422 e nada gravado", async () => {
    const r = await rota.chamar({ ...rota.corpoValido, organization_id: BETA });
    expect(r.status).toBe(422);
    nadaGravado();
  });
});

describe("POST /paineis/links", () => {
  it("o caminho feliz: o link nasce na empresa da sessão, com quem pediu, e a auditoria não leva o token", async () => {
    const r = await criarLink(pedido({ ...CORPO_DO_LINK, pipeline_id: FUNIL_ALFA, validade_dias: 90 }));
    expect(r.status).toBe(201);
    expect(banco.tentativas).toEqual([
      expect.objectContaining({
        tabela: "mia_paineis_links",
        op: "insert",
        payload: expect.objectContaining({ organization_id: ALFA, created_by: GIL, pipeline_id: FUNIL_ALFA, created_via: "tela" }),
      }),
    ]);
    expect(banco.empresasAlcancadas()).toEqual([ALFA]);
    const chamadas = mocks.audit.mock.calls as unknown as Array<[{ action: string; organizationId: string; metadata: Record<string, unknown> }]>;
    const auditoria = chamadas.at(-1)?.[0];
    expect(auditoria).toEqual(expect.objectContaining({ action: "paineis.link_criado", organizationId: ALFA }));
    expect(JSON.stringify(auditoria?.metadata)).not.toMatch(/token/);
  });

  it("o administrador também cria", async () => {
    entrar(ANA, "admin");
    const r = await criarLink(pedido({ ...CORPO_DO_LINK, paineis: [], painel_id: PAINEL_ALFA }));
    expect(r.status).toBe(201);
    expect(banco.empresasAlcancadas()).toEqual([ALFA]);
  });

  it("o painel do montador da Beta: 422 'não é desta empresa' e nada gravado", async () => {
    const r = await criarLink(pedido({ ...CORPO_DO_LINK, paineis: [], painel_id: PAINEL_BETA }));
    expect(r.status).toBe(422);
    nadaGravado();
  });

  it("o funil da Beta: 422 'não é desta empresa' e nada gravado", async () => {
    const r = await criarLink(pedido({ ...CORPO_DO_LINK, pipeline_id: FUNIL_BETA }));
    expect(r.status).toBe(422);
    nadaGravado();
  });

  it("nenhum painel: 422 e nada gravado", async () => {
    const r = await criarLink(pedido({ ...CORPO_DO_LINK, paineis: [] }));
    expect(r.status).toBe(422);
    nadaGravado();
  });
});

describe("POST /paineis/links/[id]", () => {
  it("revogar o link da Alfa: 200, só ele muda, e a auditoria é da Alfa", async () => {
    const r = await acaoNoLink(pedido({ acao: "revogar" }), comId(LINK_ALFA));
    expect(r.status).toBe(200);
    expect(banco.linha("mia_paineis_links", LINK_ALFA)?.revoked_at).toBeTruthy();
    expect(banco.linha("mia_paineis_links", LINK_ALFA)?.revoked_by).toBe(GIL);
    expect(banco.linha("mia_paineis_links", LINK_BETA)?.revoked_at).toBeNull();
    expect(banco.empresasAlcancadas()).toEqual([ALFA]);
    expect(mocks.audit).toHaveBeenCalledWith(expect.objectContaining({ action: "paineis.link_revogado", organizationId: ALFA }));
  });

  it("renovar o link da Alfa: 200, no mesmo id", async () => {
    const antes = banco.linha("mia_paineis_links", LINK_ALFA)?.expires_at;
    const r = await acaoNoLink(pedido({ acao: "renovar", validade_dias: 365 }), comId(LINK_ALFA));
    expect(r.status).toBe(200);
    expect(banco.linha("mia_paineis_links", LINK_ALFA)?.expires_at).not.toBe(antes);
    expect(banco.empresasAlcancadas()).toEqual([ALFA]);
  });

  it.each([{ acao: "revogar" }, { acao: "renovar" }])("$acao o link da Beta: 404 e o link da Beta fica como estava", async (corpo) => {
    const antes = { ...banco.linha("mia_paineis_links", LINK_BETA) };
    const r = await acaoNoLink(pedido(corpo), comId(LINK_BETA));
    expect(r.status).toBe(404);
    expect(banco.linha("mia_paineis_links", LINK_BETA)).toEqual(antes);
    nadaGravado();
    expect(mocks.audit).not.toHaveBeenCalled();
  });

  it("renovar o revogado: 409 e nada gravado", async () => {
    banco.db.mia_paineis_links!.find((l) => l.id === LINK_ALFA)!.revoked_at = new Date().toISOString();
    const r = await acaoNoLink(pedido({ acao: "renovar" }), comId(LINK_ALFA));
    expect(r.status).toBe(409);
    nadaGravado();
  });

  it("id que não é uuid: 404 e nada gravado", async () => {
    const r = await acaoNoLink(pedido({ acao: "revogar" }), comId("nao-e-uuid"));
    expect(r.status).toBe(404);
    nadaGravado();
  });
});

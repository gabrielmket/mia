/**
 * FORK MIA (MIA-748, dívida D13) · AS ROTAS DO RAIO-X QUE NENHUM TESTE CHAMAVA:
 * as do Admin (a tela de plataforma da Time) e as duas públicas que a página de
 * conexão repete sozinha (o andamento e o QR). A de preços fica de fora: preço
 * é do Gabriel.
 *
 * A lib tem teste (ciclo, análise, relatório, prazos); as portas não tinham. O
 * que cada porta segura:
 *
 *  - toda ESCRITA do Admin: o bloqueio do suporte antes de tudo, depois
 *    `requirePlatformAdminEscrita` (o acesso só de leitura e o `mfa_required`
 *    chegam como `falhaDaEscritaDePlatformAdmin` os devolve), depois o id como
 *    uuid (senão 404, sem chamar a ação). A recusa da ação vira 404, 400 ou 409
 *    por `statusDaRecusa`, com a frase de `fraseDaRecusa`, e nada é auditado. O
 *    ok audita a ação certa com `actingAsPlatformAdmin: true` e sem dado do
 *    cadastro;
 *  - as LEITURAS do Admin: `requirePlatformAdmin`, sem o bloqueio do suporte;
 *  - as PÚBLICAS: o teto por IP antes do banco; código ruim, inexistente ou de
 *    raio-X encerrado respondem igual (404); o andamento nunca leva o termo nem
 *    custo; o QR só sai depois do aceite, em "conectando", com sessão.
 *
 * Sem rede e sem banco: o cliente admin é um objeto sem `from`, então qualquer
 * leitura que escapasse dos dublês quebraria o teste. `fraseDaRecusa`,
 * `statusDaRecusa` e `falhaDaEscritaDePlatformAdmin` são as de verdade. Dado
 * fictício ("Academia Alfa", +55 31 900000002).
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const estado = vi.hoisted(() => ({
  auditoria: [] as Array<Record<string, unknown>>,
  bloqueioDeSuporte: null as Response | null,
  recusaDaLeitura: null as unknown,
  recusaDaEscrita: null as unknown,
  chamadas: { leitura: 0, escrita: 0, suporte: 0, admin: 0 },
  tetoEstourado: false,
  pedidosAoTeto: [] as unknown[][],
  leitor: null as unknown,
  /** O cliente admin falso: sem `from`, nenhuma consulta passa por aqui. */
  cliente: Object.freeze({ dubleDoClienteAdmin: true }),
}));

vi.mock("@/lib/audit", () => ({
  audit: vi.fn(async (e: Record<string, unknown>) => void estado.auditoria.push(e)),
  isServiceRoleConfigured: () => true,
}));
vi.mock("@/lib/impersonate/support", () => ({
  requireSupportWrite: async () => {
    estado.chamadas.suporte++;
    return estado.bloqueioDeSuporte;
  },
}));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => {
    estado.chamadas.admin++;
    return estado.cliente;
  },
}));
vi.mock("@/lib/auth/rate-limit", () => ({
  authRateLimited: async (...args: unknown[]) => {
    estado.pedidosAoTeto.push(args);
    return estado.tetoEstourado;
  },
}));
vi.mock("@/lib/channels/raio-x/leitor", async (original) => ({
  ...(await original<typeof import("@/lib/channels/raio-x/leitor")>()),
  leitorDoRaioX: vi.fn(() => estado.leitor),
}));
// Molde da guarda da plataforma do #303 (cotacao-do-dolar-e-saldo-rotas), copiado:
// guarda qual das duas foi chamada; `falhaDaEscritaDePlatformAdmin` é a de verdade.
vi.mock("@/lib/auth/requirePlatformAdmin", async () => {
  const real = await vi.importActual<typeof import("@/lib/auth/requirePlatformAdmin")>("@/lib/auth/requirePlatformAdmin");
  const ctx = { user: { id: "00000000-0000-4000-8000-0000000a7480" }, platformAdmin: { user_id: "00000000-0000-4000-8000-0000000a7480", scope: "full", mfa_required: true } };
  return {
    ...real,
    requirePlatformAdmin: async () => {
      estado.chamadas.leitura++;
      if (estado.recusaDaLeitura) throw estado.recusaDaLeitura;
      return ctx;
    },
    requirePlatformAdminEscrita: async () => {
      estado.chamadas.escrita++;
      if (estado.recusaDaEscrita) throw estado.recusaDaEscrita;
      return ctx;
    },
  };
});
// Das ações, só as `acao*` são dublês; a frase e o status da recusa são os de verdade.
vi.mock("@/lib/raio-x/acoes", async (original) => {
  const real = await original<typeof import("@/lib/raio-x/acoes")>();
  const dubles = Object.fromEntries(Object.keys(real).filter((k) => k.startsWith("acao")).map((k) => [k, vi.fn()]));
  return { ...real, ...dubles };
});
vi.mock("@/lib/raio-x/banco", async (original) => ({
  ...(await original<typeof import("@/lib/raio-x/banco")>()),
  listarRaioX: vi.fn(),
  raioXPeloCodigo: vi.fn(),
  lerNumerosDoRaioX: vi.fn(),
  podeConectar: vi.fn(),
}));
vi.mock("@/lib/raio-x/conta", async (original) => ({
  ...(await original<typeof import("@/lib/raio-x/conta")>()),
  contaParaORaioX: vi.fn(),
}));

import { GET as GET_LISTA, POST as POST_LISTA } from "@/app/api/v1/admin/raio-x/route";
import { GET as GET_DETALHE, PATCH } from "@/app/api/v1/admin/raio-x/[id]/route";
import { POST as DESCONECTAR } from "@/app/api/v1/admin/raio-x/[id]/desconectar/route";
import { POST as ENCERRAR } from "@/app/api/v1/admin/raio-x/[id]/encerrar/route";
import { POST as LER_DE_NOVO } from "@/app/api/v1/admin/raio-x/[id]/ler-de-novo/route";
import { POST as LINK_DE_CONEXAO } from "@/app/api/v1/admin/raio-x/[id]/link-de-conexao/route";
import { DELETE as REVOGAR_LINK_DO_DONO, POST as GERAR_LINK_DO_DONO } from "@/app/api/v1/admin/raio-x/[id]/link-do-dono/route";
import { POST as REVISAR } from "@/app/api/v1/admin/raio-x/[id]/relatorio/route";
import { GET as GET_CONTA } from "@/app/api/v1/admin/raio-x/conta/route";
import { GET as ANDAMENTO } from "@/app/api/v1/publico/raio-x/[codigo]/route";
import { GET as QR } from "@/app/api/v1/publico/raio-x/[codigo]/qr/route";
import { EscritaDePlatformAdminNegada } from "@/lib/auth/recusa-de-escrita-de-admin";
import * as acoes from "@/lib/raio-x/acoes";
import { fraseDaRecusa, statusDaRecusa, type Recusa } from "@/lib/raio-x/acoes";
import * as banco from "@/lib/raio-x/banco";
import type { LinhaDoRaioX, LinkDoDono } from "@/lib/raio-x/banco";
import * as conta from "@/lib/raio-x/conta";
import { LIMITE_DO_ANDAMENTO, ROTULO_DO_LIMITE_DO_ANDAMENTO } from "@/lib/raio-x/publico";

const ATOR = "00000000-0000-4000-8000-0000000a7480";
const ID = "00000000-0000-4000-8000-0000000a7481";
const LINK_ID = "00000000-0000-4000-8000-0000000a7482";
const RELATORIO_ID = "00000000-0000-4000-8000-0000000a7483";
const ORG_ID = "00000000-0000-4000-8000-0000000a7484";
const EMPRESA = "Academia Alfa";
const WHATSAPP = "5531900000002";
const APAGAR_EM = "2027-01-08T12:00:00.000Z";
const EXPIRA_EM = "2026-12-11T12:00:00.000Z";
const BASE = "http://localhost:3000";

type Corpo = { data?: Record<string, unknown>; error?: { code: string; message: string; details?: Record<string, unknown> } };
const corpo = async (res: Response) => (await res.json()) as Corpo;

function pedido(metodo: string, caminho: string, envio?: unknown): NextRequest {
  return new NextRequest(`${BASE}${caminho}`, {
    method: metodo,
    ...(envio === undefined ? {} : { body: JSON.stringify(envio), headers: { "content-type": "application/json" } }),
  });
}
const params = <T extends Record<string, string>>(p: T) => ({ params: Promise.resolve(p) });
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const dubleDe = (nome: keyof typeof acoes) => vi.mocked(acoes[nome] as (...args: any[]) => Promise<unknown>);

const LINK_DO_DONO: LinkDoDono = {
  id: LINK_ID,
  relatorioId: RELATORIO_ID,
  url: "http://localhost:3000/raio-x/relatorio/ficticio",
  validoAte: "2027-01-08T12:00:00.000Z",
  revogadoEm: null,
  acessos: 0,
  ultimoAcesso: null,
  situacao: "ativo",
  criadoEm: "2026-12-09T12:00:00.000Z",
};

const RECUSAS: Array<{ recusa: Recusa; status: number }> = [
  { recusa: { ok: false, motivo: "nao_encontrado" }, status: 404 },
  { recusa: { ok: false, motivo: "invalido", campos: ["teto_centavos"] }, status: 400 },
  { recusa: { ok: false, motivo: "encerrado" }, status: 409 },
];

beforeEach(() => {
  vi.clearAllMocks();
  estado.auditoria = [];
  estado.bloqueioDeSuporte = null;
  estado.recusaDaLeitura = null;
  estado.recusaDaEscrita = null;
  estado.chamadas = { leitura: 0, escrita: 0, suporte: 0, admin: 0 };
  estado.tetoEstourado = false;
  estado.pedidosAoTeto = [];
  estado.leitor = null;
});

// ─── As escritas do Admin ──────────────────────────────────────────────────────

interface CasoDeEscrita {
  nome: string;
  /** Falso na lista: o POST cria, não tem id na URL. */
  comId: boolean;
  chamar: (id: string, envio?: unknown) => Promise<Response>;
  envio: unknown;
  acao: keyof typeof acoes;
  /** Os argumentos que a ação recebe, depois do cliente admin. */
  argumentos: (id: string) => unknown[];
  sucesso: Record<string, unknown>;
  codigoDaRecusa: "validation_failed" | "conflict";
  auditoria: { action: string; resourceType: string; resourceId: string };
  status: number;
}

const ESCRITAS: CasoDeEscrita[] = [
  {
    nome: "POST /admin/raio-x (criar)",
    comId: false,
    chamar: (_id, envio) => POST_LISTA(pedido("POST", "/api/v1/admin/raio-x", envio)),
    envio: { empresa: EMPRESA, segmento: "academia", whatsapp: WHATSAPP },
    acao: "acaoCriar",
    argumentos: () => [{ empresa: EMPRESA, segmento: "academia", whatsapp: WHATSAPP }, ATOR, "tela"],
    sucesso: { ok: true, id: ID, fonte: "conexao", link: "http://localhost:3000/raio-x/FICTICIO", expiraEm: EXPIRA_EM, mensagem: "Mensagem fictícia" },
    codigoDaRecusa: "validation_failed",
    auditoria: { action: "raio_x.criado", resourceType: "mia_raio_x", resourceId: ID },
    status: 201,
  },
  {
    nome: "PATCH /admin/raio-x/[id]",
    comId: true,
    chamar: (id, envio) => PATCH(pedido("PATCH", `/api/v1/admin/raio-x/${id}`, envio), params({ id })),
    envio: { teto_centavos: 5000 },
    acao: "acaoAlterar",
    argumentos: (id) => [id, { teto_centavos: 5000 }],
    sucesso: { ok: true, mudou: ["teto_centavos"] },
    codigoDaRecusa: "validation_failed",
    auditoria: { action: "raio_x.alterado", resourceType: "mia_raio_x", resourceId: ID },
    status: 200,
  },
  {
    nome: "POST /admin/raio-x/[id]/desconectar",
    comId: true,
    chamar: (id) => DESCONECTAR(pedido("POST", `/api/v1/admin/raio-x/${id}/desconectar`), params({ id })),
    envio: undefined,
    acao: "acaoDesconectar",
    argumentos: (id) => [id],
    sucesso: { ok: true, desconectou: true, falhaNoLeitor: false, apagarConversasEm: APAGAR_EM },
    codigoDaRecusa: "conflict",
    auditoria: { action: "raio_x.desconectado", resourceType: "mia_raio_x", resourceId: ID },
    status: 200,
  },
  {
    nome: "POST /admin/raio-x/[id]/encerrar",
    comId: true,
    chamar: (id) => ENCERRAR(pedido("POST", `/api/v1/admin/raio-x/${id}/encerrar`), params({ id })),
    envio: undefined,
    acao: "acaoEncerrar",
    argumentos: (id) => [id, ATOR],
    sucesso: { ok: true, desconectou: true, falhaNoLeitor: false, apagarConversasEm: APAGAR_EM, jaEstava: false },
    codigoDaRecusa: "conflict",
    auditoria: { action: "raio_x.encerrado", resourceType: "mia_raio_x", resourceId: ID },
    status: 200,
  },
  {
    nome: "POST /admin/raio-x/[id]/ler-de-novo",
    comId: true,
    chamar: (id) => LER_DE_NOVO(pedido("POST", `/api/v1/admin/raio-x/${id}/ler-de-novo`), params({ id })),
    envio: undefined,
    acao: "acaoLerDeNovo",
    argumentos: (id) => [id],
    sucesso: { ok: true, descartados: 1 },
    codigoDaRecusa: "conflict",
    auditoria: { action: "raio_x.relido", resourceType: "mia_raio_x", resourceId: ID },
    status: 200,
  },
  {
    nome: "POST /admin/raio-x/[id]/link-de-conexao",
    comId: true,
    chamar: (id) => LINK_DE_CONEXAO(pedido("POST", `/api/v1/admin/raio-x/${id}/link-de-conexao`), params({ id })),
    envio: undefined,
    acao: "acaoGerarOutroLink",
    argumentos: (id) => [id],
    sucesso: { ok: true, link: "http://localhost:3000/raio-x/OUTRO", expiraEm: EXPIRA_EM, mensagem: "Mensagem fictícia" },
    codigoDaRecusa: "conflict",
    auditoria: { action: "raio_x.link_de_conexao_gerado", resourceType: "mia_raio_x", resourceId: ID },
    status: 200,
  },
  {
    nome: "POST /admin/raio-x/[id]/link-do-dono",
    comId: true,
    chamar: (id, envio) => GERAR_LINK_DO_DONO(pedido("POST", `/api/v1/admin/raio-x/${id}/link-do-dono`, envio), params({ id })),
    envio: { relatorio_id: RELATORIO_ID, dias: 30 },
    acao: "acaoGerarLinkDoDono",
    argumentos: (id) => [id, RELATORIO_ID, 30, ATOR, "tela"],
    sucesso: { ok: true, link: LINK_DO_DONO, relatorioId: RELATORIO_ID },
    codigoDaRecusa: "conflict",
    auditoria: { action: "raio_x.link_do_dono_gerado", resourceType: "mia_raio_x_links", resourceId: LINK_ID },
    status: 201,
  },
  {
    nome: "DELETE /admin/raio-x/[id]/link-do-dono",
    comId: true,
    chamar: (id, envio) => REVOGAR_LINK_DO_DONO(pedido("DELETE", `/api/v1/admin/raio-x/${id}/link-do-dono`, envio), params({ id })),
    envio: { link_id: LINK_ID },
    acao: "acaoRevogarLinkDoDono",
    argumentos: (id) => [id, LINK_ID, ATOR],
    sucesso: { ok: true, link: { ...LINK_DO_DONO, revogadoEm: "2026-12-09T13:00:00.000Z", situacao: "revogado" } },
    codigoDaRecusa: "conflict",
    auditoria: { action: "raio_x.link_do_dono_revogado", resourceType: "mia_raio_x_links", resourceId: LINK_ID },
    status: 200,
  },
  {
    nome: "POST /admin/raio-x/[id]/relatorio",
    comId: true,
    chamar: (id, envio) => REVISAR(pedido("POST", `/api/v1/admin/raio-x/${id}/relatorio`, envio), params({ id })),
    envio: { relatorio_id: RELATORIO_ID, notas: "Anotação fictícia da Time" },
    acao: "acaoRevisar",
    argumentos: (id) => [id, RELATORIO_ID, ATOR, "Anotação fictícia da Time"],
    sucesso: { ok: true, relatorioId: RELATORIO_ID, jaEstava: false },
    codigoDaRecusa: "conflict",
    auditoria: { action: "raio_x.relatorio_revisado", resourceType: "mia_raio_x", resourceId: ID },
    status: 200,
  },
];

describe.each(ESCRITAS)("$nome", (caso) => {
  const chamar = (id = ID) => caso.chamar(id, caso.envio);

  it("o bloqueio do suporte volta como está, e a guarda da plataforma nem é chamada", async () => {
    estado.bloqueioDeSuporte = new Response(JSON.stringify({ error: { code: "support_read_only" } }), { status: 403 });
    const res = await chamar();
    expect(res).toBe(estado.bloqueioDeSuporte);
    expect(estado.chamadas).toMatchObject({ leitura: 0, escrita: 0 });
    expect(dubleDe(caso.acao)).not.toHaveBeenCalled();
    expect(estado.auditoria).toEqual([]);
  });

  it("⭐ usa a guarda de ESCRITA: o acesso só de leitura recebe a recusa nomeada, sem chamar a ação", async () => {
    estado.recusaDaEscrita = new EscritaDePlatformAdminNegada("forbidden_scope");
    const res = await chamar();
    expect(res.status).toBe(403);
    expect((await corpo(res)).error?.code).toBe("forbidden_scope");
    expect(estado.chamadas).toMatchObject({ leitura: 0, escrita: 1 });
    expect(dubleDe(caso.acao)).not.toHaveBeenCalled();
    expect(estado.auditoria).toEqual([]);
  });

  it("mfa_required chega como é; quem não é platform admin, 403 forbidden", async () => {
    estado.recusaDaEscrita = new EscritaDePlatformAdminNegada("mfa_required");
    const mfa = await chamar();
    expect(mfa.status).toBe(403);
    expect((await corpo(mfa)).error?.code).toBe("mfa_required");

    estado.recusaDaEscrita = new Error("NEXT_REDIRECT");
    const fora = await chamar();
    expect(fora.status).toBe(403);
    expect((await corpo(fora)).error?.code).toBe("forbidden");
    expect(dubleDe(caso.acao)).not.toHaveBeenCalled();
  });

  it("a ação recebe o cliente admin, o id da URL e o ator da guarda", async () => {
    dubleDe(caso.acao).mockResolvedValue(caso.sucesso);
    await chamar();
    expect(dubleDe(caso.acao)).toHaveBeenCalledTimes(1);
    expect(dubleDe(caso.acao)).toHaveBeenCalledWith(estado.cliente, ...caso.argumentos(ID));
  });

  it.each(RECUSAS)("a recusa $recusa.motivo dá $status, com a frase de fraseDaRecusa, e nada é auditado", async ({ recusa, status }) => {
    dubleDe(caso.acao).mockResolvedValue(recusa);
    const res = await chamar();
    expect(res.status).toBe(status);
    expect(statusDaRecusa(recusa)).toBe(status);
    expect((await corpo(res)).error).toMatchObject({ code: caso.codigoDaRecusa, message: fraseDaRecusa(recusa) });
    expect(estado.auditoria).toEqual([]);
  });

  it(`⭐ ok: ${caso.status}, audita ${caso.auditoria.action} com actingAsPlatformAdmin, sem dado do cadastro`, async () => {
    dubleDe(caso.acao).mockResolvedValue(caso.sucesso);
    const res = await chamar();
    expect(res.status).toBe(caso.status);
    expect(estado.chamadas).toMatchObject({ suporte: 1, leitura: 0, escrita: 1 });
    expect(estado.auditoria).toHaveLength(1);
    const linha = estado.auditoria[0]!;
    expect(linha).toMatchObject({ ...caso.auditoria, actorUserId: ATOR, actingAsPlatformAdmin: true });
    expect(linha.requestId).toBe(res.headers.get("X-Request-Id"));
    const texto = JSON.stringify(linha);
    expect(texto).not.toContain(EMPRESA);
    expect(texto).not.toContain(WHATSAPP);
    expect(texto).not.toContain("Anotação");
  });
});

// A lista (POST) cria e não tem id na URL; as outras oito têm.
describe.each(ESCRITAS.filter((c) => c.comId))("$nome, o id da URL", (caso) => {
  it("id que não é uuid dá 404 \"Raio-X não encontrado\", e a ação não é chamada", async () => {
    const res = await caso.chamar("nao-e-uuid", caso.envio);
    expect(res.status).toBe(404);
    expect((await corpo(res)).error).toMatchObject({ code: "not_found", message: "Raio-X não encontrado" });
    expect(dubleDe(caso.acao)).not.toHaveBeenCalled();
    expect(estado.auditoria).toEqual([]);
  });
});

// ─── Os casos de cada escrita ──────────────────────────────────────────────────

describe("POST /admin/raio-x (criar), os casos dele", () => {
  it("a recusa `invalido` leva details.campos", async () => {
    dubleDe("acaoCriar").mockResolvedValue({ ok: false, motivo: "invalido", campos: ["empresa", "whatsapp"] });
    const res = await POST_LISTA(pedido("POST", "/api/v1/admin/raio-x", { empresa: "" }));
    expect(res.status).toBe(400);
    expect((await corpo(res)).error).toEqual({
      code: "validation_failed",
      message: "Confira os campos: empresa, whatsapp.",
      details: { campos: ["empresa", "whatsapp"] },
    });
  });

  it("a recusa que não é `invalido` vai sem details", async () => {
    dubleDe("acaoCriar").mockResolvedValue({ ok: false, motivo: "empresa_inexistente" });
    const res = await POST_LISTA(pedido("POST", "/api/v1/admin/raio-x", { empresa: EMPRESA }));
    expect(res.status).toBe(400);
    expect((await corpo(res)).error?.details).toBeUndefined();
  });

  it("ok: 201 com id, fonte, link, expira_em e mensagem; a auditoria leva só via e fonte", async () => {
    dubleDe("acaoCriar").mockResolvedValue(ESCRITAS[0]!.sucesso);
    const res = await POST_LISTA(pedido("POST", "/api/v1/admin/raio-x", ESCRITAS[0]!.envio));
    expect(res.status).toBe(201);
    expect((await corpo(res)).data).toEqual({
      id: ID,
      fonte: "conexao",
      link: "http://localhost:3000/raio-x/FICTICIO",
      expira_em: EXPIRA_EM,
      mensagem: "Mensagem fictícia",
    });
    expect(estado.auditoria[0]!.metadata).toEqual({ via: "tela", fonte: "conexao" });
  });

  it("corpo que não é JSON chega à ação como null (ela recusa)", async () => {
    dubleDe("acaoCriar").mockResolvedValue({ ok: false, motivo: "invalido", campos: ["empresa"] });
    const res = await POST_LISTA(new NextRequest(`${BASE}/api/v1/admin/raio-x`, { method: "POST", body: "isto não é json" }));
    expect(res.status).toBe(400);
    expect(dubleDe("acaoCriar")).toHaveBeenCalledWith(estado.cliente, null, ATOR, "tela");
  });
});

describe("PATCH /admin/raio-x/[id], os casos dele", () => {
  it("nada mudou: 200 com `mudou` vazio e nada auditado", async () => {
    dubleDe("acaoAlterar").mockResolvedValue({ ok: true, mudou: [] });
    const res = await PATCH(pedido("PATCH", `/api/v1/admin/raio-x/${ID}`, {}), params({ id: ID }));
    expect(res.status).toBe(200);
    expect((await corpo(res)).data).toEqual({ mudou: [] });
    expect(estado.auditoria).toEqual([]);
  });

  it("a auditoria do que mudou leva só os nomes dos campos", async () => {
    dubleDe("acaoAlterar").mockResolvedValue({ ok: true, mudou: ["organization_id", "teto_centavos"] });
    await PATCH(pedido("PATCH", `/api/v1/admin/raio-x/${ID}`, { organization_id: ORG_ID, teto_centavos: 5000 }), params({ id: ID }));
    expect(estado.auditoria[0]!.metadata).toEqual({ campos: ["organization_id", "teto_centavos"] });
  });

  it("a recusa sai com validation_failed", async () => {
    dubleDe("acaoAlterar").mockResolvedValue({ ok: false, motivo: "empresa_inexistente" });
    const res = await PATCH(pedido("PATCH", `/api/v1/admin/raio-x/${ID}`, { organization_id: ORG_ID }), params({ id: ID }));
    expect(res.status).toBe(400);
    expect((await corpo(res)).error).toEqual({ code: "validation_failed", message: "A empresa da MIA informada não existe." });
  });
});

describe("encerrar, os casos dele", () => {
  it("o que já estava encerrado: 200 com ja_estava, e nada auditado", async () => {
    dubleDe("acaoEncerrar").mockResolvedValue({ ok: true, desconectou: false, falhaNoLeitor: false, apagarConversasEm: APAGAR_EM, jaEstava: true });
    const res = await ENCERRAR(pedido("POST", `/api/v1/admin/raio-x/${ID}/encerrar`), params({ id: ID }));
    expect(res.status).toBe(200);
    expect((await corpo(res)).data).toEqual({ ja_estava: true, apagar_conversas_em: APAGAR_EM });
    expect(estado.auditoria).toEqual([]);
  });
});

describe("link do dono, os casos dele", () => {
  const gerar = (envio?: unknown) => GERAR_LINK_DO_DONO(pedido("POST", `/api/v1/admin/raio-x/${ID}/link-do-dono`, envio), params({ id: ID }));
  const revogar = (envio?: unknown) => REVOGAR_LINK_DO_DONO(pedido("DELETE", `/api/v1/admin/raio-x/${ID}/link-do-dono`, envio), params({ id: ID }));

  it("`dias` 15 (fora de 7, 30 e 90) dá 400 \"Pedido inválido\", sem chamar a ação", async () => {
    const res = await gerar({ dias: 15 });
    expect(res.status).toBe(400);
    expect((await corpo(res)).error).toEqual({ code: "validation_failed", message: "Pedido inválido" });
    expect(dubleDe("acaoGerarLinkDoDono")).not.toHaveBeenCalled();
  });

  it("campo a mais no corpo dá 400 (o corpo é estrito)", async () => {
    const res = await gerar({ dias: 30, raio_x_id: ID });
    expect(res.status).toBe(400);
    expect(dubleDe("acaoGerarLinkDoDono")).not.toHaveBeenCalled();
  });

  it("sem corpo, a ação recebe relatorio_id nulo e dias indefinido (o mais novo, a validade padrão)", async () => {
    dubleDe("acaoGerarLinkDoDono").mockResolvedValue({ ok: true, link: LINK_DO_DONO, relatorioId: RELATORIO_ID });
    const res = await gerar();
    expect(res.status).toBe(201);
    expect(dubleDe("acaoGerarLinkDoDono")).toHaveBeenCalledWith(estado.cliente, ID, null, undefined, ATOR, "tela");
  });

  it("ok: 201 com o link; a auditoria vai no link (mia_raio_x_links), com o raio-X e o relatório nos metadados", async () => {
    dubleDe("acaoGerarLinkDoDono").mockResolvedValue({ ok: true, link: LINK_DO_DONO, relatorioId: RELATORIO_ID });
    const res = await gerar({ relatorio_id: RELATORIO_ID, dias: 90 });
    expect(res.status).toBe(201);
    expect((await corpo(res)).data).toEqual({ link: LINK_DO_DONO });
    expect(estado.auditoria[0]).toMatchObject({
      resourceType: "mia_raio_x_links",
      resourceId: LINK_ID,
      metadata: { raio_x_id: ID, relatorio_id: RELATORIO_ID, valido_ate: LINK_DO_DONO.validoAte, via: "tela" },
    });
  });

  it("a recusa `nao_revisado` (relatório ainda rascunho) dá 409 com a frase", async () => {
    const recusa: Recusa = { ok: false, motivo: "nao_revisado" };
    dubleDe("acaoGerarLinkDoDono").mockResolvedValue(recusa);
    const res = await gerar({ dias: 7 });
    expect(res.status).toBe(409);
    expect((await corpo(res)).error?.message).toBe(fraseDaRecusa(recusa));
    expect(estado.auditoria).toEqual([]);
  });

  for (const [rotulo, envio] of [
    ["sem corpo", undefined],
    ["sem link_id", {}],
    ["link_id que não é uuid", { link_id: "nao-e-uuid" }],
  ] as const) {
    it(`DELETE ${rotulo} dá 400 "Pedido inválido", sem chamar a ação`, async () => {
      const res = await revogar(envio);
      expect(res.status).toBe(400);
      expect((await corpo(res)).error).toEqual({ code: "validation_failed", message: "Pedido inválido" });
      expect(dubleDe("acaoRevogarLinkDoDono")).not.toHaveBeenCalled();
    });
  }

  it("⭐ DELETE de um link de relatório de OUTRO raio-X dá 409, e nada é auditado", async () => {
    const recusa: Recusa = { ok: false, motivo: "relatorio_de_outro_raio_x" };
    dubleDe("acaoRevogarLinkDoDono").mockResolvedValue(recusa);
    const res = await revogar({ link_id: LINK_ID });
    expect(res.status).toBe(409);
    expect((await corpo(res)).error).toEqual({ code: "conflict", message: "Esse relatório não é deste raio-X." });
    expect(dubleDe("acaoRevogarLinkDoDono")).toHaveBeenCalledWith(estado.cliente, ID, LINK_ID, ATOR);
    expect(estado.auditoria).toEqual([]);
  });

  it("DELETE ok: a auditoria vai no link, com o raio-X nos metadados", async () => {
    dubleDe("acaoRevogarLinkDoDono").mockResolvedValue(ESCRITAS[7]!.sucesso);
    await revogar({ link_id: LINK_ID });
    expect(estado.auditoria[0]).toMatchObject({ resourceType: "mia_raio_x_links", resourceId: LINK_ID, metadata: { raio_x_id: ID, via: "tela" } });
  });
});

describe("relatório (marcar como revisado), os casos dele", () => {
  const revisar = (envio?: unknown) => REVISAR(pedido("POST", `/api/v1/admin/raio-x/${ID}/relatorio`, envio), params({ id: ID }));

  it("`notas` com 4.001 letras dá 400 \"Pedido inválido\", sem chamar a ação", async () => {
    const res = await revisar({ notas: "a".repeat(4001) });
    expect(res.status).toBe(400);
    expect((await corpo(res)).error).toEqual({ code: "validation_failed", message: "Pedido inválido" });
    expect(dubleDe("acaoRevisar")).not.toHaveBeenCalled();
  });

  it("`notas` com 4.000 letras passa", async () => {
    dubleDe("acaoRevisar").mockResolvedValue({ ok: true, relatorioId: RELATORIO_ID, jaEstava: false });
    const res = await revisar({ notas: "a".repeat(4000) });
    expect(res.status).toBe(200);
  });

  it("sem corpo, a ação recebe relatorio_id e notas nulos (o mais novo)", async () => {
    dubleDe("acaoRevisar").mockResolvedValue({ ok: true, relatorioId: RELATORIO_ID, jaEstava: false });
    await revisar();
    expect(dubleDe("acaoRevisar")).toHaveBeenCalledWith(estado.cliente, ID, null, ATOR, null);
  });

  it("`ja_estava: true` responde 200 e não audita", async () => {
    dubleDe("acaoRevisar").mockResolvedValue({ ok: true, relatorioId: RELATORIO_ID, jaEstava: true });
    const res = await revisar({});
    expect(res.status).toBe(200);
    expect((await corpo(res)).data).toEqual({ relatorio_id: RELATORIO_ID, ja_estava: true });
    expect(estado.auditoria).toEqual([]);
  });

  it("a auditoria leva o relatório, não as anotações", async () => {
    dubleDe("acaoRevisar").mockResolvedValue({ ok: true, relatorioId: RELATORIO_ID, jaEstava: false });
    await revisar({ notas: "Anotação fictícia da Time" });
    expect(estado.auditoria[0]!.metadata).toEqual({ relatorio_id: RELATORIO_ID, via: "tela" });
  });
});

// ─── As leituras do Admin ──────────────────────────────────────────────────────

describe("as leituras do Admin (lista, detalhe e conta)", () => {
  const LEITURAS = [
    {
      nome: "GET /admin/raio-x (lista)",
      chamar: () => GET_LISTA(),
      preparar: () => vi.mocked(banco.listarRaioX).mockResolvedValue([]),
    },
    {
      nome: "GET /admin/raio-x/[id] (detalhe)",
      chamar: () => GET_DETALHE(pedido("GET", `/api/v1/admin/raio-x/${ID}`), params({ id: ID })),
      preparar: () => dubleDe("acaoVer").mockResolvedValue({ id: ID }),
    },
    {
      nome: "GET /admin/raio-x/conta",
      chamar: () => GET_CONTA(pedido("GET", `/api/v1/admin/raio-x/conta?organization_id=${ORG_ID}&periodo_dias=30`)),
      preparar: () => vi.mocked(conta.contaParaORaioX).mockResolvedValue({ ativa: true } as never),
    },
  ];

  describe.each(LEITURAS)("$nome", (caso) => {
    it("⭐ usa requirePlatformAdmin (não a de escrita), sem o bloqueio do suporte", async () => {
      caso.preparar();
      // O suporte de leitura lê o painel: o bloqueio de escrita não entra aqui.
      estado.bloqueioDeSuporte = new Response(null, { status: 403 });
      const res = await caso.chamar();
      expect(res.status).toBe(200);
      expect(estado.chamadas).toMatchObject({ leitura: 1, escrita: 0, suporte: 0 });
    });

    it("a recusa da guarda chega como falhaDaEscritaDePlatformAdmin a devolve, sem ler o banco", async () => {
      estado.recusaDaLeitura = new EscritaDePlatformAdminNegada("mfa_required");
      const res = await caso.chamar();
      expect(res.status).toBe(403);
      expect((await corpo(res)).error?.code).toBe("mfa_required");
      expect(estado.chamadas.admin).toBe(0);
    });
  });

  it("a lista devolve o que listarRaioX leu", async () => {
    vi.mocked(banco.listarRaioX).mockResolvedValue([{ id: ID }] as never);
    const res = await GET_LISTA();
    expect((await corpo(res)).data).toEqual({ raio_x: [{ id: ID }] });
    expect(banco.listarRaioX).toHaveBeenCalledWith(estado.cliente);
  });

  it("detalhe nulo dá 404; id que não é uuid dá 404 sem chamar acaoVer", async () => {
    dubleDe("acaoVer").mockResolvedValue(null);
    const nulo = await GET_DETALHE(pedido("GET", `/api/v1/admin/raio-x/${ID}`), params({ id: ID }));
    expect(nulo.status).toBe(404);
    expect((await corpo(nulo)).error).toEqual({ code: "not_found", message: "Raio-X não encontrado" });
    expect(dubleDe("acaoVer")).toHaveBeenCalledWith(estado.cliente, ID);

    dubleDe("acaoVer").mockClear();
    const ruim = await GET_DETALHE(pedido("GET", "/api/v1/admin/raio-x/nao-e-uuid"), params({ id: "nao-e-uuid" }));
    expect(ruim.status).toBe(404);
    expect(dubleDe("acaoVer")).not.toHaveBeenCalled();
  });

  for (const [rotulo, busca] of [
    ["sem organization_id", "periodo_dias=30"],
    ["organization_id que não é uuid", "organization_id=nao-e-uuid&periodo_dias=30"],
    ["periodo_dias 45 (fora de PERIODOS_EM_DIAS)", `organization_id=${ORG_ID}&periodo_dias=45`],
  ] as const) {
    it(`a conta ${rotulo} dá 400 "Escolha a empresa e o período.", sem ler`, async () => {
      const res = await GET_CONTA(pedido("GET", `/api/v1/admin/raio-x/conta?${busca}`));
      expect(res.status).toBe(400);
      expect((await corpo(res)).error).toEqual({ code: "validation_failed", message: "Escolha a empresa e o período." });
      expect(conta.contaParaORaioX).not.toHaveBeenCalled();
    });
  }

  it("conta nula dá 404 \"Empresa não encontrada.\"", async () => {
    vi.mocked(conta.contaParaORaioX).mockResolvedValue(null);
    const res = await GET_CONTA(pedido("GET", `/api/v1/admin/raio-x/conta?organization_id=${ORG_ID}`));
    expect(res.status).toBe(404);
    expect((await corpo(res)).error).toEqual({ code: "not_found", message: "Empresa não encontrada." });
  });

  it("a conta: o período padrão é 60, os números chegam como lista e a resposta não fica em cache", async () => {
    vi.mocked(conta.contaParaORaioX).mockResolvedValue({ ativa: true } as never);
    const n1 = "00000000-0000-4000-8000-0000000a7485";
    const n2 = "00000000-0000-4000-8000-0000000a7486";
    const res = await GET_CONTA(pedido("GET", `/api/v1/admin/raio-x/conta?organization_id=${ORG_ID}&numeros=${n1},${n2}`));
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(conta.contaParaORaioX).toHaveBeenCalledWith(estado.cliente, ORG_ID, 60, expect.any(Date), [n1, n2]);
  });
});

// ─── As públicas: o andamento e o QR ───────────────────────────────────────────

function raioX(extra: Partial<LinhaDoRaioX> = {}): LinhaDoRaioX {
  return {
    id: ID,
    fonte: "conexao",
    primeira_conversa_em: null,
    empresa: EMPRESA,
    segmento: "academia",
    whatsapp: WHATSAPP,
    responsavel_nome: "Responsável Fictício",
    responsavel_contato: "5531900000003",
    quem_atende: "humano",
    periodo_dias: 30,
    tipo: "unico",
    abre: "08:00:00",
    fecha: "18:00:00",
    sabado_ate: null,
    domingo_ate: null,
    organization_id: null,
    teto_centavos: 7300,
    situacao: "aguardando",
    conexao_versao: 1,
    conexao_expira_em: EXPIRA_EM,
    sessao: null,
    conectado_em: null,
    numero_conectado: null,
    ciclo: 0,
    periodo_inicio: null,
    periodo_fim: null,
    competencia: null,
    leitura: {},
    leitura_concluida_em: null,
    analise: { custo_centavos: 1234 },
    trava_ate: null,
    ultimo_relatorio_em: null,
    desconectar_em: null,
    desconectado_em: null,
    apagar_conversas_em: null,
    conversas_apagadas_em: null,
    encerrado_em: null,
    criado_por: ATOR,
    criado_via: "tela",
    created_at: "2026-12-09T12:00:00.000Z",
    updated_at: "2026-12-09T12:00:00.000Z",
    origem: "time",
    ...extra,
  };
}

const CODIGO = "ABCD2345";

describe.each([
  { nome: "andamento", chamar: (codigo = CODIGO) => ANDAMENTO(pedido("GET", `/api/v1/publico/raio-x/${codigo}`), params({ codigo })) },
  { nome: "QR", chamar: (codigo = CODIGO) => QR(pedido("GET", `/api/v1/publico/raio-x/${codigo}/qr`), params({ codigo })) },
])("públicas: $nome", (caso) => {
  it("⭐ o teto estourado dá 429 com Retry-After: 600, e o banco nem é lido", async () => {
    estado.tetoEstourado = true;
    const res = await caso.chamar();
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("600");
    expect((await corpo(res)).error?.code).toBe("rate_limited");
    expect(estado.pedidosAoTeto).toEqual([[ROTULO_DO_LIMITE_DO_ANDAMENTO, null, LIMITE_DO_ANDAMENTO]]);
    expect(estado.chamadas.admin).toBe(0);
    expect(banco.raioXPeloCodigo).not.toHaveBeenCalled();
  });

  it("código que raioXPeloCodigo não acha (ruim, inexistente ou encerrado) dá 404 igual", async () => {
    vi.mocked(banco.raioXPeloCodigo).mockResolvedValue(null);
    const res = await caso.chamar("codigo-ruim");
    expect(res.status).toBe(404);
    expect((await corpo(res)).error).toEqual({ code: "not_found", message: "Link inválido ou encerrado." });
    expect(banco.raioXPeloCodigo).toHaveBeenCalledWith(estado.cliente, "codigo-ruim");
    expect(estado.pedidosAoTeto).toHaveLength(1);
  });
});

describe("públicas: o andamento", () => {
  const chamar = () => ANDAMENTO(pedido("GET", `/api/v1/publico/raio-x/${CODIGO}`), params({ codigo: CODIGO }));

  it("⭐ na etapa do termo, o termo vai null (ele só vai na carga da página), e a resposta é no-store", async () => {
    vi.mocked(banco.raioXPeloCodigo).mockResolvedValue(raioX({ situacao: "aguardando" }));
    vi.mocked(banco.podeConectar).mockReturnValue(true);
    const res = await chamar();
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    const data = (await corpo(res)).data!;
    expect(data.etapa).toBe("termo");
    expect(data.termo).toBeNull();
    expect(data.empresa).toBe(EMPRESA);
  });

  it("nunca leva custo, teto nem o contato do responsável", async () => {
    vi.mocked(banco.raioXPeloCodigo).mockResolvedValue(raioX({ situacao: "lendo", leitura: { fase: "lendo", conversas_lidas: 12 } }));
    vi.mocked(banco.podeConectar).mockReturnValue(false);
    const res = await chamar();
    const texto = JSON.stringify((await corpo(res)).data);
    expect(texto).not.toMatch(/custo|teto|7300|1234/);
    expect(texto).not.toContain("5531900000003");
    expect(texto).not.toContain("Responsável Fictício");
  });

  it("na conexão, lerNumerosDoRaioX não é chamado", async () => {
    vi.mocked(banco.raioXPeloCodigo).mockResolvedValue(raioX({ fonte: "conexao", situacao: "lendo" }));
    vi.mocked(banco.podeConectar).mockReturnValue(false);
    const res = await chamar();
    expect(res.status).toBe(200);
    expect(banco.lerNumerosDoRaioX).not.toHaveBeenCalled();
    expect((await corpo(res)).data!.numeros).toEqual([]);
  });

  it("na fonte conversas_da_mia, leva os rótulos dos números (e o termo continua null)", async () => {
    vi.mocked(banco.raioXPeloCodigo).mockResolvedValue(
      raioX({ fonte: "conversas_da_mia", situacao: "aguardando", periodo_inicio: "2026-10-10T03:00:00.000Z", periodo_fim: "2026-12-09T03:00:00.000Z" }),
    );
    vi.mocked(banco.podeConectar).mockReturnValue(true);
    vi.mocked(banco.lerNumerosDoRaioX).mockResolvedValue([
      { channelSessionId: null, rotulo: "Recepção", telefone: "5531900000002", oficial: true },
      { channelSessionId: null, rotulo: "Vendas", telefone: null, oficial: false },
    ] as never);
    const res = await chamar();
    expect(res.status).toBe(200);
    expect(banco.lerNumerosDoRaioX).toHaveBeenCalledWith(estado.cliente, ID);
    const data = (await corpo(res)).data!;
    expect(data.numeros).toEqual(["Recepção", "Vendas"]);
    expect(data.etapa).toBe("termo");
    expect(data.termo).toBeNull();
  });
});

describe("públicas: o QR", () => {
  const chamar = () => QR(pedido("GET", `/api/v1/publico/raio-x/${CODIGO}/qr`), params({ codigo: CODIGO }));
  const SESSAO = "raio-x-ficticio";
  const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const conectando = (extra: Partial<LinhaDoRaioX> = {}) => raioX({ situacao: "conectando", sessao: SESSAO, ...extra });

  function leitorDuble(qr: Buffer | null = PNG, estadoDoAparelho = "esperando_pareamento") {
    const leitor = {
      preparar: vi.fn(async () => ({ estado: estadoDoAparelho })),
      qr: vi.fn(async () => qr),
    };
    estado.leitor = leitor;
    return leitor;
  }

  for (const [rotulo, linha, pode] of [
    ["⭐ sem aceite (podeConectar falso)", () => conectando(), false],
    ["em outra situação (lendo)", () => conectando({ situacao: "lendo" }), true],
    ["sem sessão", () => conectando({ sessao: null }), true],
  ] as const) {
    it(`${rotulo}: 409 "Leia e aceite a autorização antes de conectar.", e o leitor não é chamado`, async () => {
      vi.mocked(banco.raioXPeloCodigo).mockResolvedValue(linha());
      vi.mocked(banco.podeConectar).mockReturnValue(pode);
      const leitor = leitorDuble();
      const res = await chamar();
      expect(res.status).toBe(409);
      expect((await corpo(res)).error).toEqual({ code: "conflict", message: "Leia e aceite a autorização antes de conectar." });
      expect(leitor.preparar).not.toHaveBeenCalled();
      expect(leitor.qr).not.toHaveBeenCalled();
    });
  }

  it("sem leitor configurado, 503", async () => {
    vi.mocked(banco.raioXPeloCodigo).mockResolvedValue(conectando());
    vi.mocked(banco.podeConectar).mockReturnValue(true);
    estado.leitor = null;
    const res = await chamar();
    expect(res.status).toBe(503);
    expect((await corpo(res)).error?.code).toBe("upstream_unavailable");
  });

  it("QR nulo dá 409 not_ready, com a etapa do aparelho em details.estado", async () => {
    vi.mocked(banco.raioXPeloCodigo).mockResolvedValue(conectando());
    vi.mocked(banco.podeConectar).mockReturnValue(true);
    leitorDuble(null, "iniciando");
    const res = await chamar();
    expect(res.status).toBe(409);
    expect((await corpo(res)).error).toEqual({ code: "not_ready", message: "O QR ainda não está pronto.", details: { estado: "iniciando" } });
  });

  it("⭐ ok: image/png, no-store, os bytes do leitor, a sessão do raio-X", async () => {
    vi.mocked(banco.raioXPeloCodigo).mockResolvedValue(conectando());
    vi.mocked(banco.podeConectar).mockReturnValue(true);
    const leitor = leitorDuble();
    const res = await chamar();
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("image/png");
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(res.headers.get("X-Request-Id")).toBeTruthy();
    expect(Buffer.from(await res.arrayBuffer())).toEqual(PNG);
    expect(leitor.preparar).toHaveBeenCalledWith(SESSAO);
    expect(leitor.qr).toHaveBeenCalledWith(SESSAO);
  });

  it("leitor que lança dá 502", async () => {
    vi.mocked(banco.raioXPeloCodigo).mockResolvedValue(conectando());
    vi.mocked(banco.podeConectar).mockReturnValue(true);
    const leitor = leitorDuble();
    leitor.qr.mockRejectedValue(new Error("leitor fora"));
    const res = await chamar();
    expect(res.status).toBe(502);
    expect((await corpo(res)).error).toEqual({ code: "upstream_unavailable", message: "A conexão não respondeu. Tente de novo." });
  });
});

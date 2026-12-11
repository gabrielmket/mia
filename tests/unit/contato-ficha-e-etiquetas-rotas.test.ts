/**
 * FORK MIA (MIA-728, D9) — a FICHA CONECTADA e as ETIQUETAS do contato pela rota.
 *
 *   GET /api/v1/contacts/[id]/ficha  empresa, negócios, conversas, agenda e compras
 *                                    (abre em toda ficha de contato: `hooks/cartoes/useFichas.ts`)
 *   GET /api/v1/contacts/tags        as etiquetas que os contatos têm, com quantos em cada
 *                                    (o seletor do disparador: `hooks/useContactTags.ts`)
 *
 * A montagem da ficha já tem teste na lib (`lib/cartoes/fichas-servidor.test.ts`),
 * e `fn_contact_tags` mora no banco. Aqui a lib e o cliente são de mentira, e o
 * teste prova só o que a PORTA segura:
 *
 *  - a empresa vem da sessão (`requireRole`), nunca da URL;
 *  - as duas usam o cliente da SESSÃO, então a RLS vale;
 *  - nas etiquetas, erro é 500 e NUNCA lista vazia: `[]` numa falha diria "esta
 *    empresa não tem etiqueta", o silêncio que a rota existe para matar;
 *  - `quantos` chega do banco como texto (`bigint`) e sai número.
 *
 * Sem rede e sem banco.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireRole: vi.fn(),
  rpc: vi.fn(),
  createClient: vi.fn(),
  montarFichaDoContato: vi.fn(),
}));

vi.mock("@/lib/auth/require-role", () => ({ requireRole: mocks.requireRole }));
vi.mock("@/lib/supabase/server", () => ({ createClient: mocks.createClient }));
vi.mock("@/lib/cartoes/fichas-servidor", () => ({ montarFichaDoContato: mocks.montarFichaDoContato }));

import { GET as lerFicha } from "@/app/api/v1/contacts/[id]/ficha/route";
import { GET as lerEtiquetas } from "@/app/api/v1/contacts/tags/route";
import { traduzir } from "@/lib/i18n/dicionario";

// ── dados fictícios ──────────────────────────────────────────────────────────

const ORG = "a1a1a1a1-0000-4000-8000-000000000001";
const USUARIO = "c3c3c3c3-0000-4000-8000-000000000003";
const CONTATO = "d4d4d4d4-0000-4000-8000-000000000004";

/** O cliente da sessão: o teste confere que é ele que chega à lib e ao rpc. */
const CLIENTE_DA_SESSAO = { quem: "sessao", rpc: mocks.rpc };

const FICHA = {
  contato_id: CONTATO,
  empresa: { id: "e5e5e5e5-0000-4000-8000-000000000005", nome: "Academia Alfa", cargo: "Recepção" },
  negocios: [],
  conversas: [],
  agenda: [],
  compras: { dele: [], da_empresa_cents: 0 },
};

function entrar(idioma: "pt-BR" | "es" = "pt-BR") {
  mocks.requireRole.mockResolvedValue({
    ok: true,
    user: { id: USUARIO, idioma },
    org: { orgId: ORG, role: "viewer" },
  });
}

function recusarPapel(): Response {
  const recusa = new Response(JSON.stringify({ error: { code: "forbidden_tenant" } }), { status: 403 });
  mocks.requireRole.mockResolvedValue({ ok: false, response: recusa });
  return recusa;
}

const comId = (id: string) => ({ params: Promise.resolve({ id }) });
const pedidoDaFicha = (id: string) => new NextRequest(`http://localhost/api/v1/contacts/${id}/ficha`);

interface Corpo {
  data?: Record<string, unknown>;
  error?: { code: string; message: string };
}

async function corpoDe(r: Response): Promise<Corpo> {
  return (await r.json()) as Corpo;
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.createClient.mockResolvedValue(CLIENTE_DA_SESSAO);
  entrar();
});

// ── GET /contacts/[id]/ficha ─────────────────────────────────────────────────

describe("GET /api/v1/contacts/[id]/ficha", () => {
  it("pede `viewer` em contacts, e a recusa volta como está sem chamar a lib", async () => {
    const recusa = recusarPapel();
    const r = await lerFicha(pedidoDaFicha(CONTATO), comId(CONTATO));
    expect(r).toBe(recusa);
    expect(mocks.requireRole).toHaveBeenCalledWith("viewer", expect.objectContaining({ resource: "contacts" }));
    expect(mocks.montarFichaDoContato).not.toHaveBeenCalled();
  });

  it("a lib recebe o cliente da SESSÃO, a empresa da sessão e o id da URL", async () => {
    mocks.montarFichaDoContato.mockResolvedValue(FICHA);
    await lerFicha(pedidoDaFicha(CONTATO), comId(CONTATO));
    expect(mocks.montarFichaDoContato).toHaveBeenCalledTimes(1);
    expect(mocks.montarFichaDoContato).toHaveBeenCalledWith(CLIENTE_DA_SESSAO, ORG, CONTATO);
  });

  it("contato que a lib não acha (null) dá 404 \"Contato não encontrado.\"", async () => {
    mocks.montarFichaDoContato.mockResolvedValue(null);
    const r = await lerFicha(pedidoDaFicha(CONTATO), comId(CONTATO));
    expect(r.status).toBe(404);
    expect((await corpoDe(r)).error).toMatchObject({ code: "not_found", message: "Contato não encontrado." });
  });

  it("o 404 sai no idioma da sessão", async () => {
    entrar("es");
    mocks.montarFichaDoContato.mockResolvedValue(null);
    const r = await lerFicha(pedidoDaFicha(CONTATO), comId(CONTATO));
    expect(r.status).toBe(404);
    const mensagem = (await corpoDe(r)).error?.message;
    expect(mensagem).toBe(traduzir("Contato não encontrado.", "es"));
    expect(mensagem).not.toBe("Contato não encontrado.");
  });

  it("ok devolve a ficha", async () => {
    mocks.montarFichaDoContato.mockResolvedValue(FICHA);
    const r = await lerFicha(pedidoDaFicha(CONTATO), comId(CONTATO));
    expect(r.status).toBe(200);
    expect((await corpoDe(r)).data).toEqual(FICHA);
  });

  it("a lib que lança dá 500 internal_error", async () => {
    mocks.montarFichaDoContato.mockRejectedValue(new Error("ficha: conexão caiu"));
    const r = await lerFicha(pedidoDaFicha(CONTATO), comId(CONTATO));
    expect(r.status).toBe(500);
    expect((await corpoDe(r)).error?.code).toBe("internal_error");
  });

  /**
   * Registro, sem mudar nada: a rota NÃO valida o id como uuid. Ele vai à lib
   * como veio, e o 404 sai porque `seguro` (em `fichas-servidor.ts`) engole o
   * erro do banco e a montagem devolve null. Se um dia a rota passar a validar
   * o id, este caso muda junto (e a lib deixa de ser chamada).
   */
  it("id que não é uuid vai à lib como veio, e o null dela dá 404", async () => {
    mocks.montarFichaDoContato.mockResolvedValue(null);
    const r = await lerFicha(pedidoDaFicha("nao-e-um-uuid"), comId("nao-e-um-uuid"));
    expect(mocks.montarFichaDoContato).toHaveBeenCalledWith(CLIENTE_DA_SESSAO, ORG, "nao-e-um-uuid");
    expect(r.status).toBe(404);
  });
});

// ── GET /contacts/tags ───────────────────────────────────────────────────────

describe("GET /api/v1/contacts/tags", () => {
  it("pede `viewer` em contacts, e a recusa volta como está sem chamar o banco", async () => {
    const recusa = recusarPapel();
    const r = await lerEtiquetas();
    expect(r).toBe(recusa);
    expect(mocks.requireRole).toHaveBeenCalledWith("viewer", expect.objectContaining({ resource: "contacts" }));
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("chama `fn_contact_tags` pelo cliente da sessão, só com a empresa da sessão", async () => {
    mocks.rpc.mockResolvedValue({ data: [], error: null });
    await lerEtiquetas();
    expect(mocks.createClient).toHaveBeenCalledTimes(1);
    expect(mocks.rpc).toHaveBeenCalledTimes(1);
    expect(mocks.rpc).toHaveBeenCalledWith("fn_contact_tags", { p_org: ORG });
    expect(Object.keys(mocks.rpc.mock.calls[0]![1] as object)).toEqual(["p_org"]);
  });

  it("`quantos` chega como texto (bigint) e sai número", async () => {
    mocks.rpc.mockResolvedValue({
      data: [
        { tag: "vip", quantos: "12" },
        { tag: "retorno", quantos: "3" },
      ],
      error: null,
    });
    const r = await lerEtiquetas();
    expect(r.status).toBe(200);
    expect((await corpoDe(r)).data).toEqual({
      tags: [
        { tag: "vip", quantos: 12 },
        { tag: "retorno", quantos: 3 },
      ],
    });
  });

  it("`data: null` sem erro dá `{ tags: [] }`", async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: null });
    const r = await lerEtiquetas();
    expect(r.status).toBe(200);
    expect((await corpoDe(r)).data).toEqual({ tags: [] });
  });

  it("erro do rpc dá 500 `query_failed`, e NUNCA lista vazia", async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { message: "permission denied for function fn_contact_tags" } });
    const r = await lerEtiquetas();
    expect(r.status).toBe(500);
    const corpo = (await r.json()) as Record<string, unknown> & Corpo;
    expect(corpo.error?.code).toBe("query_failed");
    expect(corpo).not.toHaveProperty("data");
    expect(JSON.stringify(corpo)).not.toContain("tags\":");
  });
});

// @vitest-environment node
/**
 * MODELOS DO WHATSAPP OFICIAL: CRIAR, EDITAR E EXCLUIR, PELA ROTA — dívida D10 (MIA-738).
 *
 *   POST   /api/v1/channels/templates/criar
 *   PATCH  /api/v1/channels/templates/[id]
 *   DELETE /api/v1/channels/templates/[id]
 *
 * As portas seguram coisas que ninguém provava: o bloqueio do modo suporte
 * antes de tudo, o papel `admin` (submeter fala em nome da marca na Meta), a
 * linha lida pela empresa da SESSÃO (nunca pelo id sozinho), o id da Meta
 * tirado da nossa linha e a exclusão por nome, que apaga todos os idiomas no
 * nosso banco como a Meta faz no dela. E a edição manda à Meta os componentes
 * que o modelo já tem: antes ela apagava o cabeçalho, o rodapé e os botões.
 *
 * Sem rede e sem banco. De `criar-template` e `editar-template` só as funções
 * que falam com a Meta são de mentira; as de montar componentes são as de
 * verdade. O banco é uma tabela em memória que aplica os filtros `.eq(...)` de
 * fato — tirar o filtro da empresa deixa a linha da outra empresa alcançável,
 * e o teste fica vermelho. Texto fictício, nenhum modelo da produção.
 *
 *     npx vitest run tests/unit/meta-modelos-rotas.test.ts
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const ALFA = "11111111-1111-4111-8111-111111111111";
const BETA = "22222222-2222-4222-8222-222222222222";
const ANA = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

type Linha = Record<string, unknown>;

const h = vi.hoisted(() => ({
  requireSupportWrite: vi.fn(),
  requireRole: vi.fn(),
  credenciaisDaOrg: vi.fn(),
  syncTemplates: vi.fn(),
  audit: vi.fn(),
  criarTemplate: vi.fn(),
  editarTemplate: vi.fn(),
  excluirTemplate: vi.fn(),
  tabela: [] as Array<Record<string, unknown>>,
  apagadas: [] as Array<Record<string, unknown>>,
  filtrosDoDelete: [] as Array<Array<[string, unknown]>>,
}));

/**
 * `meta_templates` em memória. `select(...).eq(...).eq(...).maybeSingle()` e
 * `delete().eq(...).eq(...)` (aguardado) aplicam os filtros de verdade.
 */
function clienteFalso() {
  return {
    from(tabela: string) {
      if (tabela !== "meta_templates") throw new Error(`tabela inesperada: ${tabela}`);
      const filtros: Array<[string, unknown]> = [];
      let apagar = false;
      const casa = (l: Linha) => filtros.every(([c, v]) => l[c] === v);
      const q = {
        select: () => q,
        delete: () => {
          apagar = true;
          return q;
        },
        eq: (coluna: string, valor: unknown) => {
          filtros.push([coluna, valor]);
          return q;
        },
        maybeSingle: async () => {
          const achadas = h.tabela.filter(casa);
          if (achadas.length > 1) return { data: null, error: { message: "mais de uma linha" } };
          return { data: achadas[0] ?? null, error: null };
        },
        then: (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) => {
          try {
            if (apagar) {
              h.filtrosDoDelete.push([...filtros]);
              h.apagadas.push(...h.tabela.filter(casa));
              h.tabela = h.tabela.filter((l) => !casa(l));
            }
            return Promise.resolve({ data: null, error: null }).then(resolve, reject);
          } catch (e) {
            return Promise.reject(e).then(resolve, reject);
          }
        },
      };
      return q;
    },
  };
}

vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: h.requireSupportWrite }));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: h.requireRole }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => clienteFalso() }));
vi.mock("@/lib/audit", () => ({ audit: h.audit, isServiceRoleConfigured: () => true }));
vi.mock("@/lib/channels/meta/credenciais-da-org", () => ({ credenciaisDaOrg: h.credenciaisDaOrg }));
vi.mock("@/lib/channels/meta/template-sync", () => ({ syncTemplates: h.syncTemplates }));
vi.mock("@/lib/channels/meta/criar-template", async (original) => ({
  ...(await original<typeof import("@/lib/channels/meta/criar-template")>()),
  criarTemplate: h.criarTemplate,
}));
vi.mock("@/lib/channels/meta/editar-template", async (original) => ({
  ...(await original<typeof import("@/lib/channels/meta/editar-template")>()),
  editarTemplate: h.editarTemplate,
  excluirTemplate: h.excluirTemplate,
}));

import { POST as criar } from "@/app/api/v1/channels/templates/criar/route";
import { DELETE as excluir, PATCH as editar } from "@/app/api/v1/channels/templates/[id]/route";

const CREDS = {
  wabaId: "waba-ficticia-456",
  phoneNumberId: "numero-ficticio-789",
  token: "token-ficticio-de-teste",
  graphVersion: "vTESTE",
};

const CABECALHO = { type: "HEADER", format: "TEXT", text: "Academia Alfa" };
const BOTOES = {
  type: "BUTTONS",
  buttons: [
    { type: "QUICK_REPLY", text: "Quero participar" },
    { type: "QUICK_REPLY", text: "Parar promoções" },
  ],
};

const MODELO_ALFA = "33333333-3333-4333-8333-333333333333";
const MODELO_ALFA_ES = "44444444-4444-4444-8444-444444444444";
const MODELO_ALFA_SEM_ID = "55555555-5555-4555-8555-555555555555";
const MODELO_BETA = "66666666-6666-4666-8666-666666666666";

function linhas(): Linha[] {
  return [
    {
      id: MODELO_ALFA,
      organization_id: ALFA,
      name: "lista_de_outubro",
      language: "pt_BR",
      category: "MARKETING",
      status: "APPROVED",
      meta_template_id: "meta-id-alfa-pt",
      components: [CABECALHO, { type: "BODY", text: "A Lista de Outubro abriu." }, BOTOES],
    },
    {
      id: MODELO_ALFA_ES,
      organization_id: ALFA,
      name: "lista_de_outubro",
      language: "es",
      category: "MARKETING",
      status: "APPROVED",
      meta_template_id: "meta-id-alfa-es",
      components: [{ type: "BODY", text: "La Lista de Octubre abrió." }],
    },
    {
      id: MODELO_ALFA_SEM_ID,
      organization_id: ALFA,
      name: "aviso_antigo",
      language: "pt_BR",
      category: "UTILITY",
      status: "APPROVED",
      meta_template_id: null,
      components: [{ type: "BODY", text: "Aviso." }],
    },
    {
      id: MODELO_BETA,
      organization_id: BETA,
      name: "lista_de_outubro",
      language: "pt_BR",
      category: "MARKETING",
      status: "APPROVED",
      meta_template_id: "meta-id-beta",
      components: [{ type: "BODY", text: "Academia Beta." }],
    },
  ];
}

function pedido(metodo: string, corpo?: unknown): NextRequest {
  const init: { method: string; headers?: Record<string, string>; body?: string } = { method: metodo };
  if (corpo !== undefined) {
    init.headers = { "content-type": "application/json" };
    init.body = typeof corpo === "string" ? corpo : JSON.stringify(corpo);
  }
  return new NextRequest("http://localhost/api/v1/channels/templates", init);
}
const comId = (id: string) => ({ params: Promise.resolve({ id }) });

async function corpoDe(r: Response) {
  return (await r.json()) as {
    data?: Record<string, unknown>;
    error?: { code: string; message?: string };
  };
}

const ordem: string[] = [];

beforeEach(() => {
  vi.clearAllMocks();
  ordem.length = 0;
  h.tabela = linhas();
  h.apagadas = [];
  h.filtrosDoDelete = [];
  h.requireSupportWrite.mockImplementation(async () => {
    ordem.push("suporte");
    return null;
  });
  h.requireRole.mockImplementation(async () => {
    ordem.push("papel");
    return { ok: true, user: { id: ANA }, org: { orgId: ALFA, role: "admin" } };
  });
  h.credenciaisDaOrg.mockResolvedValue(CREDS);
  h.syncTemplates.mockResolvedValue({});
  h.audit.mockResolvedValue(undefined);
  h.criarTemplate.mockResolvedValue({ criado: true, id: "meta-id-novo", status: "PENDING", category: "MARKETING" });
  h.editarTemplate.mockResolvedValue({ ok: true });
  h.excluirTemplate.mockResolvedValue({ ok: true });
});

/** As duas guardas, na ordem: suporte antes do papel, e o papel é `admin`. */
function guardas(nome: string, chamar: () => Promise<Response>) {
  describe(`${nome}: guardas`, () => {
    it("o bloqueio do modo suporte volta como está, e requireRole nem é chamado", async () => {
      const recusa = new Response(JSON.stringify({ error: { code: "support_read_only" } }), { status: 403 });
      h.requireSupportWrite.mockResolvedValueOnce(recusa);
      const r = await chamar();
      expect(r).toBe(recusa);
      expect(h.requireRole).not.toHaveBeenCalled();
      expect(h.criarTemplate).not.toHaveBeenCalled();
      expect(h.editarTemplate).not.toHaveBeenCalled();
      expect(h.excluirTemplate).not.toHaveBeenCalled();
    });

    it('pede requireRole("admin", { resource: "channels_templates" }), depois do suporte', async () => {
      await chamar();
      expect(ordem.slice(0, 2)).toEqual(["suporte", "papel"]);
      expect(h.requireRole).toHaveBeenCalledWith(
        "admin",
        expect.objectContaining({ resource: "channels_templates" }),
      );
    });

    it("sem o papel, devolve a recusa do requireRole e não fala com a Meta", async () => {
      const recusa = new Response(null, { status: 403 });
      h.requireRole.mockResolvedValueOnce({ ok: false, response: recusa });
      expect(await chamar()).toBe(recusa);
      expect(h.criarTemplate).not.toHaveBeenCalled();
      expect(h.editarTemplate).not.toHaveBeenCalled();
      expect(h.excluirTemplate).not.toHaveBeenCalled();
    });
  });
}

// ─────────────────────────────── CRIAR ───────────────────────────────

const CRIACAO = {
  name: "lista_de_outubro",
  category: "MARKETING",
  body: "A Lista de Outubro abriu.",
};

guardas("criar", () => criar(pedido("POST", CRIACAO)));

describe("criar", () => {
  it('corpo que não é JSON dá 422 "Corpo inválido."', async () => {
    const r = await criar(pedido("POST", "{não é json"));
    expect(r.status).toBe(422);
    expect((await corpoDe(r)).error).toMatchObject({ code: "validation_failed", message: "Corpo inválido." });
    expect(h.criarTemplate).not.toHaveBeenCalled();
  });

  it.each([
    ["categoria fora da lista", { ...CRIACAO, category: "PROMOCAO" }],
    ["4 botões", { ...CRIACAO, botoes: ["a", "b", "c", "d"] }],
  ])('%s dá 422 "Template inválido."', async (_n, corpo) => {
    const r = await criar(pedido("POST", corpo));
    expect(r.status).toBe(422);
    expect((await corpoDe(r)).error).toMatchObject({ code: "validation_failed", message: "Template inválido." });
    expect(h.criarTemplate).not.toHaveBeenCalled();
  });

  it('sem canal oficial dá 400 "Nenhum canal oficial conectado."', async () => {
    h.credenciaisDaOrg.mockResolvedValueOnce(null);
    const r = await criar(pedido("POST", CRIACAO));
    expect(r.status).toBe(400);
    expect((await corpoDe(r)).error?.message).toBe("Nenhum canal oficial conectado.");
    expect(h.credenciaisDaOrg).toHaveBeenCalledWith(ALFA);
    expect(h.criarTemplate).not.toHaveBeenCalled();
  });

  // D22: o banco que não responde é erro de banco, e não "Nenhum canal oficial conectado.".
  it("a leitura do canal falha dá 500 db_error, não fala com a Meta e não audita", async () => {
    h.credenciaisDaOrg.mockRejectedValueOnce(new Error("não consegui ler o canal oficial da organização: caiu"));
    const r = await criar(pedido("POST", CRIACAO));
    expect(r.status).toBe(500);
    expect((await corpoDe(r)).error?.code).toBe("db_error");
    expect(h.criarTemplate).not.toHaveBeenCalled();
    expect(h.audit).not.toHaveBeenCalled();
  });

  it("header_midia chega a criarTemplate como headerMidia, junto das credenciais", async () => {
    const header_midia = { formato: "IMAGE", handle: "handle-ficticio" };
    await criar(pedido("POST", { ...CRIACAO, header_midia }));
    const arg = h.criarTemplate.mock.calls[0]![0] as Record<string, unknown>;
    expect(arg).toMatchObject({ ...CREDS, headerMidia: header_midia, name: CRIACAO.name });
    expect(arg).not.toHaveProperty("header_midia");
  });

  it("sem language, vai pt_BR", async () => {
    await criar(pedido("POST", CRIACAO));
    expect(h.criarTemplate.mock.calls[0]![0]).toMatchObject({ language: "pt_BR" });
  });

  it.each([
    ["nome_invalido", 422],
    ["exemplos_faltando", 422],
    ["api_error", 502],
  ])("recusa %s dá %i", async (motivo, status) => {
    h.criarTemplate.mockResolvedValueOnce({ criado: false, motivo, detalhe: "detalhe fictício" });
    const r = await criar(pedido("POST", CRIACAO));
    expect(r.status).toBe(status);
    expect((await corpoDe(r)).error?.message).toBe("detalhe fictício");
    expect(h.audit).not.toHaveBeenCalled();
  });

  it("ok audita channels.template_criado na empresa da sessão e sincroniza com as credenciais", async () => {
    const r = await criar(pedido("POST", CRIACAO));
    expect(r.status).toBe(200);
    expect(h.audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "channels.template_criado",
        organizationId: ALFA,
        actorUserId: ANA,
        metadata: { name: CRIACAO.name, language: "pt_BR", status: "PENDING" },
      }),
    );
    expect(h.syncTemplates).toHaveBeenCalledWith({
      organizationId: ALFA,
      wabaId: CREDS.wabaId,
      token: CREDS.token,
      graphVersion: CREDS.graphVersion,
    });
  });

  it("syncTemplates que lança ainda devolve 200 com { id, status, category }", async () => {
    h.syncTemplates.mockRejectedValueOnce(new Error("rede fora"));
    const r = await criar(pedido("POST", CRIACAO));
    expect(r.status).toBe(200);
    expect((await corpoDe(r)).data).toEqual({ id: "meta-id-novo", status: "PENDING", category: "MARKETING" });
  });
});

// ─────────────────────────────── EDITAR ───────────────────────────────

const EDICAO = { body: "A Lista de Outubro abriu hoje." };

guardas("editar", () => editar(pedido("PATCH", EDICAO), comId(MODELO_ALFA)));

describe("editar", () => {
  it.each([
    ["corpo que não é JSON", "{não é json"],
    ["corpo sem body", { footer: "Até logo" }],
    ["body vazio", { body: "   " }],
  ])('%s dá 422 "Template inválido."', async (_n, corpo) => {
    const r = await editar(pedido("PATCH", corpo), comId(MODELO_ALFA));
    expect(r.status).toBe(422);
    expect((await corpoDe(r)).error).toMatchObject({ code: "validation_failed", message: "Template inválido." });
    expect(h.editarTemplate).not.toHaveBeenCalled();
  });

  it("a leitura é pela empresa da SESSÃO: o modelo da outra empresa dá 404, e a Meta não é chamada", async () => {
    const r = await editar(pedido("PATCH", EDICAO), comId(MODELO_BETA));
    expect(r.status).toBe(404);
    expect((await corpoDe(r)).error?.message).toBe("Template não encontrado.");
    expect(h.editarTemplate).not.toHaveBeenCalled();
    expect(h.audit).not.toHaveBeenCalled();
  });

  it("id que não existe dá 404", async () => {
    const r = await editar(pedido("PATCH", EDICAO), comId("77777777-7777-4777-8777-777777777777"));
    expect(r.status).toBe(404);
  });

  it("sem meta_template_id dá 409 com a frase de sincronizar", async () => {
    const r = await editar(pedido("PATCH", EDICAO), comId(MODELO_ALFA_SEM_ID));
    expect(r.status).toBe(409);
    expect((await corpoDe(r)).error?.message).toBe(
      "Sincronize os templates uma vez antes de editar — este ainda não tem o identificador da Meta.",
    );
    expect(h.editarTemplate).not.toHaveBeenCalled();
  });

  it("sem canal dá 400", async () => {
    h.credenciaisDaOrg.mockResolvedValueOnce(null);
    const r = await editar(pedido("PATCH", EDICAO), comId(MODELO_ALFA));
    expect(r.status).toBe(400);
    expect(h.credenciaisDaOrg).toHaveBeenCalledWith(ALFA);
    expect(h.editarTemplate).not.toHaveBeenCalled();
  });

  it("a leitura do canal falha dá 500 db_error, não fala com a Meta e não audita", async () => {
    h.credenciaisDaOrg.mockRejectedValueOnce(new Error("não consegui ler o canal oficial da organização: caiu"));
    const r = await editar(pedido("PATCH", EDICAO), comId(MODELO_ALFA));
    expect(r.status).toBe(500);
    expect((await corpoDe(r)).error?.code).toBe("db_error");
    expect(h.editarTemplate).not.toHaveBeenCalled();
    expect(h.audit).not.toHaveBeenCalled();
  });

  it("editarTemplate recebe o meta_template_id, nunca o nosso id", async () => {
    await editar(pedido("PATCH", EDICAO), comId(MODELO_ALFA));
    const arg = h.editarTemplate.mock.calls[0]![0] as Record<string, unknown>;
    expect(arg).toMatchObject({ templateId: "meta-id-alfa-pt", token: CREDS.token, graphVersion: CREDS.graphVersion });
    expect(JSON.stringify(arg)).not.toContain(MODELO_ALFA);
  });

  it("num modelo com cabeçalho e botões, os components mandados mantêm os dois", async () => {
    await editar(pedido("PATCH", EDICAO), comId(MODELO_ALFA));
    const { components } = h.editarTemplate.mock.calls[0]![0] as { components: unknown[] };
    expect(components).toEqual([CABECALHO, { type: "BODY", text: EDICAO.body }, BOTOES]);
  });

  it("header_texto em cabeçalho de mídia dá 422 e não fala com a Meta", async () => {
    h.tabela[0]!.components = [
      { type: "HEADER", format: "IMAGE", example: { header_handle: ["handle-ficticio"] } },
      { type: "BODY", text: "Texto." },
    ];
    const r = await editar(pedido("PATCH", { ...EDICAO, header_texto: "Academia Alfa" }), comId(MODELO_ALFA));
    expect(r.status).toBe(422);
    expect((await corpoDe(r)).error?.message).toBe("Template inválido.");
    expect(h.editarTemplate).not.toHaveBeenCalled();
  });

  it("falha da Meta dá 502 upstream_error, com a frase dela, e não audita", async () => {
    h.editarTemplate.mockResolvedValueOnce({ ok: false, motivo: "api_error", detalhe: "frase fictícia da Meta" });
    const r = await editar(pedido("PATCH", EDICAO), comId(MODELO_ALFA));
    expect(r.status).toBe(502);
    expect((await corpoDe(r)).error).toMatchObject({ code: "upstream_error", message: "frase fictícia da Meta" });
    expect(h.audit).not.toHaveBeenCalled();
  });

  it("ok audita channels.template_editado na empresa da sessão", async () => {
    const r = await editar(pedido("PATCH", EDICAO), comId(MODELO_ALFA));
    expect(r.status).toBe(200);
    expect(h.audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "channels.template_editado",
        organizationId: ALFA,
        actorUserId: ANA,
        metadata: { name: "lista_de_outubro", language: "pt_BR" },
      }),
    );
  });

  it.each([
    ["APPROVED", true],
    ["PENDING", false],
    ["REJECTED", false],
  ])("voltou_para_analise com status %s é %s, e o status local não muda", async (status, esperado) => {
    h.tabela[0]!.status = status;
    const r = await editar(pedido("PATCH", EDICAO), comId(MODELO_ALFA));
    expect((await corpoDe(r)).data).toEqual({ voltou_para_analise: esperado });
    expect(h.tabela[0]!.status).toBe(status);
  });
});

// ─────────────────────────────── EXCLUIR ───────────────────────────────

guardas("excluir", () => excluir(pedido("DELETE"), comId(MODELO_ALFA)));

describe("excluir", () => {
  it("404 sem a linha (inclusive a da outra empresa), e nada é apagado", async () => {
    const r = await excluir(pedido("DELETE"), comId(MODELO_BETA));
    expect(r.status).toBe(404);
    expect(h.excluirTemplate).not.toHaveBeenCalled();
    expect(h.apagadas).toEqual([]);
  });

  it("400 sem canal, e nada é apagado", async () => {
    h.credenciaisDaOrg.mockResolvedValueOnce(null);
    const r = await excluir(pedido("DELETE"), comId(MODELO_ALFA));
    expect(r.status).toBe(400);
    expect(h.excluirTemplate).not.toHaveBeenCalled();
    expect(h.apagadas).toEqual([]);
  });

  it("a leitura do canal falha dá 500 db_error, nada é apagado e nada é auditado", async () => {
    h.credenciaisDaOrg.mockRejectedValueOnce(new Error("não consegui ler o canal oficial da organização: caiu"));
    const r = await excluir(pedido("DELETE"), comId(MODELO_ALFA));
    expect(r.status).toBe(500);
    expect((await corpoDe(r)).error?.code).toBe("db_error");
    expect(h.excluirTemplate).not.toHaveBeenCalled();
    expect(h.apagadas).toEqual([]);
    expect(h.audit).not.toHaveBeenCalled();
  });

  it("excluirTemplate recebe o wabaId e o nome", async () => {
    await excluir(pedido("DELETE"), comId(MODELO_ALFA));
    expect(h.excluirTemplate).toHaveBeenCalledWith({
      wabaId: CREDS.wabaId,
      token: CREDS.token,
      graphVersion: CREDS.graphVersion,
      name: "lista_de_outubro",
    });
  });

  it("falha da Meta dá 502 e não apaga nada no nosso banco", async () => {
    h.excluirTemplate.mockResolvedValueOnce({ ok: false, motivo: "api_error", detalhe: "frase fictícia da Meta" });
    const r = await excluir(pedido("DELETE"), comId(MODELO_ALFA));
    expect(r.status).toBe(502);
    expect((await corpoDe(r)).error?.code).toBe("upstream_error");
    expect(h.apagadas).toEqual([]);
    expect(h.tabela).toHaveLength(4);
    expect(h.audit).not.toHaveBeenCalled();
  });

  it("ok apaga por empresa da sessão E nome (todos os idiomas), audita e devolve { name }", async () => {
    const r = await excluir(pedido("DELETE"), comId(MODELO_ALFA));
    expect(r.status).toBe(200);
    expect((await corpoDe(r)).data).toEqual({ name: "lista_de_outubro" });

    expect(h.filtrosDoDelete).toEqual([
      [
        ["organization_id", ALFA],
        ["name", "lista_de_outubro"],
      ],
    ]);
    // Os dois idiomas da Alfa saem; o modelo de mesmo nome da Beta fica.
    expect(h.apagadas.map((l) => l.id).sort()).toEqual([MODELO_ALFA, MODELO_ALFA_ES].sort());
    expect(h.tabela.map((l) => l.id)).toContain(MODELO_BETA);

    expect(h.audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "channels.template_excluido",
        organizationId: ALFA,
        actorUserId: ANA,
        metadata: { name: "lista_de_outubro" },
      }),
    );
  });
});

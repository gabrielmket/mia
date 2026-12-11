// @vitest-environment node
/**
 * A TELA "MÓDULOS" DO PAINEL DE PLATAFORMA — a porta de liberar e cancelar (D14).
 *
 * Liberar módulo é passo de toda implantação de cliente. O MCP
 * (`plataforma_liberar_modulo`) tem teste em vários arquivos; a rota da tela
 * (`app/api/v1/admin/modulos/route.ts`) não tinha nenhum. Aqui se prova o que ela
 * segura: a guarda de leitura no GET e a de escrita no POST e no DELETE, o
 * bloqueio do suporte antes da guarda, o módulo fora do catálogo recusado antes
 * de gravar, o id que não é uuid recusado sem ler o banco, e a trilha só do que
 * aconteceu (cancelar o que não estava liberado não audita).
 *
 * Sem rede e sem banco: as guardas, o suporte, o Supabase e a auditoria são
 * dublês; `falhaDaEscritaDePlatformAdmin` e o catálogo (`@/lib/modulos/vendaveis`)
 * são os de verdade.
 *
 *     npx vitest run tests/unit/admin-modulos-rota.test.ts
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type * as RequirePlatformAdmin from "@/lib/auth/requirePlatformAdmin";

type Resultado = { data: unknown; error: unknown };
type Consulta = { tabela: string; passos: Array<[string, ...unknown[]]> };

const { USUARIO } = vi.hoisted(() => ({ USUARIO: "dddddddd-0000-4000-8000-00000000000d" }));

const estado = vi.hoisted(() => ({
  /** Qual guarda a rota chamou, na ordem. */
  guardas: [] as Array<"leitura" | "escrita">,
  /** O que cada guarda lança (null = deixa passar). */
  recusa: { leitura: null as unknown, escrita: null as unknown },
  /** O que `requireSupportWrite` devolve (null = sem bloqueio). */
  suporte: null as Response | null,
  suporteChamado: 0,
  /** Cada consulta ao Supabase, com a cadeia de métodos e argumentos. */
  consultas: [] as Array<{ tabela: string; passos: Array<[string, ...unknown[]]> }>,
  /** O que a consulta devolve, pelo tipo dela. */
  respostas: {
    select: { data: [], error: null } as { data: unknown; error: unknown },
    insert: { data: null, error: null } as { data: unknown; error: unknown },
    update: { data: [], error: null } as { data: unknown; error: unknown },
  },
}));

vi.mock("@/lib/auth/requirePlatformAdmin", async (importOriginal) => {
  const real = await importOriginal<typeof RequirePlatformAdmin>();
  const ctx = { user: { id: USUARIO }, platformAdmin: { scope: "full", mfa_required: false } };
  return {
    ...real,
    requirePlatformAdmin: vi.fn(async () => {
      estado.guardas.push("leitura");
      if (estado.recusa.leitura) throw estado.recusa.leitura;
      return ctx;
    }),
    requirePlatformAdminEscrita: vi.fn(async () => {
      estado.guardas.push("escrita");
      if (estado.recusa.escrita) throw estado.recusa.escrita;
      return ctx;
    }),
  };
});

vi.mock("@/lib/impersonate/support", () => ({
  requireSupportWrite: vi.fn(async () => {
    estado.suporteChamado += 1;
    return estado.suporte;
  }),
}));

vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));

/**
 * Um Supabase de mentira que grava cada passo da consulta e devolve a resposta
 * pelo tipo dela: a do `insert` no `.single()`, a do `update` e a do `select` no
 * `await` da cadeia.
 */
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from(tabela: string) {
      const consulta: Consulta = { tabela, passos: [] };
      estado.consultas.push(consulta);
      const tipo = (): keyof typeof estado.respostas => {
        const primeiro = consulta.passos[0]?.[0];
        return primeiro === "insert" ? "insert" : primeiro === "update" ? "update" : "select";
      };
      const q: Record<string, unknown> = {};
      for (const m of ["select", "eq", "is", "insert", "update"]) {
        q[m] = (...args: unknown[]) => {
          consulta.passos.push([m, ...args]);
          return q;
        };
      }
      q.single = async (): Promise<Resultado> => {
        consulta.passos.push(["single"]);
        return estado.respostas[tipo()];
      };
      q.then = (ok: (v: unknown) => unknown, erro: (e: unknown) => unknown) =>
        Promise.resolve(estado.respostas[tipo()]).then(ok, erro);
      return q;
    },
  }),
}));

import { audit } from "@/lib/audit";
import { EscritaDePlatformAdminNegada } from "@/lib/auth/requirePlatformAdmin";
import { MODULOS } from "@/lib/modulos/vendaveis";

import { DELETE, GET, POST } from "@/app/api/v1/admin/modulos/route";

/** Academia Alfa, a empresa fictícia. */
const ALFA = "aaaaaaaa-0000-4000-8000-00000000000a";
const LINHA = "bbbbbbbb-0000-4000-8000-00000000000b";
const URL_DA_ROTA = "http://x/api/v1/admin/modulos";
const DISPARADOR = MODULOS.find((m) => m.chave === "disparador")!;

const auditado = () => vi.mocked(audit).mock.calls.map(([e]) => e);
const consultasA = (tabela: string) => estado.consultas.filter((c) => c.tabela === tabela);
const corpo = async (res: Response) => (await res.json()) as { data?: Record<string, unknown>; error?: { code: string; message: string } };

function pedirGet(query: string) {
  return GET(new NextRequest(`${URL_DA_ROTA}${query}`));
}
function pedirPost(body: unknown, cru = false) {
  return POST(
    new NextRequest(URL_DA_ROTA, { method: "POST", body: cru ? (body as string) : JSON.stringify(body) }),
  );
}
function pedirDelete(query: string) {
  return DELETE(new NextRequest(`${URL_DA_ROTA}${query}`, { method: "DELETE" }));
}

beforeEach(() => {
  vi.mocked(audit).mockClear();
  estado.guardas.length = 0;
  estado.recusa = { leitura: null, escrita: null };
  estado.suporte = null;
  estado.suporteChamado = 0;
  estado.consultas.length = 0;
  estado.respostas = {
    select: { data: [], error: null },
    insert: { data: { id: LINHA, modulo: "disparador", granted_at: "2026-12-01T12:00:00.000Z" }, error: null },
    update: { data: [{ id: LINHA }], error: null },
  };
});

describe("GET: o catálogo com o estado de uma empresa", () => {
  it("usa a guarda de LEITURA, não a de escrita", async () => {
    const res = await pedirGet(`?organization_id=${ALFA}`);
    expect(res.status).toBe(200);
    expect(estado.guardas, "o acesso só de leitura deixaria de ver a tela").toEqual(["leitura"]);
  });

  it("o mfa_required da guarda chega como ele é, e o resto vira 403 forbidden", async () => {
    estado.recusa.leitura = new EscritaDePlatformAdminNegada("mfa_required");
    const mfa = await pedirGet(`?organization_id=${ALFA}`);
    expect(mfa.status).toBe(403);
    expect((await corpo(mfa)).error?.code).toBe("mfa_required");

    estado.recusa.leitura = new Error("NEXT_REDIRECT");
    const fora = await pedirGet(`?organization_id=${ALFA}`);
    expect(fora.status).toBe(403);
    expect((await corpo(fora)).error?.code).toBe("forbidden");
    expect(estado.consultas).toEqual([]);
  });

  it.each([
    ["sem organization_id", ""],
    ["com organization_id que não é uuid", "?organization_id=academia-alfa"],
  ])("%s dá 422, e o banco não é lido", async (_caso, query) => {
    const res = await pedirGet(query);
    expect(res.status, "o id ia ao Postgres, voltava 22P02 e virava 500").toBe(422);
    expect((await corpo(res)).error).toEqual({ code: "validation_failed", message: "organization_id é obrigatório." });
    expect(estado.consultas).toEqual([]);
  });

  it("lê mia_modulos_contratados da empresa pedida, só as linhas vivas", async () => {
    await pedirGet(`?organization_id=${ALFA}`);
    const [consulta] = consultasA("mia_modulos_contratados");
    expect(consulta?.passos).toEqual([
      ["select", "id, modulo, granted_at, revoked_at, note"],
      ["eq", "organization_id", ALFA],
      ["is", "revoked_at", null],
    ]);
  });

  it("devolve TODO o catálogo: o liberado com data e nota, os outros com liberado false e nulos", async () => {
    estado.respostas.select = {
      data: [
        { id: LINHA, modulo: "disparador", granted_at: "2026-12-01T12:00:00.000Z", revoked_at: null, note: "Academia Alfa, contrato anual" },
      ],
      error: null,
    };
    const res = await pedirGet(`?organization_id=${ALFA}`);
    const { data } = await corpo(res);
    expect(data?.organization_id).toBe(ALFA);
    expect(data?.modulos).toEqual(
      MODULOS.map((m) => ({
        chave: m.chave,
        rotulo: m.rotulo,
        descricao: m.descricao,
        liberado: m.chave === DISPARADOR.chave,
        granted_at: m.chave === DISPARADOR.chave ? "2026-12-01T12:00:00.000Z" : null,
        note: m.chave === DISPARADOR.chave ? "Academia Alfa, contrato anual" : null,
        telas: m.telas,
      })),
    );
    expect(MODULOS.length, "o catálogo tem mais de um módulo; o não liberado precisa aparecer").toBeGreaterThan(1);
  });

  it("erro do banco dá 500", async () => {
    estado.respostas.select = { data: null, error: { code: "XX000", message: "falhou" } };
    const res = await pedirGet(`?organization_id=${ALFA}`);
    expect(res.status).toBe(500);
    expect((await corpo(res)).error?.message).toBe("Falha ao ler os módulos.");
  });
});

describe("POST: liberar um módulo", () => {
  const pedido = { organization_id: ALFA, modulo: "disparador", note: "Academia Alfa, contrato anual" };

  it("o bloqueio do suporte volta como está, e a guarda nem é chamada", async () => {
    estado.suporte = new Response(JSON.stringify({ error: { code: "forbidden" } }), { status: 403 });
    const res = await pedirPost(pedido);
    expect(res).toBe(estado.suporte);
    expect(estado.guardas).toEqual([]);
    expect(estado.consultas).toEqual([]);
  });

  it("usa a guarda de ESCRITA", async () => {
    const res = await pedirPost(pedido);
    expect(res.status).toBe(200);
    expect(estado.guardas, "o acesso só de leitura liberaria módulo").toEqual(["escrita"]);
  });

  it.each(["forbidden_scope", "mfa_required"] as const)("a recusa %s da guarda de escrita vira 403 com o código dela, sem gravar", async (codigo) => {
    estado.recusa.escrita = new EscritaDePlatformAdminNegada(codigo);
    const res = await pedirPost(pedido);
    expect(res.status).toBe(403);
    expect((await corpo(res)).error?.code).toBe(codigo);
    expect(estado.consultas).toEqual([]);
    expect(auditado()).toEqual([]);
  });

  it("corpo que não é JSON dá 422 'Corpo inválido.'", async () => {
    const res = await pedirPost("{nao é json", true);
    expect(res.status).toBe(422);
    expect((await corpo(res)).error?.message).toBe("Corpo inválido.");
    expect(estado.consultas).toEqual([]);
  });

  it.each([
    ["id que não é uuid", { ...pedido, organization_id: "academia-alfa" }],
    ["módulo vazio", { ...pedido, modulo: "" }],
    ["nota com 201 letras", { ...pedido, note: "a".repeat(201) }],
  ])("%s dá 422 'Pedido inválido.'", async (_caso, body) => {
    const res = await pedirPost(body);
    expect(res.status).toBe(422);
    expect((await corpo(res)).error?.message).toBe("Pedido inválido.");
    expect(estado.consultas).toEqual([]);
  });

  it("módulo fora do catálogo dá 422 'Módulo desconhecido.', e nada é inserido", async () => {
    const res = await pedirPost({ ...pedido, modulo: "modulo_que_nao_existe" });
    expect(res.status).toBe(422);
    expect((await corpo(res)).error?.message).toBe("Módulo desconhecido.");
    expect(estado.consultas, "a liberação ficaria gravada, invisível em toda tela").toEqual([]);
  });

  it("insere com a empresa, o módulo, a nota e granted_by o usuário da guarda", async () => {
    await pedirPost(pedido);
    const [consulta] = consultasA("mia_modulos_contratados");
    expect(consulta?.passos).toEqual([
      ["insert", { organization_id: ALFA, modulo: "disparador", note: "Academia Alfa, contrato anual", granted_by: USUARIO }],
      ["select", "id, modulo, granted_at"],
      ["single"],
    ]);
  });

  it("o 23505 (já estava liberado) devolve ja_estava: true e não audita", async () => {
    estado.respostas.insert = { data: null, error: { code: "23505", message: "duplicate key" } };
    const res = await pedirPost(pedido);
    expect(res.status).toBe(200);
    expect((await corpo(res)).data).toEqual({ modulo: "disparador", ja_estava: true });
    expect(auditado()).toEqual([]);
  });

  it("outro erro do banco dá 500 e não audita", async () => {
    estado.respostas.insert = { data: null, error: { code: "XX000", message: "falhou" } };
    const res = await pedirPost(pedido);
    expect(res.status).toBe(500);
    expect((await corpo(res)).error?.message).toBe("Falha ao liberar o módulo.");
    expect(auditado()).toEqual([]);
  });

  it("liberou: audita platform_admin.modulo_liberado como platform admin, com o módulo e o id", async () => {
    const res = await pedirPost(pedido);
    expect((await corpo(res)).data).toEqual({ id: LINHA, modulo: "disparador", granted_at: "2026-12-01T12:00:00.000Z" });
    expect(auditado()).toEqual([
      expect.objectContaining({
        action: "platform_admin.modulo_liberado",
        actorUserId: USUARIO,
        actingAsPlatformAdmin: true,
        bypassedRls: true,
        organizationId: ALFA,
        metadata: { modulo: "disparador", id: LINHA },
      }),
    ]);
  });
});

describe("DELETE: cancelar um módulo", () => {
  const query = `?organization_id=${ALFA}&modulo=disparador`;

  it("o bloqueio do suporte vem antes, e a guarda nem é chamada", async () => {
    estado.suporte = new Response(JSON.stringify({ error: { code: "forbidden" } }), { status: 403 });
    const res = await pedirDelete(query);
    expect(res).toBe(estado.suporte);
    expect(estado.guardas).toEqual([]);
    expect(estado.consultas).toEqual([]);
  });

  it("usa a guarda de ESCRITA", async () => {
    await pedirDelete(query);
    expect(estado.guardas, "o acesso só de leitura cancelaria módulo").toEqual(["escrita"]);
  });

  it("a recusa da guarda de escrita vira 403, sem tocar o banco", async () => {
    estado.recusa.escrita = new EscritaDePlatformAdminNegada("forbidden_scope");
    const res = await pedirDelete(query);
    expect(res.status).toBe(403);
    expect((await corpo(res)).error?.code).toBe("forbidden_scope");
    expect(estado.consultas).toEqual([]);
  });

  it.each([
    ["sem organization_id", "?modulo=disparador"],
    ["sem modulo", `?organization_id=${ALFA}`],
    ["com organization_id que não é uuid", "?organization_id=academia-alfa&modulo=disparador"],
  ])("%s dá 422, e o banco não é tocado", async (_caso, q) => {
    const res = await pedirDelete(q);
    expect(res.status).toBe(422);
    expect((await corpo(res)).error).toEqual({
      code: "validation_failed",
      message: "organization_id e modulo são obrigatórios.",
    });
    expect(estado.consultas).toEqual([]);
    expect(auditado()).toEqual([]);
  });

  it("carimba revoked_at e revoked_by o usuário da guarda, só na linha viva daquela empresa e módulo", async () => {
    await pedirDelete(query);
    const [consulta] = consultasA("mia_modulos_contratados");
    const [update, ...filtros] = consulta?.passos ?? [];
    expect(update?.[0]).toBe("update");
    expect(update?.[1]).toEqual({ revoked_at: expect.any(String), revoked_by: USUARIO });
    expect(Number.isNaN(Date.parse((update?.[1] as { revoked_at: string }).revoked_at))).toBe(false);
    expect(filtros).toEqual([
      ["eq", "organization_id", ALFA],
      ["eq", "modulo", "disparador"],
      ["is", "revoked_at", null],
      ["select", "id"],
    ]);
  });

  it("⭐ nenhuma linha mudou (não estava liberado): ja_estava true, e NADA é auditado", async () => {
    estado.respostas.update = { data: [], error: null };
    const res = await pedirDelete(query);
    expect(res.status).toBe(200);
    expect((await corpo(res)).data).toEqual({ organization_id: ALFA, modulo: "disparador", ja_estava: true });
    expect(auditado(), "a trilha diria 'cancelado' do que nada cancelou").toEqual([]);
  });

  it("uma linha mudou: audita platform_admin.modulo_cancelado como platform admin, com o módulo", async () => {
    const res = await pedirDelete(query);
    expect(res.status).toBe(200);
    expect((await corpo(res)).data).toEqual({ organization_id: ALFA, modulo: "disparador" });
    expect(auditado()).toEqual([
      expect.objectContaining({
        action: "platform_admin.modulo_cancelado",
        actorUserId: USUARIO,
        actingAsPlatformAdmin: true,
        bypassedRls: true,
        organizationId: ALFA,
        metadata: { modulo: "disparador" },
      }),
    ]);
  });

  it("erro do banco dá 500 e não audita", async () => {
    estado.respostas.update = { data: null, error: { code: "XX000", message: "falhou" } };
    const res = await pedirDelete(query);
    expect(res.status).toBe(500);
    expect((await corpo(res)).error?.message).toBe("Falha ao cancelar o módulo.");
    expect(auditado()).toEqual([]);
  });
});

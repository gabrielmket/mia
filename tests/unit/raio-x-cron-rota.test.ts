/**
 * FORK MIA (D11, MIA-746) · A ROTA DO CRON DO RAIO-X (`app/api/v1/cron/raio-x`).
 *
 * O ciclo (`lib/raio-x/ciclo.ts`) tem os seus testes com o banco em memória;
 * aqui se mede só o que a rota faz em volta dele: a porta do segredo, GET igual
 * a POST, uma linha de auditoria por EFEITO (e nenhuma na rodada sem efeito,
 * tests/unit/cron-audita-so-quando-ha-efeito), a resposta só com contagens e a
 * falha que vira 500 sem levar o objeto do erro para o log.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { ResumoDoCiclo } from "@/lib/raio-x/ciclo";

const estado = vi.hoisted(() => ({
  autorizado: true,
  resumo: null as unknown,
  falha: null as Error | null,
  chamadas: 0,
  auditorias: [] as Array<Record<string, unknown>>,
  avisos: [] as unknown[][],
}));

vi.mock("@/lib/auth/cron-auth", () => ({ autorizaCron: () => estado.autorizado }));
vi.mock("@/lib/raio-x/ciclo", () => ({
  rodarOCiclo: async () => {
    estado.chamadas += 1;
    if (estado.falha) throw estado.falha;
    return estado.resumo;
  },
}));
vi.mock("@/lib/channels/raio-x/leitor", () => ({ leitorDoRaioX: () => null }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({}) }));
vi.mock("@/lib/audit", () => ({
  audit: async (linha: Record<string, unknown>) => {
    estado.auditorias.push(linha);
  },
}));
vi.mock("@/lib/logger", () => ({
  logger: {
    info: () => {},
    debug: () => {},
    error: () => {},
    warn: (...args: unknown[]) => {
      estado.avisos.push(args);
    },
  },
}));

import { GET, POST } from "@/app/api/v1/cron/raio-x/route";

const RX = "d1100000-0000-4000-8000-000000000001";
const RX2 = "d1100000-0000-4000-8000-000000000002";

function pedido(metodo: "GET" | "POST"): NextRequest {
  return new NextRequest("http://localhost/api/v1/cron/raio-x", { method: metodo });
}

const COM_EFEITOS: ResumoDoCiclo = {
  efeitos: [
    { acao: "raio_x.conectado", raioXId: RX },
    { acao: "raio_x.leitura_concluida", raioXId: RX2, conversas: 12, mensagens: 340 },
  ],
  rodadas: 2,
  puladas: 1,
  falhas: 0,
};

beforeEach(() => {
  estado.autorizado = true;
  estado.resumo = { efeitos: [], rodadas: 0, puladas: 0, falhas: 0 } satisfies ResumoDoCiclo;
  estado.falha = null;
  estado.chamadas = 0;
  estado.auditorias = [];
  estado.avisos = [];
});

describe("a rota do cron do raio-X", () => {
  it("sem o segredo, 403, e o ciclo não roda", async () => {
    estado.autorizado = false;
    for (const [handler, metodo] of [
      [GET, "GET"],
      [POST, "POST"],
    ] as const) {
      const res = await handler(pedido(metodo));
      expect(res.status).toBe(403);
    }
    expect(estado.chamadas).toBe(0);
    expect(estado.auditorias).toEqual([]);
  });

  it("GET e POST fazem o mesmo", async () => {
    estado.resumo = COM_EFEITOS;
    const get = await GET(pedido("GET"));
    const auditoriasDoGet = estado.auditorias.length;
    const post = await POST(pedido("POST"));

    expect(get.status).toBe(200);
    expect(post.status).toBe(200);
    expect((await get.json()).data).toEqual((await post.json()).data);
    expect(estado.chamadas).toBe(2);
    expect(estado.auditorias.length).toBe(auditoriasDoGet * 2);
  });

  it("cada efeito audita uma linha, da plataforma, com a origem e os campos do efeito", async () => {
    estado.resumo = COM_EFEITOS;
    await GET(pedido("GET"));

    expect(estado.auditorias).toHaveLength(2);
    const [conectou, leu] = estado.auditorias;
    expect(conectou).toMatchObject({
      action: "raio_x.conectado",
      actorUserId: null,
      actingAsPlatformAdmin: true,
      resourceType: "mia_raio_x",
      resourceId: RX,
      metadata: { origem: "cron" },
    });
    expect(leu).toMatchObject({
      action: "raio_x.leitura_concluida",
      actorUserId: null,
      actingAsPlatformAdmin: true,
      resourceType: "mia_raio_x",
      resourceId: RX2,
      metadata: { origem: "cron", conversas: 12, mensagens: 340 },
    });
    // O metadata leva os campos do efeito, sem `acao` e sem `raioXId`.
    for (const linha of estado.auditorias) {
      const metadata = linha.metadata as Record<string, unknown>;
      expect(metadata).not.toHaveProperty("acao");
      expect(metadata).not.toHaveProperty("raioXId");
      expect(typeof linha.requestId).toBe("string");
    }
  });

  it("rodada sem efeito não audita nada", async () => {
    estado.resumo = { efeitos: [], rodadas: 3, puladas: 0, falhas: 0 } satisfies ResumoDoCiclo;
    const res = await GET(pedido("GET"));

    expect(res.status).toBe(200);
    expect(estado.auditorias).toEqual([]);
  });

  it("a resposta traz só as contagens, não a lista dos efeitos", async () => {
    estado.resumo = COM_EFEITOS;
    const res = await GET(pedido("GET"));
    const corpo = (await res.json()) as { data: Record<string, unknown> };

    expect(corpo.data).toEqual({ efeitos: 2, rodadas: 2, puladas: 1, falhas: 0 });
    expect(JSON.stringify(corpo)).not.toContain(RX);
  });

  it("o ciclo que lança dá 500, e o aviso no log leva só a mensagem, não o objeto do erro", async () => {
    const erro = new Error("raio-x: leitura do ciclo (PGRST301)");
    estado.falha = erro;
    const res = await POST(pedido("POST"));

    expect(res.status).toBe(500);
    const corpo = (await res.json()) as { error: { code: string; message: string } };
    expect(corpo.error).toEqual({ code: "internal_error", message: "A rodada do raio-X falhou." });
    expect(estado.auditorias).toEqual([]);

    expect(estado.avisos).toHaveLength(1);
    const [, contexto] = estado.avisos[0] as [string, Record<string, unknown>];
    expect(contexto.detail).toBe("raio-x: leitura do ciclo (PGRST301)");
    for (const arg of estado.avisos[0]!) {
      expect(arg).not.toBe(erro);
      if (arg && typeof arg === "object") {
        expect(Object.values(arg).some((v) => v === erro || v instanceof Error)).toBe(false);
      }
    }
  });
});

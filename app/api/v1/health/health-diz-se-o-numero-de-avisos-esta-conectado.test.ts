import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

/**
 * FORK MIA (MIA-406) — GET /api/v1/health diz se o NÚMERO DE AVISOS está conectado.
 *
 * O número de avisos da plataforma ficou parado 13 dias sem ninguém ver
 * (MIA-403). A saúde lê a sessão marcada (`e_numero_de_avisos`) e responde
 * `numero_de_avisos: { configurado, conectado, desde }`, que a ronda lê.
 *
 * As promessas, todas aqui:
 *  - conectado: `configurado: true, conectado: true`, `desde` = última mudança de estado;
 *  - parado (ou arquivado): `conectado: false`, com a data de quando parou;
 *  - sem número marcado: `configurado: false, conectado: false`;
 *  - consulta com erro, lenta ou banco não configurado: `conectado: null` e o motivo;
 *  - nada disso muda o `status` nem o HTTP da saúde (o número pode estar parado de propósito);
 *  - nada que identifique o número sai: telefone, nome, ids, status cru.
 *
 *     npx vitest run app/api/v1/health/health-diz-se-o-numero-de-avisos-esta-conectado.test.ts
 */

const URL_DO_PROJETO = "https://projeto-do-cliente.supabase.co";

const ambiente = vi.hoisted(() => ({
  env: {
    NEXT_PUBLIC_SUPABASE_URL: "https://projeto-do-cliente.supabase.co",
    NEXT_PUBLIC_SUPABASE_ANON_KEY: "chave-anon-de-teste",
    SUPABASE_SERVICE_ROLE_KEY: "chave-de-teste" as string,
    UPSTASH_REDIS_REST_URL: "https://redis-de-teste.exemplo",
    UPSTASH_REDIS_REST_TOKEN: "token-de-teste",
    INTERNAL_CRON_SECRET: "segredo-interno-de-teste-com-tamanho-suficiente",
    INTERNAL_SECRET: "",
  },
}));
vi.mock("@/lib/env", () => ambiente);

const PARADO_EM = "2026-11-16T09:30:00.000Z";
const LIGADO_EM = "2026-11-28T12:00:00.000Z";

type RespostaDoNumero = Response | "erro_de_rede" | "nunca_responde";

/** Responde a leitura do número de avisos com `resposta`; o resto da saúde, com 200 e vazio. */
function stubDoBanco(resposta: RespostaDoNumero) {
  const chamadas: Array<{ alvo: string; init?: RequestInit }> = [];
  vi.stubGlobal("fetch", (entrada: string | URL | Request, init?: RequestInit) => {
    const alvo = typeof entrada === "string" ? entrada : String(entrada);
    chamadas.push({ alvo, init });
    if (alvo.includes("/rest/v1/channel_sessions")) {
      if (resposta === "erro_de_rede") return Promise.reject(new Error("fetch failed"));
      if (resposta === "nunca_responde") return new Promise<Response>(() => {});
      return Promise.resolve(resposta);
    }
    return Promise.resolve(new Response("[]", { status: 200 }));
  });
  return chamadas;
}

const linhas = (l: Array<Record<string, unknown>>) => new Response(JSON.stringify(l), { status: 200 });

async function saude() {
  const { GET } = await import("./route");
  const res = await GET(new NextRequest("https://crm.exemplo.com.br/api/v1/health"));
  return { http: res.status, corpo: (await res.json()) as { data: Record<string, unknown> } };
}

/** O `status` e o HTTP da saúde com o número CONECTADO, nas mesmas condições: a referência de "não mudou". */
async function referenciaComONumeroConectado(): Promise<{ http: number; status: unknown }> {
  vi.resetModules();
  stubDoBanco(linhas([{ status: "WORKING", last_status_change_at: LIGADO_EM, archived_at: null }]));
  const { http, corpo } = await saude();
  vi.resetModules();
  return { http, status: corpo.data.status };
}

describe("GET /api/v1/health — o bloco numero_de_avisos", () => {
  beforeEach(() => {
    vi.resetModules();
    ambiente.env.SUPABASE_SERVICE_ROLE_KEY = "chave-de-teste";
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("⭐ conectado: configurado e conectado, desde a última mudança de estado; a leitura vai ao banco do servidor, só na sessão marcada", async () => {
    const chamadas = stubDoBanco(
      linhas([{ status: "WORKING", last_status_change_at: LIGADO_EM, archived_at: null }]),
    );
    const { corpo } = await saude();

    expect(corpo.data.numero_de_avisos).toEqual({ configurado: true, conectado: true, desde: LIGADO_EM });

    const ida = chamadas.find((c) => c.alvo.includes("/rest/v1/channel_sessions"));
    expect(ida?.alvo.startsWith(URL_DO_PROJETO), "a leitura não foi ao banco do servidor").toBe(true);
    expect(ida?.alvo).toContain("e_numero_de_avisos=is.true");
    expect(ida?.alvo).toContain("limit=1");
    expect(ida?.alvo).toContain("select=status,last_status_change_at,archived_at");
    expect(new Headers(ida?.init?.headers).get("Accept-Profile")).toBe("public");
  });

  it("⭐ parado (STOPPED): conectado false, desde quando parou, e a saúde não muda", async () => {
    const referencia = await referenciaComONumeroConectado();
    stubDoBanco(linhas([{ status: "STOPPED", last_status_change_at: PARADO_EM, archived_at: null }]));
    const { http, corpo } = await saude();

    expect(corpo.data.numero_de_avisos).toEqual({ configurado: true, conectado: false, desde: PARADO_EM });
    expect(http, "o número parado mudou o HTTP da saúde").toBe(referencia.http);
    expect(corpo.data.status, "o número parado mudou o status da saúde").toBe(referencia.status);
  });

  it("marcado mas arquivado: não conta como conectado, mesmo com o último estado WORKING", async () => {
    stubDoBanco(
      linhas([{ status: "WORKING", last_status_change_at: LIGADO_EM, archived_at: "2026-11-20T10:00:00.000Z" }]),
    );
    const { corpo } = await saude();
    expect(corpo.data.numero_de_avisos).toEqual({ configurado: true, conectado: false, desde: LIGADO_EM });
  });

  it("⭐ sem número marcado: configurado false, conectado false, sem data", async () => {
    const referencia = await referenciaComONumeroConectado();
    stubDoBanco(linhas([]));
    const { http, corpo } = await saude();

    expect(corpo.data.numero_de_avisos).toEqual({ configurado: false, conectado: false, desde: null });
    expect(http).toBe(referencia.http);
    expect(corpo.data.status, "a falta do número mudou o status da saúde").toBe(referencia.status);
  });

  it("⭐ consulta com erro (HTTP 500, rede, corpo estranho): conectado null com o motivo, e a saúde não muda", async () => {
    const referencia = await referenciaComONumeroConectado();
    const desconhecido = { configurado: null, conectado: null, desde: null, motivo: "falha_de_leitura" };

    stubDoBanco(new Response(JSON.stringify({ code: "XX000" }), { status: 500 }));
    expect((await saude()).corpo.data.numero_de_avisos).toEqual(desconhecido);

    vi.resetModules();
    stubDoBanco(new Response(JSON.stringify({ nao: "é lista" }), { status: 200 }));
    expect((await saude()).corpo.data.numero_de_avisos).toEqual(desconhecido);

    vi.resetModules();
    stubDoBanco("erro_de_rede");
    const { http, corpo } = await saude();
    expect(corpo.data.numero_de_avisos).toEqual(desconhecido);
    expect(http).toBe(referencia.http);
    expect(corpo.data.status, "a leitura falhando mudou o status da saúde").toBe(referencia.status);
  });

  it("consulta lenta: estoura o teto de tempo e vira conectado null, sem segurar a saúde", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    stubDoBanco("nunca_responde");
    const pendente = saude();
    await vi.advanceTimersByTimeAsync(5_000);
    const { corpo } = await pendente;
    expect(corpo.data.numero_de_avisos).toEqual({
      configurado: null,
      conectado: null,
      desde: null,
      motivo: "falha_de_leitura",
    });
  });

  it("banco não configurado: nem vai à rede, e diz o motivo", async () => {
    ambiente.env.SUPABASE_SERVICE_ROLE_KEY = "";
    const chamadas = stubDoBanco(linhas([]));
    const { corpo } = await saude();
    expect(corpo.data.numero_de_avisos).toEqual({
      configurado: null,
      conectado: null,
      desde: null,
      motivo: "banco_nao_configurado",
    });
    expect(chamadas.some((c) => c.alvo.includes("/rest/v1/channel_sessions"))).toBe(false);
  });

  it("nada que identifique o número sai — nem se a leitura um dia trouxer mais do que deve", async () => {
    stubDoBanco(
      linhas([
        {
          status: "STOPPED",
          last_status_change_at: PARADO_EM,
          archived_at: null,
          phone_number: "5511900000000",
          display_name: "numero-que-nao-pode-sair",
          id: "00000000-0000-4000-8000-0000000000ef",
          organization_id: "00000000-0000-4000-8000-00000000abcd",
        },
      ]),
    );
    const { corpo } = await saude();
    expect(Object.keys(corpo.data.numero_de_avisos as object).sort()).toEqual(["conectado", "configurado", "desde"]);
    const texto = JSON.stringify(corpo);
    for (const proibido of ["5511900000000", "numero-que-nao-pode-sair", "0000000000ef", "00000000abcd", "STOPPED"]) {
      expect(texto, `${proibido} vazou na saúde pública`).not.toContain(proibido);
    }
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

/**
 * FORK MIA (MIA-440) — GET /api/v1/health diz se os NÚMEROS POR QR caíram juntos
 * ou se algum está em laço sem QR.
 *
 * Em 01/12/2026 os números por QR caíram todos (o WhatsApp recusou a versão do
 * WhatsApp Web que o transporte por QR anunciava) e esta saúde seguiu verde.
 * Agora ela responde o bloco `canais`, só com contagens, que a ronda lê.
 *
 * As promessas, todas aqui:
 *  - a noite de 01/12 (todos fora há 30 min, em laço) acende `alerta`;
 *  - o piscar do deploy (todos `STOPPED` há 3 min) não acende;
 *  - nada disso muda o `status` nem o HTTP da saúde;
 *  - consulta com erro ou banco não configurado: `alerta: null` e o motivo;
 *  - nada que identifique um número sai, e a leitura nem pede telefone ou nome.
 *
 *     npx vitest run app/api/v1/health/health-diz-se-os-numeros-por-qr-cairam.test.ts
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

const haMin = (m: number) => new Date(Date.now() - m * 60_000).toISOString();

/** É a leitura dos números por QR (e não a do número de avisos, na mesma tabela)? */
const ehDosNumerosPorQr = (alvo: string) =>
  alvo.includes("/rest/v1/channel_sessions") && alvo.includes("mia_fora_desde");

/** Responde a leitura dos números por QR com `resposta`; o resto da saúde, com 200 e vazio. */
function stubDoBanco(resposta: Response | "erro_de_rede") {
  const chamadas: Array<{ alvo: string; init?: RequestInit }> = [];
  vi.stubGlobal("fetch", (entrada: string | URL | Request, init?: RequestInit) => {
    const alvo = typeof entrada === "string" ? entrada : String(entrada);
    chamadas.push({ alvo, init });
    if (ehDosNumerosPorQr(alvo)) {
      if (resposta === "erro_de_rede") return Promise.reject(new Error("fetch failed"));
      return Promise.resolve(resposta);
    }
    return Promise.resolve(new Response("[]", { status: 200 }));
  });
  return chamadas;
}

const linhas = (l: Array<Record<string, unknown>>) => new Response(JSON.stringify(l), { status: 200 });

const aNoiteDe0112 = () =>
  linhas(
    Array.from({ length: 8 }, (_, i) => ({
      status: i % 2 ? "FAILED" : "STARTING",
      last_status_change_at: haMin(1),
      mia_fora_desde: haMin(30 + i),
      mia_qr_no_episodio: false,
    })),
  );

const todosDePe = () =>
  linhas(
    Array.from({ length: 8 }, () => ({
      status: "WORKING",
      last_status_change_at: haMin(600),
      mia_fora_desde: null,
      mia_qr_no_episodio: false,
    })),
  );

async function saude() {
  const { GET } = await import("./route");
  const res = await GET(new NextRequest("https://crm.exemplo.com.br/api/v1/health"));
  return { http: res.status, corpo: (await res.json()) as { data: Record<string, unknown> } };
}

async function referenciaComTodosDePe(): Promise<{ http: number; status: unknown }> {
  vi.resetModules();
  stubDoBanco(todosDePe());
  const { http, corpo } = await saude();
  vi.resetModules();
  return { http, status: corpo.data.status };
}

describe("GET /api/v1/health — o bloco canais", () => {
  beforeEach(() => {
    vi.resetModules();
    ambiente.env.SUPABASE_SERVICE_ROLE_KEY = "chave-de-teste";
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("⭐ a noite de 01/12: queda em massa e laço sem QR acendem o alerta, e o status da saúde não muda", async () => {
    const referencia = await referenciaComTodosDePe();
    const chamadas = stubDoBanco(aNoiteDe0112());
    const { http, corpo } = await saude();

    expect(corpo.data.canais).toEqual({
      por_qr: 8,
      conectados: 0,
      fora: 8,
      fora_ha_10_min: 8,
      em_laco_sem_qr: 8,
      caidos_juntos: 8,
      queda_em_massa: true,
      alerta: true,
    });
    expect(http, "a queda mudou o HTTP da saúde").toBe(referencia.http);
    expect(corpo.data.status, "a queda mudou o status da saúde").toBe(referencia.status);

    const ida = chamadas.find((c) => ehDosNumerosPorQr(c.alvo));
    expect(ida?.alvo.startsWith(URL_DO_PROJETO), "a leitura não foi ao banco do servidor").toBe(true);
    expect(new Headers(ida?.init?.headers).get("Accept-Profile")).toBe("public");
    expect(ida?.alvo).toContain("phone_number=not.is.null");
    expect(ida?.alvo).toContain("archived_at=is.null");
  });

  it("⭐ o piscar do deploy (todos STOPPED há 3 min): fora, sem alerta", async () => {
    stubDoBanco(
      linhas(
        Array.from({ length: 8 }, () => ({
          status: "STOPPED",
          last_status_change_at: haMin(3),
          mia_fora_desde: haMin(3),
          mia_qr_no_episodio: false,
        })),
      ),
    );
    const { corpo } = await saude();
    expect(corpo.data.canais).toMatchObject({ fora: 8, fora_ha_10_min: 0, queda_em_massa: false, alerta: false });
  });

  it("todos de pé: sem alerta", async () => {
    stubDoBanco(todosDePe());
    const { corpo } = await saude();
    expect(corpo.data.canais).toMatchObject({ por_qr: 8, conectados: 8, fora: 0, alerta: false });
  });

  it("⭐ consulta com erro (HTTP 400, rede, corpo estranho): alerta null com o motivo, e a saúde não muda", async () => {
    const referencia = await referenciaComTodosDePe();
    const desconhecido = {
      por_qr: null,
      conectados: null,
      fora: null,
      fora_ha_10_min: null,
      em_laco_sem_qr: null,
      caidos_juntos: null,
      queda_em_massa: null,
      alerta: null,
      motivo: "falha_de_leitura",
    };

    // 400 é o que o PostgREST dá antes da 9181 (coluna que não existe).
    stubDoBanco(new Response(JSON.stringify({ code: "42703" }), { status: 400 }));
    const comErro = await saude();
    expect(comErro.corpo.data.canais).toEqual(desconhecido);
    expect(comErro.http).toBe(referencia.http);
    expect(comErro.corpo.data.status).toBe(referencia.status);

    vi.resetModules();
    stubDoBanco("erro_de_rede");
    expect((await saude()).corpo.data.canais).toEqual(desconhecido);

    vi.resetModules();
    stubDoBanco(new Response(JSON.stringify({ nao: "é lista" }), { status: 200 }));
    expect((await saude()).corpo.data.canais).toEqual(desconhecido);
  });

  it("banco não configurado: alerta null, motivo banco_nao_configurado, e nenhuma ida ao banco por isso", async () => {
    ambiente.env.SUPABASE_SERVICE_ROLE_KEY = "";
    const chamadas = stubDoBanco(todosDePe());
    const { corpo } = await saude();
    expect(corpo.data.canais).toMatchObject({ alerta: null, motivo: "banco_nao_configurado" });
    expect(chamadas.some((c) => ehDosNumerosPorQr(c.alvo))).toBe(false);
  });

  it("⭐ nada identifica um número: só as chaves de contagem saem, e a leitura não pede telefone nem nome", async () => {
    const chamadas = stubDoBanco(aNoiteDe0112());
    const { corpo } = await saude();
    expect(Object.keys(corpo.data.canais as object).sort()).toEqual([
      "alerta",
      "caidos_juntos",
      "conectados",
      "em_laco_sem_qr",
      "fora",
      "fora_ha_10_min",
      "por_qr",
      "queda_em_massa",
    ]);
    const select = new URL(chamadas.find((c) => ehDosNumerosPorQr(c.alvo))!.alvo).searchParams.get("select");
    expect(select).toBe("status,last_status_change_at,mia_fora_desde,mia_qr_no_episodio");
  });
});

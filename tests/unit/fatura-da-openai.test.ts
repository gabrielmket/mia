// @vitest-environment node
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * A FATURA DA OPENAI, do parser até a gravação em `platform_openai_spend`.
 *
 * É o número que diz o que a OpenAI COBROU, e é contra ele que a nossa medição
 * (token × preço de tabela) é conferida na hora de fechar preço. O cabeçalho de
 * `lib/ai/custo/openai-org.ts` registra três armadilhas medidas no painel em
 * 21/08/2026, e este arquivo existe para que nenhuma delas volte calada:
 *
 *  1. balde fora do piso do dia UTC é descartado em silêncio pela API, e o
 *     painel mostra "US$ 0,00" o dia inteiro → todo limite cai na meia-noite
 *     UTC, nunca na de Brasília;
 *  2. o dia corrente não existe na fatura → o último `end_time` é a meia-noite
 *     UTC de hoje, mesmo que quem chama peça além;
 *  3. o teto é de 31 baldes por chamada → a janela sai em fatias de 31.
 *
 * Sem rede: o `Buscador` é injetado em `faturaPorDia`, e `sincronizarGastoDaConta`
 * (que usa o buscador padrão) recebe um `fetch` falso por `vi.stubGlobal`.
 */

vi.mock("@/lib/env", () => ({
  env: {
    INTERNAL_CRON_SECRET: "segredo-do-cron-de-teste",
    INTERNAL_SECRET: "",
    OPENAI_ADMIN_KEY: "chave-admin-de-teste",
  },
}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));

import { faturaPorDia, fatias, lerFatura, pisoDoDiaUtc, type Buscador } from "@/lib/ai/custo/openai-org";
import { GET, sincronizarGastoDaConta } from "@/app/api/v1/cron/gasto-openai/route";
import { createAdminClient } from "@/lib/supabase/admin";

const DIA = 86_400;
const HORA = 3_600;
const seg = (iso: string) => Date.parse(iso) / 1000;

/** O relógio de todos os casos: 06/12/2026, 15:00 UTC (meio da tarde em Brasília). */
const AGORA_ISO = "2026-12-06T15:00:00Z";
const AGORA = seg(AGORA_ISO);
/** Meia-noite UTC de hoje: o começo do dia aberto, que a fatura ainda não tem. */
const HOJE = seg("2026-12-06T00:00:00Z");

const CHAVE = "chave-admin-de-teste";

/** Os parâmetros de cada chamada que o buscador recebeu. */
function chamadas(buscar: ReturnType<typeof vi.fn>) {
  return buscar.mock.calls.map(([url, chave]) => {
    const u = new URL(String(url));
    return {
      origem: `${u.origin}${u.pathname}`,
      start_time: Number(u.searchParams.get("start_time")),
      end_time: Number(u.searchParams.get("end_time")),
      bucket_width: u.searchParams.get("bucket_width"),
      limit: u.searchParams.get("limit"),
      chave,
    };
  });
}

/** Um balde por dia da fatia pedida, com o valor que a função der. */
function faturaDaFatia(url: string, valorDoDia: (inicio: number) => number) {
  const u = new URL(url);
  const de = Number(u.searchParams.get("start_time"));
  const ate = Number(u.searchParams.get("end_time"));
  const data = [];
  for (let t = de; t < ate; t += DIA) {
    data.push({ start_time: t, results: [{ amount: { value: valorDoDia(t), currency: "usd" } }] });
  }
  return { data };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(AGORA_ISO));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("pisoDoDiaUtc — todo limite cai na meia-noite UTC", () => {
  it("03:00 UTC (meia-noite de Brasília) cai na meia-noite UTC do mesmo dia", () => {
    expect(pisoDoDiaUtc(seg("2026-12-06T03:00:00Z"))).toBe(HOJE);
  });

  it("02:00 UTC (ainda ontem em Brasília) também é hoje em UTC", () => {
    expect(pisoDoDiaUtc(seg("2026-12-06T02:00:00Z"))).toBe(HOJE);
  });

  it("o próprio piso e o último segundo do dia ficam no mesmo dia", () => {
    expect(pisoDoDiaUtc(HOJE)).toBe(HOJE);
    expect(pisoDoDiaUtc(HOJE + DIA - 1)).toBe(HOJE);
    expect(pisoDoDiaUtc(HOJE + DIA)).toBe(HOJE + DIA);
  });
});

describe("fatias — teto de 31 baldes por chamada", () => {
  it("janela de 35 dias dá duas fatias, de 31 e de 4, alinhadas no piso", () => {
    // Início e fim no meio do dia: a fatia sai no piso UTC mesmo assim.
    const saida = fatias(HOJE - 35 * DIA + 15 * HORA, HOJE + 15 * HORA);
    expect(saida).toEqual([
      [HOJE - 35 * DIA, HOJE - 4 * DIA],
      [HOJE - 4 * DIA, HOJE],
    ]);
    expect(saida.map(([de, ate]) => (ate - de) / DIA)).toEqual([31, 4]);
  });

  it("janela de 31 dias dá uma fatia só", () => {
    expect(fatias(HOJE - 31 * DIA, HOJE)).toEqual([[HOJE - 31 * DIA, HOJE]]);
  });

  it("fim menor ou igual ao início não dá fatia nenhuma", () => {
    expect(fatias(HOJE, HOJE)).toEqual([]);
    expect(fatias(HOJE, HOJE - DIA)).toEqual([]);
    // No mesmo dia UTC, o piso iguala os dois: também nada.
    expect(fatias(HOJE + HORA, HOJE + 10 * HORA)).toEqual([]);
  });
});

describe("lerFatura — a resposta da API vira dias", () => {
  it("nulo, texto e objeto sem `data` dão lista vazia", () => {
    expect(lerFatura(null)).toEqual([]);
    expect(lerFatura(undefined)).toEqual([]);
    expect(lerFatura("erro")).toEqual([]);
    expect(lerFatura({})).toEqual([]);
    expect(lerFatura({ data: "não é lista" })).toEqual([]);
  });

  it("balde sem `start_time` numérico é pulado", () => {
    const dias = lerFatura({
      data: [
        { results: [{ amount: { value: 1, currency: "usd" } }] },
        { start_time: "1765065600", results: [{ amount: { value: 2, currency: "usd" } }] },
        { start_time: HOJE - DIA, results: [{ amount: { value: 3, currency: "usd" } }] },
      ],
    });
    expect(dias).toEqual([{ dia: "2026-12-05", usd: 3 }]);
  });

  it("as linhas de um balde somam", () => {
    const dias = lerFatura({
      data: [
        {
          start_time: HOJE - DIA,
          results: [
            { amount: { value: 1.5, currency: "usd" } },
            { amount: { value: 2.25, currency: "usd" } },
            { amount: { value: 0.25 } },
          ],
        },
      ],
    });
    expect(dias).toEqual([{ dia: "2026-12-05", usd: 4 }]);
  });

  it("moeda `eur` é descartada e `USD` em maiúscula entra", () => {
    const dias = lerFatura({
      data: [
        {
          start_time: HOJE - DIA,
          results: [
            { amount: { value: 10, currency: "eur" } },
            { amount: { value: 2, currency: "USD" } },
            { amount: { value: 3, currency: "usd" } },
          ],
        },
      ],
    });
    expect(dias).toEqual([{ dia: "2026-12-05", usd: 5 }]);
  });

  it("`NaN` e `Infinity` são pulados", () => {
    const dias = lerFatura({
      data: [
        {
          start_time: HOJE - DIA,
          results: [
            { amount: { value: Number.NaN, currency: "usd" } },
            { amount: { value: Number.POSITIVE_INFINITY, currency: "usd" } },
            { amount: { value: Number.NEGATIVE_INFINITY, currency: "usd" } },
            { amount: { value: 1.75, currency: "usd" } },
          ],
        },
      ],
    });
    expect(dias).toEqual([{ dia: "2026-12-05", usd: 1.75 }]);
  });

  it("`dia` sai AAAA-MM-DD em UTC, não no fuso de Brasília", () => {
    // 01:00 UTC de 05/12 ainda é 04/12 em Brasília: o carimbo é o de UTC.
    const dias = lerFatura({
      data: [{ start_time: seg("2026-12-05T01:00:00Z"), results: [{ amount: { value: 1, currency: "usd" } }] }],
    });
    expect(dias).toEqual([{ dia: "2026-12-05", usd: 1 }]);
    expect(dias[0]!.dia).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });
});

describe("faturaPorDia — os dias fechados da janela", () => {
  it("sem chave dá lista vazia e não chama o buscador", async () => {
    const buscar = vi.fn<Buscador>();
    expect(await faturaPorDia("", AGORA - 35 * DIA, AGORA, buscar)).toEqual([]);
    expect(buscar).not.toHaveBeenCalled();
  });

  it("35 dias até agora: duas chamadas de 1d, limite 31, no piso do dia, e o dia aberto fica de fora", async () => {
    const buscar = vi.fn<Buscador>(async () => ({ data: [] }));
    await faturaPorDia(CHAVE, AGORA - 35 * DIA, AGORA, buscar);

    const feitas = chamadas(buscar);
    expect(feitas).toHaveLength(2);
    for (const c of feitas) {
      expect(c.origem).toBe("https://api.openai.com/v1/organization/costs");
      expect(c.bucket_width).toBe("1d");
      expect(c.limit).toBe("31");
      expect(c.start_time % DIA).toBe(0);
      expect(c.end_time % DIA).toBe(0);
    }
    expect(feitas.map((c) => [c.start_time, c.end_time])).toEqual([
      [HOJE - 35 * DIA, HOJE - 4 * DIA],
      [HOJE - 4 * DIA, HOJE],
    ]);
    // O último `end_time` é a meia-noite UTC de hoje: o dia aberto não é pedido.
    expect(feitas.at(-1)!.end_time).toBe(HOJE);
  });

  it("fim no futuro é cortado na meia-noite UTC de hoje", async () => {
    // Quem chama pode pedir além de agora; a fatura de hoje e de amanhã não existe.
    const buscar = vi.fn<Buscador>(async () => ({ data: [] }));
    await faturaPorDia(CHAVE, HOJE - 10 * DIA, AGORA + 3 * DIA, buscar);

    const feitas = chamadas(buscar);
    expect(feitas.map((c) => [c.start_time, c.end_time])).toEqual([[HOJE - 10 * DIA, HOJE]]);
  });

  it("janela só de hoje não chama ninguém: o dia aberto não está na fatura", async () => {
    const buscar = vi.fn<Buscador>(async () => ({ data: [] }));
    expect(await faturaPorDia(CHAVE, HOJE, AGORA + DIA, buscar)).toEqual([]);
    expect(buscar).not.toHaveBeenCalled();
  });

  it("pedir 400 dias para trás começa em 360 dias atrás", async () => {
    const buscar = vi.fn<Buscador>(async () => ({ data: [] }));
    await faturaPorDia(CHAVE, AGORA - 400 * DIA, AGORA, buscar);

    const feitas = chamadas(buscar);
    expect(feitas[0]!.start_time).toBe(HOJE - 360 * DIA);
    expect(feitas.at(-1)!.end_time).toBe(HOJE);
    // 360 dias em fatias de 31: 11 cheias e uma de 19, nenhuma acima do teto.
    expect(feitas).toHaveLength(12);
    for (const c of feitas) expect(c.end_time - c.start_time).toBeLessThanOrEqual(31 * DIA);
  });

  it("quando uma fatia lança, os dias da outra continuam na resposta", async () => {
    const buscar = vi.fn<Buscador>(async (url) => {
      const de = Number(new URL(url).searchParams.get("start_time"));
      if (de === HOJE - 35 * DIA) throw new Error("origem fora do ar");
      return faturaDaFatia(url, () => 1);
    });

    const dias = await faturaPorDia(CHAVE, AGORA - 35 * DIA, AGORA, buscar);

    expect(buscar).toHaveBeenCalledTimes(2);
    expect(dias.map((d) => d.dia)).toEqual(["2026-12-02", "2026-12-03", "2026-12-04", "2026-12-05"]);
  });

  it("o buscador recebe a chave", async () => {
    const buscar = vi.fn<Buscador>(async () => ({ data: [] }));
    await faturaPorDia(CHAVE, AGORA - 35 * DIA, AGORA, buscar);
    expect(chamadas(buscar).map((c) => c.chave)).toEqual([CHAVE, CHAVE]);
  });
});

/** O cliente admin de mentira: registra o `upsert` e devolve o erro pedido. */
function adminFalso(erro: { message: string } | null = null) {
  const upsert = vi.fn(async (_linhas: unknown, _opcoes: unknown) => ({ data: null, error: erro }));
  const from = vi.fn((_tabela: string) => ({ upsert }));
  const admin = { from } as unknown as ReturnType<typeof createAdminClient>;
  return { admin, from, upsert };
}

/** `fetch` falso que responde como a API de custos, um balde por dia da fatia. */
function fetchDaFatura(valorDoDia: (inicio: number) => number) {
  return vi.fn(async (url: string | URL) => ({
    ok: true,
    status: 200,
    json: async () => faturaDaFatia(String(url), valorDoDia),
  }));
}

describe("sincronizarGastoDaConta — da fatura até `platform_openai_spend`", () => {
  const agora = new Date(AGORA_ISO);

  it("sem chave dá `sem_chave_de_administracao` e não grava", async () => {
    const fetchFalso = fetchDaFatura(() => 1);
    vi.stubGlobal("fetch", fetchFalso);
    const { admin, from, upsert } = adminFalso();

    const r = await sincronizarGastoDaConta(admin, "", agora);

    expect(r).toEqual({ dias_gravados: 0, total_usd: 0, motivo: "sem_chave_de_administracao" });
    expect(fetchFalso).not.toHaveBeenCalled();
    expect(from).not.toHaveBeenCalled();
    expect(upsert).not.toHaveBeenCalled();
  });

  it("resposta `!ok` da origem dá `origem_sem_dados` e não grava", async () => {
    const fetchFalso = vi.fn(async () => ({
      ok: false,
      status: 401,
      json: async () => ({ data: [{ start_time: HOJE - DIA, results: [{ amount: { value: 9, currency: "usd" } }] }] }),
    }));
    vi.stubGlobal("fetch", fetchFalso);
    const { admin, upsert } = adminFalso();

    const r = await sincronizarGastoDaConta(admin, CHAVE, agora);

    expect(r).toEqual({ dias_gravados: 0, total_usd: 0, motivo: "origem_sem_dados" });
    expect(fetchFalso).toHaveBeenCalled();
    expect(upsert).not.toHaveBeenCalled();
  });

  it("caminho feliz: `upsert` por dia, `usd` em 4 casas, `capturado_em` = agora, total fecha com a soma", async () => {
    // Valor com mais de 4 casas, diferente a cada dia, para a soma ser conferida de verdade.
    const valorDoDia = (inicio: number) => 0.123456 + (HOJE - inicio) / DIA / 1000;
    const fetchFalso = fetchDaFatura(valorDoDia);
    vi.stubGlobal("fetch", fetchFalso);
    const { admin, from, upsert } = adminFalso();

    const r = await sincronizarGastoDaConta(admin, CHAVE, agora);

    // A chave vai no cabeçalho, e a janela é a de 35 dias fechados.
    expect(fetchFalso).toHaveBeenCalledTimes(2);
    for (const [, init] of fetchFalso.mock.calls as unknown as [string, RequestInit][]) {
      expect((init.headers as Record<string, string>).Authorization).toBe(`Bearer ${CHAVE}`);
    }

    expect(from).toHaveBeenCalledWith("platform_openai_spend");
    expect(upsert).toHaveBeenCalledTimes(1);
    const [linhas, opcoes] = upsert.mock.calls[0]! as [
      Array<{ dia: string; usd: number; capturado_em: string }>,
      unknown,
    ];
    expect(opcoes).toEqual({ onConflict: "dia" });

    expect(linhas).toHaveLength(35);
    expect(linhas[0]!.dia).toBe("2026-11-01");
    // O último dia gravado é ontem: hoje ainda não tem fatura.
    expect(linhas.at(-1)!.dia).toBe("2026-12-05");
    for (const l of linhas) {
      expect(l.capturado_em).toBe(AGORA_ISO.replace("Z", ".000Z"));
      expect(l.usd).toBe(Number(l.usd.toFixed(4)));
    }
    // 0,123456 + 1/1000 = 0,124456 → 0,1245 (ontem).
    expect(linhas.at(-1)!.usd).toBe(0.1245);

    const soma = Number(linhas.reduce((acc, l) => acc + l.usd, 0).toFixed(4));
    expect(r).toEqual({ dias_gravados: 35, total_usd: soma });
    expect(r.motivo).toBeUndefined();
  });

  it("erro do `upsert` dá `falha_ao_gravar`", async () => {
    vi.stubGlobal("fetch", fetchDaFatura(() => 1));
    const { admin, upsert } = adminFalso({ message: "falha simulada" });

    const r = await sincronizarGastoDaConta(admin, CHAVE, agora);

    expect(upsert).toHaveBeenCalledTimes(1);
    expect(r).toEqual({ dias_gravados: 0, total_usd: 0, motivo: "falha_ao_gravar" });
  });
});

describe("handler do cron /api/v1/cron/gasto-openai", () => {
  it("sem o segredo do cron responde 401 e não chama a OpenAI", async () => {
    const fetchFalso = fetchDaFatura(() => 1);
    vi.stubGlobal("fetch", fetchFalso);

    const semSegredo = await GET(new NextRequest("http://localhost/api/v1/cron/gasto-openai"));
    const segredoErrado = await GET(
      new NextRequest("http://localhost/api/v1/cron/gasto-openai", {
        headers: { authorization: "Bearer segredo-errado" },
      }),
    );

    expect(semSegredo.status).toBe(401);
    expect(segredoErrado.status).toBe(401);
    expect(fetchFalso).not.toHaveBeenCalled();
    expect(createAdminClient).not.toHaveBeenCalled();
  });
});

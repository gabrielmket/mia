/**
 * FORK MIA (MIA-739) · A COTAÇÃO LANÇADA À MÃO VALE PARA O DIA, E O CRON NÃO A DESFAZ.
 *
 * O defeito: a correção à mão (`PATCH /api/v1/admin/ai-saldo`) gravava só o
 * espelho (`platform_ai_custo`), mas toda conversão em real lê `platform_fx_rates`,
 * cada dia pela cotação dele. A correção não chegava a nenhum total, e o cron
 * (`cotacao-do-dolar`, a cada 6 h), que só respeita um dia com outra `fonte`,
 * sobrescrevia o espelho na rodada seguinte.
 *
 * Um `admin` falso em memória guarda as linhas das três tabelas, e o MESMO banco
 * passa pela rota e pelo cron no mesmo caso. Sem rede e sem banco.
 *
 * Cobre também as rotas do saldo (GET, POST e o DELETE de `[id]`), que não
 * tinham teste de rota.
 */
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const estado = vi.hoisted(() => ({
  auditoria: [] as Array<{ action: string; metadata?: Record<string, unknown> }>,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  banco: null as any,
  bloqueioDeSuporte: null as Response | null,
  recusaDaLeitura: null as unknown,
  recusaDaEscrita: null as unknown,
  chamadas: { leitura: 0, escrita: 0 },
  cronAutoriza: false,
  consumo: { consumoDesdeLeituraUsd: 0, consumoDaJanelaUsd: 0, desdeLeituraParcial: false, janelaParcial: false },
}));

vi.mock("@/lib/audit", () => ({
  audit: vi.fn(async (e: { action: string; metadata?: Record<string, unknown> }) => void estado.auditoria.push(e)),
}));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: async () => estado.bloqueioDeSuporte }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => estado.banco.cliente }));
vi.mock("@/lib/auth/cron-auth", () => ({ autorizaCron: () => estado.cronAutoriza }));
vi.mock("@/lib/ai/custo/consumo-de-ia", () => ({ lerConsumoDeIa: async () => estado.consumo }));
vi.mock("@/lib/auth/requirePlatformAdmin", async () => {
  const real = await vi.importActual<typeof import("@/lib/auth/requirePlatformAdmin")>("@/lib/auth/requirePlatformAdmin");
  const ctx = { user: { id: "00000000-0000-4000-8000-0000000a7390" }, platformAdmin: { scope: "full" } };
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

import { DELETE } from "@/app/api/v1/admin/ai-saldo/[id]/route";
import { GET, PATCH, POST } from "@/app/api/v1/admin/ai-saldo/route";
import { atualizarCotacao, GET as CRON } from "@/app/api/v1/cron/cotacao-do-dolar/route";
import { diaDaCotacao, FONTE_MANUAL } from "@/lib/ai/custo/cotacao";
import { EscritaDePlatformAdminNegada } from "@/lib/auth/recusa-de-escrita-de-admin";

type Linha = Record<string, unknown>;
type Op = "select" | "upsert" | "insert" | "delete";

/**
 * O banco falso: as três tabelas da cotação e do saldo, com `falhar` para fazer
 * uma operação (`tabela:op`) devolver erro, como o PostgREST devolve.
 */
function bancoFalso(inicial: { fx?: Linha[]; custo?: Linha | null; ledger?: Linha[] } = {}) {
  const tabelas: Record<string, Linha[]> = {
    platform_fx_rates: [...(inicial.fx ?? [])].map((l) => ({ ...l })),
    platform_ai_custo: inicial.custo ? [{ ...inicial.custo }] : [],
    platform_ai_ledger: [...(inicial.ledger ?? [])].map((l) => ({ ...l })),
    llm_calls: [],
  };
  const chaves: Record<string, string> = { platform_fx_rates: "dia", platform_ai_custo: "id", platform_ai_ledger: "id" };
  const falhar = new Set<string>();
  const escritas: string[] = [];

  function consulta(tabela: string) {
    let op: Op = "select";
    let payload: Linha | null = null;
    let devolveLinhas = false;
    const filtros: Array<(l: Linha) => boolean> = [];
    let ordem: { col: string; asc: boolean } | null = null;
    let limite = Infinity;
    let contar = false;

    const erro = () => (falhar.has(`${tabela}:${op}`) ? { message: `falha em ${tabela}:${op}` } : null);
    const filtradas = () => tabelas[tabela]!.filter((l) => filtros.every((f) => f(l)));

    function executar(): { data: unknown; error: unknown; count?: number } {
      const e = erro();
      if (e) return { data: null, error: e };
      if (op === "select") {
        let linhas = filtradas();
        if (ordem) {
          const { col, asc } = ordem;
          linhas = [...linhas].sort((a, b) => (String(a[col]) < String(b[col]) ? -1 : 1) * (asc ? 1 : -1));
        }
        linhas = linhas.slice(0, limite);
        return contar ? { data: null, error: null, count: linhas.length } : { data: linhas.map((l) => ({ ...l })), error: null };
      }
      if (op === "upsert") {
        const chave = chaves[tabela]!;
        const existente = tabelas[tabela]!.find((l) => l[chave] === payload![chave]);
        if (existente) Object.assign(existente, payload);
        else tabelas[tabela]!.push({ ...payload });
        escritas.push(`${tabela}:upsert`);
        return { data: null, error: null };
      }
      if (op === "insert") {
        const linha = { id: `00000000-0000-4000-8000-${String(tabelas[tabela]!.length + 1).padStart(12, "0")}`, ...payload };
        tabelas[tabela]!.push(linha);
        escritas.push(`${tabela}:insert`);
        return { data: devolveLinhas ? [{ ...linha }] : null, error: null };
      }
      const apagar = new Set(filtradas());
      tabelas[tabela] = tabelas[tabela]!.filter((l) => !apagar.has(l));
      escritas.push(`${tabela}:delete`);
      return { data: null, error: null };
    }

    const umaSo = (exigir: boolean) => {
      const r = executar();
      if (r.error) return { data: null, error: r.error };
      const linhas = (r.data as Linha[] | null) ?? [];
      if (exigir && linhas.length !== 1) return { data: null, error: { message: "não é uma linha" } };
      return { data: linhas[0] ?? null, error: null };
    };

    const q = {
      select(_cols?: string, opts?: { count?: string; head?: boolean }) {
        if (op === "select") contar = !!opts?.head;
        else devolveLinhas = true;
        return q;
      },
      eq(col: string, valor: unknown) {
        filtros.push((l) => l[col] === valor);
        return q;
      },
      is(col: string, valor: unknown) {
        filtros.push((l) => (l[col] ?? null) === valor);
        return q;
      },
      gte(col: string, valor: string) {
        filtros.push((l) => String(l[col]) >= valor);
        return q;
      },
      order(col: string, opts?: { ascending?: boolean }) {
        ordem = { col, asc: opts?.ascending !== false };
        return q;
      },
      limit(n: number) {
        limite = n;
        return q;
      },
      upsert(linha: Linha) {
        op = "upsert";
        payload = linha;
        return q;
      },
      insert(linha: Linha) {
        op = "insert";
        payload = linha;
        return q;
      },
      delete() {
        op = "delete";
        return q;
      },
      maybeSingle: async () => umaSo(false),
      single: async () => umaSo(true),
      then<T>(resolve: (r: ReturnType<typeof executar>) => T, reject?: (e: unknown) => T) {
        try {
          return Promise.resolve(resolve(executar()));
        } catch (e) {
          return reject ? Promise.resolve(reject(e)) : Promise.reject(e);
        }
      },
    };
    return q;
  }

  return {
    cliente: { from: (tabela: string) => consulta(tabela) },
    tabelas,
    falhar,
    escritas,
    dia: (dia: string) => tabelas.platform_fx_rates!.find((l) => l.dia === dia) ?? null,
    espelho: () => tabelas.platform_ai_custo![0] ?? null,
  };
}

const origem = (bid: number | string) => async () => ({ USDBRL: { bid: String(bid), ask: String(bid) } });

function pedido(metodo: string, corpo?: unknown, url = "http://localhost/api/v1/admin/ai-saldo") {
  return new NextRequest(url, {
    method: metodo,
    headers: { "content-type": "application/json" },
    body: corpo === undefined ? undefined : typeof corpo === "string" ? corpo : JSON.stringify(corpo),
  });
}

async function corpo(res: Response) {
  return (await res.json()) as { data?: Record<string, unknown>; error?: { code: string; message: string } };
}

const AGORA = new Date("2026-12-09T15:00:00Z");
const HOJE = "2026-12-09";
const OUTRO_ID = "00000000-0000-4000-8000-00000000beef";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(AGORA);
  estado.auditoria = [];
  estado.bloqueioDeSuporte = null;
  estado.recusaDaLeitura = null;
  estado.recusaDaEscrita = null;
  estado.chamadas = { leitura: 0, escrita: 0 };
  estado.cronAutoriza = false;
  estado.consumo = { consumoDesdeLeituraUsd: 0, consumoDaJanelaUsd: 0, desdeLeituraParcial: false, janelaParcial: false };
  estado.banco = bancoFalso();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("a régua do dia da cotação", () => {
  it("é o dia em UTC, a mesma do cron de antes", () => {
    expect(diaDaCotacao(new Date("2026-12-09T01:00:00Z"))).toBe("2026-12-09");
    expect(diaDaCotacao(new Date("2026-12-08T23:59:59-03:00"))).toBe("2026-12-09");
    expect(FONTE_MANUAL).toBe("manual");
  });
});

describe("cron cotacao-do-dolar (atualizarCotacao)", () => {
  it("grava o dia e o espelho", async () => {
    const b = estado.banco;
    const r = await atualizarCotacao(b.cliente as never, origem("5.4321"), AGORA);
    expect(r).toEqual({ dia: HOJE, usd_brl: 5.4321, gravado: true });
    expect(b.dia(HOJE)).toMatchObject({ dia: HOJE, usd_brl: 5.4321, fonte: "awesomeapi", capturado_em: AGORA.toISOString() });
    expect(b.espelho()).toMatchObject({ id: 1, usd_brl: 5.4321, cotado_em: AGORA.toISOString() });
  });

  it("origem que lança dá origem_indisponivel, sem gravar nada", async () => {
    const b = estado.banco;
    const r = await atualizarCotacao(b.cliente as never, async () => {
      throw new Error("fora do ar");
    }, AGORA);
    expect(r).toMatchObject({ gravado: false, motivo: "origem_indisponivel" });
    expect(b.escritas).toEqual([]);
  });

  it("resposta fora da faixa dá resposta_invalida, sem gravar nada", async () => {
    const b = estado.banco;
    const r = await atualizarCotacao(b.cliente as never, origem("9999"), AGORA);
    expect(r).toMatchObject({ gravado: false, motivo: "resposta_invalida" });
    expect(b.escritas).toEqual([]);
  });

  it("dia com fonte manual dá dia_lancado_a_mao, e não grava nem o dia nem o espelho", async () => {
    const b = bancoFalso({
      fx: [{ dia: HOJE, usd_brl: 5.8, fonte: FONTE_MANUAL, capturado_em: "2026-12-09T10:00:00Z" }],
      custo: { id: 1, usd_brl: 5.8, cotado_em: "2026-12-09T10:00:00Z" },
    });
    const r = await atualizarCotacao(b.cliente as never, origem("5.7"), AGORA);
    expect(r).toMatchObject({ gravado: false, motivo: "dia_lancado_a_mao" });
    expect(b.escritas).toEqual([]);
    expect(b.dia(HOJE)).toMatchObject({ usd_brl: 5.8, fonte: FONTE_MANUAL });
    expect(b.espelho()).toMatchObject({ usd_brl: 5.8 });
  });

  it("leitura do dia com erro dá falha_ao_ler, sem gravar nada (nem por cima de um valor manual)", async () => {
    const b = bancoFalso({
      fx: [{ dia: HOJE, usd_brl: 5.8, fonte: FONTE_MANUAL, capturado_em: "2026-12-09T10:00:00Z" }],
      custo: { id: 1, usd_brl: 5.8, cotado_em: "2026-12-09T10:00:00Z" },
    });
    b.falhar.add("platform_fx_rates:select");
    const r = await atualizarCotacao(b.cliente as never, origem("5.7"), AGORA);
    expect(r).toMatchObject({ gravado: false, motivo: "falha_ao_ler" });
    expect(b.escritas).toEqual([]);
    expect(b.dia(HOJE)).toMatchObject({ usd_brl: 5.8, fonte: FONTE_MANUAL });
    expect(b.espelho()).toMatchObject({ usd_brl: 5.8 });
  });

  it("gravação do dia com erro dá falha_ao_gravar, e o espelho fica intocado", async () => {
    const b = bancoFalso({ custo: { id: 1, usd_brl: 5.5, cotado_em: "2026-12-08T18:05:00Z" } });
    b.falhar.add("platform_fx_rates:upsert");
    const r = await atualizarCotacao(b.cliente as never, origem("5.7"), AGORA);
    expect(r).toMatchObject({ gravado: false, motivo: "falha_ao_gravar" });
    expect(b.espelho()).toEqual({ id: 1, usd_brl: 5.5, cotado_em: "2026-12-08T18:05:00Z" });
  });

  it("às 01h UTC de 09/12 (22h de 08/12 em Brasília) grava o dia 2026-12-09", async () => {
    const b = estado.banco;
    const r = await atualizarCotacao(b.cliente as never, origem("5.6"), new Date("2026-12-09T01:00:00Z"));
    expect(r.dia).toBe("2026-12-09");
    expect(b.dia("2026-12-09")).toMatchObject({ usd_brl: 5.6 });
    expect(b.dia("2026-12-08")).toBeNull();
  });

  it("o handler sem o segredo dá 401, e a origem não é chamada", async () => {
    const buscar = vi.fn(async () => new Response("{}"));
    vi.stubGlobal("fetch", buscar);
    const res = await CRON(new NextRequest("http://localhost/api/v1/cron/cotacao-do-dolar"));
    expect(res.status).toBe(401);
    expect(buscar).not.toHaveBeenCalled();
    expect(estado.banco.escritas).toEqual([]);
  });
});

describe("⭐ a prova do defeito: a correção à mão vale para o dia e o cron não a desfaz", () => {
  it("PATCH 5,80 → cron no mesmo dia com 5,70 não mexe → no dia seguinte o cron grava normalmente", async () => {
    const b = bancoFalso({
      fx: [{ dia: HOJE, usd_brl: 5.7, fonte: "awesomeapi", capturado_em: "2026-12-09T12:05:00Z" }],
      custo: { id: 1, usd_brl: 5.7, cotado_em: "2026-12-09T12:05:00Z" },
    });
    estado.banco = b;

    const res = await PATCH(pedido("PATCH", { usd_brl: 5.8 }));
    expect(res.status).toBe(200);
    expect((await corpo(res)).data).toEqual({ usd_brl: 5.8, dia: HOJE });
    expect(b.dia(HOJE)).toMatchObject({ dia: HOJE, usd_brl: 5.8, fonte: "manual", capturado_em: AGORA.toISOString() });
    expect(b.espelho()).toMatchObject({ usd_brl: 5.8, cotado_em: AGORA.toISOString() });
    expect(estado.auditoria).toEqual([
      expect.objectContaining({ action: "platform_admin.ai_cotacao_definida", metadata: { usd_brl: 5.8, dia: HOJE } }),
    ]);

    const mesmoDia = await atualizarCotacao(b.cliente as never, origem("5.7"), new Date("2026-12-09T18:05:00Z"));
    expect(mesmoDia).toMatchObject({ dia: HOJE, gravado: false, motivo: "dia_lancado_a_mao" });
    expect(b.dia(HOJE)).toMatchObject({ usd_brl: 5.8, fonte: "manual" });
    expect(b.espelho()).toMatchObject({ usd_brl: 5.8 });

    const amanha = await atualizarCotacao(b.cliente as never, origem("5.65"), new Date("2026-12-10T00:05:00Z"));
    expect(amanha).toEqual({ dia: "2026-12-10", usd_brl: 5.65, gravado: true });
    expect(b.dia("2026-12-10")).toMatchObject({ usd_brl: 5.65, fonte: "awesomeapi" });
    expect(b.dia(HOJE)).toMatchObject({ usd_brl: 5.8, fonte: "manual" });
    expect(b.espelho()).toMatchObject({ usd_brl: 5.65 });
  });
});

describe("PATCH /api/v1/admin/ai-saldo (a cotação à mão)", () => {
  it("o bloqueio do modo suporte vem antes da plataforma", async () => {
    estado.bloqueioDeSuporte = new Response(JSON.stringify({ error: { code: "forbidden" } }), { status: 403 });
    const res = await PATCH(pedido("PATCH", { usd_brl: 5.8 }));
    expect(res.status).toBe(403);
    expect(estado.chamadas).toEqual({ leitura: 0, escrita: 0 });
    expect(estado.banco.escritas).toEqual([]);
  });

  it("usa a guarda de ESCRITA: o acesso só de leitura recebe a recusa nomeada", async () => {
    estado.recusaDaEscrita = new EscritaDePlatformAdminNegada("forbidden_scope");
    const res = await PATCH(pedido("PATCH", { usd_brl: 5.8 }));
    expect(res.status).toBe(403);
    expect((await corpo(res)).error?.code).toBe("forbidden_scope");
    expect(estado.chamadas.escrita).toBe(1);
    expect(estado.banco.escritas).toEqual([]);
  });

  it("mfa_required chega como é", async () => {
    estado.recusaDaEscrita = new EscritaDePlatformAdminNegada("mfa_required");
    const res = await PATCH(pedido("PATCH", { usd_brl: 5.8 }));
    expect(res.status).toBe(403);
    expect((await corpo(res)).error?.code).toBe("mfa_required");
  });

  for (const [rotulo, envio] of [
    ["0,4 (abaixo do piso do banco)", { usd_brl: 0.4 }],
    ["100 (no teto do banco)", { usd_brl: 100 }],
    ["cotado_em no futuro", { usd_brl: 5.8, cotado_em: "2026-12-10T15:00:00Z" }],
  ] as const) {
    it(`${rotulo} dá 422, sem gravar nada`, async () => {
      const res = await PATCH(pedido("PATCH", envio));
      expect(res.status).toBe(422);
      expect((await corpo(res)).error?.message).toBe("Cotação inválida.");
      expect(estado.banco.escritas).toEqual([]);
    });
  }

  it("cotado_em antigo grava o dia dele e não mexe no espelho", async () => {
    const b = bancoFalso({
      fx: [{ dia: "2026-12-05", usd_brl: 5.3, fonte: "awesomeapi", capturado_em: "2026-12-05T18:05:00Z" }],
      custo: { id: 1, usd_brl: 5.7, cotado_em: "2026-12-09T12:05:00Z" },
    });
    estado.banco = b;
    const res = await PATCH(pedido("PATCH", { usd_brl: 5.45, cotado_em: "2026-12-05T15:00:00Z" }));
    expect(res.status).toBe(200);
    expect(b.dia("2026-12-05")).toMatchObject({ usd_brl: 5.45, fonte: "manual" });
    expect(b.espelho()).toEqual({ id: 1, usd_brl: 5.7, cotado_em: "2026-12-09T12:05:00Z" });
    expect(estado.auditoria[0]?.metadata).toEqual({ usd_brl: 5.45, dia: "2026-12-05" });
  });

  it("falha ao gravar o dia: 500 e o espelho não muda", async () => {
    const b = bancoFalso({ custo: { id: 1, usd_brl: 5.7, cotado_em: "2026-12-09T12:05:00Z" } });
    b.falhar.add("platform_fx_rates:upsert");
    estado.banco = b;
    const res = await PATCH(pedido("PATCH", { usd_brl: 5.8 }));
    expect(res.status).toBe(500);
    expect((await corpo(res)).error?.message).toBe("Falha ao gravar a cotação.");
    expect(b.espelho()).toEqual({ id: 1, usd_brl: 5.7, cotado_em: "2026-12-09T12:05:00Z" });
    expect(estado.auditoria).toEqual([]);
  });
});

describe("GET /api/v1/admin/ai-saldo", () => {
  it("a recusa da plataforma volta como está", async () => {
    estado.recusaDaLeitura = new EscritaDePlatformAdminNegada("mfa_required");
    const res = await GET(pedido("GET"));
    expect(res.status).toBe(403);
    expect((await corpo(res)).error?.code).toBe("mfa_required");
  });

  it("sem espelho, cotacao: null; sem leitura no livro, saldo_usd é null, e não zero", async () => {
    estado.banco = bancoFalso({
      ledger: [{ id: OUTRO_ID, tipo: "recarga", amount_usd: 50, amount_brl: 290, occurred_at: "2026-12-01T12:00:00Z", note: null }],
    });
    const res = await GET(pedido("GET"));
    expect(res.status).toBe(200);
    const d = (await corpo(res)).data!;
    expect(d.cotacao).toBeNull();
    expect(d.saldo_usd).toBeNull();
    expect(d.leitura).toBeNull();
    expect(d.lancamentos).toEqual([
      { id: OUTRO_ID, tipo: "recarga", amount_usd: 50, amount_brl: 290, occurred_at: "2026-12-01T12:00:00Z", note: null },
    ]);
  });

  it("com espelho e leitura, devolve a cotação e o saldo derivado", async () => {
    estado.banco = bancoFalso({
      custo: { id: 1, usd_brl: 5.8, cotado_em: "2026-12-09T15:00:00Z" },
      ledger: [{ id: OUTRO_ID, tipo: "leitura", amount_usd: 100, amount_brl: null, occurred_at: "2026-12-01T12:00:00Z", note: null }],
    });
    estado.consumo = { ...estado.consumo, consumoDesdeLeituraUsd: 30 };
    const d = (await corpo(await GET(pedido("GET")))).data!;
    expect(d.cotacao).toEqual({ usd_brl: 5.8, cotado_em: "2026-12-09T15:00:00Z" });
    expect(d.saldo_usd).toBe(70);
  });
});

describe("POST /api/v1/admin/ai-saldo (lançamento no livro)", () => {
  it("suporte vem antes, depois a guarda de escrita", async () => {
    estado.bloqueioDeSuporte = new Response("{}", { status: 403 });
    expect((await POST(pedido("POST", { tipo: "leitura", amount_usd: 10 }))).status).toBe(403);
    expect(estado.chamadas).toEqual({ leitura: 0, escrita: 0 });

    estado.bloqueioDeSuporte = null;
    estado.recusaDaEscrita = new EscritaDePlatformAdminNegada("forbidden_scope");
    const res = await POST(pedido("POST", { tipo: "leitura", amount_usd: 10 }));
    expect(res.status).toBe(403);
    expect((await corpo(res)).error?.code).toBe("forbidden_scope");
    expect(estado.banco.escritas).toEqual([]);
  });

  it("corpo inválido dá 422 \"Lançamento inválido.\"", async () => {
    const res = await POST(pedido("POST", { tipo: "saque", amount_usd: 10 }));
    expect(res.status).toBe(422);
    expect((await corpo(res)).error?.message).toBe("Lançamento inválido.");
    expect(estado.banco.escritas).toEqual([]);
  });

  it("occurred_at no futuro dá 422", async () => {
    const res = await POST(pedido("POST", { tipo: "recarga", amount_usd: 10, occurred_at: "2026-12-10T15:00:00Z" }));
    expect(res.status).toBe(422);
    expect(estado.banco.escritas).toEqual([]);
  });

  it("amount_brl numa leitura vira null", async () => {
    const res = await POST(pedido("POST", { tipo: "leitura", amount_usd: 80, amount_brl: 400 }));
    expect(res.status).toBe(200);
    expect(estado.banco.tabelas.platform_ai_ledger[0]).toMatchObject({ tipo: "leitura", amount_usd: 80, amount_brl: null });
  });

  it("ok grava e audita platform_admin.ai_saldo_lancado com o valor", async () => {
    const res = await POST(pedido("POST", { tipo: "recarga", amount_usd: 50, amount_brl: 290, occurred_at: "2026-12-08T12:00:00Z" }));
    expect(res.status).toBe(200);
    const linha = estado.banco.tabelas.platform_ai_ledger[0];
    expect(linha).toMatchObject({ tipo: "recarga", amount_usd: 50, amount_brl: 290, occurred_at: "2026-12-08T12:00:00Z", note: null });
    expect((await corpo(res)).data).toMatchObject({ id: linha.id, tipo: "recarga" });
    expect(estado.auditoria).toEqual([
      expect.objectContaining({
        action: "platform_admin.ai_saldo_lancado",
        metadata: { tipo: "recarga", amount_usd: 50, id: linha.id },
      }),
    ]);
  });
});

describe("DELETE /api/v1/admin/ai-saldo/[id]", () => {
  const LANCAMENTO = { id: OUTRO_ID, tipo: "recarga", amount_usd: 50, amount_brl: 290, occurred_at: "2026-12-01T12:00:00Z", note: null };
  const apagar = (id: string) =>
    DELETE(pedido("DELETE", undefined, `http://localhost/api/v1/admin/ai-saldo/${id}`), { params: Promise.resolve({ id }) });

  it("suporte vem antes, depois a guarda de escrita", async () => {
    estado.banco = bancoFalso({ ledger: [LANCAMENTO] });
    estado.bloqueioDeSuporte = new Response("{}", { status: 403 });
    expect((await apagar(OUTRO_ID)).status).toBe(403);
    expect(estado.chamadas).toEqual({ leitura: 0, escrita: 0 });

    estado.bloqueioDeSuporte = null;
    estado.recusaDaEscrita = new EscritaDePlatformAdminNegada("mfa_required");
    const res = await apagar(OUTRO_ID);
    expect(res.status).toBe(403);
    expect((await corpo(res)).error?.code).toBe("mfa_required");
    expect(estado.banco.tabelas.platform_ai_ledger).toHaveLength(1);
  });

  it("id que não é uuid dá 422", async () => {
    const res = await apagar("nao-e-uuid");
    expect(res.status).toBe(422);
    expect(estado.banco.escritas).toEqual([]);
  });

  it("lançamento que não existe dá 404, sem apagar", async () => {
    estado.banco = bancoFalso({ ledger: [LANCAMENTO] });
    const res = await apagar("00000000-0000-4000-8000-00000000dead");
    expect(res.status).toBe(404);
    expect(estado.banco.escritas).toEqual([]);
    expect(estado.banco.tabelas.platform_ai_ledger).toHaveLength(1);
  });

  it("ok apaga e audita com o que era", async () => {
    estado.banco = bancoFalso({ ledger: [LANCAMENTO] });
    const res = await apagar(OUTRO_ID);
    expect(res.status).toBe(200);
    expect(estado.banco.tabelas.platform_ai_ledger).toEqual([]);
    expect(estado.auditoria).toEqual([
      expect.objectContaining({
        action: "platform_admin.ai_saldo_lancamento_apagado",
        metadata: { id: OUTRO_ID, tipo: "recarga", amount_usd: 50, occurred_at: "2026-12-01T12:00:00Z" },
      }),
    ]);
  });
});

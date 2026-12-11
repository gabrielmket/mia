import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * FORK MIA (MIA-648) · O NÚMERO POR QR "CONECTADO" QUE NÃO RECEBE A TEMPO.
 *
 * Medido na MIA-647: um número por QR seguiu `WORKING` e recebeu todas as
 * entradas de 14 a 18 h depois, sem aviso. Aqui se prende:
 *
 *   1. a régua pura (`julgarEntradas`): 3 ou mais entradas, todas com mais de
 *      30 min entre `sent_at` e `created_at`, acusam; uma em dia solta; menos
 *      de 3 não acusam, mas seguram o defeito já gravado; o histórico
 *      importado não conta;
 *   2. a sonda (`completarComAEntrada`): só número por QR de pé e sem outro
 *      defeito; leitura que falha não acusa nem solta;
 *   3. a ROTA do vigia de verdade, com o transporte dublado: o número atrasado
 *      grava o motivo `numero_nao_recebe_mensagens`; o normal e o sem entrada
 *      não gravam nada;
 *   4. o aviso: mesmo episódio e título do "não recebe" oficial, corpo que não
 *      fala da Meta;
 *   5. `sincronizarSaudeDaConexao`: o "sem medida" (o webhook de status) não
 *      fecha o aviso do próprio defeito, mas fecha a queda.
 *
 * Dado fictício: nenhum número, nome ou empresa de verdade.
 */

const SEGREDO = "segredo-do-vigia-da-entrada";

vi.mock("@/lib/env", () => ({
  env: { INTERNAL_CRON_SECRET: SEGREDO, INTERNAL_SECRET: "" },
}));

vi.mock("@/lib/logger", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

/** O transporte responde `WORKING`: é o caso medido, o número "conectado". */
vi.mock("@/lib/waha/client", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  getWahaClient: () => ({ getSessionQr: async () => ({ status: "WORKING" }) }),
}));

const sincronizou = vi.fn();
vi.mock("@/lib/channels/health", async (importOriginal) => {
  const real = await importOriginal<Record<string, unknown>>();
  return {
    ...real,
    sincronizarSaudeDaConexao: (...args: unknown[]) => {
      sincronizou(...args);
      return Promise.resolve("avisado");
    },
    // O real, para o caso 5 (o dublê acima é só da rota).
    sincronizarDeVerdade: real.sincronizarSaudeDaConexao,
  };
});

import {
  ATRASO_MS,
  JANELA_MS,
  MINIMO_PARA_ACUSAR,
  completarComAEntrada,
  julgarEntradas,
  type EntradaMedida,
} from "@/lib/channels/entrada-atrasada";
import { DETALHE_NAO_RECEBE, avisoDaConexao } from "@/lib/channels/health";
import * as saudeDosCanais from "@/lib/channels/health";

const AGORA = Date.parse("2026-12-06T12:00:00.000Z");
const min = (n: number) => n * 60_000;

/** Uma entrada que chegou `chegouHaMin` minutos atrás, `atrasoMin` minutos depois de enviada. */
function entrada(chegouHaMin: number, atrasoMin: number, importado: string | null = null): EntradaMedida {
  const chegou = AGORA - min(chegouHaMin);
  return {
    sent_at: new Date(chegou - min(atrasoMin)).toISOString(),
    created_at: new Date(chegou).toISOString(),
    importado,
  };
}
const atrasada = (chegouHaMin: number) => entrada(chegouHaMin, 15 * 60); // 15 h, como o medido
const emDia = (chegouHaMin: number) => entrada(chegouHaMin, 0.2);

describe("a régua (julgarEntradas)", () => {
  it("os números escolhidos: 48 h de janela, 30 min de atraso, 3 entradas para acusar", () => {
    expect(JANELA_MS).toBe(48 * 3_600_000);
    expect(ATRASO_MS).toBe(30 * 60_000);
    expect(MINIMO_PARA_ACUSAR).toBe(3);
  });

  it("⭐ 3 entradas, todas atrasadas: acusa", () => {
    expect(julgarEntradas([atrasada(10), atrasada(300), atrasada(900)], false)).toBe("atrasada");
  });

  it("⭐ número normal (todas em dia): não acusa", () => {
    expect(julgarEntradas([emDia(10), emDia(300), emDia(900)], false)).toBe("em_dia");
  });

  it("⭐ número sem entrada: não acusa — e solta o que estava gravado", () => {
    expect(julgarEntradas([], false)).toBe("em_dia");
    expect(julgarEntradas([], true)).toBe("em_dia");
  });

  it("uma entrada em dia no meio das atrasadas basta: o número recebe", () => {
    expect(julgarEntradas([atrasada(10), emDia(60), atrasada(300), atrasada(900)], false)).toBe("em_dia");
    expect(julgarEntradas([atrasada(10), emDia(60)], true)).toBe("em_dia");
  });

  it("1 ou 2 atrasadas não acusam (uma queda só entrega tudo atrasado de uma vez)", () => {
    expect(julgarEntradas([atrasada(10)], false)).toBe("em_dia");
    expect(julgarEntradas([atrasada(10), atrasada(20)], false)).toBe("em_dia");
  });

  it("com o defeito já gravado, 1 atrasada e nenhuma em dia segue acusando (sem pisca-pisca)", () => {
    expect(julgarEntradas([atrasada(10)], true)).toBe("atrasada");
  });

  it("30 min exatos ainda é em dia; 31 é atraso", () => {
    const trinta = [entrada(1, 30), entrada(2, 30), entrada(3, 30)];
    const trintaEUm = [entrada(1, 31), entrada(2, 31), entrada(3, 31)];
    expect(julgarEntradas(trinta, false)).toBe("em_dia");
    expect(julgarEntradas(trintaEUm, false)).toBe("atrasada");
  });

  it("o histórico importado (acervo, recuperação de quedas) não conta para nenhum lado", () => {
    const importadas = [entrada(1, 3000, "true"), entrada(2, 3000, "true"), entrada(3, 3000, "true")];
    expect(julgarEntradas(importadas, false)).toBe("em_dia");
    expect(julgarEntradas([...importadas, atrasada(5), atrasada(6)], false)).toBe("em_dia");
    expect(julgarEntradas([entrada(1, 0, "true"), atrasada(5), atrasada(6), atrasada(7)], false)).toBe("atrasada");
  });

  it("carimbo ilegível não prova nada", () => {
    const tortas = [{ sent_at: null, created_at: null }, { sent_at: "x", created_at: "y" }];
    expect(julgarEntradas([...tortas, atrasada(1), atrasada(2)], false)).toBe("em_dia");
  });
});

/** Um banco de mentira só com `messages`, que lembra o que foi pedido. */
function bancoDasEntradas(linhas: EntradaMedida[], erro: { message: string } | null = null) {
  const pedidos: Array<{ tabela: string; filtros: Array<[string, unknown[]]> }> = [];
  const admin = {
    from(tabela: string) {
      const pedido = { tabela, filtros: [] as Array<[string, unknown[]]> };
      pedidos.push(pedido);
      const cadeia: Record<string, unknown> = {};
      for (const m of ["select", "eq", "gte", "order"]) {
        cadeia[m] = (...args: unknown[]) => {
          pedido.filtros.push([m, args]);
          return cadeia;
        };
      }
      cadeia.limit = async () => ({ data: erro ? null : linhas, error: erro });
      return cadeia;
    },
  };
  return { admin: admin as never, pedidos };
}

const SESSAO_QR = { id: "sess-qr", organization_id: "org-ficticia", provider: "waha", status_reason: null };
const DE_PE = { reachable: true, status: "WORKING", detail: null };

describe("a sonda (completarComAEntrada)", () => {
  it("⭐ número por QR de pé com as entradas atrasadas: acusa o \"não recebe\", marcado como atraso", async () => {
    const { admin, pedidos } = bancoDasEntradas([atrasada(10), atrasada(300), atrasada(900)]);
    const r = await completarComAEntrada(admin, SESSAO_QR, DE_PE, AGORA);
    expect(r).toEqual({ ...DE_PE, detail: DETALHE_NAO_RECEBE, entradaAtrasada: true });
    // Só as entradas DESTE número, nesta empresa, que chegaram nas últimas 48 h.
    expect(pedidos).toHaveLength(1);
    expect(pedidos[0]!.tabela).toBe("messages");
    expect(pedidos[0]!.filtros).toEqual(
      expect.arrayContaining([
        ["eq", ["organization_id", "org-ficticia"]],
        ["eq", ["channel_session_id", "sess-qr"]],
        ["eq", ["direction", "inbound"]],
        ["gte", ["created_at", new Date(AGORA - JANELA_MS).toISOString()]],
      ]),
    );
  });

  it("número por QR normal: a saúde volta como veio", async () => {
    const { admin } = bancoDasEntradas([emDia(10), emDia(300), emDia(900)]);
    expect(await completarComAEntrada(admin, SESSAO_QR, DE_PE, AGORA)).toEqual(DE_PE);
  });

  it("número por QR sem entrada: a saúde volta como veio", async () => {
    const { admin } = bancoDasEntradas([]);
    expect(await completarComAEntrada(admin, SESSAO_QR, DE_PE, AGORA)).toEqual(DE_PE);
  });

  it("leitura que falha: nem acusa nem solta (\"sem medida\")", async () => {
    const { admin } = bancoDasEntradas([], { message: "statement timeout" });
    const r = await completarComAEntrada(admin, SESSAO_QR, DE_PE, AGORA);
    expect(r).toEqual({ ...DE_PE, defeitosSemMedida: ["nao_recebe"] });
  });

  it("o defeito gravado segura a acusação com uma entrada só", async () => {
    const { admin } = bancoDasEntradas([atrasada(10)]);
    const gravado = { ...SESSAO_QR, status_reason: DETALHE_NAO_RECEBE };
    expect((await completarComAEntrada(admin, gravado, DE_PE, AGORA)).detail).toBe(DETALHE_NAO_RECEBE);
  });

  it("não pergunta ao banco quando não cabe: canal oficial, número caído, sem resposta, outro defeito", async () => {
    const { admin, pedidos } = bancoDasEntradas([atrasada(10), atrasada(20), atrasada(30)]);
    const oficial = { ...SESSAO_QR, provider: "zernio" };
    expect(await completarComAEntrada(admin, oficial, DE_PE, AGORA)).toEqual(DE_PE);
    const caido = { reachable: true, status: "FAILED", detail: null };
    expect(await completarComAEntrada(admin, SESSAO_QR, caido, AGORA)).toEqual(caido);
    const semResposta = { reachable: false, status: null, detail: "timeout" };
    expect(await completarComAEntrada(admin, SESSAO_QR, semResposta, AGORA)).toEqual(semResposta);
    const outro = { ...DE_PE, detail: "envio_restrito_131042" };
    expect(await completarComAEntrada(admin, SESSAO_QR, outro, AGORA)).toEqual(outro);
    expect(pedidos).toHaveLength(0);
  });
});

// ─── 3. a rota do vigia, de verdade ─────────────────────────────────────────

let sessoes: Array<Record<string, unknown>> = [];
let entradas: EntradaMedida[] = [];
const updates: Array<{ tabela: string; patch: Record<string, unknown> }> = [];
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: (tabela: string) => {
      const cadeia: Record<string, unknown> = {};
      // `not`, `lte` e o `event_log`: a régua do silêncio (MIA-814) lê também.
      for (const m of ["select", "is", "eq", "not", "gte", "lte", "order"]) cadeia[m] = () => cadeia;
      cadeia.update = (patch: Record<string, unknown>) => {
        updates.push({ tabela, patch });
        return cadeia;
      };
      cadeia.upsert = async () => ({ data: null, error: null });
      cadeia.limit = async () => ({
        data: tabela === "messages" ? entradas : tabela === "event_log" ? [] : sessoes,
        error: null,
      });
      cadeia.maybeSingle = async () => ({ data: tabela === "organizations" ? { locale: "pt-BR" } : null, error: null });
      return cadeia;
    },
  }),
}));

function sessaoPorQr(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "sess-qr",
    organization_id: "org-ficticia",
    status: "WORKING",
    status_reason: null,
    display_name: "Vendas",
    phone_number: "5511900000001",
    archived_at: null,
    consecutive_health_fails: 0,
    last_status_change_at: new Date(Date.now() - min(20)).toISOString(),
    metadata: {},
    provider: "waha",
    waha_session_name: "org_ficticia_vendas",
    meta_phone_number_id: null,
    zernio_account_id: null,
    datafy_phone_number_id: null,
    ...over,
  };
}

/** Entradas relativas ao relógio real: a rota usa `Date.now()`. */
function entradaAgora(chegouHaMin: number, atrasoMin: number): EntradaMedida {
  const chegou = Date.now() - min(chegouHaMin);
  return { sent_at: new Date(chegou - min(atrasoMin)).toISOString(), created_at: new Date(chegou).toISOString() };
}

async function rodar() {
  const { GET } = await import("@/app/api/v1/cron/channel-health/route");
  const res = await GET({ headers: new Headers({ authorization: `Bearer ${SEGREDO}` }) } as never);
  return res.status;
}

const motivosGravados = () =>
  updates.filter((u) => u.tabela === "channel_sessions" && "status_reason" in u.patch).map((u) => u.patch.status_reason);

describe("a rota do vigia (channel-health) com o número por QR", () => {
  beforeEach(async () => {
    // O contexto da empresa fica guardado 4 min (MIA-814): cada caso começa sem ele.
    const { esquecerContextosDasEmpresas } = await import("@/lib/channels/entrada-calada");
    esquecerContextosDasEmpresas();
    vi.clearAllMocks();
    sessoes = [];
    entradas = [];
    updates.length = 0;
  });

  it("⭐ número com as entradas atrasadas: grava o motivo \"não recebe\" e pede o aviso, sem mudar o status", async () => {
    sessoes = [sessaoPorQr()];
    entradas = [entradaAgora(10, 900), entradaAgora(300, 840), entradaAgora(900, 1000)];
    expect(await rodar()).toBe(200);
    expect(motivosGravados()).toEqual([DETALHE_NAO_RECEBE]);
    expect(updates.some((u) => "status" in u.patch)).toBe(false);
    expect(sincronizou).toHaveBeenCalledTimes(1);
    const [, , saude] = sincronizou.mock.calls[0]!;
    expect(saude).toMatchObject({ reachable: true, status: "WORKING", detail: DETALHE_NAO_RECEBE, entradaAtrasada: true });
  });

  it("⭐ número normal: nenhuma escrita de motivo, aviso sem defeito", async () => {
    sessoes = [sessaoPorQr()];
    entradas = [entradaAgora(10, 0.1), entradaAgora(300, 0.2), entradaAgora(900, 0.1)];
    expect(await rodar()).toBe(200);
    expect(motivosGravados()).toEqual([]);
    const [, , saude] = sincronizou.mock.calls[0]!;
    expect(saude).toMatchObject({ detail: null });
  });

  it("⭐ número sem entrada: não acusa", async () => {
    sessoes = [sessaoPorQr()];
    entradas = [];
    expect(await rodar()).toBe(200);
    expect(motivosGravados()).toEqual([]);
  });

  it("⭐ (MIA-814) número em dia pelo atraso, mas calado 10 h úteis fora do normal: grava o mesmo motivo", async () => {
    // Relógio parado numa quarta às 18h de São Paulo: as horas úteis dependem da hora.
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const agora = Date.parse("2026-12-09T18:00:00-03:00");
      vi.setSystemTime(agora);
      sessoes = [sessaoPorQr()];
      // Uma entrada em dia a cada 40 min, das 8h às 19h40, nos dias úteis até hoje às 8h.
      entradas = [];
      for (let t = agora - min(10 * 60); t >= agora - 14 * 24 * 3_600_000; t -= min(40)) {
        const local = new Date(t - 3 * 3_600_000);
        const h = local.getUTCHours();
        if (local.getUTCDay() !== 0 && h >= 8 && h < 20) {
          entradas.push({ sent_at: new Date(t - 5_000).toISOString(), created_at: new Date(t).toISOString() });
        }
      }
      expect(await rodar()).toBe(200);
      expect(motivosGravados()).toEqual([DETALHE_NAO_RECEBE]);
      const [, , saude] = sincronizou.mock.calls[0]!;
      expect(saude).toMatchObject({ status: "WORKING", detail: DETALHE_NAO_RECEBE, entradaAtrasada: true });
    } finally {
      vi.useRealTimers();
    }
  });

  it("o número volta a receber em dia: o vigia limpa o motivo que ele gravou", async () => {
    sessoes = [sessaoPorQr({ status_reason: DETALHE_NAO_RECEBE })];
    entradas = [entradaAgora(5, 0.1), entradaAgora(300, 900)];
    expect(await rodar()).toBe(200);
    expect(motivosGravados()).toEqual([null]);
  });
});

// ─── 4. o aviso ─────────────────────────────────────────────────────────────

describe("o aviso do número por QR que não recebe a tempo", () => {
  const NAO_RECEBE = { reachable: true, status: "WORKING", detail: DETALHE_NAO_RECEBE };

  it("⭐ mesmo episódio, mesmo crítico e mesmo título do oficial; o corpo fala do atraso, não da Meta", () => {
    const qr = avisoDaConexao({ ...NAO_RECEBE, entradaAtrasada: true }, "Vendas");
    const oficial = avisoDaConexao(NAO_RECEBE, "Vendas");
    expect(qr).toMatchObject({ kind: "channel_number_alert", severity: "critical", episodio: "NAO_RECEBE" });
    expect(qr!.title).toBe(oficial!.title);
    expect(qr!.body).toContain("30 minutos de atraso");
    expect(qr!.body).not.toContain("Meta");
    expect(oficial!.body).toContain("A Meta informa");
  });

  it("no idioma da organização — espanhol", () => {
    const a = avisoDaConexao({ ...NAO_RECEBE, entradaAtrasada: true }, "Vendas", "es");
    expect(a!.body).toContain("30 minutos de retraso");
  });
});

// ─── 5. quem fecha o aviso ──────────────────────────────────────────────────

/** `channel_session_health` e `agent_inbox_items` de mentira, para a regra real. */
function bancoDoAviso(escalado: string | null) {
  const escritas: Array<{ tabela: string; op: string; payload: unknown }> = [];
  const admin = {
    from(tabela: string) {
      const cadeia: Record<string, unknown> = {};
      for (const m of ["select", "eq"]) cadeia[m] = () => cadeia;
      cadeia.maybeSingle = async () => ({ data: { escalated_status: escalado }, error: null });
      cadeia.update = (payload: unknown) => {
        escritas.push({ tabela, op: "update", payload });
        return cadeia;
      };
      cadeia.insert = async (payload: unknown) => {
        escritas.push({ tabela, op: "insert", payload });
        return { data: null, error: null };
      };
      cadeia.upsert = async (payload: unknown) => {
        escritas.push({ tabela, op: "upsert", payload });
        return { data: null, error: null };
      };
      cadeia.then = (ok: (v: unknown) => unknown) => ok({ data: null, error: null });
      return cadeia;
    },
  };
  return { admin: admin as never, escritas };
}

type Sincronizar = typeof saudeDosCanais.sincronizarSaudeDaConexao;
const sincronizarDeVerdade = (saudeDosCanais as unknown as { sincronizarDeVerdade: Sincronizar }).sincronizarDeVerdade;

describe("o \"sem medida\" do webhook de status não fecha o aviso do próprio defeito", () => {
  const sessao = {
    id: "sess-qr",
    organization_id: "org-ficticia",
    status: "WORKING",
    phone_number: "5511900000001",
    status_reason: DETALHE_NAO_RECEBE,
  };
  const DO_WEBHOOK = { reachable: true, status: "WORKING", detail: null, defeitosSemMedida: ["nao_recebe" as const] };

  it("⭐ reconexão (WORKING de novo) com o \"não recebe\" aberto: não fecha", async () => {
    const { admin, escritas } = bancoDoAviso("NAO_RECEBE");
    expect(await sincronizarDeVerdade(admin, sessao, DO_WEBHOOK, "Vendas")).toBe("sem_mudanca");
    expect(escritas).toEqual([]);
  });

  it("a volta de uma queda (STOPPED → WORKING) fecha a queda, mesmo com o defeito gravado", async () => {
    const { admin, escritas } = bancoDoAviso("STOPPED");
    expect(await sincronizarDeVerdade(admin, sessao, DO_WEBHOOK, "Vendas")).toBe("resolvido");
    expect(escritas.some((e) => e.tabela === "agent_inbox_items" && e.op === "update")).toBe(true);
  });

  it("controle: a varredura que mede e vem limpa fecha o \"não recebe\"", async () => {
    const { admin } = bancoDoAviso("NAO_RECEBE");
    const limpa = { reachable: true, status: "WORKING", detail: null };
    expect(await sincronizarDeVerdade(admin, sessao, limpa, "Vendas")).toBe("resolvido");
  });
});

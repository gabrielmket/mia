import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * FORK MIA (MIA-648) · O ESTADO DA SESSÃO PARA DE SER REGRAVADO POR EVENTO
 * VELHO OU REPETIDO.
 *
 * Medido na MIA-647: em 04/12 o WAHA reenviou fora de ordem (o `STARTING` das
 * 04:21:24 chegou depois do `WORKING` das 04:21:29) e o `STARTING` velho ficou
 * gravado em números que estavam de pé; e `last_status_change_at` era regravado
 * a cada evento, até o repetido. Aqui o evento entra por `dispatchWahaEvent`
 * (o roteador que a rota do webhook e o replay chamam) contra uma
 * `channel_sessions` de mentira que APLICA o UPDATE com o filtro de hora, como
 * o PostgREST aplicaria.
 */

vi.mock("@/lib/audit", () => ({ audit: vi.fn() }));
vi.mock("@/lib/logger", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

const sincronizou = vi.fn();
vi.mock("@/lib/channels/health", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  sincronizarSaudeDaConexao: (...args: unknown[]) => {
    sincronizou(...args);
    return Promise.resolve("sem_mudanca");
  },
}));

import { dispatchWahaEvent, type WahaEnvelope } from "@/lib/waha/ingest";
import { eventoMaisVelhoQueOAplicado, horaDoEventoDeStatus } from "@/lib/waha/ordem-do-status";

const COLUNA = "mia_status_do_evento_em";

/** A linha do banco. Os UPDATEs que passam no filtro são aplicados nela. */
let linha: Record<string, unknown> = {};
/** O que a leitura de `handleSessionStatus` devolve; por padrão, a própria linha. */
let leituraVelha: Record<string, unknown> | null = null;
const updates: Array<{ patch: Record<string, unknown>; aplicado: boolean; filtroDeHora: string | null }> = [];

function reiniciar(over: Record<string, unknown> = {}): void {
  linha = {
    id: "sess-1",
    organization_id: "org-ficticia",
    status: "WORKING",
    status_reason: null,
    display_name: "Vendas",
    phone_number: "5511900000001",
    last_status_change_at: "2026-12-04T03:00:00.000Z",
    is_warmup_complete: true,
    warmup_started_at: "2026-11-01T00:00:00.000Z",
    [COLUNA]: null,
    ...over,
  };
  leituraVelha = null;
  updates.length = 0;
  sincronizou.mockClear();
}

/** O `or(col.is.null,col.lte.<hora>)` que o ingest manda, avaliado contra a linha. */
function passaNoFiltro(filtro: string | null): boolean {
  if (!filtro) return true;
  const m = new RegExp(`^${COLUNA}\\.is\\.null,${COLUNA}\\.lte\\.(.+)$`).exec(filtro);
  const aplicada = linha[COLUNA] as string | null;
  if (!m) throw new Error(`filtro de hora inesperado: ${filtro}`);
  return aplicada == null || Date.parse(aplicada) <= Date.parse(m[1]!);
}

function sessoes(): Record<string, unknown> {
  let patch: Record<string, unknown> | null = null;
  let filtroDeHora: string | null = null;
  const executar = () => {
    const aplicado = passaNoFiltro(filtroDeHora);
    updates.push({ patch: patch!, aplicado, filtroDeHora });
    if (aplicado) Object.assign(linha, patch);
    return { data: aplicado ? [{ id: linha.id }] : [], error: null };
  };
  const cadeia: Record<string, unknown> = {
    select: () => cadeia,
    eq: () => cadeia,
    is: () => cadeia,
    neq: () => cadeia,
    or: (f: string) => {
      filtroDeHora = f;
      return cadeia;
    },
    update: (p: Record<string, unknown>) => {
      patch = p;
      // O `.select("id")` depois do UPDATE executa; sem ele, o `await` executa.
      cadeia.select = async () => executar();
      return cadeia;
    },
    maybeSingle: async () => ({ data: { ...(leituraVelha ?? linha) }, error: null }),
    then: (ok: (v: unknown) => unknown) => ok(patch ? executar() : { data: null, error: null }),
  };
  return cadeia;
}

const admin = {
  from: (tabela: string) => {
    if (tabela === "channel_sessions") return sessoes();
    const qualquer: Record<string, unknown> = new Proxy(
      {},
      {
        get(_a, prop) {
          if (prop === "maybeSingle") return async () => ({ data: null, error: null });
          if (prop === "then") return (ok: (v: unknown) => unknown) => ok({ data: null, error: null });
          return () => qualquer;
        },
      },
    );
    return qualquer;
  },
  rpc: async () => ({ data: null, error: null }),
} as never;

/** A sessão como a ROTA a guarda (memória de 30 s): pode estar velha. */
function sessaoDaRota(over: Record<string, unknown> = {}): never {
  return { ...linha, ...over } as never;
}

const H = (hms: string) => Date.parse(`2026-12-04T${hms}.000Z`);

function evento(status: string, timestamp?: number): WahaEnvelope {
  return {
    event: "session.status",
    session: "org_ficticia_vendas",
    payload: { status },
    ...(timestamp === undefined ? {} : { timestamp }),
  } as WahaEnvelope;
}

async function despacha(env: WahaEnvelope, rota: Record<string, unknown> = {}): Promise<void> {
  await dispatchWahaEvent(admin, sessaoDaRota(rota), env, "req-teste");
}

describe("a hora do evento (ordem-do-status)", () => {
  it("lê o timestamp do envelope em ms (medido), e também em s e ns", () => {
    expect(horaDoEventoDeStatus({ timestamp: H("04:21:29") })).toBe("2026-12-04T04:21:29.000Z");
    expect(horaDoEventoDeStatus({ timestamp: H("04:21:29") / 1000 })).toBe("2026-12-04T04:21:29.000Z");
    expect(horaDoEventoDeStatus({ timestamp: H("04:21:29") * 1e6 })).toBe("2026-12-04T04:21:29.000Z");
  });

  it("sem hora legível: null (e nada é descartado)", () => {
    expect(horaDoEventoDeStatus({})).toBeNull();
    expect(horaDoEventoDeStatus({ timestamp: "ontem" })).toBeNull();
    expect(horaDoEventoDeStatus({ timestamp: -1 })).toBeNull();
    expect(horaDoEventoDeStatus(null)).toBeNull();
    expect(eventoMaisVelhoQueOAplicado(null, "2026-12-04T04:21:29.000Z")).toBe(false);
    expect(eventoMaisVelhoQueOAplicado("2026-12-04T04:21:24.000Z", null)).toBe(false);
  });

  it("a mesma hora não é mais velha; um ms antes é", () => {
    const t = "2026-12-04T04:21:29.000Z";
    expect(eventoMaisVelhoQueOAplicado(t, t)).toBe(false);
    expect(eventoMaisVelhoQueOAplicado("2026-12-04T04:21:28.999Z", t)).toBe(true);
  });
});

describe("handleSessionStatus na ordem dos eventos", () => {
  beforeEach(() => reiniciar());

  it("⭐ o caso de 04/12: o STARTING velho que chega depois do WORKING novo é ignorado inteiro", async () => {
    reiniciar({ status: "STARTING", [COLUNA]: "2026-12-04T04:21:20.000Z" });
    await despacha(evento("WORKING", H("04:21:29")));
    expect(linha.status).toBe("WORKING");
    expect(linha[COLUNA]).toBe("2026-12-04T04:21:29.000Z");

    const carimbo = linha.last_status_change_at;
    updates.length = 0;
    sincronizou.mockClear();
    await despacha(evento("STARTING", H("04:21:24")));

    expect(linha.status).toBe("WORKING");
    expect(linha.last_status_change_at).toBe(carimbo);
    expect(linha[COLUNA]).toBe("2026-12-04T04:21:29.000Z");
    // Nem UPDATE, nem aviso.
    expect(updates).toEqual([]);
    expect(sincronizou).not.toHaveBeenCalled();
  });

  it("⭐ evento repetido (o WORKING da reconexão de 50 min) não mexe no last_status_change_at", async () => {
    reiniciar({ status: "WORKING", [COLUNA]: "2026-12-04T03:00:00.000Z" });
    await despacha(evento("WORKING", H("03:50:00")));

    expect(updates).toHaveLength(1);
    expect(updates[0]!.patch).not.toHaveProperty("last_status_change_at");
    expect(updates[0]!.patch).toMatchObject({ status: "WORKING", [COLUNA]: "2026-12-04T03:50:00.000Z" });
    expect(linha.last_status_change_at).toBe("2026-12-04T03:00:00.000Z");
  });

  it("transição de verdade carimba (o ciclo WORKING → STARTING → WORKING continua gravado)", async () => {
    reiniciar({ status: "WORKING", [COLUNA]: "2026-12-04T03:00:00.000Z" });
    await despacha(evento("STARTING", H("03:50:00")));
    expect(linha.status).toBe("STARTING");
    expect(linha.last_status_change_at).not.toBe("2026-12-04T03:00:00.000Z");

    const carimboDoStarting = "2026-12-04T03:50:00.500Z";
    linha.last_status_change_at = carimboDoStarting;
    await despacha(evento("WORKING", H("03:50:02")));
    expect(linha.status).toBe("WORKING");
    expect(linha.last_status_change_at).not.toBe(carimboDoStarting);
  });

  it("o status de referência é o do BANCO, não o da linha que a rota guarda por 30 s", async () => {
    // A rota ainda acha que é WORKING; o banco já está em STARTING.
    reiniciar({ status: "STARTING", [COLUNA]: "2026-12-04T03:50:00.000Z" });
    await despacha(evento("WORKING", H("03:50:02")), { status: "WORKING" });
    expect(updates[0]!.patch).toHaveProperty("last_status_change_at");
  });

  it("dois eventos ao mesmo tempo: o que leu antes do outro gravar perde no UPDATE e não avisa", async () => {
    // O banco já tem o evento das 04:21:29; esta leitura é de antes dele.
    reiniciar({ status: "WORKING", [COLUNA]: "2026-12-04T04:21:29.000Z" });
    leituraVelha = { ...linha, status: "STARTING", [COLUNA]: "2026-12-04T04:21:20.000Z" };
    await despacha(evento("STARTING", H("04:21:24")));

    expect(updates).toHaveLength(1);
    expect(updates[0]!.aplicado).toBe(false);
    expect(linha.status).toBe("WORKING");
    expect(sincronizou).not.toHaveBeenCalled();
  });

  it("evento sem hora segue o caminho de sempre: aplica, sem filtro e sem gravar hora", async () => {
    reiniciar({ status: "STARTING", [COLUNA]: "2026-12-04T04:21:29.000Z" });
    await despacha(evento("WORKING"));
    expect(linha.status).toBe("WORKING");
    expect(updates[0]!.filtroDeHora).toBeNull();
    expect(updates[0]!.patch).not.toHaveProperty(COLUNA);
    expect(sincronizou).toHaveBeenCalledTimes(1);
  });

  it("primeiro evento com hora (coluna vazia): aplica e passa a gravar a hora", async () => {
    reiniciar({ status: "STARTING", [COLUNA]: null });
    await despacha(evento("WORKING", H("04:21:29")));
    expect(linha.status).toBe("WORKING");
    expect(linha[COLUNA]).toBe("2026-12-04T04:21:29.000Z");
  });

  it("o aviso recebe o motivo gravado e o \"não recebe\" como sem medida (a reconexão não fecha o aviso)", async () => {
    reiniciar({ status: "WORKING", status_reason: "numero_nao_recebe_mensagens" });
    await despacha(evento("WORKING", H("05:00:00")));
    expect(sincronizou).toHaveBeenCalledTimes(1);
    const [, sessao, saude] = sincronizou.mock.calls[0]!;
    expect(sessao).toMatchObject({ status: "WORKING", status_reason: "numero_nao_recebe_mensagens" });
    expect(saude).toEqual({ reachable: true, status: "WORKING", detail: null, defeitosSemMedida: ["nao_recebe"] });
  });
});

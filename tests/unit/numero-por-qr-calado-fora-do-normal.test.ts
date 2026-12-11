import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * FORK MIA (MIA-814, desenho MIA-804) · O NÚMERO POR QR "CONECTADO" QUE PAROU DE RECEBER.
 *
 * A régua do atraso (MIA-648) solta quando a janela fica sem entrada. Aqui se
 * prende a régua irmã, a do silêncio (`lib/channels/entrada-calada.ts`), pelos
 * 11 casos do desenho:
 *
 *    1. número de 10 a 40 entradas por dia: 10 h úteis caladas acusam, 9 h não;
 *    2. o caso do Chefe (07/12): volta de queda às 11h45, calado até as 15h, não acusa;
 *    3. menos de 10 lacunas em 14 dias: nunca acusa;
 *    4. número pequeno (lacunas de 1 a 2 dias): limiar no teto, 23 h não, 24 h sim;
 *    5. noite e domingo não contam;
 *    6. calado há 20 dias segue acusado (o normal é medido antes da última entrada);
 *    7. o ciclo de 50 min (STARTING de 2 s) não zera o silêncio — e é este o
 *       teste que fica vermelho se o início do silêncio virar `last_status_change_at`;
 *    8. a primeira entrada solta; a atrasada depois da acusação segue acusando;
 *    9. leitura que falha: "sem medida", não acusa nem solta;
 *   10. o `session.status` WORKING (webhook) não fecha o aviso aberto pelo silêncio;
 *   11. o fuso da empresa vale para o horário útil.
 *
 * Dado fictício: nenhum número, nome ou empresa de verdade.
 */

vi.mock("@/lib/logger", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

import { completarComAEntrada, type SessaoParaMedir } from "@/lib/channels/entrada-atrasada";
import {
  JANELA_DO_NORMAL_MS,
  MINIMO_DE_LACUNAS,
  PISO_HORAS,
  TETO_HORAS,
  esquecerContextosDasEmpresas,
  horasUteisEntre,
  julgarSilencio,
  limiarDoSilencio,
  medirSilencio,
} from "@/lib/channels/entrada-calada";
import { quedasDosEventos } from "@/lib/channels/historico/quedas";
import { DETALHE_NAO_RECEBE, avisoDaConexao, sincronizarSaudeDaConexao } from "@/lib/channels/health";
import { logger } from "@/lib/logger";
import { defeitosQueOStatusNaoMede } from "@/lib/waha/ordem-do-status";

const SP = "America/Sao_Paulo";
const HORA = 3_600_000;
const MIN = 60_000;
/** Um instante no relógio de São Paulo (UTC-3, sem horário de verão). */
const sp = (dataHora: string) => Date.parse(`${dataHora}:00-03:00`);

/**
 * Número movimentado: uma entrada a cada 40 min, das 8h às 19h40, de segunda a
 * sábado, nos 14 dias que terminam em `ultima` (inclusive).
 */
function movimentado(ultima: number): number[] {
  const entradas: number[] = [];
  for (let t = ultima; t >= ultima - JANELA_DO_NORMAL_MS; t -= 40 * MIN) {
    const local = new Date(t - 3 * HORA);
    const h = local.getUTCHours();
    if (local.getUTCDay() !== 0 && h >= 8 && h < 20) entradas.push(t);
  }
  return entradas.reverse();
}

/** Os eventos de status de uma queda (saída de WORKING e volta). */
function queda(saida: number, volta: number, id: string) {
  return [
    { id: `${id}-s`, created_at: new Date(saida).toISOString(), payload: { from_status: "WORKING", to_status: "STOPPED" } },
    { id: `${id}-v`, created_at: new Date(volta).toISOString(), payload: { from_status: "STOPPED", to_status: "WORKING" } },
  ];
}

/** O ciclo de 50 min do motor: STARTING por 2 s e WORKING de novo. */
function ciclosDe50Min(de: number, ate: number) {
  const eventos = [];
  for (let t = de, i = 0; t < ate; t += 50 * MIN, i++) {
    eventos.push(
      { id: `c${i}-s`, created_at: new Date(t).toISOString(), payload: { from_status: "WORKING", to_status: "STARTING" } },
      { id: `c${i}-v`, created_at: new Date(t + 2000).toISOString(), payload: { from_status: "STARTING", to_status: "WORKING" } },
    );
  }
  return eventos;
}

const voltas = (eventos: Parameters<typeof quedasDosEventos>[0]) => quedasDosEventos(eventos).map((q) => q.voltaEm.getTime());

describe("a régua pura (julgarSilencio)", () => {
  it("os números escolhidos: 14 dias de normal, 10 lacunas, piso de 10 h e teto de 24 h úteis", () => {
    expect(JANELA_DO_NORMAL_MS).toBe(14 * 24 * HORA);
    expect(MINIMO_DE_LACUNAS).toBe(10);
    expect(PISO_HORAS).toBe(10);
    expect(TETO_HORAS).toBe(24);
    expect(limiarDoSilencio([1, 1, 1])).toBe(10);
    expect(limiarDoSilencio([7, 7, 7])).toBe(14);
    expect(limiarDoSilencio([24, 24, 24])).toBe(24);
  });

  it("⭐ 1 · número de 10 a 40 entradas por dia: 10 h úteis caladas acusam, 9 h não", () => {
    const ultima = sp("2026-12-09T08:00");
    const entradas = movimentado(ultima);
    const nove = julgarSilencio({ entradas, voltasDeQueda: [], agora: sp("2026-12-09T17:00"), fuso: SP });
    const dez = julgarSilencio({ entradas, voltasDeQueda: [], agora: sp("2026-12-09T18:00"), fuso: SP });
    expect(nove).toMatchObject({ veredicto: "normal", limiarHoras: 10 });
    expect(dez).toMatchObject({ veredicto: "calado", limiarHoras: 10, inicio: ultima });
    expect(dez.veredicto === "calado" && dez.horasCaladas).toBeCloseTo(10, 5);
  });

  it("⭐ 2 · o caso do Chefe: volta de queda às 11h45 e calado até as 15h não acusa (conta da volta)", () => {
    const entradas = movimentado(sp("2026-12-04T19:40"));
    const eventos = queda(sp("2026-12-07T11:00"), sp("2026-12-07T11:45"), "q1");
    const agora = sp("2026-12-07T15:00");
    const r = julgarSilencio({ entradas, voltasDeQueda: voltas(eventos), agora, fuso: SP });
    expect(r).toMatchObject({ veredicto: "normal", inicio: sp("2026-12-07T11:45") });
    expect(r.veredicto === "normal" && r.horasCaladas).toBeCloseTo(3.25, 5);
    // Controle: sem a volta, o silêncio contaria de sexta à noite e acusaria.
    expect(julgarSilencio({ entradas, voltasDeQueda: [], agora, fuso: SP }).veredicto).toBe("calado");
  });

  it("⭐ 3 · menos de 10 lacunas em 14 dias: nunca acusa", () => {
    const ultima = sp("2026-11-20T10:00");
    const onze = Array.from({ length: 11 }, (_, i) => ultima - i * HORA);
    const agora = sp("2026-12-09T15:00");
    expect(julgarSilencio({ entradas: onze.slice(1), voltasDeQueda: [], agora, fuso: SP })).toEqual({
      veredicto: "sem_normal",
      lacunas: 9,
    });
    // Controle: com 10 lacunas, o mesmo silêncio acusa.
    expect(julgarSilencio({ entradas: onze, voltasDeQueda: [], agora, fuso: SP }).veredicto).toBe("calado");
    // E o número que nunca recebeu também não.
    expect(julgarSilencio({ entradas: [], voltasDeQueda: [], agora, fuso: SP }).veredicto).toBe("sem_normal");
  });

  it("⭐ 4 · número pequeno, lacunas de 1 a 2 dias: o limiar fica no teto, 23 h não acusa e 24 h acusa", () => {
    // Uma entrada às 10h em 11 dos 12 dias úteis antes de quarta, 09/12 (falta a segunda, 30/11).
    const dias = ["11-25", "11-26", "11-27", "11-28", "12-01", "12-02", "12-03", "12-04", "12-05", "12-07", "12-08", "12-09"];
    const entradas = dias.map((d) => sp(`2026-${d}T10:00`));
    const r23 = julgarSilencio({ entradas, voltasDeQueda: [], agora: sp("2026-12-11T09:00"), fuso: SP });
    const r24 = julgarSilencio({ entradas, voltasDeQueda: [], agora: sp("2026-12-11T10:00"), fuso: SP });
    expect(r23).toMatchObject({ veredicto: "normal", limiarHoras: 24 });
    expect(r24).toMatchObject({ veredicto: "calado", limiarHoras: 24 });
  });

  it("⭐ 5 · noite e domingo não contam", () => {
    expect(horasUteisEntre(sp("2026-12-05T20:00"), sp("2026-12-07T08:00"), SP)).toBe(0);
    expect(horasUteisEntre(sp("2026-12-05T19:00"), sp("2026-12-07T09:00"), SP)).toBeCloseTo(2, 5);
    expect(horasUteisEntre(sp("2026-12-08T22:00"), sp("2026-12-09T07:59"), SP)).toBe(0);
    // Calado do sábado às 19h à segunda às 15h: 44 h de relógio, 8 h úteis. Não acusa.
    const entradas = movimentado(sp("2026-12-05T19:00"));
    expect(julgarSilencio({ entradas, voltasDeQueda: [], agora: sp("2026-12-07T15:00"), fuso: SP })).toMatchObject({
      veredicto: "normal",
      horasCaladas: 8,
    });
  });

  it("⭐ 6 · calado há 20 dias segue acusado: o normal é medido antes da última entrada", () => {
    const entradas = movimentado(sp("2026-11-19T12:00"));
    const r = julgarSilencio({ entradas, voltasDeQueda: [], agora: sp("2026-12-09T12:00"), fuso: SP });
    expect(r.veredicto).toBe("calado");
    expect(r.lacunas).toBeGreaterThan(MINIMO_DE_LACUNAS);
  });

  it("⭐ 7 · o ciclo de 50 min (STARTING de 2 s) não é queda e não zera o silêncio", () => {
    const ultima = sp("2026-12-09T08:00");
    const eventos = ciclosDe50Min(ultima + 10 * MIN, sp("2026-12-09T19:00"));
    expect(voltas(eventos)).toEqual([]);
    const r = julgarSilencio({ entradas: movimentado(ultima), voltasDeQueda: voltas(eventos), agora: sp("2026-12-09T19:00"), fuso: SP });
    expect(r).toMatchObject({ veredicto: "calado", inicio: ultima });
  });

  it("⭐ 11 · o fuso da empresa vale para o horário útil", () => {
    // 20h às 23h UTC: 17h às 20h em São Paulo (3 h úteis), 20h às 23h em Lisboa (nenhuma).
    const de = Date.parse("2026-12-09T20:00:00Z");
    const ate = Date.parse("2026-12-09T23:00:00Z");
    expect(horasUteisEntre(de, ate, SP)).toBeCloseTo(3, 5);
    expect(horasUteisEntre(de, ate, "Europe/Lisbon")).toBe(0);
  });

  // MIA-820 (dívida 37): o feriado nacional não conta como hora útil.
  // 25/12/2026 e 01/01/2027 caem numa sexta; 21/04/2027 (Tiradentes) numa quarta.
  it("⭐ 12 · Natal e Confraternização numa sexta: o feriado não conta, a sexta comum conta", () => {
    expect(horasUteisEntre(sp("2026-12-25T08:00"), sp("2026-12-25T20:00"), SP)).toBe(0);
    expect(horasUteisEntre(sp("2027-01-01T08:00"), sp("2027-01-01T20:00"), SP)).toBe(0);
    expect(horasUteisEntre(sp("2026-12-18T08:00"), sp("2026-12-18T20:00"), SP)).toBeCloseTo(12, 5);
    // Quinta à noite até segunda cedo: só o sábado conta (a régua não muda, sábado é útil).
    expect(horasUteisEntre(sp("2026-12-24T20:00"), sp("2026-12-28T08:00"), SP)).toBeCloseTo(12, 5);
    expect(horasUteisEntre(sp("2026-12-31T20:00"), sp("2027-01-04T08:00"), SP)).toBeCloseTo(12, 5);
    expect(horasUteisEntre(sp("2026-12-17T20:00"), sp("2026-12-21T08:00"), SP)).toBeCloseTo(24, 5);
  });

  it("⭐ 12 · feriado no meio de uma semana normal: a quarta de Tiradentes não conta, a quarta anterior conta", () => {
    expect(horasUteisEntre(sp("2027-04-21T08:00"), sp("2027-04-21T20:00"), SP)).toBe(0);
    expect(horasUteisEntre(sp("2027-04-14T08:00"), sp("2027-04-14T20:00"), SP)).toBeCloseTo(12, 5);
    expect(horasUteisEntre(sp("2027-04-20T19:00"), sp("2027-04-22T09:00"), SP)).toBeCloseTo(2, 5);
    expect(horasUteisEntre(sp("2027-04-13T19:00"), sp("2027-04-15T09:00"), SP)).toBeCloseTo(14, 5);
  });

  it("⭐ 12 · calado no feriado não acusa; o mesmo silêncio num dia útil igual acusa", () => {
    const casos = [
      { feriado: ["2026-12-24T19:40", "2026-12-25T18:00"], comum: ["2026-12-17T19:40", "2026-12-18T18:00"] },
      { feriado: ["2026-12-31T19:40", "2027-01-01T19:00"], comum: ["2026-12-10T19:40", "2026-12-11T19:00"] },
      { feriado: ["2027-04-20T19:40", "2027-04-21T19:00"], comum: ["2027-04-13T19:40", "2027-04-14T19:00"] },
    ];
    for (const { feriado, comum } of casos) {
      const noFeriado = julgarSilencio({ entradas: movimentado(sp(feriado[0]!)), voltasDeQueda: [], agora: sp(feriado[1]!), fuso: SP });
      const noDiaComum = julgarSilencio({ entradas: movimentado(sp(comum[0]!)), voltasDeQueda: [], agora: sp(comum[1]!), fuso: SP });
      expect(noFeriado, feriado[1]).toMatchObject({ veredicto: "normal", limiarHoras: 10 });
      expect(noFeriado.veredicto === "normal" && noFeriado.horasCaladas, feriado[1]).toBeCloseTo(1 / 3, 5);
      expect(noDiaComum, comum[1]).toMatchObject({ veredicto: "calado", limiarHoras: 10 });
    }
  });

  it("⭐ 12 · o feriado é o dia de Brasília: a empresa em Manaus também não conta o 25/12", () => {
    const MANAUS = "America/Manaus";
    const manaus = (dataHora: string) => Date.parse(`${dataHora}:00-04:00`);
    expect(horasUteisEntre(manaus("2026-12-25T08:00"), manaus("2026-12-25T20:00"), MANAUS)).toBe(0);
    expect(horasUteisEntre(manaus("2026-12-18T08:00"), manaus("2026-12-18T20:00"), MANAUS)).toBeCloseTo(12, 5);
  });

  it("uma volta de queda ANTES da última entrada não muda nada", () => {
    const ultima = sp("2026-12-09T08:00");
    const r = julgarSilencio({ entradas: movimentado(ultima), voltasDeQueda: [ultima - HORA], agora: sp("2026-12-09T18:00"), fuso: SP });
    expect(r).toMatchObject({ veredicto: "calado", inicio: ultima });
  });
});

// ─── A leitura (medirSilencio) e a sonda (completarComAEntrada) ─────────────

interface LinhaDeEntrada {
  created_at: string;
  sent_at?: string;
  importado?: string | null;
}

interface Banco {
  org?: { timezone?: string | null; demonstracao?: boolean } | null;
  avisos?: Array<{ id: string; e_numero_de_avisos: boolean }>;
  entradas?: LinhaDeEntrada[];
  eventos?: Array<{ id: string; created_at: string; payload: Record<string, unknown> }>;
  /** Tabela (ou `messages:1` para a última entrada) que responde com erro. */
  falha?: string;
}

/**
 * Um banco de mentira que lembra o que foi pedido. `messages` com `limit(1)`
 * devolve a entrada mais recente que não é importada (como o filtro do servidor
 * faria); com teto maior, todas; `limit` de 48 h devolve a janela do atraso.
 */
function bancoDe(b: Banco) {
  const pedidos: Array<{ tabela: string; filtros: Array<[string, unknown[]]> }> = [];
  const erro = { message: "statement timeout" };
  const admin = {
    from(tabela: string) {
      const pedido = { tabela, filtros: [] as Array<[string, unknown[]]> };
      pedidos.push(pedido);
      const cadeia: Record<string, unknown> = {};
      for (const m of ["select", "eq", "not", "gte", "lte", "order"]) {
        cadeia[m] = (...args: unknown[]) => {
          pedido.filtros.push([m, args]);
          return cadeia;
        };
      }
      const resposta = (data: unknown, chave = tabela) => ({ data: b.falha === chave ? null : data, error: b.falha === chave ? erro : null });
      cadeia.maybeSingle = async () => resposta(b.org ?? null);
      cadeia.then = (ok: (v: unknown) => unknown) => ok(resposta(b.avisos ?? []));
      cadeia.limit = async (n: number) => {
        pedido.filtros.push(["limit", [n]]);
        if (tabela === "event_log") return resposta([...(b.eventos ?? [])].reverse());
        const todas = [...(b.entradas ?? [])].sort((x, y) => Date.parse(y.created_at) - Date.parse(x.created_at));
        if (n === 1) return resposta(todas.filter((l) => l.importado !== "true").slice(0, 1), "messages:1");
        return resposta(todas);
      };
      return cadeia;
    },
  };
  return { admin: admin as never, pedidos };
}

const linhas = (ts: number[], atrasoMin = 0.2): LinhaDeEntrada[] =>
  ts.map((t) => ({ created_at: new Date(t).toISOString(), sent_at: new Date(t - atrasoMin * MIN).toISOString(), importado: null }));

const SESSAO: SessaoParaMedir & { last_status_change_at?: string } = {
  id: "5e550000-0000-4000-8000-00000000c0de",
  organization_id: "org-ficticia",
  provider: "waha",
  status_reason: null,
};
const DE_PE = { reachable: true, status: "WORKING", detail: null };

describe("a leitura (medirSilencio)", () => {
  beforeEach(() => {
    esquecerContextosDasEmpresas();
    vi.clearAllMocks();
  });

  it("⭐ número calado: acusa, lendo só este número, só entradas de verdade, e deixa uma linha de log sem telefone", async () => {
    const ultima = sp("2026-12-09T08:00");
    const importadaDeAgora = { created_at: new Date(sp("2026-12-09T17:30")).toISOString(), importado: "true" };
    const { admin, pedidos } = bancoDe({ org: { timezone: SP }, entradas: [...linhas(movimentado(ultima)), importadaDeAgora] });
    const r = await medirSilencio(admin, SESSAO, sp("2026-12-09T18:00"));
    expect(r).toMatchObject({ veredicto: "calado", inicio: ultima, limiarHoras: 10 });

    const mensagens = pedidos.filter((p) => p.tabela === "messages");
    expect(mensagens).toHaveLength(2);
    for (const p of mensagens) {
      expect(p.filtros).toEqual(
        expect.arrayContaining([
          ["eq", ["organization_id", "org-ficticia"]],
          ["eq", ["channel_session_id", SESSAO.id]],
          ["eq", ["direction", "inbound"]],
          ["not", ["metadata", "cs", JSON.stringify({ historico_importado: "true" })]],
        ]),
      );
    }
    expect(mensagens[1]!.filtros).toEqual(
      expect.arrayContaining([
        ["gte", ["created_at", new Date(ultima - JANELA_DO_NORMAL_MS).toISOString()]],
        ["lte", ["created_at", new Date(ultima).toISOString()]],
      ]),
    );
    const eventos = pedidos.find((p) => p.tabela === "event_log")!;
    expect(eventos.filtros).toEqual(
      expect.arrayContaining([
        ["eq", ["organization_id", "org-ficticia"]],
        ["eq", ["event_type", "channel_session.status_changed"]],
        ["eq", ["payload->>channel_session_id", SESSAO.id]],
      ]),
    );
    expect(logger.info).toHaveBeenCalledTimes(1);
    expect(vi.mocked(logger.info).mock.calls[0]![1]).toEqual({
      motivo: "silencio",
      sessao: "5e550000",
      limiarHoras: 10,
      horasCaladas: 10,
    });
  });

  it("⭐ 2 · o caso do Chefe, lendo os eventos do banco: a volta às 11h45 recomeça o silêncio", async () => {
    const { admin } = bancoDe({
      org: { timezone: SP },
      entradas: linhas(movimentado(sp("2026-12-04T19:40"))),
      eventos: queda(sp("2026-12-07T11:00"), sp("2026-12-07T11:45"), "q1"),
    });
    expect(await medirSilencio(admin, SESSAO, sp("2026-12-07T15:00"))).toMatchObject({ veredicto: "normal" });
  });

  it("⭐ 7 · o ciclo de 50 min não zera o silêncio, mesmo com o `last_status_change_at` regravado agora há pouco", async () => {
    const ultima = sp("2026-12-09T08:00");
    const agora = sp("2026-12-09T19:00");
    const eventos = ciclosDe50Min(ultima + 10 * MIN, agora);
    const regravado = { ...SESSAO, last_status_change_at: eventos.at(-1)!.created_at };
    const { admin } = bancoDe({ org: { timezone: SP }, entradas: linhas(movimentado(ultima)), eventos });
    expect(await medirSilencio(admin, regravado, agora)).toMatchObject({ veredicto: "calado", inicio: ultima });
  });

  it("⭐ 11 · o fuso vem de `organizations.timezone` (e o inválido cai no padrão)", async () => {
    // Última entrada às 08h de São Paulo (11h UTC); agora 21h UTC: 10 h úteis em São Paulo, 9 em Lisboa.
    const ultima = sp("2026-12-09T08:00");
    const agora = sp("2026-12-09T18:00");
    const entradas = linhas(movimentado(ultima));
    expect((await medirSilencio(bancoDe({ org: { timezone: SP }, entradas }).admin, SESSAO, agora)).veredicto).toBe("calado");
    esquecerContextosDasEmpresas();
    expect((await medirSilencio(bancoDe({ org: { timezone: "Europe/Lisbon" }, entradas }).admin, SESSAO, agora)).veredicto).toBe(
      "normal",
    );
    esquecerContextosDasEmpresas();
    expect((await medirSilencio(bancoDe({ org: { timezone: "America/São_Paulo" }, entradas }).admin, SESSAO, agora)).veredicto).toBe(
      "calado",
    );
  });

  it("o fuso é lido uma vez por empresa na rodada, não uma vez por número", async () => {
    const { admin, pedidos } = bancoDe({ org: { timezone: SP }, entradas: linhas(movimentado(sp("2026-12-09T08:00"))) });
    const agora = sp("2026-12-09T12:00");
    await medirSilencio(admin, SESSAO, agora);
    await medirSilencio(admin, { ...SESSAO, id: "outra-sessao" }, agora + MIN);
    expect(pedidos.filter((p) => p.tabela === "organizations")).toHaveLength(1);
  });

  it("empresa de demonstração e número de avisos ficam de fora, sem ler mensagem", async () => {
    const entradas = linhas(movimentado(sp("2026-11-19T12:00")));
    const agora = sp("2026-12-09T12:00");
    const demo = bancoDe({ org: { timezone: SP, demonstracao: true }, entradas });
    expect(await medirSilencio(demo.admin, SESSAO, agora)).toEqual({ veredicto: "fora" });
    expect(demo.pedidos.some((p) => p.tabela === "messages")).toBe(false);
    esquecerContextosDasEmpresas();
    const avisos = bancoDe({ org: { timezone: SP }, avisos: [{ id: SESSAO.id, e_numero_de_avisos: true }], entradas });
    expect(await medirSilencio(avisos.admin, SESSAO, agora)).toEqual({ veredicto: "fora" });
    expect(avisos.pedidos.some((p) => p.tabela === "messages")).toBe(false);
  });

  it("⭐ 9 · leitura que falha, em qualquer das quatro: \"sem medida\"", async () => {
    const entradas = linhas(movimentado(sp("2026-11-19T12:00")));
    for (const falha of ["organizations", "channel_sessions", "messages:1", "messages", "event_log"]) {
      esquecerContextosDasEmpresas();
      const { admin } = bancoDe({ org: { timezone: SP }, entradas, falha });
      expect(await medirSilencio(admin, SESSAO, sp("2026-12-09T12:00")), falha).toEqual({ veredicto: "sem_medida" });
    }
  });
});

describe("a sonda (completarComAEntrada) com a régua do silêncio", () => {
  beforeEach(() => esquecerContextosDasEmpresas());

  it("⭐ número em dia pelo atraso e calado fora do normal: acusa o mesmo \"não recebe\" do atraso", async () => {
    const agora = sp("2026-12-09T18:00");
    const { admin } = bancoDe({ org: { timezone: SP }, entradas: linhas(movimentado(sp("2026-12-09T08:00"))) });
    expect(await completarComAEntrada(admin, SESSAO, DE_PE, agora, medirSilencio)).toEqual({
      ...DE_PE,
      detail: DETALHE_NAO_RECEBE,
      entradaAtrasada: true,
    });
  });

  it("⭐ 12 · calado no Natal (sexta): a sonda não acusa \"não recebe\"; na sexta anterior, acusa", async () => {
    const { admin: noNatal } = bancoDe({ org: { timezone: SP }, entradas: linhas(movimentado(sp("2026-12-24T19:40"))) });
    expect(await completarComAEntrada(noNatal, SESSAO, DE_PE, sp("2026-12-25T18:00"), medirSilencio)).toEqual(DE_PE);
    esquecerContextosDasEmpresas();
    const { admin: naSexta } = bancoDe({ org: { timezone: SP }, entradas: linhas(movimentado(sp("2026-12-17T19:40"))) });
    expect(await completarComAEntrada(naSexta, SESSAO, DE_PE, sp("2026-12-18T18:00"), medirSilencio)).toEqual({
      ...DE_PE,
      detail: DETALHE_NAO_RECEBE,
      entradaAtrasada: true,
    });
  });

  it("sem a régua injetada, a sonda segue só com o atraso (quem não passa não paga leitura)", async () => {
    const { admin, pedidos } = bancoDe({ org: { timezone: SP }, entradas: linhas(movimentado(sp("2026-12-09T08:00"))) });
    expect(await completarComAEntrada(admin, SESSAO, DE_PE, sp("2026-12-09T18:00"))).toEqual(DE_PE);
    expect(pedidos).toHaveLength(1);
  });

  it("⭐ 8 · a primeira entrada (em dia) solta o defeito gravado pelo silêncio", async () => {
    const agora = sp("2026-12-09T18:00");
    const antigas = movimentado(sp("2026-12-08T08:00"));
    const { admin } = bancoDe({ org: { timezone: SP }, entradas: linhas([...antigas, agora - 5 * MIN]) });
    const gravado = { ...SESSAO, status_reason: DETALHE_NAO_RECEBE };
    expect(await completarComAEntrada(admin, gravado, DE_PE, agora, medirSilencio)).toEqual(DE_PE);
  });

  it("⭐ 8 · a entrada atrasada depois da acusação segue acusando, pela régua do atraso", async () => {
    const agora = sp("2026-12-09T18:00");
    const atrasada = linhas([agora - 5 * MIN], 15 * 60);
    const { admin, pedidos } = bancoDe({ org: { timezone: SP }, entradas: atrasada });
    const gravado = { ...SESSAO, status_reason: DETALHE_NAO_RECEBE };
    expect(await completarComAEntrada(admin, gravado, DE_PE, agora, medirSilencio)).toEqual({
      ...DE_PE,
      detail: DETALHE_NAO_RECEBE,
      entradaAtrasada: true,
    });
    // O atraso decide sozinho: a régua do silêncio nem lê.
    expect(pedidos.filter((p) => p.tabela !== "messages")).toHaveLength(0);
  });

  it("⭐ 9 · a régua que falha (ou lança) vira \"sem medida\": o defeito gravado não solta", async () => {
    const agora = sp("2026-12-09T18:00");
    const { admin } = bancoDe({ org: { timezone: SP }, entradas: linhas(movimentado(sp("2026-12-09T08:00"))), falha: "event_log" });
    const gravado = { ...SESSAO, status_reason: DETALHE_NAO_RECEBE };
    const semMedida = { ...DE_PE, defeitosSemMedida: ["nao_recebe"] };
    expect(await completarComAEntrada(admin, gravado, DE_PE, agora, medirSilencio)).toEqual(semMedida);
    const lanca = async () => {
      throw new Error("boom");
    };
    expect(await completarComAEntrada(admin, gravado, DE_PE, agora, lanca)).toEqual(semMedida);
  });

  it("número pequeno de verdade (sem normal) e calado: a saúde volta como veio", async () => {
    const { admin } = bancoDe({ org: { timezone: SP }, entradas: linhas([sp("2026-11-20T10:00"), sp("2026-11-21T10:00")]) });
    expect(await completarComAEntrada(admin, SESSAO, DE_PE, sp("2026-12-09T18:00"), medirSilencio)).toEqual(DE_PE);
  });
});

// ─── 10. quem fecha o aviso ─────────────────────────────────────────────────

/** `channel_session_health` e `agent_inbox_items` de mentira, para a regra real. */
function bancoDoAviso(escalado: string | null) {
  const escritas: Array<{ tabela: string; op: string }> = [];
  const admin = {
    from(tabela: string) {
      const cadeia: Record<string, unknown> = {};
      for (const m of ["select", "eq"]) cadeia[m] = () => cadeia;
      cadeia.maybeSingle = async () => ({ data: { escalated_status: escalado }, error: null });
      for (const op of ["update", "insert", "upsert"]) {
        cadeia[op] = () => {
          escritas.push({ tabela, op });
          return cadeia;
        };
      }
      cadeia.then = (ok: (v: unknown) => unknown) => ok({ data: null, error: null });
      return cadeia;
    },
  };
  return { admin: admin as never, escritas };
}

describe("⭐ 10 · o aviso aberto pelo silêncio", () => {
  const sessao = { id: SESSAO.id, organization_id: "org-ficticia", status: "WORKING", phone_number: "5511900000002", status_reason: DETALHE_NAO_RECEBE };

  it("é o mesmo do atraso: episódio NAO_RECEBE, crítico, texto que já existe", () => {
    const aviso = avisoDaConexao({ ...DE_PE, detail: DETALHE_NAO_RECEBE, entradaAtrasada: true }, "Vendas");
    expect(aviso).toMatchObject({ severity: "critical", episodio: "NAO_RECEBE" });
    expect(aviso!.body).toContain("30 minutos de atraso");
  });

  it("o `session.status` WORKING do webhook (que não mede o \"não recebe\") não o fecha", async () => {
    const { admin, escritas } = bancoDoAviso("NAO_RECEBE");
    const doWebhook = { ...DE_PE, defeitosSemMedida: defeitosQueOStatusNaoMede() };
    expect(await sincronizarSaudeDaConexao(admin, sessao, doWebhook, "Vendas")).toBe("sem_mudanca");
    expect(escritas).toEqual([]);
  });
});

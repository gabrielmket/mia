/**
 * FORK MIA (MIA-383) — AS ÚLTIMAS SEIS LEITURAS "A TROCAR" LEEM TUDO, NÃO AS
 * PRIMEIRAS 1000 LINHAS.
 *
 * Eram leituras `.from(...).select(...)` sem `range`, de conjuntos que crescem
 * com a instalação, e o PostgREST corta toda resposta em 1000 linhas sem avisar:
 *
 *   · `lib/followup/silence-sweep.ts`, `followup_flow_pointers`: o fluxo de
 *     silêncio depois da linha 1000 nunca era varrido;
 *   · `agenda-outlook-mia-sync`, `mia_agenda_microsoft_conexoes`: a conta do
 *     Outlook depois da linha 1000 nunca tinha o catálogo relido nem as agendas
 *     lidas;
 *   · `contact-proposals-watcher`, `contact_field_proposals` e
 *     `lead_field_proposals`: a empresa com as propostas vencidas depois da
 *     linha 1000 nunca entrava na lista, e nada dela vencia;
 *   · `kb-conversations-batch`, `ai_agents`: a empresa com os agentes depois da
 *     linha 1000 nunca era ingerida;
 *   · `recurring-entries`, `recurring_entries`: o molde depois da linha 1000
 *     nunca gerava a conta do mês.
 *
 * Cada caso "lê tudo" abaixo foi escrito para REPROVAR com a leitura antiga
 * (conferido no PR) e passar com a nova, que lê página a página por
 * `lerTodasAsPaginas`, na ordem de `id`. E a leitura cortada ou ilegível falha
 * FECHADA: a rodada sai 500 (ou a varredura lança) antes de qualquer efeito.
 *
 * O banco é o dublê que corta como o de verdade
 * (`tests/helpers/postgrest-com-teto.ts`). Para a leitura CORTADA, o dublê corta
 * em 10 linhas por pedido (uma instalação com `max_rows` menor): o teto de
 * páginas acaba antes do fim com poucas centenas de linhas, sem montar dezenas
 * de milhares. Dado fictício: a Academia Alfa e a Academia Beta.
 *
 *     NODE_ENV=test npx vitest run tests/unit/crons-e-silencio-leem-tudo.test.ts
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  postgrestComTeto,
  type Linha,
  type OpcoesDoDuble,
  type PostgrestComTeto,
} from "@/tests/helpers/postgrest-com-teto";

const h = vi.hoisted(() => ({
  admin: null as unknown,
  catalogo: vi.fn(),
  venceDado: vi.fn(),
  venceCampo: vi.fn(),
  ingerir: vi.fn(),
}));

vi.mock("@/lib/auth/cron-auth", () => ({ autorizaCron: () => true }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => h.admin }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock("@/lib/agenda-mia/microsoft/calendar-executor", () => ({
  atualizarCatalogoMicrosoft: (...a: unknown[]) => h.catalogo(...a),
  lerCalendarioMicrosoft: vi.fn(async () => "ok"),
}));
vi.mock("@/lib/agenda-mia/microsoft/sync-executor", () => ({
  compromissoDoEventoMicrosoft: vi.fn(async () => null),
  reconciliarCompromissoMicrosoft: vi.fn(async () => "ok"),
}));
vi.mock("@/lib/contacts/proposta-de-dado", () => ({
  vencePropostasDeDado: (...a: unknown[]) => h.venceDado(...a),
}));
vi.mock("@/lib/leads/proposta-de-campos-por-documento", () => ({
  vencePropostasDeCampo: (...a: unknown[]) => h.venceCampo(...a),
}));
vi.mock("@/lib/ai/rag/ingest/conversations", () => ({
  ingestConversationsBatch: (...a: unknown[]) => h.ingerir(...a),
}));

import { GET as agendaMicrosoft } from "@/app/api/v1/cron/agenda-outlook-mia-sync/route";
import { GET as propostasVencidas } from "@/app/api/v1/cron/contact-proposals-watcher/route";
import { GET as conversasNaBase } from "@/app/api/v1/cron/kb-conversations-batch/route";
import { GET as lancamentosRecorrentes } from "@/app/api/v1/cron/recurring-entries/route";
import { createSupabaseSilenceSweepDb } from "@/lib/followup/silence-sweep";

/** O `id` da Alfa vem DEPOIS dos da Beta, na ordem de `id` e na de inserção. */
const ACADEMIA_ALFA = "ffffffff-0000-4000-8000-000000000001";
const ACADEMIA_BETA = "bbbbbbbb-0000-4000-8000-000000000001";

const pad = (n: number, w = 12) => String(n).padStart(w, "0");
const idDaBeta = (i: number) => `bbbbbbbb-0000-4000-a000-${pad(i)}`;
const idDaAlfa = (i: number) => `ffffffff-0000-4000-a000-${pad(i)}`;

/** Quantas linhas da Beta vêm antes da Alfa: passa de uma página. */
const DA_BETA = 1_200;

/** Corte de 10 linhas por pedido: o teto de páginas acaba antes do fim (ver o topo). */
const CORTA_EM_10: OpcoesDoDuble = { maxRows: 10 };

/** Toda leitura da tabela paginou, em ordem de `id` (com o desempate pedido antes, se houver). */
function leuPaginado(b: PostgrestComTeto, tabela: string, ordem = [{ coluna: "id", ascendente: true }]) {
  const pedidos = b.pedidos.filter((p) => p.tabela === tabela);
  expect(pedidos.length).toBeGreaterThan(1);
  for (const p of pedidos) {
    expect(p.range).not.toBeNull();
    expect(p.ordem).toEqual(ordem);
  }
}

const erroNaSegundaPagina = (alvo: string): OpcoesDoDuble => {
  let lidas = 0;
  return { falhaEm: (_n, tabela) => (tabela === alvo && ++lidas === 2 ? "connection reset" : null) };
};

const pedir = (rota: string) => new NextRequest(`http://localhost/api/v1/cron/${rota}`);

beforeEach(() => {
  h.catalogo.mockReset().mockResolvedValue(undefined);
  h.venceDado.mockReset().mockResolvedValue({ vencidas: 1, itensDeCaixa: 0 });
  h.venceCampo.mockReset().mockResolvedValue({ vencidas: 1 });
  h.ingerir.mockReset().mockResolvedValue({ processed: 1, flaggedReview: 0, skipped: 0 });
});

// ---------------------------------------------------------------------------
// lib/followup/silence-sweep.ts
// ---------------------------------------------------------------------------

describe("sweep de silêncio lê os fluxos ativos inteiros (MIA-383)", () => {
  const fluxo = (id: string, org: string): Linha => ({
    id,
    organization_id: org,
    status: "active",
    active_version_id: `versao-de-${id}`,
    trigger_config: { kind: "silence", params: { threshold_minutes: 60 } },
    surface: "followup",
    handoff_policy: "pause",
  });

  const banco = (opcoes: OpcoesDoDuble = {}, daBeta = DA_BETA) =>
    postgrestComTeto(
      {
        followup_flow_pointers: [
          ...Array.from({ length: daBeta }, (_, i) => fluxo(idDaBeta(i), ACADEMIA_BETA)),
          fluxo(idDaAlfa(1), ACADEMIA_ALFA),
        ],
      },
      opcoes,
    );

  it("o fluxo de silêncio da Alfa, depois da linha 1000, entra na varredura", async () => {
    const b = banco();

    const fluxos = await createSupabaseSilenceSweepDb(b.cliente as never).loadActiveSilencePointers();

    expect(fluxos).toHaveLength(DA_BETA + 1);
    expect(fluxos.filter((f) => f.organization_id === ACADEMIA_ALFA).map((f) => f.id)).toEqual([idDaAlfa(1)]);
    leuPaginado(b, "followup_flow_pointers");
  });

  it("leitura cortada (mais de 20 páginas) falha fechada: a varredura não segue com o recorte", async () => {
    // 20 páginas de 10 linhas = 200; são 301.
    const b = banco(CORTA_EM_10, 300);

    await expect(createSupabaseSilenceSweepDb(b.cliente as never).loadActiveSilencePointers()).rejects.toThrow(
      /leitura cortada/,
    );
  });

  it("página ilegível no meio falha fechada", async () => {
    const b = banco(erroNaSegundaPagina("followup_flow_pointers"));

    await expect(createSupabaseSilenceSweepDb(b.cliente as never).loadActiveSilencePointers()).rejects.toThrow(
      /connection reset/,
    );
  });
});

// ---------------------------------------------------------------------------
// agenda-outlook-mia-sync (a nossa; o caminho antigo é do upstream desde a v1.129)
// ---------------------------------------------------------------------------

describe("agenda-outlook-mia-sync lê as conexões do Outlook inteiras (MIA-383)", () => {
  const USUARIO_ALFA = "ffffffff-0000-4000-b000-000000000001";

  /**
   * A Beta tem 1.200 conexões saudáveis de quem já saiu da empresa (sem vínculo
   * em `user_organizations`, a conta não é lida); a Alfa tem UMA, de um membro,
   * e ela é a última gravada: fora da primeira página.
   */
  const banco = (opcoes: OpcoesDoDuble = {}, daBeta = DA_BETA) => {
    const b = postgrestComTeto(
      {
        mia_agenda_microsoft_conexoes: [
          ...Array.from({ length: daBeta }, (_, i) => ({
            id: idDaBeta(i),
            organization_id: ACADEMIA_BETA,
            user_id: `bbbbbbbb-0000-4000-b000-${pad(i)}`,
            status: "healthy",
            catalogo_tentar_apos: null,
          })),
          {
            id: idDaAlfa(1),
            organization_id: ACADEMIA_ALFA,
            user_id: USUARIO_ALFA,
            status: "healthy",
            catalogo_tentar_apos: null,
          },
        ],
        user_organizations: [{ organization_id: ACADEMIA_ALFA, user_id: USUARIO_ALFA, revoked_at: null }],
        mia_agenda_microsoft_calendarios: [],
      },
      opcoes,
    );
    h.admin = b.cliente;
    return b;
  };

  it("a conta da Alfa, depois da linha 1000, tem o catálogo relido", async () => {
    const b = banco();

    const res = await agendaMicrosoft(pedir("agenda-outlook-mia-sync"));

    expect(res.status).toBe(200);
    expect(h.catalogo).toHaveBeenCalledTimes(1);
    expect(h.catalogo.mock.calls[0]?.slice(1)).toEqual([ACADEMIA_ALFA, idDaAlfa(1)]);
    leuPaginado(b, "mia_agenda_microsoft_conexoes");
  });

  it("leitura cortada (mais de 20 páginas) falha fechada: 500, nenhuma conta lida", async () => {
    banco(CORTA_EM_10, 300);

    const res = await agendaMicrosoft(pedir("agenda-outlook-mia-sync"));

    expect(res.status).toBe(500);
    expect(h.catalogo).not.toHaveBeenCalled();
  });

  it("página ilegível no meio falha fechada: 500, nenhuma conta lida", async () => {
    banco(erroNaSegundaPagina("mia_agenda_microsoft_conexoes"));

    const res = await agendaMicrosoft(pedir("agenda-outlook-mia-sync"));

    expect(res.status).toBe(500);
    expect(h.catalogo).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// contact-proposals-watcher
// ---------------------------------------------------------------------------

describe("contact-proposals-watcher lê as duas filas de propostas vencidas inteiras (MIA-383)", () => {
  const vencida = (id: string, org: string): Linha => ({
    id,
    organization_id: org,
    status: "pending",
    expires_at: "2026-01-01T00:00:00.000Z",
  });

  /** 1.200 propostas vencidas da Beta e UMA da Alfa, a última gravada, na fila escolhida. */
  const fila = (daBeta = DA_BETA) => [
    ...Array.from({ length: daBeta }, (_, i) => vencida(idDaBeta(i), ACADEMIA_BETA)),
    vencida(idDaAlfa(1), ACADEMIA_ALFA),
  ];

  const banco = (tabelas: Record<string, Linha[]>, opcoes: OpcoesDoDuble = {}) => {
    const b = postgrestComTeto({ contact_field_proposals: [], lead_field_proposals: [], ...tabelas }, opcoes);
    h.admin = b.cliente;
    return b;
  };

  const orgsVencidas = (spy: typeof h.venceDado) => spy.mock.calls.map((c) => c[1]);

  it("fila do contato: a empresa Alfa, depois da linha 1000, entra na lista e as propostas dela vencem", async () => {
    const b = banco({ contact_field_proposals: fila() });

    const res = await propostasVencidas(pedir("contact-proposals-watcher"));

    expect(res.status).toBe(200);
    expect(orgsVencidas(h.venceDado)).toEqual([ACADEMIA_BETA, ACADEMIA_ALFA]);
    leuPaginado(b, "contact_field_proposals");
  });

  it("fila do card: a empresa Alfa, depois da linha 1000, entra na lista e as propostas dela vencem", async () => {
    const b = banco({ lead_field_proposals: fila() });

    const res = await propostasVencidas(pedir("contact-proposals-watcher"));

    expect(res.status).toBe(200);
    expect(orgsVencidas(h.venceCampo)).toEqual([ACADEMIA_BETA, ACADEMIA_ALFA]);
    leuPaginado(b, "lead_field_proposals");
  });

  it("leitura cortada da fila do contato falha fechada: 500, nada vence", async () => {
    banco({ contact_field_proposals: fila(600) }, CORTA_EM_10);

    const res = await propostasVencidas(pedir("contact-proposals-watcher"));

    expect(res.status).toBe(500);
    expect(h.venceDado).not.toHaveBeenCalled();
    expect(h.venceCampo).not.toHaveBeenCalled();
  });

  it("leitura cortada da fila do card falha fechada: 500, nada vence (nem a fila do contato)", async () => {
    banco(
      { contact_field_proposals: [vencida(idDaBeta(1), ACADEMIA_BETA)], lead_field_proposals: fila(600) },
      CORTA_EM_10,
    );

    const res = await propostasVencidas(pedir("contact-proposals-watcher"));

    expect(res.status).toBe(500);
    expect(h.venceDado).not.toHaveBeenCalled();
    expect(h.venceCampo).not.toHaveBeenCalled();
  });

  it("página ilegível na fila do contato falha fechada: 500, nada vence", async () => {
    banco({ contact_field_proposals: fila() }, erroNaSegundaPagina("contact_field_proposals"));

    const res = await propostasVencidas(pedir("contact-proposals-watcher"));

    expect(res.status).toBe(500);
    expect(h.venceDado).not.toHaveBeenCalled();
  });

  it("fila do card ilegível NÃO congela a do contato (o comportamento de antes, para o clone sem a tabela)", async () => {
    banco(
      { contact_field_proposals: [vencida(idDaAlfa(1), ACADEMIA_ALFA)] },
      { falhaEm: (_n, tabela) => (tabela === "lead_field_proposals" ? "relation does not exist" : null) },
    );

    const res = await propostasVencidas(pedir("contact-proposals-watcher"));

    expect(res.status).toBe(200);
    expect(orgsVencidas(h.venceDado)).toEqual([ACADEMIA_ALFA]);
  });
});

// ---------------------------------------------------------------------------
// kb-conversations-batch
// ---------------------------------------------------------------------------

describe("kb-conversations-batch lê os agentes ativos inteiros (MIA-383)", () => {
  const agente = (id: string, org: string, criadoEm: string): Linha => ({
    id,
    organization_id: org,
    is_active: true,
    created_at: criadoEm,
    organizations: { status: "active" },
  });
  const minuto = (n: number) => new Date(Date.UTC(2026, 0, 1) + n * 60_000).toISOString();

  /** A Beta tem 1.200 agentes ativos; a Alfa tem um, criado depois de todos. */
  const banco = (opcoes: OpcoesDoDuble = {}, daBeta = DA_BETA, daAlfa: Linha[] = [agente(idDaAlfa(1), ACADEMIA_ALFA, minuto(DA_BETA))]) => {
    const b = postgrestComTeto(
      {
        ai_agents: [...Array.from({ length: daBeta }, (_, i) => agente(idDaBeta(i), ACADEMIA_BETA, minuto(i))), ...daAlfa],
      },
      opcoes,
    );
    h.admin = b.cliente;
    return b;
  };

  const ingeridas = () => h.ingerir.mock.calls.map((c) => (c[0] as { organizationId: string }).organizationId);
  const ORDEM = [
    { coluna: "created_at", ascendente: true },
    { coluna: "id", ascendente: true },
  ];

  it("a Alfa, com o agente depois da linha 1000, é ingerida", async () => {
    const b = banco();

    const res = await conversasNaBase(pedir("kb-conversations-batch"));

    expect(res.status).toBe(200);
    expect(ingeridas()).toEqual([ACADEMIA_BETA, ACADEMIA_ALFA]);
    leuPaginado(b, "ai_agents", ORDEM);
  });

  it("o agente de cada empresa é o MAIS ANTIGO dos ativos, não o de menor id", async () => {
    // O de id menor foi criado depois: a ordem é `created_at`, e o `id` só desempata.
    banco({}, 1, [agente(idDaAlfa(1), ACADEMIA_ALFA, minuto(90)), agente(idDaAlfa(2), ACADEMIA_ALFA, minuto(10))]);

    await conversasNaBase(pedir("kb-conversations-batch"));

    const daAlfa = h.ingerir.mock.calls
      .map((c) => c[0] as { organizationId: string; agentId: string })
      .filter((a) => a.organizationId === ACADEMIA_ALFA);
    expect(daAlfa.map((a) => a.agentId)).toEqual([idDaAlfa(2)]);
  });

  it("empresa parada continua fora pelo embutido, também na leitura paginada", async () => {
    banco({}, 0, [
      { ...agente(idDaAlfa(1), ACADEMIA_ALFA, minuto(1)), organizations: { status: "suspended" } },
      agente(idDaBeta(1), ACADEMIA_BETA, minuto(2)),
    ]);

    await conversasNaBase(pedir("kb-conversations-batch"));

    expect(ingeridas()).toEqual([ACADEMIA_BETA]);
  });

  it("leitura cortada (mais de 20 páginas) falha fechada: 500, nada é ingerido", async () => {
    banco(CORTA_EM_10, 300);

    const res = await conversasNaBase(pedir("kb-conversations-batch"));

    expect(res.status).toBe(500);
    expect(h.ingerir).not.toHaveBeenCalled();
  });

  it("página ilegível no meio falha fechada: 500, nada é ingerido", async () => {
    banco(erroNaSegundaPagina("ai_agents"));

    const res = await conversasNaBase(pedir("kb-conversations-batch"));

    expect(res.status).toBe(500);
    expect(h.ingerir).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// recurring-entries
// ---------------------------------------------------------------------------

describe("recurring-entries lê os moldes ativos inteiros (MIA-383)", () => {
  /** Dia 1: a competência deste mês já chegou, qualquer que seja o dia de hoje. */
  const molde = (id: string, org: string): Linha => ({
    id,
    organization_id: org,
    account_id: `conta-de-${org}`,
    account_plan_id: null,
    direction: "out",
    amount_cents: 15_000,
    currency: "BRL",
    name: "Aluguel da sala",
    day_of_month: 1,
    ends_on: null,
    is_active: true,
  });

  const banco = (opcoes: OpcoesDoDuble = {}, daBeta = DA_BETA) => {
    const b = postgrestComTeto(
      {
        recurring_entries: [
          ...Array.from({ length: daBeta }, (_, i) => molde(idDaBeta(i), ACADEMIA_BETA)),
          molde(idDaAlfa(1), ACADEMIA_ALFA),
        ],
        financial_entries: [],
      },
      opcoes,
    );
    h.admin = b.cliente;
    return b;
  };

  it("o molde da Alfa, depois da linha 1000, gera a conta do mês", async () => {
    const b = banco();

    const res = await lancamentosRecorrentes(pedir("recurring-entries"));

    expect(res.status).toBe(200);
    const gerados = b.tabelas.financial_entries!;
    expect(gerados).toHaveLength(DA_BETA + 1);
    expect(gerados.filter((l) => l.organization_id === ACADEMIA_ALFA).map((l) => l.recurring_entry_id)).toEqual([
      idDaAlfa(1),
    ]);
    // Nasce pendente, como sempre.
    expect(gerados.every((l) => l.status === "pending" && l.origin === "recurring")).toBe(true);
    leuPaginado(b, "recurring_entries");
  });

  it("leitura cortada (mais de 50 páginas) falha fechada: 500, nenhum lançamento gerado", async () => {
    // 50 páginas de 10 linhas = 500; são 601.
    const b = banco(CORTA_EM_10, 600);

    const res = await lancamentosRecorrentes(pedir("recurring-entries"));

    expect(res.status).toBe(500);
    expect(b.escritas.filter((e) => e.tabela === "financial_entries")).toEqual([]);
  });

  it("página ilegível no meio falha fechada: 500, nenhum lançamento gerado", async () => {
    const b = banco(erroNaSegundaPagina("recurring_entries"));

    const res = await lancamentosRecorrentes(pedir("recurring-entries"));

    expect(res.status).toBe(500);
    expect(b.escritas.filter((e) => e.tabela === "financial_entries")).toEqual([]);
  });
});

/**
 * FORK MIA (MIA-376) — OS DOIS CRONS DE CATÁLOGO E O DE LEMBRETE LEEM TUDO, NÃO
 * AS PRIMEIRAS 1000 LINHAS.
 *
 * `sync-model-catalog` lia o catálogo conhecido de `ai_models` sem `range`;
 * `catalog-feed-sync` lia o catálogo da empresa em `catalog_products` do mesmo
 * jeito; `task-reminder` lia os avisos já gravados das tarefas da rodada em
 * `agent_inbox_items` sem `range` também. O PostgREST corta toda resposta em
 * 1000 linhas sem avisar:
 *
 *   · no catálogo de modelos, o modelo fora da página que saiu da origem nunca
 *     era aposentado (e o aposentado que voltou não contava como ressuscitado);
 *   · no catálogo por feed, o produto fora da página parecia novo e era gravado
 *     de novo, duplicado;
 *   · no lembrete, a ocasião fora da página parecia nunca avisada, e o aviso
 *     saía de novo (Central e push).
 *
 * Cada caso abaixo foi escrito para REPROVAR com a leitura antiga (conferido no
 * PR) e passar com a nova, que lê página a página por `lerTodasAsPaginas`. E a
 * leitura cortada ou ilegível falha FECHADA: nada é gravado no catálogo e
 * ninguém é avisado.
 *
 * O banco é o dublê que corta como o de verdade
 * (`tests/helpers/postgrest-com-teto.ts`). Dado fictício: a Academia Alfa e a
 * Academia Beta, e modelos de um fabricante inventado.
 *
 *     npx vitest run tests/unit/crons-de-catalogo-e-lembrete-leem-tudo.test.ts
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
  feed: vi.fn(),
  push: vi.fn(),
}));

vi.mock("@/lib/auth/cron-auth", () => ({ autorizaCron: () => true }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => h.admin }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock("@/lib/cron/piso-ocioso", () => ({ recursoOcioso: vi.fn(async () => false) }));
vi.mock("@/lib/instalacao/modulos", () => ({ moduloLigado: vi.fn(async () => true) }));
vi.mock("@/lib/catalogo/feed-remoto", () => ({ buscarFeedDaUrl: (...a: unknown[]) => h.feed(...a) }));
vi.mock("@/lib/catalogo/moeda-da-org", () => ({ moedaDaOrganizacao: vi.fn(async () => "BRL") }));
vi.mock("@/lib/notifications/web_push", () => ({
  enviarPushAoUsuario: (...a: unknown[]) => h.push(...a),
}));

import { sincronizarFontes } from "@/app/api/v1/cron/catalog-feed-sync/route";
import { sincronizarCatalogo } from "@/app/api/v1/cron/sync-model-catalog/route";
import { GET as lembreteDeTarefa } from "@/app/api/v1/cron/task-reminder/route";

/** O `id` da Alfa vem DEPOIS dos da Beta, na ordem de `id` e na de inserção. */
const ACADEMIA_ALFA = "ffffffff-0000-4000-8000-000000000001";
const ACADEMIA_BETA = "bbbbbbbb-0000-4000-8000-000000000001";

const pad = (n: number, w = 6) => String(n).padStart(w, "0");

/** Toda leitura da tabela paginou, em ordem de `id`. */
function leuPaginado(b: PostgrestComTeto, tabela: string) {
  const pedidos = b.pedidos.filter((p) => p.tabela === tabela);
  expect(pedidos.length).toBeGreaterThan(1);
  for (const p of pedidos) {
    expect(p.range).not.toBeNull();
    expect(p.ordem).toEqual([{ coluna: "id", ascendente: true }]);
  }
}

const escritasEm = (b: PostgrestComTeto, tabela: string) => b.escritas.filter((e) => e.tabela === tabela);

// ---------------------------------------------------------------------------
// sync-model-catalog
// ---------------------------------------------------------------------------

describe("sync-model-catalog lê o catálogo conhecido inteiro (MIA-376)", () => {
  const modelo = (i: number) => `fabricante-ficticio/modelo-${pad(i, 5)}`;

  const linhaDoModelo = (i: number, deprecated_at: string | null = null): Linha => ({
    id: `aaaaaaaa-0000-4000-8000-${pad(i, 12)}`,
    provider: "openrouter",
    model_id: modelo(i),
    deprecated_at,
    source: "openrouter",
  });

  /**
   * O dublê não conhece `upsert` (a escrita que o cron faz em `ai_models`): aqui
   * ele é registrado e respondido, para o teste contar o que seria gravado.
   */
  function comUpsert(b: PostgrestComTeto) {
    const upserts: Linha[][] = [];
    const cliente = {
      ...b.cliente,
      from: (tabela: string) => {
        const cadeia = b.cliente.from(tabela);
        return new Proxy(cadeia, {
          get(alvo, nome) {
            if (nome === "upsert") {
              return async (linhas: Linha[]) => {
                upserts.push(linhas);
                return { data: null, error: null };
              };
            }
            return (alvo as unknown as Record<string | symbol, unknown>)[nome];
          },
        });
      },
    };
    return { cliente: cliente as never, upserts };
  }

  const daOrigem = (ids: number[]) => async () => ids.map((i) => ({ id: modelo(i) }));

  it("o modelo depois da linha 1000 que saiu da origem é aposentado", async () => {
    const b = postgrestComTeto({ ai_models: Array.from({ length: 1_500 }, (_, i) => linhaDoModelo(i)) });
    const { cliente } = comUpsert(b);

    // A origem traz todos, MENOS o último: só ele sai.
    const r = await sincronizarCatalogo(cliente, daOrigem(Array.from({ length: 1_499 }, (_, i) => i)));

    expect(r.depreciados).toBe(1);
    const aposentados = b.tabelas.ai_models!.filter((m) => m.deprecated_at !== null).map((m) => m.model_id);
    expect(aposentados).toEqual([modelo(1_499)]);
    leuPaginado(b, "ai_models");
  });

  it("o aposentado depois da linha 1000 que voltou à origem conta como ressuscitado", async () => {
    const b = postgrestComTeto({
      ai_models: [
        ...Array.from({ length: 1_499 }, (_, i) => linhaDoModelo(i)),
        linhaDoModelo(1_499, "2026-11-01T00:00:00.000Z"),
      ],
    });
    const { cliente } = comUpsert(b);

    const r = await sincronizarCatalogo(cliente, daOrigem(Array.from({ length: 1_500 }, (_, i) => i)));

    expect(r.ressuscitados).toBe(1);
    expect(r.depreciados).toBe(0);
  });

  it("leitura cortada (mais de 20 mil linhas) falha fechada: nada é gravado nem aposentado", async () => {
    const b = postgrestComTeto({ ai_models: Array.from({ length: 20_001 }, (_, i) => linhaDoModelo(i)) });
    const { cliente, upserts } = comUpsert(b);

    await expect(sincronizarCatalogo(cliente, daOrigem([0, 1, 2]))).rejects.toThrow(/catalogo_leitura_cortada/);
    expect(upserts).toEqual([]);
    expect(escritasEm(b, "ai_models")).toEqual([]);
  });

  it("página ilegível no meio falha fechada: nada é gravado nem aposentado", async () => {
    const b = postgrestComTeto(
      { ai_models: Array.from({ length: 1_500 }, (_, i) => linhaDoModelo(i)) },
      { falhaEm: (n, tabela) => (tabela === "ai_models" && n === 2 ? "connection reset" : null) },
    );
    const { cliente, upserts } = comUpsert(b);

    await expect(sincronizarCatalogo(cliente, daOrigem([0]))).rejects.toThrow(/catalogo_leitura_falhou/);
    expect(upserts).toEqual([]);
    expect(escritasEm(b, "ai_models")).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// catalog-feed-sync
// ---------------------------------------------------------------------------

describe("catalog-feed-sync lê o catálogo da empresa inteiro (MIA-376)", () => {
  const sku = (i: number) => `SKU-${pad(i, 5)}`;

  const produto = (org: string, i: number): Linha => ({
    id: `${org.slice(0, 8)}-0000-4000-9000-${pad(i, 12)}`,
    organization_id: org,
    id_externo: sku(i),
    nome: `Plano ${i}`,
    descricao: null,
    preco_cents: 10_000,
    fotos: null,
    quantidade: 0,
    ativo: true,
  });

  const fonte = (org: string): Linha => ({
    id: `fonte-de-${org}`,
    organization_id: org,
    url: `https://revenda.example/${org}.json`,
    formato: "json",
    mapeamento: {},
    falhas_seguidas: 0,
    ativo: true,
  });

  const feedCom = (ids: number[]) =>
    JSON.stringify(ids.map((i) => ({ id: sku(i), nome: `Plano ${i}`, preco: 100 })));

  function banco(tabelas: Record<string, Linha[]>, opcoes: OpcoesDoDuble = {}) {
    return postgrestComTeto(
      {
        organizations: [
          { id: ACADEMIA_BETA, status: "active" },
          { id: ACADEMIA_ALFA, status: "active" },
        ],
        agent_inbox_items: [],
        ...tabelas,
      },
      opcoes,
    );
  }

  beforeEach(() => h.feed.mockReset());

  it("a Academia Alfa com 1.500 produtos no feed e no catálogo não cria nenhum de novo", async () => {
    const b = banco({
      catalog_feed_sources: [fonte(ACADEMIA_ALFA)],
      catalog_products: Array.from({ length: 1_500 }, (_, i) => produto(ACADEMIA_ALFA, i)),
    });
    h.feed.mockResolvedValue({ ok: true, texto: feedCom(Array.from({ length: 1_500 }, (_, i) => i)) });

    const r = await sincronizarFontes(b.cliente as never);

    expect(r).toHaveLength(1);
    expect(r![0]).toMatchObject({ organization_id: ACADEMIA_ALFA, criados: 0, desativados: 0 });
    expect(r![0]!.falhou).toBeUndefined();
    expect(escritasEm(b, "catalog_products").filter((e) => e.op === "insert")).toEqual([]);
    expect(b.tabelas.catalog_products).toHaveLength(1_500);
    leuPaginado(b, "catalog_products");
  });

  it("leitura cortada da Alfa não grava nada no catálogo, e a Beta roda na mesma batida", async () => {
    const b = banco({
      catalog_feed_sources: [fonte(ACADEMIA_ALFA), fonte(ACADEMIA_BETA)],
      catalog_products: [
        ...Array.from({ length: 20_001 }, (_, i) => produto(ACADEMIA_ALFA, i)),
        produto(ACADEMIA_BETA, 0),
      ],
    });
    h.feed.mockResolvedValue({ ok: true, texto: feedCom([0, 1]) });

    const r = await sincronizarFontes(b.cliente as never);

    const alfa = r!.find((f) => f.organization_id === ACADEMIA_ALFA)!;
    const beta = r!.find((f) => f.organization_id === ACADEMIA_BETA)!;
    expect(alfa.falhou).toMatch(/catalogo_leitura_cortada/);
    expect(alfa).toMatchObject({ criados: 0, atualizados: 0, desativados: 0 });
    // Nenhuma escrita no catálogo da Alfa: nem criar, nem atualizar, nem desativar.
    expect(b.tabelas.catalog_products!.filter((p) => p.organization_id === ACADEMIA_ALFA)).toHaveLength(20_001);
    expect(b.tabelas.catalog_products!.every((p) => p.organization_id !== ACADEMIA_ALFA || p.ativo === true)).toBe(
      true,
    );
    // A falha fica na fonte da Alfa, como qualquer outra.
    const fonteAlfa = b.tabelas.catalog_feed_sources!.find((f) => f.organization_id === ACADEMIA_ALFA)!;
    expect(fonteAlfa.falhas_seguidas).toBe(1);
    // A Beta, com o catálogo pequeno, rodou: o SKU novo entrou.
    expect(beta.falhou).toBeUndefined();
    expect(beta.criados).toBe(1);
  });

  it("página ilegível no meio não grava nada no catálogo", async () => {
    let lidas = 0;
    const b = banco(
      {
        catalog_feed_sources: [fonte(ACADEMIA_ALFA)],
        catalog_products: Array.from({ length: 1_500 }, (_, i) => produto(ACADEMIA_ALFA, i)),
      },
      { falhaEm: (_n, tabela) => (tabela === "catalog_products" && ++lidas === 2 ? "connection reset" : null) },
    );
    h.feed.mockResolvedValue({ ok: true, texto: feedCom(Array.from({ length: 1_500 }, (_, i) => i)) });

    const r = await sincronizarFontes(b.cliente as never);

    expect(r![0]!.falhou).toMatch(/connection reset/);
    expect(escritasEm(b, "catalog_products")).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// task-reminder
// ---------------------------------------------------------------------------

describe("task-reminder lê todos os avisos das tarefas da rodada (MIA-376)", () => {
  const RESPONSAVEL_ALFA = "ffffffff-0000-4000-8000-0000000000e1";
  const RESPONSAVEL_BETA = "bbbbbbbb-0000-4000-8000-0000000000e1";

  const daquiA = (minutos: number) => new Date(Date.now() + minutos * 60_000).toISOString();

  const tarefa = (id: string, org: string, responsavel: string, prazo: string): Linha => ({
    id,
    organization_id: org,
    assigned_to: responsavel,
    due_date: prazo,
    status: "pending",
    title: "Retornar a ligação",
  });

  let sequencia = 0;
  const aviso = (tarefaId: string, responsavel: string, prazo: string): Linha => ({
    id: `aviso-${pad(++sequencia, 8)}`,
    kind: "task_due",
    ref_kind: "task",
    ref_id: tarefaId,
    para_user_id: responsavel,
    task_reminder_due_at: new Date(prazo).toISOString(),
  });

  /**
   * A Academia Beta tem 199 tarefas vencendo daqui a 30 min, todas já avisadas
   * deste prazo, e cada uma com 5 avisos de prazos antigos (o prazo foi adiado):
   * 1.194 avisos. A Academia Alfa tem UMA tarefa, já avisada deste prazo, e o
   * aviso dela é o último gravado: fora da primeira página.
   */
  function cenario(avisosAntigosPorTarefa = 5, opcoes: OpcoesDoDuble = {}) {
    sequencia = 0;
    const prazo = daquiA(30);
    const tarefas: Linha[] = [];
    const avisos: Linha[] = [];
    for (let i = 0; i < 199; i++) {
      const id = `bbbbbbbb-0000-4000-a000-${pad(i, 12)}`;
      tarefas.push(tarefa(id, ACADEMIA_BETA, RESPONSAVEL_BETA, prazo));
      for (let j = 1; j <= avisosAntigosPorTarefa; j++) avisos.push(aviso(id, RESPONSAVEL_BETA, daquiA(-60 * 24 * j)));
      avisos.push(aviso(id, RESPONSAVEL_BETA, prazo));
    }
    const tarefaAlfa = "ffffffff-0000-4000-a000-000000000001";
    tarefas.push(tarefa(tarefaAlfa, ACADEMIA_ALFA, RESPONSAVEL_ALFA, prazo));
    avisos.push(aviso(tarefaAlfa, RESPONSAVEL_ALFA, prazo));

    const b = postgrestComTeto(
      {
        organizations: [
          { id: ACADEMIA_BETA, status: "active" },
          { id: ACADEMIA_ALFA, status: "active" },
        ],
        crm_tasks: tarefas,
        user_organizations: [
          { organization_id: ACADEMIA_BETA, user_id: RESPONSAVEL_BETA, revoked_at: null },
          { organization_id: ACADEMIA_ALFA, user_id: RESPONSAVEL_ALFA, revoked_at: null },
        ],
        agent_inbox_items: avisos,
      },
      opcoes,
    );
    h.admin = {
      ...b.cliente,
      // Sem preferência gravada: o padrão do produto (aviso de antecedência ligado, 1 h).
      auth: { admin: { getUserById: async () => ({ data: { user: { user_metadata: {} } }, error: null }) } },
    };
    return { b, avisosGravados: avisos.length };
  }

  const rodar = async () => {
    const res = await lembreteDeTarefa(new NextRequest("http://localhost/api/v1/cron/task-reminder"));
    return { status: res.status, corpo: (await res.json()) as { data?: { examinadas: number; avisadas: number } } };
  };

  beforeEach(() => {
    h.push.mockReset();
    h.push.mockResolvedValue(undefined);
  });

  it("a tarefa da Alfa já avisada deste prazo, com o aviso depois da linha 1000, não é avisada de novo", async () => {
    const { b, avisosGravados } = cenario();
    expect(avisosGravados).toBeGreaterThan(1_000);

    const r = await rodar();

    expect(r.status).toBe(200);
    expect(r.corpo.data).toMatchObject({ examinadas: 200, avisadas: 0 });
    expect(escritasEm(b, "agent_inbox_items")).toEqual([]);
    expect(h.push).not.toHaveBeenCalled();
    leuPaginado(b, "agent_inbox_items");
  });

  it("leitura cortada (mais de 10 mil avisos) falha fechada: ninguém é avisado", async () => {
    // 199 × (50 antigos + 1) + 1 = 10.150 avisos: passa das 10 páginas.
    const { b } = cenario(50);

    const r = await rodar();

    expect(r.status).toBe(500);
    expect(escritasEm(b, "agent_inbox_items")).toEqual([]);
    expect(h.push).not.toHaveBeenCalled();
  });

  it("página ilegível no meio falha fechada: ninguém é avisado", async () => {
    let lidas = 0;
    const { b } = cenario(5, {
      falhaEm: (_n, tabela) => (tabela === "agent_inbox_items" && ++lidas === 2 ? "connection reset" : null),
    });

    const r = await rodar();

    expect(r.status).toBe(500);
    expect(escritasEm(b, "agent_inbox_items")).toEqual([]);
    expect(h.push).not.toHaveBeenCalled();
  });
});

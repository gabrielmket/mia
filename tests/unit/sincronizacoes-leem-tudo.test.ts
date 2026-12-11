/**
 * FORK MIA (MIA-385) — AS SINCRONIZAÇÕES FORA DE WORKER E CRON LEEM TUDO, NÃO
 * AS PRIMEIRAS 1000 LINHAS.
 *
 * A cerca `leitura-sem-teto-em-worker-e-cron` olha `lib/**\/*worker*`,
 * `lib/**\/*sweep*` e `app/api/v1/cron/**`. As funções abaixo rodam no caminho
 * desses crons (ou de uma sincronização), mas moram em `lib/` com outro nome,
 * e liam a empresa ou a instalação inteira sem `range`:
 *
 *   · `organizacoesOperantes` (histórico de conversas): a empresa depois da
 *     linha 1000 nunca tinha os avisos de "cliente respondido" fechados;
 *   · `sincronizarAvisoDoAgendador`: a empresa depois da linha 1000 nunca era
 *     avisada da falha do agendador, e a que tinha aviso aberto depois da linha
 *     1000 da Central ganhava um repetido a cada batida que falhasse;
 *   · `rodarLeadsDaMeta`: a empresa depois da linha 1000 de configurações
 *     ligadas nunca tinha os leads da Meta lidos;
 *   · `syncTemplates`: o modelo depois da linha 1000 do espelho que sumiu da
 *     Meta nunca era marcado DISABLED.
 *
 * (`apenasDeMembrosAtivos`, a sexta, tem os casos dela em
 * `agenda-apenas-de-membros-ativos.test.ts`.)
 *
 * Cada caso foi escrito para REPROVAR com a leitura antiga e passar com a nova,
 * que lê página a página por `lerTodasAsPaginas`. Leitura cortada no teto de
 * páginas falha fechada: lança, ou não grava nada.
 *
 * O banco é o dublê que corta como o de verdade
 * (`tests/helpers/postgrest-com-teto.ts`). Dado fictício: ids inventados.
 *
 *     npx vitest run tests/unit/sincronizacoes-leem-tudo.test.ts
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { postgrestComTeto, type Linha, type PostgrestComTeto } from "@/tests/helpers/postgrest-com-teto";

const h = vi.hoisted(() => ({
  admin: null as unknown,
  liberados: [] as string[],
}));

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => h.admin }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
// A rodada dos leads da Meta pergunta, empresa por empresa, se o módulo está
// liberado. O teste anota QUEM foi perguntado e responde "não": o que se mede é
// se a empresa depois da linha 1000 chegou a ser vista.
vi.mock("@/lib/leads-da-meta/liberacao", () => ({
  leadsDaMetaLiberados: vi.fn(async (_admin: unknown, org: string) => {
    h.liberados.push(org);
    return false;
  }),
}));

import { sincronizarAvisoDoAgendador, TITULO_DO_AVISO_DO_AGENDADOR } from "@/lib/channels/aviso-do-agendador";
import { organizacoesOperantes } from "@/lib/channels/historico/quedas";
import { syncTemplates } from "@/lib/channels/meta/template-sync";
import { rodarLeadsDaMeta } from "@/lib/leads-da-meta/rodada";

const pad = (n: number) => String(n).padStart(12, "0");
const empresa = (n: number) => `0e000000-0000-4000-8000-${pad(n)}`;

type Cliente = Parameters<typeof organizacoesOperantes>[0];
const cliente = (b: PostgrestComTeto) => b.cliente as unknown as Cliente;

/** Toda leitura da tabela paginou, em ordem da coluna pedida. */
function leuPaginado(b: PostgrestComTeto, tabela: string, coluna = "id") {
  const pedidos = b.pedidos.filter((p) => p.tabela === tabela);
  expect(pedidos.length).toBeGreaterThan(1);
  for (const p of pedidos) {
    expect(p.range).not.toBeNull();
    expect(p.ordem).toEqual([{ coluna, ascendente: true }]);
  }
}

beforeEach(() => {
  h.admin = null;
  h.liberados = [];
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("organizacoesOperantes lê todas as empresas que operam", () => {
  it("1.200 empresas ativas e 50 paradas: devolve as 1.200, paginado", async () => {
    const organizations: Linha[] = [];
    for (let n = 1; n <= 1250; n++) {
      organizations.push({ id: empresa(n), status: n > 1200 ? "suspended" : "active" });
    }
    const banco = postgrestComTeto({ organizations });

    const ids = await organizacoesOperantes(cliente(banco));

    expect(ids.length, "a empresa depois da linha 1000 sumiu do laço do cron").toBe(1200);
    expect(ids).toContain(empresa(1200));
    expect(ids).not.toContain(empresa(1201));
    leuPaginado(banco, "organizations");
  });

  it("leitura cortada no teto de páginas LANÇA, como o erro do banco", async () => {
    const organizations = Array.from({ length: 250 }, (_, i) => ({ id: empresa(i + 1), status: "active" }));
    const banco = postgrestComTeto({ organizations }, { maxRows: 10 });

    await expect(organizacoesOperantes(cliente(banco))).rejects.toThrow(/cortada/);
  });

  it("erro do banco na segunda página LANÇA", async () => {
    const organizations = Array.from({ length: 1200 }, (_, i) => ({ id: empresa(i + 1), status: "active" }));
    const banco = postgrestComTeto({ organizations }, { falhaEm: (n) => (n === 2 ? "statement timeout" : null) });

    await expect(organizacoesOperantes(cliente(banco))).rejects.toThrow(/statement timeout/);
  });
});

describe("sincronizarAvisoDoAgendador lê todas as empresas e todos os avisos abertos", () => {
  const log = () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() });
  type Log = Parameters<typeof sincronizarAvisoDoAgendador>[2];

  /** `n` empresas; as `avisadas` primeiras já têm o aviso aberto na Central. */
  function instalacao(n: number, avisadas: number): Record<string, Linha[]> {
    const organizations: Linha[] = [];
    const agent_inbox_items: Linha[] = [];
    for (let i = 1; i <= n; i++) {
      organizations.push({ id: empresa(i) });
      if (i <= avisadas) {
        agent_inbox_items.push({
          id: `0f000000-0000-4000-8000-${pad(i)}`,
          organization_id: empresa(i),
          kind: "other",
          title: TITULO_DO_AVISO_DO_AGENDADOR,
          status: "open",
        });
      }
    }
    return { organizations, agent_inbox_items };
  }

  it("1.200 empresas, 1.199 já avisadas: abre UM aviso, o da última, e nenhum repetido", async () => {
    const banco = postgrestComTeto(instalacao(1200, 1199));

    await sincronizarAvisoDoAgendador(cliente(banco), { estado: "falhou", motivo: "teste" }, log() as unknown as Log);

    const inseridos = banco.escritas.filter((e) => e.tabela === "agent_inbox_items" && e.op === "insert");
    expect(inseridos, "a empresa depois da linha 1000 não foi avisada (ou ganhou aviso repetido)").toEqual([
      { tabela: "agent_inbox_items", op: "insert", linhas: 1, recusada: false },
    ]);
    const daUltima = banco.tabelas.agent_inbox_items!.filter((l) => l.organization_id === empresa(1200));
    expect(daUltima).toHaveLength(1);
    leuPaginado(banco, "organizations");
    leuPaginado(banco, "agent_inbox_items");
  });

  it("1.200 empresas e todas avisadas: não abre nada (a de depois da linha 1000 não ganha repetido)", async () => {
    const banco = postgrestComTeto(instalacao(1200, 1200));

    await sincronizarAvisoDoAgendador(cliente(banco), { estado: "falhou", motivo: "teste" }, log() as unknown as Log);

    expect(banco.escritas.filter((e) => e.op === "insert")).toEqual([]);
  });

  it("leitura cortada no teto de páginas não abre aviso nenhum, e avisa no log", async () => {
    const banco = postgrestComTeto(instalacao(250, 0), { maxRows: 10 });
    const l = log();

    await sincronizarAvisoDoAgendador(cliente(banco), { estado: "falhou", motivo: "teste" }, l as unknown as Log);

    expect(banco.escritas).toEqual([]);
    expect(l.warn).toHaveBeenCalledTimes(1);
  });
});

describe("rodarLeadsDaMeta lê todas as configurações ligadas", () => {
  /** `n` configurações com a chave ligada. */
  function configuracoes(n: number): Linha[] {
    return Array.from({ length: n }, (_, i) => ({
      organization_id: empresa(i + 1),
      ativo: true,
      dias_de_recuperacao: 7,
    }));
  }

  it("1.200 empresas com a chave ligada: as 1.200 são vistas, paginado pela chave", async () => {
    const banco = postgrestComTeto({
      mia_leads_da_meta_config: configuracoes(1200),
      mia_leads_da_meta_leituras: [],
      mia_leads_da_meta_recebidos: [],
    });

    await rodarLeadsDaMeta(cliente(banco), { requestId: "teste" });

    expect(h.liberados.length, "a empresa depois da linha 1000 nunca teve os leads da Meta lidos").toBe(1200);
    expect(h.liberados).toContain(empresa(1200));
    leuPaginado(banco, "mia_leads_da_meta_config", "organization_id");
  });

  it("leitura cortada no teto de páginas LANÇA antes de rodar qualquer empresa", async () => {
    const banco = postgrestComTeto({ mia_leads_da_meta_config: configuracoes(250) }, { maxRows: 10 });

    await expect(rodarLeadsDaMeta(cliente(banco), { requestId: "teste" })).rejects.toThrow(/cortada/);
    expect(h.liberados).toEqual([]);
  });
});

describe("syncTemplates lê o espelho inteiro", () => {
  const ORG = empresa(1);
  const WABA = "waba-de-teste";

  /** A Meta responde com UM modelo só, numa página. */
  function metaComUmModelo() {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            data: [{ id: "9001", name: "boas_vindas", language: "pt_BR", status: "APPROVED", category: "UTILITY", components: [] }],
            paging: {},
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      ),
    );
  }

  /**
   * 1.100 linhas no espelho: 1.099 já DISABLED, e a ÚLTIMA da ordem de `id`
   * APPROVED, mas sumida da Meta. Só lendo o espelho inteiro ela é desativada.
   */
  function espelho(): Linha[] {
    return Array.from({ length: 1100 }, (_, i) => ({
      id: `0d000000-0000-4000-8000-${pad(i + 1)}`,
      organization_id: ORG,
      waba_id: WABA,
      name: `antigo_${pad(i + 1)}`,
      language: "pt_BR",
      status: i === 1099 ? "APPROVED" : "DISABLED",
      contract_hash: "h",
    }));
  }

  /** O dublê não conhece `upsert`: o teste só precisa que ele não falhe. */
  function comUpsert(b: PostgrestComTeto) {
    return {
      ...b.cliente,
      from: (tabela: string) => Object.assign(b.cliente.from(tabela), { upsert: async () => ({ data: null, error: null }) }),
    };
  }

  it("o modelo depois da linha 1000 que sumiu da Meta é marcado DISABLED", async () => {
    metaComUmModelo();
    const banco = postgrestComTeto({ meta_templates: espelho() });
    h.admin = comUpsert(banco);

    const contas = await syncTemplates({ organizationId: ORG, wabaId: WABA, token: "token-de-teste", graphVersion: "v22.0" });

    expect(contas.disabled, "o modelo sumido depois da linha 1000 do espelho ficou APPROVED").toBe(1);
    const ultimo = banco.tabelas.meta_templates!.find((l) => l.name === `antigo_${pad(1100)}`);
    expect(ultimo?.status).toBe("DISABLED");
    leuPaginado(banco, "meta_templates");
  });

  it("leitura cortada no teto de páginas LANÇA e não marca nada", async () => {
    metaComUmModelo();
    const banco = postgrestComTeto({ meta_templates: espelho() }, { maxRows: 10 });
    h.admin = comUpsert(banco);

    await expect(
      syncTemplates({ organizationId: ORG, wabaId: WABA, token: "token-de-teste", graphVersion: "v22.0" }),
    ).rejects.toThrow(/cortada/);
    expect(banco.escritas).toEqual([]);
  });
});

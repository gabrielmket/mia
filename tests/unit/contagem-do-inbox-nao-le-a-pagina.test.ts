import type { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * FORK MIA (MIA-380): as contagens do inbox pedem `limit(0)`.
 *
 * O badge das abas se refaz a cada 30 s com a tela aberta. Cada contagem é
 * `count: "exact"` + `head: true`, e o PostgREST monta para ela duas leituras com
 * o mesmo `where`: a página (`pgrst_source`, até 1000 linhas) e o total
 * (`pgrst_source_count`). O `head` só descarta o corpo depois que as duas rodaram.
 * Na Fila e no Automático o `where` chama `comando_da_conversa` linha a linha, e
 * a conta custava o dobro. Medido na produção em 28/11/2026: 1,57 s com a página
 * e 0,82 s com `LIMIT 0`, o mesmo total. Com `limit=0` o PostgREST 14 responde
 * um `Content-Range` só com o total (asterisco, barra, total), e o supabase-js lê o
 * total do mesmo jeito.
 *
 * O que este arquivo segura: TODA contagem exata da rota leva `limit(0)` (a Fila,
 * o Automático, Minhas, Todas, Pessoal e a contagem por fila), e as pastas de
 * histórico, que contam LINHAS, continuam com o teto de cem (o controle).
 */

const ORG = "0a0a0a0a-0000-4000-8000-0000000000c1";
const USUARIO = "0a0a0a0a-1111-4000-8000-0000000000c1";
const SETOR = "0a0a0a0a-2222-4000-8000-0000000000c1";
const PESSOAL = "0a0a0a0a-3333-4000-8000-0000000000c1";

type Registro = {
  tabela: string;
  count?: string;
  head?: boolean;
  limite?: number;
  filtros: Array<[string, string, unknown]>;
};

const h = vi.hoisted(() => ({ consultas: [] as Registro[], total: 7 }));

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: { getUser: async () => ({ data: { user: { id: USUARIO } }, error: null }) },
    from(tabela: string) {
      const registro: Registro = { tabela, filtros: [] };
      h.consultas.push(registro);
      const filtro =
        (tipo: string) =>
        (coluna: string, ...resto: unknown[]) => {
          registro.filtros.push([tipo, coluna, resto.at(-1)]);
          return consulta;
        };
      const consulta: Record<string, unknown> = {
        select(_colunas: string, opcoes?: { count?: string; head?: boolean }) {
          registro.count = opcoes?.count;
          registro.head = opcoes?.head;
          return consulta;
        },
        eq: filtro("eq"),
        not: filtro("not"),
        in: filtro("in"),
        is: filtro("is"),
        gt: filtro("gt"),
        or: filtro("or"),
        filter: filtro("filter"),
        limit(n: number) {
          registro.limite = n;
          return consulta;
        },
        then(resolver: (v: unknown) => unknown, rejeitar?: (e: unknown) => unknown) {
          // Como o PostgREST: o total da contagem exata NÃO depende do `limit`
          // (vem do `pgrst_source_count`); o `data` do `head` é nulo.
          const resposta =
            tabela === "attendant_sectors"
              ? { data: [{ id: SETOR }], error: null, count: null }
              : registro.count === "exact"
                ? { data: null, error: null, count: h.total }
                : { data: [], error: null, count: null };
          return Promise.resolve(resposta).then(resolver, rejeitar);
        },
      };
      return consulta;
    },
  }),
}));
vi.mock("@/lib/auth/server", () => ({
  loadAuthUser: async () => ({ id: USUARIO, idioma: "pt-BR" }),
}));
vi.mock("@/lib/auth/require-role", () => ({
  orgAtivaDaApi: async () => ({ ok: true, org: { orgId: ORG, role: "manager" } }),
}));
vi.mock("@/lib/channels/desativado", () => ({ idsDosCanaisDesativados: async () => [] }));
vi.mock("@/lib/ai/agents/org-tem-automatico", () => ({ orgTemAutomatico: async () => true }));
// Um contato pessoal visível faz a contagem da aba Pessoal existir.
vi.mock("@/app/api/v1/conversations/_handler", () => ({
  idsDeContatosPessoais: async () => [PESSOAL],
  idsDeContatosPessoaisVisiveis: async () => [PESSOAL],
}));

const { GET } = await import("@/app/api/v1/conversations/counts/route");

async function contar() {
  const req = {
    nextUrl: new URL("http://x/api/v1/conversations/counts"),
  } as unknown as NextRequest;
  const corpo = (await (await GET(req)).json()) as { data: Record<string, unknown> };
  return corpo.data;
}

const exatas = () => h.consultas.filter((c) => c.tabela === "conversations" && c.count === "exact");
const daPasta = (status: string) =>
  h.consultas.find(
    (c) =>
      c.tabela === "conversations" &&
      c.count === undefined &&
      c.filtros.some(
        ([tipo, coluna, valor]) => tipo === "eq" && coluna === "status" && valor === status,
      ),
  );
const temComando = (c: Registro) =>
  c.filtros.some(([, coluna]) => coluna === "comando_da_conversa");

describe("MIA-380: as contagens exatas do inbox não leem a página", () => {
  beforeEach(() => {
    h.consultas = [];
  });

  it("toda contagem exata leva `limit(0)`, com `head`", async () => {
    await contar();
    // Fila, Automático, Minhas, Todas, Pessoal e a contagem da única fila.
    expect(exatas()).toHaveLength(6);
    for (const c of exatas()) {
      expect(c.head, "contagem sem head").toBe(true);
      expect(c.limite, "contagem exata sem limit(0)").toBe(0);
    }
  });

  it("inclui as três que chamam `comando_da_conversa`, as que custavam o dobro", async () => {
    await contar();
    const comComando = exatas().filter(temComando);
    // Fila, Automático e a contagem por fila.
    expect(comComando).toHaveLength(3);
    for (const c of comComando) expect(c.limite).toBe(0);
  });

  it("os números saem do total, não da página: nada muda no badge", async () => {
    const c = await contar();
    expect(c.fila).toBe(h.total);
    expect(c.automatico).toBe(h.total);
    expect(c.mine).toBe(h.total);
    expect(c.all).toBe(h.total);
    expect(c.pessoal).toBe(h.total);
    expect(c.por_fila).toEqual({ [SETOR]: h.total });
  });

  it("CONTROLE: as pastas de histórico continuam trazendo até cem linhas, sem count", async () => {
    await contar();
    for (const status of ["closed", "archived"]) {
      const pasta = daPasta(status);
      expect(pasta, `pasta ${status} não consultada`).toBeDefined();
      expect(pasta?.count).toBeUndefined();
      expect(pasta?.limite).toBe(100);
    }
  });
});

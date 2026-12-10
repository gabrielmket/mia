/**
 * FORK MIA (D12, MIA-747) · as cinco rotas do assistente fora do chat, pela
 * PORTA (as regras das libs já têm teste próprio):
 *
 *   - `o-que-falta`  (GET/POST) o bloco "O que falta" do passo a passo e do
 *     Início: o retrato é só do administrador, o suporte não grava, quem não
 *     deve ver recebe `aparece: false` sem leitura nenhuma;
 *   - `trilhas`      (GET/POST) o "Me mostra como": o assistente desligado para
 *     o papel, a trilha desligada e a de outro papel barram antes do progresso;
 *   - `pedir`        (POST) o "Pedir à pessoa": só alguém da MESMA empresa, com
 *     vínculo ativo, que não seja quem pede, 5 em 10 min, e a auditoria sem o
 *     texto do pedido;
 *   - `preferencias` (PUT) o resumo da manhã da própria pessoa;
 *   - `propostas`    (GET) a lista das propostas.
 *
 * A empresa vem sempre da sessão: corpo e consulta são `.strict()`, então
 * `organization_id` é recusado (422), não ignorado.
 *
 * Sem rede e sem banco: o Supabase é um banco de mentira em memória que aplica
 * os filtros que a rota pede (`eq`, `is`, `in`), para que tirar um filtro da
 * rota apareça como resposta errada, não só como chamada a menos. De verdade
 * ficam `oQueFaltaAparece`, `papelUsaOAssistente`, `situacoesDasTrilhas`,
 * `trilhaRecomendada`, o catálogo das trilhas, `traduzir`, `caminhoDaTela` e
 * `rotuloDaTela`.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { CONFIG_PADRAO, type ConfigDoAssistente } from "@/lib/assistente/config";
import { rotuloDaTela } from "@/lib/assistente/telas";
import { TRILHAS, trilhaPorId } from "@/lib/assistente/trilhas/catalogo";
import {
  CONFIG_PADRAO_DAS_TRILHAS,
  situacoesDasTrilhas,
  trilhaRecomendada,
  type ConfigDasTrilhas,
} from "@/lib/assistente/trilhas/estado";
import { traduzir } from "@/lib/i18n/dicionario";

type Linha = Record<string, unknown>;
type Filtro = [metodo: string, coluna: string, valor: unknown];
interface Consulta {
  banco: "sessao" | "admin";
  tabela: string;
  filtros: Filtro[];
  escrita: { tipo: "insert" | "update"; valores: Linha } | null;
}

const h = vi.hoisted(() => ({
  bloqueio: null as Response | null,
  papeisPedidos: [] as Array<{ papel: string; resource: unknown }>,
  user: {
    id: "",
    idioma: "pt-BR",
    full_name: "Carla Mendes" as string | null,
    support: null as unknown,
  },
  org: { orgId: "", role: "admin" },
  tabelas: {} as Record<string, Array<Record<string, unknown>>>,
  consultas: [] as Array<{
    banco: "sessao" | "admin";
    tabela: string;
    filtros: Array<[string, string, unknown]>;
    escrita: { tipo: "insert" | "update"; valores: Record<string, unknown> } | null;
  }>,
  erroDoBanco: null as { message: string } | null,
  // o-que-falta
  evolucoes: [] as unknown[],
  lerEvolucao: [] as unknown[][],
  guardou: false,
  retratos: [] as unknown[][],
  modulos: [] as string[],
  modulosLanca: false,
  modulosLigados: 0,
  oQueFaltaLanca: false,
  oQueFalta: [] as unknown[][],
  // trilhas
  configDoAssistente: null as unknown,
  configDasTrilhas: null as unknown,
  feitasNaEmpresa: [] as string[],
  moduloLiberado: "sim" as "sim" | "nao" | "lanca",
  equipe: [] as Array<{ user_id: string; nome: string; papel: string }>,
  diretorio: [] as string[],
  progresso: [] as Array<{ fn: string; args: unknown[] }>,
  progressoLanca: false,
  // pedir
  rajada: true,
  rajadas: [] as unknown[][],
  avisoGrava: true,
  avisos: [] as unknown[][],
  auditorias: [] as unknown[],
  // propostas
  contextos: [] as unknown[],
  listas: [] as unknown[][],
  lista: [] as unknown[] | null,
}));

// ── o banco de mentira: aplica os filtros da rota às linhas de `h.tabelas` ──
function bancoDeMentira(banco: "sessao" | "admin") {
  return {
    banco,
    from(tabela: string) {
      const c: Consulta = { banco, tabela, filtros: [], escrita: null };
      h.consultas.push(c);
      let teto = Infinity;
      const casa = (l: Linha) =>
        c.filtros.every(([m, col, v]) => {
          if (m === "eq") return l[col] === v;
          if (m === "is") return (l[col] ?? null) === v;
          if (m === "in") return (v as unknown[]).includes(l[col]);
          return true;
        });
      const linhas = () => (h.tabelas[tabela] ?? []).filter(casa).slice(0, teto);
      const q = {
        select: () => q,
        eq: (col: string, v: unknown) => (c.filtros.push(["eq", col, v]), q),
        is: (col: string, v: unknown) => (c.filtros.push(["is", col, v]), q),
        in: (col: string, v: unknown[]) => (c.filtros.push(["in", col, v]), q),
        order: () => q,
        limit: (n: number) => ((teto = n), q),
        insert: (valores: Linha) => ((c.escrita = { tipo: "insert", valores }), q),
        update: (valores: Linha) => ((c.escrita = { tipo: "update", valores }), q),
        maybeSingle: async () => ({ data: linhas()[0] ?? null, error: null }),
        then: (ok: (v: unknown) => unknown, falha?: (e: unknown) => unknown) =>
          Promise.resolve(
            c.escrita ? { data: null, error: h.erroDoBanco } : { data: linhas(), error: null },
          ).then(ok, falha),
      };
      return q;
    },
  };
}

vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: async () => h.bloqueio }));
vi.mock("@/lib/auth/require-role", () => ({
  requireRole: async (papel: string, opts?: { resource?: unknown }) => {
    h.papeisPedidos.push({ papel, resource: opts?.resource });
    return { ok: true, user: { ...h.user }, org: { ...h.org } };
  },
}));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => bancoDeMentira("sessao") }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => bancoDeMentira("admin") }));
vi.mock("@/lib/audit", () => ({
  audit: async (entrada: unknown) => void h.auditorias.push(entrada),
}));
vi.mock("@/lib/ai/dispatcher/rate-limit", () => ({
  checkRateLimit: async (...args: unknown[]) => (h.rajadas.push(args), { allowed: h.rajada }),
}));
vi.mock("@/lib/instalacao/modulos", () => ({
  modulosLigados: async () => {
    h.modulosLigados += 1;
    if (h.modulosLanca) throw new Error("instalação fora do ar");
    return h.modulos;
  },
}));
vi.mock("@/lib/assistente/leituras/o-que-falta", () => ({
  lerOQueFalta: async (...args: unknown[]) => {
    h.oQueFalta.push(args);
    if (h.oQueFaltaLanca) throw new Error("checklist fora do ar");
    return {
      rotulo: { itens: [], marca: "rotulo-de-teste" },
      organizacao: {},
      onboardingState: null,
    };
  },
}));
vi.mock("@/lib/assistente/retratos", () => ({
  lerEvolucao: async (...args: unknown[]) => {
    h.lerEvolucao.push(args);
    return h.evolucoes[h.lerEvolucao.length - 1] ?? h.evolucoes[h.evolucoes.length - 1];
  },
  guardarRetrato: async (...args: unknown[]) => (h.retratos.push(args), h.guardou),
}));
vi.mock("@/lib/assistente/config", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  lerConfigDoAssistente: async () => h.configDoAssistente,
}));
vi.mock("@/lib/assistente/trilhas/progresso", () => {
  const registra =
    (fn: string, resposta: (args: unknown[]) => unknown) =>
    async (...args: unknown[]) => {
      h.progresso.push({ fn, args });
      if (h.progressoLanca) throw new Error("banco fora do ar");
      return resposta(args);
    };
  return {
    lerConfigDasTrilhas: async () => (
      h.progresso.push({ fn: "lerConfigDasTrilhas", args: [] }),
      h.configDasTrilhas
    ),
    lerProgressoDaPessoa: async (...args: unknown[]) => (
      h.progresso.push({ fn: "lerProgressoDaPessoa", args }),
      []
    ),
    trilhasFeitasNaEmpresa: async (...args: unknown[]) => (
      h.progresso.push({ fn: "trilhasFeitasNaEmpresa", args }),
      new Set(h.feitasNaEmpresa)
    ),
    comecarTrilha: registra("comecarTrilha", () => ({ marca: "progresso" })),
    avancarTrilha: registra("avancarTrilha", () => ({ marca: "progresso" })),
    pausarTrilha: registra("pausarTrilha", () => ({ marca: "progresso" })),
    conferirPasso: registra("conferirPasso", () => ({ conferido: true, marca: "passo" })),
    conferirObjetivo: registra("conferirObjetivo", () => ({ conferido: true, marca: "objetivo" })),
    contarNoPasso: registra("contarNoPasso", () => undefined),
  };
});
vi.mock("@/lib/assistente/diretorio", () => ({
  diretorioDaEquipe: async (orgId: string) => (h.diretorio.push(orgId), h.equipe),
}));
vi.mock("@/lib/modulos/liberacao", () => ({
  moduloLiberado: async () => {
    if (h.moduloLiberado === "lanca") throw new Error("liberação fora do ar");
    return h.moduloLiberado === "sim";
  },
}));
vi.mock("@/lib/assistente/avisos", () => ({
  avisarNoSino: async (...args: unknown[]) => (h.avisos.push(args), h.avisoGrava),
}));
vi.mock("@/lib/assistente/propostas/contexto-da-rota", () => ({
  contextoDaRotaDasPropostas: async (authz: unknown) => (
    h.contextos.push(authz),
    { marca: "contexto-da-sessao" }
  ),
}));
vi.mock("@/lib/assistente/propostas/leitura", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  lerLista: async (...args: unknown[]) => (h.listas.push(args), h.lista),
}));

const OQueFalta = await import("@/app/api/v1/assistente/o-que-falta/route");
const Trilhas = await import("@/app/api/v1/assistente/trilhas/route");
const { POST: PEDIR } = await import("@/app/api/v1/assistente/pedir/route");
const { PUT: PREFERENCIAS } = await import("@/app/api/v1/assistente/preferencias/route");
const { GET: PROPOSTAS } = await import("@/app/api/v1/assistente/propostas/route");

const ORG = "0f000000-0000-4000-8000-0000000000a1";
const OUTRA_ORG = "0f000000-0000-4000-8000-0000000000a2";
const QUEM = "0f000000-0000-4000-8000-0000000000b1";
const PARA = "0f000000-0000-4000-8000-0000000000b2";
const ADMIN_2 = "0f000000-0000-4000-8000-0000000000b3";
const P1 = "0f000000-0000-4000-8000-0000000000c1";
const P2 = "0f000000-0000-4000-8000-0000000000c2";

const EVOLUCAO = {
  ao_entrar: 7,
  ao_entrar_em: "2026-12-01T12:00:00Z",
  ultimo: 4,
  zerou: false,
  zerou_em: null,
};
const EVOLUCAO_DEPOIS = { ...EVOLUCAO, ultimo: 3 };

function corpo(metodo: string, url: string, dado?: unknown) {
  return new Request(`http://localhost${url}`, {
    method: metodo,
    body: dado === undefined ? undefined : typeof dado === "string" ? dado : JSON.stringify(dado),
    headers: { "content-type": "application/json" },
  }) as never;
}
const get = (url: string) => new Request(`http://localhost${url}`) as never;
const json = async (r: Response) =>
  (await r.json()) as {
    data?: Record<string, unknown>;
    error?: { code: string; message: string; details?: unknown };
  };
const consultasDe = (tabela: string) => h.consultas.filter((c) => c.tabela === tabela);
const fns = () => h.progresso.map((p) => p.fn);
const bloqueioDoSuporte = () => new Response("somente leitura", { status: 403 });

beforeEach(() => {
  h.bloqueio = null;
  h.papeisPedidos = [];
  h.user = { id: QUEM, idioma: "pt-BR", full_name: "Carla Mendes", support: null };
  h.org = { orgId: ORG, role: "admin" };
  h.tabelas = {
    organizations: [{ id: ORG, onboarding_state: {}, onboarded_at: null, demonstracao: false }],
    user_organizations: [{ organization_id: ORG, user_id: PARA, revoked_at: null }],
  };
  h.consultas = [];
  h.erroDoBanco = null;
  h.evolucoes = [EVOLUCAO, EVOLUCAO_DEPOIS];
  h.lerEvolucao = [];
  h.guardou = false;
  h.retratos = [];
  h.modulos = [];
  h.modulosLanca = false;
  h.modulosLigados = 0;
  h.oQueFaltaLanca = false;
  h.oQueFalta = [];
  h.configDoAssistente = { ...CONFIG_PADRAO } satisfies ConfigDoAssistente;
  h.configDasTrilhas = { ...CONFIG_PADRAO_DAS_TRILHAS, desligadas: [] } satisfies ConfigDasTrilhas;
  h.feitasNaEmpresa = [];
  h.moduloLiberado = "sim";
  h.equipe = [];
  h.diretorio = [];
  h.progresso = [];
  h.progressoLanca = false;
  h.rajada = true;
  h.rajadas = [];
  h.avisoGrava = true;
  h.avisos = [];
  h.auditorias = [];
  h.contextos = [];
  h.listas = [];
  h.lista = [];
});

// ─────────────────────────────────────────────────────────────────────────────
describe('"O que falta" (GET e POST /api/v1/assistente/o-que-falta)', () => {
  it("GET pede o somente leitura e POST pede o administrador, os dois com o recurso dos retratos", async () => {
    await OQueFalta.GET(get("/api/v1/assistente/o-que-falta"));
    await OQueFalta.POST(corpo("POST", "/api/v1/assistente/o-que-falta"));
    expect(h.papeisPedidos).toEqual([
      { papel: "viewer", resource: "mia_assistente_retratos" },
      { papel: "admin", resource: "mia_assistente_retratos" },
    ]);
  });

  it("POST no acompanhamento do suporte volta o bloqueio, sem chegar no papel nem no retrato", async () => {
    h.bloqueio = bloqueioDoSuporte();
    const r = await OQueFalta.POST(corpo("POST", "/api/v1/assistente/o-que-falta"));
    expect(r.status).toBe(403);
    expect(h.papeisPedidos).toEqual([]);
    expect(h.consultas).toEqual([]);
    expect(h.retratos).toEqual([]);
  });

  it("a empresa é lida pelo id da sessão; sem a linha, 404", async () => {
    h.tabelas.organizations = [
      { id: OUTRA_ORG, onboarding_state: {}, onboarded_at: null, demonstracao: false },
    ];
    const r = await OQueFalta.GET(get("/api/v1/assistente/o-que-falta"));
    expect(r.status).toBe(404);
    expect((await json(r)).error?.message).toBe("Empresa não encontrada.");
    expect(consultasDe("organizations")[0]?.filtros).toEqual([["eq", "id", ORG]]);
    expect(h.oQueFalta).toEqual([]);
  });

  it("em espanhol, a frase do 404 sai traduzida", async () => {
    h.user.idioma = "es";
    h.tabelas.organizations = [];
    const r = await OQueFalta.GET(get("/api/v1/assistente/o-que-falta"));
    const frase = traduzir("Empresa não encontrada.", "es");
    expect(frase).not.toBe("Empresa não encontrada.");
    expect((await json(r)).error?.message).toBe(frase);
  });

  it("o atendente recebe `aparece: false` sem leitura nenhuma", async () => {
    h.org.role = "agent";
    const r = await OQueFalta.GET(get("/api/v1/assistente/o-que-falta"));
    expect(r.status).toBe(200);
    const { data } = await json(r);
    expect(data).toMatchObject({
      criterio: { aparece: false },
      rotulo: null,
      evolucao: null,
      pode_aplicar: false,
    });
    expect(h.lerEvolucao).toEqual([]);
    expect(h.oQueFalta).toEqual([]);
    expect(h.modulosLigados).toBe(0);
  });

  it("o gestor no passo a passo recebe o rótulo e a evolução, mas não aplica; o administrador aplica", async () => {
    h.org.role = "manager";
    const gestor = (await json(await OQueFalta.GET(get("/api/v1/assistente/o-que-falta")))).data;
    expect(gestor).toMatchObject({
      criterio: { aparece: true, onde: "passo_a_passo" },
      rotulo: { marca: "rotulo-de-teste" },
      evolucao: EVOLUCAO,
      pode_aplicar: false,
    });

    h.org.role = "admin";
    h.lerEvolucao = [];
    const admin = (await json(await OQueFalta.GET(get("/api/v1/assistente/o-que-falta")))).data;
    expect(admin).toMatchObject({ rotulo: { marca: "rotulo-de-teste" }, pode_aplicar: true });
  });

  it("lerOQueFalta recebe a empresa da sessão e a cobrança conforme os módulos da instalação", async () => {
    h.modulos = ["cobranca"];
    await OQueFalta.GET(get("/api/v1/assistente/o-que-falta"));
    h.modulos = ["agencias"];
    await OQueFalta.GET(get("/api/v1/assistente/o-que-falta"));
    expect(h.oQueFalta.map((a) => a[1])).toEqual([
      expect.objectContaining({ organizationId: ORG, papel: "admin", cobrancaLigada: true }),
      expect.objectContaining({ organizationId: ORG, papel: "admin", cobrancaLigada: false }),
    ]);
    expect((h.oQueFalta[0]?.[0] as { banco: string }).banco).toBe("sessao");
  });

  it("os módulos que lançam contam como cobrança desligada, sem derrubar", async () => {
    h.modulosLanca = true;
    const r = await OQueFalta.GET(get("/api/v1/assistente/o-que-falta"));
    expect(r.status).toBe(200);
    expect(h.oQueFalta[0]?.[1]).toMatchObject({ cobrancaLigada: false });
  });

  it("a leitura que lança dá 503", async () => {
    h.oQueFaltaLanca = true;
    const r = await OQueFalta.GET(get("/api/v1/assistente/o-que-falta"));
    expect(r.status).toBe(503);
    expect((await json(r)).error?.message).toBe("Não deu para ver o que falta agora.");
  });

  it("GET nunca guarda retrato, mesmo do administrador", async () => {
    h.guardou = true;
    const { data } = await json(await OQueFalta.GET(get("/api/v1/assistente/o-que-falta")));
    expect(h.retratos).toEqual([]);
    expect(data).toMatchObject({ guardou_retrato: false, evolucao: EVOLUCAO });
  });

  it("POST guarda o retrato da tela; quando guardou, relê a evolução", async () => {
    h.guardou = true;
    const { data } = await json(
      await OQueFalta.POST(corpo("POST", "/api/v1/assistente/o-que-falta")),
    );
    expect(h.retratos).toHaveLength(1);
    expect(h.retratos[0]?.[1]).toEqual({
      organizationId: ORG,
      rotulo: { itens: [], marca: "rotulo-de-teste" },
      origem: "tela",
    });
    expect(h.lerEvolucao).toHaveLength(2);
    expect(data).toMatchObject({ guardou_retrato: true, evolucao: EVOLUCAO_DEPOIS });
  });

  it("POST que não guardou (nada mudou) não relê", async () => {
    h.guardou = false;
    const { data } = await json(
      await OQueFalta.POST(corpo("POST", "/api/v1/assistente/o-que-falta")),
    );
    expect(h.retratos).toHaveLength(1);
    expect(h.lerEvolucao).toHaveLength(1);
    expect(data).toMatchObject({ guardou_retrato: false, evolucao: EVOLUCAO });
  });
});

// ─────────────────────────────────────────────────────────────────────────────
describe('trilhas, o "Me mostra como" (GET e POST /api/v1/assistente/trilhas)', () => {
  const postar = (dado: unknown) => Trilhas.POST(corpo("POST", "/api/v1/assistente/trilhas", dado));

  it("GET e POST pedem o somente leitura, com o recurso das trilhas", async () => {
    await Trilhas.GET();
    await postar({ acao: "comecar", trilha: "relatorio" });
    expect(h.papeisPedidos).toEqual([
      { papel: "viewer", resource: "mia_assistente_trilhas" },
      { papel: "viewer", resource: "mia_assistente_trilhas" },
    ]);
  });

  it("GET com o assistente desligado para o papel: `disponivel: false`, sem ler progresso nem equipe", async () => {
    h.org.role = "agent";
    h.configDoAssistente = { ...CONFIG_PADRAO, papeis: ["manager", "admin"] };
    const r = await Trilhas.GET();
    expect(r.status).toBe(200);
    expect((await json(r)).data).toEqual({
      disponivel: false,
      me_mostra_como: false,
      trilhas: [],
      recomendada: null,
      quem_pode: null,
    });
    expect(h.progresso).toEqual([]);
    expect(h.diretorio).toEqual([]);
  });

  it("GET ligado devolve as situações, a recomendada e quem pode, sem contar quem pergunta", async () => {
    h.org.role = "admin";
    h.configDasTrilhas = { ...CONFIG_PADRAO_DAS_TRILHAS, desligadas: ["email"] };
    h.feitasNaEmpresa = ["numero"];
    h.equipe = [
      { user_id: QUEM, nome: "Carla Mendes", papel: "admin" },
      { user_id: PARA, nome: "Marina Souza", papel: "manager" },
      { user_id: ADMIN_2, nome: "Beatriz Nunes", papel: "admin" },
    ];
    h.tabelas.mia_assistente_trilhas = [
      {
        organization_id: ORG,
        trilha: "numero",
        user_id: ADMIN_2,
        situacao: "feita",
        feita_em: "2026-12-02T10:00:00Z",
      },
    ];
    const r = await Trilhas.GET();
    expect(r.status).toBe(200);
    const data = (await json(r)).data as {
      disponivel: boolean;
      papel: string;
      trilhas: Array<{ id: string; estado: string; quem_fez: string | null }>;
      recomendada: string | null;
      quem_pode: unknown;
    };
    expect(data.disponivel).toBe(true);
    expect(data.papel).toBe("admin");
    expect(data.trilhas.map((t) => t.id)).toEqual(
      TRILHAS.map((t) => t.id).filter((id) => id !== "email"),
    );
    expect(data.trilhas.find((t) => t.id === "numero")).toMatchObject({
      estado: "feita",
      quem_fez: "Beatriz Nunes",
    });
    const esperada = trilhaRecomendada(
      situacoesDasTrilhas({
        papel: "admin",
        progresso: [],
        feitasNaEmpresa: new Set(["numero"] as const),
        modulos: new Set(["disparador", "email_marketing"]),
        config: h.configDasTrilhas as ConfigDasTrilhas,
      }),
      h.configDasTrilhas as ConfigDasTrilhas,
    );
    expect(data.recomendada).toBe(esperada);
    expect(data.quem_pode).toEqual({
      manager: { user_id: PARA, nome: "Marina Souza" },
      admin: { user_id: ADMIN_2, nome: "Beatriz Nunes" },
    });
    expect(h.diretorio).toEqual([ORG]);
    expect(h.progresso.find((p) => p.fn === "lerProgressoDaPessoa")?.args.slice(1)).toEqual([
      ORG,
      QUEM,
    ]);
    expect(consultasDe("mia_assistente_trilhas")[0]?.filtros).toContainEqual([
      "eq",
      "organization_id",
      ORG,
    ]);
  });

  it("a liberação de módulo que lança conta como desligado, sem derrubar", async () => {
    h.moduloLiberado = "lanca";
    const r = await Trilhas.GET();
    expect(r.status).toBe(200);
    const trilhas = ((await json(r)).data as { trilhas: Array<{ id: string; estado: string }> })
      .trilhas;
    expect(trilhas.find((t) => t.id === "broadcast")?.estado).toBe("sem_modulo");
    expect(trilhas.find((t) => t.id === "email")?.estado).toBe("sem_modulo");

    h.moduloLiberado = "sim";
    const ligado = (
      (await json(await Trilhas.GET())).data as { trilhas: Array<{ id: string; estado: string }> }
    ).trilhas;
    expect(ligado.find((t) => t.id === "email")?.estado).not.toBe("sem_modulo");
  });

  it("POST no acompanhamento do suporte volta o bloqueio antes de tudo", async () => {
    h.bloqueio = bloqueioDoSuporte();
    const r = await postar({ acao: "comecar", trilha: "relatorio" });
    expect(r.status).toBe(403);
    expect(h.papeisPedidos).toEqual([]);
    expect(h.progresso).toEqual([]);
  });

  it.each([
    ["corpo que não é JSON", "isto não é json"],
    ["acao fora da lista", { acao: "apagar", trilha: "relatorio" }],
    ["trilha fora da lista", { acao: "comecar", trilha: "inventada" }],
    ["passo 50", { acao: "avancar", trilha: "relatorio", passo: 50 }],
    [
      "campo a mais (a empresa no corpo)",
      { acao: "comecar", trilha: "relatorio", organization_id: OUTRA_ORG },
    ],
  ])("%s dá 422", async (_caso, dado) => {
    const r = await postar(dado);
    expect(r.status).toBe(422);
    expect((await json(r)).error?.message).toBe("Pedido inválido.");
    expect(h.progresso).toEqual([]);
  });

  it("assistente desligado para o papel dá 403, sem tocar no progresso", async () => {
    h.configDoAssistente = { ...CONFIG_PADRAO, ligado: false };
    const r = await postar({ acao: "comecar", trilha: "relatorio" });
    expect(r.status).toBe(403);
    expect(h.progresso).toEqual([]);
  });

  it('"Me mostra como" desligado ou a trilha desligada dão 409, sem função de progresso', async () => {
    h.configDasTrilhas = { ...CONFIG_PADRAO_DAS_TRILHAS, meMostraComo: false, desligadas: [] };
    expect((await postar({ acao: "comecar", trilha: "relatorio" })).status).toBe(409);
    h.configDasTrilhas = { ...CONFIG_PADRAO_DAS_TRILHAS, desligadas: ["relatorio"] };
    expect((await postar({ acao: "comecar", trilha: "relatorio" })).status).toBe(409);
    expect(fns().filter((f) => f !== "lerConfigDasTrilhas")).toEqual([]);
  });

  it("a trilha de outro papel dá 403, sem função de progresso", async () => {
    h.org.role = "agent";
    expect(trilhaPorId("numero")?.papel).toBe("admin");
    const r = await postar({ acao: "comecar", trilha: "numero" });
    expect(r.status).toBe(403);
    expect(fns().filter((f) => f !== "lerConfigDasTrilhas")).toEqual([]);
  });

  it("cada ação chama a sua função, com a empresa e a pessoa da sessão", async () => {
    const trilha = trilhaPorId("relatorio");
    const ctx = { organizationId: ORG, userId: QUEM, trilha };
    const chamada = async (dado: Record<string, unknown>) => {
      h.progresso = [];
      const r = await postar({ trilha: "relatorio", ...dado });
      expect(r.status).toBe(200);
      const feitas = h.progresso.filter((p) => p.fn !== "lerConfigDasTrilhas");
      expect(feitas).toHaveLength(1);
      expect((feitas[0]?.args[0] as { banco: string }).banco).toBe("sessao");
      return { fn: feitas[0]!.fn, ctx: feitas[0]!.args[1], data: (await json(r)).data };
    };

    expect(await chamada({ acao: "comecar", de_novo: true })).toMatchObject({
      fn: "comecarTrilha",
      ctx: { ...ctx, passo: 0, deNovo: true },
    });
    expect(await chamada({ acao: "comecar" })).toMatchObject({
      fn: "comecarTrilha",
      ctx: { ...ctx, deNovo: false },
    });
    const retomar = await chamada({ acao: "retomar", de_novo: true });
    expect(retomar.fn).toBe("comecarTrilha");
    expect(retomar.ctx).toEqual({ ...ctx, passo: 0 });
    expect(await chamada({ acao: "avancar", passo: 2 })).toMatchObject({
      fn: "avancarTrilha",
      ctx: { ...ctx, passo: 2 },
      data: { progresso: { marca: "progresso" } },
    });
    expect(await chamada({ acao: "pausar", passo: 1 })).toMatchObject({
      fn: "pausarTrilha",
      ctx: { ...ctx, passo: 1 },
    });
    expect(await chamada({ acao: "conferir", passo: 1 })).toMatchObject({
      fn: "conferirPasso",
      ctx: { ...ctx, passo: 1 },
      data: { marca: "passo" },
    });
    expect(await chamada({ acao: "ja_fiz" })).toMatchObject({
      fn: "conferirObjetivo",
      ctx,
      data: { marca: "objetivo" },
    });
    expect(await chamada({ acao: "pergunta", passo: 1 })).toEqual({
      fn: "contarNoPasso",
      ctx: { ...ctx, passo: 1, coluna: "perguntas_no_passo" },
      data: { contou: true },
    });
  });

  it("a função que lança dá 503", async () => {
    h.progressoLanca = true;
    const r = await postar({ acao: "avancar", trilha: "relatorio", passo: 1 });
    expect(r.status).toBe(503);
    expect((await json(r)).error?.message).toBe("Não deu para guardar o passo agora.");
  });
});

// ─────────────────────────────────────────────────────────────────────────────
describe('"Pedir à pessoa" (POST /api/v1/assistente/pedir)', () => {
  const PEDIDO = "Pode liberar a etapa Proposta enviada no funil?";
  const postar = (dado: unknown) => PEDIR(corpo("POST", "/api/v1/assistente/pedir", dado));

  it("o bloqueio do suporte vem antes do papel", async () => {
    h.bloqueio = bloqueioDoSuporte();
    const r = await postar({ para_user_id: PARA, pedido: PEDIDO });
    expect(r.status).toBe(403);
    expect(h.papeisPedidos).toEqual([]);
    expect(h.avisos).toEqual([]);
  });

  it("o papel pedido é o somente leitura", async () => {
    await postar({ para_user_id: PARA, pedido: PEDIDO });
    expect(h.papeisPedidos.map((p) => p.papel)).toEqual(["viewer"]);
  });

  it.each([
    ["corpo que não é JSON", "isto não é json"],
    ["pedido com 2 letras", { para_user_id: PARA, pedido: "ok" }],
    ["pedido com 301 letras", { para_user_id: PARA, pedido: "a".repeat(301) }],
    ["para_user_id que não é uuid", { para_user_id: "marina", pedido: PEDIDO }],
    ["a empresa no corpo", { para_user_id: PARA, pedido: PEDIDO, organization_id: OUTRA_ORG }],
  ])("%s dá 422, sem consultar o teto nem avisar", async (_caso, dado) => {
    const r = await postar(dado);
    expect(r.status).toBe(422);
    expect(h.rajadas).toEqual([]);
    expect(h.avisos).toEqual([]);
  });

  it("pedir a si mesmo dá 422, e o teto nem é consultado", async () => {
    const r = await postar({ para_user_id: QUEM, pedido: PEDIDO });
    expect(r.status).toBe(422);
    expect((await json(r)).error?.message).toBe("Escolha outra pessoa da equipe.");
    expect(h.rajadas).toEqual([]);
  });

  it("o teto é por quem pede, 5 em 600 s; estourado dá 429", async () => {
    await postar({ para_user_id: PARA, pedido: PEDIDO });
    expect(h.rajadas).toEqual([[`assistente-pedir:${QUEM}`, 5, 600]]);
    h.rajada = false;
    h.avisos = [];
    const r = await postar({ para_user_id: PARA, pedido: PEDIDO });
    expect(r.status).toBe(429);
    expect(h.avisos).toEqual([]);
  });

  it("o vínculo é lido com a empresa da sessão, a pessoa pedida e sem revogação", async () => {
    await postar({ para_user_id: PARA, pedido: PEDIDO });
    const c = consultasDe("user_organizations");
    expect(c).toHaveLength(1);
    expect(c[0]?.banco).toBe("admin");
    expect(c[0]?.filtros).toEqual(
      expect.arrayContaining([
        ["eq", "organization_id", ORG],
        ["eq", "user_id", PARA],
        ["is", "revoked_at", null],
      ]),
    );
  });

  it("a pessoa de OUTRA empresa não está na equipe: 404, e nada é avisado", async () => {
    h.tabelas.user_organizations = [
      { organization_id: OUTRA_ORG, user_id: PARA, revoked_at: null },
    ];
    const r = await postar({ para_user_id: PARA, pedido: PEDIDO });
    expect(r.status).toBe(404);
    expect((await json(r)).error?.message).toBe("Essa pessoa não está na equipe.");
    expect(h.avisos).toEqual([]);
    expect(h.auditorias).toEqual([]);
  });

  it("o vínculo revogado também não está na equipe", async () => {
    h.tabelas.user_organizations = [
      { organization_id: ORG, user_id: PARA, revoked_at: "2026-12-01T00:00:00Z" },
    ];
    const r = await postar({ para_user_id: PARA, pedido: PEDIDO });
    expect(r.status).toBe(404);
    expect(h.avisos).toEqual([]);
  });

  it("o aviso vai para a pessoa pedida, com o nome de quem pede e a tela em que estava", async () => {
    const r = await postar({ para_user_id: PARA, pedido: PEDIDO, tela: "/app/contatos?aba=todos" });
    expect(r.status).toBe(200);
    expect((await json(r)).data).toEqual({ enviado: true });
    expect(h.avisos).toHaveLength(1);
    const [cliente, aviso] = h.avisos[0] as [{ banco: string }, Record<string, unknown>];
    expect(cliente.banco).toBe("admin");
    const onde = rotuloDaTela("/app/contatos") ?? "/app/contatos";
    expect(aviso).toMatchObject({
      organizationId: ORG,
      paraUserId: PARA,
      titulo: `Carla Mendes pediu pelo assistente: ${PEDIDO}`,
      corpo: `Na tela: ${onde}`,
    });
  });

  it('sem nome, o título diz "Alguém da equipe"; sem tela, o corpo é nulo', async () => {
    h.user.full_name = "   ";
    await postar({ para_user_id: PARA, pedido: PEDIDO });
    expect(h.avisos[0]?.[1]).toMatchObject({
      titulo: `Alguém da equipe pediu pelo assistente: ${PEDIDO}`,
      corpo: null,
    });
  });

  it("o aviso que não grava dá 503, sem auditoria", async () => {
    h.avisoGrava = false;
    const r = await postar({ para_user_id: PARA, pedido: PEDIDO });
    expect(r.status).toBe(503);
    expect(h.auditorias).toEqual([]);
  });

  it("a auditoria leva a pessoa pedida e a tela, nunca o texto do pedido", async () => {
    await postar({ para_user_id: PARA, pedido: PEDIDO, tela: "/app/contatos" });
    expect(h.auditorias).toHaveLength(1);
    expect(h.auditorias[0]).toMatchObject({
      action: "assistente.pedido_enviado",
      actorUserId: QUEM,
      organizationId: ORG,
      resourceId: PARA,
      metadata: { tela: "/app/contatos" },
    });
    expect((h.auditorias[0] as { metadata: object }).metadata).toEqual({ tela: "/app/contatos" });
    expect(JSON.stringify(h.auditorias[0])).not.toContain("Proposta enviada");
  });
});

// ─────────────────────────────────────────────────────────────────────────────
describe("preferências, o resumo da manhã (PUT /api/v1/assistente/preferencias)", () => {
  const colocar = (dado: unknown) =>
    PREFERENCIAS(corpo("PUT", "/api/v1/assistente/preferencias", dado));
  const escritas = () => consultasDe("mia_assistente_preferencias").filter((c) => c.escrita);

  it("o bloqueio do suporte vem antes; o papel é o somente leitura", async () => {
    h.bloqueio = bloqueioDoSuporte();
    expect((await colocar({ resumo_da_manha: true })).status).toBe(403);
    expect(h.papeisPedidos).toEqual([]);
    expect(h.consultas).toEqual([]);

    h.bloqueio = null;
    await colocar({ resumo_da_manha: true });
    expect(h.papeisPedidos.map((p) => p.papel)).toEqual(["viewer"]);
  });

  it.each([
    ["resumo_da_manha que não é booleano", { resumo_da_manha: "sim" }],
    ["campo a mais", { resumo_da_manha: true, user_id: PARA }],
  ])("%s dá 422, sem escrever", async (_caso, dado) => {
    const r = await colocar(dado);
    expect(r.status).toBe(422);
    expect(escritas()).toEqual([]);
  });

  it("sem linha, insere com a empresa e a pessoa da sessão", async () => {
    const r = await colocar({ resumo_da_manha: true });
    expect(r.status).toBe(200);
    expect((await json(r)).data).toEqual({ resumo_da_manha: true });
    expect(escritas()).toHaveLength(1);
    expect(escritas()[0]?.escrita).toMatchObject({
      tipo: "insert",
      valores: { organization_id: ORG, user_id: QUEM, resumo_da_manha: true },
    });
  });

  it("com linha, atualiza filtrando pela empresa e pela pessoa", async () => {
    h.tabelas.mia_assistente_preferencias = [
      { organization_id: ORG, user_id: QUEM, resumo_da_manha: true },
    ];
    await colocar({ resumo_da_manha: false });
    expect(escritas()).toHaveLength(1);
    expect(escritas()[0]).toMatchObject({
      banco: "sessao",
      escrita: { tipo: "update", valores: { resumo_da_manha: false } },
      filtros: [
        ["eq", "organization_id", ORG],
        ["eq", "user_id", QUEM],
      ],
    });
  });

  it("a linha de outra pessoa não conta: insere a da pessoa da sessão", async () => {
    h.tabelas.mia_assistente_preferencias = [
      { organization_id: ORG, user_id: PARA, resumo_da_manha: true },
    ];
    await colocar({ resumo_da_manha: true });
    expect(escritas()[0]?.escrita?.tipo).toBe("insert");
  });

  it("erro do banco dá 503", async () => {
    h.erroDoBanco = { message: "fora do ar" };
    const r = await colocar({ resumo_da_manha: true });
    expect(r.status).toBe(503);
    expect((await json(r)).error?.message).toBe("Não deu para guardar a escolha agora.");
  });
});

// ─────────────────────────────────────────────────────────────────────────────
describe("a lista das propostas (GET /api/v1/assistente/propostas)", () => {
  const listar = (consulta = "") => PROPOSTAS(get(`/api/v1/assistente/propostas${consulta}`));

  it("o papel é o somente leitura, com o recurso das propostas", async () => {
    await listar();
    expect(h.papeisPedidos).toEqual([{ papel: "viewer", resource: "mia_assistente_propostas" }]);
  });

  it.each([
    ["organization_id na consulta", `?organization_id=${OUTRA_ORG}`],
    ["lista fora da lista", "?lista=todas"],
    ["um id que não é uuid", `?ids=${P1},nao-e-uuid`],
    ["51 ids", `?ids=${Array.from({ length: 51 }, () => P1).join(",")}`],
  ])("%s dá 422 com o detalhe, sem ler", async (_caso, consulta) => {
    const r = await listar(consulta);
    expect(r.status).toBe(422);
    const { error } = await json(r);
    expect(error?.message).toBe("Filtro inválido.");
    expect(error?.details).toBeTruthy();
    expect(h.contextos).toEqual([]);
    expect(h.listas).toEqual([]);
  });

  it("o somente leitura recebe a lista vazia, sem montar o contexto", async () => {
    h.org.role = "viewer";
    const r = await listar("?lista=pedidos");
    expect(r.status).toBe(200);
    expect((await json(r)).data).toEqual({ propostas: [], pode_aplicar: false });
    expect(h.contextos).toEqual([]);
    expect(h.listas).toEqual([]);
  });

  it("lerLista recebe o contexto da sessão, os ids sem espaço e sem vazio, e a lista", async () => {
    h.org.role = "agent";
    await listar(`?ids=${encodeURIComponent(` ${P1} ,, ${P2},`)}&lista=meus_pedidos`);
    expect(h.contextos).toHaveLength(1);
    expect(h.listas).toEqual([
      [{ marca: "contexto-da-sessao" }, { ids: [P1, P2], lista: "meus_pedidos" }],
    ]);
  });

  it("lerLista nula dá 503", async () => {
    h.lista = null;
    const r = await listar();
    expect(r.status).toBe(503);
  });

  it("pode_aplicar é só do administrador", async () => {
    h.lista = [{ id: P1 }];
    h.org.role = "manager";
    expect((await json(await listar())).data).toEqual({
      propostas: [{ id: P1 }],
      pode_aplicar: false,
    });
    h.org.role = "admin";
    expect((await json(await listar())).data).toEqual({
      propostas: [{ id: P1 }],
      pode_aplicar: true,
    });
  });
});

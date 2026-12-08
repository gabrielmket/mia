/**
 * FORK MIA (MIA-699, M1 da dívida técnica) · `plataforma_ver_saude` LÊ O QUE ESTÁ
 * PARADO NA INSTALAÇÃO: a fila morta (`fila_morta`) e os números em que a IA não
 * responde a ninguém (`numeros_sem_ia`).
 *
 *   fila_morta      a leitura do GET de `admin/fila-morta` (`lerFilaMorta`):
 *                   `dead`, fora da demonstração, agrupada pela causa, dos
 *                   maiores, até 20 grupos, ids de empresa; sem id de job, sem o
 *                   erro inteiro (`exemplo`) e sem `payload`
 *   numeros_sem_ia  conectados, sem arquivar, em `pre_go_live`, sem nenhum
 *                   testador, de empresa operante e fora da demonstração; até 50,
 *                   sem a lista de testadores
 *
 * As duas são só leitura: a ferramenta continua sem operação, e a falha de uma
 * dá `null` sem derrubar o resto da saúde. Dados fictícios.
 *
 * O banco em memória não entende `not(c, "in", "(a,b)")` (o filtro de
 * `excluirDemonstracao`) nem o caminho de JSON `metadata->>chave`: o
 * `comOsFiltrosDaSaude` abaixo os aplica sobre a resposta, para o teste medir o
 * que o banco de verdade devolveria.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { cenarioDaImplantacao, clienteMcp, ORG, OUTRA_ORG } from "@/tests/helpers/implantacao-em-memoria";
import type { Linha } from "@/tests/helpers/banco-em-memoria";
import { REDES_COM_TESTADOR_SOCIAL } from "@/lib/ai/elegibilidade/pre-go-live";
import { assinaturaDoErro } from "@/lib/operacao/fila-morta";

const estado = vi.hoisted(() => ({ cliente: null as unknown }));

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => estado.cliente }));
// A rota do admin, para o teste que compara as duas leituras (MIA-705).
vi.mock("@/lib/auth/requirePlatformAdmin", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth/requirePlatformAdmin")>()),
  requirePlatformAdmin: async () => ({ user: { id: "0a000000-0000-4000-8000-0000000000f1" } }),
}));
vi.mock("@/lib/audit", () => ({
  audit: vi.fn(async () => undefined),
  auditForOrganizations: vi.fn(async () => undefined),
  isServiceRoleConfigured: () => true,
  hashEmail: (e: string) => e,
}));

const { criarServidorDePlataforma } = await import("@/lib/mcp-plataforma/servidor");
const { FERRAMENTAS_DA_PLATAFORMA } = await import("@/lib/mcp-plataforma/ferramentas/plataforma");
const { lerFilaMorta } = await import("@/lib/operacao/fila-morta");
const { GET: lerFilaMortaPelaRota } = await import("@/app/api/v1/admin/fila-morta/route");

const ORG_SUSPENSA = "0a000000-0000-4000-8000-0000000000a3";
const ORG_DEMO = "0a000000-0000-4000-8000-0000000000a4";

/** O que a leitura pode fazer falhar, para provar o `null`. */
type Falha = "job_queue" | "demonstracao" | "numeros" | "empresas_dos_numeros";

/**
 * Envolve o cliente em memória: aplica `not(c, "in", lista)` e `eq("col->>chave", v)`
 * sobre as linhas da resposta (com a contagem ajustada, para a paginação não
 * pedir de novo o que o filtro tirou) e simula a falha pedida.
 */
function comOsFiltrosDaSaude(cliente: { from: (t: string) => unknown }, falhas: Set<Falha>) {
  const from = cliente.from.bind(cliente);
  cliente.from = (tabela: string) => {
    const extras: Array<(l: Linha) => boolean> = [];
    const marcas = new Set<string>();
    const alvo = from(tabela) as Record<string, (...a: unknown[]) => unknown>;
    const proxy: Record<string, unknown> = new Proxy(alvo, {
      get(t, prop: string) {
        if (prop === "not") {
          return (c: string, op: string, v: unknown) => {
            if (op !== "in") return (t.not!(c, op, v), proxy);
            const fora = String(v).replace(/^\(|\)$/g, "").split(",");
            extras.push((l) => !fora.includes(String(l[c])));
            return proxy;
          };
        }
        if (prop === "eq") {
          return (c: string, v: unknown) => {
            if (tabela === "organizations" && c === "demonstracao") marcas.add("demonstracao");
            const json = /^(\w+)->>(\w+)$/.exec(c);
            if (!json) return (t.eq!(c, v), proxy);
            marcas.add("json");
            extras.push((l) => {
              const obj = l[json[1]!] as Record<string, unknown> | null | undefined;
              return (obj?.[json[2]!] ?? null) === v;
            });
            return proxy;
          };
        }
        if (prop === "in" && tabela === "organizations") {
          return (c: string, vs: unknown[]) => (marcas.add("in"), t.in!(c, vs), proxy);
        }
        if (prop === "then") {
          return (ok: (r: unknown) => unknown, falha?: (e: unknown) => unknown) => {
            const falhou =
              (tabela === "job_queue" && falhas.has("job_queue")) ||
              (marcas.has("demonstracao") && falhas.has("demonstracao")) ||
              (tabela === "channel_sessions" && marcas.has("json") && falhas.has("numeros")) ||
              (tabela === "organizations" && marcas.has("in") && falhas.has("empresas_dos_numeros"));
            if (falhou) return Promise.resolve(ok({ data: null, error: { message: "falha simulada" }, count: null }));
            return (t.then as (o: (r: unknown) => unknown, f?: (e: unknown) => unknown) => unknown)((r: unknown) => {
              const resposta = r as { data: Linha[] | null; error: unknown; count: number | null };
              if (!Array.isArray(resposta.data) || extras.length === 0) return ok(resposta);
              const data = resposta.data.filter((l) => extras.every((f) => f(l)));
              const tirados = resposta.data.length - data.length;
              return ok({ ...resposta, data, count: typeof resposta.count === "number" ? resposta.count - tirados : resposta.count });
            }, falha);
          };
        }
        const valor = t[prop];
        if (typeof valor !== "function") return valor;
        return (...args: unknown[]) => {
          const r = valor.apply(t, args);
          return r === t ? proxy : r;
        };
      },
    });
    return proxy;
  };
}

async function preparar(falhas: Falha[] = []) {
  const cenario = cenarioDaImplantacao();
  const orgs = cenario.banco.tabela("organizations");
  const base = orgs[0]!;
  orgs.push(
    { ...base, id: OUTRA_ORG, display_name: "Academia Beta", slug: "academia-beta" },
    { ...base, id: ORG_SUSPENSA, display_name: "Loja Gama", slug: "loja-gama", status: "suspended" },
    { ...base, id: ORG_DEMO, display_name: "Empresa Modelo", slug: "empresa-modelo", demonstracao: true },
  );
  comOsFiltrosDaSaude(cenario.cliente as never, new Set(falhas));
  estado.cliente = cenario.cliente;
  const mcp = await clienteMcp(criarServidorDePlataforma as never, []);
  return { ...cenario, mcp, tabela: (nome: string) => cenario.banco.tabela(nome) as Linha[] };
}

beforeEach(() => {
  process.env.OPENAI_API_KEY = "chave-ficticia-de-teste";
});

// ---------------------------------------------------------------------------
// fila_morta
// ---------------------------------------------------------------------------

describe("plataforma_ver_saude · fila_morta", () => {
  const LIMITE = (req: string, quando: string) => `Rate limit reached for model in organization: requested 1200 tokens ${req} at ${quando}`;
  const TELEFONE_NO_PAYLOAD = "+5500977776666";
  const morto = (id: string, org: string, erro: string, criado: string, extra: Linha = {}): Linha => ({
    id,
    organization_id: org,
    kind: "followup_turn",
    status: "dead",
    last_error: erro,
    attempts: 5,
    created_at: criado,
    payload: { telefone: TELEFONE_NO_PAYLOAD, conversa: "conversa-ficticia" },
    ...extra,
  });

  function comMortos(c: { tabela: (n: string) => Linha[] }) {
    c.tabela("job_queue").push(
      morto("1f000000-0000-4000-8000-000000000001", ORG, LIMITE("req_abc123456", "2026-10-01T10:00:00Z"), "2026-10-01T10:00:00Z"),
      morto("1f000000-0000-4000-8000-000000000002", OUTRA_ORG, LIMITE("req_def654321", "2026-10-01T10:00:05Z"), "2026-10-01T10:00:05Z"),
      morto("1f000000-0000-4000-8000-000000000003", ORG, LIMITE("req_ghi777777", "2026-10-02T09:00:00Z"), "2026-10-02T09:00:00Z", { kind: "agent_turn" }),
      morto("1f000000-0000-4000-8000-000000000004", ORG, "canal arquivado", "2026-10-03T08:00:00Z"),
      // A demonstração: dois mortos que, contados, viriam antes do grupo de 1.
      morto("1f000000-0000-4000-8000-000000000005", ORG_DEMO, "trava da demonstração", "2026-10-04T08:00:00Z"),
      morto("1f000000-0000-4000-8000-000000000006", ORG_DEMO, "trava da demonstração", "2026-10-04T08:00:01Z"),
      // Não morreu: falhou e ainda pode voltar.
      morto("1f000000-0000-4000-8000-000000000007", ORG, "canal arquivado", "2026-10-05T08:00:00Z", { status: "failed" }),
    );
  }

  it("agrupada pela causa, dos maiores grupos, com os ids das empresas; a demonstração e o que não morreu ficam de fora", async () => {
    const c = await preparar();
    comMortos(c);
    const r = await c.mcp.chamar("plataforma_ver_saude", {});
    expect(r.erro, r.texto).toBe(false);
    expect(r.dados.fila_morta).toEqual({
      total: 4,
      truncado: false,
      grupos: [
        {
          assinatura: assinaturaDoErro(LIMITE("req_abc123456", "2026-10-01T10:00:00Z")),
          quantidade: 3,
          tipos: ["agent_turn", "followup_turn"],
          organizacoes: [ORG, OUTRA_ORG],
          mais_antigo: "2026-10-01T10:00:00Z",
          mais_recente: "2026-10-02T09:00:00Z",
        },
        {
          assinatura: "canal arquivado",
          quantidade: 1,
          tipos: ["followup_turn"],
          organizacoes: [ORG],
          mais_antigo: "2026-10-03T08:00:00Z",
          mais_recente: "2026-10-03T08:00:00Z",
        },
      ],
    });
    expect(r.texto).not.toContain(ORG_DEMO);
    expect(r.texto).not.toContain("trava da demonstração");
  });

  it("o JSON não traz id de job, o erro inteiro (`exemplo`) nem o `payload`", async () => {
    const c = await preparar();
    comMortos(c);
    const r = await c.mcp.chamar("plataforma_ver_saude", {});
    expect(r.erro, r.texto).toBe(false);
    const grupos = (r.dados.fila_morta as { grupos: Linha[] }).grupos;
    for (const g of grupos) {
      expect(Object.keys(g).sort()).toEqual(["assinatura", "mais_antigo", "mais_recente", "organizacoes", "quantidade", "tipos"]);
    }
    expect(r.texto).not.toMatch(/1f000000-0000-4000-8000-00000000000\d/);
    expect(r.texto).not.toContain("req_abc123456");
    expect(r.texto).not.toContain("Rate limit");
    expect(r.texto).not.toContain(TELEFONE_NO_PAYLOAD);
    expect(r.texto).not.toContain("conversa-ficticia");
  });

  it("o e-mail dentro do erro não sai na assinatura (MIA-705)", async () => {
    const c = await preparar();
    const EMAIL = "ana.exemplo@exemplo.com";
    c.tabela("job_queue").push(
      morto("1f000000-0000-4000-8000-000000000008", ORG, `SMTP recusou o destinatário ${EMAIL}`, "2026-10-06T08:00:00Z"),
    );
    const r = await c.mcp.chamar("plataforma_ver_saude", {});
    expect(r.erro, r.texto).toBe(false);
    const fila = r.dados.fila_morta as { grupos: Array<{ assinatura: string }> };
    expect(fila.grupos.map((g) => g.assinatura)).toEqual(["smtp recusou o destinatário <email>"]);
    expect(JSON.stringify(r.dados.fila_morta)).not.toContain(EMAIL);
    expect(r.texto).not.toContain("ana.exemplo");
  });

  it("a rota do admin e `lerFilaMorta` dão os mesmos grupos sobre o mesmo banco (MIA-705)", async () => {
    // As duas leem a fila morta cada uma com o seu código; este teste é a cerca
    // que impede uma de mudar sem a outra. A rota troca o id da empresa pelo nome
    // e traz `exemplo` e `ids` (são da tela); o resto tem de bater.
    const c = await preparar();
    comMortos(c);
    c.tabela("job_queue").push(
      morto("1f000000-0000-4000-8000-000000000009", OUTRA_ORG, "SMTP recusou o destinatário ana.exemplo@exemplo.com", "2026-10-06T08:00:00Z"),
    );
    const nomeDe = new Map(c.tabela("organizations").map((o) => [String(o.id), String(o.display_name)]));

    const resposta = await lerFilaMortaPelaRota();
    expect(resposta.status).toBe(200);
    const daRota = ((await resposta.json()) as {
      data: {
        total: number;
        truncado: boolean;
        grupos: Array<{ assinatura: string; quantidade: number; tipos: string[]; organizacoes: string[]; maisAntigo: string; maisRecente: string }>;
      };
    }).data;
    const daSaude = await lerFilaMorta(c.cliente as never);
    expect(daSaude).not.toBeNull();

    expect(daSaude!.total).toBe(daRota.total);
    expect(daSaude!.truncado).toBe(daRota.truncado);
    expect(
      daSaude!.grupos.map((g) => ({
        assinatura: g.assinatura,
        quantidade: g.quantidade,
        tipos: g.tipos,
        organizacoes: g.organizacoes.map((id) => nomeDe.get(id) ?? id),
        mais_antigo: g.mais_antigo,
        mais_recente: g.mais_recente,
      })),
      "a saúde do MCP e a tela de Admin › Fila morta leram a fila de jeitos diferentes",
    ).toEqual(
      daRota.grupos.map((g) => ({
        assinatura: g.assinatura,
        quantidade: g.quantidade,
        tipos: g.tipos,
        organizacoes: g.organizacoes,
        mais_antigo: g.maisAntigo,
        mais_recente: g.maisRecente,
      })),
    );
    // O caso não é vazio: três grupos, a demonstração fora nas duas.
    expect(daRota.total).toBe(5);
    expect(daRota.grupos).toHaveLength(3);
  });

  it("até 20 grupos; o total é o de jobs lidos", async () => {
    const c = await preparar();
    const letras = "abcdefghijklmnopqrstuvwxy";
    c.tabela("job_queue").push(
      ...[...letras].map((l, i) =>
        morto(`2f000000-0000-4000-8000-0000000000${String(i).padStart(2, "0")}`, ORG, `falha ${l}`, `2026-10-01T10:00:${String(i).padStart(2, "0")}Z`),
      ),
    );
    const r = await c.mcp.chamar("plataforma_ver_saude", {});
    const fila = r.dados.fila_morta as { total: number; truncado: boolean; grupos: Linha[] };
    expect(fila.total).toBe(25);
    expect(fila.truncado).toBe(false);
    expect(fila.grupos).toHaveLength(20);
  });

  it("sem morto, a fila vem vazia (não null)", async () => {
    const c = await preparar();
    const r = await c.mcp.chamar("plataforma_ver_saude", {});
    expect(r.dados.fila_morta).toEqual({ total: 0, truncado: false, grupos: [] });
  });
});

// ---------------------------------------------------------------------------
// numeros_sem_ia
// ---------------------------------------------------------------------------

describe("plataforma_ver_saude · numeros_sem_ia", () => {
  const NUMERO_DE_TESTE = "+5511999998888";
  const IDENTIDADE_DE_TESTE = `${REDES_COM_TESTADOR_SOCIAL[0]}:0123456789abcdef01234567:conta_de_teste`;
  const PRE_GO_LIVE = { ai_gate: "allowlist", ai_gate_mode: "pre_go_live", ai_test_phone_numbers: [] };

  const ID = {
    calado: "3f000000-0000-4000-8000-000000000001",
    caladoDeOutra: "3f000000-0000-4000-8000-000000000002",
    comNumeroDeTeste: "3f000000-0000-4000-8000-000000000003",
    comIdentidadeDeTeste: "3f000000-0000-4000-8000-000000000004",
    allowlist: "3f000000-0000-4000-8000-000000000005",
    aberto: "3f000000-0000-4000-8000-000000000006",
    arquivado: "3f000000-0000-4000-8000-000000000007",
    caido: "3f000000-0000-4000-8000-000000000008",
    daSuspensa: "3f000000-0000-4000-8000-000000000009",
    daDemonstracao: "3f000000-0000-4000-8000-00000000000a",
    modoSemPortao: "3f000000-0000-4000-8000-00000000000b",
  };

  const numero = (id: string, org: string, metadata: Linha, extra: Linha = {}): Linha => ({
    id,
    organization_id: org,
    display_name: `Número ${id.slice(-2)}`,
    phone_number: "+5500900000001",
    status: "WORKING",
    archived_at: null,
    e_numero_de_avisos: false,
    metadata,
    created_at: "2026-11-01T00:00:00Z",
    ...extra,
  });

  function comNumeros(c: { tabela: (n: string) => Linha[] }) {
    c.tabela("channel_sessions").push(
      numero(ID.calado, ORG, PRE_GO_LIVE, { display_name: "Recepção" }),
      numero(ID.caladoDeOutra, OUTRA_ORG, PRE_GO_LIVE, { display_name: "Comercial" }),
      numero(ID.comNumeroDeTeste, ORG, { ...PRE_GO_LIVE, ai_test_phone_numbers: [NUMERO_DE_TESTE] }),
      numero(ID.comIdentidadeDeTeste, ORG, { ...PRE_GO_LIVE, ai_test_social_identities: [IDENTIDADE_DE_TESTE] }),
      numero(ID.allowlist, ORG, { ai_gate: "allowlist", ai_test_phone_numbers: [] }),
      numero(ID.aberto, ORG, { ai_gate: "open" }),
      numero(ID.arquivado, ORG, PRE_GO_LIVE, { archived_at: "2026-11-20T00:00:00Z" }),
      numero(ID.caido, ORG, PRE_GO_LIVE, { status: "FAILED" }),
      numero(ID.daSuspensa, ORG_SUSPENSA, PRE_GO_LIVE),
      numero(ID.daDemonstracao, ORG_DEMO, PRE_GO_LIVE),
      // O modo ficou gravado, mas o portão está aberto: a IA responde a todos.
      numero(ID.modoSemPortao, ORG, { ai_gate: "open", ai_gate_mode: "pre_go_live" }),
    );
  }

  it("entra só o saudável em pre_go_live sem testador, de empresa operante e fora da demonstração", async () => {
    const c = await preparar();
    comNumeros(c);
    const r = await c.mcp.chamar("plataforma_ver_saude", {});
    expect(r.erro, r.texto).toBe(false);
    expect(r.dados.numeros_sem_ia).toEqual([
      { canal_id: ID.calado, organization_id: ORG, nome: "Recepção", testadores: 0 },
      { canal_id: ID.caladoDeOutra, organization_id: OUTRA_ORG, nome: "Comercial", testadores: 0 },
    ]);
    // O caído segue na lista de sempre, e só nela.
    expect((r.dados.canais_fora_do_ar as Linha[]).map((x) => x.id)).toEqual([ID.caido]);
  });

  it("o JSON não traz número nem identidade de teste", async () => {
    const c = await preparar();
    comNumeros(c);
    const r = await c.mcp.chamar("plataforma_ver_saude", {});
    expect(r.erro, r.texto).toBe(false);
    expect(r.texto).not.toContain("999998888");
    expect(r.texto).not.toContain("conta_de_teste");
    expect(r.texto).not.toContain("0123456789abcdef01234567");
    for (const n of r.dados.numeros_sem_ia as Linha[]) {
      expect(Object.keys(n).sort()).toEqual(["canal_id", "nome", "organization_id", "testadores"]);
    }
  });

  it("até 50", async () => {
    const c = await preparar();
    c.tabela("channel_sessions").push(
      ...Array.from({ length: 55 }, (_, i) => numero(`4f000000-0000-4000-8000-0000000000${String(i).padStart(2, "0")}`, ORG, PRE_GO_LIVE)),
    );
    const r = await c.mcp.chamar("plataforma_ver_saude", {});
    expect(r.dados.numeros_sem_ia as Linha[]).toHaveLength(50);
  });

  it("sem número calado, vem vazio (não null)", async () => {
    const c = await preparar();
    const r = await c.mcp.chamar("plataforma_ver_saude", {});
    expect(r.dados.numeros_sem_ia).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// falha e operação
// ---------------------------------------------------------------------------

describe("plataforma_ver_saude · a leitura que falha dá null, e o resto da saúde responde", () => {
  it.each<[Falha, "fila_morta" | "numeros_sem_ia"]>([
    ["job_queue", "fila_morta"],
    ["demonstracao", "fila_morta"],
    ["numeros", "numeros_sem_ia"],
    ["empresas_dos_numeros", "numeros_sem_ia"],
  ])("falha em %s: %s vem null", async (falha, campo) => {
    const c = await preparar([falha]);
    c.tabela("channel_sessions").push({
      id: "5f000000-0000-4000-8000-000000000001",
      organization_id: ORG,
      display_name: "Recepção",
      phone_number: "+5500900000001",
      status: "WORKING",
      archived_at: null,
      metadata: { ai_gate: "allowlist", ai_gate_mode: "pre_go_live", ai_test_phone_numbers: [] },
    });
    const r = await c.mcp.chamar("plataforma_ver_saude", {});
    expect(r.erro, r.texto).toBe(false);
    expect(r.dados[campo]).toBeNull();
    // O resto da saúde responde.
    expect(r.dados.schema).toBeTruthy();
    expect(r.dados.incidentes_abertos).toEqual([]);
    expect(r.dados.chave_do_cpf).toBeTruthy();
    const outro = campo === "fila_morta" ? "numeros_sem_ia" : "fila_morta";
    expect(r.dados[outro]).not.toBeNull();
  });
});

describe("plataforma_ver_saude continua só leitura", () => {
  it("operacao: null, e responde a um token sem operação nenhuma", async () => {
    const ferramenta = FERRAMENTAS_DA_PLATAFORMA.find((f) => f.name === "plataforma_ver_saude")!;
    expect(ferramenta.operacao).toBeNull();
    const c = await preparar();
    const r = await c.mcp.chamar("plataforma_ver_saude", {});
    expect(r.erro, r.texto).toBe(false);
    expect(c.banco.escritas).toEqual([]);
  });

  it("a descrição diz que devolver a fila e abrir a IA do número são na tela", async () => {
    const c = await preparar();
    const saude = (await c.mcp.listar()).find((t) => t.name === "plataforma_ver_saude")!;
    expect(saude.description).toContain("`fila_morta`");
    expect(saude.description).toContain("Devolver à fila é na tela (Admin › Fila morta)");
    expect(saude.description).toContain("`numeros_sem_ia`");
    expect(saude.description).toContain("na tela do canal");
  });
});

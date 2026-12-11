import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { pgComoSupabase } from "../pg-como-supabase";

/**
 * A MIGRAÇÃO DE UMA BASE GRANDE pelo MCP de plataforma, MEDIDA (dívida 24, MIA-495).
 *
 * `mcp-de-migracao-importa-em-silencio` prova a CORREÇÃO com uma base de oito
 * contatos: repetível, silenciosa, isolada. Este prova o VOLUME, no mesmo banco
 * de verdade e com o mesmo cliente (`pgComoSupabase`): quatro vezes a maior
 * base da produção em 02/12/2026, trazida pelas ferramentas de importação no
 * teto de cada chamada, duas vezes.
 *
 *   - 2.000 empresas, em 10 chamadas de 200;
 *   - 10.000 contatos, em 50 chamadas de 200: metade com e-mail, um quarto com
 *     observação e vendedor dono, um quinto com empresa, e as 10 últimas linhas
 *     de cada chamada repetindo pessoas da chamada anterior (5%, noutra grafia);
 *   - 2.000 vínculos de pessoa com uma segunda empresa, em 10 chamadas de 200;
 *   - 5.000 negócios, em 50 chamadas de 100: abertos, ganhos e perdidos, com
 *     contato, empresa e dono.
 *
 * ── O que é medido ────────────────────────────────────────────────────────
 *
 * IDAS AO BANCO: cada `from()` e cada `rpc()` é uma requisição ao PostgREST, e
 * `auth.admin` é uma ao GoTrue. O cliente é embrulhado e conta as três, por
 * chamada de ferramenta, inclusive as da auditoria (o `createAdminClient()` de
 * dentro dos handlers é o mesmo cliente). As idas internas do adaptador (ele
 * consulta o catálogo para saber quais colunas são JSON) não contam: na
 * produção elas não existem.
 *
 * TEMPO: o relógio de cada chamada, do começo ao fim. Aqui o banco é local e
 * cada ida custa menos de 1 ms; na produção, uns 10 ms por ida dentro do
 * servidor (estimativa da dívida 24). Por isso a catraca é sobre as IDAS, que
 * não dependem da máquina; o tempo é impresso para o PR e para a tarefa.
 *
 * ── A catraca ─────────────────────────────────────────────────────────────
 *
 * `TETO_DE_IDAS_POR_ITEM`: o medido em 02/12/2026, arredondado para cima. Subir
 * o número é decisão de quem revisa o PR que precisar disso, com a medida nova
 * no corpo do PR. Descer é bem-vindo.
 *
 * E as duas promessas, agora em volume: a SEGUNDA rodada inteira não muda nada
 * (nenhuma linha, nenhuma coluna, nenhum carimbo), e `plataforma_ver_importacao`
 * fecha com as contagens do que foi mandado.
 *
 * Tudo é fictício: a Academia Alfa, telefones a partir de +55 31 90000-0001,
 * e-mails `@exemplo.com`, CNPJs que começam com 90000.
 */
const container = process.env.TEST_DB_CONTAINER;
if (!container) {
  throw new Error("TEST_DB_CONTAINER not set — rode via `pnpm test:db` (scripts/test-db.sh)");
}

const PORT = Number(process.env.TEST_DB_PORT ?? 54329);
const pool = new pg.Pool({
  connectionString: `postgresql://postgres:postgres@127.0.0.1:${PORT}/postgres`,
  max: 4,
});

// ── o cliente que conta ───────────────────────────────────────────────────

const conta = { idas: 0, porDestino: new Map<string, number>() };
function contar(destino: string): void {
  conta.idas += 1;
  conta.porDestino.set(destino, (conta.porDestino.get(destino) ?? 0) + 1);
}

const real = pgComoSupabase(pool);
const database = {
  from(tabela: string) {
    contar(tabela);
    return real.from(tabela);
  },
  rpc(nome: string, args?: Record<string, unknown>) {
    contar(`rpc ${nome}`);
    return real.rpc(nome, args);
  },
  auth: {
    admin: {
      getUserById: async (id: string) => {
        contar("auth.admin");
        const { rows } = await pool.query<{ id: string; email: string | null }>(
          "select id, email from auth.users where id = $1",
          [id],
        );
        return { data: { user: rows[0] ?? null }, error: null };
      },
    },
  },
};

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => database }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: () => {
    throw new Error("sem sessão de usuário num teste de banco");
  },
}));

const ORG = "9180a000-0000-4000-8000-000000000001";
const AUTOR = "9180a000-0000-4000-8000-0000000000a1";
const VENDEDORA = "9180a000-0000-4000-8000-0000000000a2";
const TOKEN = "9180a000-0000-4000-8000-0000000000f1";
const ORIGEM = "sistema-antigo";
const EMAIL_DA_VENDEDORA = "vendedora@exemplo.com";

function ctx() {
  return { admin: database as never, autorUserId: AUTOR, tokenId: TOKEN, requestId: "req-volume" };
}

// ── a base fictícia ───────────────────────────────────────────────────────

const EMPRESAS = 2_000;
const CHAMADAS_DE_CONTATOS = 50;
const POR_CHAMADA_DE_CONTATOS = 200;
const REPETIDOS_POR_CHAMADA = 10;
const VINCULOS = 2_000;
const NEGOCIOS = 5_000;
const POR_CHAMADA_DE_VINCULOS = 200;
const POR_CHAMADA_DE_EMPRESAS = 200;
const POR_CHAMADA_DE_NEGOCIOS = 100;

/** Pessoas distintas: a primeira chamada traz 200, cada uma das outras 190 novas e 10 repetidas. */
const PESSOAS = POR_CHAMADA_DE_CONTATOS + (CHAMADAS_DE_CONTATOS - 1) * (POR_CHAMADA_DE_CONTATOS - REPETIDOS_POR_CHAMADA);

const dig = (n: number, casas: number) => String(n).padStart(casas, "0");
const cnpj = (empresa: number) => `90000${dig(empresa, 5)}0001`;
/** (31) 90000-0001 em diante: o número 9 + oito dígitos da pessoa. */
const telefone = (p: number) => `(31) 9${dig(p, 8).slice(0, 4)}-${dig(p, 8).slice(4)}`;
const email = (p: number) => `aluno${dig(p, 5)}@exemplo.com`;
/** A empresa do cartão de um quinto das pessoas. */
const empresaDoCartao = (p: number) => (p % 5 === 0 ? ((p / 5) % EMPRESAS) + 1 : null);
/** A segunda empresa, a do vínculo: nunca a do cartão. */
function empresaDoVinculo(p: number): number {
  const e = ((p + 1_000) % EMPRESAS) + 1;
  return e === empresaDoCartao(p) ? (e % EMPRESAS) + 1 : e;
}

function chamadasDeEmpresas(): unknown[][] {
  const chamadas: unknown[][] = [];
  for (let c = 0; c < EMPRESAS / POR_CHAMADA_DE_EMPRESAS; c += 1) {
    chamadas.push(
      Array.from({ length: POR_CHAMADA_DE_EMPRESAS }, (_, i) => {
        const e = c * POR_CHAMADA_DE_EMPRESAS + i + 1;
        return {
          nome: `Empresa Exemplo ${dig(e, 4)} LTDA`,
          cnpj: cnpj(e),
          ...(e % 3 === 0 ? { telefone: `(31) 3000-${dig(e, 4)}`, etiquetas: ["convênio"] } : {}),
        };
      }),
    );
  }
  return chamadas;
}

function contatoDaPessoa(p: number, repetido: boolean): Record<string, unknown> {
  const doCartao = empresaDoCartao(p);
  return {
    nome: `Aluno Alfa ${dig(p, 5)}`,
    // A repetição vem noutra grafia: sem máscara e com +55.
    telefone: repetido ? `+55319${dig(p, 8)}` : telefone(p),
    ...(p % 2 === 0 ? { email: repetido ? email(p).toUpperCase() : email(p) } : {}),
    etiquetas: ["aluno"],
    ...(p % 4 === 1 ? { observacao: `Treina às ${(p % 12) + 6}h.`, vendedor_responsavel: EMAIL_DA_VENDEDORA } : {}),
    ...(doCartao ? { empresa: { cnpj: cnpj(doCartao), cargo: "Colaborador" } } : {}),
    id_de_origem: `c-${p}`,
  };
}

function chamadasDeContatos(): unknown[][] {
  const chamadas: unknown[][] = [];
  let proxima = 1;
  let anterior: number[] = [];
  for (let c = 0; c < CHAMADAS_DE_CONTATOS; c += 1) {
    const novas = c === 0 ? POR_CHAMADA_DE_CONTATOS : POR_CHAMADA_DE_CONTATOS - REPETIDOS_POR_CHAMADA;
    const pessoas = Array.from({ length: novas }, () => proxima++);
    const itens = pessoas.map((p) => contatoDaPessoa(p, false));
    if (c > 0) itens.push(...anterior.slice(0, REPETIDOS_POR_CHAMADA).map((p) => contatoDaPessoa(p, true)));
    chamadas.push(itens);
    anterior = pessoas;
  }
  return chamadas;
}

function chamadasDeVinculos(): unknown[][] {
  const chamadas: unknown[][] = [];
  for (let c = 0; c < VINCULOS / POR_CHAMADA_DE_VINCULOS; c += 1) {
    chamadas.push(
      Array.from({ length: POR_CHAMADA_DE_VINCULOS }, (_, i) => {
        const p = c * POR_CHAMADA_DE_VINCULOS + i + 1;
        return { contato_telefone: telefone(p), empresa_cnpj: cnpj(empresaDoVinculo(p)), papel: "financeiro", cargo: "Responsável financeiro" };
      }),
    );
  }
  return chamadas;
}

type Situacao = "aberto" | "ganho" | "perdido";
const situacaoDoNegocio = (n: number): Situacao => (n % 10 === 0 ? "ganho" : n % 10 === 5 ? "perdido" : "aberto");

function chamadasDeNegocios(): unknown[][] {
  const chamadas: unknown[][] = [];
  for (let c = 0; c < NEGOCIOS / POR_CHAMADA_DE_NEGOCIOS; c += 1) {
    chamadas.push(
      Array.from({ length: POR_CHAMADA_DE_NEGOCIOS }, (_, i) => {
        const n = c * POR_CHAMADA_DE_NEGOCIOS + i + 1;
        const p = ((n * 7) % PESSOAS) + 1;
        const situacao = situacaoDoNegocio(n);
        return {
          id_de_origem: `n-${n}`,
          titulo: `Plano ${n % 3 === 0 ? "anual" : "mensal"} ${dig(n, 4)}`,
          funil: "Pedidos",
          ...(situacao === "aberto" ? { etapa: "Aguardando pagamento" } : { situacao }),
          ...(situacao === "perdido" ? { motivo_de_perda: "Preço" } : {}),
          valor: 100 + (n % 50) * 10,
          // Um quinto acha o contato pelo e-mail (só quem tem e-mail); o resto, pelo telefone.
          ...(n % 5 === 0 && p % 2 === 0 ? { contato_email: email(p) } : { contato_telefone: telefone(p) }),
          ...(n % 3 === 0 ? { empresa_cnpj: cnpj(((n * 11) % EMPRESAS) + 1) } : {}),
          ...(n % 4 === 0 ? { dono_email: EMAIL_DA_VENDEDORA } : {}),
          ...(situacao === "aberto" ? {} : { criado_em: "2026-01-10", fechado_em: "2026-02-20" }),
        };
      }),
    );
  }
  return chamadas;
}

// ── a medida ──────────────────────────────────────────────────────────────

type Ferramenta = "empresas" | "contatos" | "vinculos" | "negocios";
type Rodada = 1 | 2;

interface Resultado {
  total: number;
  criou: number;
  atualizou: number;
  ja_estava?: number;
  recusou: number;
  itens: Array<{ desfecho: string; motivo?: string }>;
}

interface MedidaDaChamada {
  itens: number;
  idas: number;
  ms: number;
  porDestino: Map<string, number>;
  resultado: Resultado;
}

const medidas = new Map<string, MedidaDaChamada[]>();
const chave = (ferramenta: Ferramenta, rodada: Rodada) => `${ferramenta} · rodada ${rodada}`;

async function medir(ferramenta: Ferramenta, rodada: Rodada, itens: unknown[], chamar: () => Promise<unknown>): Promise<Resultado> {
  // A auditoria da chamada anterior é `void audit(...)`: espera ela gravar
  // antes de zerar, para a ida dela não cair na conta desta.
  await new Promise((resolver) => setTimeout(resolver, 0));
  conta.idas = 0;
  conta.porDestino = new Map();
  const inicio = performance.now();
  const resultado = (await chamar()) as Resultado;
  const ms = performance.now() - inicio;
  const lista = medidas.get(chave(ferramenta, rodada)) ?? [];
  lista.push({ itens: itens.length, idas: conta.idas, ms, porDestino: conta.porDestino, resultado });
  medidas.set(chave(ferramenta, rodada), lista);
  return resultado;
}

function mediana(valores: number[]): number {
  const ordem = [...valores].sort((a, b) => a - b);
  const meio = Math.floor(ordem.length / 2);
  return ordem.length % 2 === 1 ? ordem[meio]! : (ordem[meio - 1]! + ordem[meio]!) / 2;
}

function resumo(ferramenta: Ferramenta, rodada: Rodada) {
  const lista = medidas.get(chave(ferramenta, rodada)) ?? [];
  const itens = lista.reduce((s, m) => s + m.itens, 0);
  const idas = lista.reduce((s, m) => s + m.idas, 0);
  const destinos = new Map<string, number>();
  for (const m of lista) for (const [d, n] of m.porDestino) destinos.set(d, (destinos.get(d) ?? 0) + n);
  return {
    chamadas: lista.length,
    itens,
    idas,
    idasPorItem: itens ? idas / itens : 0,
    piorIdasPorItem: Math.max(0, ...lista.map((m) => m.idas / m.itens)),
    medianaMs: mediana(lista.map((m) => m.ms)),
    piorMs: Math.max(0, ...lista.map((m) => m.ms)),
    destinos: [...destinos.entries()].sort((a, b) => b[1] - a[1]).map(([d, n]) => `${d} ${(n / itens).toFixed(2)}`),
    somar: (campo: "criou" | "atualizou" | "recusou") => lista.reduce((s, m) => s + m.resultado[campo], 0),
    desfechos: lista.flatMap((m) => m.resultado.itens.map((i) => i.desfecho)),
    recusas: lista.flatMap((m) => m.resultado.itens.filter((i) => i.desfecho === "recusou").map((i) => i.motivo)),
  };
}

/**
 * A CATRACA: idas ao banco por item, no conjunto das chamadas de cada
 * ferramenta. Medido no Postgres da CI em 02/12/2026 (rodada 46839997848, igual
 * no pg15 e no pg17) e arredondado para cima na primeira casa:
 *
 *              1ª rodada   2ª rodada
 *   empresas     1,033       0,040
 *   contatos     2,068       1,830
 *   vínculos     3,240       3,040
 *   negócios     9,635       2,100
 *
 * Os negócios desceram na MIA-505: a importação lê de uma vez o contato e o
 * negócio de todo o lote, e a moeda do cliente uma vez por chamada (era uma
 * busca de contato, uma do negócio e uma da moeda por item). O que sobra no
 * negócio novo é o `createLeadHandler` do upstream, o escritor único de
 * negócio: a etapa, o contato, a posição na coluna, a origem do atendimento, a
 * gravação e a auditoria, uma de cada.
 *
 *              1ª rodada   2ª rodada
 *   negócios     6,685       0,140   (rodada 46863454730, igual no pg15 e no pg17)
 *
 * Os vínculos desceram na MIA-707: a ferramenta lê de uma vez os contatos do
 * lote (id, telefone, extra e e-mail), as empresas por id e os vínculos das
 * pessoas (era achar o contato, reler o mesmo contato e buscar o vínculo, por
 * item). O que sobra na primeira rodada é a gravação, `fn_mia_vincular_pessoa`.
 *
 *              1ª rodada   2ª rodada
 *   vínculos     1,065       0,070   (rodada 48005077046, igual no pg15 e no pg17)
 *
 * Os contatos desceram na MIA-729: a leitura do lote traz a linha inteira de
 * quem já está na base (e as notas, quando algum item tem observação), e ela
 * vale até a primeira escrita que a toque (era achar o contato e reler a linha,
 * por item). O que sobra na primeira rodada é a gravação: o contato, a nota, o
 * dono e a auditoria.
 *
 *              1ª rodada   2ª rodada
 *   contatos     1,749       0,090   (rodada 48188084343, igual no pg15 e no pg17)
 *
 * Os negócios desceram de novo na MIA-509: na importação silenciosa o
 * `createLeadHandler` não consulta mais a origem do atendimento
 * (`fn_service_observe_command`), que só servia ao `lead.created` que a
 * importação não emite. O desvio é `contatoDaOrigemDoAtendimento`, em
 * `lib/crm/leads-mia/importar.ts`.
 *
 *              1ª rodada   2ª rodada
 *   negócios     5,685       0,140   (rodada 48722618287, no pg17)
 *
 * Subiu uma ferramenta? Ache a ida nova no "por destino" do log antes de mexer
 * no teto.
 */
const TETO_DE_IDAS_POR_ITEM: Record<Ferramenta, Record<Rodada, number>> = {
  empresas: { 1: 1.1, 2: 0.1 },
  contatos: { 1: 1.8, 2: 0.1 },
  vinculos: { 1: 1.1, 2: 0.1 },
  negocios: { 1: 5.7, 2: 0.2 },
};

const FERRAMENTAS: Ferramenta[] = ["empresas", "contatos", "vinculos", "negocios"];

async function migrar(rodada: Rodada): Promise<void> {
  const { importarEmpresas } = await import("@/lib/mcp-plataforma/importacao/empresas");
  const { importarContatos } = await import("@/lib/mcp-plataforma/importacao/contatos");
  const { vincularPessoasAEmpresas } = await import("@/lib/mcp-plataforma/importacao/vinculos");
  const { importarNegocios } = await import("@/lib/mcp-plataforma/importacao/negocios");
  for (const lote of chamadasDeEmpresas()) {
    await medir("empresas", rodada, lote, () => importarEmpresas(ctx(), { organization_id: ORG, origem: ORIGEM, empresas: lote }));
  }
  for (const lote of chamadasDeContatos()) {
    await medir("contatos", rodada, lote, () => importarContatos(ctx(), { organization_id: ORG, origem: ORIGEM, contatos: lote }));
  }
  for (const lote of chamadasDeVinculos()) {
    await medir("vinculos", rodada, lote, () => vincularPessoasAEmpresas(ctx(), { organization_id: ORG, origem: ORIGEM, vinculos: lote }));
  }
  for (const lote of chamadasDeNegocios()) {
    await medir("negocios", rodada, lote, () => importarNegocios(ctx(), { organization_id: ORG, origem: ORIGEM, negocios: lote }));
  }
}

/** A tabela que vai para o PR e para a tarefa: sai no log do job, passe o teste ou não. */
function imprimir(rodada: Rodada): void {
  const linhas = [`\n[migração em volume] rodada ${rodada}`];
  for (const f of FERRAMENTAS) {
    const r = resumo(f, rodada);
    linhas.push(
      `  ${f.padEnd(9)} ${String(r.chamadas).padStart(3)} chamadas, ${String(r.itens).padStart(6)} itens: ` +
        `${r.idasPorItem.toFixed(3)} idas/item (pior chamada ${r.piorIdasPorItem.toFixed(3)}, teto ${TETO_DE_IDAS_POR_ITEM[f][rodada]}), ` +
        `mediana ${r.medianaMs.toFixed(0)} ms, pior ${r.piorMs.toFixed(0)} ms`,
      `            por destino: ${r.destinos.join(", ")}`,
    );
  }
  process.stderr.write(`${linhas.join("\n")}\n`);
}

// ── o retrato do banco ────────────────────────────────────────────────────

/** O conteúdo INTEIRO das tabelas da base, com todas as colunas. */
async function retratoDaBase(): Promise<Record<string, string>> {
  const retrato: Record<string, string> = {};
  for (const tabela of [
    "contacts",
    "companies",
    "mia_companies_extra",
    "people",
    "company_people",
    "crm_leads",
    "lead_notes",
    "crm_lead_activities",
  ]) {
    const { rows } = await pool.query<{ total: string; resumo: string }>(
      `select count(*)::text as total, md5(coalesce(string_agg(t::text, '|' order by t::text), '')) as resumo
         from public."${tabela}" t where t.organization_id = $1`,
      [ORG],
    );
    retrato[tabela] = `${rows[0]!.total} linhas, ${rows[0]!.resumo}`;
  }
  return retrato;
}

/** O rastro de qualquer efeito: evento, mensagem, inscrição, execução, tarefa, conversão. */
async function efeitos(): Promise<Record<string, number>> {
  const contagem: Record<string, number> = {};
  for (const tabela of ["event_log", "messages", "conversations", "followup_enrollments", "automation_rule_runs", "crm_tasks", "job_queue"]) {
    const { rows } = await pool.query<{ total: string }>(`select count(*)::text as total from public."${tabela}" where organization_id = $1`, [ORG]);
    contagem[tabela] = Number(rows[0]!.total);
  }
  return contagem;
}

beforeAll(async () => {
  await pool.query(
    `insert into auth.users (id, email) values ($1, 'autor.do.token@exemplo.com'), ($2, $3) on conflict (id) do nothing`,
    [AUTOR, VENDEDORA, EMAIL_DA_VENDEDORA],
  );
  // O funil padrão ("Pedidos": Aguardando pagamento, Pago, Cancelado...) nasce
  // do gatilho `fn_seed_default_pipeline_for_org`.
  await pool.query(
    `insert into organizations (id, slug, legal_name, display_name) values ($1, 'academia-alfa', 'Academia Alfa LTDA', 'Academia Alfa')
     on conflict (id) do nothing`,
    [ORG],
  );
  await pool.query(
    `insert into user_organizations (user_id, organization_id, role, accepted_at) values ($1, $3, 'admin', now()), ($2, $3, 'agent', now())
     on conflict do nothing`,
    [AUTOR, VENDEDORA, ORG],
  );
  // O ator da 9022 (o dono do contato): o token vivo, com `importar_base`, criado por um admin de plataforma.
  await pool.query(
    "insert into public.platform_admins (user_id, granted_by, reason, scope) values ($1, $1, 'invariante da migração em volume', 'full') on conflict (user_id) do nothing",
    [AUTOR],
  );
  await pool.query(
    `insert into public.platform_api_tokens (id, name, prefix, token_hash, operacoes, created_by, reason)
       values ($1, 'invariante da migração em volume', 'dskp_vol', '\\x0a'::bytea, '{importar_base}', $2, 'invariante da migração em volume')
     on conflict (id) do nothing`,
    [TOKEN, AUTOR],
  );
}, 60_000);

afterAll(async () => {
  await pool.query("delete from public.platform_api_tokens where id = $1", [TOKEN]);
  await pool.query("delete from public.platform_admins where user_id = $1", [AUTOR]);
  await pool.query("delete from organizations where id = $1", [ORG]);
  await pool.end();
});

describe("migração de uma base grande pelo MCP de plataforma, medida", () => {
  it("a primeira rodada grava a base inteira, sem recusa, e as idas ao banco por item ficam no teto", async () => {
    try {
      await migrar(1);
    } finally {
      imprimir(1);
    }

    const empresas = resumo("empresas", 1);
    const contatos = resumo("contatos", 1);
    const vinculos = resumo("vinculos", 1);
    const negocios = resumo("negocios", 1);
    expect(empresas.recusas, "empresas recusadas").toEqual([]);
    expect(contatos.recusas, "contatos recusados").toEqual([]);
    expect(vinculos.recusas, "vínculos recusados").toEqual([]);
    expect(negocios.recusas, "negócios recusados").toEqual([]);

    expect(empresas.somar("criou")).toBe(EMPRESAS);
    // Cada pessoa nasce uma vez; a repetição na chamada seguinte já a encontra.
    expect(contatos.somar("criou")).toBe(PESSOAS);
    expect(contatos.desfechos.filter((d) => d === "ja_estava")).toHaveLength(CHAMADAS_DE_CONTATOS * POR_CHAMADA_DE_CONTATOS - PESSOAS);
    expect(vinculos.somar("criou")).toBe(VINCULOS);
    expect(negocios.somar("criou")).toBe(NEGOCIOS);

    for (const f of FERRAMENTAS) {
      expect(resumo(f, 1).idasPorItem, `${f}: idas ao banco por item na primeira rodada`).toBeLessThanOrEqual(TETO_DE_IDAS_POR_ITEM[f][1]);
    }
  }, 900_000);

  it("nada foi enviado nem enfileirado: nenhum evento, mensagem, inscrição, execução ou tarefa", async () => {
    expect(Object.values(await efeitos()).every((n) => n === 0), JSON.stringify(await efeitos())).toBe(true);
  });

  it("`plataforma_ver_importacao` fecha com as contagens do que foi mandado", async () => {
    const { verImportacao } = await import("@/lib/mcp-plataforma/importacao/leitura");
    const retrato = (await verImportacao(ctx(), { organization_id: ORG })) as {
      areas: Array<{ chave: string; numeros: Record<string, unknown> }>;
    };
    const area = (chaveDaArea: string) => retrato.areas.find((a) => a.chave === chaveDaArea)!.numeros;

    const comCartao = Array.from({ length: PESSOAS }, (_, i) => i + 1).filter((p) => empresaDoCartao(p) !== null).length;
    expect(area("contatos")).toMatchObject({ total: PESSOAS, importados: PESSOAS, sem_telefone: 0, sem_telefone_e_sem_email: 0, bloqueados: 0 });
    // Quem não tinha empresa no cartão ganha a do vínculo; ninguém perde a que tinha.
    expect(Number(area("contatos").com_empresa)).toBeGreaterThanOrEqual(comCartao);

    const { rows: vinculosNoBanco } = await pool.query<{ n: number }>(
      "select count(*)::int as n from public.company_people where organization_id = $1",
      [ORG],
    );
    expect(area("empresas")).toMatchObject({ total: EMPRESAS, sem_cnpj: 0, vinculos: vinculosNoBanco[0]!.n });
    // Um vínculo por pessoa com empresa no cartão, e mais um por linha da ferramenta de vínculos.
    expect(vinculosNoBanco[0]!.n).toBe(comCartao + VINCULOS);

    const situacoes = Array.from({ length: NEGOCIOS }, (_, i) => situacaoDoNegocio(i + 1));
    const abertos = situacoes.filter((s) => s === "aberto").length;
    const ganhos = situacoes.filter((s) => s === "ganho").length;
    const perdidos = situacoes.filter((s) => s === "perdido").length;
    expect(area("negocios")).toMatchObject({
      total: NEGOCIOS,
      abertos,
      ganhos,
      perdidos,
      importados_por_origem: [{ origem: ORIGEM, total: NEGOCIOS, abertos, ganhos, perdidos }],
    });
  });

  it("a segunda rodada inteira não muda NADA: mesmas linhas, mesmas colunas, mesmos carimbos", async () => {
    const antes = await retratoDaBase();
    try {
      await migrar(2);
    } finally {
      imprimir(2);
    }
    const depois = await retratoDaBase();
    expect(depois).toEqual(antes);

    for (const f of FERRAMENTAS) {
      const r = resumo(f, 2);
      expect({ ferramenta: f, criou: r.somar("criou"), atualizou: r.somar("atualizou"), recusas: r.recusas }).toEqual({
        ferramenta: f,
        criou: 0,
        atualizou: 0,
        recusas: [],
      });
      expect(r.idasPorItem, `${f}: idas ao banco por item na segunda rodada`).toBeLessThanOrEqual(TETO_DE_IDAS_POR_ITEM[f][2]);
    }
    expect(Object.values(await efeitos()).every((n) => n === 0)).toBe(true);
  }, 900_000);
});

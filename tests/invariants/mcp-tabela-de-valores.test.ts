import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import pg from "pg";

import { clienteMcp, TOKEN, type RespostaDaFerramenta } from "@/tests/helpers/implantacao-em-memoria";

import { pgComoSupabaseMia } from "../pg-como-supabase-mia";

/**
 * FORK MIA (MIA-424) — A TABELA DE VALORES DE NEGOCIAÇÃO (9386) PELO MCP DE
 * PLATAFORMA, NO POSTGRES DE VERDADE.
 *
 * As ferramentas chamam o store do upstream (`lib/tabela-de-valores/store.ts`)
 * pelo pool do motor, e as cercas que importam são do BANCO (o `unique` da chave
 * do arquivo, o `unique` do código, a faixa e o par). Por isso a prova é aqui, e
 * não em memória:
 *
 *   1. duas empresas (Vita Odonto e Academia Alfa, fictícias): a leitura de uma
 *      não vê a tabela da outra, nem pelo id;
 *   2. a mesma chave de novo responde `repetida` e não grava; o mesmo código
 *      vindo com outra chave fica em `ja_existe_na_tabela` e o preço não muda;
 *   3. o limite menor que a partida volta em `recusadas` com o motivo e a
 *      posição, e as outras linhas entram;
 *   4. a prévia não grava, e o garantir não duplica a tabela;
 *   5. a auditoria leva o antes e o depois.
 *
 * Sem dado de ninguém: e-mails `@invariant.test`, empresas e procedimentos fictícios.
 */
const container = process.env.TEST_DB_CONTAINER;
if (!container) {
  throw new Error("TEST_DB_CONTAINER not set — rode via `pnpm test:db` (scripts/test-db.sh)");
}

const estado = vi.hoisted(() => {
  // Antes de qualquer import: o app alcança o Postgres por aqui (o pool do motor, `getRequestPool`).
  process.env.SUPABASE_DB_URL = `postgresql://postgres:postgres@127.0.0.1:${Number(process.env.TEST_DB_PORT ?? 54329)}/postgres`;
  return { cliente: null as unknown };
});

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => estado.cliente }));

const pool = new pg.Pool({
  connectionString: `postgresql://postgres:postgres@127.0.0.1:${Number(process.env.TEST_DB_PORT ?? 54329)}/postgres`,
  max: 4,
});

estado.cliente = await pgComoSupabaseMia(pool);

const { criarServidorDePlataforma } = await import("@/lib/mcp-plataforma/servidor");

const IMPLANTADOR = "94249424-1111-4000-8000-00000000000a";
const VITA = "94249424-0000-4000-8000-00000000000a";
const ALFA = "94249424-0000-4000-8000-00000000000b";

let mcp: Awaited<ReturnType<typeof clienteMcp>>;

async function ok(nome: string, args: Record<string, unknown>): Promise<RespostaDaFerramenta> {
  const r = await mcp.chamar(nome, args);
  expect(r.erro, `${nome}: ${r.texto}`).toBe(false);
  return r;
}

async function contar(sql: string, params: unknown[]): Promise<number> {
  const { rows } = await pool.query<{ n: number }>(sql, params);
  return rows[0]!.n;
}

const itensDe = (org: string) =>
  contar("select count(*)::int as n from tabela_de_valores_itens where organization_id = $1", [org]);
const importacoesDe = (org: string) =>
  contar("select count(*)::int as n from tabela_de_valores_importacoes where organization_id = $1", [org]);

const LINHAS_DA_VITA = [
  { codigo: "1010", descricao: "Consulta clínica", valor_brl_partida_cents: 12000, valor_brl_limite_cents: 18000 },
  { codigo: "2020", descricao: "Radiografia periapical", valor_brl_partida: "R$ 45,50", valor_brl_limite: "R$ 70,00", valor_us_partida_cents: 900, valor_us_limite_cents: 1400 },
  // Limite digitado ABAIXO da partida: o erro que motiva a fatia.
  { codigo: "3030", descricao: "Urgência 24h", valor_brl_partida_cents: 30000, valor_brl_limite_cents: 25000 },
];

let tabelaDaVita = "";

beforeAll(async () => {
  await pool.query(
    `insert into auth.users (id, email, raw_user_meta_data) values ($1, 'implantador-9424@invariant.test', '{}')
     on conflict (id) do nothing`,
    [IMPLANTADOR],
  );
  await pool.query(
    `insert into public.platform_api_tokens (id, name, prefix, token_hash, operacoes, created_by, reason)
       values ($1, 'invariante da tabela de valores', 'dskp_inv', '\\x00'::bytea, $2, $3, 'invariante da tabela de valores')
     on conflict (id) do nothing`,
    [TOKEN, ["implantar_configuracao"], IMPLANTADOR],
  );
  for (const [id, nome] of [
    [VITA, "Vita Odonto"],
    [ALFA, "Academia Alfa"],
  ] as const) {
    await pool.query(
      "insert into organizations (id, slug, legal_name, display_name) values ($1, $2, $3, $3) on conflict (id) do nothing",
      [id, `mia-9424-${id.slice(-1)}`, nome],
    );
  }
  mcp = await clienteMcp(criarServidorDePlataforma as never, ["implantar_configuracao"]);
});

afterAll(async () => {
  await mcp?.fechar();
  await pool.end();
});

describe("garantir: a tabela nasce pelo nome e não duplica", () => {
  it("cria na Vita, e a segunda chamada (outra caixa e acento) responde ja_estava com a mesma", async () => {
    const r1 = await ok("plataforma_garantir_tabela_de_valores", { organization_id: VITA, nome: "Credenciamento 2026" });
    expect(r1.dados).toMatchObject({ desfecho: "criou", tabela: { nome: "Credenciamento 2026", itens: 0 } });
    tabelaDaVita = (r1.dados.tabela as { id: string }).id;

    const r2 = await ok("plataforma_garantir_tabela_de_valores", { organization_id: VITA, nome: "  CREDENCIAMENTO 2026 " });
    expect(r2.dados).toMatchObject({ desfecho: "ja_estava", tabela: { id: tabelaDaVita } });
    expect(await contar("select count(*)::int as n from tabelas_de_valores where organization_id = $1", [VITA])).toBe(1);

    const auditoria = await pool.query<{ metadata: Record<string, unknown> }>(
      "select metadata from api_audit_log where action = 'tabela_de_valores.criada' and resource_id::text = $1",
      [tabelaDaVita],
    );
    expect(auditoria.rows).toHaveLength(1);
    expect(auditoria.rows[0]!.metadata).toMatchObject({ via: "mcp_plataforma", antes: null, depois: { nome: "Credenciamento 2026" } });
  });

  it("a Academia Alfa cria a dela com o mesmo nome: cada empresa tem a sua", async () => {
    const r = await ok("plataforma_garantir_tabela_de_valores", { organization_id: ALFA, nome: "Credenciamento 2026" });
    expect(r.dados).toMatchObject({ desfecho: "criou" });
    expect((r.dados.tabela as { id: string }).id).not.toBe(tabelaDaVita);
  });
});

describe("importar: prévia, gravação e recusa por linha", () => {
  it("a prévia não grava: nem item, nem importação", async () => {
    const r = await ok("plataforma_importar_tabela_de_valores", {
      organization_id: VITA,
      tabela: "Credenciamento 2026",
      linhas: LINHAS_DA_VITA,
      chave_do_arquivo: "chave-ficticia-vita-1",
      somente_previa: true,
    });
    expect(r.dados).toMatchObject({ previa: true, gravou: false, total_entram: 2, total_recusadas: 1 });
    expect(await itensDe(VITA)).toBe(0);
    expect(await importacoesDe(VITA)).toBe(0);
  });

  it("⭐ grava as válidas; o limite menor que a partida volta com motivo e posição, sem derrubar o resto", async () => {
    const r = await ok("plataforma_importar_tabela_de_valores", {
      organization_id: VITA,
      tabela: tabelaDaVita,
      linhas: LINHAS_DA_VITA,
      chave_do_arquivo: "chave-ficticia-vita-1",
      nome_do_arquivo: "credenciamento-ficticio.xlsx",
    });
    expect(r.dados).toMatchObject({
      desfecho: "importou",
      gravou: true,
      inseridos: 2,
      ja_existe: 0,
      total_recusadas: 1,
      motivos: { limite_menor_que_partida: 1 },
      antes: { itens: 0, importacoes: 0 },
      depois: { itens: 2, importacoes: 1 },
    });
    expect(r.dados.recusadas).toEqual([
      expect.objectContaining({
        linha: 3,
        codigo: "limite_menor_que_partida",
        codigo_do_procedimento: "3030",
        motivo: "O valor limite é menor que o valor de partida.",
      }),
    ]);
    expect(await itensDe(VITA)).toBe(2);

    const auditoria = await pool.query<{ metadata: Record<string, unknown> }>(
      "select metadata from api_audit_log where action = 'tabela_de_valores.importada' and resource_id::text = $1",
      [tabelaDaVita],
    );
    expect(auditoria.rows).toHaveLength(1);
    expect(auditoria.rows[0]!.metadata).toMatchObject({
      via: "mcp_plataforma",
      inseridos: 2,
      antes: { itens: 0, importacoes: 0 },
      depois: { itens: 2, importacoes: 1 },
    });
    // Contagens apenas, como a rota: nem o nome do arquivo nem preço de linha.
    expect(JSON.stringify(auditoria.rows[0]!.metadata)).not.toContain("credenciamento-ficticio");
    expect(JSON.stringify(auditoria.rows[0]!.metadata)).not.toContain("12000");
  });

  it("⭐ a mesma chave de novo responde repetida e não grava nada", async () => {
    const r = await ok("plataforma_importar_tabela_de_valores", {
      organization_id: VITA,
      tabela: "Credenciamento 2026",
      linhas: LINHAS_DA_VITA,
      chave_do_arquivo: "chave-ficticia-vita-1",
    });
    expect(r.dados).toMatchObject({ desfecho: "ja_estava", repetida: true, gravou: false, inseridos: 0 });
    expect(await itensDe(VITA)).toBe(2);
    expect(await importacoesDe(VITA)).toBe(1);
    expect(
      await contar("select count(*)::int as n from api_audit_log where action = 'tabela_de_valores.importada' and resource_id::text = $1", [tabelaDaVita]),
    ).toBe(1);
  });

  it("o mesmo código com outra chave fica em ja_existe_na_tabela, e o preço gravado não muda", async () => {
    const r = await ok("plataforma_importar_tabela_de_valores", {
      organization_id: VITA,
      tabela: "Credenciamento 2026",
      linhas: [
        { codigo: "1010", descricao: "Consulta clínica", valor_brl_partida_cents: 99900, valor_brl_limite_cents: 99900 },
        { codigo: "4040", descricao: "Limpeza", valor_brl_partida_cents: 15000, valor_brl_limite_cents: 20000 },
      ],
      chave_do_arquivo: "chave-ficticia-vita-2",
    });
    expect(r.dados).toMatchObject({ desfecho: "importou", inseridos: 1, total_recusadas: 1, motivos: { ja_existe_na_tabela: 1 } });

    const item = await ok("plataforma_ver_tabela_de_valores", { organization_id: VITA, codigo: "1010" });
    expect(item.dados.item).toMatchObject({
      codigo: "1010",
      valor_brl_partida_cents: 12000,
      valor_brl_limite_cents: 18000,
      faixa_brl: "R$ 120,00 a R$ 180,00",
    });
  });

  it("a lista sem nenhuma linha válida e com chave nova não grava nada, nem o registro da importação", async () => {
    const antes = await importacoesDe(VITA);
    const r = await ok("plataforma_importar_tabela_de_valores", {
      organization_id: VITA,
      tabela: "Credenciamento 2026",
      linhas: [{ codigo: "5050", descricao: "Só a partida", valor_brl_partida_cents: 100 }],
      chave_do_arquivo: "chave-ficticia-vita-3",
    });
    expect(r.dados).toMatchObject({ desfecho: "nada_entrou", gravou: false, motivos: { faixa_incompleta: 1 } });
    expect(await importacoesDe(VITA)).toBe(antes);
  });
});

describe("ver: a leitura de uma empresa não vê a outra", () => {
  it("a Vita vê a dela, com itens, importações e um item por código (partida e limite, US e R$)", async () => {
    const r = await ok("plataforma_ver_tabela_de_valores", { organization_id: VITA, tabela: "Credenciamento 2026" });
    expect(r.dados.tabelas).toEqual([expect.objectContaining({ id: tabelaDaVita, itens: 3, importacoes: 2 })]);
    expect((r.dados.tabela as { ultimas_importacoes: unknown[] }).ultimas_importacoes).toHaveLength(2);
    expect((r.dados.itens as Array<{ codigo: string }>).map((i) => i.codigo)).toEqual(["1010", "2020", "4040"]);

    const raio = await ok("plataforma_ver_tabela_de_valores", { organization_id: VITA, codigo: "2020" });
    expect(raio.dados.item).toMatchObject({
      valor_brl_partida_cents: 4550,
      valor_brl_limite_cents: 7000,
      valor_us_partida_cents: 900,
      valor_us_limite_cents: 1400,
      faixa_us: "US$ 9,00 a US$ 14,00",
    });
  });

  it("⭐ a Academia Alfa não vê nada da Vita: a tabela dela está vazia, e o id da Vita não é achado", async () => {
    const r = await ok("plataforma_ver_tabela_de_valores", { organization_id: ALFA });
    expect(r.dados.tabelas).toEqual([expect.objectContaining({ nome: "Credenciamento 2026", itens: 0, importacoes: 0 })]);
    expect(JSON.stringify(r.dados)).not.toContain(tabelaDaVita);

    const porId = await mcp.chamar("plataforma_ver_tabela_de_valores", { organization_id: ALFA, tabela: tabelaDaVita });
    expect(porId.erro).toBe(true);
    expect(porId.texto).toMatch(/Não achei tabela de valores/);

    const item = await ok("plataforma_ver_tabela_de_valores", { organization_id: ALFA, codigo: "1010" });
    expect(item.dados.item).toBeNull();
  });

  it("e a Alfa não importa para dentro da tabela da Vita pelo id", async () => {
    const r = await mcp.chamar("plataforma_importar_tabela_de_valores", {
      organization_id: ALFA,
      tabela: tabelaDaVita,
      linhas: [{ codigo: "9090", descricao: "Intrusa", valor_brl_partida_cents: 100, valor_brl_limite_cents: 100 }],
    });
    expect(r.erro).toBe(true);
    expect(await contar("select count(*)::int as n from tabela_de_valores_itens where tabela_id = $1", [tabelaDaVita])).toBe(3);
    expect(await itensDe(ALFA)).toBe(0);
  });
});

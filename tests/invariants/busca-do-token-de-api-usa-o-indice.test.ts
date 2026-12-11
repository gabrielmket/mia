/**
 * A BUSCA DO TOKEN DE API USA UM ÍNDICE (MIA-649, migration 9183; dívida 33).
 *
 * `resolveApiToken` (`lib/mcp/auth.ts`, do upstream) busca o token só por
 * `token_hash`, sem `revoked_at is null`, de propósito: precisa responder
 * "revogado", e não "não existe". O único índice do upstream em `token_hash`,
 * `idx_api_tokens_hash`, é parcial (`where revoked_at is null`) e não serve a
 * essa consulta. Na produção (06/12, só leitura) o `EXPLAIN` dava
 * `Seq Scan on api_tokens` em 21 mil linhas, 15 delas vivas: as outras são os
 * tokens `agent-run:` revogados, um por rodada de agente.
 *
 * Este arquivo cobra, numa transação que termina em `rollback`, no banco da CI
 * (nunca na produção), com dado fictício no volume da produção:
 *
 * 1. FORMA: a busca de `lib/mcp/auth.ts` continua sendo a que o índice serve
 *    (só `token_hash`, com a empresa por `!inner`). Se o upstream mudar a busca,
 *    este teste fica vermelho e o índice tem de ser repensado.
 * 2. PLANO: a consulta, na forma que o PostgREST monta, lê `api_tokens` pelo
 *    `idx_mia_api_tokens_hash_todos`, com plano sob medida e com plano genérico
 *    (o PostgREST prepara a consulta), para token vivo, revogado e inexistente.
 * 3. CONTROLE: sem o índice (tirado num savepoint), o plano volta a ser
 *    `Seq Scan` e lê muito mais blocos; o parcial do upstream não salva.
 *
 * Roda só no CI e em `pnpm test:db`. Sem PII: nomes e tokens sintéticos.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const pool = new pg.Pool({
  connectionString: `postgresql://postgres:postgres@127.0.0.1:${process.env.TEST_DB_PORT ?? 54329}/postgres`,
  max: 1,
});
afterAll(() => pool.end());

const ORG = "91839183-0000-4000-8000-00000000000a";
const PESSOA = "91839183-1111-4000-8000-00000000000a";

/** Volume da produção em 06/12: 21.148 revogados e 15 vivos. */
const REVOGADOS = 20_000;
const VIVOS = 15;

const INDICE = "idx_mia_api_tokens_hash_todos";
const INDICE_DO_UPSTREAM = "idx_api_tokens_hash";
const INDICES_DE_TOKENS = [INDICE, INDICE_DO_UPSTREAM];

/** O texto que o banco usa para gerar o hash é o mesmo que o app recebe. */
const TOKEN_VIVO = "dsk_ensaio9183_vivo_7";
const TOKEN_REVOGADO = "dsk_ensaio9183_revogado_12345";
const TOKEN_INEXISTENTE = "dsk_ensaio9183_nunca_existiu";

/** O literal que `resolveApiToken` manda no filtro (`\x` + hex do SHA256). */
function literalDoHash(plaintext: string): string {
  return `\\x${createHash("sha256").update(plaintext).digest("hex")}`;
}

/**
 * A consulta na forma que o PostgREST 12 monta para
 * `.from("api_tokens").select("..., organizations!inner(status)").eq("token_hash", $1)`:
 * a empresa entra por `inner join lateral`, o filtro é só o hash.
 */
const BUSCA = `
  select t.id, t.organization_id, t.scopes, t.revoked_at, t.expires_at, t.created_by,
         row_to_json(o.*)::jsonb as organizations
    from public.api_tokens t
   inner join lateral (
     select o1.status from public.organizations o1 where o1.id = t.organization_id
   ) o on true
   where t.token_hash = $1`;

type No = {
  "Node Type": string;
  "Relation Name"?: string;
  "Index Name"?: string;
  "Actual Rows"?: number;
  "Shared Hit Blocks"?: number;
  "Shared Read Blocks"?: number;
  Plans?: No[];
};

type Leitura = { tipo: string; indice: string | null };

type Plano = { blocos: number; tokens: Leitura[]; linhas: number };

function nos(no: No, achados: No[] = []): No[] {
  achados.push(no);
  for (const filho of no.Plans ?? []) nos(filho, achados);
  return achados;
}

async function plano(c: pg.PoolClient, plaintext: string): Promise<Plano> {
  // EXPLAIN de EXECUTE não aceita parâmetro ligado: vai como literal (o plano
  // segue o `plan_cache_mode` da vez).
  const { rows } = await c.query(
    `explain (analyze, buffers, format json) execute busca_do_token(${c.escapeLiteral(literalDoHash(plaintext))})`,
  );
  const raiz = (rows[0] as { "QUERY PLAN": Array<{ Plan: No }> })["QUERY PLAN"][0]!.Plan;
  return {
    blocos: (raiz["Shared Hit Blocks"] ?? 0) + (raiz["Shared Read Blocks"] ?? 0),
    // As leituras de `api_tokens`: pela tabela (Seq Scan, Index Scan) ou por um
    // dos índices dela (o Bitmap Index Scan não traz o nome da tabela).
    tokens: nos(raiz)
      .filter((n) => n["Relation Name"] === "api_tokens" || INDICES_DE_TOKENS.includes(n["Index Name"] ?? ""))
      .map((n) => ({ tipo: n["Node Type"], indice: n["Index Name"] ?? null })),
    linhas: raiz["Actual Rows"] ?? 0,
  };
}

type Achado = { revoked_at: string | null; organizations: { status: string } };

let definicao: string | null = null;
const comIndice: Record<string, Plano> = {};
let semIndice: Plano;
let achados: Record<"vivo" | "revogado" | "inexistente", Achado[]>;

beforeAll(async () => {
  const c = await pool.connect();
  try {
    await c.query("begin");
    const { rows: def } = await c.query<{ indexdef: string }>(
      "select indexdef from pg_indexes where schemaname = 'public' and indexname = $1",
      [INDICE],
    );
    definicao = def[0]?.indexdef ?? null;

    // Sem as FKs: o que se mede é o plano. A CHECK de dono continua valendo
    // (todo token aqui tem `created_by`).
    await c.query("set local session_replication_role = replica");
    await c.query("insert into auth.users (id, email) values ($1, 'mia-9183@invariant.test')", [PESSOA]);
    await c.query(
      `insert into public.organizations (id, slug, legal_name, display_name)
       values ($1::uuid, 'mia-9183', 'MIA 9183', 'MIA 9183')`,
      [ORG],
    );
    await c.query(
      `insert into public.api_tokens (organization_id, created_by, name, prefix, token_hash, revoked_at, revoked_by)
         select $1, $2, 'agent-run:ensaio-' || i, 'r' || i,
                sha256(convert_to('dsk_ensaio9183_revogado_' || i, 'UTF8')),
                now() - make_interval(mins => i), $2
           from generate_series(1, $3::int) i`,
      [ORG, PESSOA, REVOGADOS],
    );
    await c.query(
      `insert into public.api_tokens (organization_id, created_by, name, prefix, token_hash)
         select $1, $2, 'Token de ensaio ' || i, 'v' || i,
                sha256(convert_to('dsk_ensaio9183_vivo_' || i, 'UTF8'))
           from generate_series(1, $3::int) i`,
      [ORG, PESSOA, VIVOS],
    );
    await c.query("set local session_replication_role = origin");
    await c.query("analyze public.api_tokens, public.organizations");

    // ── o que a busca devolve (a resposta "revogado" depende disso) ──────────
    const busca = async (plaintext: string) =>
      (await c.query<Achado>(BUSCA, [literalDoHash(plaintext)])).rows;
    achados = {
      vivo: await busca(TOKEN_VIVO),
      revogado: await busca(TOKEN_REVOGADO),
      inexistente: await busca(TOKEN_INEXISTENTE),
    };

    // ── o plano, sob medida e genérico ───────────────────────────────────────
    await c.query(`prepare busca_do_token(bytea) as ${BUSCA}`);
    for (const modo of ["force_custom_plan", "force_generic_plan"] as const) {
      await c.query(`set local plan_cache_mode = ${modo}`);
      for (const [nome, token] of [
        ["vivo", TOKEN_VIVO],
        ["revogado", TOKEN_REVOGADO],
        ["inexistente", TOKEN_INEXISTENTE],
      ] as const) {
        await plano(c, token); // aquece o cache, para os dois lados lerem igual
        comIndice[`${modo}:${nome}`] = await plano(c, token);
      }
    }

    // ── controle: sem o índice ───────────────────────────────────────────────
    await c.query("set local plan_cache_mode = force_custom_plan");
    await c.query("savepoint sem_o_indice");
    await c.query(`drop index public.${INDICE}`);
    await plano(c, TOKEN_VIVO);
    semIndice = await plano(c, TOKEN_VIVO);
    await c.query("rollback to savepoint sem_o_indice");

    console.info(
      "[MIA-649] busca do token de API, com e sem o índice da 9183:\n" +
        JSON.stringify({ comIndice, semIndice }, null, 2),
    );
  } finally {
    await c.query("rollback");
    await c.query("deallocate all"); // o `prepare` não volta com o rollback
    c.release();
  }
}, 180_000);

describe("a busca de lib/mcp/auth.ts é a que a 9183 serve", () => {
  it("⭐ busca só por token_hash, sem filtrar revoked_at, com a empresa por !inner", () => {
    const fonte = readFileSync(join(process.cwd(), "lib", "mcp", "auth.ts"), "utf8");
    const busca = fonte.match(
      /\.from\("api_tokens"\)\s*\.select\("([^"]*)"\)\s*((?:\.\w+\([^)]*\)\s*)*?)\.maybeSingle\(\)/,
    );
    expect(
      busca,
      "a busca do token em lib/mcp/auth.ts mudou de forma: confira se o idx_mia_api_tokens_hash_todos (9183) ainda serve",
    ).not.toBeNull();
    expect(busca![1]).toContain("organizations!inner(status)");
    // Só o filtro do hash. Se o upstream passar a filtrar `revoked_at is null`,
    // o parcial dele basta e o nosso vira duplicado (sai com o ok do Gabriel).
    expect(busca![2]!.trim()).toBe('.eq("token_hash", hashLiteral)');
  });
});

describe("a busca do token de API (9183) lê api_tokens pelo índice", () => {
  it("o índice existe, inteiro (sem where), só em token_hash", () => {
    expect(definicao, `${INDICE} não existe no banco`).not.toBeNull();
    expect(definicao).toMatch(/USING btree \(token_hash\)$/);
    expect(definicao).not.toMatch(/WHERE/i);
  });

  it("a busca acha o vivo, acha o revogado (a resposta 'revogado') e não acha o inexistente", () => {
    expect(achados.vivo).toHaveLength(1);
    expect(achados.vivo[0]!.revoked_at).toBeNull();
    expect(achados.vivo[0]!.organizations).toHaveProperty("status");
    expect(achados.revogado).toHaveLength(1);
    expect(achados.revogado[0]!.revoked_at).not.toBeNull();
    expect(achados.inexistente).toHaveLength(0);
  });

  it("⭐ vivo, revogado e inexistente, com plano sob medida e genérico: Index Scan no índice novo, nunca Seq Scan", () => {
    expect(Object.keys(comIndice)).toHaveLength(6);
    for (const [caso, p] of Object.entries(comIndice)) {
      const onde = `${caso}: ${JSON.stringify(p.tokens)}`;
      expect(p.tokens.some((l) => l.indice === INDICE), onde).toBe(true);
      expect(p.tokens.some((l) => l.tipo === "Seq Scan"), onde).toBe(false);
    }
    expect(comIndice["force_custom_plan:vivo"]!.linhas).toBe(1);
    expect(comIndice["force_custom_plan:revogado"]!.linhas).toBe(1);
    expect(comIndice["force_custom_plan:inexistente"]!.linhas).toBe(0);
  });

  it("controle: sem o índice, Seq Scan em api_tokens (o parcial do upstream não serve) e muito mais blocos", () => {
    expect(semIndice.tokens.some((l) => l.indice === INDICE)).toBe(false);
    expect(semIndice.tokens.some((l) => l.indice === INDICE_DO_UPSTREAM)).toBe(false);
    expect(semIndice.tokens.map((l) => l.tipo)).toContain("Seq Scan");
    expect(semIndice.blocos).toBeGreaterThan(comIndice["force_custom_plan:vivo"]!.blocos * 10);
  });
});

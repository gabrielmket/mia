import { readFileSync } from "node:fs";
import { join } from "node:path";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { COLUNA_DA_HORA_DO_STATUS } from "@/lib/waha/ordem-do-status";

import { pgComoSupabaseMia } from "../pg-como-supabase-mia";

/**
 * FORK MIA (MIA-648) — 9182: a hora do último status aplicado, num banco de verdade.
 *
 * A prova do caminho (`tests/unit/status-da-sessao-na-ordem.test.ts`) usa um
 * dublê que imita o filtro; aqui se prova o que o dublê não alcança:
 *  - a coluna existe, é `timestamptz` e nasce nula (nenhum número muda);
 *  - o UPDATE na forma exata do ingest (`or(col.is.null,col.lte.<hora>)` +
 *    `.select("id")`) grava com a coluna vazia, grava com hora igual ou mais
 *    nova, e NÃO grava (zero linhas) com hora mais velha;
 *  - a migration roda de novo sem erro (o baseline-mia é reaplicado a cada
 *    implantação).
 *
 *     pnpm test:db -- tests/invariants/hora-do-status-aplicado.test.ts
 */

const container = process.env.TEST_DB_CONTAINER;
if (!container) {
  throw new Error("TEST_DB_CONTAINER not set — rode via `pnpm test:db` (scripts/test-db.sh)");
}

const pool = new pg.Pool({
  connectionString: `postgresql://postgres:postgres@127.0.0.1:${Number(process.env.TEST_DB_PORT ?? 54329)}/postgres`,
  max: 3,
});
const db = await pgComoSupabaseMia(pool);

const MIGRATION = join(
  __dirname,
  "..",
  "..",
  "supabase",
  "migrations-mia",
  "20261206200000_9182_hora_do_status_aplicado.sql",
);

const ORG = "91820000-0000-4000-8000-000000000001";
const SESS = "91820000-0000-4000-8000-000000000002";

async function limpar() {
  await pool.query(`delete from channel_sessions where organization_id = $1`, [ORG]);
  await pool.query(`delete from organizations where id = $1`, [ORG]);
}

beforeAll(async () => {
  await limpar();
  await pool.query(
    `insert into organizations (id, slug, legal_name, display_name)
       values ($1, 'hora-do-status-9182', 'Hora do Status LTDA', 'Hora do Status')`,
    [ORG],
  );
  await pool.query(
    `insert into channel_sessions (id, organization_id, webhook_secret_encrypted, waha_session_name, status)
       values ($1, $2, '\\x00', 'hora-do-status-9182', 'STARTING')`,
    [SESS, ORG],
  );
});

afterAll(async () => {
  await limpar();
  await pool.end();
});

/** O UPDATE como o ingest o monta (`handleSessionStatus`). */
async function aplicar(status: string, hora: string): Promise<number> {
  const { data, error } = await db
    .from("channel_sessions")
    .update({ status, [COLUNA_DA_HORA_DO_STATUS]: hora })
    .eq("organization_id", ORG)
    .eq("id", SESS)
    .or(`${COLUNA_DA_HORA_DO_STATUS}.is.null,${COLUNA_DA_HORA_DO_STATUS}.lte.${hora}`)
    .select("id");
  expect(error).toBeNull();
  return (data as unknown[] | null)?.length ?? -1;
}

async function linha() {
  const { rows } = await pool.query<{ status: string; hora: Date | null }>(
    `select status, ${COLUNA_DA_HORA_DO_STATUS} as hora from channel_sessions where id = $1`,
    [SESS],
  );
  return rows[0]!;
}

describe("9182: a hora do último status aplicado", () => {
  it("a coluna é timestamptz, aceita nulo e nasce nula", async () => {
    const { rows } = await pool.query<{ data_type: string; is_nullable: string }>(
      `select data_type, is_nullable from information_schema.columns
        where table_schema = 'public' and table_name = 'channel_sessions' and column_name = $1`,
      [COLUNA_DA_HORA_DO_STATUS],
    );
    expect(rows).toEqual([{ data_type: "timestamp with time zone", is_nullable: "YES" }]);
    expect((await linha()).hora).toBeNull();
  });

  it("⭐ o caso de 04/12: o WORKING novo grava, o STARTING velho que chega depois não", async () => {
    expect(await aplicar("WORKING", "2026-12-04T04:21:29.000Z")).toBe(1);
    expect(await aplicar("STARTING", "2026-12-04T04:21:24.000Z")).toBe(0);
    const depois = await linha();
    expect(depois.status).toBe("WORKING");
    expect(depois.hora?.toISOString()).toBe("2026-12-04T04:21:29.000Z");
  });

  it("a mesma hora (reenvio do mesmo evento) e a mais nova gravam", async () => {
    expect(await aplicar("WORKING", "2026-12-04T04:21:29.000Z")).toBe(1);
    expect(await aplicar("STARTING", "2026-12-04T05:11:29.000Z")).toBe(1);
    expect((await linha()).status).toBe("STARTING");
  });

  it("a migration roda de novo sem erro e não mexe no que está gravado", async () => {
    await pool.query(readFileSync(MIGRATION, "utf8"));
    expect((await linha()).hora?.toISOString()).toBe("2026-12-04T05:11:29.000Z");
  });
});

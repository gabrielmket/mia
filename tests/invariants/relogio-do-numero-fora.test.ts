/**
 * O RELÓGIO DO NÚMERO FORA (MIA-440, migration 9181).
 *
 * Em 01/12/2026 os números por QR caíram juntos e ficaram num laço sem QR, e a
 * saúde seguiu verde. A saúde agora conta quantos estão fora e há quanto tempo
 * (`lib/channels/numeros-por-qr-na-saude.ts`), e o "há quanto tempo" vem de
 * `channel_sessions.mia_fora_desde`, que o gatilho NOSSO mantém. Este arquivo
 * cobra o gatilho no banco de verdade:
 *
 * 1. sair de `WORKING` abre o relógio;
 * 2. o laço (`STARTING` → `FAILED` → `STARTING`) NÃO move o relógio, ao
 *    contrário do `last_status_change_at`;
 * 3. voltar a `WORKING` fecha o relógio e apaga a marca do QR;
 * 4. `SCAN_QR_CODE` no episódio acende a marca, e ela fica até a volta;
 * 5. um UPDATE que não mexe no status não toca no relógio;
 * 6. a sessão que nasce fora já nasce com o relógio aberto.
 *
 * Tudo numa transação que termina em `rollback`. Roda só no CI e em `pnpm test:db`.
 */
import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, describe, expect, it } from "vitest";

const pool = new pg.Pool({
  connectionString: `postgresql://postgres:postgres@127.0.0.1:${process.env.TEST_DB_PORT ?? 54329}/postgres`,
  max: 1,
});
afterAll(() => pool.end());

type Relogio = { status: string | null; mia_fora_desde: Date | null; mia_qr_no_episodio: boolean };

async function naTransacao(fn: (c: pg.PoolClient) => Promise<void>): Promise<void> {
  const c = await pool.connect();
  try {
    await c.query("begin");
    await fn(c);
  } finally {
    await c.query("rollback");
    c.release();
  }
}

async function ler(c: pg.PoolClient, id: string): Promise<Relogio> {
  const { rows } = await c.query<Relogio>(
    "select status, mia_fora_desde, mia_qr_no_episodio from public.channel_sessions where id = $1",
    [id],
  );
  return rows[0]!;
}

async function novaSessao(c: pg.PoolClient, status: string): Promise<string> {
  const org = randomUUID();
  const id = randomUUID();
  await c.query(
    `insert into public.organizations (id, slug, legal_name, display_name)
     values ($1, $2, 'Academia Alfa Ltda', 'Academia Alfa')`,
    [org, `academia-alfa-${org.slice(0, 8)}`],
  );
  await c.query(
    `insert into public.channel_sessions (id, organization_id, waha_session_name, webhook_secret_encrypted, status, phone_number)
     values ($1, $2, $3, '\\x00'::bytea, $4, '+5531900000002')`,
    [id, org, `relogio-${id.slice(0, 8)}`, status],
  );
  return id;
}

/**
 * Desloca o relógio para trás, para o passo seguinte provar que ele NÃO foi
 * regravado: dentro da mesma transação o `now()` não anda, e sem isto "não
 * moveu" e "regravou com o mesmo instante" seriam iguais.
 */
async function envelhecer(c: pg.PoolClient, id: string): Promise<Date> {
  const { rows } = await c.query<{ mia_fora_desde: Date }>(
    `update public.channel_sessions set mia_fora_desde = now() - interval '30 minutes'
      where id = $1 returning mia_fora_desde`,
    [id],
  );
  return rows[0]!.mia_fora_desde;
}

const status = (c: pg.PoolClient, id: string, s: string) =>
  c.query("update public.channel_sessions set status = $2 where id = $1", [id, s]);

describe("o relógio do número fora (9181)", () => {
  it("⭐ sair de WORKING abre o relógio; o laço STARTING/FAILED não o move; voltar fecha", async () => {
    await naTransacao(async (c) => {
      const id = await novaSessao(c, "WORKING");
      expect(await ler(c, id), "de pé, o relógio fica fechado").toMatchObject({
        mia_fora_desde: null,
        mia_qr_no_episodio: false,
      });

      await status(c, id, "STARTING");
      expect((await ler(c, id)).mia_fora_desde, "saiu de WORKING e o relógio não abriu").not.toBeNull();

      const aberto = await envelhecer(c, id);
      for (const s of ["FAILED", "STARTING", "FAILED", "STARTING"]) await status(c, id, s);
      const noLaco = await ler(c, id);
      expect(noLaco.mia_fora_desde?.getTime(), "o laço moveu o relógio").toBe(aberto.getTime());
      expect(noLaco.mia_qr_no_episodio, "o laço sem QR acendeu a marca do QR").toBe(false);

      await status(c, id, "WORKING");
      expect(await ler(c, id), "voltou e o relógio não fechou").toMatchObject({
        status: "WORKING",
        mia_fora_desde: null,
        mia_qr_no_episodio: false,
      });
    });
  });

  it("SCAN_QR_CODE no episódio acende a marca, que fica até a volta", async () => {
    await naTransacao(async (c) => {
      const id = await novaSessao(c, "WORKING");
      await status(c, id, "FAILED");
      await status(c, id, "SCAN_QR_CODE");
      await status(c, id, "FAILED");
      expect((await ler(c, id)).mia_qr_no_episodio, "a marca do QR não ficou no episódio").toBe(true);

      await status(c, id, "WORKING");
      expect((await ler(c, id)).mia_qr_no_episodio, "a marca sobreviveu à volta").toBe(false);
    });
  });

  it("o mesmo status gravado de novo (o webhook grava a cada evento) não move o relógio", async () => {
    await naTransacao(async (c) => {
      const id = await novaSessao(c, "WORKING");
      await status(c, id, "STARTING");
      const aberto = await envelhecer(c, id);
      await status(c, id, "STARTING");
      expect((await ler(c, id)).mia_fora_desde?.getTime()).toBe(aberto.getTime());
    });
  });

  it("UPDATE que não mexe no status não toca no relógio", async () => {
    await naTransacao(async (c) => {
      const id = await novaSessao(c, "WORKING");
      await status(c, id, "STOPPED");
      const aberto = await envelhecer(c, id);
      await c.query("update public.channel_sessions set display_name = 'Recepção' where id = $1", [id]);
      expect((await ler(c, id)).mia_fora_desde?.getTime()).toBe(aberto.getTime());
    });
  });

  it("a sessão que nasce fora já nasce com o relógio aberto", async () => {
    await naTransacao(async (c) => {
      const id = await novaSessao(c, "SCAN_QR_CODE");
      const lido = await ler(c, id);
      expect(lido.mia_fora_desde).not.toBeNull();
      expect(lido.mia_qr_no_episodio).toBe(true);
    });
  });

  it("a função do gatilho não é executável pela sessão nem pelo anônimo", async () => {
    const { rows } = await pool.query<{ anon: boolean; auth: boolean }>(
      `select has_function_privilege('anon', 'public.fn_mia_relogio_do_numero_fora()', 'EXECUTE') as anon,
              has_function_privilege('authenticated', 'public.fn_mia_relogio_do_numero_fora()', 'EXECUTE') as auth`,
    );
    expect(rows[0]).toEqual({ anon: false, auth: false });
  });
});

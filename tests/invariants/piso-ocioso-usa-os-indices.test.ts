/**
 * O PISO OCIOSO NÃO VARRE O HISTÓRICO (MIA-378, migration 9177).
 *
 * `SQL_DO_RETRATO` (`lib/cron/piso-ocioso.ts`) roda uma vez por minuto em toda
 * instalação, com ou sem trabalho. Medido na produção em 28/11
 * (`pg_stat_statements` desde 19/11): 51 ms de média e 4.000 blocos por leitura.
 * O `EXPLAIN (ANALYZE, BUFFERS)` da mesma leitura mostrou dois `exists` com
 * quase todo o custo, os dois por falta de índice que case com o predicado:
 *
 *   followup_enrollments  Seq Scan, 16.245 linhas descartadas, 1.483 blocos, 18 ms
 *   webhook_events_log    Index Scan no índice de status, 2.916 descartadas, 1.770 blocos, 5 ms
 *
 * O primeiro é a 0308 do upstream: ela quis pôr o `dormente` no índice da fila
 * de follow-up, mas com `create index if not exists` e o MESMO nome, que não faz
 * nada onde o índice já existe. O segundo é a fila de entradas aceitas, que o
 * índice de status acha misturada às recusas por assinatura.
 *
 * Este arquivo monta o mesmo formato da produção (as contagens lidas lá, sem
 * dado: muitas inscrições encerradas e poucas vivas, muitas entradas recusadas e
 * poucas aceitas), roda a consulta que o portão manda de verdade (capturada do
 * próprio `recursoTemTrabalho`, nunca copiada) e cobra:
 *
 * 1. depois da 9177, os dois `exists` usam os índices `idx_mia_*` e leem poucos
 *    blocos;
 * 2. sem os índices (tirados dentro de um savepoint), o plano volta a ser o da
 *    produção. É o controle: sem ele, um cenário pequeno demais deixaria a cerca
 *    verde com o planejador escolhendo o índice por acaso.
 *
 * Tudo roda numa transação que termina em `rollback`: nenhuma linha fica no
 * banco dos outros invariantes. Roda só no CI e em `pnpm test:db`.
 */
import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { esquecerRetrato, recursoTemTrabalho, type BancoDoPortao } from "@/lib/cron/piso-ocioso";

const pool = new pg.Pool({
  connectionString: `postgresql://postgres:postgres@127.0.0.1:${process.env.TEST_DB_PORT ?? 54329}/postgres`,
  max: 1,
});
afterAll(() => pool.end());

/** Contagens lidas na produção em 28/11 (só números). */
const INSCRICOES_ENCERRADAS = 16_000;
const INSCRICOES_VIVAS = 25;
const ENTRADAS_RECUSADAS = 2_900;
const ENTRADAS_ACEITAS_DE_OUTRO_CANAL = 45;

const INDICE_DO_FOLLOWUP = "idx_mia_followup_enrollments_vencidas";
const INDICE_DAS_ACEITAS = "idx_mia_webhook_events_log_aceitas";

/** Teto do "depois": o índice parcial tem dezenas de entradas. */
const TETO_DE_BLOCOS = 20;

type No = {
  "Node Type": string;
  "Relation Name"?: string;
  "Index Name"?: string;
  "Shared Hit Blocks"?: number;
  "Shared Read Blocks"?: number;
  "Rows Removed by Filter"?: number;
  Plans?: No[];
};

type Leitura = { tipo: string; indice: string | null; blocos: number; descartadas: number };

/** Os nós que leem a tabela, com o índice usado e os blocos lidos. */
function leiturasDa(tabela: string, no: No, achadas: Leitura[] = []): Leitura[] {
  if (no["Relation Name"] === tabela) {
    achadas.push({
      tipo: no["Node Type"],
      indice: no["Index Name"] ?? null,
      blocos: (no["Shared Hit Blocks"] ?? 0) + (no["Shared Read Blocks"] ?? 0),
      descartadas: no["Rows Removed by Filter"] ?? 0,
    });
  }
  for (const filho of no.Plans ?? []) leiturasDa(tabela, filho, achadas);
  return achadas;
}

/** A consulta e os parâmetros que o portão manda, capturados do caminho real. */
async function consultaDoPortao(): Promise<{ texto: string; valores: unknown[] }> {
  let capturada: { texto: string; valores: unknown[] } | null = null;
  const espiao: BancoDoPortao = {
    query: (async (texto: string, valores: unknown[]) => {
      capturada = { texto, valores };
      return { rows: [{}] };
    }) as unknown as BancoDoPortao["query"],
  };
  esquecerRetrato();
  await recursoTemTrabalho("followup", Date.now(), espiao);
  esquecerRetrato();
  if (!capturada) throw new Error("o portão não mandou consulta nenhuma: o espião não foi chamado");
  return capturada;
}

type Plano = { execucaoMs: number; followup: Leitura[]; aceitas: Leitura[] };

async function plano(c: pg.PoolClient, texto: string, valores: unknown[]): Promise<Plano> {
  const { rows } = await c.query(`explain (analyze, buffers, format json) ${texto}`, valores);
  const raiz = (rows[0] as { "QUERY PLAN": Array<{ Plan: No; "Execution Time": number }> })["QUERY PLAN"][0]!;
  return {
    execucaoMs: raiz["Execution Time"],
    followup: leiturasDa("followup_enrollments", raiz.Plan),
    // Duas leituras da tabela no portão (`error` transitória e `received` aceita);
    // a que interessa é a da aceita, a única que pode usar o índice novo.
    aceitas: leiturasDa("webhook_events_log", raiz.Plan),
  };
}

let depois: Plano;
let antes: Plano;

beforeAll(async () => {
  const { texto, valores } = await consultaDoPortao();
  const c = await pool.connect();
  try {
    await c.query("begin");
    // Sem as FKs: o que se mede é o predicado e o plano, não o vínculo.
    await c.query("set local session_replication_role = replica");
    const org = randomUUID();
    // A organização existe e está `active`, como na produção. Sem ela, o
    // `exists` de `organizations` não acha linha nenhuma e o planejador nem
    // chega a ler as inscrições: o controle sairia com zero blocos.
    await c.query(
      `insert into public.organizations (id, slug, legal_name, display_name)
       values ($1::uuid, $1::text, 'Piso ocioso', 'Piso ocioso')`,
      [org],
    );
    await c.query(
      `insert into public.followup_enrollments
         (organization_id, pointer_id, version_id, contact_id, current_node_id, status, next_eval_at)
       select $1, gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), 'n1', 'cancelled',
              case when i % 800 = 0 then now() - interval '1 day' end
         from generate_series(1, $2::int) i`,
      [org, INSCRICOES_ENCERRADAS],
    );
    await c.query(
      `insert into public.followup_enrollments
         (organization_id, pointer_id, version_id, contact_id, current_node_id, status, next_eval_at)
       select $1, gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), 'n1', 'active',
              now() + make_interval(hours => i)
         from generate_series(1, $2::int) i`,
      [org, INSCRICOES_VIVAS],
    );
    await c.query(
      `insert into public.webhook_events_log (organization_id, provider, raw_body, valid_signature, status, received_at)
       select $1, 'generic', '{}', false, 'received', now() - make_interval(mins => i)
         from generate_series(1, $2::int) i`,
      [org, ENTRADAS_RECUSADAS],
    );
    await c.query(
      `insert into public.webhook_events_log (organization_id, provider, raw_body, valid_signature, status, received_at)
       select $1, 'generic', '{}', true, 'received', now() - make_interval(days => i)
         from generate_series(1, $2::int) i`,
      [org, ENTRADAS_ACEITAS_DE_OUTRO_CANAL],
    );
    await c.query("set local session_replication_role = origin");
    await c.query("analyze public.organizations, public.followup_enrollments, public.webhook_events_log");

    depois = await plano(c, texto, valores);

    await c.query("savepoint sem_os_indices");
    await c.query(`drop index public.${INDICE_DO_FOLLOWUP}`);
    await c.query(`drop index public.${INDICE_DAS_ACEITAS}`);
    antes = await plano(c, texto, valores);
    await c.query("rollback to savepoint sem_os_indices");

    console.info(
      "[MIA-378] piso ocioso, antes e depois da 9177:\n" +
        JSON.stringify({ antes, depois }, null, 2),
    );
  } finally {
    await c.query("rollback");
    c.release();
  }
}, 120_000);

describe("o piso ocioso usa os índices da 9177", () => {
  it("controle: sem os índices, o plano é o da produção (varre as inscrições e descarta as recusas)", () => {
    expect(antes.followup.some((l) => l.indice === INDICE_DO_FOLLOWUP)).toBe(false);
    expect(Math.max(...antes.followup.map((l) => l.descartadas))).toBeGreaterThan(INSCRICOES_ENCERRADAS / 2);
    expect(antes.aceitas.some((l) => l.indice === INDICE_DAS_ACEITAS)).toBe(false);
    expect(Math.max(...antes.aceitas.map((l) => l.descartadas))).toBeGreaterThan(ENTRADAS_RECUSADAS / 2);
  });

  it("⭐ as inscrições vencidas saem do índice com o `dormente`, sem varrer as encerradas", () => {
    const leitura = depois.followup.find((l) => l.indice === INDICE_DO_FOLLOWUP);
    expect(leitura, JSON.stringify(depois.followup)).toBeDefined();
    expect(depois.followup.some((l) => l.tipo === "Seq Scan")).toBe(false);
    expect(leitura!.blocos).toBeLessThanOrEqual(TETO_DE_BLOCOS);
  });

  it("⭐ as entradas aceitas saem do índice delas, sem passar pelas recusadas", () => {
    const leitura = depois.aceitas.find((l) => l.indice === INDICE_DAS_ACEITAS);
    expect(leitura, JSON.stringify(depois.aceitas)).toBeDefined();
    expect(leitura!.descartadas).toBe(0);
    expect(leitura!.blocos).toBeLessThanOrEqual(TETO_DE_BLOCOS);
  });
});

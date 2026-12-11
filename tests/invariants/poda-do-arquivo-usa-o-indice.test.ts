/**
 * A PODA DO ARQUIVO DE WEBHOOKS USA UM ÍNDICE (MIA-832, migration 9186; dívida 12).
 *
 * A poda do upstream (`podarArquivoDeWebhooks`, `lib/channels/retencao-do-arquivo.ts`,
 * cron `webhook-log-retention` a cada 5 min) faz duas escritas em
 * `webhook_events_log`:
 *
 * - o ESVAZIAMENTO do corpo: `update ... where archived_at is null and
 *   received_at <= $corte`, servido pelo parcial `webhook_events_log_a_esvaziar_idx`
 *   da 0163;
 * - o DELETE das linhas velhas demais: `received_at < $limite order by id limit
 *   500`, que o PostgREST monta como um `select ctid` com ordem e `limit` e
 *   apaga por `ctid`. Nenhum índice começava por `received_at` sem predicado.
 *
 * A 9186 cria `idx_mia_webhook_events_log_received_at (received_at)`.
 *
 * Este arquivo cobra, numa transação que termina em `rollback`, no banco da CI
 * (nunca na produção), com dado fictício, na rodada comum (quase nada vencido):
 *
 * 1. FORMA: as duas escritas continuam sendo as que este arquivo mede. Se
 *    mudarem, o teste fica vermelho e o índice tem de ser repensado.
 * 2. PLANO DO DELETE: na forma que o PostgREST monta (filtro como parâmetro,
 *    consulta preparada), com plano sob medida e no modo `auto` depois de seis
 *    execuções (o caminho do PostgREST), a escolha das linhas lê
 *    `webhook_events_log` só pelo índice novo: sem `Seq Scan` e sem descer a
 *    chave primária.
 * 3. O GENÉRICO FORÇADO, registrado e não cobrado: sem conhecer o limite, o
 *    planejador estima um terço da tabela vencida e prefere descer a chave
 *    primária na ordem de `id`, filtrando linha a linha, com ou sem o índice.
 *    Isso só muda no código da poda, que é do upstream e fica como está. O
 *    plano vai para o log do job, para a conta do Arquiteto.
 * 4. O UPDATE DO ESVAZIAMENTO continua no parcial da 0163, sob medida e no
 *    genérico forçado: o índice novo não é para ele, e não deve tomar o lugar.
 * 5. MESMAS LINHAS: com e sem o índice, o DELETE apaga as mesmas linhas.
 * 6. CONTROLE: sem o índice (tirado num savepoint), o DELETE no `auto` lê
 *    muito mais blocos.
 *
 * Roda só no CI e em `pnpm test:db`. Sem PII: corpos e empresas sintéticos.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const pool = new pg.Pool({
  connectionString: `postgresql://postgres:postgres@127.0.0.1:${process.env.TEST_DB_PORT ?? 54329}/postgres`,
  max: 1,
});
afterAll(() => pool.end());

const ORGS = [
  "91869186-0000-4000-8000-00000000000a",
  "91869186-0000-4000-8000-00000000000b",
  "91869186-0000-4000-8000-00000000000c",
];

/**
 * Volume: um webhook a cada ~58 s por 90 dias e meia hora (a rodada comum: só
 * a última meia hora passou dos 90 dias, e só a última meia hora passou dos 7
 * dias ainda com corpo).
 */
const SEGUNDOS_ENTRE_WEBHOOKS = 57.6;
const DIAS_COM_CORPO = 7;
const DIAS_PARA_APAGAR = 90;
const ATRASO_S = 1_800;
const WEBHOOKS = Math.round(((DIAS_PARA_APAGAR * 86_400 + ATRASO_S) / SEGUNDOS_ENTRE_WEBHOOKS) + 1);
const LOTE = 500;

const INDICE = "idx_mia_webhook_events_log_received_at";
const INDICE_DO_ESVAZIAMENTO = "webhook_events_log_a_esvaziar_idx";

/**
 * As duas escritas na forma que o PostgREST 12 monta para o supabase-js: cada
 * filtro é um parâmetro; no DELETE com `order` e `limit`, a escolha vai num
 * `select ctid` e a remoção é por `ctid`. O `count` por fora é o
 * `pgrst_source` dele.
 */
const ESCRITAS = {
  poda: `
    with pgrst_source as (
      with pgrst_affected_rows as (
        select w.ctid from public.webhook_events_log w
         where w.received_at < $1
         order by w.id
         limit ${LOTE} offset 0
      )
      delete from public.webhook_events_log
       using pgrst_affected_rows
       where public.webhook_events_log.ctid = pgrst_affected_rows.ctid
      returning public.webhook_events_log.id
    )
    select coalesce(array_agg(id::text order by id), '{}') as ids from pgrst_source`,
  esvaziamento: `
    with pgrst_source as (
      update public.webhook_events_log
         set raw_body = null, payload_parsed = null, headers = null, archived_at = $1
       where archived_at is null and received_at <= $2
      returning id
    )
    select coalesce(array_agg(id::text order by id), '{}') as ids from pgrst_source`,
} as const;

type NomeDaEscrita = keyof typeof ESCRITAS;
const NOMES = Object.keys(ESCRITAS) as NomeDaEscrita[];

const MODOS = ["force_custom_plan", "auto", "force_generic_plan"] as const;
type Modo = (typeof MODOS)[number];

type No = {
  "Node Type": string;
  "Relation Name"?: string;
  "Index Name"?: string;
  "Shared Hit Blocks"?: number;
  "Shared Read Blocks"?: number;
  Plans?: No[];
};

type Leitura = { tipo: string; indice: string | null };

type Plano = { blocos: number; leituras: Leitura[]; texto: string[] };

function nos(no: No, achados: No[] = []): No[] {
  achados.push(no);
  for (const filho of no.Plans ?? []) nos(filho, achados);
  return achados;
}

/**
 * As cadeias de `webhook_events_log` do fonte da poda, do `.from(...)` até o
 * `;`, sem os comentários (que mudam sem mudar a consulta).
 */
function cadeias(): string[] {
  const fonte = readFileSync(join(process.cwd(), "lib", "channels", "retencao-do-arquivo.ts"), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\/\/.*$/gm, "");
  return [...fonte.matchAll(/\.from\("webhook_events_log"\)[\s\S]*?;/g)].map((m) => m[0]);
}

let definicao: string | null = null;
let parametros: Record<NomeDaEscrita, string[]>;
const comIndice: Partial<Record<`${Modo}:${NomeDaEscrita}`, Plano>> = {};
let podaSemIndice: Plano | null = null;
const esvaziamentoSemIndice: Partial<Record<Modo, Plano>> = {};
let idsCom: string[] = [];
let idsSem: string[] = [];
let esvaziadas: string[] = [];

/**
 * O plano do `execute`, em JSON (para cobrar) e em texto (para o log do PR).
 * Cada `explain analyze` apaga ou esvazia de verdade, então roda num savepoint
 * desfeito logo depois.
 */
async function plano(c: pg.PoolClient, nome: NomeDaEscrita): Promise<Plano> {
  // EXPLAIN de EXECUTE não aceita parâmetro ligado: vão como literais (o plano
  // segue o `plan_cache_mode` da vez).
  const argumentos = parametros[nome].map((v) => c.escapeLiteral(v)).join(", ");
  await c.query("savepoint explain");
  const { rows } = await c.query(`explain (analyze, buffers, format json) execute ${nome}(${argumentos})`);
  await c.query("rollback to savepoint explain");
  const raiz = (rows[0] as { "QUERY PLAN": Array<{ Plan: No }> })["QUERY PLAN"][0]!.Plan;
  await c.query("savepoint explain");
  const { rows: texto } = await c.query<{ "QUERY PLAN": string }>(
    `explain (analyze, buffers, costs off, timing off, summary off) execute ${nome}(${argumentos})`,
  );
  await c.query("rollback to savepoint explain");
  return {
    blocos: (raiz["Shared Hit Blocks"] ?? 0) + (raiz["Shared Read Blocks"] ?? 0),
    // As leituras de `webhook_events_log`: pela tabela ou por um índice dela. O
    // `Tid Scan` da remoção por `ctid` não conta: lê só as linhas escolhidas.
    leituras: nos(raiz)
      .filter((n) => n["Node Type"] !== "Tid Scan")
      .filter(
        (n) =>
          (n["Relation Name"] === "webhook_events_log" && n["Node Type"].includes("Scan")) ||
          (n["Index Name"] ?? "").includes("webhook_events"),
      )
      .map((n) => ({ tipo: n["Node Type"], indice: n["Index Name"] ?? null })),
    texto: texto.map((r) => r["QUERY PLAN"]),
  };
}

/** Executa e desfaz: o cache do plano conta a execução, e o dado fica. */
async function executar(c: pg.PoolClient, nome: NomeDaEscrita): Promise<string[]> {
  const argumentos = parametros[nome].map((v) => c.escapeLiteral(v)).join(", ");
  await c.query("savepoint executar");
  const { rows } = await c.query<{ ids: string[] }>(`execute ${nome}(${argumentos})`);
  await c.query("rollback to savepoint executar");
  return rows[0]!.ids;
}

beforeAll(async () => {
  const c = await pool.connect();
  try {
    await c.query("begin");
    const { rows: def } = await c.query<{ indexdef: string }>(
      "select indexdef from pg_indexes where schemaname = 'public' and indexname = $1",
      [INDICE],
    );
    definicao = def[0]?.indexdef ?? null;

    // Sem as FKs e sem os gatilhos: o que se mede é o plano.
    await c.query("set local session_replication_role = replica");
    // Três empresas, um webhook a cada ~58 s. Até 7 dias e meia hora, com corpo;
    // dali para trás, esvaziado (como a poda deixa) há tanto tempo quanto passou
    // da meia hora. A meia hora mais velha passou dos 90 dias: é o que vence.
    await c.query(
      `insert into public.webhook_events_log
         (organization_id, provider, raw_body, payload_parsed, valid_signature, event_type, status, received_at, archived_at)
       select ($1::uuid[])[1 + g % 3], 'waha',
              case when g * $2::float8 > $3::float8 then null else repeat('corpo de ensaio ', 25) end,
              case when g * $2::float8 > $3::float8 then null else '{"event": "message"}'::jsonb end,
              true, 'message',
              case when g % 10 = 0 then 'error' else 'processed' end,
              now() - make_interval(secs => g * $2::float8),
              case when g * $2::float8 > $3::float8 then now() - make_interval(secs => g * $2::float8 - $3::float8) end
         from generate_series(1, $4::int) g`,
      [ORGS, SEGUNDOS_ENTRE_WEBHOOKS, DIAS_COM_CORPO * 86_400 + ATRASO_S, WEBHOOKS],
    );
    await c.query("set local session_replication_role = origin");
    await c.query("analyze public.webhook_events_log");

    // ── os parâmetros, contados do relógio do banco (como a poda, do agora) ──
    const { rows: relogio } = await c.query<{ agora: Date }>("select now() as agora");
    const agoraMs = relogio[0]!.agora.getTime();
    const limiteComCorpo = new Date(agoraMs - DIAS_COM_CORPO * 86_400_000).toISOString();
    // O corte do esvaziamento é o `received_at` da última linha do lote que a
    // busca escolhe, em texto como o banco devolve (a poda faz igual).
    const { rows: lote } = await c.query<{ received_at: string }>(
      `select received_at::text from public.webhook_events_log
        where archived_at is null and received_at < $1
        order by received_at asc limit ${LOTE}`,
      [limiteComCorpo],
    );
    const corte = lote[lote.length - 1]!.received_at;
    parametros = {
      poda: [new Date(agoraMs - DIAS_PARA_APAGAR * 86_400_000).toISOString()],
      esvaziamento: [new Date(agoraMs).toISOString(), corte],
    };

    for (const nome of NOMES) await c.query(`prepare ${nome} as ${ESCRITAS[nome]}`);

    // ── com o índice: sob medida, auto depois de seis execuções, e o genérico ─
    for (const modo of MODOS) {
      await c.query(`set local plan_cache_mode = ${modo}`);
      for (const nome of NOMES) {
        // No `auto`, passa das cinco execuções depois das quais o banco passa a
        // considerar o plano genérico.
        for (let i = 0; i < 6; i += 1) {
          const ids = await executar(c, nome);
          if (nome === "poda") idsCom = ids;
          else esvaziadas = ids;
        }
        comIndice[`${modo}:${nome}`] = await plano(c, nome);
      }
    }
    // ── controle: sem o índice, o DELETE no caminho do PostgREST (auto) ───────
    await c.query("savepoint sem_o_indice");
    await c.query(`drop index public.${INDICE}`);
    await c.query("deallocate poda");
    await c.query(`prepare poda as ${ESCRITAS.poda}`);
    await c.query("set local plan_cache_mode = auto");
    for (let i = 0; i < 6; i += 1) idsSem = await executar(c, "poda");
    podaSemIndice = await plano(c, "poda");
    // O esvaziamento sem o índice, só para o log do "antes" (o PR mostra os dois).
    for (const modo of ["force_custom_plan", "force_generic_plan"] as const) {
      await c.query(`set local plan_cache_mode = ${modo}`);
      esvaziamentoSemIndice[modo] = await plano(c, "esvaziamento");
    }
    await c.query("rollback to savepoint sem_o_indice");

    const log = [
      `── poda (DELETE das linhas velhas)`,
      `· sem o índice (auto, 7ª execução):\n${podaSemIndice.texto.join("\n")}`,
      ...MODOS.map((modo) => `· com o índice (${modo}):\n${comIndice[`${modo}:poda`]!.texto.join("\n")}`),
      ``,
      `── esvaziamento (UPDATE do corpo)`,
      ...(["force_custom_plan", "force_generic_plan"] as const).map(
        (modo) => `· sem o índice (${modo}):\n${esvaziamentoSemIndice[modo]!.texto.join("\n")}`,
      ),
      ...MODOS.map(
        (modo) => `· com o índice (${modo}):\n${comIndice[`${modo}:esvaziamento`]!.texto.join("\n")}`,
      ),
    ].join("\n");
    console.info(`[MIA-832] a poda do arquivo de webhooks, sem e com o índice da 9186:\n${log}`);
  } finally {
    await c.query("rollback");
    await c.query("deallocate all"); // o `prepare` não volta com o rollback
    c.release();
  }
}, 180_000);

describe("as escritas da poda são as que a 9186 mede", () => {
  it("⭐ o DELETE apaga por received_at < limite, na ordem de id, em lote", () => {
    const deletes = cadeias().filter((c) => c.includes(".delete()"));
    expect(deletes, "retencao-do-arquivo.ts mudou o DELETE: confira o idx_mia_webhook_events_log_received_at (9186)").toHaveLength(1);
    const d = deletes[0]!;
    expect(d).toContain('.lt("received_at", limiteEm(opcoes.diasParaApagar))');
    expect(d).toContain('.order("id")');
    expect(d).toContain(".limit(lote)");
    expect(d).not.toMatch(/\.(eq|is|in|gte|lte|gt|neq)\(/);
  });

  it("⭐ o esvaziamento filtra archived_at is null e received_at <= corte (o parcial da 0163)", () => {
    const updates = cadeias().filter((c) => c.includes(".update("));
    expect(updates, "retencao-do-arquivo.ts mudou o UPDATE do esvaziamento").toHaveLength(1);
    const u = updates[0]!;
    expect(u).toContain('.is("archived_at", null)');
    expect(u).toContain('.lte("received_at", corte)');
  });
});

describe("a poda do arquivo de webhooks (9186) usa o índice", () => {
  it("o índice existe: (received_at), sem where", () => {
    expect(definicao, `${INDICE} não existe no banco`).not.toBeNull();
    expect(definicao).toMatch(/USING btree \(received_at\)$/);
  });

  it("⭐ o DELETE, sob medida e no auto: só pelo índice novo, sem Seq Scan e sem descer a chave primária", () => {
    for (const modo of ["force_custom_plan", "auto"] as const) {
      const p = comIndice[`${modo}:poda`]!;
      const onde = `${modo}: ${JSON.stringify(p.leituras)}\n${p.texto.join("\n")}`;
      const pelosIndices = p.leituras.filter((l) => l.indice !== null);
      expect(pelosIndices.length, onde).toBeGreaterThan(0);
      expect(pelosIndices.every((l) => l.indice === INDICE), onde).toBe(true);
      expect(p.leituras.some((l) => l.tipo === "Seq Scan"), onde).toBe(false);
    }
  });

  it("o genérico forçado do DELETE fica registrado no log (não se cobra: só muda no código da poda, que é do upstream)", () => {
    const p = comIndice["force_generic_plan:poda"]!;
    expect(p.texto.length).toBeGreaterThan(0);
  });

  it("⭐ o UPDATE do esvaziamento continua no parcial da 0163, sob medida e no genérico: o índice novo não é para ele", () => {
    for (const modo of ["force_custom_plan", "force_generic_plan"] as const) {
      const p = comIndice[`${modo}:esvaziamento`]!;
      const onde = `${modo}: ${JSON.stringify(p.leituras)}\n${p.texto.join("\n")}`;
      const pelosIndices = p.leituras.filter((l) => l.indice !== null);
      expect(pelosIndices.length, onde).toBeGreaterThan(0);
      expect(pelosIndices.every((l) => l.indice === INDICE_DO_ESVAZIAMENTO), onde).toBe(true);
      expect(p.leituras.some((l) => l.tipo === "Seq Scan"), onde).toBe(false);
    }
    // A meia hora que passou dos 7 dias com corpo: um lote parcial.
    expect(esvaziadas.length).toBeGreaterThan(0);
    expect(esvaziadas.length).toBeLessThan(LOTE);
  });

  it("as mesmas linhas apagadas com e sem o índice: só a meia hora que passou dos 90 dias", () => {
    expect(idsCom.length).toBeGreaterThan(0);
    expect(idsCom.length).toBeLessThan(LOTE);
    expect(idsCom).toEqual(idsSem);
  });

  it("controle: sem o índice, o DELETE no auto lê muito mais blocos", () => {
    const sem = podaSemIndice!;
    const com = comIndice["auto:poda"]!;
    const onde = `${JSON.stringify(sem.leituras)}\n${sem.texto.join("\n")}`;
    expect(sem.leituras.some((l) => l.indice === INDICE), onde).toBe(false);
    expect(sem.blocos, onde).toBeGreaterThan(com.blocos * 10);
  });
});

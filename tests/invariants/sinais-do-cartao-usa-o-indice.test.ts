/**
 * OS SINAIS DO CARTÃO LEEM UMA LINHA POR CONTATO (MIA-461, migration 9179).
 *
 * `fn_mia_sinais_do_cartao` era a segunda leitura mais lenta da abertura do
 * quadro: 245 ms de média em 22,5 mil chamadas (`pg_stat_statements` da
 * produção). O `EXPLAIN (ANALYZE, BUFFERS)` num banco descartável com dado
 * fictício mostrou a causa: a regra de leitura de `messages` custa caro por
 * linha, e o planejador, para avaliá-la em menos linhas, cruzava o índice de
 * `contact_id` com o de `organization_id` (`BitmapAnd`) uma vez por contato,
 * lendo o índice da empresa inteira a cada volta; depois avaliava a regra em
 * toda saída dos contatos para ficar com uma por contato (`distinct on`).
 *
 * A 9179 troca o `distinct on` por `lateral ... limit 1` e cria
 * `idx_mia_messages_ultima_saida`, que entrega as saídas do contato já na ordem.
 * Este arquivo cobra, numa transação que termina em `rollback`:
 *
 * 1. EQUIVALÊNCIA: para os mesmos contatos, a função instalada devolve as
 *    mesmas linhas que o corpo da 9046 (lido do arquivo da migration, nunca
 *    copiado), como dono, como admin e como atendente (que só vê as conversas
 *    dele e as sem dono). Inclui a reação e a falha que a 9046 tira, a saída
 *    mais nova numa conversa que o atendente não vê, o contato só com retrato,
 *    o sem nada, o de outra empresa, o repetido e o nulo.
 * 2. PLANO: o corpo da função instalada (lido de `pg_proc`), preparado com plano
 *    genérico (o que o Postgres 15 a 17 usa dentro de função SQL), lê
 *    `messages` pelo índice novo, uma vez por contato, sem `BitmapAnd`.
 * 3. CONTROLE: sem o índice (tirado num savepoint), o plano volta a ler muito
 *    mais blocos. Sem ele, um cenário pequeno demais deixaria a cerca verde por
 *    acaso.
 *
 * Roda só no CI e em `pnpm test:db`. Sem PII: nomes e textos sintéticos.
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

const ORG = "91799179-0000-4000-8000-00000000000a";
const ORG_B = "91799179-0000-4000-8000-00000000000b";
const ADMIN = "91799179-1111-4000-8000-00000000000a";
const ATENDENTE = "91799179-1111-4000-8000-00000000000b";
const OUTRO = "91799179-1111-4000-8000-00000000000c";

/** Os contatos de borda (o resto é volume). */
const C_REACAO_E_FALHA = "91799179-3333-4000-8000-000000000001";
const C_SO_RETRATO = "91799179-3333-4000-8000-000000000002";
const C_NADA = "91799179-3333-4000-8000-000000000003";
const C_DUAS_CONVERSAS = "91799179-3333-4000-8000-000000000004";
const C_DE_OUTRA_EMPRESA = "91799179-3333-4000-8000-000000000005";
const C_SO_FALHA = "91799179-3333-4000-8000-000000000006";

/** Volume: o bastante para o planejador ter o que escolher. */
const CONTATOS_DE_VOLUME = 2_000;
const MENSAGENS_POR_CONTATO = 20;
const LOTE = 100; // o `buscaEmLotes` de lib/cartoes/sinais-do-quadro.ts

const INDICE = "idx_mia_messages_ultima_saida";

/** O corpo da 9046, do arquivo da migration, com outro nome: é o oráculo. */
function funcaoDa9046(nome: string): string {
  const arquivo = readFileSync(
    join(process.cwd(), "supabase", "migrations-mia", "20261020160000_9046_reacao_nao_e_fala_nos_relatorios_nem_no_cartao.sql"),
    "utf8",
  );
  const inicio = arquivo.indexOf("create or replace function public.fn_mia_sinais_do_cartao(");
  const fim = arquivo.indexOf("$f$;", inicio);
  if (inicio < 0 || fim < 0) throw new Error("não achei a fn_mia_sinais_do_cartao na 9046");
  return arquivo
    .slice(inicio, fim + "$f$;".length)
    .replace("public.fn_mia_sinais_do_cartao(", `public.${nome}(`);
}

type No = {
  "Node Type": string;
  "Relation Name"?: string;
  "Index Name"?: string;
  "Actual Loops"?: number;
  "Shared Hit Blocks"?: number;
  "Shared Read Blocks"?: number;
  Plans?: No[];
};

type Leitura = { tipo: string; indice: string | null; voltas: number };

function nos(no: No, achados: No[] = []): No[] {
  achados.push(no);
  for (const filho of no.Plans ?? []) nos(filho, achados);
  return achados;
}

/** As leituras de `messages` (inclusive as de dentro das regras de acesso). */
function leiturasDeMensagens(raiz: No): Leitura[] {
  return nos(raiz)
    .filter((n) => n["Relation Name"] === "messages")
    .map((n) => ({ tipo: n["Node Type"], indice: n["Index Name"] ?? null, voltas: n["Actual Loops"] ?? 0 }));
}

type Plano = { execucaoMs: number; blocos: number; mensagens: Leitura[]; bitmapAnd: boolean };

type Linha = Record<string, unknown>;

/** As linhas em texto, ordenadas: a comparação é de conjunto. */
function normal(linhas: Linha[]): string[] {
  return linhas.map((l) => JSON.stringify(l)).sort();
}

const comparacoes: Array<{ quem: string; nova: string[]; antiga: string[] }> = [];
let bordaComoAtendente: Linha[] = [];
let bordaComoAdmin: Linha[] = [];
let depois: Plano;
let antes: Plano;

async function comoQuem(c: pg.PoolClient, quem: "dono" | string): Promise<void> {
  await c.query("reset role");
  if (quem === "dono") return;
  await c.query("set local role authenticated");
  await c.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: quem, role: "authenticated" })]);
}

async function plano(c: pg.PoolClient, lote: string[]): Promise<Plano> {
  // EXPLAIN de EXECUTE não aceita parâmetro ligado: vão como literais (o plano
  // segue genérico pelo `plan_cache_mode`).
  const argumentos = `${c.escapeLiteral(ORG)}::uuid, ${c.escapeLiteral(`{${lote.join(",")}}`)}::uuid[]`;
  const { rows } = await c.query(`explain (analyze, buffers, format json) execute sinais_do_cartao(${argumentos})`);
  const raiz = (rows[0] as { "QUERY PLAN": Array<{ Plan: No; "Execution Time": number }> })["QUERY PLAN"][0]!;
  return {
    execucaoMs: raiz["Execution Time"],
    blocos: (raiz.Plan["Shared Hit Blocks"] ?? 0) + (raiz.Plan["Shared Read Blocks"] ?? 0),
    mensagens: leiturasDeMensagens(raiz.Plan),
    bitmapAnd: nos(raiz.Plan).some((n) => n["Node Type"] === "BitmapAnd"),
  };
}

beforeAll(async () => {
  const c = await pool.connect();
  try {
    await c.query("begin");
    // Sem as FKs: o que se mede é o predicado, a regra de acesso e o plano.
    await c.query("set local session_replication_role = replica");
    await c.query(
      `insert into auth.users (id, email) values
         ($1, 'mia-9179-admin@invariant.test'), ($2, 'mia-9179-atendente@invariant.test'), ($3, 'mia-9179-outro@invariant.test')`,
      [ADMIN, ATENDENTE, OUTRO],
    );
    await c.query(
      `insert into public.organizations (id, slug, legal_name, display_name) values
         ($1::uuid, 'mia-9179-a', 'MIA 9179 A', 'MIA 9179 A'), ($2::uuid, 'mia-9179-b', 'MIA 9179 B', 'MIA 9179 B')`,
      [ORG, ORG_B],
    );
    await c.query(
      `insert into public.user_organizations (user_id, organization_id, role, accepted_at) values
         ($1, $4, 'admin', now()), ($2, $4, 'agent', now()), ($3, $4, 'agent', now())`,
      [ADMIN, ATENDENTE, OUTRO, ORG],
    );

    // ── volume: um terço das conversas é do OUTRO atendente (o atendente não vê)
    await c.query(
      `create temp table volume on commit drop as
         select i, gen_random_uuid() as contato, gen_random_uuid() as conversa, gen_random_uuid() as sessao
           from generate_series(1, $1::int) i`,
      [CONTATOS_DE_VOLUME],
    );
    await c.query(
      `insert into public.contacts (id, organization_id, display_name)
         select contato, $1, 'Contato 9179 ' || i from volume`,
      [ORG],
    );
    await c.query(
      `insert into public.conversations (id, organization_id, contact_id, channel_session_id, status, assignee_kind, assigned_to_user_id)
         select conversa, $1, contato, sessao, 'open',
                case when i % 3 = 0 then 'user' end, case when i % 3 = 0 then $2::uuid end
           from volume`,
      [ORG, OUTRO],
    );
    // Sem empate de `sent_at` dentro do contato (a ordem dos dois lados é a mesma).
    await c.query(
      `insert into public.messages (organization_id, conversation_id, channel_session_id, contact_id, type, direction, status, body, sent_via, sent_by_user_id, sent_at)
         select $1, v.conversa, v.sessao, v.contato,
                case when g % 7 = 0 then 'reaction' else 'text' end,
                case when g % 2 = 0 then 'outbound' else 'inbound' end,
                case when g % 2 = 1 then 'received' when g % 5 = 0 then 'failed' else 'delivered' end,
                'mensagem de ensaio',
                case when g % 2 = 1 then 'crm' when g % 6 = 0 then 'ai' when g % 10 = 0 then 'external_device' else 'crm' end,
                case when g % 2 = 0 and g % 6 <> 0 and g % 10 <> 0 then $2::uuid end,
                now() - make_interval(mins => (v.i * 3 + g * 17) % 100000)
           from volume v cross join generate_series(1, $3::int) g`,
      [ORG, ADMIN, MENSAGENS_POR_CONTATO],
    );
    await c.query(
      `insert into public.lead_checkpoints (organization_id, contact_id, objections, created_at)
         select $1, v.contato, jsonb_build_array('objeção de ensaio ' || s), now() - make_interval(days => 10 - s)
           from volume v cross join generate_series(1, 3) s
          where v.i % 2 = 0`,
      [ORG],
    );

    // ── as bordas ─────────────────────────────────────────────────────────────
    await c.query(
      `insert into public.contacts (id, organization_id, display_name) values
         ($1, $7, 'Contato 9179 reação'), ($2, $7, 'Contato 9179 retrato'), ($3, $7, 'Contato 9179 nada'),
         ($4, $7, 'Contato 9179 duas conversas'), ($5, $8, 'Contato 9179 B'), ($6, $7, 'Contato 9179 só falha')`,
      [C_REACAO_E_FALHA, C_SO_RETRATO, C_NADA, C_DUAS_CONVERSAS, C_DE_OUTRA_EMPRESA, C_SO_FALHA, ORG, ORG_B],
    );
    await c.query(
      `insert into public.conversations (id, organization_id, contact_id, channel_session_id, status, assignee_kind, assigned_to_user_id) values
         ('91799179-4444-4000-8000-000000000001', $1, $3, gen_random_uuid(), 'open', null, null),
         ('91799179-4444-4000-8000-000000000002', $1, $4, gen_random_uuid(), 'open', null, null),
         ('91799179-4444-4000-8000-000000000003', $1, $4, gen_random_uuid(), 'open', 'user', $6::uuid),
         ('91799179-4444-4000-8000-000000000004', $2, $5, gen_random_uuid(), 'open', null, null),
         ('91799179-4444-4000-8000-000000000006', $1, $7, gen_random_uuid(), 'open', null, null)`,
      [ORG, ORG_B, C_REACAO_E_FALHA, C_DUAS_CONVERSAS, C_DE_OUTRA_EMPRESA, OUTRO, C_SO_FALHA],
    );
    await c.query(
      `insert into public.messages (organization_id, conversation_id, channel_session_id, contact_id, type, direction, status, body, sent_via, sent_by_user_id, sent_at) values
         -- reação e falha mais novas que a fala da pessoa: a fala vence (9046).
         ($1, '91799179-4444-4000-8000-000000000001', gen_random_uuid(), $3, 'text', 'outbound', 'sent', 'a', 'crm', $6::uuid, now() - interval '3 hours'),
         ($1, '91799179-4444-4000-8000-000000000001', gen_random_uuid(), $3, 'text', 'outbound', 'failed', 'b', 'ai', null, now() - interval '2 hours'),
         ($1, '91799179-4444-4000-8000-000000000001', gen_random_uuid(), $3, 'reaction', 'outbound', 'sent', null, 'external_device', null, now() - interval '1 hour'),
         ($1, '91799179-4444-4000-8000-000000000001', gen_random_uuid(), $3, 'text', 'inbound', 'received', 'c', 'crm', null, now()),
         -- a mais nova está na conversa do OUTRO: o atendente fica com a da conversa sem dono.
         ($1, '91799179-4444-4000-8000-000000000002', gen_random_uuid(), $4, 'text', 'outbound', 'sent', 'd', 'ai', null, now() - interval '5 hours'),
         ($1, '91799179-4444-4000-8000-000000000003', gen_random_uuid(), $4, 'text', 'outbound', 'sent', 'e', 'crm', $7::uuid, now() - interval '4 hours'),
         -- a empresa B.
         ($2, '91799179-4444-4000-8000-000000000004', gen_random_uuid(), $5, 'text', 'outbound', 'sent', 'f', 'ai', null, now()),
         -- só falha: sem última saída.
         ($1, '91799179-4444-4000-8000-000000000006', gen_random_uuid(), $8, 'text', 'outbound', 'failed', 'g', 'ai', null, now())`,
      [ORG, ORG_B, C_REACAO_E_FALHA, C_DUAS_CONVERSAS, C_DE_OUTRA_EMPRESA, ADMIN, OUTRO, C_SO_FALHA],
    );
    await c.query(
      `insert into public.lead_checkpoints (organization_id, contact_id, objections, created_at) values
         ($1, $3, '["preço"]', now() - interval '2 hours'),
         ($1, $3, '["parcela"]', now() - interval '1 hour'),
         ($2, $4, '["segredo da B"]', now())`,
      [ORG, ORG_B, C_SO_RETRATO, C_DE_OUTRA_EMPRESA],
    );
    await c.query("set local session_replication_role = origin");
    await c.query("analyze public.contacts, public.conversations, public.messages, public.lead_checkpoints");

    // ── 1. equivalência ───────────────────────────────────────────────────────
    await c.query(funcaoDa9046("mia_teste_sinais_9046"));
    await c.query("grant execute on function public.mia_teste_sinais_9046(uuid, uuid[]) to authenticated");
    const { rows: amostra } = await c.query<{ contato: string }>(
      "select contato from volume order by md5(contato::text) limit $1",
      [LOTE * 2],
    );
    const bordas = [C_REACAO_E_FALHA, C_SO_RETRATO, C_NADA, C_DUAS_CONVERSAS, C_DE_OUTRA_EMPRESA, C_SO_FALHA];
    const pedido = [...amostra.map((r) => r.contato), ...bordas, C_REACAO_E_FALHA, null];
    for (const quem of ["dono", ADMIN, ATENDENTE]) {
      await comoQuem(c, quem);
      const nova = await c.query("select * from public.fn_mia_sinais_do_cartao($1, $2::uuid[])", [ORG, pedido]);
      const antiga = await c.query("select * from public.mia_teste_sinais_9046($1, $2::uuid[])", [ORG, pedido]);
      comparacoes.push({ quem, nova: normal(nova.rows), antiga: normal(antiga.rows) });
      if (quem !== "dono") {
        const borda = await c.query(
          "select * from public.fn_mia_sinais_do_cartao($1, $2::uuid[]) order by contact_id",
          [ORG, bordas],
        );
        if (quem === ADMIN) bordaComoAdmin = borda.rows;
        else bordaComoAtendente = borda.rows;
      }
    }

    // ── 2. o plano do corpo instalado, como admin, com plano genérico ─────────
    await c.query("reset role");
    const { rows: corpo } = await c.query<{ src: string }>(
      "select prosrc as src from pg_proc where oid = 'public.fn_mia_sinais_do_cartao(uuid, uuid[])'::regprocedure",
    );
    const consulta = corpo[0]!.src.replace(/\bp_org\b/g, "$1").replace(/\bp_contatos\b/g, "$2");
    await c.query(`prepare sinais_do_cartao(uuid, uuid[]) as ${consulta}`);
    await c.query("set local plan_cache_mode = force_generic_plan");
    const lote = amostra.slice(0, LOTE).map((r) => r.contato);
    await comoQuem(c, ADMIN);
    await plano(c, lote); // aquece o cache, para os dois lados lerem igual
    depois = await plano(c, lote);

    // ── 3. controle: sem o índice ─────────────────────────────────────────────
    await c.query("reset role");
    await c.query("savepoint sem_o_indice");
    await c.query(`drop index public.${INDICE}`);
    await comoQuem(c, ADMIN);
    await plano(c, lote);
    antes = await plano(c, lote);
    await c.query("reset role");
    await c.query("rollback to savepoint sem_o_indice");

    console.info("[MIA-461] sinais do cartão, sem e com o índice da 9179:\n" + JSON.stringify({ antes, depois }, null, 2));
  } finally {
    await c.query("rollback");
    await c.query("deallocate all"); // o `prepare` não volta com o rollback
    c.release();
  }
}, 180_000);

describe("fn_mia_sinais_do_cartao (9179) devolve o mesmo que a 9046", () => {
  it("⭐ as mesmas linhas, como dono, como admin e como atendente", () => {
    expect(comparacoes.map((x) => x.quem)).toEqual(["dono", ADMIN, ATENDENTE]);
    for (const { quem, nova, antiga } of comparacoes) {
      expect(antiga.length, `${quem}: o oráculo devolveu linhas`).toBeGreaterThan(LOTE);
      expect(nova, quem).toEqual(antiga);
    }
  });

  it("controle: o atendente vê menos que o admin (a regra de acesso está no caminho)", () => {
    const [, admin, atendente] = comparacoes;
    expect(atendente!.nova.length).toBeLessThan(admin!.nova.length);
  });

  it("as bordas: reação e falha fora, a conversa que o atendente não vê, só retrato, nada, outra empresa", () => {
    const resumo = (linhas: Linha[]) =>
      linhas.map((l) => [l.contact_id, l.objecoes ?? null, l.ultima_saida_via ?? null, l.ultima_saida_por ?? null]);
    expect(resumo(bordaComoAdmin)).toEqual([
      [C_REACAO_E_FALHA, null, "crm", ADMIN],
      [C_SO_RETRATO, ["parcela"], null, null],
      [C_DUAS_CONVERSAS, null, "crm", OUTRO],
    ]);
    expect(resumo(bordaComoAtendente)).toEqual([
      [C_REACAO_E_FALHA, null, "crm", ADMIN],
      [C_SO_RETRATO, ["parcela"], null, null],
      [C_DUAS_CONVERSAS, null, "ai", null],
    ]);
  });
});

describe("fn_mia_sinais_do_cartao (9179) lê messages pelo índice", () => {
  it("controle: sem o índice, o plano não o usa e lê muito mais blocos", () => {
    expect(antes.mensagens.some((l) => l.indice === INDICE)).toBe(false);
    expect(antes.blocos).toBeGreaterThan(depois.blocos * 3);
  });

  it("⭐ a última saída sai do índice novo, uma volta por contato, sem BitmapAnd", () => {
    const daFuncao = depois.mensagens.filter((l) => l.indice === INDICE);
    expect(daFuncao, JSON.stringify(depois.mensagens)).toHaveLength(1);
    expect(daFuncao[0]!.voltas).toBe(LOTE);
    expect(depois.bitmapAnd).toBe(false);
    expect(depois.mensagens.some((l) => l.tipo === "Seq Scan")).toBe(false);
  });
});

/**
 * AS RÉGUAS DA ENTRADA DO NÚMERO USAM UM ÍNDICE (MIA-822, migration 9185; dívida 36).
 *
 * A sonda da saúde dos canais roda a cada 5 min e, para cada número por QR,
 * lê as entradas dele três vezes:
 *
 * - a régua do atraso (`completarComAEntrada`, `lib/channels/entrada-atrasada.ts`):
 *   as entradas das últimas 48 h, da mais nova para a mais velha, até 200;
 * - a régua do silêncio (`medirSilencio`, `lib/channels/entrada-calada.ts`):
 *   a última entrada que não é histórico importado e, depois, as dos 14 dias
 *   antes dela, até 3000.
 *
 * Sem índice que case com `channel_session_id = $ and direction = 'inbound'
 * order by created_at desc`, o banco acha pelo `idx_messages_channel_session_id`
 * todas as mensagens do número (entrada e saída, de sempre), filtra e ordena
 * tudo para devolver a primeira. A 9185 cria `idx_mia_messages_entradas_do_numero`.
 *
 * Este arquivo cobra, numa transação que termina em `rollback`, no banco da CI
 * (nunca na produção), com dado fictício:
 *
 * 1. FORMA: as três leituras continuam sendo as que o índice serve (o número, a
 *    entrada, a ordem por `created_at` decrescente e um `limit`). Se mudarem,
 *    este teste fica vermelho e o índice tem de ser repensado.
 * 2. PLANO: na forma que o PostgREST monta (filtros como parâmetro, consulta
 *    preparada), as três leem `messages` só pelo índice novo, sem `Seq Scan` e
 *    sem o `idx_messages_channel_session_id`. A última entrada e as 48 h saem já
 *    na ordem, sem `Sort`. A janela de 14 dias pode sair por `Bitmap Index Scan`
 *    seguido de um `Sort` em memória: é o planejador achando mais barato ordenar
 *    as linhas da janela do que descer o índice, e vale desde que a janela de
 *    `created_at` esteja na condição do índice (lê só a janela, nunca o
 *    histórico). Isso com plano sob medida, no modo `auto` depois de
 *    seis execuções (o caminho do PostgREST, que prepara a consulta) e com o
 *    plano genérico forçado.
 * 3. MESMAS LINHAS: com e sem o índice, cada leitura devolve o mesmo (a lógica
 *    das réguas não muda).
 * 4. CONTROLE: sem o índice (tirado num savepoint), o plano volta ao
 *    `idx_messages_channel_session_id` com `Sort` e lê muito mais blocos.
 *
 * Por que a direção está na chave, e não num `where direction = 'inbound'` de
 * índice parcial (parecer do Arquiteto no #330, MIA-826): o filtro
 * `direction = $3` chega como parâmetro, e no plano genérico o banco não
 * consegue provar o predicado de um parcial. Se o `auto` passasse para o
 * genérico (o que depende das estatísticas do banco real, não das deste
 * ensaio), a leitura voltaria ao `idx_messages_channel_session_id` com `Sort`
 * sem aviso. Com a direção na chave, o genérico também usa o índice, e o item
 * 2 cobra isso.
 *
 * Roda só no CI e em `pnpm test:db`. Sem PII: números e textos sintéticos.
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

const ORG = "91859185-0000-4000-8000-00000000000a";
const ORG_B = "91859185-0000-4000-8000-00000000000b";
/** O número medido: um ano de conversa. */
const NUMERO = "91859185-2222-4000-8000-000000000001";

/** Volume: o bastante para o histórico do número pesar e o planejador ter o que escolher. */
const MENSAGENS_DO_NUMERO = 60_000;
const NUMEROS_VIZINHOS = 9;
const MENSAGENS_POR_VIZINHO = 6_000;

const INDICE = "idx_mia_messages_entradas_do_numero";
const INDICE_DO_NUMERO = "idx_messages_channel_session_id";

/** O mesmo filtro de `medirSilencio` (`.not("metadata", "cs", SEM_IMPORTADO)`). */
const SEM_IMPORTADO = JSON.stringify({ historico_importado: "true" });

const HORA_MS = 60 * 60 * 1000;

/**
 * As três leituras na forma que o PostgREST monta para o `select` do
 * supabase-js: cada filtro é um parâmetro, a ordem e o `limit` vão no texto.
 */
const LEITURAS = {
  ultima_entrada: `
    select m.created_at, m.metadata->>'historico_importado' as importado
      from public.messages m
     where m.organization_id = $1 and m.channel_session_id = $2 and m.direction = $3
       and not (m.metadata @> $4)
     order by m.created_at desc
     limit 1`,
  entradas_do_normal: `
    select m.created_at, m.metadata->>'historico_importado' as importado
      from public.messages m
     where m.organization_id = $1 and m.channel_session_id = $2 and m.direction = $3
       and not (m.metadata @> $4)
       and m.created_at >= $5 and m.created_at <= $6
     order by m.created_at desc
     limit 3000`,
  entradas_do_atraso: `
    select m.sent_at, m.created_at, m.metadata->>'historico_importado' as importado
      from public.messages m
     where m.organization_id = $1 and m.channel_session_id = $2 and m.direction = $3
       and m.created_at >= $4
     order by m.created_at desc
     limit 200`,
} as const;

type NomeDaLeitura = keyof typeof LEITURAS;
const NOMES = Object.keys(LEITURAS) as NomeDaLeitura[];

const MODOS = ["force_custom_plan", "auto", "force_generic_plan"] as const;
type Modo = (typeof MODOS)[number];

type No = {
  "Node Type": string;
  "Relation Name"?: string;
  "Index Name"?: string;
  "Index Cond"?: string;
  "Actual Rows"?: number;
  "Shared Hit Blocks"?: number;
  "Shared Read Blocks"?: number;
  Plans?: No[];
};

type Leitura = { tipo: string; indice: string | null; condicao: string | null };

type Plano = { blocos: number; mensagens: Leitura[]; sort: boolean; linhas: number; texto: string[] };

function nos(no: No, achados: No[] = []): No[] {
  achados.push(no);
  for (const filho of no.Plans ?? []) nos(filho, achados);
  return achados;
}

/**
 * O fonte das leituras de `messages` de um arquivo de lib/channels: do
 * `.from("messages")` até o `.limit(...)`.
 */
function leiturasDoFonte(arquivo: string): string[] {
  const fonte = readFileSync(join(process.cwd(), "lib", "channels", arquivo), "utf8");
  return [...fonte.matchAll(/\.from\("messages"\)[\s\S]*?\.limit\([^)]*\)/g)].map((m) => m[0]);
}

/** As colunas dos `.eq(...)` de uma leitura, em ordem. */
function igualdades(leitura: string): string[] {
  return [...leitura.matchAll(/\.eq\("([^"]+)",\s*([^)]+)\)/g)].map((m) => `${m[1]}=${m[2]!.trim()}`);
}

let definicao: string | null = null;
let parametros: Record<NomeDaLeitura, string[]>;
const comIndice: Partial<Record<`${Modo}:${NomeDaLeitura}`, Plano>> = {};
const semIndice: Partial<Record<NomeDaLeitura, Plano>> = {};
const linhasCom: Partial<Record<NomeDaLeitura, unknown[]>> = {};
const linhasSem: Partial<Record<NomeDaLeitura, unknown[]>> = {};

/** O plano do `execute`, em JSON (para cobrar) e em texto (para o log do PR). */
async function plano(c: pg.PoolClient, nome: NomeDaLeitura): Promise<Plano> {
  // EXPLAIN de EXECUTE não aceita parâmetro ligado: vão como literais (o plano
  // segue o `plan_cache_mode` da vez).
  const argumentos = parametros[nome].map((v) => c.escapeLiteral(v)).join(", ");
  const { rows } = await c.query(`explain (analyze, buffers, format json) execute ${nome}(${argumentos})`);
  const raiz = (rows[0] as { "QUERY PLAN": Array<{ Plan: No }> })["QUERY PLAN"][0]!.Plan;
  const { rows: texto } = await c.query<{ "QUERY PLAN": string }>(
    `explain (analyze, buffers, costs off, timing off, summary off) execute ${nome}(${argumentos})`,
  );
  return {
    blocos: (raiz["Shared Hit Blocks"] ?? 0) + (raiz["Shared Read Blocks"] ?? 0),
    // As leituras de `messages`: pela tabela ou por um índice dela (o Bitmap
    // Index Scan não traz o nome da tabela).
    mensagens: nos(raiz)
      .filter((n) => n["Relation Name"] === "messages" || (n["Index Name"] ?? "").includes("messages"))
      .map((n) => ({ tipo: n["Node Type"], indice: n["Index Name"] ?? null, condicao: n["Index Cond"] ?? null })),
    sort: nos(raiz).some((n) => n["Node Type"] === "Sort" || n["Node Type"] === "Incremental Sort"),
    linhas: raiz["Actual Rows"] ?? 0,
    texto: texto.map((r) => r["QUERY PLAN"]),
  };
}

async function executar(c: pg.PoolClient, nome: NomeDaLeitura): Promise<unknown[]> {
  const argumentos = parametros[nome].map((v) => c.escapeLiteral(v)).join(", ");
  return (await c.query(`execute ${nome}(${argumentos})`)).rows;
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
    await c.query(
      `insert into public.organizations (id, slug, legal_name, display_name) values
         ($1::uuid, 'mia-9185-a', 'MIA 9185 A', 'MIA 9185 A'), ($2::uuid, 'mia-9185-b', 'MIA 9185 B', 'MIA 9185 B')`,
      [ORG, ORG_B],
    );
    // O número medido: entrada e saída alternadas, uma a cada ~8 min, por um
    // ano. Uma em cada 50 entradas é histórico importado, inclusive as duas mais
    // novas (o filtro de `medirSilencio` tem de pular as duas).
    await c.query(
      `insert into public.messages (organization_id, conversation_id, channel_session_id, contact_id, type, direction, status, body, sent_via, metadata, sent_at, created_at)
         select $1, gen_random_uuid(), $2, gen_random_uuid(), 'text',
                case when g % 2 = 0 then 'outbound' else 'inbound' end,
                case when g % 2 = 0 then 'delivered' else 'received' end,
                'mensagem de ensaio', 'crm',
                case when g in (1, 3) or g % 100 = 51 then '{"historico_importado": "true"}'::jsonb else '{}'::jsonb end,
                now() - make_interval(secs => g * 500), now() - make_interval(secs => g * 500)
           from generate_series(1, $3::int) g`,
      [ORG, NUMERO, MENSAGENS_DO_NUMERO],
    );
    // Os vizinhos: outros números da mesma empresa e um da empresa B.
    await c.query(
      `insert into public.messages (organization_id, conversation_id, channel_session_id, contact_id, type, direction, status, body, sent_via, sent_at, created_at)
         select case when v = 0 then $2::uuid else $1::uuid end, gen_random_uuid(),
                ('91859185-2222-4000-8000-0000000001' || lpad(v::text, 2, '0'))::uuid, gen_random_uuid(), 'text',
                case when g % 2 = 0 then 'outbound' else 'inbound' end,
                case when g % 2 = 0 then 'delivered' else 'received' end,
                'mensagem de ensaio', 'crm',
                now() - make_interval(secs => g * 900 + v), now() - make_interval(secs => g * 900 + v)
           from generate_series(0, $3::int - 1) v cross join generate_series(1, $4::int) g`,
      [ORG, ORG_B, NUMEROS_VIZINHOS, MENSAGENS_POR_VIZINHO],
    );
    await c.query("set local session_replication_role = origin");
    await c.query("analyze public.messages");

    // ── os parâmetros, contados do relógio do banco (como as réguas, do agora) ─
    const { rows: relogio } = await c.query<{ agora: Date }>("select now() as agora");
    const agoraMs = relogio[0]!.agora.getTime();
    const { rows: ultima } = await c.query<{ created_at: Date }>(
      `select created_at from public.messages
        where organization_id = $1 and channel_session_id = $2 and direction = 'inbound'
          and not (metadata @> $3::jsonb)
        order by created_at desc limit 1`,
      [ORG, NUMERO, SEM_IMPORTADO],
    );
    const ultimaMs = ultima[0]!.created_at.getTime();
    const base = [ORG, NUMERO, "inbound"];
    parametros = {
      ultima_entrada: [...base, SEM_IMPORTADO],
      entradas_do_normal: [
        ...base,
        SEM_IMPORTADO,
        new Date(ultimaMs - 14 * 24 * HORA_MS).toISOString(),
        new Date(ultimaMs).toISOString(),
      ],
      entradas_do_atraso: [...base, new Date(agoraMs - 48 * HORA_MS).toISOString()],
    };

    for (const nome of NOMES) await c.query(`prepare ${nome} as ${LEITURAS[nome]}`);

    // ── com o índice: sob medida, auto depois de seis execuções, e o genérico ─
    for (const modo of MODOS) {
      await c.query(`set local plan_cache_mode = ${modo}`);
      for (const nome of NOMES) {
        // Aquece o cache (os dois lados leem igual) e, no `auto`, passa das cinco
        // execuções depois das quais o banco passa a considerar o plano genérico.
        for (let i = 0; i < 6; i += 1) linhasCom[nome] = await executar(c, nome);
        comIndice[`${modo}:${nome}`] = await plano(c, nome);
      }
    }
    // ── controle: sem o índice ───────────────────────────────────────────────
    await c.query("set local plan_cache_mode = force_custom_plan");
    await c.query("savepoint sem_o_indice");
    await c.query(`drop index public.${INDICE}`);
    for (const nome of NOMES) {
      linhasSem[nome] = await executar(c, nome);
      semIndice[nome] = await plano(c, nome);
    }
    await c.query("rollback to savepoint sem_o_indice");

    const log = NOMES.map(
      (nome) =>
        `── ${nome}\n· sem o índice (sob medida):\n${semIndice[nome]!.texto.join("\n")}\n` +
        `· com o índice (sob medida):\n${comIndice[`force_custom_plan:${nome}`]!.texto.join("\n")}\n` +
        `· com o índice (auto, 7ª execução):\n${comIndice[`auto:${nome}`]!.texto.join("\n")}\n` +
        `· com o índice (genérico forçado):\n${comIndice[`force_generic_plan:${nome}`]!.texto.join("\n")}`,
    ).join("\n\n");
    console.info(`[MIA-822] as leituras das réguas da entrada, sem e com o índice da 9185:\n${log}`);
  } finally {
    await c.query("rollback");
    await c.query("deallocate all"); // o `prepare` não volta com o rollback
    c.release();
  }
}, 180_000);

describe("as leituras das réguas da entrada são as que a 9185 serve", () => {
  const FORMA = [
    '.eq("organization_id", sessao.organization_id)',
    '.eq("channel_session_id", sessao.id)',
    '.eq("direction", "inbound")',
  ].map((e) => e.replace(/^\.eq\("([^"]+)",\s*(.+)\)$/, "$1=$2"));

  it("⭐ medirSilencio: a última entrada e as dos 14 dias, pelo número e pela entrada, da mais nova para a mais velha", () => {
    const leituras = leiturasDoFonte("entrada-calada.ts");
    expect(leituras, "entrada-calada.ts mudou as leituras de messages: confira o idx_mia_messages_entradas_do_numero (9185)").toHaveLength(2);
    for (const leitura of leituras) {
      expect(igualdades(leitura)).toEqual(FORMA);
      expect(leitura).toContain('.order("created_at", { ascending: false })');
      expect(leitura).toContain('.not("metadata", "cs", SEM_IMPORTADO)');
    }
    expect(leituras[0]).not.toContain(".gte(");
    expect(leituras[0]).toMatch(/\.limit\(1\)$/);
    expect(leituras[1]).toContain('.gte("created_at"');
    expect(leituras[1]).toContain('.lte("created_at"');
  });

  it("⭐ completarComAEntrada: as entradas das últimas 48 h, pelo número e pela entrada, da mais nova para a mais velha", () => {
    const leituras = leiturasDoFonte("entrada-atrasada.ts");
    expect(leituras, "entrada-atrasada.ts mudou as leituras de messages: confira o idx_mia_messages_entradas_do_numero (9185)").toHaveLength(1);
    expect(igualdades(leituras[0]!)).toEqual(FORMA);
    expect(leituras[0]).toContain('.gte("created_at", desde)');
    expect(leituras[0]).toContain('.order("created_at", { ascending: false })');
  });
});

describe("as réguas da entrada (9185) leem messages pelo índice", () => {
  it("o índice existe: (channel_session_id, direction, created_at desc), sem where", () => {
    expect(definicao, `${INDICE} não existe no banco`).not.toBeNull();
    expect(definicao).toMatch(/USING btree \(channel_session_id, direction, created_at DESC\)$/);
  });

  it("⭐ as três leituras, sob medida, no auto e no genérico: só pelo índice novo, sem Seq Scan, e sem Sort fora da janela de 14 dias", () => {
    expect(Object.keys(comIndice)).toHaveLength(MODOS.length * NOMES.length);
    for (const [caso, p] of Object.entries(comIndice)) {
      const onde = `${caso}: ${JSON.stringify(p.mensagens)}\n${p.texto.join("\n")}`;
      const pelosIndices = p.mensagens.filter((l) => l.indice !== null);
      expect(pelosIndices.length, onde).toBeGreaterThan(0);
      expect(pelosIndices.every((l) => l.indice === INDICE), onde).toBe(true);
      expect(p.mensagens.some((l) => l.tipo === "Seq Scan"), onde).toBe(false);
      if (caso.endsWith(":entradas_do_normal")) {
        // O Sort só é aceito se o índice já entregou só a janela de created_at.
        if (p.sort) expect(pelosIndices.every((l) => (l.condicao ?? "").includes("created_at >=")), onde).toBe(true);
      } else {
        expect(p.sort, onde).toBe(false);
      }
    }
  });

  it("as mesmas linhas com e sem o índice, e o filtro do importado pula as duas entradas mais novas", () => {
    for (const nome of NOMES) {
      expect(linhasCom[nome]!.length, nome).toBeGreaterThan(0);
      expect(linhasCom[nome], nome).toEqual(linhasSem[nome]);
    }
    expect(linhasCom.ultima_entrada).toHaveLength(1);
    expect((linhasCom.ultima_entrada![0] as { importado: string | null }).importado).toBeNull();
    // 48 h com uma entrada a cada ~16 min: abaixo do teto de 200.
    expect(linhasCom.entradas_do_atraso!.length).toBeLessThan(200);
  });

  it("controle: sem o índice, o número inteiro sai do idx_messages_channel_session_id, com Sort, e muito mais blocos", () => {
    for (const nome of NOMES) {
      const sem = semIndice[nome]!;
      const com = comIndice[`force_custom_plan:${nome}`]!;
      const onde = `${nome}: ${JSON.stringify(sem.mensagens)}\n${sem.texto.join("\n")}`;
      expect(sem.mensagens.some((l) => l.indice === INDICE), onde).toBe(false);
      expect(sem.mensagens.some((l) => l.indice === INDICE_DO_NUMERO || l.tipo === "Seq Scan"), onde).toBe(true);
      expect(sem.sort, onde).toBe(true);
      expect(sem.blocos, onde).toBeGreaterThan(com.blocos * 10);
    }
  });
});

/**
 * FORK MIA (MIA-894) · O LOCK PERDIDO POR UM COMANDO QUE NÃO MUDA NADA NÃO CONTA
 * COMO ERRO (easypanel/bootstrap.sh, modo update, `descontar_sem_mudanca`).
 *
 * Na .132, os dois `alter table public.conversations add column if not exists`
 * da 0222 (baseline.sql) perderam o lock nas 3 passadas e viraram `erros` 2, com
 * as colunas já no banco: o Postgres pede o lock exclusivo ANTES de olhar o
 * `if not exists`. Agora, depois de cada passada, o erro de disputa de lock de
 * um `add column if not exists` (todo subcomando) ou de um `create index if not
 * exists` sai da conta quando o alvo estava no catálogo antes da passada (a
 * foto) e continua depois (a consulta por variável do psql). Fecha por padrão:
 * o que ele não reconhece continua contando.
 *
 * Roda o `bootstrap.sh` DE VERDADE, com o `psql` trocado por um dublê (o molde
 * de tests/unit/bootstrap-reaplica-no-deadlock.test.ts). O dublê responde à
 * foto com `antes` e à consulta de cada alvo com `depois`. Os casos 1 a 7 são os
 * da seção 6 do desenho da MIA-894; a prova com Postgres de verdade é a etapa
 * 3b caso 3 do scripts/ensaio-de-banco.sh.
 */
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, describe, expect, it } from "vitest";

const RAIZ = join(__dirname, "..", "..");

function temSh(): boolean {
  try {
    execFileSync("sh", ["-c", "exit 0"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

/** Caminho que o `sh` entende (no Windows, o do Git Bash usa barra normal). */
const paraSh = (p: string) => p.replace(/\\/g, "/");

const TRABALHO = mkdtempSync(join(tmpdir(), "bootstrap-sem-mudanca-"));
afterAll(() => rmSync(TRABALHO, { recursive: true, force: true }));

/** O cabeçalho do `baseline.sql` do upstream (o `SET lock_timeout = 0;` na linha 5). */
const CABECALHO = ["", "", "", "SET statement_timeout = 0;", "SET lock_timeout = 0;", "select 1;", ""].join("\n");

/**
 * Os dois comandos da .132, com a linha e o texto tirados do próprio
 * baseline.sql (a fusão desloca os números; o texto é o que o psql recorta).
 */
const BASELINE = readFileSync(join(RAIZ, "supabase", "baseline.sql"), "utf8").split("\n");
function comandoDoBaseline(inicio: string): { linha: number; texto: string } {
  const i = BASELINE.findIndex((l) => l.startsWith(inicio));
  expect(i, `baseline.sql: ${inicio}`).toBeGreaterThanOrEqual(0);
  return { linha: i + 1, texto: BASELINE[i] ?? "" };
}
const REVISION = comandoDoBaseline("alter table public.conversations add column if not exists service_revision ");
const CLOSED_AT = comandoDoBaseline("alter table public.conversations add column if not exists service_closed_at ");

const LOCK = "canceling statement due to lock timeout";
/** O que o `psql -b` escreve: o erro e, logo depois, o comando inteiro. `@UP@` é a cópia do baseline.sql. */
const erro = (linha: number, comando: string, mensagem = LOCK, arquivo = "@UP@") =>
  [`psql:${arquivo}:${linha}: ERROR:  ${mensagem}`, `psql:${arquivo}:${linha}: STATEMENT:  ${comando.split("\n")[0]}`, ...comando.split("\n").slice(1)].join("\n");
const ERRO_REVISION = erro(REVISION.linha, REVISION.texto);
const ERRO_CLOSED_AT = erro(CLOSED_AT.linha, CLOSED_AT.texto);

const COLUNA_REVISION = "c|public.conversations|service_revision";
const AS_DUAS_COLUNAS = [COLUNA_REVISION, "c|public.conversations|service_closed_at"];

type Catalogo = {
  /** O que a foto de antes de cada passada devolve (`null`: a foto não responde). */
  antes?: string[] | null;
  /** O que a consulta de cada alvo acha depois da passada (`null`: o catálogo não responde). */
  depois?: string[] | null;
};

/**
 * `passadas[i]` é o stderr do psql na i-ésima aplicação de arquivo (1 =
 * baseline.sql e 2 = baseline-mia.sql da 1ª passada, 3 e 4 da 2ª, 5 e 6 da 3ª).
 */
function rodar(caso: string, passadas: Record<number, string>, catalogo: Catalogo = {}) {
  const dir = join(TRABALHO, caso);
  const caminhos = (t: string) => t.replace(/@UP@/g, `${paraSh(dir)}/deskcomm/baseline.sql`).replace(/@MIA@/g, `${paraSh(dir)}/baseline-mia.sql`);
  const bin = join(dir, "bin");
  const roteiro = join(dir, "roteiro");
  mkdirSync(bin, { recursive: true });
  mkdirSync(roteiro, { recursive: true });
  for (const [n, e] of Object.entries(passadas)) writeFileSync(join(roteiro, `erro.${n}`), `${caminhos(e)}\n`);
  const { antes = [], depois = [] } = catalogo;
  if (antes !== null) writeFileSync(join(roteiro, "antes"), [...antes, "fim|ok", ""].join("\n"));
  if (depois !== null) writeFileSync(join(roteiro, "depois"), [...depois, ""].join("\n"));
  writeFileSync(join(dir, "baseline.sql"), CABECALHO);
  writeFileSync(join(dir, "baseline-mia.sql"), "select 1;\n");
  const original = readFileSync(join(RAIZ, "easypanel", "bootstrap.sh"), "utf8");
  const copia = original.replace(/\/(deskcomm|tmp)\//g, `${paraSh(dir)}/`);
  expect(copia, "o bootstrap mudou de forma: a cópia ainda aponta para /deskcomm").not.toMatch(/(?<![\w.-])\/deskcomm\//);
  writeFileSync(join(dir, "bootstrap.sh"), copia);
  const dubleDoPsql = [
    "#!/bin/sh",
    'printf "%s\\n" "$*" >> "$PSQL_LOG"',
    "proximo() {",
    '  n=$(( $(cat "$ROTEIRO/$1" 2>/dev/null || echo 0) + 1 ))',
    '  printf "%s" "$n" > "$ROTEIRO/$1"',
    "}",
    'case " $* " in',
    '  *" -f "*baseline*)',
    "    proximo n",
    '    [ -f "$ROTEIRO/erro.$n" ] && cat "$ROTEIRO/erro.$n" >&2',
    "    exit 0 ;;",
    // A consulta de um alvo: `-v nome=X -v tabela=Y -f -`, o SQL pela entrada.
    '  *" nome="*" -f - "*)',
    '    entrada="$(cat)"',
    '    printf "%s\\n" "$entrada" >> "$PSQL_LOG"',
    "    proximo nc",
    '    [ -f "$ROTEIRO/depois" ] || exit 0',
    '    nome=""; tabela=""',
    '    for a in "$@"; do case "$a" in nome=*) nome="${a#nome=}" ;; tabela=*) tabela="${a#tabela=}" ;; esac; done',
    '    case "$entrada" in *pg_attribute*) tipo=c ;; *) tipo=i ;; esac',
    '    if grep -qxF "$tipo|$tabela|$nome" "$ROTEIRO/depois"; then echo 1; else echo 0; fi',
    "    exit 0 ;;",
    '  *" n="*) printf "%s" "$*" > "$ROTEIRO/carimbo"; cat > /dev/null; exit 0 ;;',
    '  *"deadlock_timeout"*) echo 250; exit 0 ;;',
    '  *"information_schema.tables"*) echo 120; exit 0 ;;',
    '  *"select 1"*) echo 1; exit 0 ;;',
    "esac",
    'entrada="$(cat)"',
    // A foto: o SQL pela entrada, sem `-f`.
    'case "$entrada" in',
    "  *attisdropped*\"'fim|ok'\"*)",
    "    proximo nf",
    '    [ -f "$ROTEIRO/antes" ] && cat "$ROTEIRO/antes"',
    "    exit 0 ;;",
    "esac",
    "exit 0",
    "",
  ].join("\n");
  writeFileSync(join(bin, "psql"), dubleDoPsql);
  chmodSync(join(bin, "psql"), 0o755);
  const log = join(dir, "psql.log");
  const env = {
    ...process.env,
    PATH: `${bin}${process.platform === "win32" ? ";" : ":"}${process.env.PATH ?? ""}`,
    PSQL_LOG: paraSh(log),
    ROTEIRO: paraSh(roteiro),
    BASELINE_ESPERA_S: "0",
    NEXT_PUBLIC_SUPABASE_URL: "https://exemplo.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY: "chave-de-teste",
    SUPABASE_DB_URL: "postgresql://postgres:x@db.exemplo:5432/postgres",
    NUVEMSHOP_OAUTH_ENCRYPTION_KEY: "chave-de-teste",
    OWNER_EMAIL: "",
    OWNER_PASSWORD: "",
    CPF_ENCRYPTION_KEY: "",
  };
  const tela = execFileSync("sh", [paraSh(join(dir, "bootstrap.sh"))], { env, encoding: "utf8" });
  const chamadas = readFileSync(log, "utf8").split("\n");
  const carimbo = existsSync(join(roteiro, "carimbo")) ? readFileSync(join(roteiro, "carimbo"), "utf8") : "";
  const ler = (nome: string) => (existsSync(join(roteiro, nome)) ? Number(readFileSync(join(roteiro, nome), "utf8")) : 0);
  return {
    tela,
    chamadas,
    caminhos,
    passadas: ler("n") / 2,
    consultasAoCatalogo: ler("nc"),
    fotos: ler("nf"),
    semMudanca: tela.split("\n").filter((l) => l.startsWith("[bootstrap] sem mudança: ")),
    gravado: carimbo.match(/ n=(\d+)/)?.[1] ?? null,
    amostra: carimbo.match(/ amostra=([\s\S]*)$/)?.[1] ?? null,
  };
}

describe.skipIf(!temSh())("o lock perdido por um comando que não muda nada não conta como erro", () => {
  it("⭐ 1. o caso da .132: as duas colunas da 0222 perdem o lock e já estão no banco; uma passada, contador 0 e duas linhas \"sem mudança\"", () => {
    const erros = `${ERRO_REVISION}\n${ERRO_CLOSED_AT}`;
    const r = rodar("caso-da-132", { 1: erros, 3: erros, 5: erros }, { antes: AS_DUAS_COLUNAS, depois: AS_DUAS_COLUNAS });
    // Na `main` de antes (5d386ba985): 3 passadas e contador 2.
    expect({ passadas: r.passadas, contador: r.gravado }, "nenhuma passada a mais por elas, e nada contado").toEqual({ passadas: 1, contador: "0" });
    expect(r.semMudanca).toEqual([
      `[bootstrap] sem mudança: public.conversations.service_revision já existia; o comando em baseline.sql:${REVISION.linha} perdeu o lock e não conta`,
      `[bootstrap] sem mudança: public.conversations.service_closed_at já existia; o comando em baseline.sql:${CLOSED_AT.linha} perdeu o lock e não conta`,
    ]);
    // A passada limpa continua dizendo "sem erro" (a 3b do ensaio procura esse texto).
    expect(r.tela).toContain("passada 1 de 3: sem erro");
    expect(r.tela).toContain("schema atualizado");
    expect(r.fotos, "a foto é tirada antes da passada").toBe(1);
    // A consulta vai por variável do psql, com o nome e a tabela do comando.
    expect(r.chamadas.some((l) => l.includes("-v nome=service_revision -v tabela=public.conversations -f -"))).toBe(true);
    expect(r.chamadas.some((l) => l.includes("from pg_catalog.pg_attribute where attrelid = to_regclass(:'tabela') and attname = :'nome'"))).toBe(true);
  });

  it("2. a coluna não está no banco: conta, e a passada se repete", () => {
    const r = rodar("coluna-falta", { 1: ERRO_CLOSED_AT, 3: ERRO_CLOSED_AT, 5: ERRO_CLOSED_AT }, { antes: [COLUNA_REVISION], depois: [COLUNA_REVISION] });
    expect(r.passadas).toBe(3);
    expect(r.gravado).toBe("1");
    expect(r.semMudanca).toEqual([]);
    expect(r.tela).toContain("passada 1 de 3: 1 comando(s) perderam a disputa");
    expect(r.tela).toContain(`o lock perdido em baseline.sql:${CLOSED_AT.linha} conta: public.conversations.service_closed_at não está no banco`);
    expect(r.amostra).toContain(LOCK);
  });

  it("3. `add column if not exists a int, drop column b`: conta, mesmo com `a` no banco", () => {
    const e = erro(30, "alter table public.conversations add column if not exists a int, drop column b;");
    const a = ["c|public.conversations|a"];
    const r = rodar("add-e-drop", { 1: e, 3: e, 5: e }, { antes: a, depois: a });
    expect(r.passadas).toBe(3);
    expect(r.gravado).toBe("1");
    expect(r.consultasAoCatalogo, "a forma não é a de um comando que só soma").toBe(0);
    expect(r.semMudanca).toEqual([]);
  });

  it("3b. dois subcomandos `add column if not exists`, os dois no banco: não conta, numa linha só", () => {
    const e = erro(31, "alter table public.conversations\n  add column if not exists a int,\n  add column if not exists b numeric(10, 2) default 'x, y';");
    const ab = ["c|public.conversations|a", "c|public.conversations|b"];
    const r = rodar("dois-adds", { 1: e, 3: e, 5: e }, { antes: ab, depois: ab });
    expect(r.passadas).toBe(1);
    expect(r.gravado).toBe("0");
    expect(r.semMudanca).toEqual(["[bootstrap] sem mudança: public.conversations.a, public.conversations.b já existiam; o comando em baseline.sql:31 perdeu o lock e não conta"]);
  });

  it("4. `create index if not exists` com o índice naquela tabela: não conta; mesmo nome em outra tabela: conta", () => {
    const e = erro(40, "create index if not exists conversations_service_idx on public.conversations using btree (service_revision);");
    const naTabela = ["i|public.conversations|conversations_service_idx"];
    const r = rodar("indice-na-tabela", { 1: e, 3: e, 5: e }, { antes: naTabela, depois: naTabela });
    expect(r.passadas).toBe(1);
    expect(r.gravado).toBe("0");
    expect(r.semMudanca).toEqual(["[bootstrap] sem mudança: o índice conversations_service_idx em public.conversations já existia; o comando em baseline.sql:40 perdeu o lock e não conta"]);
    expect(r.chamadas.some((l) => l.includes("from pg_catalog.pg_index i join pg_catalog.pg_class ix on ix.oid = i.indexrelid where i.indrelid = to_regclass(:'tabela')"))).toBe(true);

    const emOutra = ["i|public.messages|conversations_service_idx"];
    const o = rodar("indice-em-outra-tabela", { 1: e, 3: e, 5: e }, { antes: emOutra, depois: emOutra });
    expect(o.passadas).toBe(3);
    expect(o.gravado).toBe("1");
    expect(o.semMudanca).toEqual([]);
  });

  it("5. o catálogo não responde: conta", () => {
    const r = rodar("catalogo-mudo", { 1: ERRO_REVISION, 3: ERRO_REVISION, 5: ERRO_REVISION }, { antes: AS_DUAS_COLUNAS, depois: null });
    expect(r.passadas).toBe(3);
    expect(r.gravado).toBe("1");
    expect(r.semMudanca).toEqual([]);
    expect(r.tela).toContain("conta: não li o catálogo para public.conversations.service_revision");
  });

  it("5b. a foto de antes da passada não responde: conta, mesmo com a coluna no banco depois", () => {
    const r = rodar("foto-muda", { 1: ERRO_REVISION, 3: ERRO_REVISION, 5: ERRO_REVISION }, { antes: null, depois: AS_DUAS_COLUNAS });
    expect(r.passadas).toBe(3);
    expect(r.gravado).toBe("1");
    expect(r.tela).toContain("conta: não tirei a foto do catálogo antes da passada");
  });

  it("5c. a coluna não estava antes da passada e está depois (outro comando a criou): conta", () => {
    const r = rodar("criada-na-passada", { 1: ERRO_REVISION, 3: ERRO_REVISION, 5: ERRO_REVISION }, { antes: [], depois: AS_DUAS_COLUNAS });
    expect(r.passadas).toBe(3);
    expect(r.gravado).toBe("1");
    expect(r.tela).toContain("conta: public.conversations.service_revision não estava no banco antes da passada");
  });

  it("6. erro que não é de lock no mesmo comando (`type ... does not exist`): conta, sem perguntar ao catálogo", () => {
    const e = erro(REVISION.linha, REVISION.texto, 'type "bigint_de_teste" does not exist');
    const r = rodar("nao-e-lock", { 1: e }, { antes: AS_DUAS_COLUNAS, depois: AS_DUAS_COLUNAS });
    expect(r.passadas, "não é disputa: repetir não cura").toBe(1);
    expect(r.gravado).toBe("1");
    expect(r.consultasAoCatalogo).toBe(0);
    expect(r.semMudanca).toEqual([]);
  });

  it("⭐ 7. mistura: um \"sem mudança\" e uma política que perdeu; a passada se repete pela política, e o \"sem mudança\" não volta para a conta", () => {
    const politica = erro(50, "drop policy if exists conversations_select on public.conversations;");
    const r = rodar("mistura", { 1: `${ERRO_REVISION}\n${politica}`, 3: ERRO_REVISION }, { antes: AS_DUAS_COLUNAS, depois: AS_DUAS_COLUNAS });
    expect(r.tela, "só a política conta na 1ª").toContain("passada 1 de 3: 1 comando(s) perderam a disputa");
    expect(r.passadas).toBe(2);
    expect(r.tela).toContain("passada 2 de 3: sem erro");
    expect(r.semMudanca).toHaveLength(2);
    expect(r.gravado).toBe("0");
    expect(r.fotos, "uma foto por passada").toBe(2);
  });

  it("7b. a política perde nas 3 passadas: o contador é só dela", () => {
    const politica = erro(50, "drop policy if exists conversations_select on public.conversations;");
    const ambos = `${ERRO_REVISION}\n${politica}`;
    const r = rodar("mistura-ate-o-fim", { 1: ambos, 3: ambos, 5: ambos }, { antes: AS_DUAS_COLUNAS, depois: AS_DUAS_COLUNAS });
    expect(r.passadas).toBe(3);
    expect(r.gravado).toBe("1");
    expect(r.amostra).toBe(r.caminhos(`psql:@UP@:50: ERROR:  ${LOCK}`));
  });

  it("8. fecha por padrão: aspas duplas, `$`, comentário ou tabela sem schema que também existe fora do public contam", () => {
    const naoLidos = [
      'alter table public."conversations" add column if not exists service_revision bigint;',
      "alter table public.conversations add column if not exists service_revision bigint default $x$1$x$::bigint;",
      "alter table public.conversations add column if not exists service_revision bigint; -- nada",
    ];
    naoLidos.forEach((comando, i) => {
      const e = erro(60, comando);
      const r = rodar(`nao-lido-${i}`, { 1: e, 3: e, 5: e }, { antes: AS_DUAS_COLUNAS, depois: AS_DUAS_COLUNAS });
      expect(r.gravado, comando).toBe("1");
      expect(r.consultasAoCatalogo, comando).toBe(0);
    });

    const semSchema = erro(61, "alter table conversations add column if not exists service_revision bigint;");
    const soNoPublic = rodar("sem-schema-so-no-public", { 1: semSchema }, { antes: AS_DUAS_COLUNAS, depois: AS_DUAS_COLUNAS });
    expect(soNoPublic.gravado).toBe("0");
    expect(soNoPublic.semMudanca).toEqual(["[bootstrap] sem mudança: public.conversations.service_revision já existia; o comando em baseline.sql:61 perdeu o lock e não conta"]);
    const ambigua = rodar("sem-schema-ambigua", { 1: semSchema, 3: semSchema, 5: semSchema }, { antes: [...AS_DUAS_COLUNAS, "c|private.conversations|id"], depois: AS_DUAS_COLUNAS });
    expect(ambigua.gravado).toBe("1");
    expect(ambigua.tela).toContain("conta: conversations sem schema existe fora do public");
  });

  it("9. o lock perdido no baseline-mia.sql também é lido (outro arquivo, a mesma regra)", () => {
    const e = erro(70, "alter table public.conversations add column if not exists service_revision bigint;", LOCK, "@MIA@");
    const r = rodar("no-da-mia", { 2: e, 4: e, 6: e }, { antes: AS_DUAS_COLUNAS, depois: AS_DUAS_COLUNAS });
    expect(r.passadas).toBe(1);
    expect(r.gravado).toBe("0");
    expect(r.semMudanca).toEqual(["[bootstrap] sem mudança: public.conversations.service_revision já existia; o comando em baseline-mia.sql:70 perdeu o lock e não conta"]);
  });
});

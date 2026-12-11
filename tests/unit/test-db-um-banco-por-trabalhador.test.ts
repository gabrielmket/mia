// @vitest-environment node
/**
 * O `test:db` roda arquivos em paralelo só com UM Postgres por trabalhador (MIA-399).
 *
 * Os invariantes supõem que ninguém mais mexe no cluster enquanto eles rodam
 * (`fileParallelism: false` citado em dezenas de arquivos: papéis, ACL, contagens
 * globais, o ponteiro do playbook). O paralelo da MIA-399 mantém isso dando a cada
 * trabalhador do vitest o seu container. Os erros que esta cerca fecha são todos
 * silenciosos, e o sintoma seria teste instável, não vermelho com motivo:
 *  1. dois trabalhadores no mesmo container (lista torta, ou `maxWorkers` maior que
 *     o número de containers);
 *  2. o setupFile trocar o container e esquecer a porta, ou o contrário (metade dos
 *     invariantes fala por `docker exec`, metade por TCP);
 *  3. o script subir N containers e preparar só o primeiro, ou não derrubar todos;
 *  4. a config ligar o paralelo sem o script ter subido os containers.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { bancoDoTrabalhador } from "../db/banco-do-trabalhador";
import { paralelismoDosInvariantes } from "../../vitest.fatias";

const RAIZ = path.resolve(__dirname, "../..");
const ler = (arquivo: string) => readFileSync(path.join(RAIZ, arquivo), "utf8");
const semComentario = (texto: string) =>
  texto
    .split("\n")
    .filter((l) => !/^\s*(#|\/\/|\*|\/\*\*)/.test(l))
    .join("\n");

describe("bancoDoTrabalhador: cada trabalhador do vitest fica com o seu container", () => {
  const tres = { TEST_DB_CONTAINERS: "db-1 db-1-2 db-1-3", TEST_DB_PORTS: "5001 5002 5003" };

  it("sem lista, ou com uma entrada só, não troca nada (a suíte em série de sempre)", () => {
    expect(bancoDoTrabalhador({})).toBeNull();
    expect(bancoDoTrabalhador({ TEST_DB_CONTAINERS: "db-1", TEST_DB_PORTS: "5001", VITEST_POOL_ID: "1" })).toBeNull();
    expect(bancoDoTrabalhador({ TEST_DB_CONTAINERS: "", TEST_DB_PORTS: "" })).toBeNull();
  });

  it("o trabalhador N recebe o N-ésimo container E a N-ésima porta, juntos", () => {
    expect(bancoDoTrabalhador({ ...tres, VITEST_POOL_ID: "1" })).toEqual({ container: "db-1", porta: "5001" });
    expect(bancoDoTrabalhador({ ...tres, VITEST_POOL_ID: "2" })).toEqual({ container: "db-1-2", porta: "5002" });
    expect(bancoDoTrabalhador({ ...tres, VITEST_POOL_ID: "3" })).toEqual({ container: "db-1-3", porta: "5003" });
  });

  it("trabalhadores diferentes nunca dividem container", () => {
    const usados = ["1", "2", "3"].map((id) => bancoDoTrabalhador({ ...tres, VITEST_POOL_ID: id })?.container);
    expect(new Set(usados).size).toBe(3);
  });

  it("recusa trabalhador fora da lista em vez de dar a volta (dois no mesmo banco)", () => {
    expect(() => bancoDoTrabalhador({ ...tres, VITEST_POOL_ID: "4" })).toThrow(/fora de 1\.\.3/);
    expect(() => bancoDoTrabalhador({ ...tres, VITEST_POOL_ID: "0" })).toThrow(/fora de 1\.\.3/);
    expect(() => bancoDoTrabalhador({ ...tres })).toThrow(/ausente/);
  });

  it("recusa listas de tamanhos diferentes", () => {
    expect(() =>
      bancoDoTrabalhador({ TEST_DB_CONTAINERS: "a b c", TEST_DB_PORTS: "1 2", VITEST_POOL_ID: "1" }),
    ).toThrow(/3 nomes .* 2 portas/);
  });
});

describe("paralelismoDosInvariantes: o maxWorkers é o número de containers", () => {
  it("sem a variável: um arquivo por vez", () => {
    expect(paralelismoDosInvariantes(undefined)).toEqual({ fileParallelism: false, maxWorkers: 1 });
    expect(paralelismoDosInvariantes("")).toEqual({ fileParallelism: false, maxWorkers: 1 });
    expect(paralelismoDosInvariantes("1")).toEqual({ fileParallelism: false, maxWorkers: 1 });
  });

  it("com N: N arquivos ao mesmo tempo", () => {
    expect(paralelismoDosInvariantes("3")).toEqual({ fileParallelism: true, maxWorkers: 3 });
    expect(paralelismoDosInvariantes("8")).toEqual({ fileParallelism: true, maxWorkers: 8 });
  });

  it("recusa o que o script também recusa (1 a 8)", () => {
    for (const ruim of ["0", "9", "-1", "2.5", "tres"]) {
      expect(() => paralelismoDosInvariantes(ruim), ruim).toThrow(/1 a 8/);
    }
    expect(ler("scripts/test-db.sh")).toMatch(/^\s+\[1-8\]\) ;;$/m);
  });
});

describe("as três pontas estão ligadas: script, setupFile e config", () => {
  const script = semComentario(ler("scripts/test-db.sh"));

  it("o script sobe um container por trabalhador, prepara TODOS e derruba todos", () => {
    expect(script).toMatch(/^TRABALHADORES="\$\{TEST_DB_TRABALHADORES:-1\}"$/m);
    expect(script).toContain('for n in $(seq 2 "$TRABALHADORES"); do CONTAINERS+=("$CONTAINER-$n"); done');
    expect(script).toMatch(/for c in "\$\{CONTAINERS\[@\]\}"; do\n[^]*?docker run -d --rm --name "\$c"/);
    expect(script).toMatch(/^preparar_banco\(\) \{$/m);
    expect(script).toMatch(
      /for n in "\$\{!CONTAINERS\[@\]\}"; do\n\s+CONTAINER="\$\{CONTAINERS\[\$n\]\}"\n[^]*?\n\s+preparar_banco\ndone/,
    );
    expect(script).toContain('docker rm -fv "${CONTAINERS[@]}"');
  });

  it("toda a preparação mora dentro de preparar_banco (nenhum container fica sem baseline)", () => {
    const linhas = ler("scripts/test-db.sh").split("\n");
    const inicio = linhas.indexOf("preparar_banco() {");
    const fim = linhas.findIndex((l, i) => i > inicio && l === "}");
    expect(inicio).toBeGreaterThan(0);
    const corpo = linhas.slice(inicio, fim).join("\n");
    for (const passo of [
      'create database $TEMPLATE"',
      "==> prelude",
      "fidelidade=",
      "aplicar_baseline\necho \"    ✓ install ok\"",
      "TEMPLATE_UMA_APLICACAO=",
      "aplicar_baseline\necho \"    ✓ update ok",
      "conferir-isolamento-do-kit.sh",
      "create database postgres template $TEMPLATE;",
    ]) {
      expect(corpo, passo).toContain(passo);
    }
  });

  it("o vitest recebe as duas listas e o número de trabalhadores", () => {
    expect(script).toMatch(/TEST_DB_CONTAINERS="\$\{CONTAINERS\[\*\]\}" TEST_DB_PORTS="\$\{PORTAS\[\*\]\}"/);
    expect(script).toMatch(/TEST_DB_TRABALHADORES="\$TRABALHADORES" \\\n\s+vitest run --config vitest\.db\.config\.ts/);
  });

  it("o setupFile troca container e porta ANTES de recriar o banco", () => {
    const setup = semComentario(ler("tests/db/banco-limpo-por-arquivo.ts"));
    const troca = setup.indexOf("bancoDoTrabalhador(process.env)");
    expect(troca).toBeGreaterThan(0);
    expect(setup).toContain("process.env.TEST_DB_CONTAINER = doTrabalhador.container;");
    expect(setup).toContain("process.env.TEST_DB_PORT = doTrabalhador.porta;");
    expect(troca).toBeLessThan(setup.indexOf("const container = process.env.TEST_DB_CONTAINER;"));
  });

  it("a config tira o paralelo da MESMA variável, e de nenhum outro lugar", () => {
    const config = semComentario(ler("vitest.db.config.ts"));
    expect(config).toContain("...paralelismoDosInvariantes(process.env.TEST_DB_TRABALHADORES),");
    expect(config).not.toMatch(/fileParallelism:/);
    expect(config).not.toMatch(/maxWorkers:/);
  });

  it("o passo do test:db no ci.yml pede os trabalhadores", () => {
    const ci = ler(".github/workflows/ci.yml");
    expect(ci).toMatch(/^\s+TEST_DB_TRABALHADORES: \$\{\{ runner\.environment == 'self-hosted' && '1' \|\| '3' \}\}$/m);
  });
});

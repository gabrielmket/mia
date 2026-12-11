/**
 * A catraca das marcas `FORK MIA` (`scripts/catraca-das-marcas.sh`, dívida 1, MIA-636), medida num
 * repositório git DESCARTÁVEL montado à mão. Nada aqui toca o clone de quem roda.
 *
 * O que está sob prova:
 *   a. branch sem mudança: sai 0.
 *   b. marca nova em arquivo do upstream, inclusive em caminho com `[id]`, espaço e acento: sai 1
 *      e lista "antes → depois  arquivo".
 *   c. marca nova em arquivo só nosso ou em `tests/`: não conta, sai 0.
 *   d. arquivo que perdeu marca aparece, e sozinho sai 0.
 *   e. a conta parte do merge-base: o que a base mudou depois da saída da branch não é da branch.
 *   f. a conta é por linha, como `git grep -c`: a segunda marca na mesma linha não muda nada.
 *   g. ref que não existe ou upstream que falta: sai 2 e ensina o que rodar.
 *
 * Teste de shell em `tests/shell/` pediria a linha no `test:shell` do `package.json`, que esta
 * tarefa não mexe; por isso a prova mora aqui, no vitest, com o mesmo isolamento do git.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterAll, describe, expect, it } from "vitest";

const RAIZ = process.cwd();
const SCRIPT = join(RAIZ, "scripts/catraca-das-marcas.sh");
const M = "// FORK MIA";

// Isolamento do git: nada herdado (GIT_DIR de um hook, config de quem roda) manda por cima do
// `cwd`, a descoberta não sobe para fora da pasta descartável e a identidade vem por ambiente.
const PASTA = mkdtempSync(join(tmpdir(), "catraca-das-marcas-"));
const GITCONFIG_VAZIO = join(PASTA, "gitconfig-vazio");
writeFileSync(GITCONFIG_VAZIO, "");
const LOCAIS = execFileSync("git", ["rev-parse", "--local-env-vars"], { encoding: "utf-8" })
  .split("\n")
  .filter(Boolean);
const ENV: NodeJS.ProcessEnv = {
  ...process.env,
  GIT_CONFIG_GLOBAL: GITCONFIG_VAZIO,
  GIT_CONFIG_SYSTEM: GITCONFIG_VAZIO,
  GIT_CEILING_DIRECTORIES: PASTA,
  HOME: PASTA,
  GIT_AUTHOR_NAME: "Teste",
  GIT_AUTHOR_EMAIL: "teste@exemplo.invalid",
  GIT_COMMITTER_NAME: "Teste",
  GIT_COMMITTER_EMAIL: "teste@exemplo.invalid",
};
for (const k of LOCAIS) delete ENV[k];

afterAll(() => rmSync(PASTA, { recursive: true, force: true }));

function git(dir: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd: dir, env: ENV, encoding: "utf-8" }).trim();
}

function escrever(dir: string, arquivo: string, linhas: string[]): void {
  mkdirSync(dirname(join(dir, arquivo)), { recursive: true });
  writeFileSync(join(dir, arquivo), linhas.join("\n") + "\n");
}

function anexar(dir: string, arquivo: string, linha: string): void {
  writeFileSync(join(dir, arquivo), readFileSync(join(dir, arquivo), "utf-8") + linha + "\n");
}

function commitar(dir: string, msg: string): void {
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", msg);
}

type Saida = { rc: number; saida: string };

function rodar(dir: string, ...args: string[]): Saida {
  try {
    const saida = execFileSync("bash", [SCRIPT, ...args], {
      cwd: dir,
      env: ENV,
      encoding: "utf-8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    return { rc: 0, saida };
  } catch (erro) {
    const e = erro as { status?: number; stdout?: string; stderr?: string };
    return { rc: e.status ?? -1, saida: `${e.stdout ?? ""}${e.stderr ?? ""}` };
  }
}

const ROTA = "app/api/v1/itens/[id]/route.ts";
const ACENTO = "lib/olá mundo/ação.ts";

let n = 0;
/**
 * `up` faz o papel do upstream; `principal`, o da `origin/main` (o upstream mais um arquivo só
 * nosso); a branch `trabalho` sai da `principal`.
 */
function novoRepo(): string {
  const dir = join(PASTA, `r${++n}`);
  mkdirSync(dir);
  git(dir, "init", "-q", "-b", "up");
  escrever(dir, ROTA, ["export const a = 1;", `${M}: um encaixe`]);
  escrever(dir, ACENTO, ["export const b = 2;", `${M}: dois`, `${M}: três`]);
  escrever(dir, "lib/limpo.ts", ["export const c = 3;"]);
  escrever(dir, "tests/x.test.ts", ["export {};"]);
  commitar(dir, "upstream");
  git(dir, "checkout", "-q", "-b", "principal");
  escrever(dir, "lib/nosso.ts", ["export const d = 4;"]);
  commitar(dir, "o nosso");
  git(dir, "checkout", "-q", "-b", "trabalho");
  return dir;
}

const MEDIR = ["--base", "principal", "--upstream", "up"];

describe("catraca-das-marcas.sh", () => {
  it("a. branch sem mudança sai 0", () => {
    const r = rodar(novoRepo(), ...MEDIR);
    expect(r.saida).toContain("Nenhum arquivo do upstream ganhou marca.");
    expect(r.rc).toBe(0);
  });

  it("b. marca nova em arquivo do upstream, com [id], espaço e acento no caminho, sai 1 e lista", () => {
    const dir = novoRepo();
    anexar(dir, ROTA, `${M}: mais um`);
    anexar(dir, "lib/limpo.ts", `${M}: o primeiro`);
    anexar(dir, ACENTO, `${M}: quatro`);
    commitar(dir, "marcas novas");
    const r = rodar(dir, ...MEDIR);
    expect(r.rc).toBe(1);
    expect(r.saida).toContain("Ganharam marca (3):");
    expect(r.saida).toMatch(/ 1 → 2 +app\/api\/v1\/itens\/\[id\]\/route\.ts\n/);
    expect(r.saida).toMatch(/ 0 → 1 +lib\/limpo\.ts\n/);
    expect(r.saida).toMatch(/ 2 → 3 +lib\/olá mundo\/ação\.ts\n/);
    expect(r.saida).toContain("marca-fork-aceita");
  });

  it("b2. a primeira marca, sem nenhum outro arquivo da branch com marca antes, sai 1", () => {
    const dir = novoRepo();
    anexar(dir, "lib/limpo.ts", `${M}: o primeiro`);
    commitar(dir, "só a primeira marca");
    const r = rodar(dir, ...MEDIR);
    expect(r.saida).toMatch(/ 0 → 1 +lib\/limpo\.ts\n/);
    expect(r.rc).toBe(1);
  });

  it("c. marca em arquivo só nosso ou em tests/ não conta", () => {
    const dir = novoRepo();
    anexar(dir, "lib/nosso.ts", `${M}: aqui pode`);
    anexar(dir, "tests/x.test.ts", `${M}: pasta fora da conta`);
    escrever(dir, "lib/novo-nosso.ts", [`${M}: arquivo novo`]);
    commitar(dir, "marcas no que é nosso");
    const r = rodar(dir, ...MEDIR);
    expect(r.saida).toContain("0 arquivos do upstream mudaram");
    expect(r.rc).toBe(0);
  });

  it("c2. o ponto de .github/ é literal: xgithub/ é do upstream e conta", () => {
    const dir = novoRepo();
    git(dir, "checkout", "-q", "up");
    escrever(dir, "xgithub/a.ts", ["export const e = 5;"]);
    commitar(dir, "upstream com xgithub");
    git(dir, "checkout", "-q", "principal");
    git(dir, "merge", "-q", "--no-edit", "up");
    git(dir, "checkout", "-q", "trabalho");
    git(dir, "merge", "-q", "--no-edit", "principal");
    anexar(dir, "xgithub/a.ts", `${M}: conta`);
    commitar(dir, "marca em xgithub");
    const r = rodar(dir, ...MEDIR);
    expect(r.saida).toMatch(/ 0 → 1 +xgithub\/a\.ts\n/);
    expect(r.rc).toBe(1);
  });

  it("d. arquivo que perdeu marca aparece e sozinho sai 0", () => {
    const dir = novoRepo();
    escrever(dir, ACENTO, ["export const b = 2;", `${M}: dois`]);
    commitar(dir, "tira uma marca");
    const r = rodar(dir, ...MEDIR);
    expect(r.rc).toBe(0);
    expect(r.saida).toContain("Perderam marca (1), bom:");
    expect(r.saida).toMatch(/ 2 → 1 +lib\/olá mundo\/ação\.ts\n/);
  });

  it("e. a conta parte do merge-base: o que a base mudou depois não é da branch", () => {
    const dir = novoRepo();
    escrever(dir, "lib/da-branch.ts", ["export const e = 5;"]);
    commitar(dir, "a branch mexe no que é dela");
    git(dir, "checkout", "-q", "principal");
    escrever(dir, ROTA, ["export const a = 1;"]);
    commitar(dir, "a base tira a marca da rota depois que a branch saiu");
    git(dir, "checkout", "-q", "trabalho");
    // Comparada direto com a ponta da base, a rota pareceria ganhar marca (0 → 1) e a catraca
    // acusaria o que a branch nem tocou. Pelo merge-base ela nem entra na conta.
    const r = rodar(dir, ...MEDIR);
    expect(r.saida).not.toContain("route.ts");
    expect(r.rc).toBe(0);
  });

  it("f. a conta é por linha: a segunda marca na mesma linha não muda nada", () => {
    const dir = novoRepo();
    escrever(dir, ROTA, ["export const a = 1;", `${M}: um encaixe ${M}`]);
    commitar(dir, "duas marcas na mesma linha");
    const r = rodar(dir, ...MEDIR);
    expect(r.rc).toBe(0);
    expect(r.saida).toContain("Nenhum arquivo do upstream ganhou marca.");
  });

  it("g. ref que não existe ou upstream que falta sai 2 e ensina", () => {
    const dir = novoRepo();
    const semUpstream = rodar(dir, "--base", "principal");
    expect(semUpstream.rc).toBe(2);
    expect(semUpstream.saida).toContain("git remote add upstream");
    expect(semUpstream.saida).toContain("git fetch upstream --tags");

    git(dir, "remote", "add", "upstream", join(PASTA, "nao-existe"));
    const semRef = rodar(dir, "--base", "principal");
    expect(semRef.rc).toBe(2);
    expect(semRef.saida).toContain("a ref 'upstream/main' não existe aqui. Rode: git fetch upstream --tags");

    const semBase = rodar(dir, "--base", "nao-existe", "--upstream", "up");
    expect(semBase.rc).toBe(2);
    expect(semBase.saida).toContain("a ref 'nao-existe' não existe aqui. Rode: git fetch origin");

    const semValor = rodar(dir, "--de");
    expect(semValor.rc).toBe(2);
    expect(semValor.saida).toContain("--de pede uma ref.");
  });
});

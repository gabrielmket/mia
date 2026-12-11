/**
 * Qual container do `test:db` é deste trabalhador do vitest (MIA-399).
 *
 * Com `TEST_DB_TRABALHADORES` acima de 1, scripts/test-db.sh sobe um Postgres por
 * trabalhador, cada um preparado do zero pelo mesmo caminho, e passa as listas em
 * `TEST_DB_CONTAINERS` e `TEST_DB_PORTS` (separadas por espaço, na mesma ordem). O
 * vitest numera os trabalhadores ativos de 1 a `maxWorkers` em `VITEST_POOL_ID`, e
 * um número só volta a ser usado quando o arquivo que o segurava termina. Então o
 * trabalhador N fica com o N-ésimo container, e cada container recebe um arquivo
 * por vez, como na suíte em série.
 *
 * Sem as listas (ou com uma só entrada) nada muda: vale o `TEST_DB_CONTAINER` e o
 * `TEST_DB_PORT` que já vieram. Lista torta RECUSA em vez de adivinhar: dois
 * trabalhadores no mesmo container voltariam ao estado global dividido que o
 * `fileParallelism: false` existia para evitar, e o sintoma seria teste instável,
 * não erro.
 */
export type Ambiente = Readonly<Record<string, string | undefined>>;

export type BancoDoTrabalhador = { container: string; porta: string } | null;

function lista(valor: string | undefined): string[] {
  return (valor ?? "").split(/\s+/).filter(Boolean);
}

/** `null`: um banco só, fica o par que já está no ambiente. */
export function bancoDoTrabalhador(env: Ambiente): BancoDoTrabalhador {
  const containers = lista(env.TEST_DB_CONTAINERS);
  const portas = lista(env.TEST_DB_PORTS);
  if (containers.length <= 1 && portas.length <= 1) return null;
  if (containers.length !== portas.length) {
    throw new Error(
      `TEST_DB_CONTAINERS tem ${containers.length} nomes e TEST_DB_PORTS tem ${portas.length} portas — ` +
        "as duas listas vêm de scripts/test-db.sh, na mesma ordem.",
    );
  }
  const id = Number(env.VITEST_POOL_ID);
  if (!Number.isInteger(id) || id < 1 || id > containers.length) {
    throw new Error(
      `VITEST_POOL_ID=${env.VITEST_POOL_ID ?? "(ausente)"} fora de 1..${containers.length}: ` +
        "o maxWorkers de vitest.db.config.ts tem de ser o número de containers (TEST_DB_TRABALHADORES).",
    );
  }
  return { container: containers[id - 1] as string, porta: portas[id - 1] as string };
}

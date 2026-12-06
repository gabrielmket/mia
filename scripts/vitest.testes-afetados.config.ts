/**
 * FORK MIA (MIA-631, dívida 31) — a configuração do vitest que só o
 * `scripts/testes-afetados.sh` usa. É a `vitest.config.ts` (que a CI usa e que
 * fica como está) com duas diferenças: os arquivos rodam sem isolamento, e
 * antes de cada um o `scripts/testes-afetados.setup.ts` desfaz os mocks e os
 * módulos do arquivo anterior. O motivo e a medição estão nele e em
 * docs/fork/ci-do-fork.md.
 */
import path from "node:path";

import { defineConfig } from "vitest/config";

import base from "../vitest.config";

const limpeza = path.resolve(__dirname, "testes-afetados.setup.ts");
const setupsDaBase = [base.test?.setupFiles ?? []].flat();

export default defineConfig({
  ...base,
  test: {
    ...base.test,
    isolate: false,
    // A limpeza vem antes do setup da base, para ele rodar de novo sobre o registro limpo.
    setupFiles: [limpeza, ...setupsDaBase],
  },
});

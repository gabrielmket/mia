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
    // Sem isolamento, o worker que carrega o MCP fica com uns 350 MB de heap
    // depois do primeiro arquivo e retém uns 20 MB a mais por arquivo; sem
    // limite, o V8 também adia a coleta e a soma da árvore passava de 2,8 GB.
    // Com 1024 MB o lote de 40 do #241 fica em 2,4 GB e no mesmo tempo; com
    // 640 MB os arquivos do MCP estouravam o heap (medido em 06/12).
    execArgv: ["--max-old-space-size=1024"],
    // A limpeza vem antes do setup da base, para ele rodar de novo sobre o registro limpo.
    setupFiles: [limpeza, ...setupsDaBase],
  },
});

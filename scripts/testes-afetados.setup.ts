/**
 * FORK MIA (MIA-631, dívida 31) — a limpeza entre arquivos que o
 * `scripts/testes-afetados.sh` faz quando roda os lotes sem isolamento.
 *
 * Sem isolamento, o vitest 4 roda os arquivos de um lote no mesmo processo e
 * não limpa nada entre eles: o registro de `vi.mock` e os módulos já avaliados
 * ficam do arquivo anterior. Medido em 06/12: dos 6 arquivos
 * `mcp-de-implantacao-*`, 4 ficaram vermelhos, porque o servidor do MCP já
 * carregado continuava preso ao `audit` falso do arquivo anterior.
 *
 * Aqui, antes de cada arquivo, fazemos o mesmo que o próprio vitest faz entre
 * arquivos no modo isolado (`run` em `vitest/dist/chunks/base.*.js`):
 * `mocker.reset()` e `resetModules(evaluatedModules, true)`. O ganho que sobra
 * é o que o Node guarda fora do vitest: o processo e os pacotes de
 * `node_modules` carregados pelo import nativo.
 *
 * Fica de fora da CI: só o `scripts/vitest.testes-afetados.config.ts` o
 * carrega. Se um arquivo depender de algo que esta limpeza não desfaz (estado
 * global, `process.env`, pacote com estado), ele fica vermelho aqui e o
 * script o roda de novo isolado; só reprova o que falhar também isolado.
 */
type NoDoModulo = { promise?: unknown; exports?: unknown; evaluated: boolean; importers: Set<string> };
type EstadoDoWorker = {
  config?: { isolate?: boolean };
  evaluatedModules?: { idToModuleMap: Map<string, NoDoModulo> };
};

const global_ = globalThis as Record<string, unknown>;
const estado = global_.__vitest_worker__ as EstadoDoWorker | undefined;
const mocker = global_.__vitest_mocker__ as { reset?: () => void } | undefined;

// Os mesmos caminhos que o `resetModules` do vitest preserva: o próprio vitest.
const DO_VITEST = [/\/vitest\/dist\//, /vitest-virtual-\w+\/dist/, /@vitest\/dist/];

if (estado?.config?.isolate === false) {
  if (!estado.evaluatedModules || typeof mocker?.reset !== "function") {
    throw new Error(
      "testes-afetados: o vitest mudou por dentro (sem evaluatedModules ou mocker.reset). " +
        "Rode com TESTES_AFETADOS_ISOLADO=1 e revise scripts/testes-afetados.setup.ts.",
    );
  }
  mocker.reset();
  estado.evaluatedModules.idToModuleMap.forEach((no, id) => {
    if (DO_VITEST.some((re) => re.test(id))) return;
    no.promise = undefined;
    no.exports = undefined;
    no.evaluated = false;
    no.importers.clear();
  });
}

/**
 * A suíte sem banco com o relógio adiantado (MIA-462). Quem roda é o workflow
 * semanal .github/workflows/relogio-adiantado.yml; o porquê está lá e em
 * tests/setup/relogio-adiantado.ts.
 *
 * É a vitest.config.ts inteira (os mesmos projetos `cercas` e `produto`, as mesmas
 * exclusões, o mesmo setup) com duas coisas a mais:
 *
 * 1. o setup que desloca o `Date` em `RELOGIO_ADIANTADO_DIAS` (padrão 14), depois do
 *    setup de sempre;
 * 2. o corte do `--shard` por `fatiaPorPeso` (vitest.fatias.ts), o mesmo das fatias
 *    dos invariantes, em vez do hash do caminho. A tabela de pesos só mede
 *    tests/invariants, então aqui todo arquivo pesa `PESO_PADRAO` e o corte fica
 *    por contagem, determinístico e disjunto. Se um dia a tabela medir a unidade,
 *    este corte passa a equilibrar por tempo sem mudar nada aqui.
 *
 * Sem sorteio de ordem: a suíte normal não sorteia, e um vermelho que só aparece
 * numa ordem nova não é bomba de data.
 *
 * Localmente:
 *   RELOGIO_ADIANTADO_DIAS=14 pnpm vitest run --config vitest.relogio-adiantado.config.ts <arquivos>
 */
import path from "node:path";

import { mergeConfig } from "vitest/config";
import { BaseSequencer, type TestSpecification } from "vitest/node";

import base from "./vitest.config";
import { fatiaPorPeso } from "./vitest.fatias";
import pesosMedidos from "./vitest.fatias.pesos.json";

class CortePorPeso extends BaseSequencer {
  override async shard(files: TestSpecification[]): Promise<TestSpecification[]> {
    const { root, shard } = this.ctx.config;
    if (!shard) return files;
    const porCaminho = new Map(
      files.map((spec) => [path.relative(root, spec.moduleId).split(path.sep).join("/"), spec]),
    );
    const escolhidos = fatiaPorPeso([...porCaminho.keys()], shard.index, shard.count, pesosMedidos.segundos);
    return escolhidos.map((caminho) => porCaminho.get(caminho) as TestSpecification);
  }
}

export default mergeConfig(base, {
  test: {
    setupFiles: ["./tests/setup/relogio-adiantado.ts"],
    sequence: { sequencer: CortePorPeso },
  },
});

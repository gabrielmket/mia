/**
 * O RELÓGIO ADIANTADO: o `Date` do teste anda N dias à frente do relógio real.
 *
 * Só entra pela vitest.relogio-adiantado.config.ts (o workflow semanal
 * relogio-adiantado.yml). A suíte normal nunca carrega este arquivo.
 *
 * ## Por que existe
 *
 * Em 01/12/2026 às 10h UTC uma fixture com prazo fixo venceu e o `verify-parte (3)`
 * ficou vermelho em todo PR (MIA-441, PR #213): três casos de
 * tests/unit/token-por-area/leads.test.ts esperavam 200 e passaram a receber
 * `409 proposal_expired`. Ninguém tinha mexido em código. A próxima data fixa que
 * vencer vai fazer o mesmo; rodar a suíte com o relógio adiantado acha a bomba
 * enquanto ela ainda é só um aviso.
 *
 * ## Como desloca, e por que não com fake timers
 *
 * `vi.useFakeTimers()` global congelaria `setTimeout`, `setInterval` e companhia, e
 * quebraria todo teste que espera um timer de verdade (o vermelho viria do relógio
 * parado, não da data). Aqui só o `Date` muda, do jeito da reprodução do PR #213:
 *
 * - `Date.now()` e `new Date()` sem argumento devolvem o agora real + N dias;
 * - `Date()` chamado como função devolve o texto desse mesmo agora;
 * - `new Date(x)` com argumento continua igual (data literal é literal);
 * - `instanceof Date`, `Date.prototype`, `Date.UTC`, `Date.parse` e subclasse de
 *   `Date` continuam os de sempre, porque é um Proxy sobre o `Date` real.
 *
 * Timers, `performance.now()` e `process.hrtime()` não mudam. Processo filho que o
 * teste abre (`node`, `bash`) vê o relógio real.
 *
 * ## Convivência com quem mexe no relógio
 *
 * - `vi.useFakeTimers()` sem `setSystemTime` parte do agora adiantado (o
 *   `@sinonjs/fake-timers` lê `Date.now()` ao instalar) e, ao desinstalar, devolve o
 *   `Date` que encontrou: este.
 * - `vi.setSystemTime()` sem fake timers troca o `Date` pelo dele, e o
 *   `vi.useRealTimers()` devolve o `Date` real que o vitest guardou ao carregar, não
 *   este. Por isso o `beforeEach` abaixo põe o adiantado de volta antes de cada
 *   teste, mas só quando encontra o `Date` real: se outro mock ficou ligado, quem o
 *   ligou é que tem de desligar.
 *
 * ## A variável
 *
 * `RELOGIO_ADIANTADO_DIAS`, inteiro, padrão 14. Negativo atrasa (útil para provar
 * que um teste passava antes de uma data). 0 roda com o relógio real: é o controle
 * que o workflow usa para separar o que vence do que já estava quebrado.
 */
import { beforeEach } from "vitest";

const DIA_MS = 24 * 60 * 60 * 1000;

export function diasDeAdiantamento(valor: string | undefined): number {
  if (valor === undefined || valor.trim() === "") return 14;
  const n = Number(valor);
  if (!Number.isInteger(n) || Math.abs(n) > 3650) {
    throw new Error(`RELOGIO_ADIANTADO_DIAS=${valor}: use um número inteiro de dias (de -3650 a 3650).`);
  }
  return n;
}

const DataReal = Date;
const deslocamentoMs = diasDeAdiantamento(process.env.RELOGIO_ADIANTADO_DIAS) * DIA_MS;
const agoraAdiantado = () => DataReal.now() + deslocamentoMs;

const DataAdiantada: DateConstructor = new Proxy(DataReal, {
  construct(alvo, argumentos, novoAlvo) {
    return Reflect.construct(alvo, argumentos.length === 0 ? [agoraAdiantado()] : argumentos, novoAlvo);
  },
  apply() {
    return new DataReal(agoraAdiantado()).toString();
  },
  get(alvo, chave, receptor) {
    if (chave === "now") return agoraAdiantado;
    return Reflect.get(alvo, chave, receptor);
  },
});

function ligar(): void {
  if (globalThis.Date === DataReal) globalThis.Date = DataAdiantada;
}

ligar();
beforeEach(ligar);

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
 *   `Date` continuam os de sempre, porque é um Proxy sobre o `Date` real;
 * - `vi.spyOn(Date, "now")` funciona como no `Date` real: o mock vale enquanto
 *   estiver ligado (sem os N dias por cima) e não mexe no `new Date()`.
 *
 * Limitação conhecida: `new Date().constructor` é o `Date` real, não o Proxy
 * (o `Date.prototype` é o de sempre). Código que compare `valor.constructor === Date`
 * daria falso aqui, e o vermelho cairia em "já falha hoje", porque o controle com 0
 * dias também usa o Proxy. Ninguém no repositório depende disso hoje; use
 * `instanceof Date`.
 *
 * O que este cabeçalho promete é conferido em tests/unit/relogio-adiantado.test.ts,
 * que roda na suíte normal de todo PR.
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

// O `now` do Proxy mora aqui, e não no `Date` real: quem faz
// `vi.spyOn(Date, "now")` (ou `Date.now = ...`) troca este descritor, e o
// `mockRestore` devolve o adiantado. Se o spy caísse no `Date` real, o adiantado
// somaria os N dias em cima do valor do mock, e o teste que congela o relógio
// veria o relógio andar N dias (foi o vermelho falso da primeira rodada do PR).
const NOW_PADRAO: PropertyDescriptor = { value: agoraAdiantado, writable: true, enumerable: false, configurable: true };
let descritorDoNow: PropertyDescriptor = { ...NOW_PADRAO };

function trocarNow(novo: PropertyDescriptor): void {
  const acessor = "get" in novo || "set" in novo;
  const base = { enumerable: descritorDoNow.enumerable, configurable: true };
  descritorDoNow = acessor
    ? { ...base, get: novo.get, set: novo.set }
    : { ...base, value: "value" in novo ? novo.value : descritorDoNow.value, writable: novo.writable ?? descritorDoNow.writable ?? true };
}

const DataAdiantada: DateConstructor = new Proxy(DataReal, {
  construct(alvo, argumentos, novoAlvo) {
    // Como no `Date` real: mock do `Date.now` não mexe no `new Date()`.
    return Reflect.construct(alvo, argumentos.length === 0 ? [agoraAdiantado()] : argumentos, novoAlvo);
  },
  apply() {
    return new DataReal(agoraAdiantado()).toString();
  },
  get(alvo, chave, receptor) {
    if (chave === "now") return descritorDoNow.get ? descritorDoNow.get.call(receptor) : descritorDoNow.value;
    return Reflect.get(alvo, chave, receptor);
  },
  set(alvo, chave, valor, receptor) {
    if (chave === "now") {
      // Subclasse que atribui o próprio `now` (o `ClockDate` dos fake timers
      // estende o `Date` do momento e faz `ClockDate.now = ...`) chega aqui com
      // ela como receptor: o `now` é dela, como num `Date` comum, e o nosso fica.
      if (receptor !== DataAdiantada) {
        if (descritorDoNow.set) {
          descritorDoNow.set.call(receptor, valor);
          return true;
        }
        if (!descritorDoNow.writable) return false;
        return Reflect.defineProperty(receptor as object, chave, { value: valor, writable: true, enumerable: true, configurable: true });
      }
      if (descritorDoNow.set) descritorDoNow.set.call(receptor, valor);
      else if (descritorDoNow.writable) trocarNow({ value: valor });
      else return false;
      return true;
    }
    return Reflect.set(alvo, chave, valor, receptor);
  },
  getOwnPropertyDescriptor(alvo, chave) {
    if (chave === "now") return { ...descritorDoNow };
    return Reflect.getOwnPropertyDescriptor(alvo, chave);
  },
  defineProperty(alvo, chave, descritor) {
    if (chave === "now") {
      trocarNow(descritor);
      return true;
    }
    return Reflect.defineProperty(alvo, chave, descritor);
  },
  deleteProperty(alvo, chave) {
    if (chave === "now") {
      descritorDoNow = { ...NOW_PADRAO };
      return true;
    }
    return Reflect.deleteProperty(alvo, chave);
  },
});

function ligar(): void {
  if (globalThis.Date === DataReal) globalThis.Date = DataAdiantada;
}

ligar();
beforeEach(ligar);

/**
 * FORK MIA (MIA-440) — OS NÚMEROS POR QR CAÍRAM JUNTOS, OU UM ESTÁ PRESO SEM QR?
 *
 * ─── O buraco que isto fecha ─────────────────────────────────────────────────
 *
 * Em 01/12/2026, por volta de 00:15 UTC, o WhatsApp subiu a versão mínima do
 * WhatsApp Web. A versão que o WAHA anunciava passou a ser recusada, os 8
 * números por QR caíram juntos e nenhum conseguia mostrar QR ("Preparando o
 * código…"). A `/api/v1/health` seguiu verde, com `waha: ok`: o contêiner
 * respondia, só nenhuma sessão subia. Ninguém foi avisado; quem viu foi gente.
 *
 * Este bloco é o que a ronda lê para pegar isso: só CONTAGENS dos números por QR
 * já pareados (com telefone) e não arquivados, e dois sinais:
 *
 *  - `queda_em_massa`: vários números saíram do `WORKING` perto um do outro e
 *    seguem fora há mais da espera;
 *  - `em_laco_sem_qr`: números fora há mais da espera em `STARTING` ou `FAILED`
 *    sem ter mostrado QR nesse episódio, o retrato da versão recusada.
 *
 * `alerta` é o "ou" dos dois. É o campo que a ronda trata como problema.
 *
 * ─── É informativo: não muda `status`, `schema` nem `checks` ─────────────────
 *
 * O passo de conferência da implantação lê o `status`, e logo depois de TODO
 * deploy os números ficam uns 3 minutos `STOPPED` (o app perde o aviso do WAHA
 * enquanto os dois sobem; o reconciliador do worker corrige). Por isso também a
 * espera de 10 minutos: o piscar do deploy nunca chega a contar.
 *
 * ─── O relógio ───────────────────────────────────────────────────────────────
 *
 * `channel_sessions.mia_fora_desde` (migration 9178): o gatilho NOSSO
 * `trg_mia_relogio_do_numero_fora` o abre quando o status sai de `WORKING` e o
 * fecha quando volta. Ele não anda quando o status troca entre dois estados de
 * fora (`STARTING` ↔ `FAILED`), que é o laço que o `last_status_change_at` não
 * mede. `mia_qr_no_episodio` marca que o número mostrou QR nesse episódio
 * (aí há gente no celular, e não é a versão recusada).
 *
 * Sessão sem relógio (fora desde antes da 9178, sem mudança de status desde
 * então) cai no `last_status_change_at`, que é a melhor idade que existe.
 *
 * ─── O que sai, e o que nunca sai ────────────────────────────────────────────
 *
 * A rota é PÚBLICA. Saem só números inteiros e booleanos. Nunca telefone, nome,
 * id de sessão ou de empresa, nem o `status` cru de cada um. A leitura pede só
 * estado e datas: telefone e nome nem saem do banco (o filtro de "tem telefone"
 * é do PostgREST, e a coluna não vem).
 */
import { PROVIDER_EM_QUE_O_NUMERO_E_A_CONEXAO } from "./capabilities";

/** O status de quem está de pé. Igual a `STATUS_SAUDAVEL` (`health.ts`), sem puxar o módulo inteiro. */
const CONECTADO = "WORKING";

/** Os estados do laço da versão recusada: sobe, falha, sobe de novo, e nunca pede QR. */
const ESTADOS_DO_LACO = new Set(["STARTING", "FAILED"]);

/**
 * Quanto tempo fora antes de contar. Dez minutos, como a espera do aviso ao
 * cliente (`ESPERA_ANTES_DE_AVISAR_MIN`, `lib/avisos/aviso-da-queda.ts`): o
 * piscar de todo deploy dura uns 3 minutos e o reconciliador do worker religa
 * `STOPPED` em até 60 s.
 */
export const ESPERA_ANTES_DE_CONTAR_MIN = 10;

/** Duas quedas começadas a menos que isto uma da outra são "juntas". */
export const JANELA_DA_QUEDA_JUNTA_MIN = 15;

/**
 * Quantos caídos juntos fazem queda em massa: três, ou todos quando a
 * instalação tem menos de três números (e nunca menos de dois: um número sozinho
 * é queda, não massa, e o laço dele já acende o `alerta`).
 */
export const CAIDOS_JUNTOS_PARA_MASSA = 3;

/** Teto de linhas da leitura. A produção tem dezenas; o PostgREST corta em 1000 sem erro. */
export const TETO_DOS_NUMEROS_POR_QR = 1000;

/** As colunas que a saúde lê. Nenhuma identifica o número, a sessão ou a empresa. */
export const COLUNAS_DOS_NUMEROS_POR_QR_NA_SAUDE = "status,last_status_change_at,mia_fora_desde,mia_qr_no_episodio";

/**
 * O recorte: número por QR (o provedor em que o número É a conexão), que já teve
 * telefone pareado e não está arquivado. A linha sem telefone é QR que ninguém
 * leu, não queda (a mesma régua do aviso ao cliente).
 */
export const FILTRO_DOS_NUMEROS_POR_QR_NA_SAUDE =
  `provider=eq.${PROVIDER_EM_QUE_O_NUMERO_E_A_CONEXAO}&phone_number=not.is.null&archived_at=is.null`;

/** Por que não se sabe. */
export type MotivoDosCanaisDesconhecidos = "banco_nao_configurado" | "falha_de_leitura";

export interface LinhaDoNumeroPorQr {
  status: string | null;
  last_status_change_at: string | null;
  mia_fora_desde: string | null;
  mia_qr_no_episodio: boolean;
}

export type LeituraDosNumerosPorQr =
  | { linhas: LinhaDoNumeroPorQr[] }
  | { falha: MotivoDosCanaisDesconhecidos };

/** O bloco `canais` da `/api/v1/health`. */
export type EstadoDosCanais =
  | {
      /** Números por QR pareados e não arquivados. */
      por_qr: number;
      conectados: number;
      /** Fora do `WORKING` agora, há qualquer tempo (inclui o piscar do deploy). */
      fora: number;
      /** Fora há mais de `ESPERA_ANTES_DE_CONTAR_MIN`. */
      fora_ha_10_min: number;
      /** Fora há mais da espera, em `STARTING`/`FAILED`, sem QR no episódio. */
      em_laco_sem_qr: number;
      /** O maior grupo de quedas (já além da espera) começadas dentro da janela. */
      caidos_juntos: number;
      queda_em_massa: boolean;
      /** `queda_em_massa` ou algum número em laço: o que a ronda trata como problema. */
      alerta: boolean;
    }
  | {
      por_qr: null;
      conectados: null;
      fora: null;
      fora_ha_10_min: null;
      em_laco_sem_qr: null;
      caidos_juntos: null;
      queda_em_massa: null;
      alerta: null;
      motivo: MotivoDosCanaisDesconhecidos;
    };

function msOuNull(texto: string | null): number | null {
  if (!texto) return null;
  const t = Date.parse(texto);
  return Number.isFinite(t) ? t : null;
}

/** Lê a resposta crua do PostgREST. Forma inesperada é falha de leitura, nunca "zero números". */
export function lerLinhasDosNumerosPorQr(corpo: unknown): LeituraDosNumerosPorQr {
  if (!Array.isArray(corpo)) return { falha: "falha_de_leitura" };
  const texto = (v: unknown) => (typeof v === "string" ? v : null);
  const linhas: LinhaDoNumeroPorQr[] = [];
  for (const bruta of corpo) {
    if (!bruta || typeof bruta !== "object") return { falha: "falha_de_leitura" };
    const l = bruta as Record<string, unknown>;
    linhas.push({
      status: texto(l.status),
      last_status_change_at: texto(l.last_status_change_at),
      mia_fora_desde: texto(l.mia_fora_desde),
      mia_qr_no_episodio: l.mia_qr_no_episodio === true,
    });
  }
  return { linhas };
}

/** O maior número de instantes dentro de uma janela de `janelaMs` (janela deslizante). */
function maiorGrupoNaJanela(instantes: number[], janelaMs: number): number {
  const ordenados = [...instantes].sort((a, b) => a - b);
  let maior = 0;
  let inicio = 0;
  for (let fim = 0; fim < ordenados.length; fim++) {
    while (ordenados[fim]! - ordenados[inicio]! > janelaMs) inicio++;
    maior = Math.max(maior, fim - inicio + 1);
  }
  return maior;
}

/** O que a régua diz de UM número que conta como fora do ar. */
export interface NumeroForaJulgado {
  /** O começo da queda, em ms: o relógio nosso, ou o carimbo do upstream quando não há relógio. */
  desde: number;
  /** Em `STARTING`/`FAILED` sem ter mostrado QR no episódio: o retrato da versão recusada. */
  emLacoSemQr: boolean;
}

/**
 * A régua de UM número: `null` quando ele não conta (de pé, fora há menos da
 * espera, ou sem data nenhuma). É a mesma conta do bloco `canais` da saúde e da
 * ferramenta `plataforma_ver_numeros_fora_do_ar` (MIA-458), para os dois nunca
 * discordarem do que é "fora do ar". Pura.
 */
export function julgarNumeroPorQr(l: LinhaDoNumeroPorQr, agora: Date): NumeroForaJulgado | null {
  if (l.status === CONECTADO) return null;
  // Sem nenhuma data, a idade é desconhecida: conta como fora, nunca como
  // "fora há 10 min". Acusar sem saber a idade acenderia o alarme a cada deploy.
  const desde = msOuNull(l.mia_fora_desde) ?? msOuNull(l.last_status_change_at);
  if (desde === null || desde > agora.getTime() - ESPERA_ANTES_DE_CONTAR_MIN * 60_000) return null;
  return { desde, emLacoSemQr: ESTADOS_DO_LACO.has((l.status ?? "").toUpperCase()) && !l.mia_qr_no_episodio };
}

/** A leitura julgada. Pura. */
export function avaliarNumerosPorQr(leitura: LeituraDosNumerosPorQr, agora: Date): EstadoDosCanais {
  if ("falha" in leitura) {
    return {
      por_qr: null,
      conectados: null,
      fora: null,
      fora_ha_10_min: null,
      em_laco_sem_qr: null,
      caidos_juntos: null,
      queda_em_massa: null,
      alerta: null,
      motivo: leitura.falha,
    };
  }
  const linhas = leitura.linhas;
  const conectados = linhas.filter((l) => l.status === CONECTADO).length;
  const foraLinhas = linhas.filter((l) => l.status !== CONECTADO);

  const inicioDasQuedasLongas: number[] = [];
  let emLaco = 0;
  for (const l of foraLinhas) {
    const julgado = julgarNumeroPorQr(l, agora);
    if (julgado === null) continue;
    inicioDasQuedasLongas.push(julgado.desde);
    if (julgado.emLacoSemQr) emLaco++;
  }

  const caidosJuntos = maiorGrupoNaJanela(inicioDasQuedasLongas, JANELA_DA_QUEDA_JUNTA_MIN * 60_000);
  const minimoParaMassa = Math.max(2, Math.min(CAIDOS_JUNTOS_PARA_MASSA, linhas.length));
  const quedaEmMassa = caidosJuntos >= minimoParaMassa;

  return {
    por_qr: linhas.length,
    conectados,
    fora: foraLinhas.length,
    fora_ha_10_min: inicioDasQuedasLongas.length,
    em_laco_sem_qr: emLaco,
    caidos_juntos: caidosJuntos,
    queda_em_massa: quedaEmMassa,
    alerta: quedaEmMassa || emLaco > 0,
  };
}

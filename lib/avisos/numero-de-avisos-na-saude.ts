/**
 * FORK MIA (MIA-406) — O NÚMERO DE AVISOS DA PLATAFORMA ESTÁ CONECTADO?
 *
 * ─── O buraco que isto fecha ─────────────────────────────────────────────────
 *
 * O número de avisos (`channel_sessions.e_numero_de_avisos`) é o ponto único por
 * onde saem os avisos ao grupo da Time e aos grupos dos clientes: crédito de IA
 * acabando, número de cliente caído, passagem ao comercial. Em produção ele
 * ficou `STOPPED` por 13 dias e ninguém viu, porque a `/api/v1/health` não olhava
 * para ele (MIA-403). Este bloco é o que a ronda lê para pegar a queda no mesmo
 * dia.
 *
 * ─── É informativo: não muda `status`, `schema` nem `checks` ─────────────────
 *
 * O número pode estar parado DE PROPÓSITO (desligado por quem opera), e uma
 * saúde `unhealthy` por isso tiraria do ar, no passo 1 do trem de implantação,
 * um sistema que está atendendo. O alarme é de quem monitora.
 *
 * ─── O que sai, e o que nunca sai ────────────────────────────────────────────
 *
 * A rota é PÚBLICA. Sai só `configurado`, `conectado` e `desde` (a data da
 * última mudança de estado, `last_status_change_at`). Nunca telefone, nome da
 * sessão, id da sessão ou da empresa, nem o `status` cru.
 *
 * - `configurado: false` → nenhuma sessão marcada como número de avisos.
 *   `conectado: false` (não há por onde o aviso sair).
 * - `configurado: true`  → `conectado` é a régua do aviso da queda
 *   (`status === STATUS_SAUDAVEL`) e a sessão não está arquivada.
 * - `configurado: null`  → não se sabe (banco não configurado, consulta lenta
 *   ou com erro): `conectado: null` e `motivo`. Desconhecido não é "conectado":
 *   um monitor trata `conectado !== true` como problema.
 */
import { STATUS_SAUDAVEL } from "@/lib/channels/health";

/** As colunas que a saúde lê. Nenhuma identifica o número, a sessão ou a empresa. */
export const COLUNAS_DO_NUMERO_DE_AVISOS_NA_SAUDE = "status,last_status_change_at,archived_at";

/** Por que não se sabe. */
export type MotivoDoNumeroDeAvisosDesconhecido = "banco_nao_configurado" | "falha_de_leitura";

export interface LinhaDoNumeroDeAvisos {
  status: string | null;
  last_status_change_at: string | null;
  archived_at: string | null;
}

/** A leitura, do jeito que chegou: a sessão marcada (ou `null` = nenhuma), ou por que ela não veio. */
export type LeituraDoNumeroDeAvisos =
  | { sessao: LinhaDoNumeroDeAvisos | null }
  | { falha: MotivoDoNumeroDeAvisosDesconhecido };

/** O bloco `numero_de_avisos` da `/api/v1/health`. */
export type EstadoDoNumeroDeAvisos =
  | { configurado: boolean; conectado: boolean; desde: string | null }
  | { configurado: null; conectado: null; desde: null; motivo: MotivoDoNumeroDeAvisosDesconhecido };

function dataOuNull(texto: string | null): string | null {
  if (!texto) return null;
  const t = new Date(texto).getTime();
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
}

/** A leitura julgada. Pura. */
export function avaliarNumeroDeAvisos(leitura: LeituraDoNumeroDeAvisos): EstadoDoNumeroDeAvisos {
  if ("falha" in leitura) return { configurado: null, conectado: null, desde: null, motivo: leitura.falha };
  const s = leitura.sessao;
  if (s === null) return { configurado: false, conectado: false, desde: null };
  return {
    configurado: true,
    conectado: s.status === STATUS_SAUDAVEL && !s.archived_at,
    desde: dataOuNull(s.last_status_change_at),
  };
}

/** Lê a resposta crua do PostgREST. Qualquer forma inesperada é falha de leitura, nunca "não configurado". */
export function lerLinhasDoNumeroDeAvisos(corpo: unknown): LeituraDoNumeroDeAvisos {
  if (!Array.isArray(corpo)) return { falha: "falha_de_leitura" };
  const linha = corpo[0] as Partial<LinhaDoNumeroDeAvisos> | undefined;
  if (linha === undefined) return { sessao: null };
  if (!linha || typeof linha !== "object") return { falha: "falha_de_leitura" };
  const texto = (v: unknown) => (typeof v === "string" ? v : null);
  return {
    sessao: {
      status: texto(linha.status),
      last_status_change_at: texto(linha.last_status_change_at),
      archived_at: texto(linha.archived_at),
    },
  };
}

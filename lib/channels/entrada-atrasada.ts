/**
 * FORK MIA (MIA-648) · O NÚMERO POR QR QUE ESTÁ "CONECTADO" E NÃO RECEBE A TEMPO.
 *
 * ─── O defeito, medido (MIA-647, 06/12/2026) ────────────────────────────────
 *
 * Um número por QR seguiu `WORKING` por dias e, desde 02/12, recebeu TODAS as
 * mensagens dos clientes de 14 a 18 horas depois (11 de 11), cada lote entrando
 * logo depois de uma reconexão do motor. Cinco das seis conversas ficaram sem
 * resposta. Nada avisou: o webhook dizia `WORKING`, a sonda do vigia
 * (`checkHealth`) dizia `WORKING`, e o "não recebe" (`numero_nao_recebe_mensagens`)
 * só existia para o canal oficial, onde quem informa é a plataforma.
 *
 * Por QR ninguém informa. O que existe é o rastro no nosso banco: a mensagem
 * recebida grava `sent_at` (a hora do WhatsApp, do `payload.timestamp`) e
 * `created_at` (a hora em que ela chegou aqui). Número inteiro tem os dois a
 * segundos um do outro.
 *
 * ─── A régua ────────────────────────────────────────────────────────────────
 *
 * ACUSA quando, nas últimas `JANELA_MS` (48 h), chegaram pelo menos
 * `MINIMO_PARA_ACUSAR` (3) entradas e TODAS chegaram mais de `ATRASO_MS` (30 min)
 * depois de enviadas. Por que estes números:
 *
 *   - 30 min: a reconexão normal do motor (o ciclo de 50 min da MIA-647) entrega
 *     o que ficou no meio em segundos, e uma queda curta, em minutos. Meia hora
 *     já é atendimento perdido e fica longe do ruído.
 *   - 3 entradas: com 1 ou 2, uma queda única de verdade (o celular sem bateria
 *     uma noite) entrega tudo atrasado de uma vez e acusaria um número que já
 *     voltou. Três entradas atrasadas e nenhuma em dia, em 48 h, não é
 *     coincidência. O número medido recebia 2,4 por dia: acusaria em cerca de
 *     um dia. Mais que 3 deixaria de fora justamente o número de pouco
 *     movimento, que é o que mais demora a perceber.
 *   - 48 h: cabe o fim de semana de um número pequeno e não arrasta para sempre
 *     um defeito que já passou.
 *
 * SOLTA (o defeito já gravado) na primeira entrada em dia, ou quando a janela
 * fica sem entrada nenhuma — sem prova, não se acusa. Enquanto todas as
 * entradas da janela seguem atrasadas, o defeito fica mesmo com menos de 3:
 * sem essa folga, um número de pouco movimento abriria e fecharia o aviso a
 * cada entrada que sai da janela.
 *
 * O número que PARA de receber é a régua irmã, `./entrada-calada.ts`
 * (MIA-814): ela roda aqui dentro, depois do veredicto "em dia", e devolve o
 * mesmo `detail`. Chega por parâmetro (`medirSilencio`), passado pela rota do
 * vigia, porque ela lê módulo de servidor e este arquivo vai ao navegador
 * junto com `./health.ts`.
 *
 * Fica de fora o que chega atrasado por desenho: o histórico importado
 * (`metadata.historico_importado`, o acervo e a recuperação de quedas), que
 * grava mensagem de dias atrás com `created_at` de agora.
 *
 * ─── Por que na sonda, e não na entrada ─────────────────────────────────────
 *
 * Porque o motivo de número de pé com defeito é do vigia: `motivoParaGravar`
 * (./health.ts) reescreve `status_reason` a cada rodada de 5 min a partir do
 * que a sonda devolve, e limparia em minutos um defeito gravado por outro
 * caminho. Aqui ele vira só mais um `detail` da sonda, e o resto (motivo, aviso
 * na Central, cartão de Conexões) é o caminho que já existe.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { traduzir } from "@/lib/i18n/dicionario";
import type { Idioma } from "@/lib/i18n/idiomas";

import { CHANNEL_PROVIDER_WAHA } from "./capabilities";
import { DETALHE_NAO_RECEBE, defeitoDoNumero } from "./defeito-do-numero";
import type { AvisoDeConexao } from "./health";
import type { ChannelHealth } from "./types";

declare module "./health" {
  interface SaudeObservada {
    /**
     * O `detail` "não recebe" veio do atraso das entradas medido no banco
     * (`completarComAEntrada`), e não da plataforma. Só muda o texto do aviso
     * (`textoDaEntradaAtrasada`); motivo e episódio são os mesmos. Declarado
     * aqui, e não na interface do upstream, para o encaixe em `./health.ts`
     * ficar só nas chamadas.
     */
    entradaAtrasada?: boolean;
  }
}

/** A janela olhada: as entradas que CHEGARAM (`created_at`) nas últimas 48 h. */
export const JANELA_MS = 48 * 60 * 60 * 1000;
/** Entre `sent_at` e `created_at`: acima disto, a entrada chegou atrasada. */
export const ATRASO_MS = 30 * 60 * 1000;
/** O mínimo de entradas, todas atrasadas, para ACUSAR (soltar não pede mínimo). */
export const MINIMO_PARA_ACUSAR = 3;
/** Teto da leitura: a mais recente em dia já decide, e a janela de um número pequeno cabe inteira. */
const TETO_DA_LEITURA = 200;

export interface EntradaMedida {
  sent_at: string | null;
  created_at: string | null;
  /** `metadata->>historico_importado`: `"true"` para o acervo e a recuperação de quedas. */
  importado?: string | null;
}

export type VeredictoDaEntrada = "atrasada" | "em_dia";

/**
 * O que a sonda devolve depois da medida. `entradaAtrasada` diz ao aviso que o
 * "não recebe" veio do atraso, e não da plataforma: o texto da Central muda
 * (`avisoDaConexao`), o motivo e o episódio são os mesmos.
 */
export type SaudeComAEntrada = ChannelHealth & { entradaAtrasada?: boolean };

/**
 * A parte pura: as entradas da janela dizem que o número não recebe a tempo?
 *
 * `jaAcusado` é o defeito que já está gravado: com ele, basta que nenhuma
 * entrada esteja em dia (e haja ao menos uma) para seguir acusando.
 */
export function julgarEntradas(linhas: readonly EntradaMedida[], jaAcusado: boolean): VeredictoDaEntrada {
  let atrasadas = 0;
  for (const linha of linhas) {
    if (linha.importado === "true") continue;
    const enviada = linha.sent_at ? Date.parse(linha.sent_at) : Number.NaN;
    const chegou = linha.created_at ? Date.parse(linha.created_at) : Number.NaN;
    // Carimbo ilegível não prova nada para nenhum lado.
    if (!Number.isFinite(enviada) || !Number.isFinite(chegou)) continue;
    // Uma entrada em dia basta: o número recebe.
    if (chegou - enviada <= ATRASO_MS) return "em_dia";
    atrasadas++;
  }
  const minimo = jaAcusado ? 1 : MINIMO_PARA_ACUSAR;
  return atrasadas >= minimo ? "atrasada" : "em_dia";
}

/** Só o número por QR: no oficial, quem diz se recebe é a plataforma (`adapters/zernio.ts`). */
export function medeEntradaPeloAtraso(provider: string | null | undefined): boolean {
  return (provider ?? CHANNEL_PROVIDER_WAHA) === CHANNEL_PROVIDER_WAHA;
}

export interface SessaoParaMedir {
  id: string;
  organization_id: string;
  provider?: string | null;
  /** O motivo gravado: é onde está o defeito já acusado. */
  status_reason?: string | null;
}

/**
 * A régua do silêncio (`medirSilencio`, em `./entrada-calada.ts`), do jeito que
 * esta sonda a usa: `calado` acusa, `sem_medida` não acusa nem solta, o resto
 * deixa a saúde como veio. Tipo estrutural, para não importar aquele módulo.
 * A união dos veredictos fica aqui: uma grafia errada não passa no tsc, e
 * `medirSilencio` só cabe neste tipo se devolver um destes.
 */
export type VeredictoDoSilencio = "calado" | "normal" | "sem_normal" | "fora" | "sem_medida";

export type MedirSilencio = (
  admin: SupabaseClient,
  sessao: SessaoParaMedir,
  agoraMs: number,
) => Promise<{ veredicto: VeredictoDoSilencio }>;

/**
 * Completa o que a sonda do transporte disse com o que o banco mostra.
 *
 * Só mexe em número de pé (`WORKING`, alcançável) e sem outro defeito no
 * `detail`: queda tem o seu caminho, e um defeito já informado vale mais que
 * este. Leitura que falha não acusa nem solta (`defeitosSemMedida`): sem
 * medida, o que está aberto segue aberto.
 */
export async function completarComAEntrada(
  admin: SupabaseClient,
  sessao: SessaoParaMedir,
  saude: ChannelHealth,
  agoraMs: number = Date.now(),
  medirSilencio?: MedirSilencio,
): Promise<SaudeComAEntrada> {
  if (!medeEntradaPeloAtraso(sessao.provider)) return saude;
  if (!saude.reachable || (saude.status ?? "").toUpperCase() !== "WORKING" || saude.detail) return saude;

  const semMedida = (): SaudeComAEntrada => ({
    ...saude,
    defeitosSemMedida: [...new Set([...(saude.defeitosSemMedida ?? []), "nao_recebe" as const])],
  });

  const desde = new Date(agoraMs - JANELA_MS).toISOString();
  let data: unknown[] | null;
  try {
    const r = await admin
      .from("messages")
      .select("sent_at, created_at, importado:metadata->>historico_importado")
      .eq("organization_id", sessao.organization_id)
      .eq("channel_session_id", sessao.id)
      .eq("direction", "inbound")
      .gte("created_at", desde)
      .order("created_at", { ascending: false })
      .limit(TETO_DA_LEITURA);
    if (r.error) return semMedida();
    data = r.data;
  } catch {
    // A medida nunca derruba a sonda: o status do transporte segue valendo.
    return semMedida();
  }

  const jaAcusado = defeitoDoNumero(sessao.status_reason)?.tipo === "nao_recebe";
  const veredicto = julgarEntradas((data ?? []) as EntradaMedida[], jaAcusado);
  const acusa: SaudeComAEntrada = { ...saude, detail: DETALHE_NAO_RECEBE, entradaAtrasada: true };
  if (veredicto === "atrasada") return acusa;

  // FORK MIA (MIA-814): em dia pelo atraso, mas calado bem fora do normal dele?
  // Mesmo `detail` e mesmo `entradaAtrasada`: o aviso e o cartão são os que já
  // existem. Uma entrada em dia solta (o silêncio recomeça nela); uma atrasada
  // depois da acusação segue acusando pela régua de cima (`jaAcusado`).
  if (!medirSilencio) return saude;
  let silencio: { veredicto: VeredictoDoSilencio };
  try {
    silencio = await medirSilencio(admin, sessao, agoraMs);
  } catch {
    return semMedida();
  }
  if (silencio.veredicto === "sem_medida") return semMedida();
  return silencio.veredicto === "calado" ? acusa : saude;
}

// ─── O que muda no aviso e no fechamento (`./health.ts`) ────────────────────

/**
 * O texto do aviso "não recebe" quando quem mediu foi o atraso das entradas.
 *
 * `avisoDaConexao` monta o aviso do upstream, que fala da Meta; aqui só o
 * `body` troca, e só no episódio `NAO_RECEBE` com `saude.entradaAtrasada`.
 * Título, gravidade e episódio ficam: o defeito é o mesmo, muda quem o viu.
 */
export function textoDaEntradaAtrasada(
  aviso: AvisoDeConexao,
  saude: { entradaAtrasada?: boolean },
  idioma: Idioma,
): AvisoDeConexao {
  if (saude.entradaAtrasada !== true || aviso.episodio !== "NAO_RECEBE") return aviso;
  const t = (texto: string) => traduzir(texto, idioma);
  return {
    ...aviso,
    body: t(
      "As mensagens dos clientes para este número estão chegando ao CRM com mais de 30 minutos de atraso, embora a conexão apareça como conectada. Use Reconectar em Conexões. Se continuar assim, desconecte e leia o QR de novo.",
    ),
  };
}

/**
 * O episódio aberto é uma QUEDA (`STOPPED`, `FAILED`, QR, `STARTING` preso) e a
 * observação diz `WORKING`? Então a queda foi medida e acabou: fecha, mesmo com
 * o defeito sem medida (`defeitosSemMedida`). Se o defeito seguir, a próxima
 * varredura o reabre. Sem isto, o webhook de status do número por QR (que nunca
 * mede o "não recebe", `lib/waha/ordem-do-status.ts`) deixaria a queda aberta.
 *
 * `statusQueAvisam` é o `STATUS_QUE_AVISAM` de `./health.ts`, passado por quem
 * chama: importar de lá daria um ciclo entre os dois módulos.
 */
export function quedaDesmentida(jaEscalado: string, statusQueAvisam: readonly string[]): boolean {
  return statusQueAvisam.includes(jaEscalado) || jaEscalado.startsWith("STARTING_PRESO");
}

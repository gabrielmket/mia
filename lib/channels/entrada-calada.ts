/**
 * FORK MIA (MIA-814, desenho MIA-804) · O NÚMERO POR QR "CONECTADO" QUE PAROU DE RECEBER.
 *
 * ─── O buraco ───────────────────────────────────────────────────────────────
 *
 * A régua do atraso (`./entrada-atrasada.ts`, MIA-648) acusa o número que
 * recebe TARDE. O que para de receber fica de fora, porque ela solta quando a
 * janela de 48 h fica vazia: sem entrada, não há prova de atraso. Em 09/12, dois
 * números de cliente estavam `WORKING` e calados havia horas, e ninguém soube.
 *
 * ─── A régua: o normal do próprio número ─────────────────────────────────────
 *
 * ACUSA quando o número está calado, em HORAS ÚTEIS, por pelo menos o limiar
 * dele: 2 × o p90 das lacunas entre as entradas seguidas dele, com piso de
 * 10 h e teto de 24 h úteis.
 *
 *   - Horas úteis: de segunda a sábado, das 8h às 20h, no fuso da empresa
 *     (`organizations.timezone`). Noite, domingo e feriado nacional não contam.
 *   - Feriado nacional (MIA-820, dívida 37): o calendário que o CRM já tem,
 *     `HOLIDAYS_BR_ISO` (`lib/lgpd/holidays-br.ts`, o mesmo do prazo da LGPD,
 *     das cadências e do agente), com a data lida no fuso de Brasília. Sem
 *     segunda lista de datas: duas listas divergem no primeiro ano em que uma é
 *     atualizada. O calendário traz os fixos (01/01, 21/04, 01/05, 07/09, 12/10,
 *     02/11, 15/11, 20/11 e 25/12) e os móveis (Carnaval, Sexta-feira Santa e
 *     Corpus Christi). Feriado estadual, municipal e horário por empresa ficam
 *     de fora (dívida 37).
 *   - O normal sai das lacunas dos 14 dias ANTES DA ÚLTIMA ENTRADA, e não dos 14
 *     dias antes de agora: o número morto há 20 dias continua tendo normal, e
 *     continua acusado.
 *   - Menos de 10 lacunas: o número não tem normal e não é acusado.
 *   - Piso de 10 h: com 8 h, sobravam dois alarmes à toa em números saudáveis
 *     no histórico de 30 dias. Teto de 24 h: é o que alcança o número de 0 a 12
 *     entradas por dia, cujo limiar passaria de dois dias úteis.
 *
 * O silêncio conta do mais recente entre a última entrada e a VOLTA DA ÚLTIMA
 * QUEDA DE VERDADE depois dela (`quedasDosEventos`: saída de `WORKING` de 5 min
 * ou mais). O ciclo de 50 min do motor, com `STARTING` de 2 s, não é queda e não
 * zera o silêncio. Nunca `last_status_change_at`: o webhook o regrava a cada
 * reconexão (upstream #5522), e o número calado pareceria recém-chegado.
 *
 * ─── Por que ela é injetada em `completarComAEntrada` ────────────────────────
 *
 * `./entrada-atrasada.ts` é importado por `./health.ts`, que um componente
 * "use client" importa (`STATUS_SAUDAVEL`). `quedasDosEventos` mora num módulo
 * de servidor (auditoria, cliente do motor). Importar este arquivo de lá
 * derrubaria o build sem o `tsc` acusar. Por isso a rota do vigia, que já é
 * servidor, passa `medirSilencio` para `completarComAEntrada`, e a chamada
 * acontece lá dentro, depois do veredicto "em dia" do atraso.
 *
 * Sem texto novo: o silêncio devolve o mesmo `detail` com `entradaAtrasada`, e
 * valem o aviso e o cartão que já existem. Régua, números e simulação no
 * desenho da MIA-804 e em `docs/fork/vigia-dos-canais.md`.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { HOLIDAYS_BR_ISO } from "@/lib/lgpd/holidays-br";
import { logger } from "@/lib/logger";
import { FUSO_PADRAO, fusoUtilizavel } from "@/lib/tempo/fusos";

import type { SessaoParaMedir } from "./entrada-atrasada";
import { quedasDosEventos } from "./historico/quedas";

const HORA_MS = 3_600_000;

/** O normal do número sai das entradas destes 14 dias antes da última. */
export const JANELA_DO_NORMAL_MS = 14 * 24 * HORA_MS;
/** Com menos lacunas que isto, o número não tem normal e não é acusado. */
export const MINIMO_DE_LACUNAS = 10;
/** O limiar é este múltiplo do p90 das lacunas... */
export const MULTIPLO_DO_P90 = 2;
/** ...nunca abaixo disto (horas úteis)... */
export const PISO_HORAS = 10;
/** ...nem acima disto (horas úteis). */
export const TETO_HORAS = 24;
/** Horário útil, no fuso da empresa: das 8h às 20h, de segunda a sábado. */
export const INICIO_DO_DIA_UTIL = 8;
export const FIM_DO_DIA_UTIL = 20;

/** Teto da leitura das entradas do normal: o número mais movimentado medido teve 1.600 em 21 dias. */
const TETO_DAS_ENTRADAS = 3000;
/** Teto da leitura dos eventos de status: o ciclo de 50 min dá umas 60 linhas por dia. */
const TETO_DOS_EVENTOS = 1000;
/** Os eventos são lidos desde um pouco antes da última entrada, para a saída de uma queda que volta depois dela. */
const MARGEM_DOS_EVENTOS_MS = 24 * HORA_MS;
/** O contexto da empresa (fuso, demonstração, número de avisos) vale uma rodada do vigia, mais ou menos. */
const VIDA_DO_CONTEXTO_MS = 4 * 60_000;
const EVENTO_DE_STATUS = "channel_session.status_changed";
/** `metadata.historico_importado`: o acervo e a recuperação gravam o passado com `created_at` de agora. */
const SEM_IMPORTADO = JSON.stringify({ historico_importado: "true" });

// ─── As horas úteis ─────────────────────────────────────────────────────────

const formatadores = new Map<string, Intl.DateTimeFormat>();
const DIAS: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

function formatador(fuso: string): Intl.DateTimeFormat {
  let f = formatadores.get(fuso);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone: fuso,
      hourCycle: "h23",
      weekday: "short",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    formatadores.set(fuso, f);
  }
  return f;
}

/** O dia da semana (0 = domingo) e os segundos desde a meia-noite, no relógio do fuso. */
function relogioLocal(ms: number, fuso: string): { dia: number; segundos: number } {
  let dia = 0;
  let h = 0;
  let m = 0;
  let s = 0;
  for (const p of formatador(fuso).formatToParts(ms)) {
    if (p.type === "weekday") dia = DIAS[p.value] ?? 0;
    else if (p.type === "hour") h = Number(p.value);
    else if (p.type === "minute") m = Number(p.value);
    else if (p.type === "second") s = Number(p.value);
  }
  const fracao = (((ms % 1000) + 1000) % 1000) / 1000;
  return { dia, segundos: h * 3600 + m * 60 + s + fracao };
}

const FERIADOS = new Set(HOLIDAYS_BR_ISO);
/** `sv-SE` formata a data como `YYYY-MM-DD`, a chave do calendário. */
const DATA_EM_BRASILIA = new Intl.DateTimeFormat("sv-SE", {
  timeZone: FUSO_PADRAO,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

/**
 * O instante cai num feriado nacional? A data é a de Brasília, como no prazo
 * da LGPD. Das 8h às 20h de qualquer fuso do Brasil (UTC-5 a UTC-2), a data de
 * Brasília é a mesma da empresa.
 */
function ehFeriadoNacional(ms: number): boolean {
  return FERIADOS.has(DATA_EM_BRASILIA.format(ms));
}

/**
 * As horas úteis entre dois instantes, no fuso dado. Anda de borda em borda
 * (8h, 20h), duas por dia: um silêncio de 20 dias custa umas 40 voltas. O
 * feriado nacional é pulado como o domingo. Na troca de horário de verão, a
 * borda daquele dia pode errar uma hora.
 */
export function horasUteisEntre(deMs: number, ateMs: number, fuso: string): number {
  const inicioDoDia = INICIO_DO_DIA_UTIL * 3600;
  const fimDoDia = FIM_DO_DIA_UTIL * 3600;
  let t = deMs;
  let total = 0;
  for (let voltas = 0; t < ateMs && voltas < 10_000; voltas++) {
    const { dia, segundos } = relogioLocal(t, fuso);
    if (dia !== 0 && segundos >= inicioDoDia && segundos < fimDoDia && !ehFeriadoNacional(t)) {
      const fim = t + (fimDoDia - segundos) * 1000;
      total += Math.min(fim, ateMs) - t;
      t = fim;
    } else {
      t += (segundos < inicioDoDia ? inicioDoDia - segundos : 24 * 3600 - segundos + inicioDoDia) * 1000;
    }
  }
  return total / HORA_MS;
}

// ─── A parte pura ───────────────────────────────────────────────────────────

export interface SilencioParaJulgar {
  /** `created_at` (ms) das entradas de verdade: a última e as dos 14 dias antes dela. */
  entradas: readonly number[];
  /** A volta (ms) de cada queda de verdade (`quedasDosEventos`). */
  voltasDeQueda: readonly number[];
  agora: number;
  fuso: string;
}

export type Silencio =
  | { veredicto: "sem_normal"; lacunas: number }
  | {
      veredicto: "calado" | "normal";
      lacunas: number;
      /** De onde o silêncio conta: a última entrada ou a volta da última queda depois dela. */
      inicio: number;
      horasCaladas: number;
      limiarHoras: number;
    };

/** O p90 pela posição: o valor abaixo do qual ficam 90% das lacunas. */
function p90(valores: readonly number[]): number {
  const ordenados = [...valores].sort((a, b) => a - b);
  return ordenados[Math.max(0, Math.ceil(ordenados.length * 0.9) - 1)] ?? 0;
}

/** O limiar do número, em horas úteis: 2 × p90, entre o piso e o teto. */
export function limiarDoSilencio(lacunasEmHorasUteis: readonly number[]): number {
  return Math.min(TETO_HORAS, Math.max(PISO_HORAS, MULTIPLO_DO_P90 * p90(lacunasEmHorasUteis)));
}

/** O número está calado bem fora do normal dele? */
export function julgarSilencio({ entradas, voltasDeQueda, agora, fuso }: SilencioParaJulgar): Silencio {
  const ordenadas = entradas.filter((t) => Number.isFinite(t) && t <= agora).sort((a, b) => a - b);
  const ultima = ordenadas.at(-1);
  if (ultima === undefined) return { veredicto: "sem_normal", lacunas: 0 };

  const doNormal = ordenadas.filter((t) => t >= ultima - JANELA_DO_NORMAL_MS);
  const lacunas: number[] = [];
  for (let i = 1; i < doNormal.length; i++) lacunas.push(horasUteisEntre(doNormal[i - 1]!, doNormal[i]!, fuso));
  if (lacunas.length < MINIMO_DE_LACUNAS) return { veredicto: "sem_normal", lacunas: lacunas.length };

  // Só a volta DEPOIS da última entrada recomeça o silêncio.
  const inicio = voltasDeQueda.reduce((maior, v) => (Number.isFinite(v) && v <= agora && v > maior ? v : maior), ultima);
  const horasCaladas = horasUteisEntre(inicio, agora, fuso);
  const limiarHoras = limiarDoSilencio(lacunas);
  return {
    veredicto: horasCaladas >= limiarHoras ? "calado" : "normal",
    lacunas: lacunas.length,
    inicio,
    horasCaladas,
    limiarHoras,
  };
}

// ─── A leitura ──────────────────────────────────────────────────────────────

interface ContextoDaEmpresa {
  fuso: string;
  demonstracao: boolean;
  numerosDeAvisos: ReadonlySet<string>;
  lidoEm: number;
}

const contextos = new Map<string, ContextoDaEmpresa>();

/** Só para os testes: esquece o fuso e as marcas lidas. */
export function esquecerContextosDasEmpresas(): void {
  contextos.clear();
}

/** Fuso, demonstração e número de avisos da empresa: lidos uma vez por rodada, não uma vez por número. */
async function contextoDaEmpresa(admin: SupabaseClient, organizationId: string, agoraMs: number): Promise<ContextoDaEmpresa> {
  const guardado = contextos.get(organizationId);
  if (guardado && agoraMs - guardado.lidoEm >= 0 && agoraMs - guardado.lidoEm < VIDA_DO_CONTEXTO_MS) return guardado;

  const org = await admin
    .from("organizations")
    .select("timezone, demonstracao")
    .eq("id", organizationId)
    .maybeSingle();
  if (org.error) throw new Error(`organizations: ${org.error.message}`);
  const avisos = await admin
    .from("channel_sessions")
    .select("id, e_numero_de_avisos")
    .eq("organization_id", organizationId)
    .eq("e_numero_de_avisos", true);
  if (avisos.error) throw new Error(`channel_sessions: ${avisos.error.message}`);

  const linha = (org.data ?? {}) as { timezone?: string | null; demonstracao?: boolean | null };
  const marcados = ((avisos.data ?? []) as Array<{ id?: unknown; e_numero_de_avisos?: unknown }>)
    .filter((s) => s.e_numero_de_avisos === true && typeof s.id === "string")
    .map((s) => s.id as string);
  const contexto: ContextoDaEmpresa = {
    fuso: fusoUtilizavel(linha.timezone, FUSO_PADRAO),
    demonstracao: linha.demonstracao === true,
    numerosDeAvisos: new Set(marcados),
    lidoEm: agoraMs,
  };
  contextos.set(organizationId, contexto);
  return contexto;
}

function instante(valor: unknown): number {
  return typeof valor === "string" ? Date.parse(valor) : Number.NaN;
}

/** As entradas de verdade: sem o histórico importado, com carimbo legível. */
function carimbosDasEntradas(linhas: unknown): number[] {
  return ((linhas ?? []) as Array<{ created_at?: unknown; importado?: unknown }>)
    .filter((l) => l.importado !== "true")
    .map((l) => instante(l.created_at))
    .filter(Number.isFinite);
}

export type MedidaDoSilencio =
  | Silencio
  /** Empresa de demonstração ou número de avisos: não é medido. */
  | { veredicto: "fora" }
  /** A leitura falhou: não acusa nem solta. */
  | { veredicto: "sem_medida" };

/**
 * Lê o banco e julga o silêncio de um número por QR de pé. Três leituras: a
 * última entrada, as entradas dos 14 dias antes dela (só `created_at`) e os
 * eventos de status desde pouco antes dela. Nunca lança: erro vira
 * `sem_medida`.
 */
export async function medirSilencio(
  admin: SupabaseClient,
  sessao: SessaoParaMedir,
  agoraMs: number = Date.now(),
): Promise<MedidaDoSilencio> {
  try {
    const contexto = await contextoDaEmpresa(admin, sessao.organization_id, agoraMs);
    if (contexto.demonstracao || contexto.numerosDeAvisos.has(sessao.id)) return { veredicto: "fora" };

    const ultimaLida = await admin
      .from("messages")
      .select("created_at, importado:metadata->>historico_importado")
      .eq("organization_id", sessao.organization_id)
      .eq("channel_session_id", sessao.id)
      .eq("direction", "inbound")
      .not("metadata", "cs", SEM_IMPORTADO)
      .order("created_at", { ascending: false })
      .limit(1);
    if (ultimaLida.error) return { veredicto: "sem_medida" };
    const ultimas = carimbosDasEntradas(ultimaLida.data);
    if (ultimas.length === 0) return { veredicto: "sem_normal", lacunas: 0 };
    const ultima = Math.max(...ultimas);

    const doNormal = await admin
      .from("messages")
      .select("created_at, importado:metadata->>historico_importado")
      .eq("organization_id", sessao.organization_id)
      .eq("channel_session_id", sessao.id)
      .eq("direction", "inbound")
      .not("metadata", "cs", SEM_IMPORTADO)
      .gte("created_at", new Date(ultima - JANELA_DO_NORMAL_MS).toISOString())
      .lte("created_at", new Date(ultima).toISOString())
      .order("created_at", { ascending: false })
      .limit(TETO_DAS_ENTRADAS);
    if (doNormal.error) return { veredicto: "sem_medida" };
    const entradas = carimbosDasEntradas(doNormal.data);
    if (!entradas.includes(ultima)) entradas.push(ultima);

    const eventosLidos = await admin
      .from("event_log")
      .select("id, created_at, payload")
      .eq("organization_id", sessao.organization_id)
      .eq("event_type", EVENTO_DE_STATUS)
      .eq("payload->>channel_session_id", sessao.id)
      .gte("created_at", new Date(ultima - MARGEM_DOS_EVENTOS_MS).toISOString())
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(TETO_DOS_EVENTOS);
    if (eventosLidos.error) return { veredicto: "sem_medida" };
    const eventos = ((eventosLidos.data ?? []) as Array<{ id?: unknown; created_at?: unknown; payload?: unknown }>)
      .filter(
        (e): e is { id: string; created_at: string; payload: Record<string, unknown> } =>
          typeof e.id === "string" &&
          typeof e.created_at === "string" &&
          typeof e.payload === "object" &&
          e.payload !== null,
      )
      .reverse();
    const voltasDeQueda = quedasDosEventos(eventos).map((q) => q.voltaEm.getTime());

    const silencio = julgarSilencio({ entradas, voltasDeQueda, agora: agoraMs, fuso: contexto.fuso });
    if (silencio.veredicto === "calado") {
      // Uma linha por acusação, para medir o ruído depois. Sem telefone, sem nome.
      logger.info("[entrada-calada] número por QR calado fora do normal", {
        motivo: "silencio",
        sessao: sessao.id.slice(0, 8),
        limiarHoras: Math.round(silencio.limiarHoras * 10) / 10,
        horasCaladas: Math.round(silencio.horasCaladas * 10) / 10,
      });
    }
    return silencio;
  } catch {
    // A medida nunca derruba a sonda.
    return { veredicto: "sem_medida" };
  }
}

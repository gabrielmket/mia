/**
 * FORK MIA (MIA-458) — QUAIS NÚMEROS DE CLIENTE ESTÃO FORA DO AR, EM TODAS AS EMPRESAS.
 *
 * ─── O buraco que isto fecha ─────────────────────────────────────────────────
 *
 * O bloco `canais` da `/api/v1/health` (MIA-440) diz QUANTOS números por QR
 * estão fora, nunca QUAIS: a rota é pública. Para saber qual empresa, a ronda
 * lia `channel_sessions` de hora em hora com SQL escrito na hora e a chave que
 * passa por cima do RLS. Aqui fica a leitura revisada, que a ferramenta
 * `plataforma_ver_numeros_fora_do_ar` do MCP de plataforma devolve.
 *
 * ─── Uma régua só para "fora do ar" ──────────────────────────────────────────
 *
 * O recorte é o da saúde (`FILTRO_DOS_NUMEROS_POR_QR_NA_SAUDE`: número por QR,
 * já pareado, não arquivado) e o julgamento de cada número é
 * `julgarNumeroPorQr` (`numeros-por-qr-na-saude.ts`), a mesma conta do
 * `canais.fora_ha_10_min` e do `canais.em_laco_sem_qr`. Por isso o piscar de
 * todo deploy (uns 3 minutos `STOPPED`, até o `session-reconciler` do worker
 * religar) nunca aparece aqui: ele não passa da espera de 10 minutos.
 *
 * Por cima da régua, dois cortes de EMPRESA, como em toda leitura que atravessa
 * empresas: só as operantes (`ehOperante`) e nunca as de demonstração
 * (`organizations.demonstracao`, `lib/demonstracao/fora-das-metricas.ts`). O
 * número fora numa empresa cortada sai só na contagem de `deixados_de_fora`.
 *
 * ─── O aviso da queda ────────────────────────────────────────────────────────
 *
 * `aviso_da_queda.saiu` = o recado da queda deste número (MIA-48,
 * `lib/avisos/aviso-da-queda.ts`) foi marcado DEPOIS do começo desta queda. O
 * aviso não sai para `STARTING` (o estado de todo boot), para o número de avisos
 * da plataforma, para empresa sem grupo ou com o aviso desligado: aí `saiu`
 * fica `false`, que é a verdade ("o cliente não sabe"). `null` = a leitura das
 * marcas falhou e não se sabe.
 *
 * ─── O que sai, e o que nunca sai ────────────────────────────────────────────
 *
 * Saem ids, o nome da empresa, o apelido do canal, o estado e datas. O telefone
 * sai só com os 4 últimos dígitos (`finalDoTelefone`, a mesma régua do recado
 * ao cliente). Nada de conversa: a leitura não toca em mensagem nenhuma.
 *
 * ⚠️ Só lê. Religar sessão é do `session-reconciler` e da pessoa no celular.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { chaveDaQueda, finalDoTelefone } from "@/lib/avisos/aviso-da-queda";
import { ehOperante } from "@/lib/organizacao/operante";

import { PROVIDER_EM_QUE_O_NUMERO_E_A_CONEXAO } from "./capabilities";
import {
  COLUNAS_DOS_NUMEROS_POR_QR_NA_SAUDE,
  ESPERA_ANTES_DE_CONTAR_MIN,
  julgarNumeroPorQr,
  TETO_DOS_NUMEROS_POR_QR,
} from "./numeros-por-qr-na-saude";

/** As colunas da régua da saúde, mais o que diz QUAL número é. O telefone inteiro não sai daqui. */
const COLUNAS = `id,organization_id,display_name,phone_number,e_numero_de_avisos,${COLUNAS_DOS_NUMEROS_POR_QR_NA_SAUDE}`;

/** Quantos ids ou chaves vão em cada `.in(...)`: no máximo uma linha por id ou chave, o teto de cada leitura. */
const LOTE = 100;

interface LinhaDaSessao {
  id: string;
  organization_id: string;
  display_name: string | null;
  phone_number: string | null;
  e_numero_de_avisos: boolean | null;
  status: string | null;
  last_status_change_at: string | null;
  mia_fora_desde: string | null;
  mia_qr_no_episodio: boolean | null;
}

interface LinhaDaEmpresa {
  id: string;
  display_name: string | null;
  status: string | null;
  demonstracao: boolean | null;
}

export interface NumeroForaDoAr {
  canal_id: string;
  organization_id: string;
  empresa: string | null;
  /** O apelido do CANAL (não é nome de contato). `null` = o número não tem nome. */
  canal: string | null;
  /** Só os 4 últimos dígitos. */
  final_do_telefone: string | null;
  /** O status cru da sessão: `FAILED`, `STOPPED`, `STARTING`, `SCAN_QR_CODE`… */
  estado: string | null;
  /** Em `STARTING`/`FAILED` sem ter mostrado QR nesta queda (a régua do `canais.em_laco_sem_qr`). */
  em_laco_sem_qr: boolean;
  fora_desde: string;
  minutos_fora: number;
  /** O número da plataforma que manda os avisos (ele mesmo não recebe recado de queda). */
  numero_de_avisos: boolean;
  /** `null` = a leitura das marcas falhou. */
  aviso_da_queda: { saiu: boolean; em: string | null } | null;
}

export interface NumerosForaDoAr {
  espera_min: number;
  total: number;
  empresas: number;
  em_laco_sem_qr: number;
  /** Fora do ar e o cliente não foi avisado (`aviso_da_queda.saiu: false`). */
  sem_aviso: number;
  /** Números fora do ar em empresas que a leitura corta. */
  deixados_de_fora: { demonstracao: number; empresa_parada: number };
  /** A leitura bateu no teto de linhas: pode haver mais números do que os listados. */
  truncado: boolean;
  numeros: NumeroForaDoAr[];
}

export interface FiltrosDosNumerosForaDoAr {
  organizationId?: string | null;
  /** Só as quedas começadas a partir deste instante. */
  desde?: Date | null;
}

function emLotes<T>(lista: T[]): T[][] {
  const lotes: T[][] = [];
  for (let i = 0; i < lista.length; i += LOTE) lotes.push(lista.slice(i, i + LOTE));
  return lotes;
}

async function lerEmpresas(admin: SupabaseClient, ids: string[]): Promise<Map<string, LinhaDaEmpresa>> {
  const porId = new Map<string, LinhaDaEmpresa>();
  for (const lote of emLotes(ids)) {
    const { data, error } = await admin
      .from("organizations")
      .select("id,display_name,status,demonstracao")
      .in("id", lote)
      .limit(lote.length);
    if (error) throw new Error(`não consegui ler as empresas: ${error.message}`);
    for (const e of (data ?? []) as LinhaDaEmpresa[]) porId.set(e.id, e);
  }
  return porId;
}

/** `<sessão> → quando o recado da queda foi marcado`, ou `null` se a leitura falhar. */
async function lerAvisosDaQueda(admin: SupabaseClient, sessoes: string[]): Promise<Map<string, string> | null> {
  const porSessao = new Map<string, string>();
  const sessaoDaChave = new Map(sessoes.map((id) => [chaveDaQueda(id), id]));
  try {
    for (const lote of emLotes([...sessaoDaChave.keys()])) {
      const { data, error } = await admin
        .from("platform_avisos_enviados")
        .select("chave,enviado_em")
        .in("chave", lote)
        .limit(lote.length);
      if (error) return null;
      for (const m of (data ?? []) as Array<{ chave: string; enviado_em: string }>) {
        const id = sessaoDaChave.get(m.chave);
        if (id) porSessao.set(id, m.enviado_em);
      }
    }
  } catch {
    return null;
  }
  return porSessao;
}

/** Lança se a leitura dos números ou das empresas falhar: lista incompleta não sai como completa. */
export async function lerNumerosForaDoAr(
  admin: SupabaseClient,
  filtros: FiltrosDosNumerosForaDoAr = {},
  agora: Date = new Date(),
): Promise<NumerosForaDoAr> {
  let consulta = admin
    .from("channel_sessions")
    .select(COLUNAS)
    .eq("provider", PROVIDER_EM_QUE_O_NUMERO_E_A_CONEXAO)
    .not("phone_number", "is", null)
    .is("archived_at", null);
  if (filtros.organizationId) consulta = consulta.eq("organization_id", filtros.organizationId);
  const { data, error } = await consulta.limit(TETO_DOS_NUMEROS_POR_QR);
  if (error) throw new Error(`não consegui ler os números: ${error.message}`);
  const sessoes = (data ?? []) as unknown as LinhaDaSessao[];

  const desdeMs = filtros.desde ? filtros.desde.getTime() : null;
  const fora = sessoes.flatMap((s) => {
    const julgado = julgarNumeroPorQr(
      {
        status: s.status,
        last_status_change_at: s.last_status_change_at,
        mia_fora_desde: s.mia_fora_desde,
        mia_qr_no_episodio: s.mia_qr_no_episodio === true,
      },
      agora,
    );
    if (julgado === null || (desdeMs !== null && julgado.desde < desdeMs)) return [];
    return [{ s, julgado }];
  });

  const empresas = await lerEmpresas(admin, [...new Set(fora.map((f) => f.s.organization_id))]);
  const deixados = { demonstracao: 0, empresa_parada: 0 };
  const daLeitura = fora.filter(({ s }) => {
    const e = empresas.get(s.organization_id);
    if (e?.demonstracao === true) {
      deixados.demonstracao++;
      return false;
    }
    if (!ehOperante(e?.status)) {
      deixados.empresa_parada++;
      return false;
    }
    return true;
  });

  const avisos = await lerAvisosDaQueda(
    admin,
    daLeitura.map(({ s }) => s.id),
  );

  const numeros: NumeroForaDoAr[] = daLeitura.map(({ s, julgado }) => {
    const marcado = avisos?.get(s.id) ?? null;
    const marcadoMs = marcado === null ? null : Date.parse(marcado);
    const saiu = marcadoMs !== null && Number.isFinite(marcadoMs) && marcadoMs >= julgado.desde;
    const apelido = typeof s.display_name === "string" ? s.display_name.trim() : "";
    return {
      canal_id: s.id,
      organization_id: s.organization_id,
      empresa: empresas.get(s.organization_id)?.display_name ?? null,
      canal: apelido || null,
      final_do_telefone: finalDoTelefone(s.phone_number),
      estado: s.status,
      em_laco_sem_qr: julgado.emLacoSemQr,
      fora_desde: new Date(julgado.desde).toISOString(),
      minutos_fora: Math.floor((agora.getTime() - julgado.desde) / 60_000),
      numero_de_avisos: s.e_numero_de_avisos === true,
      aviso_da_queda: avisos === null ? null : { saiu, em: saiu ? marcado : null },
    };
  });

  numeros.sort(
    (a, b) =>
      (a.empresa ?? "").localeCompare(b.empresa ?? "", "pt-BR") ||
      a.organization_id.localeCompare(b.organization_id) ||
      a.fora_desde.localeCompare(b.fora_desde) ||
      a.canal_id.localeCompare(b.canal_id),
  );

  return {
    espera_min: ESPERA_ANTES_DE_CONTAR_MIN,
    total: numeros.length,
    empresas: new Set(numeros.map((n) => n.organization_id)).size,
    em_laco_sem_qr: numeros.filter((n) => n.em_laco_sem_qr).length,
    sem_aviso: numeros.filter((n) => n.aviso_da_queda?.saiu === false).length,
    deixados_de_fora: deixados,
    truncado: sessoes.length >= TETO_DOS_NUMEROS_POR_QR,
    numeros,
  };
}

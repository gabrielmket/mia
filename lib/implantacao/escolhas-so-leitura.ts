/**
 * FORK MIA (MIA-414) — AS ESCOLHAS DO UPSTREAM 1.122 A 1.125 QUE O MCP DE
 * PLATAFORMA SÓ LÊ.
 *
 * Seis escolhas que a tela mostra e que ficaram no "Falta no MCP" de
 * `docs/fork/mcp-de-implantacao.md` porque GRAVAR muda o que o cliente final
 * vive (a IA fala sozinha, a ligação é recusada, o menu responde no lugar da
 * IA, o follow-up sai sem o teto de aquecimento). Gravar continua esperando
 * decisão; LER não pede, e a implantação precisa saber como cada empresa está
 * antes de alguém decidir ligar.
 *
 *   - 1.124 (9455, 9456): "Teto do dia só na abordagem" e o teto próprio do
 *     follow-up, por número (`channel_knobs.teto_so_abordagem` e
 *     `followup_daily_cap`);
 *   - 1.125: "Continuar a conversa quando a equipe devolver ao automático", por
 *     agente (`trigger_config.resume_on_handback`), lido em
 *     `plataforma_ver_agentes` por `lerRetomarAoDevolver`, a régua do worker;
 *   - 1.122: "Bloquear chamadas recebidas" da empresa, lido por
 *     `bloqueioDeChamadasLigado` (`lib/organizacao/bloqueio-de-chamadas.ts`);
 *   - 1.124: o menu de atendimento sem IA (`settings.menu_de_atendimento` e o
 *     módulo da instalação);
 *   - 1.123 (#4989): quem da equipe marcou "Não enviar aviso de caso"
 *     (`lib/escalacao/membros-sem-aviso.ts`).
 *
 * Cada leitura usa a função do upstream que o envio usa, para a resposta dizer
 * o que o motor faz, e não o que está escrito no jsonb. Nada aqui grava.
 *
 * Por que os tetos do número não entram em `COLUNAS_DOS_AJUSTES`
 * (`./canal.ts`): aquela lista é relida e mesclada na gravação dos dias da
 * prospecção e da janela de resposta. Ler as duas colunas à parte deixa a
 * gravação exatamente como era.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { PACING_DEFAULTS } from "@/lib/agent-engine/pacing/defaults";
import { menuDeclarado } from "@/lib/atendimento/menu/modelo";
import { membrosSemAvisoDeclarados } from "@/lib/escalacao/membros-sem-aviso";

// ── os tetos do número (1.124, 9455 e 9456) ────────────────────────────────

export interface TetosDoNumeroGravados {
  teto_so_abordagem: boolean | null;
  followup_daily_cap: number | null;
}

/** Os dois tetos de cada número DESTA empresa, pelo id do número. */
export async function lerTetosDosNumeros(
  admin: SupabaseClient,
  orgId: string,
): Promise<Map<string, TetosDoNumeroGravados>> {
  const { data, error } = await admin
    .from("channel_knobs")
    .select("channel_session_id, teto_so_abordagem, followup_daily_cap")
    .eq("organization_id", orgId);
  if (error) throw new Error(`não consegui ler os tetos dos números: ${error.message}`);
  return new Map(
    ((data ?? []) as Array<TetosDoNumeroGravados & { channel_session_id: string }>).map((k) => [
      k.channel_session_id,
      { teto_so_abordagem: k.teto_so_abordagem ?? null, followup_daily_cap: k.followup_daily_cap ?? null },
    ]),
  );
}

export interface TetoSoAbordagemLido {
  /** Ligado: o follow-up de quem já foi abordado não gasta nem espera o teto de aquecimento. */
  ligado: boolean;
  /** Quantos follow-ups o número manda por dia com a opção ligada. Desligada, não é lido. */
  followup_por_dia: number;
  /** `true` quando o número gravou um teto do follow-up próprio. */
  followup_por_dia_proprio: boolean;
}

/**
 * O retrato como o motor lê (`lib/agent-engine/pacing/store.ts`): coluna nula
 * é o padrão, e um teto do follow-up que não é inteiro positivo também (o
 * motor troca pelo padrão para não barrar todo follow-up do número).
 */
export function retratoDoTetoSoAbordagem(gravado: TetosDoNumeroGravados | undefined): TetoSoAbordagemLido {
  const cap = gravado?.followup_daily_cap;
  const proprio: number | null = typeof cap === "number" && Number.isInteger(cap) && cap > 0 ? cap : null;
  return {
    ligado: (gravado?.teto_so_abordagem ?? PACING_DEFAULTS.tetoSoAbordagem) === true,
    followup_por_dia: proprio ?? PACING_DEFAULTS.followupDailyCap,
    followup_por_dia_proprio: proprio !== null,
  };
}

// ── a empresa (1.124; o bloqueio de chamadas da 1.122 é lido direto por ────
// `bloqueioDeChamadasLigado`, de `lib/organizacao/bloqueio-de-chamadas.ts`) ──

export interface MenuDeAtendimentoLido {
  /** A empresa ligou o menu (`ativa: true`) e ele é válido. */
  ligado_na_empresa: boolean;
  /** O módulo está ligado nesta instalação (a outra porta, de quem administra o servidor). */
  modulo_da_instalacao: boolean;
  /** As duas portas abertas: o menu responde a primeira mensagem no lugar da IA. */
  responde_a_primeira_mensagem: boolean;
  /** Quantas opções o menu declarado tem; `null` = nenhum menu válido gravado. */
  opcoes: number | null;
}

/**
 * O menu como a ingestão decide (`lib/atendimento/menu/atender.ts`): menu
 * torto ou inválido é menu desligado, e sem o módulo da instalação ele não
 * toma a mensagem. O texto das boas-vindas e as opções não saem: a leitura é
 * para saber se está ligado.
 */
export function retratoDoMenuDeAtendimento(settings: unknown, moduloDaInstalacao: boolean): MenuDeAtendimentoLido {
  const menu = menuDeclarado(settings);
  const ligado = menu?.ativa === true;
  return {
    ligado_na_empresa: ligado,
    modulo_da_instalacao: moduloDaInstalacao,
    responde_a_primeira_mensagem: ligado && moduloDaInstalacao,
    opcoes: menu ? menu.opcoes.length : null,
  };
}

// ── a equipe (1.123, #4989) ─────────────────────────────────────────────────

/**
 * Quem da equipe ATIVA marcou "Não enviar aviso de caso", só com id e nome.
 * Id marcado que não é de um membro ativo desta empresa não sai: a cadeia do
 * aviso só passa por quem está na equipe.
 */
export function membrosSemAvisoDeCaso(
  settings: unknown,
  membros: ReadonlyArray<{ user_id: string; nome: string | null; ativo: boolean }>,
): Array<{ user_id: string; nome: string | null }> {
  const marcados = membrosSemAvisoDeclarados(settings);
  if (marcados.size === 0) return [];
  return membros.filter((m) => m.ativo && marcados.has(m.user_id)).map((m) => ({ user_id: m.user_id, nome: m.nome }));
}

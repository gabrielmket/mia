/**
 * FORK MIA (MIA-602, dívida 25) · COMO A IA RESPONDE, PARA A EMPRESA INTEIRA.
 *
 * Três escolhas da empresa que valem para todo agente dela, e que a implantação
 * faz no meio do caminho. Cada uma tinha uma rota da tela e nenhuma ferramenta:
 *
 *   o teto de respostas por conversa  `PUT /api/v1/ai/pacing/teto-de-respostas`
 *                                     (`organizations.settings.anti_ban.teto_de_respostas`)
 *   os ajustes de estilo              `PUT /api/v1/ai/style-adjustments`
 *                                     (`org_guardrail_layers`, chave `estilo:<ajuste>`)
 *   a voz das respostas em áudio      `PATCH /api/v1/ai/voz` (`organizations.settings.voz`)
 *
 * Cada gravação é um ESPELHO da rota (a mesma chave, os mesmos limites, a mesma
 * linha de auditoria), com a impressão dela em
 * `tests/unit/mcp-de-implantacao-espelhos.test.ts`. As três diferenças, todas a
 * favor de quem implanta:
 *
 *  - pedido igual ao que está gravado responde `ja_estava` e não escreve;
 *  - `settings` é gravado por `mudarSettingsDaOrganizacao` (comparar-e-trocar),
 *    porque o agente implantador chama ferramentas em paralelo;
 *  - a voz grava SÓ o `voice_id`. O modelo de voz é da plataforma (MIA-262): o
 *    MCP nunca o escolhe, e o que estiver gravado fica.
 *
 * O que NÃO muda aqui: a regra do teto (quem conta, quando pausa), a lista de
 * ajustes de estilo (é fechada no código) e a chave da ElevenLabs (credencial,
 * fora do MCP). A trava de robô do fork tem o PRÓPRIO teto (30 em 60 min,
 * `plataforma_configurar_trava_de_robo`); os dois convivem (PR #119, seção 3.1)
 * e o que bate primeiro para a IA. A leitura mostra os dois lado a lado.
 */
import { z } from "zod";

import {
  CHAVE_DO_TETO_NO_ANTI_BAN,
  SILENCIO_DO_TETO_DE_RESPOSTAS_MINUTOS_MAXIMO,
  knobsDoTetoDeRespostas,
  lerTetoDoAntiBan,
  type TetoDeRespostasKnobs,
} from "@/lib/agent-engine/agent/teto-de-respostas";
import {
  AJUSTES_DE_ESTILO,
  ajusteDaChavePersistida,
  chavePersistidaDoAjuste,
  type AjusteDeEstilo,
} from "@/lib/agent-engine/guardrails/ajustes-de-estilo-da-org";
import { PADRAO_VOICE_ID, normalizarVoiceId } from "@/lib/ai/voz/voice-id";
import { audit } from "@/lib/audit";
import { Recusa } from "@/lib/mcp-plataforma/recusa";
import { lerConfigDaTrava } from "@/lib/trava-de-robo/config";

import { mesmoConteudo, mudarSettingsDaOrganizacao, type Implantacao } from "./base";

// ---------------------------------------------------------------------------
// o teto de respostas por conversa
// ---------------------------------------------------------------------------

/** Os limites da rota (`tetoDaOrganizacaoSchema`), os três obrigatórios, como lá. */
export const tetoDeRespostasPedidoSchema = z.strictObject({
  por_conversa: z.number().int().min(1).max(500),
  janela_minutos: z.number().int().min(1).max(1_440),
  silenciar_minutos: z.number().int().min(0).max(SILENCIO_DO_TETO_DE_RESPOSTAS_MINUTOS_MAXIMO),
});
export type TetoDeRespostasPedido = z.infer<typeof tetoDeRespostasPedidoSchema>;

/**
 * O padrão da INSTALAÇÃO, do mesmo env que o worker lê (a `baseDaInstalacao` da
 * rota, que é local a ela). Ausente ou inválido cai no padrão do arquivo.
 */
function baseDaInstalacao(): TetoDeRespostasKnobs {
  return knobsDoTetoDeRespostas({
    porConversa: Number(process.env.TETO_DE_RESPOSTAS_POR_CONVERSA),
    janelaMinutos: Number(process.env.TETO_DE_RESPOSTAS_JANELA_MIN),
  });
}

const paraResposta = (t: { porConversa: number; janelaMinutos: number; silenciarMinutos: number }) => ({
  por_conversa: t.porConversa,
  janela_minutos: t.janelaMinutos,
  silenciar_minutos: t.silenciarMinutos,
});

function tetoGravado(settings: Record<string, unknown>): unknown {
  const antiBan = settings.anti_ban;
  if (!antiBan || typeof antiBan !== "object") return null;
  return (antiBan as Record<string, unknown>)[CHAVE_DO_TETO_NO_ANTI_BAN] ?? null;
}

function lerTeto(settings: Record<string, unknown>) {
  const gravado = tetoGravado(settings);
  const base = baseDaInstalacao();
  return {
    efetivo: paraResposta(lerTetoDoAntiBan(gravado, base)),
    padrao: paraResposta(lerTetoDoAntiBan(null, base)),
    configurado: gravado !== null,
  };
}

// ---------------------------------------------------------------------------
// os ajustes de estilo
// ---------------------------------------------------------------------------

export type AjustesDeEstiloPedidos = Partial<Record<AjusteDeEstilo, boolean>>;

/** O schema do pedido, montado da lista FECHADA do código: ajuste novo entra sozinho. */
export const ajustesDeEstiloPedidoSchema = z.strictObject(
  Object.fromEntries(AJUSTES_DE_ESTILO.map((a) => [a, z.boolean().optional()])) as Record<
    AjusteDeEstilo,
    z.ZodOptional<z.ZodBoolean>
  >,
);

async function lerEstilo(c: Pick<Implantacao, "admin" | "orgId">): Promise<Record<AjusteDeEstilo, boolean>> {
  const { data, error } = await c.admin
    .from("org_guardrail_layers")
    .select("layer, enabled")
    .eq("organization_id", c.orgId)
    .in("layer", AJUSTES_DE_ESTILO.map(chavePersistidaDoAjuste));
  // A rota responde 500 aqui; a leitura não inventa "desligado" por falha.
  if (error) throw new Error(`não consegui ler os ajustes de estilo: ${error.message}`);
  const escolhas = Object.fromEntries(AJUSTES_DE_ESTILO.map((a) => [a, false])) as Record<AjusteDeEstilo, boolean>;
  for (const linha of (data ?? []) as Array<{ layer: string; enabled: boolean }>) {
    const ajuste = ajusteDaChavePersistida(linha.layer);
    if (ajuste !== null) escolhas[ajuste] = linha.enabled === true;
  }
  return escolhas;
}

// ---------------------------------------------------------------------------
// a voz
// ---------------------------------------------------------------------------

interface VozGravada {
  voice_id?: string;
  model_id?: string;
}

function vozGravada(settings: Record<string, unknown>): VozGravada {
  const voz = settings.voz;
  return voz && typeof voz === "object" ? (voz as VozGravada) : {};
}

// ---------------------------------------------------------------------------
// leitura
// ---------------------------------------------------------------------------

export async function verRespostasDaIa(c: Pick<Implantacao, "admin" | "orgId">, settings: Record<string, unknown>) {
  const trava = await lerConfigDaTrava(c.admin, c.orgId);
  const teto = lerTeto(settings);
  const voz = vozGravada(settings);
  return {
    teto_de_respostas: {
      ...teto,
      // O teto da trava de robô, para quem lê não ajustar um achando que é o outro.
      teto_da_trava_de_robo: trava.lida
        ? {
            ligada: trava.config.ligada,
            respostas: trava.config.teto_respostas,
            janela_minutos: trava.config.teto_janela_minutos,
            ajusta_em: "plataforma_configurar_trava_de_robo",
          }
        : "nao_lido",
    },
    ajustes_de_estilo: await lerEstilo(c),
    voz: {
      voice_id: voz.voice_id ?? null,
      // Sem voice_id (nem o da empresa, nem o próprio do agente), o motor responde em
      // TEXTO mesmo com o áudio ligado na versão (`lib/agent-engine/agent/voz-do-turno.ts`).
      vale: voz.voice_id
        ? "a voz da empresa, para todo agente com áudio ligado que não tem voz própria"
        : "nenhuma: o agente com áudio ligado (voz_enabled) responde em TEXTO até a empresa ter uma voz",
    },
  };
}

// ---------------------------------------------------------------------------
// gravação
// ---------------------------------------------------------------------------

export interface PedidoDeRespostasDaIa {
  teto_de_respostas?: TetoDeRespostasPedido;
  ajustes_de_estilo?: AjustesDeEstiloPedidos;
  voz?: string;
}

type Desfecho = "atualizou" | "ja_estava";

export interface RespostasDaIaGravadas {
  teto_de_respostas?: Desfecho;
  ajustes_de_estilo?: Partial<Record<AjusteDeEstilo, Desfecho>>;
  voz?: Desfecho;
}

/** Confere o pedido INTEIRO antes de qualquer escrita: nada grava pela metade. */
export function conferirPedidoDeRespostasDaIa(pedido: PedidoDeRespostasDaIa): PedidoDeRespostasDaIa {
  const conferido: PedidoDeRespostasDaIa = {};
  if (pedido.teto_de_respostas !== undefined) {
    const t = tetoDeRespostasPedidoSchema.safeParse(pedido.teto_de_respostas);
    if (!t.success) {
      throw new Recusa(
        "`teto_de_respostas` leva os TRÊS campos, como a tela: `por_conversa` (1 a 500), `janela_minutos` (1 a 1440) e " +
          `\`silenciar_minutos\` (0 a ${SILENCIO_DO_TETO_DE_RESPOSTAS_MINUTOS_MAXIMO}; 0 não pausa a conversa, só veta a resposta e avisa). ` +
          `O que veio: ${t.error.issues.map((i) => `${i.path.join(".") || "teto_de_respostas"}: ${i.message}`).join("; ")}.`,
      );
    }
    conferido.teto_de_respostas = t.data;
  }
  if (pedido.ajustes_de_estilo !== undefined) {
    const a = ajustesDeEstiloPedidoSchema.safeParse(pedido.ajustes_de_estilo);
    if (!a.success) {
      throw new Recusa(
        `\`ajustes_de_estilo\` só conhece ${AJUSTES_DE_ESTILO.map((x) => `\`${x}\``).join(", ")} (true ou false). ` +
          `O que veio: ${a.error.issues.map((i) => `${i.path.join(".") || "ajustes_de_estilo"}: ${i.message}`).join("; ")}.`,
      );
    }
    conferido.ajustes_de_estilo = a.data as AjustesDeEstiloPedidos;
  }
  if (pedido.voz !== undefined) {
    const id = normalizarVoiceId(pedido.voz);
    if (!PADRAO_VOICE_ID.test(id)) {
      throw new Recusa(
        "`voz` é o voice_id da ElevenLabs: de 8 a 64 letras, números, `_` ou `-`, sem espaço (ex.: 21m00Tcm4TlvDq8ikWAM). " +
          "Peça ao cliente o id da voz que ele escolheu ouvindo as prévias na tela (IA › Provedores, cartão Voz).",
      );
    }
    conferido.voz = id;
  }
  if (Object.keys(conferido).length === 0) {
    throw new Recusa(
      "Informe ao menos um campo: teto_de_respostas, ajustes_de_estilo ou voz. Para só ver, use plataforma_ver_respostas_da_ia.",
    );
  }
  return conferido;
}

async function gravarTeto(c: Implantacao, teto: TetoDeRespostasPedido): Promise<Desfecho> {
  const { mudou } = await mudarSettingsDaOrganizacao(c.admin, c.orgId, (settings) => {
    if (mesmoConteudo(tetoGravado(settings), teto)) return null;
    const antiBan = settings.anti_ban && typeof settings.anti_ban === "object" ? (settings.anti_ban as Record<string, unknown>) : {};
    return { ...settings, anti_ban: { ...antiBan, [CHAVE_DO_TETO_NO_ANTI_BAN]: { ...teto } } };
  });
  if (!mudou) return "ja_estava";
  await audit({
    action: "ai.teto_de_respostas_updated",
    actorUserId: c.autorUserId,
    organizationId: c.orgId,
    resourceType: "organization",
    resourceId: c.orgId,
    requestId: c.requestId,
    metadata: { ...teto, via: "mcp_plataforma" },
  });
  return "atualizou";
}

async function gravarEstilo(c: Implantacao, pedidos: AjustesDeEstiloPedidos): Promise<Partial<Record<AjusteDeEstilo, Desfecho>>> {
  const atuais = await lerEstilo(c);
  const resultado: Partial<Record<AjusteDeEstilo, Desfecho>> = {};
  for (const ajuste of AJUSTES_DE_ESTILO) {
    const enabled = pedidos[ajuste];
    if (enabled === undefined) continue;
    if (atuais[ajuste] === enabled) {
      resultado[ajuste] = "ja_estava";
      continue;
    }
    const { data, error } = await c.admin
      .from("org_guardrail_layers")
      .upsert(
        { organization_id: c.orgId, layer: chavePersistidaDoAjuste(ajuste), enabled, updated_at: new Date().toISOString() },
        { onConflict: "organization_id,layer" },
      )
      .select("layer, enabled")
      .maybeSingle();
    if (error) throw new Error(`não consegui gravar o ajuste de estilo ${ajuste}: ${error.message}`);
    // Upsert que casa zero linhas volta como sucesso no PostgREST: a guarda da rota.
    if (!data) throw new Error(`nada foi gravado no ajuste de estilo ${ajuste}. Chame de novo.`);
    void audit({
      action: "ai.style_adjustment_changed",
      actorUserId: c.autorUserId,
      organizationId: c.orgId,
      resourceType: "org_guardrail_layers",
      // A chave é (organização, camada): não há uuid a referenciar, como na rota.
      resourceId: null,
      requestId: c.requestId,
      metadata: { ajuste, enabled, via: "mcp_plataforma" },
    });
    resultado[ajuste] = "atualizou";
  }
  return resultado;
}

async function gravarVoz(c: Implantacao, voiceId: string): Promise<Desfecho> {
  const { mudou } = await mudarSettingsDaOrganizacao(c.admin, c.orgId, (settings) => {
    const atual = vozGravada(settings);
    if (atual.voice_id === voiceId) return null;
    // A forma da rota: `voz` passa a ser { voice_id, model_id? }, e o modelo gravado fica.
    return { ...settings, voz: { voice_id: voiceId, ...(atual.model_id ? { model_id: atual.model_id } : {}) } };
  });
  if (!mudou) return "ja_estava";
  void audit({
    action: "ai.voz_settings_updated",
    actorUserId: c.autorUserId,
    organizationId: c.orgId,
    resourceType: "organization",
    resourceId: c.orgId,
    requestId: c.requestId,
    metadata: { voice_id: voiceId, model_id: null, via: "mcp_plataforma" },
  });
  return "atualizou";
}

export async function configurarRespostasDaIa(c: Implantacao, pedido: PedidoDeRespostasDaIa): Promise<RespostasDaIaGravadas> {
  const p = conferirPedidoDeRespostasDaIa(pedido);
  const gravadas: RespostasDaIaGravadas = {};
  if (p.teto_de_respostas) gravadas.teto_de_respostas = await gravarTeto(c, p.teto_de_respostas);
  if (p.ajustes_de_estilo) gravadas.ajustes_de_estilo = await gravarEstilo(c, p.ajustes_de_estilo);
  if (p.voz) gravadas.voz = await gravarVoz(c, p.voz);
  return gravadas;
}

/**
 * FORK MIA (MIA-889) — o DESTINO DE VENDA POR CONTA DO GOOGLE ADS (upstream
 * 1.130, migration 9518), pelo MCP de plataforma
 * (docs/fork/mcp-de-implantacao.md, "O que chegou do upstream 1.130").
 *
 * Quem anuncia em mais de uma conta do Google Ads escolhe, para cada conta, a
 * ação de conversão que recebe a VENDA (negócio ganho) cujo clique veio dela.
 * Na tela é o cartão "Vendas por conta do Google Ads", em Configurações ›
 * Conversões. A gravação é a MESMA da tela: `gravarDestinoDeVendaGoogle`
 * (`lib/conversoes/gravar-destino-venda-google.ts`), com a validação dela.
 *
 * ── Montar não é ligar ────────────────────────────────────────────────────
 *
 * Destino novo NASCE PAUSADO (`enabled: false`) e esta operação nunca liga nem
 * pausa: é montagem (`implantar_configuracao`), como as regras por etapa. Quem
 * liga é uma pessoa, na tela. Destino LIGADO não é editado por aqui (a troca
 * valeria na próxima venda): pause na tela, ajuste aqui e religue.
 *
 * ⚠️ Pausado NÃO é neutro na 9518. O envio (`lib/conversoes/envio.handler.ts`):
 * - a venda cujo clique veio de uma conta com destino pausado fica pendente
 *   (`destino_google_venda_pausado`), em vez de ir para a ação padrão da conexão;
 * - com qualquer destino cadastrado, a venda de negócio sem a conta do clique
 *   fica pendente (`origem_google_do_negocio_ausente`).
 * Por isso a resposta avisa quando a conexão do Google está mandando.
 *
 * Não apaga destino (a tela também não) e não fala com o Google: a ação de
 * conversão tem de existir NA conta citada, e isso não é conferido aqui.
 */
import { audit } from "@/lib/audit";
import { entradaDoDestinoDeVendaGoogle, gravarDestinoDeVendaGoogle } from "@/lib/conversoes/gravar-destino-venda-google";
import { listarDestinosVendaGoogle, type DestinoDeVendaGoogle } from "@/lib/conversoes/destinos-venda-google";
import { Recusa } from "@/lib/mcp-plataforma/recusa";
import { lerEstadoDaConexaoGoogle } from "@/lib/plataformas-de-anuncio/google/estado-da-conexao";

import type { Desfecho, Implantacao } from "./base";

export interface PedidoDeDestinosDeVendaDoGoogle {
  destinos: Array<{
    /** A conta do Google Ads do clique: 10 dígitos, com ou sem hífens. */
    conta: string;
    /** A conta gerente (MCC). Ausente = fica como está (na criação, acesso direto); `null` ou "" tira. */
    conta_gerente?: string | null;
    /** O id numérico da ação de conversão da venda, nessa conta. */
    acao_de_conversao_id: string;
  }>;
}

const COMO_LIGAR =
  "Destino novo nasce PAUSADO. Uma pessoa liga em Configurações › Conversões, no cartão \"Vendas por conta do Google Ads\" (/app/settings/conversoes). " +
  "Ligado, a venda cujo clique veio da conta vai para a ação escolhida, só para negócios ganhos depois de ligar.";

/** A leitura, no vocabulário do MCP. `null` = a leitura falhou (nunca uma lista vazia). */
export async function verDestinosDeVendaDoGoogle(c: Implantacao) {
  let destinos: DestinoDeVendaGoogle[];
  try {
    destinos = await listarDestinosVendaGoogle(c.admin, c.orgId);
  } catch {
    return null;
  }
  return destinos.map(paraResposta);
}

function paraResposta(d: DestinoDeVendaGoogle) {
  return {
    conta: d.googleCustomerId,
    conta_gerente: d.googleLoginCustomerId,
    acao_de_conversao_id: d.googleActionId,
    ligado: d.enabled,
    vale_desde: d.configuredAt,
  };
}

/** Lê pelo esquema da tela; a recusa diz o campo e o formato. */
function lerPeloEsquemaDaTela(
  r: PedidoDeDestinosDeVendaDoGoogle["destinos"][number],
  contaGerente: string | null,
  enabled: boolean,
) {
  const lido = entradaDoDestinoDeVendaGoogle.safeParse({
    google_customer_id: r.conta,
    google_login_customer_id: contaGerente,
    google_action_id: r.acao_de_conversao_id,
    enabled,
  });
  if (lido.success) return lido.data;
  const campo = lido.error.issues[0]?.path[0];
  const qual =
    campo === "google_customer_id"
      ? `\`conta\` «${r.conta}» não é um id de conta do Google Ads: são 10 dígitos, com ou sem hífens (ex.: 123-456-7890)`
      : campo === "google_login_customer_id"
        ? `\`conta_gerente\` «${contaGerente}» não é um id de conta do Google Ads: são 10 dígitos, com ou sem hífens (ex.: 987-654-3210)`
        : `\`acao_de_conversao_id\` «${r.acao_de_conversao_id}» não é o id de uma ação de conversão: só dígitos (ex.: 7123456789)`;
  throw new Recusa(`${qual}. Nada foi gravado.`);
}

export async function garantirDestinosDeVendaDoGoogle(c: Implantacao, pedido: PedidoDeDestinosDeVendaDoGoogle) {
  let existentes: DestinoDeVendaGoogle[];
  try {
    existentes = await listarDestinosVendaGoogle(c.admin, c.orgId);
  } catch {
    throw new Recusa("Não consegui ler os destinos de venda do Google Ads. Nada foi gravado. Tente de novo.");
  }
  const porConta = new Map(existentes.map((d) => [d.googleCustomerId, d]));

  // Tudo é conferido antes da primeira escrita: uma recusa no meio não deixa metade gravada.
  const citadas = new Set<string>();
  const plano = pedido.destinos.map((r) => {
    const conta = lerPeloEsquemaDaTela(r, null, false).google_customer_id;
    if (citadas.has(conta)) {
      throw new Recusa(`A conta ${conta} aparece duas vezes em \`destinos\`. Cada conta tem um destino de venda só. Nada foi gravado.`);
    }
    citadas.add(conta);
    const antes = porConta.get(conta);
    // Campo ausente fica como está; `null` ou "" tira a conta gerente.
    const gerentePedido = r.conta_gerente === undefined ? (antes?.googleLoginCustomerId ?? null) : r.conta_gerente;
    const novo = lerPeloEsquemaDaTela(r, gerentePedido, antes?.enabled ?? false);
    const igual =
      antes !== undefined &&
      antes.googleActionId === novo.google_action_id &&
      (antes.googleLoginCustomerId ?? null) === novo.google_login_customer_id;
    if (antes?.enabled && !igual) {
      throw new Recusa(
        `O destino de venda da conta ${conta} está LIGADO: trocar a ação de conversão ou a conta gerente passaria a valer na próxima venda. ` +
          "Nada foi gravado. Uma pessoa pausa em Configurações › Conversões (\"Vendas por conta do Google Ads\"), você ajusta aqui e ela liga de novo.",
      );
    }
    const desfecho: Desfecho = igual ? "ja_estava" : antes ? "atualizou" : "criou";
    return { novo, desfecho };
  });

  for (const { novo, desfecho } of plano) {
    if (desfecho === "ja_estava") continue;
    const gravado = await gravarDestinoDeVendaGoogle(c.admin, { organizationId: c.orgId, autorUserId: c.autorUserId }, novo);
    if (!gravado.ok) {
      throw new Recusa(
        `Não consegui gravar o destino de venda da conta ${novo.google_customer_id}. ` +
          "Os destinos anteriores a ele na lista já foram gravados; chame de novo com a mesma lista (o que já está responde `ja_estava`).",
      );
    }
    void audit({
      action: "google_ads_purchase_destinations.updated",
      actorUserId: c.autorUserId,
      organizationId: c.orgId,
      resourceType: "google_ads_purchase_destinations",
      resourceId: null,
      requestId: c.requestId,
      metadata: { google_customer_id: novo.google_customer_id, enabled: novo.enabled, via: "mcp_plataforma" },
    });
  }

  const criados = plano.filter((p) => p.desfecho === "criou");
  const google = await lerEstadoDaConexaoGoogle(c.admin, c.orgId);
  const mandando = google.temRefreshToken && Boolean(google.customerId) && google.habilitada;
  const avisos: string[] = [];
  if (mandando && criados.length > 0) {
    avisos.push(
      `A conexão do Google está MANDANDO. Até uma pessoa ligar o destino, a venda cujo clique veio de ${criados
        .map((p) => p.novo.google_customer_id)
        .join(", ")} fica pendente (destino_google_venda_pausado) em vez de ir para a ação padrão da conexão.`,
    );
    if (existentes.length === 0) {
      avisos.push(
        "Este é o primeiro destino da empresa: daqui em diante, a venda de negócio sem a conta do clique registrada fica pendente (origem_google_do_negocio_ausente).",
      );
    }
  }

  return {
    destinos: plano.map(({ novo, desfecho }) => ({
      conta: novo.google_customer_id,
      conta_gerente: novo.google_login_customer_id,
      acao_de_conversao_id: novo.google_action_id,
      ligado: novo.enabled,
      desfecho,
    })),
    como_ligar: COMO_LIGAR,
    ...(avisos.length > 0 ? { avisos } : {}),
  };
}

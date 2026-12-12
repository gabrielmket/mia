/**
 * FORK MIA — os DADOS DA EMPRESA e a DISTRIBUIÇÃO DO ATENDIMENTO de um cliente.
 *
 * ── O caminho da tela que isto reusa ──────────────────────────────────────
 *
 *   dados da empresa   `tenantSchema` (`lib/schemas/settings.ts`), a régua de
 *                      Configurações › Organização (`updateTenant`): nome, razão
 *                      social, CNPJ, país, fuso, idioma, moeda, retenção de
 *                      mídia, encarregado, política de privacidade e o modo de
 *                      venda (B2B ou B2C). O país só entra se tem perfil
 *                      revisado (`paisesOferecidos`), como na tela. Desde o
 *                      upstream 1.74 (0557, #1534) a mesma régua carrega o
 *                      interruptor da limpeza automática de mídia antiga
 *                      (`media_retention_enforced`), e desde a 1.79 a gravação
 *                      da tela mora em `gravarDadosCadastrais`
 *                      (`lib/tenants/dados-cadastrais.ts`): CNPJ repetido vira
 *                      "Este CNPJ já pertence a outra organização.", e é a
 *                      mesma frase aqui. Desde o upstream 1.84 (#2347,
 *                      item 4) TROCAR o país na tela sugere o fuso dele
 *                      (`perfilDoPais(...).fusoDoSugerido`): aqui, `pais`
 *                      novo sem `fuso` leva o fuso sugerido, e a resposta avisa.
 *   distribuição       `atendimentoConfigPatchSchema` e
 *                      `mesclarSettingsDeAtendimento` (`lib/schemas/routing.ts`),
 *                      a mescla de `PATCH /api/v1/settings/routing`: quem recebe
 *                      o cliente novo e o que cada atendente enxerga. Desde o
 *                      upstream 1.70 a mesma régua carrega o modo por menor
 *                      carga (`load`, #1711) e quanto a IA espera depois de uma
 *                      resposta pelo celular (`manual_reply_silence_minutes`,
 *                      #2005).
 *   o art. 15          `art15SettingsSchema` e `art15DoControlador`
 *                      (`lib/legal/art15.ts`), a régua de
 *                      `PATCH /api/v1/settings/art15` (#2356, MIA-553): as
 *                      alíneas a), c) e d) que o relatório de acesso imprime em
 *                      nome do controlador, em `settings.art15`. Vazio vira
 *                      `null` ("não informado pelo controlador").
 *   quem fala          `assinaturaEntradaSchema` e `configAssinatura`
 *                      (`lib/messaging/assinatura.ts`), a régua de
 *                      `PATCH /api/v1/settings/assinatura` (upstream 1.70,
 *                      #2079): o nome de quem fala, em negrito, na linha de cima
 *                      da mensagem que vai ao cliente.
 *
 * ── O que é diferente da tela, e por quê ──────────────────────────────────
 *
 * A tela manda o formulário INTEIRO. A ferramenta recebe só o que muda: o que
 * não veio fica como está, e o que veio igual ao que já está gravado responde
 * "já estava". As duas escritas em `settings` (modo de venda e distribuição) vão
 * por `mudarSettingsDaOrganizacao`, que não pisa em quem gravou no meio.
 */
import { lerOpcaoDaSatisfacao, TEXTO_DA_PERGUNTA_PADRAO } from "@/lib/atendimento/satisfacao";
import { audit } from "@/lib/audit";
import { invalidarOrg } from "@/lib/auth/cache-curto";
import { AI_DECIDE_PADRAO, CHAVE_DAS_AUTOMACOES } from "@/lib/automation/ai-decide-da-org";
// FORK MIA (MIA-48): a chave do aviso da queda do número no grupo do cliente.
import { avisoDaQuedaLigado, CHAVE_DO_AVISO_DA_QUEDA } from "@/lib/avisos/chave-do-aviso-da-queda";
import { gravarMeta } from "@/lib/crm/metas/gravar";
import { lerModoDeVenda } from "@/lib/empresas/modo-de-venda";
import { PRAZO_MAX_MINUTOS, PRAZO_MIN_MINUTOS } from "@/lib/escalacao/devolucao-automatica";
import { art15DoControlador, art15SettingsSchema, type Art15DoControlador } from "@/lib/legal/art15";
import { paisesOferecidos, perfilDoPais } from "@/lib/legal/perfil-do-pais";
import { Recusa } from "@/lib/mcp-plataforma/recusa";
import { assinaturaEntradaSchema, configAssinatura } from "@/lib/messaging/assinatura";
import {
  atendimentoConfigPatchSchema,
  mesclarSettingsDeAtendimento,
  ROUTING_MODES,
  routingConfigSchema,
  type RoutingMode,
} from "@/lib/schemas/routing";
import {
  colegasPodemMexerNaAgendaLigado,
  corPorCanalLigada,
  crmSettingsSchema,
  meetAbertoLigado,
  tagDeContatoNovoDaOrg,
  tagsInternasDaOrg,
  tenantSchema,
} from "@/lib/schemas/settings";
import { configuracaoSchema, lerConfiguracao, type ConfiguracaoDaOperacao } from "@/lib/operacao/regras";
import { normalizarTags, TAMANHO_MAXIMO_DA_TAG } from "@/lib/contacts/tag-normalizada";
import { entradaDaTagDeContatoNovo, mesclarTagDeContatoNovo } from "@/lib/contacts/gravar-tag-de-contato-novo";
import { ehContatoInterno } from "@/lib/contacts/tags-internas";
import { DEFAULT_VISIBILITY_MODE } from "@/lib/auth/types";
import { fusoGravavel } from "@/lib/tempo/fuso-gravavel";
import { fusoUtilizavel } from "@/lib/tempo/fusos";

import {
  mesmoConteudo,
  mudarSettingsDaOrganizacao,
  type Desfecho,
  type Implantacao,
  type OrganizacaoDaImplantacao,
} from "./base";
import { retratoDaOperacaoDoDia, retratoDoAvisoDeMensagem, retratoDoAvisoDeTransferencia } from "./aviso-e-operacao-do-dia";
import {
  conferirMetasPorVendedor,
  gravarMetasPorVendedor,
  type MetaDoVendedorGravada,
  type PedidoDeMetaDoVendedor,
} from "./metas-por-vendedor";

export interface PedidoDeEmpresa {
  nome?: string;
  razao_social?: string;
  cnpj?: string | null;
  pais?: string | null;
  fuso?: string;
  idioma?: string;
  moeda?: string;
  modo_de_venda?: "b2b" | "misto" | "b2c";
  dias_de_retencao_de_midia?: number;
  /**
   * A limpeza automática de mídia antiga (upstream 0557): ligada, a limpeza
   * diária apaga a mídia das conversas e o anexo de nota interna mais velhos que
   * `dias_de_retencao_de_midia`. Nasce ligada em toda empresa.
   */
  limpeza_automatica_de_midia?: boolean;
  email_do_encarregado?: string | null;
  politica_de_privacidade_url?: string | null;
  /**
   * FORK MIA (9030): a META DO MÊS da empresa inteira (faturamento dos ganhos,
   * `sales_targets` com a métrica `receita_total`, sem pessoa nem agente). É ela
   * que vira a barra do painel "Meta do mês" e a linha da meta no montador.
   * `mes` ausente = o mês corrente no fuso da empresa. Grava pelo mesmo upsert
   * da tela de Desempenho (`lib/crm/metas/gravar.ts`).
   */
  meta_do_mes?: { valor_cents: number; mes?: string };
  /**
   * Upstream 1.119 (9410, MIA-442): a META DE VENDAS DE CADA VENDEDOR
   * (`crm_metas.vendedor_id`), a da tela Metas (`definirMetaMensal`), pelo
   * espelho de `./metas-por-vendedor.ts`. O vendedor é dito pelo nome completo
   * ou pelo e-mail de quem está na equipe; o lote inteiro é conferido antes.
   */
  metas_por_vendedor?: PedidoDeMetaDoVendedor[];
  /**
   * MIA-553: as alíneas a), c) e d) do art. 15.º, n.º 1 do RGPD que o relatório
   * de acesso imprime em nome do controlador (`settings.art15`). Texto LEGAL DO
   * CLIENTE: grava-se só o que veio, como veio. Alínea ausente fica como está;
   * `null` ou vazio apaga (volta a "não informado pelo controlador").
   */
  art15?: Partial<Record<keyof Art15DoControlador, string | null>>;
}

/** A frase de `updateTenant` para o CNPJ que já é de outra organização (índice único). */
export const FRASE_DO_CNPJ_EM_USO = "Este CNPJ já pertence a outra organização.";

const ROTULO: Record<string, string> = {
  display_name: "nome",
  legal_name: "razão social",
  cnpj: "CNPJ",
  country: "país",
  timezone: "fuso",
  locale: "idioma",
  currency: "moeda",
  media_retention_days: "retenção de mídia",
  media_retention_enforced: "limpeza automática de mídia",
  dpo_email: "e-mail do encarregado",
  privacy_policy_url: "política de privacidade",
  modo_de_venda: "modo de venda",
  art15: "alíneas do art. 15",
};

/**
 * As alíneas depois do pedido: só as que VIERAM mudam, pela régua da rota
 * (`art15SettingsSchema`: `trim` e o teto de cada uma; vazio vira `null`).
 */
function alineasDepoisDoPedido(
  atuais: Art15DoControlador,
  pedido: NonNullable<PedidoDeEmpresa["art15"]>,
): Art15DoControlador {
  const lido = art15SettingsSchema.safeParse(pedido);
  if (!lido.success) {
    throw new Recusa(
      "As alíneas do art. 15 não passaram na conferência: `finalidades` e `destinatarios` aceitam até 2000 caracteres, " +
        "`prazo_conservacao` até 500. Mande o texto que o cliente escreveu, sem resumir por conta própria: se não cabe, peça a ele uma versão mais curta.",
    );
  }
  const novo = { ...atuais };
  for (const chave of ["finalidades", "destinatarios", "prazo_conservacao"] as const) {
    if (chave in pedido) novo[chave] = lido.data[chave] || null;
  }
  return novo;
}

export async function configurarEmpresa(
  c: Implantacao,
  org: OrganizacaoDaImplantacao,
  pedido: PedidoDeEmpresa,
): Promise<{ desfecho: Desfecho; mudancas: string[]; empresa: Record<string, unknown>; avisos: string[] }> {
  const avisos: string[] = [];
  // MIA-102: a régua da gravação (`fusoGravavel`), a mesma de `tenantSchema`:
  // o nome tem de existir no `Intl` e no Postgres, na grafia da base IANA.
  if (pedido.fuso !== undefined && !fusoGravavel(pedido.fuso)) {
    throw new Recusa(
      `"${pedido.fuso}" não é um fuso horário válido. Use o nome da região, sem acento (ex.: "America/Sao_Paulo", "America/Manaus", "Europe/Lisbon").`,
    );
  }
  const pais = pedido.pais === undefined ? org.country : pedido.pais;
  if (pais && !paisesOferecidos().some((p) => p.codigo === pais)) {
    throw new Recusa(
      `País sem perfil revisado: "${pais}". Os países oferecidos são: ${paisesOferecidos().map((p) => p.codigo).join(", ")}.`,
    );
  }

  // .82 (upstream 1.84, #2347 item 4): trocar o país SUGERE o fuso dele, como o
  // seletor da tela. Só na TROCA e só sem `fuso` no pedido: quem manda o fuso
  // escolhe, e a empresa que já estava no país fica com o fuso gravado.
  const paisTrocado = pedido.pais !== undefined && pedido.pais !== null && pedido.pais !== (org.country ?? null);
  const fusoDoPais = paisTrocado && pedido.fuso === undefined ? perfilDoPais(pedido.pais).fusoDoSugerido : undefined;

  // MIA-442: as metas dos vendedores são conferidas ANTES de qualquer escrita
  // (vendedor ambíguo ou fora da equipe não deixa a empresa meio gravada).
  const metasConferidas =
    pedido.metas_por_vendedor !== undefined
      ? await conferirMetasPorVendedor(
          c,
          pedido.metas_por_vendedor,
          // MIA-650: o gravado pode ser torto (de antes da régua) e o `Intl`
          // lança; aqui ele vale Brasília e a recusa que ensina sai logo abaixo,
          // no `tenantSchema`, antes de qualquer escrita.
          mesCorrenteNoFuso(fusoUtilizavel(pedido.fuso, fusoDoPais, org.timezone)),
        )
      : null;

  // O formulário inteiro, como a tela o mandaria: o que está gravado, com o
  // pedido por cima. É ele que passa pela régua da tela.
  const lido = tenantSchema.safeParse({
    display_name: pedido.nome ?? org.display_name,
    legal_name: pedido.razao_social ?? org.legal_name,
    cnpj: pedido.cnpj === undefined ? org.cnpj : pedido.cnpj,
    country: pais ?? null,
    timezone: pedido.fuso ?? fusoDoPais ?? org.timezone,
    locale: pedido.idioma ?? org.locale,
    currency: pedido.moeda ?? org.currency ?? "BRL",
    media_retention_days: pedido.dias_de_retencao_de_midia ?? org.media_retention_days ?? 365,
    // O schema da tela exige o interruptor desde a 1.74 (0557): vai o pedido, ou
    // o que está gravado (padrão do banco: ligado).
    media_retention_enforced: pedido.limpeza_automatica_de_midia ?? org.media_retention_enforced,
    dpo_email: pedido.email_do_encarregado === undefined ? org.dpo_email : pedido.email_do_encarregado,
    privacy_policy_url:
      pedido.politica_de_privacidade_url === undefined ? org.privacy_policy_url : pedido.politica_de_privacidade_url,
    modo_de_venda: pedido.modo_de_venda ?? lerModoDeVenda(org.settings),
  });
  if (!lido.success) {
    const dicas: Record<string, string> = {
      display_name: "`nome` precisa de 1 a 120 caracteres.",
      legal_name: "`razao_social` precisa de 1 a 200 caracteres.",
      cnpj: "`cnpj` aceita até 20 caracteres (ex.: \"00.000.000/0001-00\").",
      locale: "`idioma` aceita os idiomas que a interface serve (ex.: \"pt-BR\", \"es\").",
      currency: "`moeda` aceita as moedas servidas (ex.: \"BRL\", \"USD\", \"EUR\").",
      media_retention_days: "`dias_de_retencao_de_midia` vai de 30 a 3650.",
      dpo_email: "`email_do_encarregado` precisa ser um e-mail.",
      privacy_policy_url: "`politica_de_privacidade_url` precisa ser um endereço completo (https://...).",
      country: "`pais` usa duas letras maiúsculas (ex.: \"BR\").",
      // MIA-102: sem `fuso` no pedido, vai o gravado; se ELE é o inválido
      // (gravado antes da régua), a empresa só sai do lugar com um fuso novo.
      timezone:
        "o fuso gravado na empresa não é um fuso horário válido: mande `fuso` junto (ex.: \"America/Sao_Paulo\", \"America/Manaus\", \"Europe/Lisbon\").",
    };
    throw new Recusa(
      "Os dados da empresa não passaram na conferência:\n- " +
        [...new Set(lido.error.issues.map((i) => dicas[String(i.path[0])] ?? `${i.path.join(".")}: ${i.message}`))].join("\n- "),
    );
  }
  const d = lido.data;

  const colunas: Record<string, unknown> = {};
  const comparar: Array<[string, unknown, unknown]> = [
    ["display_name", org.display_name, d.display_name],
    ["legal_name", org.legal_name, d.legal_name],
    ["cnpj", org.cnpj ?? null, d.cnpj ?? null],
    ["country", org.country ?? null, d.country ?? null],
    ["timezone", org.timezone, d.timezone],
    ["locale", org.locale, d.locale],
    ["currency", org.currency ?? "BRL", d.currency],
    ["media_retention_days", org.media_retention_days ?? 365, d.media_retention_days],
    ["media_retention_enforced", org.media_retention_enforced, d.media_retention_enforced],
    ["dpo_email", org.dpo_email ?? null, d.dpo_email ?? null],
    ["privacy_policy_url", org.privacy_policy_url ?? null, d.privacy_policy_url ?? null],
  ];
  for (const [coluna, atual, novo] of comparar) {
    if (atual !== novo) colunas[coluna] = novo;
  }
  const mudancas = Object.keys(colunas).map((k) => ROTULO[k] ?? k);

  // O modo de venda mora em `settings`, e só é gravado quando MUDA: é a regra
  // da tela, para o salvamento de todo dia não tocar no jsonb.
  const modoMudou = d.modo_de_venda !== lerModoDeVenda(org.settings);
  if (modoMudou) mudancas.push(ROTULO.modo_de_venda!);

  // MIA-553: as alíneas do art. 15 moram em `settings.art15`, como na rota.
  if (pedido.art15 !== undefined && Object.keys(pedido.art15).length === 0) {
    throw new Recusa(
      'Em `art15`, mande ao menos uma alínea: `finalidades`, `destinatarios` ou `prazo_conservacao`, com o texto do cliente (ex.: { "art15": { "prazo_conservacao": "<o texto que o cliente escreveu>" } }).',
    );
  }
  const art15Antes = art15DoControlador(org.settings);
  const art15Pedido = pedido.art15 !== undefined ? alineasDepoisDoPedido(art15Antes, pedido.art15) : null;
  const art15Mudou = art15Pedido !== null && !mesmoConteudo(art15Antes, art15Pedido);
  if (art15Mudou) mudancas.push(ROTULO.art15!);
  let art15Gravado: Art15DoControlador | null = art15Pedido;

  if (mudancas.length > 0) {
    // Upstream v1.9x (updateTenant): o cache curto do estado da organização cai
    // antes e depois da gravação, para nenhuma requisição deste processo seguir
    // com o nome, o fuso ou o país de antes até o TTL.
    invalidarOrg(c.orgId);
    try {
      await mudarSettingsDaOrganizacao(
        c.admin,
        c.orgId,
        (settings) => {
          if (!modoMudou && !art15Mudou) return null;
          const novo: Record<string, unknown> = { ...settings, ...(modoMudou ? { modo_de_venda: d.modo_de_venda } : {}) };
          if (art15Mudou && pedido.art15) {
            // Sobre o que está gravado AGORA (a releitura do comparar e trocar), não sobre a leitura do começo.
            art15Gravado = alineasDepoisDoPedido(art15DoControlador(settings), pedido.art15);
            novo.art15 = art15Gravado;
          }
          return novo;
        },
        colunas,
      );
    } catch (err) {
      // CNPJ é único na instalação (desde a 1.79, `gravarDadosCadastrais` dá a
      // mesma frase), em vez do texto do Postgres.
      if ((err as { code?: string } | null)?.code === "23505") throw new Recusa(`${FRASE_DO_CNPJ_EM_USO} Confira o número e chame de novo.`);
      throw err instanceof Error ? err : new Error(`não consegui gravar os dados da empresa: ${(err as { message?: string })?.message ?? "erro"}`);
    }
    invalidarOrg(c.orgId);
    if (fusoDoPais !== undefined && colunas.timezone === fusoDoPais) {
      avisos.push(
        `O país mudou e o fuso acompanhou: ${fusoDoPais} (o sugerido para o país, como na tela). ` +
          "É o fuso das jornadas, da agenda e das datas que saem para o cliente. Para outro fuso, chame de novo com `fuso`.",
      );
    }
    if (colunas.media_retention_enforced === true) {
      avisos.push(
        `A limpeza automática de mídia antiga ficou LIGADA: a partir da próxima limpeza diária, a mídia das conversas e o anexo de nota interna com mais de ${d.media_retention_days} dias são apagados, sem volta. ` +
          "A nota e a mensagem continuam; só o arquivo sai.",
      );
    }
    if (colunas.media_retention_enforced === false) {
      avisos.push("A limpeza automática de mídia antiga ficou DESLIGADA: a mídia das conversas deixa de ser apagada por idade e o armazenamento passa a crescer sem teto.");
    }
    void audit({
      action: "org.updated",
      actorUserId: c.autorUserId,
      organizationId: c.orgId,
      resourceType: "organization",
      resourceId: c.orgId,
      requestId: c.requestId,
      metadata: {
        fields_changed: [...Object.keys(colunas), ...(modoMudou ? ["modo_de_venda"] : []), ...(art15Mudou ? ["art15"] : [])],
        via: "mcp_plataforma",
      },
    });
    if (art15Mudou) {
      // A linha da rota (`org.art15_updated`), com os três textos: a pergunta da
      // trilha é "o que o controlador DECLAROU quando". Não é dado de titular.
      void audit({
        action: "org.art15_updated",
        actorUserId: c.autorUserId,
        organizationId: c.orgId,
        resourceType: "organization",
        resourceId: c.orgId,
        requestId: c.requestId,
        metadata: { ...art15Gravado, via: "mcp_plataforma" },
      });
      if ((d.country ?? "BR") === "BR") {
        avisos.push(
          "As alíneas do art. 15 são do RGPD (fora do Brasil). Ficaram gravadas e o relatório de acesso as lê, mas a tela só mostra o cartão delas para empresa com país fora do Brasil.",
        );
      }
    }
    await c.admin
      .rpc("emit_event", {
        p_event_type: "org.updated",
        p_entity_kind: "organization",
        p_entity_id: c.orgId,
        p_payload: { organization_id: c.orgId },
        p_metadata: { request_id: c.requestId },
        p_organization_id: c.orgId,
      })
      .then(({ error }) => {
        if (error) console.error("[implantacao/empresa] emit_event failed", error.message);
      });
  }

  let metaDoMes: { mes: string; valor_cents: number } | null = null;
  if (pedido.meta_do_mes) {
    const r = await garantirMetaDoMes(c, d.timezone, pedido.meta_do_mes);
    metaDoMes = { mes: r.mes, valor_cents: r.valor_cents };
    if (r.mudou) mudancas.push("meta do mês");
  }

  let metasDosVendedores: MetaDoVendedorGravada[] | null = null;
  if (metasConferidas !== null) {
    metasDosVendedores = await gravarMetasPorVendedor(c, metasConferidas);
    if (metasDosVendedores.some((m) => m.desfecho !== "ja_estava")) mudancas.push("metas por vendedor");
  }

  return {
    desfecho: mudancas.length > 0 ? "atualizou" : "ja_estava",
    mudancas,
    empresa: {
      nome: d.display_name,
      razao_social: d.legal_name,
      cnpj: d.cnpj ?? null,
      pais: d.country ?? null,
      fuso: d.timezone,
      idioma: d.locale,
      moeda: d.currency,
      modo_de_venda: d.modo_de_venda,
      dias_de_retencao_de_midia: d.media_retention_days,
      limpeza_automatica_de_midia: d.media_retention_enforced,
      ...(metaDoMes ? { meta_do_mes: metaDoMes } : {}),
      ...(metasDosVendedores ? { metas_por_vendedor: metasDosVendedores } : {}),
      ...(art15Gravado ? { art15: art15Gravado } : {}),
    },
    avisos,
  };
}

/** AAAA-MM de hoje no fuso da empresa. */
export function mesCorrenteNoFuso(fuso: string, agora: Date = new Date()): string {
  const partes = new Intl.DateTimeFormat("en-CA", { timeZone: fuso, year: "numeric", month: "2-digit" }).formatToParts(
    agora,
  );
  const ano = partes.find((p) => p.type === "year")?.value ?? String(agora.getUTCFullYear());
  const mes = partes.find((p) => p.type === "month")?.value ?? String(agora.getUTCMonth() + 1).padStart(2, "0");
  return `${ano}-${mes}`;
}

/**
 * FORK MIA (9030) — a meta do mês da empresa inteira (receita dos ganhos).
 * "Garantir": a mesma meta já gravada responde sem escrever; outra, regrava pelo
 * upsert da tela (`lib/crm/metas/gravar.ts`).
 */
export async function garantirMetaDoMes(
  c: Implantacao,
  fuso: string,
  pedido: { valor_cents: number; mes?: string },
  agora: Date = new Date(),
): Promise<{ mudou: boolean; mes: string; valor_cents: number }> {
  if (!Number.isInteger(pedido.valor_cents) || pedido.valor_cents <= 0) {
    throw new Recusa(
      "`meta_do_mes.valor_cents` precisa ser um número inteiro de centavos, maior que zero (ex.: 10000000 para R$ 100.000,00).",
    );
  }
  const mes = pedido.mes ?? mesCorrenteNoFuso(fuso, agora);
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(mes)) {
    throw new Recusa(`\`meta_do_mes.mes\` usa AAAA-MM (ex.: "2026-10"); veio "${mes}".`);
  }
  const { data: atual, error: erroDeLeitura } = await c.admin
    .from("sales_targets")
    .select("id, alvo_cents")
    .eq("organization_id", c.orgId)
    .eq("periodo", `${mes}-01`)
    .eq("metrica", "receita_total")
    .is("user_id", null)
    .is("agent_id", null)
    .maybeSingle();
  if (erroDeLeitura) throw new Error(`não consegui ler a meta: ${erroDeLeitura.message}`);
  if (atual && Number((atual as { alvo_cents: number | string | null }).alvo_cents) === pedido.valor_cents) {
    return { mudou: false, mes, valor_cents: pedido.valor_cents };
  }
  const { error } = await gravarMeta(c.admin, {
    organizationId: c.orgId,
    periodo: mes,
    metrica: "receita_total",
    alvo_cents: pedido.valor_cents,
    created_by: c.autorUserId,
  });
  if (error) throw new Error(`não consegui gravar a meta do mês: ${error.message}`);
  void audit({
    action: "org.updated",
    actorUserId: c.autorUserId,
    organizationId: c.orgId,
    resourceType: "organization",
    resourceId: c.orgId,
    requestId: c.requestId,
    metadata: { fields_changed: ["meta_do_mes"], mes, via: "mcp_plataforma" },
  });
  return { mudou: true, mes, valor_cents: pedido.valor_cents };
}

// ---------------------------------------------------------------------------
// distribuição do atendimento
// ---------------------------------------------------------------------------

/** Quem fala, em negrito, na linha de cima da mensagem (`organizations.settings.assinatura_mensagens`). */
export interface PedidoDeAssinatura {
  /** Assina as mensagens das pessoas da equipe com o nome de quem respondeu. */
  atendentes?: boolean;
  /** Assina as mensagens da IA com `nome_da_ia`. */
  ia?: boolean;
  nome_da_ia?: string;
  /**
   * .86 (upstream 1.88, #3318): com `ia` ligada, cada agente assina com o
   * PRÓPRIO nome, e não com `nome_da_ia`. Ausente mantém o gravado, como a rota.
   */
  nome_de_cada_agente?: boolean;
}

interface AssinaturaGravada {
  humanos: boolean;
  ia: boolean;
  nome_ia: string;
  por_agente?: boolean;
}

export interface PedidoDeAtendimento {
  /**
   * `manual`: alguém assume cada conversa. `round_robin`: rodízio entre quem
   * está de plantão. `load`: vai para quem está com MENOS conversas, e o rodízio
   * desempata (upstream 1.70, #1711).
   */
  modo?: RoutingMode;
  /** O que o papel Atendente enxerga: tudo, o que é dele e o que não tem dono, ou só o que é dele. */
  visibilidade?: "all" | "own_and_unassigned" | "own";
  /** Minutos sem sinal de uma pessoa até a conversa voltar para a IA. `null` = nunca volta sozinha. */
  devolver_para_a_ia_apos_minutos?: number | null;
  conversa_fica_com_quem_atendeu?: boolean;
  /**
   * Minutos que a IA fica calada depois que alguém da equipe responde por FORA
   * do sistema (pelo celular). `null` = o padrão de 60 (upstream 1.70, #2005).
   */
  ia_espera_apos_resposta_pelo_celular_minutos?: number | null;
  /** Só as chaves que vieram mudam (upstream 1.70, #2079). */
  assinatura?: PedidoDeAssinatura;
  /**
   * O freio da empresa para o passo "a IA decide" das automações (upstream
   * 1.76, #2367): `false` faz toda ação `ai_decide` da empresa parar sem
   * consultar o modelo. Mora em `settings.automacoes.ai_decide`, padrão ligado.
   */
  ia_decide_nas_automacoes?: boolean;
  /**
   * .81 — "Atendentes podem mexer na agenda dos colegas" (upstream 1.80, #978):
   * `settings.colegas_podem_mexer_na_agenda`, ligado por padrão (só o `false`
   * gravado desliga). A função do upstream (`fn_definir_colegas_podem_mexer_na_agenda`)
   * exige sessão com a verificação em duas etapas; o token não tem sessão, e a
   * gravação é a mescla da chave de topo, pelo servidor, com a auditoria dela.
   */
  colegas_podem_mexer_na_agenda?: boolean;
  /**
   * .81 — "Google Meet já com acesso aberto" (upstream 1.81, #2063, 0648):
   * `settings.google_meet_acesso_aberto`, desligado por padrão (só o `true`
   * liga). Mesma razão da opção de cima para gravar pelo servidor.
   */
  google_meet_com_acesso_aberto?: boolean;
  /**
   * .86 (upstream 1.88, #2988, 0 migration): a conversa que o RODÍZIO entregou e
   * ninguém respondeu no prazo volta para a fila (`routing.unanswered_return_minutes`,
   * cron `rodizio-devolucao`). `null` desliga, o padrão. Sem tela no upstream.
   */
  devolver_a_fila_sem_resposta_minutos?: number | null;
  /**
   * .86 (upstream 1.87, #2593): o telefone que o cliente diz numa conversa entra
   * SOZINHO na ficha que está SEM número (`settings.crm.telefone_de_ficha_vazia`),
   * em vez de virar proposta. Nasce desligada; nunca troca o número de quem tem.
   */
  telefone_de_ficha_vazia?: boolean;
  /**
   * .86 (upstream 1.88, refs #2353): as ETIQUETAS DE CONTATO INTERNO
   * (`settings.crm.internal_contact_tags`): o contato com uma delas (equipe,
   * sócio, família, fornecedor) não vira card no funil e a IA não responde a ele;
   * a conversa segue no Inbox. A lista INTEIRA; `[]` tira todas.
   */
  etiquetas_de_contato_interno?: string[];
  /**
   * FORK MIA (MIA-48): o aviso no grupo do cliente quando o número de WhatsApp
   * dele cai e quando volta (`lib/avisos/aviso-da-queda.ts`). Chave de topo
   * `settings.aviso_da_queda_do_numero`, ligada por padrão (só o `false` gravado
   * desliga); sem grupo de avisos, ligada não manda nada.
   */
  aviso_da_queda_do_numero?: boolean;
  /**
   * Upstream 1.112 (#4023, 9352): a PESQUISA DE SATISFAÇÃO do encerramento
   * (`settings.satisfacao`): ao fechar o atendimento, o cliente recebe UMA
   * pergunta de 1 a 5 no WhatsApp. Nasce desligada. Só as chaves que vieram
   * mudam; a mescla é a de `PATCH /api/v1/settings/atendimento`.
   */
  pesquisa_de_satisfacao?: { ligado?: boolean; janela_horas?: number; pergunta?: string };
  /**
   * Upstream 1.119 — o PRIMEIRO NOME DO CLIENTE no aviso de transferência que vai
   * ao número de avisos da EQUIPE (`settings.crm.aviso_transferencia_com_nome`,
   * a ação `definirNomeNaTransferencia`). Ausente no banco = DESLIGADO, por
   * decisão de privacidade: o aviso padrão leva só o link. Não muda nada do que
   * o cliente final recebe.
   */
  aviso_de_transferencia_com_nome?: boolean;
  /**
   * Upstream 1.119 — a OPERAÇÃO DO DIA (`settings.operacao_do_dia`, rota
   * `PATCH /api/v1/operacao/configuracao`): as etiquetas de conversa de cada
   * seção da tela, os pedaços de nome de etapa que contam como proposta e o
   * relatório diário. A mescla é a da rota: etiquetas e relatório chave a
   * chave, `etapas_de_proposta` substitui a lista.
   */
  operacao_do_dia?: {
    etiquetas?: { produto?: string; projeto?: string; reclamacao?: string; urgente?: string };
    etapas_de_proposta?: string[];
    relatorio?: { ligado?: boolean; hora?: number };
  };
  /**
   * Upstream 1.117 (#4094, MIA-442) — a COR POR CANAL no aviso de mensagem nova
   * (`settings.notificacoes.cor_por_canal`, a ação `definirCorPorCanal` de
   * Configurações › Notificações). Ligada quando nada está gravado. Só visual,
   * para a equipe: o cliente final não vê nada diferente.
   */
  cor_por_canal_no_aviso?: boolean;
  /**
   * Upstream 1.131/1.132 (9611, #5441, MIA-898) — a TAG DE CONTATO NOVO
   * (`settings.crm.tag_de_contato_novo`, a ação `definirTagDeContatoNovo` de
   * Configurações › Tags): a etiqueta que a ficha recebe ao NASCER. Vazio
   * desliga (a chave sai). A entrada e a mescla são as da tela
   * (`lib/contacts/gravar-tag-de-contato-novo.ts`).
   */
  tag_de_contato_novo?: string;
}

/** O freio do `ai_decide` como o motor o lê (`aiDecideLigado`): só `false` gravado desliga. */
export function iaDecideLigadaNa(settings: Record<string, unknown>): boolean {
  const automacoes = settings[CHAVE_DAS_AUTOMACOES];
  if (!automacoes || typeof automacoes !== "object" || Array.isArray(automacoes)) return AI_DECIDE_PADRAO;
  const bruto = (automacoes as Record<string, unknown>).ai_decide;
  return typeof bruto === "boolean" ? bruto : AI_DECIDE_PADRAO;
}

export async function configurarAtendimento(
  c: Implantacao,
  pedido: PedidoDeAtendimento,
): Promise<{ desfecho: Desfecho; mudancas: string[]; atendimento: Record<string, unknown>; avisos?: string[] }> {
  let mudancas: string[] = [];
  let retrato: Record<string, unknown> = {};
  // O que cada metade gravou, para a auditoria de cada uma sair com o nome que
  // a rota dela dá (`routing.config_changed` e `settings.message_signature_updated`).
  let distribuicao: Record<string, unknown> = {};
  let mudouDistribuicao = false;
  // `as` no inicializador: sem ele o TypeScript estreita para `null` e não vê a escrita feita dentro da função de mescla.
  let assinaturaGravada = null as AssinaturaGravada | null;
  let iaDecideGravada = null as boolean | null;
  let colegasGravado = null as boolean | null;
  let meetGravado = null as boolean | null;
  let telefoneGravado = null as boolean | null;
  let internasGravadas = null as string[] | null;
  let avisoDaQuedaGravado = null as boolean | null;
  let satisfacaoGravada = null as { ligado: boolean } | null;
  let nomeNoAvisoGravado = null as boolean | null;
  let operacaoGravada = null as { antes: ConfiguracaoDaOperacao; depois: ConfiguracaoDaOperacao } | null;
  let corPorCanalGravada = null as { anterior: boolean; novo: boolean } | null;
  let tagDeContatoNovoGravada = null as { tag: string | null; anterior: string | null } | null;
  const avisos: string[] = [];

  const { mudou } = await mudarSettingsDaOrganizacao(c.admin, c.orgId, (settings) => {
    const atual = routingConfigSchema.catch(routingConfigSchema.parse({})).parse(settings.routing ?? {});
    const visibilidadeAtual = (settings.visibility_mode as string | undefined) ?? DEFAULT_VISIBILITY_MODE;

    const lido = atendimentoConfigPatchSchema.safeParse({
      ...atual,
      ...(pedido.modo !== undefined ? { mode: pedido.modo } : {}),
      ...(pedido.devolver_para_a_ia_apos_minutos !== undefined
        ? { handoff_return_after_minutes: pedido.devolver_para_a_ia_apos_minutos }
        : {}),
      ...(pedido.conversa_fica_com_quem_atendeu !== undefined
        ? { conversation_stays_with_attendant: pedido.conversa_fica_com_quem_atendeu }
        : {}),
      ...(pedido.ia_espera_apos_resposta_pelo_celular_minutos !== undefined
        ? { manual_reply_silence_minutes: pedido.ia_espera_apos_resposta_pelo_celular_minutos }
        : {}),
      ...(pedido.visibilidade !== undefined ? { visibility_mode: pedido.visibilidade } : {}),
      ...(pedido.devolver_a_fila_sem_resposta_minutos !== undefined
        ? { unanswered_return_minutes: pedido.devolver_a_fila_sem_resposta_minutos }
        : {}),
    });
    if (!lido.success) {
      throw new Recusa(
        "A distribuição do atendimento não passou na conferência. " +
          `\`devolver_para_a_ia_apos_minutos\` e \`ia_espera_apos_resposta_pelo_celular_minutos\` vão de ${PRAZO_MIN_MINUTOS} a ${PRAZO_MAX_MINUTOS} (ou null); ` +
          `\`modo\` é ${ROUTING_MODES.map((m) => `"${m}"`).join(", ")}; \`visibilidade\` é "all", "own_and_unassigned" ou "own".`,
      );
    }

    // Quem fala: o que está gravado, lido como o envio lê (`configAssinatura`),
    // com o pedido por cima; o resultado passa pela régua da rota.
    const assinaturaAtual = configAssinatura(settings);
    let assinaturaPedida: AssinaturaGravada | null = null;
    if (pedido.assinatura !== undefined) {
      const conferida = assinaturaEntradaSchema.safeParse({
        humanos: pedido.assinatura.atendentes ?? assinaturaAtual.humanos,
        ia: pedido.assinatura.ia ?? assinaturaAtual.ia,
        nome_ia: pedido.assinatura.nome_da_ia ?? assinaturaAtual.nomeIa,
        // Ausente mantém o gravado (a régua da rota desde a v1.88): sem isto, a
        // implantação que mexe só no nome apagaria a escolha feita na tela.
        por_agente: pedido.assinatura.nome_de_cada_agente ?? assinaturaAtual.porAgente,
      });
      if (!conferida.success) {
        throw new Recusa(
          "A assinatura de quem fala não passou na conferência. `assinatura.nome_da_ia` tem de 1 a 120 caracteres, sem asterisco e sem quebra de linha " +
            '(o nome vai em negrito, numa linha só). Ex.: { "atendentes": true, "ia": true, "nome_da_ia": "Assistente Virtual" }.',
        );
      }
      assinaturaPedida = conferida.data;
    }
    const assinaturaMudou =
      assinaturaPedida !== null &&
      (assinaturaPedida.humanos !== assinaturaAtual.humanos ||
        assinaturaPedida.ia !== assinaturaAtual.ia ||
        assinaturaPedida.nome_ia !== assinaturaAtual.nomeIa ||
        (assinaturaPedida.por_agente ?? false) !== assinaturaAtual.porAgente);

    const { settings: mesclado, routing } = mesclarSettingsDeAtendimento(settings, lido.data);
    // A chave da assinatura só é escrita quando MUDA: a organização que nunca a
    // ligou não ganha a chave porque o pedido repetiu o padrão.
    let novo: Record<string, unknown> = assinaturaMudou
      ? { ...mesclado, assinatura_mensagens: assinaturaPedida }
      : mesclado;

    // O freio do `ai_decide`: a mescla nos DOIS níveis de `definirAiDecideDaEmpresa`
    // (o resto de `settings.automacoes` fica), e só quando o valor MUDA.
    const iaDecideAtual = iaDecideLigadaNa(settings);
    const iaDecideMudou =
      pedido.ia_decide_nas_automacoes !== undefined && pedido.ia_decide_nas_automacoes !== iaDecideAtual;
    if (iaDecideMudou) {
      const automacoes = (settings[CHAVE_DAS_AUTOMACOES] ?? {}) as Record<string, unknown>;
      novo = { ...novo, [CHAVE_DAS_AUTOMACOES]: { ...automacoes, ai_decide: pedido.ia_decide_nas_automacoes } };
    }

    // .81 — as duas opções da agenda: chave de TOPO, como as funções do upstream
    // gravam (`settings || jsonb_build_object(...)`), e só quando o valor MUDA,
    // lido pela MESMA régua da tela (`colegasPodemMexerNaAgendaLigado`, `meetAbertoLigado`).
    const colegasAtual = colegasPodemMexerNaAgendaLigado(settings);
    const colegasMudou =
      pedido.colegas_podem_mexer_na_agenda !== undefined && pedido.colegas_podem_mexer_na_agenda !== colegasAtual;
    if (colegasMudou) novo = { ...novo, colegas_podem_mexer_na_agenda: pedido.colegas_podem_mexer_na_agenda };
    const meetAtual = meetAbertoLigado(settings);
    const meetMudou =
      pedido.google_meet_com_acesso_aberto !== undefined && pedido.google_meet_com_acesso_aberto !== meetAtual;
    if (meetMudou) novo = { ...novo, google_meet_acesso_aberto: pedido.google_meet_com_acesso_aberto };

    // .86 — as duas opções do bloco `settings.crm`, pela mesma mescla das ações
    // da tela (`definirTelefoneDeFichaVazia`, `definirTagsDeContatoInterno`): o
    // resto do bloco fica, e só grava quando o valor MUDA.
    const crmAtual = crmSettingsSchema.parse(settings.crm ?? {});
    const telefoneMudou =
      pedido.telefone_de_ficha_vazia !== undefined && pedido.telefone_de_ficha_vazia !== crmAtual.telefone_de_ficha_vazia;
    const internasPedidas =
      pedido.etiquetas_de_contato_interno !== undefined ? normalizarTags(pedido.etiquetas_de_contato_interno) : null;
    const internasMudaram = internasPedidas !== null && !mesmoConteudo(internasPedidas, crmAtual.internal_contact_tags);
    // Upstream 1.119: o primeiro nome do cliente no aviso de transferência, pela
    // mescla de `definirNomeNaTransferencia` (o resto de `settings.crm` fica).
    // Só o `true` gravado liga, como `avisoDeTransferenciaComNomeLigado` lê.
    const nomeNoAvisoAtual = crmAtual.aviso_transferencia_com_nome === true;
    const nomeNoAvisoMudou =
      pedido.aviso_de_transferencia_com_nome !== undefined && pedido.aviso_de_transferencia_com_nome !== nomeNoAvisoAtual;
    if (telefoneMudou || internasMudaram || nomeNoAvisoMudou) {
      const crm = (settings.crm ?? {}) as Record<string, unknown>;
      novo = {
        ...novo,
        crm: {
          ...crm,
          ...(telefoneMudou ? { telefone_de_ficha_vazia: pedido.telefone_de_ficha_vazia } : {}),
          ...(internasMudaram ? { internal_contact_tags: internasPedidas } : {}),
          ...(nomeNoAvisoMudou ? { aviso_transferencia_com_nome: pedido.aviso_de_transferencia_com_nome } : {}),
        },
      };
    }

    // FORK MIA (MIA-48): a chave do aviso da queda, de topo, só quando MUDA, lida
    // pela mesma régua do cron (`avisoDaQuedaLigado`).
    const avisoDaQuedaAtual = avisoDaQuedaLigado(settings);
    const avisoDaQuedaMudou =
      pedido.aviso_da_queda_do_numero !== undefined && pedido.aviso_da_queda_do_numero !== avisoDaQuedaAtual;
    if (avisoDaQuedaMudou) novo = { ...novo, [CHAVE_DO_AVISO_DA_QUEDA]: pedido.aviso_da_queda_do_numero };
    // Upstream 1.112 (#4023): a pesquisa de satisfação. A mescla em dois níveis
    // da rota da tela (o resto de `settings` e o resto do bloco ficam), com a
    // janela e a pergunta preenchidas pelo padrão, como a tela grava. Pedido
    // igual ao que a leitura (`lerOpcaoDaSatisfacao`) já devolve não escreve.
    const satisfacaoAtual = lerOpcaoDaSatisfacao(settings);
    let satisfacaoMudou = false;
    if (pedido.pesquisa_de_satisfacao !== undefined) {
      const pedida = pedido.pesquisa_de_satisfacao;
      const pergunta = pedida.pergunta?.trim();
      if (pergunta !== undefined && (pergunta.length < 10 || pergunta.length > 300)) {
        throw new Recusa(
          "A pergunta da pesquisa de satisfação tem de 10 a 300 caracteres. Curta é melhor: a resposta esperada é um número de 1 a 5 " +
            `(ex.: «${TEXTO_DA_PERGUNTA_PADRAO}»).`,
        );
      }
      const proxima = {
        ligado: pedida.ligado ?? satisfacaoAtual.ligado,
        janela_horas: pedida.janela_horas ?? satisfacaoAtual.janela_horas,
        pergunta: pergunta ?? satisfacaoAtual.pergunta,
      };
      satisfacaoMudou = !mesmoConteudo(proxima, satisfacaoAtual);
      if (satisfacaoMudou) {
        const blocoAtual = (settings.satisfacao as Record<string, unknown> | null) ?? {};
        novo = { ...novo, satisfacao: { ...blocoAtual, ...proxima } };
      }
    }

    // Upstream 1.119: a Operação do dia, pela régua de `PATCH /api/v1/operacao/configuracao`:
    // `configuracaoSchema.strict()`, a leitura com padrão (`lerConfiguracao`) e a
    // mescla da rota. A rota grava o bloco inteiro já resolvido; aqui também, e
    // só quando o resultado MUDA (a rota grava sempre).
    const operacaoAtual = lerConfiguracao(settings);
    let operacaoNova: ConfiguracaoDaOperacao | null = null;
    if (pedido.operacao_do_dia !== undefined) {
      const { etiquetas, ...resto } = pedido.operacao_do_dia;
      const conferida = configuracaoSchema.strict().safeParse({ ...resto, ...(etiquetas !== undefined ? { tags: etiquetas } : {}) });
      if (!conferida.success) {
        throw new Recusa(
          "A Operação do dia não passou na conferência. Cada etiqueta (`produto`, `projeto`, `reclamacao`, `urgente`) tem de 1 a 40 caracteres e é gravada em minúsculas; " +
            "`etapas_de_proposta` é uma lista de até 20 pedaços de nome de etapa (1 a 60 caracteres cada); `relatorio.hora` vai de 0 a 23, na hora da empresa. " +
            'Ex.: { "etiquetas": { "reclamacao": "reclamação" }, "etapas_de_proposta": ["proposta", "orçamento"], "relatorio": { "hora": 20 } }.',
        );
      }
      const pedida = conferida.data;
      const depois: ConfiguracaoDaOperacao = {
        tags: { ...operacaoAtual.tags, ...pedida.tags },
        etapas_de_proposta: pedida.etapas_de_proposta ?? operacaoAtual.etapas_de_proposta,
        relatorio: { ...operacaoAtual.relatorio, ...pedida.relatorio },
      };
      if (!mesmoConteudo(depois, operacaoAtual)) {
        operacaoNova = depois;
        novo = { ...novo, operacao_do_dia: depois };
      }
    }

    // Upstream 1.117 (#4094): a cor por canal no aviso, pela mescla de
    // `definirCorPorCanal` (o resto de `settings.notificacoes`, como o conteúdo
    // na tela bloqueada, fica), lida pela mesma régua (`corPorCanalLigada`) e
    // gravada só quando o valor MUDA.
    const corPorCanalAtual = corPorCanalLigada(settings);
    const corPorCanalMudou =
      pedido.cor_por_canal_no_aviso !== undefined && pedido.cor_por_canal_no_aviso !== corPorCanalAtual;
    if (corPorCanalMudou) {
      const notificacoes = (settings.notificacoes ?? {}) as Record<string, unknown>;
      novo = { ...novo, notificacoes: { ...notificacoes, cor_por_canal: pedido.cor_por_canal_no_aviso } };
    }

    // Upstream 1.131/1.132 (9611, MIA-898): a tag de contato novo, pela mesma
    // entrada e mescla da ação da tela (`mesclarTagDeContatoNovo`), sobre o
    // `novo` (o resto de `settings.crm`, já mesclado acima, fica). Só grava
    // quando a tag que o banco APLICA muda.
    let tagNova = null as ReturnType<typeof mesclarTagDeContatoNovo> | null;
    if (pedido.tag_de_contato_novo !== undefined) {
      const conferida = entradaDaTagDeContatoNovo.safeParse({ tag: pedido.tag_de_contato_novo });
      if (!conferida.success) {
        throw new Recusa(
          `A tag de contato novo tem até ${TAMANHO_MAXIMO_DA_TAG} caracteres (a régua da tela Configurações › Tags) e é gravada em minúsculas. ` +
            'Vazio ("") desliga. Ex.: { "tag_de_contato_novo": "novocontato" }.',
        );
      }
      const mesclada = mesclarTagDeContatoNovo(novo, conferida.data.tag);
      if (mesclada.mudou) {
        tagNova = mesclada;
        novo = mesclada.settings;
      }
    }

    mudancas = [];
    if (routing.mode !== atual.mode) mudancas.push("modo de distribuição");
    if (routing.handoff_return_after_minutes !== atual.handoff_return_after_minutes) mudancas.push("devolução para a IA");
    if (routing.conversation_stays_with_attendant !== atual.conversation_stays_with_attendant) {
      mudancas.push("conversa fica com quem atendeu");
    }
    if (routing.manual_reply_silence_minutes !== atual.manual_reply_silence_minutes) {
      mudancas.push("espera da IA depois de resposta pelo celular");
    }
    if ((routing.unanswered_return_minutes ?? null) !== (atual.unanswered_return_minutes ?? null)) {
      mudancas.push("devolução à fila da conversa sem resposta");
    }
    const visibilidadeNova = (novo.visibility_mode as string | undefined) ?? DEFAULT_VISIBILITY_MODE;
    if (visibilidadeNova !== visibilidadeAtual) mudancas.push("visibilidade");
    mudouDistribuicao = mudancas.length > 0;
    if (assinaturaMudou) mudancas.push("assinatura de quem fala");
    assinaturaGravada = assinaturaMudou ? assinaturaPedida : null;
    if (iaDecideMudou) mudancas.push("a IA decide nas automações");
    iaDecideGravada = iaDecideMudou ? (pedido.ia_decide_nas_automacoes as boolean) : null;
    if (colegasMudou) mudancas.push("colegas podem mexer na agenda");
    colegasGravado = colegasMudou ? (pedido.colegas_podem_mexer_na_agenda as boolean) : null;
    if (meetMudou) mudancas.push("Google Meet com acesso aberto");
    meetGravado = meetMudou ? (pedido.google_meet_com_acesso_aberto as boolean) : null;
    if (telefoneMudou) mudancas.push("telefone entra sozinho na ficha sem número");
    telefoneGravado = telefoneMudou ? (pedido.telefone_de_ficha_vazia as boolean) : null;
    if (internasMudaram) mudancas.push("etiquetas de contato interno");
    internasGravadas = internasMudaram ? internasPedidas : null;
    if (avisoDaQuedaMudou) mudancas.push("aviso da queda do número no grupo");
    avisoDaQuedaGravado = avisoDaQuedaMudou ? (pedido.aviso_da_queda_do_numero as boolean) : null;
    if (satisfacaoMudou) mudancas.push("pesquisa de satisfação");
    satisfacaoGravada = satisfacaoMudou ? { ligado: (novo.satisfacao as { ligado: boolean }).ligado } : null;
    if (nomeNoAvisoMudou) mudancas.push("primeiro nome do cliente no aviso de transferência");
    nomeNoAvisoGravado = nomeNoAvisoMudou ? (pedido.aviso_de_transferencia_com_nome as boolean) : null;
    if (operacaoNova !== null) mudancas.push("Operação do dia");
    operacaoGravada = operacaoNova !== null ? { antes: operacaoAtual, depois: operacaoNova } : null;
    if (corPorCanalMudou) mudancas.push("cor por canal no aviso de mensagem");
    corPorCanalGravada = corPorCanalMudou
      ? { anterior: corPorCanalAtual, novo: pedido.cor_por_canal_no_aviso as boolean }
      : null;
    if (tagNova !== null) mudancas.push("tag de contato novo");
    tagDeContatoNovoGravada = tagNova !== null ? { tag: tagNova.tag, anterior: tagNova.anterior } : null;

    const assinaturaFinal: AssinaturaGravada = assinaturaPedida ?? {
      humanos: assinaturaAtual.humanos,
      ia: assinaturaAtual.ia,
      nome_ia: assinaturaAtual.nomeIa,
      por_agente: assinaturaAtual.porAgente,
    };
    distribuicao = {
      modo: routing.mode,
      visibilidade: visibilidadeNova,
      devolver_para_a_ia_apos_minutos: routing.handoff_return_after_minutes,
      conversa_fica_com_quem_atendeu: routing.conversation_stays_with_attendant,
      ia_espera_apos_resposta_pelo_celular_minutos: routing.manual_reply_silence_minutes,
      devolver_a_fila_sem_resposta_minutos: routing.unanswered_return_minutes ?? null,
    };
    retrato = {
      ...distribuicao,
      assinatura: {
        atendentes: assinaturaFinal.humanos,
        ia: assinaturaFinal.ia,
        nome_da_ia: assinaturaFinal.nome_ia,
        nome_de_cada_agente: assinaturaFinal.por_agente === true,
      },
      ia_decide_nas_automacoes: iaDecideMudou ? pedido.ia_decide_nas_automacoes : iaDecideAtual,
      colegas_podem_mexer_na_agenda: colegasMudou ? pedido.colegas_podem_mexer_na_agenda : colegasAtual,
      google_meet_com_acesso_aberto: meetMudou ? pedido.google_meet_com_acesso_aberto : meetAtual,
      telefone_de_ficha_vazia: telefoneMudou ? pedido.telefone_de_ficha_vazia : crmAtual.telefone_de_ficha_vazia,
      etiquetas_de_contato_interno: internasMudaram ? internasPedidas : crmAtual.internal_contact_tags,
      aviso_da_queda_do_numero: avisoDaQuedaMudou ? pedido.aviso_da_queda_do_numero : avisoDaQuedaAtual,
      pesquisa_de_satisfacao: lerOpcaoDaSatisfacao(novo),
      aviso_de_transferencia: retratoDoAvisoDeTransferencia(novo),
      operacao_do_dia: retratoDaOperacaoDoDia(novo),
      aviso_de_mensagem: retratoDoAvisoDeMensagem(novo),
      tag_de_contato_novo: tagDeContatoNovoDaOrg(novo),
    };

    // A tela não recusa, e o MCP também não: avisa. Tag de contato novo que é
    // também etiqueta de contato interno faz TODA ficha nova nascer interna
    // (sem card e sem IA), a mesma régua de `ehContatoInterno`. Vale pelos dois
    // caminhos: mudar a tag, ou mudar as etiquetas internas com a tag já gravada.
    avisos.length = 0;
    const tagFinal = tagDeContatoNovoDaOrg(novo);
    if (
      (pedido.tag_de_contato_novo !== undefined || pedido.etiquetas_de_contato_interno !== undefined) &&
      tagFinal !== null &&
      ehContatoInterno([tagFinal], tagsInternasDaOrg(novo))
    ) {
      avisos.push(
        `A tag de contato novo "${tagFinal}" é também uma etiqueta de CONTATO INTERNO: toda ficha nova vai nascer interna, sem card no funil e sem resposta da IA. ` +
          "Troque a tag, ou tire-a de `etiquetas_de_contato_interno`, se não for isso que a empresa quer.",
      );
    }

    // Uma organização que nunca abriu a tela não tem `settings.routing`: gravar
    // os padrões só para dizer "atualizei" seria uma escrita sem fato por trás.
    if (mudancas.length === 0 || mesmoConteudo(novo, settings)) return null;
    return novo;
  });

  if (mudou && mudouDistribuicao) {
    void audit({
      action: "routing.config_changed",
      actorUserId: c.autorUserId,
      organizationId: c.orgId,
      resourceType: "organization",
      resourceId: c.orgId,
      requestId: c.requestId,
      metadata: { ...distribuicao, via: "mcp_plataforma" },
    });
  }
  if (mudou && assinaturaGravada !== null) {
    // A mesma linha de `PATCH /api/v1/settings/assinatura`.
    void audit({
      action: "settings.message_signature_updated",
      actorUserId: c.autorUserId,
      organizationId: c.orgId,
      resourceType: "organization",
      resourceId: c.orgId,
      requestId: c.requestId,
      metadata: { ...assinaturaGravada, via: "mcp_plataforma" },
    });
  }
  if (mudou && iaDecideGravada !== null) {
    // A mesma linha de `definirAiDecideDaEmpresa` (Configurações › Automações).
    void audit({
      action: "settings.automation_ai_decide_updated",
      actorUserId: c.autorUserId,
      organizationId: c.orgId,
      resourceType: "organization",
      resourceId: c.orgId,
      requestId: c.requestId,
      metadata: { ligado: iaDecideGravada, via: "mcp_plataforma" },
    });
  }

  if (mudou && colegasGravado !== null) {
    // A mesma linha de `definirAgendaDosColegas` (Configurações › Agenda).
    void audit({
      action: "agenda.colegas_podem_mexer_alterado",
      actorUserId: c.autorUserId,
      organizationId: c.orgId,
      resourceType: "organization",
      resourceId: c.orgId,
      requestId: c.requestId,
      metadata: { ligado: colegasGravado, mudou: true, via: "mcp_plataforma" },
    });
  }
  if (mudou && meetGravado !== null) {
    // A mesma linha de `definirMeetAberto` (Configurações › Agenda).
    void audit({
      action: "agenda.meet_acesso_aberto_alterado",
      actorUserId: c.autorUserId,
      organizationId: c.orgId,
      resourceType: "organization",
      resourceId: c.orgId,
      requestId: c.requestId,
      metadata: { ligado: meetGravado, mudou: true, via: "mcp_plataforma" },
    });
  }

  if (mudou && telefoneGravado !== null) {
    // A mesma linha de `definirTelefoneDeFichaVazia` (Configurações › Distribuição).
    void audit({
      action: "crm.telefone_de_ficha_vazia_alterado",
      actorUserId: c.autorUserId,
      organizationId: c.orgId,
      resourceType: "organization",
      resourceId: c.orgId,
      requestId: c.requestId,
      metadata: { ligado: telefoneGravado, via: "mcp_plataforma" },
    });
  }
  if (mudou && internasGravadas !== null) {
    // A mesma linha de `definirTagsDeContatoInterno` (Configurações › Tags).
    void audit({
      action: "crm.tags_internas_alteradas",
      actorUserId: c.autorUserId,
      organizationId: c.orgId,
      resourceType: "organization",
      resourceId: c.orgId,
      requestId: c.requestId,
      metadata: { tags: internasGravadas, quantidade: internasGravadas.length, via: "mcp_plataforma" },
    });
  }
  if (mudou && nomeNoAvisoGravado !== null) {
    // A mesma linha de `definirNomeNaTransferencia` (IA › Casos › Avisos).
    void audit({
      action: "crm.aviso_nome_na_transferencia_alterado",
      actorUserId: c.autorUserId,
      organizationId: c.orgId,
      resourceType: "organization",
      resourceId: c.orgId,
      requestId: c.requestId,
      metadata: { ligado: nomeNoAvisoGravado, via: "mcp_plataforma" },
    });
  }
  if (mudou && operacaoGravada !== null) {
    // A mesma linha de `PATCH /api/v1/operacao/configuracao` (upstream 1.119).
    void audit({
      action: "settings.operacao_do_dia_updated",
      actorUserId: c.autorUserId,
      organizationId: c.orgId,
      resourceType: "organization",
      resourceId: c.orgId,
      requestId: c.requestId,
      metadata: { ...operacaoGravada, via: "mcp_plataforma" },
    });
  }

  if (mudou && corPorCanalGravada !== null) {
    // A mesma linha de `definirCorPorCanal` (Configurações › Notificações).
    void audit({
      action: "notificacoes.cor_por_canal_alterada",
      actorUserId: c.autorUserId,
      organizationId: c.orgId,
      resourceType: "organization",
      resourceId: c.orgId,
      requestId: c.requestId,
      metadata: { ...corPorCanalGravada, via: "mcp_plataforma" },
    });
  }

  if (mudou && tagDeContatoNovoGravada !== null) {
    // A mesma linha de `definirTagDeContatoNovo` (Configurações › Tags, upstream 1.131/1.132).
    void audit({
      action: "crm.tag_de_contato_novo_alterada",
      actorUserId: c.autorUserId,
      organizationId: c.orgId,
      resourceType: "organization",
      resourceId: c.orgId,
      requestId: c.requestId,
      metadata: { ...tagDeContatoNovoGravada, via: "mcp_plataforma" },
    });
  }

  if (mudou && satisfacaoGravada !== null) {
    // A mesma linha de `PATCH /api/v1/settings/atendimento` (upstream 1.112, #4023).
    void audit({
      action: "settings.satisfacao_alterada",
      actorUserId: c.autorUserId,
      organizationId: c.orgId,
      resourceType: "organization",
      resourceId: c.orgId,
      requestId: c.requestId,
      metadata: { ligado: satisfacaoGravada.ligado, via: "mcp_plataforma" },
    });
  }

  if (mudou && avisoDaQuedaGravado !== null) {
    void audit({
      action: "platform.aviso_da_queda_alterado",
      actorUserId: c.autorUserId,
      organizationId: c.orgId,
      resourceType: "organization",
      resourceId: c.orgId,
      requestId: c.requestId,
      metadata: { ligado: avisoDaQuedaGravado, via: "mcp_plataforma" },
    });
  }

  return {
    desfecho: mudou ? "atualizou" : "ja_estava",
    mudancas: mudou ? mudancas : [],
    atendimento: retrato,
    ...(avisos.length > 0 ? { avisos } : {}),
  };
}

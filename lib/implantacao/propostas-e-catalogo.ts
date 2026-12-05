/**
 * FORK MIA (MIA-605, dívida 25) · AS DUAS CHAVES DA EMPRESA QUE AS FERRAMENTAS
 * DE IMPLANTAÇÃO JÁ PEDIAM E SÓ A TELA LIGAVA.
 *
 * ── Por que entraram no MCP ───────────────────────────────────────────────
 *
 * `plataforma_importar_modelo_de_proposta`, `plataforma_ver_modelos_de_proposta`
 * e `plataforma_ajustar_modelo_de_proposta` recusavam com "Ligue em
 * Configurações › Propostas", e a apresentação do produto pela IA
 * (`apresentacao` de `plataforma_garantir_produtos`, MIA-552) recusava com a
 * capacidade desligada. A implantação parava no meio esperando uma pessoa
 * clicar. É o mesmo caso da `plataforma_instalar_skill` (MIA-602).
 *
 * ── As rotas que isto espelha ─────────────────────────────────────────────
 *
 * PROPOSTAS · `PATCH /api/v1/settings/proposals`:
 *  - o módulo `propostas` ligado para a empresa (`moduloLigado`, instalação e
 *    linha da empresa); desligado, a rota responde 404 e aqui a recusa diz quem
 *    liga cada camada;
 *  - o contrato do corpo (`enabled`, `default_valid_days` de 1 a 365,
 *    `default_conditions` até 4.000 caracteres ou null, `followup_dias` de 1 a
 *    365, `avisar_no_whatsapp`), mesclado por cima de `settings.proposals`;
 *  - a trilha `proposals.config_changed` com o que veio.
 *  O que difere: a rota pede os três campos da tela juntos; aqui vem só o que
 *  muda, e os outros dois do trio são gravados com o valor que a tela já
 *  mostrava (o gravado, ou o padrão da leitura da rota: desligada, 15 dias,
 *  sem condições), para o `settings.proposals` ficar na forma que a tela lê.
 *
 * CATÁLOGO · `PATCH /api/v1/settings/catalogo`:
 *  - `apresentacao` (a IA apresenta o produto com texto, áudio e fotos) e
 *    `capacidade` (o campo Capacidade do produto), mesclados em
 *    `settings.catalogo`; desligar não apaga o que já foi cadastrado;
 *  - uma trilha por chave: `catalogo.apresentacao_changed` e
 *    `catalogo.capacidade_changed`.
 *
 * As duas gravam por `mudarSettingsDaOrganizacao` (relê e não pisa em quem
 * gravou no meio, o papel do comparar-e-trocar das rotas), e o pedido igual ao
 * gravado responde `ja_estava` sem escrever nem auditar. As duas rotas estão na
 * cerca dos espelhos.
 *
 * O TEXTO das condições é do cliente: a ferramenta grava só o que vier no
 * pedido e nunca escreve condição comercial por conta própria.
 */
import { audit } from "@/lib/audit";
import { moduloLigado } from "@/lib/instalacao/modulos";
import { Recusa } from "@/lib/mcp-plataforma/recusa";

import { mudarSettingsDaOrganizacao, type Desfecho, type Implantacao } from "./base";

// ── Propostas ──────────────────────────────────────────────────────────────

/** Os limites do `patchSchema` de `PATCH /api/v1/settings/proposals`. */
export const DIAS_MAXIMOS_DA_PROPOSTA = 365;
export const CONDICOES_MAXIMAS = 4_000;

export interface PedidoDePropostas {
  ligadas?: boolean;
  validade_em_dias?: number;
  condicoes?: string | null;
  followup_dias?: number;
  avisar_no_whatsapp?: boolean;
}

export interface PropostasLidas {
  modulo_ligado: boolean;
  ligadas: boolean;
  validade_em_dias: number;
  condicoes: string | null;
  followup_dias: number;
  avisar_no_whatsapp: boolean;
}

function objeto(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

/** A leitura de `GET /api/v1/settings/proposals`: o gravado por cima dos padrões da rota. */
function propostasDaRota(settings: Record<string, unknown>): Record<string, unknown> {
  const gravadas = objeto(settings.proposals);
  return {
    followup_dias: 3,
    avisar_no_whatsapp: true,
    ...(gravadas ?? { enabled: false, default_valid_days: 15, default_conditions: null }),
  };
}

export function lerPropostas(settings: Record<string, unknown>, moduloLigadoNaEmpresa: boolean): PropostasLidas {
  const p = propostasDaRota(settings);
  return {
    modulo_ligado: moduloLigadoNaEmpresa,
    ligadas: moduloLigadoNaEmpresa && p.enabled === true,
    validade_em_dias: typeof p.default_valid_days === "number" ? p.default_valid_days : 15,
    condicoes: typeof p.default_conditions === "string" ? p.default_conditions : null,
    followup_dias: typeof p.followup_dias === "number" ? p.followup_dias : 3,
    avisar_no_whatsapp: p.avisar_no_whatsapp !== false,
  };
}

function inteiroNaFaixa(v: unknown, campo: string): number {
  if (typeof v !== "number" || !Number.isInteger(v) || v < 1 || v > DIAS_MAXIMOS_DA_PROPOSTA) {
    throw new Recusa(`\`${campo}\` é um número inteiro de dias, de 1 a ${DIAS_MAXIMOS_DA_PROPOSTA}. Nada foi gravado.`);
  }
  return v;
}

/** O pedido no formato do corpo da rota, só com o que veio. */
function conferirPedidoDePropostas(pedido: PedidoDePropostas): Record<string, unknown> {
  const corpo: Record<string, unknown> = {};
  if (pedido.ligadas !== undefined) corpo.enabled = pedido.ligadas === true;
  if (pedido.validade_em_dias !== undefined) corpo.default_valid_days = inteiroNaFaixa(pedido.validade_em_dias, "validade_em_dias");
  if (pedido.condicoes !== undefined) {
    if (pedido.condicoes !== null && typeof pedido.condicoes !== "string") {
      throw new Recusa("`condicoes` é o texto das condições comerciais padrão, ou null para tirar. Nada foi gravado.");
    }
    const texto = pedido.condicoes === null ? null : pedido.condicoes.trim();
    if (texto !== null && texto.length > CONDICOES_MAXIMAS) {
      throw new Recusa(`\`condicoes\` aceita até ${CONDICOES_MAXIMAS} caracteres (veio com ${texto.length}). Nada foi gravado.`);
    }
    corpo.default_conditions = texto === "" ? null : texto;
  }
  if (pedido.followup_dias !== undefined) corpo.followup_dias = inteiroNaFaixa(pedido.followup_dias, "followup_dias");
  if (pedido.avisar_no_whatsapp !== undefined) corpo.avisar_no_whatsapp = pedido.avisar_no_whatsapp === true;
  if (Object.keys(corpo).length === 0) {
    throw new Recusa(
      "Informe ao menos um campo: ligadas, validade_em_dias, condicoes, followup_dias ou avisar_no_whatsapp. " +
        "O estado atual sai em plataforma_ver_modelos_de_proposta (`configuracao`).",
    );
  }
  return corpo;
}

/** A trava do módulo, como `seModuloDesligado` da rota, com quem liga cada camada. */
async function conferirModuloDePropostas(c: Implantacao): Promise<void> {
  if (await moduloLigado(c.admin, "propostas", c.orgId)) return;
  if (!(await moduloLigado(c.admin, "propostas"))) {
    throw new Recusa(
      "O módulo Propostas está DESLIGADO nesta instalação, e nada foi gravado. Quem liga é o dono do servidor, em Admin › Sistema (/admin/sistema): " +
        "não há ferramenta para isso. Depois de ligado, chame de novo.",
    );
  }
  throw new Recusa(
    "O módulo Propostas está DESLIGADO para esta empresa (a exceção dela em organization_modules), e nada foi gravado. " +
      'Combine com a empresa e ligue com plataforma_definir_modulo_da_empresa ({ "modulo": "propostas", "estado": "herda" }); depois chame de novo.',
  );
}

export async function configurarPropostas(
  c: Implantacao,
  pedido: PedidoDePropostas,
): Promise<{ desfecho: Desfecho; agora: PropostasLidas }> {
  const corpo = conferirPedidoDePropostas(pedido);
  await conferirModuloDePropostas(c);

  const { mudou, settings } = await mudarSettingsDaOrganizacao(c.admin, c.orgId, (atual) => {
    const lidas = propostasDaRota(atual);
    const gravadas = objeto(atual.proposals) ?? {};
    // O trio que a tela sempre manda, com o valor que ela já mostrava; o resto, só o que veio.
    const trio = {
      enabled: lidas.enabled === true,
      default_valid_days: lidas.default_valid_days,
      default_conditions: lidas.default_conditions ?? null,
    };
    const novas = { ...gravadas, ...trio, ...corpo };
    const iguais = Object.entries(corpo).every(([k, v]) => lidas[k] === v || (k === "default_conditions" && (lidas[k] ?? null) === v));
    if (iguais) return null;
    return { ...atual, proposals: novas };
  });
  if (mudou) {
    await audit({
      action: "proposals.config_changed",
      actorUserId: c.autorUserId,
      organizationId: c.orgId,
      resourceType: "organization",
      resourceId: c.orgId,
      requestId: c.requestId,
      metadata: { proposals: corpo, via: "mcp_plataforma" },
    });
  }
  return { desfecho: mudou ? "atualizou" : "ja_estava", agora: lerPropostas(settings, true) };
}

// ── Catálogo ───────────────────────────────────────────────────────────────

export interface PedidoDoCatalogo {
  apresentacao_pela_ia?: boolean;
  campo_capacidade?: boolean;
}

export interface CatalogoLido {
  apresentacao_pela_ia: boolean;
  campo_capacidade: boolean;
}

/** A régua de `capacidadesLigadas`: só o booleano `true` liga. */
export function lerOpcoesDoCatalogo(settings: Record<string, unknown>): CatalogoLido {
  const catalogo = objeto(settings.catalogo);
  return { apresentacao_pela_ia: catalogo?.apresentacao === true, campo_capacidade: catalogo?.capacidade === true };
}

/** As chaves de `settings.catalogo` e a trilha de cada uma, como na rota. */
const CHAVE_DO_CATALOGO = {
  apresentacao_pela_ia: { chave: "apresentacao", acao: "catalogo.apresentacao_changed" },
  campo_capacidade: { chave: "capacidade", acao: "catalogo.capacidade_changed" },
} as const;

export async function configurarCatalogo(
  c: Implantacao,
  pedido: PedidoDoCatalogo,
): Promise<{ gravadas: Partial<Record<keyof PedidoDoCatalogo, Desfecho>>; agora: CatalogoLido }> {
  const pedidas = (Object.keys(CHAVE_DO_CATALOGO) as Array<keyof PedidoDoCatalogo>).filter((k) => pedido[k] !== undefined);
  if (pedidas.length === 0) {
    throw new Recusa(
      "Informe ao menos um campo: apresentacao_pela_ia ou campo_capacidade. O estado atual sai em plataforma_ver_catalogo (`opcoes_do_catalogo`).",
    );
  }
  const gravadas: Partial<Record<keyof PedidoDoCatalogo, Desfecho>> = {};
  let mudaram: Array<keyof PedidoDoCatalogo> = [];
  const { settings } = await mudarSettingsDaOrganizacao(c.admin, c.orgId, (atual) => {
    const lido = lerOpcoesDoCatalogo(atual);
    mudaram = pedidas.filter((k) => lido[k] !== (pedido[k] === true));
    if (mudaram.length === 0) return null;
    const catalogo = objeto(atual.catalogo) ?? {};
    const novo = { ...catalogo };
    for (const k of mudaram) novo[CHAVE_DO_CATALOGO[k].chave] = pedido[k] === true;
    return { ...atual, catalogo: novo };
  });
  for (const k of pedidas) {
    if (!mudaram.includes(k)) {
      gravadas[k] = "ja_estava";
      continue;
    }
    gravadas[k] = "atualizou";
    await audit({
      action: CHAVE_DO_CATALOGO[k].acao,
      actorUserId: c.autorUserId,
      organizationId: c.orgId,
      resourceType: "organization",
      resourceId: c.orgId,
      requestId: c.requestId,
      metadata: { [CHAVE_DO_CATALOGO[k].chave]: pedido[k] === true, via: "mcp_plataforma" },
    });
  }
  return { gravadas, agora: lerOpcoesDoCatalogo(settings) };
}

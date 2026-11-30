/**
 * FORK MIA (MIA-424) · A TABELA DE VALORES DE NEGOCIAÇÃO PELO MCP DE PLATAFORMA.
 *
 * A tabela é do upstream (migration 9386, issue #4612, fatia 1): uma empresa
 * guarda, procedimento a procedimento, o valor de PARTIDA e o valor LIMITE, em
 * US e em reais. A porta dele é `lib/tabela-de-valores/store.ts`, e as duas rotas
 * (`POST /api/v1/tabelas-de-valores` e `POST /api/v1/tabelas-de-valores/{id}/importar`)
 * recusam token com 403: criar e importar são atos de tela. Só que a tela ainda
 * não existe, e o cliente de saúde com tabela de credenciamento precisa dela no
 * primeiro dia. Esta operação é o caminho da implantação.
 *
 * ── Um ESPELHO das duas rotas, sem regra própria ──────────────────────────
 *
 * Quem decide o que entra é o leitor da planilha do upstream
 * (`lerPlanilhaDaTabelaDeValores`) e a prévia dele (`previaDaPlanilha`); quem
 * grava é `importarTabelaDeValores`, com as duas cercas de repetição dele (a
 * chave do arquivo e o código na tabela). As linhas que chegam pelo MCP viram
 * uma MATRIZ DE PLANILHA com cabeçalho fixo e passam pelo mesmo leitor: a
 * recusa por linha (faixa, par, algum valor, valor inválido, repetido) é a dele,
 * com o mesmo código de motivo e a mesma frase. Nenhuma conta é refeita aqui.
 *
 * A sequência da rota de importar é seguida passo a passo: leitura → prévia →
 * "nada entra e a chave é nova" não grava → importar → auditoria só quando
 * gravou. A impressão das duas rotas está em
 * `tests/unit/mcp-de-implantacao-espelhos.test.ts`: mudou a rota, alguém relê isto.
 *
 * ── O que é nosso ──────────────────────────────────────────────────────────
 *
 * Só a leitura de conferência (quantos itens e quais importações cada tabela
 * tem), que o store não tem e a tela ainda não mostra, e o "garantir" pelo nome.
 * A tabela não tem `unique` de nome no banco; o garantir procura pelo nome (a
 * régua de `chaveDoNome`) antes de criar, para a segunda chamada não duplicar.
 */
import { createHash } from "node:crypto";

import type pg from "pg";

import { audit } from "@/lib/audit";
import { acharPorNomeOuId, chaveDoNome, type Desfecho } from "@/lib/implantacao/base";
import { Recusa } from "@/lib/mcp-plataforma/recusa";
import type { SheetMatrix } from "@/lib/planilha/ler-arquivo";
import { lerPlanilhaDaTabelaDeValores } from "@/lib/tabela-de-valores/planilha";
import {
  arquivoJaImportado,
  criarTabelaDeValores,
  importarTabelaDeValores,
  lerItemPorCodigo,
  listarItensDaTabela,
  listarTabelasDeValores,
  previaDaPlanilha,
  type TabelaDeValores,
} from "@/lib/tabela-de-valores/store";
import type { ItemDaTabela, LinhaRecusada, MotivoDeRecusa } from "@/lib/tabela-de-valores/tipos";
import { TABELA_MAX_LINHAS } from "@/lib/tabela-de-valores/tipos";

/** Quantas recusadas voltam na resposta; o total vai à parte (o mesmo teto da rota). */
export const MAX_RECUSADAS_NA_RESPOSTA = 100;
/** Teto de linhas por chamada: o mesmo do leitor da planilha. */
export const TETO_DE_LINHAS = TABELA_MAX_LINHAS;
/** As bordas do nome e da descrição: as do `criarSchema` da rota de criar. */
export const NOME_MIN = 2;
export const NOME_MAX = 120;
export const DESCRICAO_MAX = 500;

/** O que a operação recebe: a organização já conferida e o pool do banco. */
export interface ContextoDaTabela {
  pool: pg.Pool;
  orgId: string;
  autorUserId: string;
  tokenId: string;
  requestId: string;
}

// ─── A linha que chega pelo MCP vira uma linha de planilha ──────────────────

/** Um valor de dinheiro: em centavos (inteiro) OU em texto, como numa célula. */
export interface LinhaPedida {
  codigo?: string;
  descricao?: string;
  unidade?: string;
  observacao?: string;
  valor_brl_partida_cents?: number;
  valor_brl_limite_cents?: number;
  valor_us_partida_cents?: number;
  valor_us_limite_cents?: number;
  valor_brl_partida?: string;
  valor_brl_limite?: string;
  valor_us_partida?: string;
  valor_us_limite?: string;
}

/**
 * O cabeçalho fixo, escrito para o reconhecimento por palavra do leitor
 * (`campoDoCabecalho`): cada título vira exatamente um campo. O teste de unidade
 * confere que nenhum fica de fora (`colunasIgnoradas` vazio).
 */
export const CABECALHO = [
  "codigo",
  "descricao",
  "unidade",
  "observacao",
  "valor de partida reais",
  "valor limite reais",
  "valor de partida us",
  "valor limite us",
] as const;

const PONTAS = [
  ["valor_brl_partida", "valor_brl_partida_cents"],
  ["valor_brl_limite", "valor_brl_limite_cents"],
  ["valor_us_partida", "valor_us_partida_cents"],
  ["valor_us_limite", "valor_us_limite_cents"],
] as const;

/**
 * Centavos inteiros na forma que o leitor lê sem ambiguidade: "12000" vira
 * "120.00" (duas casas depois do ponto é decimal em `centavosDe`). Negativo vira
 * "-1.00", que o leitor recusa como `valor_invalido`, com o detalhe: a linha
 * volta com motivo, em vez de derrubar a chamada inteira.
 */
function celulaDosCentavos(cents: number): string {
  const sinal = cents < 0 ? "-" : "";
  const abs = Math.abs(cents);
  return `${sinal}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
}

/**
 * As linhas pedidas como a matriz que a planilha teria. `linha` (o número que
 * volta na recusa) é a POSIÇÃO na lista, a partir de 1.
 *
 * Mandar a mesma ponta em centavos E em texto é recusado aqui, com a posição:
 * escolher uma das duas em silêncio gravaria um preço que ninguém mandou.
 */
export function matrizDasLinhas(linhas: readonly LinhaPedida[]): SheetMatrix {
  const rows = linhas.map((l, i) => {
    const pontas = PONTAS.map(([texto, cents]) => {
      const t = l[texto];
      const c = l[cents];
      if (t !== undefined && c !== undefined) {
        throw new Recusa(
          `Linha ${i + 1}: mande \`${cents}\` (centavos) OU \`${texto}\` (texto), não os dois.`,
        );
      }
      return c !== undefined ? celulaDosCentavos(c) : (t ?? "");
    });
    return [l.codigo ?? "", l.descricao ?? "", l.unidade ?? "", l.observacao ?? "", ...pontas];
  });
  return { headers: [...CABECALHO], rows, rowNumbers: linhas.map((_, i) => i + 1) };
}

/**
 * A chave quando quem chama não manda a do arquivo: o SHA-256 das linhas, na
 * ordem. As mesmas linhas de novo dão a mesma chave, e a segunda chamada vira
 * `repetida`, como a mesma planilha na tela.
 */
export function chaveDasLinhas(linhas: readonly LinhaPedida[]): string {
  return createHash("sha256").update(JSON.stringify(matrizDasLinhas(linhas).rows)).digest("hex");
}

// ─── Leitura ────────────────────────────────────────────────────────────────

function faixa(prefixo: string, partida: number | null, limite: number | null): string | null {
  if (partida === null || limite === null) return null;
  // Milhar com ponto e decimal com vírgula, escrito à mão: é a mesma forma que o
  // leitor aceita de volta (`centavosDe`), seja qual for o idioma de quem lê.
  const fmt = (c: number) =>
    `${prefixo} ${String(Math.floor(c / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, ".")},${String(c % 100).padStart(2, "0")}`;
  return `${fmt(partida)} a ${fmt(limite)}`;
}

/** Um item para quem lê: os centavos de verdade e a faixa escrita. */
export function itemParaOMcp(item: ItemDaTabela) {
  return {
    ...item,
    faixa_brl: faixa("R$", item.valor_brl_partida_cents, item.valor_brl_limite_cents),
    faixa_us: faixa("US$", item.valor_us_partida_cents, item.valor_us_limite_cents),
  };
}

interface ContagemDaTabela {
  itens: number;
  importacoes: number;
}

async function contagens(pool: pg.Pool, org: string): Promise<Map<string, ContagemDaTabela>> {
  const { rows } = await pool.query<{ tabela_id: string; itens: number; importacoes: number }>(
    "select t.id as tabela_id, " +
      "(select count(*)::int from tabela_de_valores_itens i where i.organization_id = $1 and i.tabela_id = t.id) as itens, " +
      "(select count(*)::int from tabela_de_valores_importacoes m where m.organization_id = $1 and m.tabela_id = t.id) as importacoes " +
      "from tabelas_de_valores t where t.organization_id = $1",
    [org],
  );
  return new Map(rows.map((r) => [r.tabela_id, { itens: r.itens, importacoes: r.importacoes }]));
}

async function contagemDe(pool: pg.Pool, org: string, tabelaId: string): Promise<ContagemDaTabela> {
  return (await contagens(pool, org)).get(tabelaId) ?? { itens: 0, importacoes: 0 };
}

async function importacoesDe(pool: pg.Pool, org: string, tabelaId: string, limite: number) {
  const { rows } = await pool.query<{
    chave_do_arquivo: string;
    nome_do_arquivo: string | null;
    linhas_lidas: number;
    linhas_aceitas: number;
    linhas_recusadas: number;
    created_at: Date | string;
  }>(
    "select chave_do_arquivo, nome_do_arquivo, linhas_lidas, linhas_aceitas, linhas_recusadas, created_at " +
      "from tabela_de_valores_importacoes where organization_id = $1 and tabela_id = $2 " +
      "order by created_at desc limit $3",
    [org, tabelaId, limite],
  );
  return rows.map((r) => ({ ...r, created_at: iso(r.created_at) }));
}

/**
 * A tabela pelo id ou pelo nome, entre as DA ORGANIZAÇÃO (`listarTabelasDeValores`
 * filtra por ela): um id de tabela de outra empresa não acha nada, e a recusa
 * diz quais existem.
 */
function acharTabela(tabelas: readonly TabelaDeValores[], referencia: string): TabelaDeValores {
  return acharPorNomeOuId(tabelas, referencia, (t) => t.nome, {
    singular: "tabela de valores",
    comoListar: "Crie com plataforma_garantir_tabela_de_valores, ou veja as que existem com plataforma_ver_tabela_de_valores.",
  });
}

function iso(v: unknown): string {
  return v instanceof Date ? v.toISOString() : String(v);
}

function tabelaParaOMcp(t: TabelaDeValores, n: ContagemDaTabela) {
  return {
    id: t.id,
    nome: t.nome,
    descricao: t.descricao,
    ativa: t.ativa,
    itens: n.itens,
    importacoes: n.importacoes,
    criada_em: iso(t.created_at),
  };
}

export interface PedidoDeLeitura {
  tabela?: string;
  codigo?: string;
  busca?: string;
  limite?: number;
}

export async function verTabelaDeValores(c: ContextoDaTabela, pedido: PedidoDeLeitura) {
  const tabelas = await listarTabelasDeValores(c.pool, c.orgId);
  const n = await contagens(c.pool, c.orgId);
  const lista = tabelas.map((t) => tabelaParaOMcp(t, n.get(t.id) ?? { itens: 0, importacoes: 0 }));

  const querDetalhe = pedido.tabela !== undefined || pedido.codigo !== undefined || pedido.busca !== undefined;
  if (!querDetalhe) return { tabelas: lista };

  if (tabelas.length === 0) {
    return { tabelas: lista, aviso: "Esta empresa ainda não tem tabela de valores. Crie com plataforma_garantir_tabela_de_valores." };
  }
  let tabela: TabelaDeValores;
  if (pedido.tabela !== undefined) tabela = acharTabela(tabelas, pedido.tabela);
  else if (tabelas.length === 1) tabela = tabelas[0]!;
  else {
    throw new Recusa(
      `Esta empresa tem ${tabelas.length} tabelas de valores: diga qual em \`tabela\` (nome ou id). ` +
        `As que existem: ${tabelas.map((t) => `«${t.nome}»`).join(", ")}.`,
    );
  }

  const detalhe = {
    ...tabelaParaOMcp(tabela, n.get(tabela.id) ?? { itens: 0, importacoes: 0 }),
    ultimas_importacoes: await importacoesDe(c.pool, c.orgId, tabela.id, 10),
  };

  if (pedido.codigo !== undefined) {
    const item = await lerItemPorCodigo(c.pool, c.orgId, tabela.id, pedido.codigo);
    return {
      tabelas: lista,
      tabela: detalhe,
      codigo: pedido.codigo.trim(),
      item: item ? itemParaOMcp(item) : null,
      ...(item ? {} : { aviso: `O código «${pedido.codigo.trim()}» não está nesta tabela.` }),
    };
  }

  const limite = Math.min(Math.max(pedido.limite ?? 20, 1), 200);
  const itens = await listarItensDaTabela(c.pool, c.orgId, tabela.id, { limite, busca: pedido.busca ?? null });
  return { tabelas: lista, tabela: detalhe, itens: itens.map(itemParaOMcp), itens_mostrados: itens.length };
}

// ─── Garantir ───────────────────────────────────────────────────────────────

export async function garantirTabelaDeValores(
  c: ContextoDaTabela,
  pedido: { nome: string; descricao?: string | null },
): Promise<{ desfecho: Desfecho; tabela: ReturnType<typeof tabelaParaOMcp>; aviso?: string }> {
  const nome = pedido.nome.trim();
  if (nome.length < NOME_MIN || nome.length > NOME_MAX) {
    throw new Recusa(`O nome da tabela vai de ${NOME_MIN} a ${NOME_MAX} caracteres.`);
  }
  const descricao = pedido.descricao?.trim() || null;
  if (descricao && descricao.length > DESCRICAO_MAX) {
    throw new Recusa(`A descrição da tabela vai até ${DESCRICAO_MAX} caracteres.`);
  }

  const existentes = (await listarTabelasDeValores(c.pool, c.orgId)).filter(
    (t) => chaveDoNome(t.nome) === chaveDoNome(nome),
  );
  if (existentes.length > 0) {
    const tabela = existentes[0]!;
    const avisos = [
      existentes.length > 1 ? `Há ${existentes.length} tabelas com este nome; esta é a mais recente.` : null,
      descricao !== null && descricao !== tabela.descricao
        ? "A tabela já existia: a descrição NÃO foi trocada (o MCP não edita tabela; isso será pela tela)."
        : null,
    ].filter((a): a is string => a !== null);
    return {
      desfecho: "ja_estava",
      tabela: tabelaParaOMcp(tabela, await contagemDe(c.pool, c.orgId, tabela.id)),
      ...(avisos.length > 0 ? { aviso: avisos.join(" ") } : {}),
    };
  }

  const tabela = await criarTabelaDeValores(c.pool, c.orgId, { nome, descricao }, c.autorUserId);
  // O código e o recurso da rota de criar; o antes (nada) e o depois.
  await audit({
    action: "tabela_de_valores.criada",
    organizationId: c.orgId,
    actorUserId: c.autorUserId,
    resourceType: "tabela_de_valores",
    resourceId: tabela.id,
    metadata: {
      nome: tabela.nome,
      via: "mcp_plataforma",
      token_id: c.tokenId,
      antes: null,
      depois: { nome: tabela.nome, descricao: tabela.descricao, ativa: tabela.ativa },
    },
    requestId: c.requestId,
  });
  return { desfecho: "criou", tabela: tabelaParaOMcp(tabela, { itens: 0, importacoes: 0 }) };
}

// ─── Importar ───────────────────────────────────────────────────────────────

export interface PedidoDeImportacao {
  tabela: string;
  linhas: LinhaPedida[];
  chave_do_arquivo?: string;
  nome_do_arquivo?: string;
  somente_previa?: boolean;
}

/** Só os motivos que aconteceram: a resposta do MCP não precisa dos zeros. */
function resumoSemZeros(resumo: Record<MotivoDeRecusa, number>): Partial<Record<MotivoDeRecusa, number>> {
  return Object.fromEntries(Object.entries(resumo).filter(([, n]) => n > 0)) as Partial<Record<MotivoDeRecusa, number>>;
}

function recusadasParaOMcp(fora: readonly LinhaRecusada[]) {
  return fora.slice(0, MAX_RECUSADAS_NA_RESPOSTA);
}

export async function importarTabelaDeValoresPeloMcp(c: ContextoDaTabela, pedido: PedidoDeImportacao) {
  const tabela = acharTabela(await listarTabelasDeValores(c.pool, c.orgId), pedido.tabela);

  const leitura = lerPlanilhaDaTabelaDeValores(matrizDasLinhas(pedido.linhas));
  if ("erro" in leitura) throw new Recusa(leitura.erro);

  const chave = pedido.chave_do_arquivo?.trim() || chaveDasLinhas(pedido.linhas);
  const previa = await previaDaPlanilha(c.pool, c.orgId, tabela.id, leitura, chave);
  const base = {
    tabela: { id: tabela.id, nome: tabela.nome },
    chave_do_arquivo: chave,
    total_linhas: previa.total_linhas,
    total_entram: previa.entram.length,
    total_recusadas: previa.fora.length,
    recusadas: recusadasParaOMcp(previa.fora),
    motivos: resumoSemZeros(previa.resumo),
  };

  if (pedido.somente_previa === true) {
    return {
      ...base,
      previa: true as const,
      gravou: false,
      entram: previa.entram.slice(0, 20).map(({ linha, item }) => ({ linha, ...itemParaOMcp(item) })),
    };
  }

  // A mesma regra da rota: nada entra e a chave é NOVA, não grava (nem o
  // registro da importação). A mesma chave de novo segue para `importar`, que
  // responde `repetida` sem gravar.
  if (previa.entram.length === 0 && !(await arquivoJaImportado(c.pool, c.orgId, tabela.id, chave))) {
    return {
      ...base,
      desfecho: "nada_entrou" as const,
      gravou: false,
      aviso: "Nenhuma linha pode entrar: confira o motivo de cada linha recusada, corrija e mande de novo.",
    };
  }

  const antes = await contagemDe(c.pool, c.orgId, tabela.id);
  const resultado = await importarTabelaDeValores(
    c.pool,
    c.orgId,
    tabela.id,
    {
      chave_do_arquivo: chave,
      nome_do_arquivo: pedido.nome_do_arquivo?.trim() || null,
      previa,
      linhas_lidas: previa.total_linhas,
    },
    c.autorUserId,
  );

  if (resultado.repetida) {
    return {
      ...base,
      desfecho: "ja_estava" as const,
      repetida: true,
      gravou: false,
      inseridos: 0,
      ja_existe: resultado.ja_existe,
      aviso: "Esta chave já foi importada nesta tabela: nada foi gravado agora. Os números são os da primeira importação.",
    };
  }

  const depois = await contagemDe(c.pool, c.orgId, tabela.id);
  // O código, o recurso e as contagens da rota (sem nome de arquivo e sem preço
  // de linha), com o antes e o depois da tabela e o caminho.
  await audit({
    action: "tabela_de_valores.importada",
    organizationId: c.orgId,
    actorUserId: c.autorUserId,
    resourceType: "tabela_de_valores",
    resourceId: tabela.id,
    metadata: {
      operation: "importar_planilha",
      via: "mcp_plataforma",
      token_id: c.tokenId,
      chave_do_arquivo: chave,
      linhas_lidas: previa.total_linhas,
      inseridos: resultado.inseridos,
      ja_existe: resultado.ja_existe,
      recusadas: previa.fora.length,
      motivos: resultado.resumo,
      antes,
      depois,
    },
    requestId: c.requestId,
  });

  return {
    ...base,
    desfecho: "importou" as const,
    repetida: false,
    gravou: true,
    inseridos: resultado.inseridos,
    ja_existe: resultado.ja_existe,
    antes,
    depois,
  };
}

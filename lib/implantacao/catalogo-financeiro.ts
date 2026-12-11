/**
 * FORK MIA (MIA-539) · O CATÁLOGO FINANCEIRO de um cliente pelo MCP de
 * plataforma: as CONTAS (caixa, banco), as FORMAS DE PAGAMENTO e o PLANO DE
 * CONTAS. Garantir em lote e ver.
 *
 * ── O caminho da tela que isto espelha ────────────────────────────────────
 *
 * A rota `app/api/v1/financeiro/catalogo/[tipo]/route.ts` (GET, POST, PATCH)
 * grava com o cliente da SESSÃO e deixa a RLS dizer quem escreve. Aqui o
 * cliente é o `service_role`, então toda leitura e toda escrita levam
 * `organization_id` explícito. O resto é o mesmo:
 *
 *  - o contrato de cada entidade é o de `lib/financeiro/catalogo.ts`
 *    (`SCHEMA_POR_ENTIDADE` na criação, `lerAlteracao` na edição, que grava só
 *    o que veio), e não uma cópia;
 *  - a MOEDA da conta é a da organização (`moedaDaOrganizacao`), nunca do
 *    pedido (#3379);
 *  - os mesmos códigos viram as mesmas recusas (23505 nome repetido entre os
 *    ativos, 23503 conta que não é desta organização);
 *  - a mesma trilha (`financeiro.catalogo_criado` e `financeiro.catalogo_alterado`).
 *
 * ── A chave: o NOME entre os ativos ───────────────────────────────────────
 *
 * O banco recusa dois nomes iguais entre os ativos de cada entidade; é por ele
 * que a reexecução reconhece o item. Já existe: atualiza só o que veio e
 * mudou. Igual: `ja_estava`, nenhuma escrita.
 *
 * ── O que fica de fora: INATIVAR ──────────────────────────────────────────
 *
 * O DELETE da rota inativa sem conferir se o item está em uso (forma de
 * pagamento ativa apontando para a conta, recorrência usando o plano) e não
 * tem volta pela API: o PATCH não reativa. Pela regra da MIA-539 (tirar só pelo
 * que a rota já recusa), inativar fica na tela, em Financeiro › Catálogo.
 *
 * A regra de comissão e o lançamento recorrente moram na mesma rota, mas não
 * entram aqui: a primeira é do módulo `financeiro` (comanda) e o segundo gera
 * lançamento todo mês. São pedidos próprios, se vierem.
 */
import { audit } from "@/lib/audit";
import { moedaDaOrganizacao } from "@/lib/catalogo/moeda-da-org";
import {
  COLUNAS_POR_ENTIDADE,
  ENTIDADES_DO_CATALOGO,
  ROTULO_DA_ENTIDADE,
  SCHEMA_POR_ENTIDADE,
  lerAlteracao,
  temColunaDeMoeda,
  type EntidadeDoCatalogo,
} from "@/lib/financeiro/catalogo";
import { Recusa } from "@/lib/mcp-plataforma/recusa";

import { chaveDoNome, mesmoConteudo, pareceUuid, type Implantacao } from "./base";

/** Quantos itens cada lista aceita por chamada. */
export const TETO_DO_CATALOGO_FINANCEIRO = 50;

/** As três entidades que a ferramenta monta, na ordem em que grava (a forma aponta para a conta). */
export const ENTIDADES_DA_FERRAMENTA = ["contas", "formas_de_pagamento", "planos_de_conta"] as const;
type EntidadeDaFerramenta = (typeof ENTIDADES_DA_FERRAMENTA)[number];

/** O tipo da conta, em português, e o valor que o banco guarda. */
export const TIPO_DA_CONTA = { caixa: "cash", banco: "bank", outro: "other" } as const;
/** A direção do plano de contas, em português, e o valor que o banco guarda. */
export const DIRECAO_DO_PLANO = { entrada: "in", saida: "out" } as const;

const TIPO_LIDO: Record<string, string> = { cash: "caixa", bank: "banco", other: "outro" };
const DIRECAO_LIDA: Record<string, string> = { in: "entrada", out: "saida" };

export interface ContaPedida {
  nome: string;
  tipo?: keyof typeof TIPO_DA_CONTA;
  saldo_inicial_cents?: number;
}
export interface FormaPedida {
  nome: string;
  /** Nome ou id de uma conta ATIVA (inclusive criada nesta chamada). null desliga a conta. */
  conta?: string | null;
}
export interface PlanoPedido {
  nome: string;
  direcao?: keyof typeof DIRECAO_DO_PLANO;
}
export interface PedidoDoCatalogoFinanceiro {
  contas?: ContaPedida[];
  formas_de_pagamento?: FormaPedida[];
  planos_de_conta?: PlanoPedido[];
}

type Linha = Record<string, unknown> & { id: string; name: string };

export interface ItemDoCatalogo {
  posicao: number;
  nome: string;
  desfecho: "criou" | "atualizou" | "ja_estava" | "recusado";
  id?: string;
  mudancas?: string[];
  motivo?: string;
}

/** Os itens ATIVOS de uma entidade desta organização, como a tela os lista. */
async function lerAtivos(c: Implantacao, tipo: EntidadeDoCatalogo, inativos = false): Promise<Linha[]> {
  let q = c.admin
    .from(ENTIDADES_DO_CATALOGO[tipo])
    .select(COLUNAS_POR_ENTIDADE[tipo])
    .eq("organization_id", c.orgId)
    .order("name", { ascending: true })
    .limit(500);
  if (!inativos) q = q.eq("is_active", true);
  const { data, error } = await q;
  if (error) throw new Error(`não consegui ler ${ROTULO_DA_ENTIDADE[tipo].toLowerCase()}: ${error.message}`);
  return (data ?? []) as unknown as Linha[];
}

/** A conta de uma forma de pagamento, pelo nome ou pelo id, entre as ATIVAS. */
function acharConta(contas: readonly Linha[], ref: string): string {
  const r = ref.trim();
  const porId = pareceUuid(r) ? contas.find((x) => x.id === r) : undefined;
  if (porId) return porId.id;
  const porNome = contas.filter((x) => chaveDoNome(x.name) === chaveDoNome(r));
  if (porNome.length === 1) return porNome[0]!.id;
  const existentes = contas.map((x) => `«${x.name}»`).slice(0, 20);
  throw new Recusa(
    `a conta «${r}» não existe entre as contas ativas deste cliente. ` +
      (existentes.length > 0 ? `As que existem: ${existentes.join(", ")}. ` : "Ainda não há conta. ") +
      "Mande a conta em `contas` (na mesma chamada ela é criada antes das formas), ou `conta: null` para cadastrar a forma sem conta.",
  );
}

/** O pedido em português vira o corpo que a rota recebe: só o que veio. */
function corpoDoItem(tipo: EntidadeDaFerramenta, item: Record<string, unknown>, contas: readonly Linha[]): Record<string, unknown> {
  const corpo: Record<string, unknown> = { name: typeof item.nome === "string" ? item.nome.trim() : item.nome };
  if (tipo === "contas") {
    if (item.tipo !== undefined) {
      const kind = TIPO_DA_CONTA[item.tipo as keyof typeof TIPO_DA_CONTA];
      if (!kind) throw new Recusa("`tipo` aceita caixa, banco ou outro.");
      corpo.kind = kind;
    }
    if (item.saldo_inicial_cents !== undefined) corpo.opening_balance_cents = item.saldo_inicial_cents;
  } else if (tipo === "formas_de_pagamento") {
    if (item.conta !== undefined) corpo.account_id = item.conta === null ? null : acharConta(contas, String(item.conta));
  } else if (item.direcao !== undefined) {
    const direction = DIRECAO_DO_PLANO[item.direcao as keyof typeof DIRECAO_DO_PLANO];
    if (!direction) throw new Recusa("`direcao` aceita entrada ou saida.");
    corpo.direction = direction;
  }
  return corpo;
}

/** Os nomes em português de cada coluna, para a resposta dizer o que mudou. */
const CAMPO_LIDO: Record<string, string> = {
  name: "nome",
  kind: "tipo",
  opening_balance_cents: "saldo_inicial_cents",
  account_id: "conta",
  direction: "direcao",
};

async function garantirEntidade(
  c: Implantacao,
  tipo: EntidadeDaFerramenta,
  itens: readonly Record<string, unknown>[],
  contasAtivas: Linha[],
): Promise<ItemDoCatalogo[]> {
  const tabela = ENTIDADES_DO_CATALOGO[tipo];
  const ativos = tipo === "contas" ? contasAtivas : await lerAtivos(c, tipo);
  const moeda = temColunaDeMoeda(tipo) && itens.length > 0 ? await moedaDaOrganizacao(c.admin, c.orgId) : null;
  const vistos = new Set<string>();
  const saida: ItemDoCatalogo[] = [];

  for (const [i, item] of itens.entries()) {
    const nome = typeof item.nome === "string" ? item.nome.trim() : "";
    const base = { posicao: i + 1, nome };
    try {
      const chave = chaveDoNome(nome);
      if (nome && vistos.has(chave)) throw new Recusa(`o nome «${nome}» aparece duas vezes nesta lista.`);
      vistos.add(chave);
      const corpo = corpoDoItem(tipo, item, contasAtivas);
      const atual = nome ? ativos.find((l) => chaveDoNome(l.name) === chave) : undefined;

      if (!atual) {
        // Criação: o contrato inteiro do POST da rota.
        const lido = SCHEMA_POR_ENTIDADE[tipo].safeParse(corpo);
        if (!lido.success) throw new Recusa(lido.error.issues[0]?.message ?? "corpo inválido");
        const linha: Record<string, unknown> = { ...lido.data, organization_id: c.orgId };
        if (moeda) linha.currency = moeda;
        const { data, error } = await c.admin.from(tabela).insert(linha).select(COLUNAS_POR_ENTIDADE[tipo]).single();
        if (error) throw recusaDoBanco(tipo, error);
        const criada = data as unknown as Linha;
        ativos.push(criada);
        await audit({
          action: "financeiro.catalogo_criado",
          actorUserId: c.autorUserId,
          organizationId: c.orgId,
          resourceType: tabela,
          resourceId: criada.id,
          requestId: c.requestId,
          metadata: { tipo, nome: lido.data.name, via: "mcp_plataforma" },
        });
        saida.push({ ...base, desfecho: "criou", id: criada.id });
        continue;
      }

      // Edição: o contrato do PATCH da rota, e só o que veio E mudou.
      const lido = lerAlteracao(tipo, corpo);
      if (!lido.ok) throw new Recusa(lido.mensagem);
      // O nome é a chave: achado pela chave (sem acento e sem caixa), o nome gravado fica
      // como está. Reexecutar com «pix» não troca o «Pix» que já existe.
      const campos = Object.fromEntries(
        Object.entries(lido.campos).filter(([k, v]) => k !== "name" && !mesmoConteudo(atual[k] ?? null, v ?? null)),
      );
      if (Object.keys(campos).length === 0) {
        saida.push({ ...base, desfecho: "ja_estava", id: atual.id });
        continue;
      }
      const { data, error } = await c.admin
        .from(tabela)
        .update(campos)
        .eq("id", atual.id)
        .eq("organization_id", c.orgId)
        .select(COLUNAS_POR_ENTIDADE[tipo])
        .maybeSingle();
      if (error) throw recusaDoBanco(tipo, error);
      if (!data) throw new Recusa("o item saiu do catálogo enquanto esta chamada rodava. Chame de novo.");
      Object.assign(atual, data as unknown as Record<string, unknown>);
      await audit({
        action: "financeiro.catalogo_alterado",
        actorUserId: c.autorUserId,
        organizationId: c.orgId,
        resourceType: tabela,
        resourceId: atual.id,
        requestId: c.requestId,
        metadata: { tipo, campos: Object.keys(campos), via: "mcp_plataforma" },
      });
      saida.push({ ...base, desfecho: "atualizou", id: atual.id, mudancas: Object.keys(campos).map((k) => CAMPO_LIDO[k] ?? k) });
    } catch (err) {
      if (!(err instanceof Recusa)) throw err;
      saida.push({ ...base, desfecho: "recusado", motivo: `${ROTULO_DA_ENTIDADE[tipo]} ${i + 1}: ${err.message}` });
    }
  }
  return saida;
}

/** Os mesmos códigos que a rota traduz, com a recusa que ensina. */
function recusaDoBanco(tipo: EntidadeDaFerramenta, error: { code?: string; message: string }): Error {
  if (error.code === "23505") return new Recusa("esse nome já existe entre os ativos (foi criado enquanto esta chamada rodava?). Chame de novo.");
  if (error.code === "23503") return new Recusa("a conta informada não existe neste cliente.");
  return new Error(`não consegui gravar ${ROTULO_DA_ENTIDADE[tipo].toLowerCase()}: ${error.message}`);
}

/** Garante as contas, depois as formas de pagamento (que podem apontar para elas), depois o plano de contas. */
export async function garantirCatalogoFinanceiro(c: Implantacao, pedido: PedidoDoCatalogoFinanceiro): Promise<Record<string, unknown>> {
  const listas = {
    contas: (pedido.contas ?? []) as unknown as Record<string, unknown>[],
    formas_de_pagamento: (pedido.formas_de_pagamento ?? []) as unknown as Record<string, unknown>[],
    planos_de_conta: (pedido.planos_de_conta ?? []) as unknown as Record<string, unknown>[],
  };
  if (ENTIDADES_DA_FERRAMENTA.every((t) => listas[t].length === 0)) {
    throw new Recusa(
      "Informe ao menos uma lista: `contas` (caixa, banco), `formas_de_pagamento` (Pix, cartão, dinheiro) ou `planos_de_conta` " +
        "(as categorias de entrada e saída). Veja o que já existe em plataforma_ver_catalogo_financeiro.",
    );
  }
  for (const t of ENTIDADES_DA_FERRAMENTA) {
    if (listas[t].length > TETO_DO_CATALOGO_FINANCEIRO) {
      throw new Recusa(`\`${t}\` aceita até ${TETO_DO_CATALOGO_FINANCEIRO} itens por chamada. Divida em mais chamadas. Nada foi gravado.`);
    }
  }

  // As contas ativas valem para as formas: as criadas nesta chamada entram na lista.
  const contasAtivas = await lerAtivos(c, "contas");
  const r: Record<string, ItemDoCatalogo[]> = {};
  for (const t of ENTIDADES_DA_FERRAMENTA) {
    if (listas[t].length > 0) r[t] = await garantirEntidade(c, t, listas[t], contasAtivas);
  }
  const todos = Object.values(r).flat();
  return {
    criados: todos.filter((x) => x.desfecho === "criou").length,
    atualizados: todos.filter((x) => x.desfecho === "atualizou").length,
    ja_estavam: todos.filter((x) => x.desfecho === "ja_estava").length,
    recusados: todos.filter((x) => x.desfecho === "recusado").length,
    ...r,
  };
}

/** O catálogo como a tela o lista: os ativos (ou todos, com `inativos`), em português. */
export async function verCatalogoFinanceiro(c: Implantacao, inativos: boolean): Promise<Record<string, unknown>> {
  const [contas, formas, planos] = await Promise.all([
    lerAtivos(c, "contas", inativos),
    lerAtivos(c, "formas_de_pagamento", inativos),
    lerAtivos(c, "planos_de_conta", inativos),
  ]);
  const nomeDaConta = new Map((inativos ? contas : await lerAtivos(c, "contas", true)).map((x) => [x.id, x.name]));
  return {
    contas: contas.map((x) => ({
      id: x.id,
      nome: x.name,
      tipo: TIPO_LIDO[String(x.kind)] ?? x.kind,
      saldo_inicial_cents: x.opening_balance_cents,
      moeda: x.currency,
      ativo: x.is_active,
    })),
    formas_de_pagamento: formas.map((x) => ({
      id: x.id,
      nome: x.name,
      conta: x.account_id ? (nomeDaConta.get(String(x.account_id)) ?? null) : null,
      conta_id: x.account_id ?? null,
      ativo: x.is_active,
    })),
    planos_de_conta: planos.map((x) => ({
      id: x.id,
      nome: x.name,
      direcao: DIRECAO_LIDA[String(x.direction)] ?? x.direction,
      ativo: x.is_active,
    })),
    ...(formas.some((x) => !x.account_id)
      ? { aviso: "Forma de pagamento sem conta é aceita no cadastro, mas não fecha comanda: escolha a conta com plataforma_garantir_catalogo_financeiro." }
      : {}),
  };
}

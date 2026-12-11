/**
 * FORK MIA (MIA-536) — GARANTIR e VER o catálogo de SERVIÇOS de um cliente.
 *
 * ── O caminho da tela que isto reusa ──────────────────────────────────────
 *
 * Cada item é o "Novo serviço" e o "Editar serviço" da tela
 * (`POST /api/v1/servicos` e `PATCH /api/v1/servicos/[id]`, upstream #3372),
 * feitos em lote:
 *
 *  - o MESMO contrato (`servicoCreateSchema`, `servicoPatchSchema` e a régua
 *    `problemasDoServico`, `lib/schemas/servicos.ts`): o que a tela recusa, a
 *    ferramenta recusa;
 *  - a MESMA escrita: `salvarServico` (`fn_catalogo_servicos_salvar`), que
 *    grava item e detalhe juntos, com a família travada e o sinal conferido no
 *    estado final;
 *  - a moeda vem da ORGANIZAÇÃO (`moedaDaOrganizacao`), nunca do pedido;
 *  - o módulo `catalogo_servicos` é da INSTALAÇÃO (ADR-0002). Desligado, a rota
 *    responde 404; aqui, uma recusa que diz o caminho.
 *
 * ── Repetir sem duplicar ──────────────────────────────────────────────────
 *
 * A identidade é o CÓDIGO, sem diferença de maiúscula (`chaveDoCodigo`, a regra
 * do catálogo). Código novo cria; código de um serviço que já existe atualiza SÓ
 * os campos que vieram e são diferentes, com a revisão lida na hora (a mesma
 * trava de concorrência da tela); igual, `ja_estava`. Código de um produto de
 * prateleira é recusado: um serviço é um produto com detalhe, e virar serviço
 * mudaria o que o agente responde sobre um item que já vende.
 *
 * ── Variação ──────────────────────────────────────────────────────────────
 *
 * `variacao_de` é o CÓDIGO do principal (que já existe, ou que veio antes na
 * mesma lista). A variação tem código, nome e preço próprios; tipo, unidade,
 * prazo, sinal e instruções moram no principal (o CHECK do banco recusa o
 * contrário, e a régua recusa antes, com o campo nomeado).
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { audit } from "@/lib/audit";
import { moedaDaOrganizacao } from "@/lib/catalogo/moeda-da-org";
import { chaveDoCodigo } from "@/lib/catalogo/planilha";
import { linhaDoCatalogo, montarServicos, type ServicoMontado, type TipoDeServico, type UnidadeDeCobranca } from "@/lib/catalogo/servicos";
import {
  MODULO_SERVICOS,
  SERVICOS_POR_PAGINA,
  camposDaRecusa,
  detalheDoItem,
  listarServicos,
  salvarServico,
  type ResultadoDaEscrita,
} from "@/lib/catalogo/servicos-supabase";
import { moduloLigado } from "@/lib/instalacao/modulos";
import { Recusa } from "@/lib/mcp-plataforma/recusa";
import { precoParaCentavos } from "@/lib/schemas/produtos";
import {
  problemasDoServico,
  servicoCreateSchema,
  servicoPatchSchema,
  type EntradaDeServico,
  type RegraDoServico,
} from "@/lib/schemas/servicos";

import type { Desfecho, Implantacao } from "./base";

/** Quantos serviços (principais e variações) uma chamada aceita. */
export const TETO_DE_SERVICOS = 50;

/** O teto de linhas por resposta do PostgREST (`max_rows`). */
const PAGINA = 1000;

export interface ServicoPedido {
  codigo?: string;
  nome: string;
  descricao?: string | null;
  /** Em CENTAVOS. R$ 350,00 = 35000. */
  preco_cents?: number;
  /** Alternativa em texto, lida como a planilha lê: "R$ 1.499,90". */
  preco?: string;
  tipo?: TipoDeServico;
  unidade?: UnidadeDeCobranca;
  prazo_dias_uteis?: number | null;
  sinal?: { tipo: "percentual" | "fixo"; valor: number } | null;
  instrucoes_ia?: string | null;
  ia_oferece?: boolean;
  /** O CÓDIGO do serviço principal, quando o item é uma variação dele. */
  variacao_de?: string;
}

export interface ItemDosServicos {
  /** A posição do item na lista do pedido, a partir de 1. */
  posicao: number;
  codigo: string | null;
  nome: string;
  desfecho: Desfecho | "recusado";
  id?: string;
  /** Os campos que mudaram, ou o motivo da recusa. */
  mudancas?: string[];
  motivo?: string;
}

export interface ServicosGarantidos {
  total: number;
  criados: number;
  atualizados: number;
  ja_estavam: number;
  recusados: number;
  itens: ItemDosServicos[];
}

/** A frase de cada regra do contrato, para a recusa dizer o que corrigir. */
const FRASE_DA_REGRA: Record<RegraDoServico, string> = {
  variacao_herda_tipo: "a variação herda o `tipo` do principal: tire o campo",
  variacao_herda_unidade: "a variação herda a `unidade` do principal: tire o campo",
  variacao_herda_prazo: "a variação herda o prazo do principal: tire `prazo_dias_uteis`",
  variacao_herda_sinal: "a variação herda o sinal do principal: tire `sinal`",
  tipo_obrigatorio: "falta o `tipo` (hora_marcada, projeto ou recorrente)",
  unidade_obrigatoria: "falta a `unidade` de cobrança",
  prazo_so_em_projeto: "`prazo_dias_uteis` só vale para serviço do tipo projeto",
  prazo_minimo: "`prazo_dias_uteis` é um número inteiro de 1 a 3650",
  prazo_fora_da_faixa: "`prazo_dias_uteis` é um número inteiro de 1 a 3650",
  sinal_percentual_fora_da_faixa: "o sinal percentual vai de 1 a 100",
  sinal_fixo_invalido: "o sinal fixo é um número inteiro de centavos, de 1 para cima",
  sinal_fixo_acima_do_preco: "o sinal fixo passa do preço da variação mais barata: seria pedir de entrada mais do que o serviço custa",
  servico_sem_estoque: "serviço não controla estoque",
  unidade_incompativel:
    "a `unidade` não combina com o `tipo`: hora_marcada se cobra por sessao ou hora; projeto por valor_fechado ou hora; recorrente por mes, trimestre ou ano",
  sinal_invalido: "o sinal é { tipo: \"percentual\", valor: 1 a 100 } ou { tipo: \"fixo\", valor: centavos }",
  forma_invalida: "a combinação de `tipo` e `unidade` não é aceita",
  pai_invalido: "o principal da variação não foi encontrado (ou é ele mesmo uma variação)",
  tipo_invalido: "`tipo` é hora_marcada, projeto ou recorrente",
  unidade_invalida: "`unidade` é sessao, hora, valor_fechado, mes, trimestre ou ano",
  preco_negativo: "o preço não pode ser negativo",
  instrucoes_longas: "`instrucoes_ia` tem até 2000 caracteres",
  revisao_invalida: "a revisão do serviço é inválida",
  codigo_invalido: "o código tem de 1 a 60 caracteres",
  nome_invalido: "o nome tem de 2 a 200 caracteres",
  descricao_invalida: "a descrição tem até 2000 caracteres",
};

function frase(codigo: string): string {
  return FRASE_DA_REGRA[codigo as RegraDoServico] ?? codigo;
}

/** Os detalhes de recusa (campo → códigos) em uma frase. */
function motivoDosDetalhes(detalhes: Record<string, unknown>): string {
  const partes: string[] = [];
  for (const [campo, valor] of Object.entries(detalhes)) {
    const codigos = Array.isArray(valor) ? (valor as unknown[]).map(String) : [];
    for (const c of codigos) partes.push(FRASE_DA_REGRA[c as RegraDoServico] ? frase(c) : `\`${campo}\`: ${c}`);
  }
  return partes.length > 0 ? [...new Set(partes)].join("; ") : "o serviço não passou nas regras do cadastro";
}

function motivoDoZod(erro: { issues: Array<{ path: PropertyKey[]; message: string }> }): string {
  return [...new Set(erro.issues.map((i) => (FRASE_DA_REGRA[i.message as RegraDoServico] ? frase(i.message) : `\`${i.path.join(".") || "item"}\`: ${i.message}`)))].join("; ");
}

function motivoDaEscrita(r: Extract<ResultadoDaEscrita, { ok: false }>): string {
  if (r.motivo === "codigo_repetido") return "já existe um item do catálogo com esse código (outra chamada gravou ao mesmo tempo). Chame de novo: ele será atualizado.";
  if (r.motivo === "revisao_velha") return "o serviço foi alterado ao mesmo tempo por outra pessoa ou chamada. Chame de novo: a revisão é lida outra vez.";
  if (r.motivo === "nao_encontrado") return "o serviço (ou o principal da variação) sumiu entre a conferência e a gravação. Chame de novo.";
  return motivoDosDetalhes(camposDaRecusa(r.detalhe));
}

/** Recusa se o módulo da instalação está desligado. Mesma régua da rota: só a instalação. */
async function conferirModulo(c: Implantacao): Promise<void> {
  if (await moduloLigado(c.admin, MODULO_SERVICOS)) return;
  throw new Recusa(
    "O catálogo de SERVIÇOS é um módulo opcional da instalação (`catalogo_servicos`) e não está instalado aqui: sem ele não há onde gravar tipo, unidade, prazo e sinal. " +
      "Quem instala é a administração da plataforma, na tela de módulos da instalação (não há ferramenta para isso). " +
      "Até lá, o que a empresa vende entra como produto, com plataforma_garantir_produtos.",
  );
}

interface ItemGravado {
  id: string;
  codigo: string;
  nome: string;
  descricao: string | null;
  preco_cents: number;
}

/** Todos os códigos do catálogo da organização (produtos e serviços), pela chave sem maiúscula. */
async function catalogoPorChave(admin: SupabaseClient, orgId: string): Promise<Map<string, ItemGravado[]>> {
  const porChave = new Map<string, ItemGravado[]>();
  let lidos = 0;
  // Avança pelo que VEIO e para na página vazia: `max_rows` menor que a página não corta o catálogo.
  for (;;) {
    const { data, error } = await admin
      .from("catalog_products")
      .select("id, codigo, nome, descricao, preco_cents")
      .eq("organization_id", orgId)
      .order("codigo")
      .range(lidos, lidos + PAGINA - 1);
    if (error) throw new Error(`não consegui conferir o catálogo atual, então nada foi alterado: ${error.message}`);
    if (!data || data.length === 0) break;
    lidos += data.length;
    for (const linha of data as unknown as ItemGravado[]) {
      const chave = chaveDoCodigo(linha.codigo);
      porChave.set(chave, [...(porChave.get(chave) ?? []), linha]);
    }
  }
  return porChave;
}

function codigoDoItem(item: ServicoPedido): { codigo: string } | { motivo: string } {
  const bruto = (item.codigo ?? item.nome ?? "").replace(/\s+/g, " ").trim();
  if (bruto.length === 0) return { motivo: "falta o `codigo` (ou o `nome`, que vira o código)." };
  if (bruto.length > 60) {
    return { motivo: 'o nome passa de 60 caracteres e não serve de código. Informe um `codigo` curto e estável (ex.: "CONSULTORIA").' };
  }
  return { codigo: bruto };
}

/** O preço em centavos, ou o motivo. `null` = não veio. */
function precoDoItem(item: ServicoPedido): { cents: number | null } | { motivo: string } {
  if (item.preco_cents !== undefined) return { cents: item.preco_cents };
  if (item.preco !== undefined) {
    const cents = precoParaCentavos(item.preco);
    if (cents === null) return { motivo: `preço não reconhecido ("${item.preco}"). Escreva assim: "1.499,90", ou use \`preco_cents\` em centavos (149990).` };
    return { cents };
  }
  return { cents: null };
}

function mesmoSinal(
  pedido: ServicoPedido["sinal"],
  atual: { sinal_tipo: string | null; sinal_percentual: number | string | null; sinal_cents: number | string | null },
): boolean {
  if (!pedido) return atual.sinal_tipo === null;
  if (pedido.tipo !== atual.sinal_tipo) return false;
  const valor = pedido.tipo === "percentual" ? atual.sinal_percentual : atual.sinal_cents;
  return valor !== null && Number(valor) === pedido.valor;
}

export async function garantirServicos(c: Implantacao, pedidos: ServicoPedido[]): Promise<ServicosGarantidos> {
  if (pedidos.length === 0) throw new Recusa("Mande ao menos um serviço em `servicos`.");
  if (pedidos.length > TETO_DE_SERVICOS) {
    throw new Recusa(`São até ${TETO_DE_SERVICOS} serviços por chamada; mande o resto em outra chamada.`);
  }
  await conferirModulo(c);

  const moeda = await moedaDaOrganizacao(c.admin, c.orgId);
  const catalogo = await catalogoPorChave(c.admin, c.orgId);
  const itens: ItemDosServicos[] = [];
  const vistos = new Map<string, number>();

  for (let i = 0; i < pedidos.length; i += 1) {
    const item = pedidos[i]!;
    const posicao = i + 1;
    const nome = (item.nome ?? "").trim();
    const recusar = (codigo: string | null, motivo: string) => itens.push({ posicao, codigo, nome, desfecho: "recusado", motivo });

    const cod = codigoDoItem(item);
    if ("motivo" in cod) {
      recusar(null, cod.motivo);
      continue;
    }
    const codigo = cod.codigo;
    const chave = chaveDoCodigo(codigo);
    const anterior = vistos.get(chave);
    if (anterior !== undefined) {
      recusar(codigo, `código repetido nesta chamada ("${codigo}"): já está no item ${anterior}. Maiúsculas e minúsculas não mudam o código.`);
      continue;
    }
    vistos.set(chave, posicao);

    const preco = precoDoItem(item);
    if ("motivo" in preco) {
      recusar(codigo, preco.motivo);
      continue;
    }

    // O principal da variação: pelo código, no catálogo (inclusive o que nasceu nesta chamada).
    let paiId: string | null = null;
    if (item.variacao_de !== undefined) {
      const pai = catalogo.get(chaveDoCodigo(item.variacao_de.trim()))?.[0];
      const detalheDoPai = pai ? await detalheDoItem(c.admin, c.orgId, pai.id) : null;
      if (!pai || !detalheDoPai || detalheDoPai.pai_product_id !== null) {
        recusar(
          codigo,
          `o principal "${item.variacao_de}" não é um serviço principal desta empresa. Cadastre o principal antes (ou antes na mesma lista) e use o código dele em \`variacao_de\`.`,
        );
        continue;
      }
      paiId = pai.id;
    }

    const existentes = catalogo.get(chave) ?? [];
    const exato = existentes.find((e) => e.codigo === codigo);
    if (existentes.length > 0 && !exato) {
      recusar(
        codigo,
        `"${codigo}": este código já está no catálogo escrito ${existentes.map((e) => `"${e.codigo}"`).join(", ")}. ` +
          "Maiúsculas e minúsculas não mudam o código: escreva igual ao do catálogo para atualizar o serviço.",
      );
      continue;
    }

    // ── serviço novo: o POST da tela ────────────────────────────────────────
    if (!exato) {
      if (preco.cents === null) {
        recusar(codigo, "falta o preço. Informe `preco_cents` em CENTAVOS (R$ 350,00 = 35000) ou `preco` em texto (\"350,00\"). Preço 0 é serviço gratuito.");
        continue;
      }
      const lido = servicoCreateSchema.safeParse({
        codigo,
        nome,
        descricao: item.descricao ?? undefined,
        preco_cents: preco.cents,
        tipo: item.tipo,
        unidade: item.unidade,
        prazo_dias_uteis: item.prazo_dias_uteis,
        sinal: item.sinal,
        instrucoes_ia: item.instrucoes_ia,
        ia_oferece: item.ia_oferece,
        pai_id: paiId,
      });
      if (!lido.success) {
        recusar(codigo, motivoDoZod(lido.error));
        continue;
      }
      const input = lido.data;
      const ehVariacao = paiId !== null;
      if (ehVariacao && input.instrucoes_ia) {
        recusar(codigo, "as instruções para a IA moram no principal: tire `instrucoes_ia` da variação");
        continue;
      }
      const r = await salvarServico(c.admin, c.orgId, null, {
        item: { codigo: input.codigo, nome: input.nome, descricao: input.descricao ?? null, preco_cents: input.preco_cents, moeda },
        detalhe: ehVariacao
          ? { pai_product_id: paiId, ia_oferece: input.ia_oferece }
          : {
              tipo: input.tipo,
              unidade: input.unidade,
              prazo_dias_uteis: input.prazo_dias_uteis ?? null,
              sinal_tipo: input.sinal?.tipo ?? null,
              sinal_percentual: input.sinal?.tipo === "percentual" ? input.sinal.valor : null,
              sinal_cents: input.sinal?.tipo === "fixo" ? input.sinal.valor : null,
              instrucoes_ia: input.instrucoes_ia ?? null,
              ia_oferece: input.ia_oferece,
            },
      });
      if (!r.ok) {
        recusar(codigo, motivoDaEscrita(r));
        continue;
      }
      void audit({
        organizationId: c.orgId,
        actorUserId: c.autorUserId,
        action: ehVariacao ? "catalog_service.variation_created" : "catalog_service.created",
        resourceType: "catalog_products",
        resourceId: r.productId,
        requestId: c.requestId,
      });
      // A variação que vier depois na mesma lista acha este principal.
      catalogo.set(chave, [{ id: r.productId, codigo: input.codigo, nome: input.nome, descricao: input.descricao ?? null, preco_cents: input.preco_cents }]);
      itens.push({ posicao, codigo, nome, desfecho: "criou", id: r.productId });
      continue;
    }

    // ── serviço que já existe: o PATCH da tela, só com o que veio e mudou ───
    const detalhe = await detalheDoItem(c.admin, c.orgId, exato.id);
    if (!detalhe) {
      recusar(
        codigo,
        `"${codigo}" é um PRODUTO do catálogo, não um serviço. Um produto não vira serviço por aqui: use outro código para o serviço, ou atualize o produto com plataforma_garantir_produtos.`,
      );
      continue;
    }
    const ehVariacao = detalhe.pai_product_id !== null;
    if (item.variacao_de !== undefined && detalhe.pai_product_id !== paiId) {
      recusar(
        codigo,
        ehVariacao
          ? `"${codigo}" é variação de outro principal, e a variação não muda de principal. Use outro código para a variação nova.`
          : `"${codigo}" é um serviço PRINCIPAL e não vira variação. Tire \`variacao_de\`, ou use outro código para a variação.`,
      );
      continue;
    }
    if (ehVariacao && item.instrucoes_ia !== undefined && item.instrucoes_ia !== null) {
      recusar(codigo, "as instruções para a IA moram no principal: tire `instrucoes_ia` da variação");
      continue;
    }

    const patch: Record<string, unknown> = {};
    const mudancas: string[] = [];
    const muda = (campo: string, rotulo: string, valor: unknown) => {
      patch[campo] = valor;
      mudancas.push(rotulo);
    };
    if (item.nome !== undefined && nome !== exato.nome) muda("nome", "nome", nome);
    if (item.descricao !== undefined && (item.descricao?.trim() || null) !== (exato.descricao ?? null)) muda("descricao", "descrição", item.descricao);
    if (preco.cents !== null && preco.cents !== Number(exato.preco_cents)) muda("preco_cents", "preço", preco.cents);
    if (item.ia_oferece !== undefined && item.ia_oferece !== detalhe.ia_oferece) muda("ia_oferece", "a IA oferece", item.ia_oferece);
    // Na variação estes chegam à régua, que recusa com o campo nomeado.
    if (item.tipo !== undefined && item.tipo !== detalhe.tipo) muda("tipo", "tipo", item.tipo);
    if (item.unidade !== undefined && item.unidade !== detalhe.unidade) muda("unidade", "unidade", item.unidade);
    if (item.prazo_dias_uteis !== undefined && (item.prazo_dias_uteis ?? null) !== detalhe.prazo_dias_uteis) muda("prazo_dias_uteis", "prazo", item.prazo_dias_uteis);
    if (item.sinal !== undefined && !mesmoSinal(item.sinal, detalhe)) muda("sinal", "sinal", item.sinal);
    if (!ehVariacao && item.instrucoes_ia !== undefined && (item.instrucoes_ia?.trim() || null) !== (detalhe.instrucoes_ia ?? null)) {
      muda("instrucoes_ia", "instruções para a IA", item.instrucoes_ia);
    }

    if (mudancas.length === 0) {
      itens.push({ posicao, codigo, nome: exato.nome, desfecho: "ja_estava", id: exato.id });
      continue;
    }

    const lido = servicoPatchSchema.safeParse({ ...patch, expected_revision: detalhe.revision });
    if (!lido.success) {
      recusar(codigo, motivoDoZod(lido.error));
      continue;
    }
    const p = lido.data;

    // A régua sobre a linha MESCLADA, como a rota: `prazo` sem `tipo` pode valer
    // ou não, e quem sabe é o que já está gravado.
    const atual = linhaDoCatalogo(
      { id: exato.id, codigo: "", nome: "", descricao: null, preco_cents: 0, moeda: "BRL", ativo: true },
      detalhe,
    );
    const mesclado: EntradaDeServico = {
      tipo: (p.tipo ?? atual.tipo_servico ?? null) as TipoDeServico | null,
      unidade: (p.unidade ?? atual.unidade_cobranca ?? null) as UnidadeDeCobranca | null,
      prazo_dias_uteis: p.prazo_dias_uteis === undefined ? atual.prazo_dias_uteis : p.prazo_dias_uteis,
      sinal:
        p.sinal === undefined
          ? atual.sinal_tipo === "percentual" && atual.sinal_percentual !== null
            ? { tipo: "percentual" as const, valor: atual.sinal_percentual }
            : atual.sinal_tipo === "fixo" && atual.sinal_cents !== null
              ? { tipo: "fixo" as const, valor: atual.sinal_cents }
              : null
          : p.sinal,
      pai_id: atual.pai_id,
      controla_estoque: false,
      quantidade: 0,
    };
    const problemas = problemasDoServico(mesclado);
    if (problemas.length > 0) {
      recusar(codigo, [...new Set(problemas.map((x) => frase(x.codigo)))].join("; "));
      continue;
    }

    const r = await salvarServico(c.admin, c.orgId, exato.id, {
      item: {
        ...(p.nome !== undefined ? { nome: p.nome } : {}),
        ...(p.descricao !== undefined ? { descricao: p.descricao } : {}),
        ...(p.preco_cents !== undefined ? { preco_cents: p.preco_cents } : {}),
      },
      detalhe: {
        ...(!ehVariacao && p.tipo !== undefined ? { tipo: p.tipo } : {}),
        ...(!ehVariacao && p.unidade !== undefined ? { unidade: p.unidade } : {}),
        ...(!ehVariacao && p.prazo_dias_uteis !== undefined ? { prazo_dias_uteis: p.prazo_dias_uteis } : {}),
        ...(!ehVariacao && p.sinal !== undefined
          ? {
              sinal_tipo: p.sinal?.tipo ?? null,
              sinal_percentual: p.sinal?.tipo === "percentual" ? p.sinal.valor : null,
              sinal_cents: p.sinal?.tipo === "fixo" ? p.sinal.valor : null,
            }
          : {}),
        ...(!ehVariacao && p.instrucoes_ia !== undefined ? { instrucoes_ia: p.instrucoes_ia } : {}),
        ...(p.ia_oferece !== undefined ? { ia_oferece: p.ia_oferece } : {}),
      },
      expectedRevision: p.expected_revision,
    });
    if (!r.ok) {
      recusar(codigo, motivoDaEscrita(r));
      continue;
    }
    void audit({
      organizationId: c.orgId,
      actorUserId: c.autorUserId,
      action: ehVariacao ? "catalog_service.variation_updated" : "catalog_service.updated",
      resourceType: "catalog_products",
      resourceId: exato.id,
      requestId: c.requestId,
    });
    itens.push({ posicao, codigo, nome: p.nome ?? exato.nome, desfecho: "atualizou", id: exato.id, mudancas });
  }

  itens.sort((a, b) => a.posicao - b.posicao);
  return {
    total: itens.length,
    criados: itens.filter((x) => x.desfecho === "criou").length,
    atualizados: itens.filter((x) => x.desfecho === "atualizou").length,
    ja_estavam: itens.filter((x) => x.desfecho === "ja_estava").length,
    recusados: itens.filter((x) => x.desfecho === "recusado").length,
    itens,
  };
}

export interface ServicosLidos {
  pagina: number;
  por_pagina: number;
  tem_mais: boolean;
  servicos: ServicoMontado[];
}

/** Uma página de serviços (principais, cada um com as variações), como o GET da tela. */
export async function verServicos(c: Implantacao, pagina = 1): Promise<ServicosLidos> {
  await conferirModulo(c);
  const { linhas, principais, temMais } = await listarServicos(c.admin, c.orgId, pagina);
  const ordem = new Map(principais.map((id, i) => [id, i]));
  const servicos = montarServicos(linhas).sort((a, b) => (ordem.get(a.id) ?? 0) - (ordem.get(b.id) ?? 0));
  return { pagina, por_pagina: SERVICOS_POR_PAGINA, tem_mais: temMais, servicos };
}

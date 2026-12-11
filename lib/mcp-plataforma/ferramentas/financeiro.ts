/**
 * FORK MIA (MIA-539) · O CATÁLOGO FINANCEIRO de um cliente: contas, formas de
 * pagamento e plano de contas. Garantir em lote e ver. As operações moram em
 * `lib/implantacao/catalogo-financeiro.ts`, sobre o mesmo contrato da rota
 * `app/api/v1/financeiro/catalogo/[tipo]` (`lib/financeiro/catalogo.ts`).
 *
 * Montar o catálogo é `implantar_configuracao`: não fala com ninguém de fora e
 * não lança dinheiro nenhum (o saldo inicial é o ponto de partida da conta do
 * cliente, não um lançamento).
 */
import { z } from "zod";

import {
  DIRECAO_DO_PLANO,
  garantirCatalogoFinanceiro,
  TETO_DO_CATALOGO_FINANCEIRO,
  TIPO_DA_CONTA,
  verCatalogoFinanceiro,
  type PedidoDoCatalogoFinanceiro,
} from "@/lib/implantacao/catalogo-financeiro";

import type { FerramentaDePlataforma } from "../tipos";
import { alvo, ORGANIZACAO, ORG_DE_EXEMPLO } from "./comum";

const NOME = z.string().describe("O nome, de 2 a 80 caracteres. É a chave: o mesmo nome de novo ATUALIZA o item.");
const TIPOS = Object.keys(TIPO_DA_CONTA) as [keyof typeof TIPO_DA_CONTA, ...Array<keyof typeof TIPO_DA_CONTA>];
const DIRECOES = Object.keys(DIRECAO_DO_PLANO) as [keyof typeof DIRECAO_DO_PLANO, ...Array<keyof typeof DIRECAO_DO_PLANO>];

export const FERRAMENTAS_DO_FINANCEIRO: readonly FerramentaDePlataforma[] = [
  {
    name: "plataforma_garantir_catalogo_financeiro",
    description:
      "Monta o CATÁLOGO FINANCEIRO de um cliente (Financeiro › Catálogo): as CONTAS onde o dinheiro entra e sai (caixa, banco), " +
      "as FORMAS DE PAGAMENTO que a empresa aceita (Pix, cartão, dinheiro), cada uma ligada a uma conta, e o PLANO DE CONTAS " +
      "(as categorias de entrada e de saída dos lançamentos). " +
      `Até ${TETO_DO_CATALOGO_FINANCEIRO} itens por lista. ` +
      "GARANTIR quer dizer: pode ser chamada de novo sem duplicar. A chave é o NOME entre os itens ativos (a chave ignora maiúsculas e acentos, e o nome já gravado fica como está; trocar o nome de um item é pela tela). " +
      "Item novo é criado; o que já existe tem atualizados SÓ os campos que vieram e mudaram; igual, `ja_estava`. " +
      "A resposta lista os itens UM A UM, por lista e pela posição: `criou`, `atualizou`, `ja_estava` ou `recusado`, com o motivo. Um item recusado NÃO derruba os outros. " +
      "ORDEM: as contas são gravadas antes das formas, então a forma pode citar uma conta criada na mesma chamada. " +
      "A moeda da conta é a da empresa (plataforma_configurar_empresa), nunca do pedido. " +
      "O QUE NÃO FAZ: não inativa nem apaga item (é pela tela, Financeiro › Catálogo: a rota inativa sem conferir se o item está em uso e não tem volta), " +
      "não lança entrada nem saída, não cria regra de comissão nem lançamento recorrente, e não mexe em cobrança da plataforma.",
    inputSchema: {
      organization_id: ORGANIZACAO,
      contas: z
        .array(
          z
            .object({
              nome: NOME,
              tipo: z.enum(TIPOS).optional().describe("caixa, banco ou outro. Padrão no novo: caixa."),
              saldo_inicial_cents: z
                .number()
                .int()
                .optional()
                .describe("O saldo com que a conta começa, em CENTAVOS (R$ 1.500,00 = 150000). Pode ser negativo. Padrão no novo: 0."),
            })
            .strict(),
        )
        .max(TETO_DO_CATALOGO_FINANCEIRO)
        .optional()
        .describe("As contas: caixa da loja, conta no banco."),
      formas_de_pagamento: z
        .array(
          z
            .object({
              nome: NOME,
              conta: z
                .string()
                .nullable()
                .optional()
                .describe(
                  "Nome ou id da conta ATIVA onde o dinheiro desta forma cai. null tira a conta. Sem conta a forma é aceita, mas não fecha comanda.",
                ),
            })
            .strict(),
        )
        .max(TETO_DO_CATALOGO_FINANCEIRO)
        .optional()
        .describe("As formas de pagamento: Pix, cartão de crédito, dinheiro."),
      planos_de_conta: z
        .array(
          z
            .object({
              nome: NOME,
              direcao: z.enum(DIRECOES).optional().describe("entrada ou saida. Obrigatória no novo (não há padrão, de propósito)."),
            })
            .strict(),
        )
        .max(TETO_DO_CATALOGO_FINANCEIRO)
        .optional()
        .describe("O plano de contas: Serviços (entrada), Aluguel (saida), Comissão (saida)."),
    },
    exemplo: {
      organization_id: ORG_DE_EXEMPLO,
      contas: [
        { nome: "Caixa da recepção", tipo: "caixa" },
        { nome: "Banco Exemplo", tipo: "banco", saldo_inicial_cents: 150000 },
      ],
      formas_de_pagamento: [
        { nome: "Pix", conta: "Banco Exemplo" },
        { nome: "Dinheiro", conta: "Caixa da recepção" },
      ],
      planos_de_conta: [
        { nome: "Serviços", direcao: "entrada" },
        { nome: "Aluguel", direcao: "saida" },
      ],
    },
    operacao: "implantar_configuracao",
    handler: async (ctx, args) => {
      const { c } = await alvo(ctx, args);
      const { organization_id: _org, ...pedido } = args;
      return garantirCatalogoFinanceiro(c, pedido as unknown as PedidoDoCatalogoFinanceiro);
    },
  },

  {
    name: "plataforma_ver_catalogo_financeiro",
    description:
      "O CATÁLOGO FINANCEIRO de um cliente, como a tela Financeiro › Catálogo o mostra: as contas (tipo, saldo inicial, moeda), " +
      "as formas de pagamento (com a conta de cada uma) e o plano de contas (entrada ou saida). " +
      "QUANDO USAR: antes de plataforma_garantir_catalogo_financeiro, para ver os nomes que já existem, e depois, para conferir o que foi gravado. " +
      "Por padrão vêm só os ativos; `inativos: true` traz também os que saíram de uso (pela tela).",
    inputSchema: {
      organization_id: ORGANIZACAO,
      inativos: z.boolean().optional().describe("true traz também os itens inativos. Padrão: só os ativos."),
    },
    exemplo: { organization_id: ORG_DE_EXEMPLO },
    operacao: null,
    handler: async (ctx, args) => {
      const { c } = await alvo(ctx, args);
      return verCatalogoFinanceiro(c, args.inativos === true);
    },
  },
];

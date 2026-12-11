/**
 * FORK MIA (MIA-536) · O CATÁLOGO DE SERVIÇOS de um cliente: garantir em lote e
 * ver. É o módulo opcional `catalogo_servicos` do upstream (#3372, ADR-0002); as
 * operações moram em `lib/implantacao/servicos.ts`, sobre a mesma escrita das
 * rotas `POST /api/v1/servicos` e `PATCH /api/v1/servicos/[id]`.
 */
import { z } from "zod";

import { TIPOS_DE_SERVICO, UNIDADES_DE_COBRANCA } from "@/lib/catalogo/servicos";
import { garantirServicos, TETO_DE_SERVICOS, verServicos, type ServicoPedido } from "@/lib/implantacao/servicos";

import type { FerramentaDePlataforma } from "../tipos";
import { alvo, ORGANIZACAO, ORG_DE_EXEMPLO } from "./comum";

// O item é conferido UM A UM dentro da operação (com o contrato da tela), para a
// resposta dizer qual entrou e qual foi recusado. Aqui fica só a forma.
const servico = z
  .object({
    codigo: z
      .string()
      .max(60)
      .optional()
      .describe(
        "O código do serviço na empresa. É a identidade: uma nova chamada com o mesmo código ATUALIZA o serviço. " +
          "Maiúsculas e minúsculas não mudam o código. Sem código, o nome vira o código (até 60 caracteres).",
      ),
    nome: z.string().describe("O nome do serviço ou da variação, de 2 a 200 caracteres."),
    descricao: z.string().nullable().optional().describe("O que inclui, para quem é, como funciona. É daqui que o agente tira o que responde. Até 2000 caracteres. null apaga."),
    preco_cents: z.number().optional().describe("O preço em CENTAVOS, número inteiro. R$ 350,00 = 35000. 0 é serviço gratuito. Obrigatório no serviço novo."),
    preco: z.string().optional().describe('Alternativa a `preco_cents`: o preço em texto ("R$ 1.499,90", "350").'),
    tipo: z
      .enum(TIPOS_DE_SERVICO)
      .optional()
      .describe("Só no PRINCIPAL, obrigatório no novo: `hora_marcada` (consulta, sessão), `projeto` (entrega com prazo) ou `recorrente` (plano mensal, trimestral, anual)."),
    unidade: z
      .enum(UNIDADES_DE_COBRANCA)
      .optional()
      .describe(
        "Só no PRINCIPAL, obrigatória no novo: como se cobra. hora_marcada: `sessao` ou `hora`; projeto: `valor_fechado` ou `hora`; recorrente: `mes`, `trimestre` ou `ano`.",
      ),
    prazo_dias_uteis: z.number().nullable().optional().describe("Só em serviço do tipo `projeto`: o prazo de entrega em dias úteis (1 a 3650). null tira."),
    sinal: z
      .object({
        tipo: z.enum(["percentual", "fixo"]).describe("`percentual` do preço ou valor `fixo`."),
        valor: z.number().describe("Percentual de 1 a 100, ou o valor fixo em CENTAVOS."),
      })
      .strict()
      .nullable()
      .optional()
      .describe("Só no PRINCIPAL: o sinal (entrada) que o agente informa. O fixo não passa do preço da variação mais barata. null tira."),
    instrucoes_ia: z.string().nullable().optional().describe("Só no PRINCIPAL: o que o agente precisa saber para oferecer o serviço (até 2000 caracteres). null apaga."),
    ia_oferece: z.boolean().optional().describe("false tira o serviço (ou a variação) do que o agente oferece, sem apagar. Padrão no novo: true."),
    variacao_de: z
      .string()
      .max(60)
      .optional()
      .describe(
        "Para uma VARIAÇÃO (ex.: o pacote de 4 sessões): o CÓDIGO do serviço principal, que já existe ou vem ANTES na mesma lista. " +
          "A variação tem código, nome e preço próprios; tipo, unidade, prazo, sinal e instruções são do principal.",
      ),
  })
  .strict();

export const FERRAMENTAS_DE_SERVICOS: readonly FerramentaDePlataforma[] = [
  {
    name: "plataforma_garantir_servicos",
    description:
      "Cadastra ou atualiza, em LOTE, os SERVIÇOS de um cliente: o que a empresa vende que não é produto de prateleira (consulta, projeto com prazo e sinal, plano mensal), com variações. " +
      "Cada serviço tem tipo, unidade de cobrança, preço e, se for o caso, prazo e sinal; o agente responde com isso («a partir de», o sinal calculado, o prazo). " +
      `Até ${TETO_DE_SERVICOS} itens por chamada. ` +
      "GARANTIR quer dizer: pode ser chamada de novo sem duplicar. A chave é o CÓDIGO (ou o nome, sem código). " +
      "Serviço novo é criado; serviço que já existe tem atualizados SÓ os campos que vieram e mudaram; igual, `ja_estava`. " +
      "A resposta lista os itens UM A UM, pela posição: `criou`, `atualizou`, `ja_estava` ou `recusado`, com o motivo. Um item recusado NÃO derruba os outros. " +
      "VARIAÇÃO: `variacao_de` com o código do principal; mande o principal antes, na mesma lista ou numa chamada anterior. " +
      "A moeda é a da empresa (plataforma_configurar_empresa). " +
      "ANTES DE: o catálogo de serviços é um módulo opcional da INSTALAÇÃO (`catalogo_servicos`); desligado, a ferramenta recusa e diz o caminho. " +
      "ATENÇÃO: o agente que já está no ar passa a responder com o preço gravado aqui, na hora. " +
      "O QUE NÃO FAZ: não apaga serviço (para tirar do agente, `ia_oferece: false`), não sobe foto, não transforma produto em serviço " +
      "(código de produto de prateleira é recusado) e não cria o serviço da AGENDA (hora marcada com horário é plataforma_garantir_tipos_de_agendamento).",
    inputSchema: {
      organization_id: ORGANIZACAO,
      servicos: z.array(servico).min(1).max(TETO_DE_SERVICOS).describe(`A lista de serviços e variações, de 1 a ${TETO_DE_SERVICOS}.`),
    },
    exemplo: {
      organization_id: ORG_DE_EXEMPLO,
      servicos: [
        {
          codigo: "SITE-INST",
          nome: "Site institucional",
          descricao: "Site de até 5 páginas, com formulário de contato.",
          preco_cents: 450000,
          tipo: "projeto",
          unidade: "valor_fechado",
          prazo_dias_uteis: 20,
          sinal: { tipo: "percentual", valor: 30 },
        },
        { codigo: "SITE-INST-10", nome: "Site institucional (até 10 páginas)", preco: "R$ 6.500,00", variacao_de: "SITE-INST" },
      ],
    },
    operacao: "implantar_configuracao",
    handler: async (ctx, args) => {
      const { c } = await alvo(ctx, args);
      return garantirServicos(c, args.servicos as ServicoPedido[]);
    },
  },

  {
    name: "plataforma_ver_servicos",
    description:
      "Os SERVIÇOS do catálogo de um cliente, como a tela os mostra: cada principal com código, tipo, unidade, prazo, sinal (já calculado), " +
      "«a partir de», instruções para a IA, se a IA oferece, a revisão e as variações com o preço de cada uma. " +
      "QUANDO USAR: para conferir o que plataforma_garantir_servicos gravou, ou para achar o código de um serviço antes de atualizá-lo. " +
      "Devolve 50 serviços por página (`pagina`, a partir de 1); `tem_mais` diz se há a próxima. " +
      "O catálogo de serviços é um módulo opcional da INSTALAÇÃO: desligado, a ferramenta recusa. Os produtos de prateleira estão em plataforma_ver_catalogo.",
    inputSchema: {
      organization_id: ORGANIZACAO,
      pagina: z.number().int().min(1).max(1000).optional().describe("A página, a partir de 1. Padrão: 1."),
    },
    exemplo: { organization_id: ORG_DE_EXEMPLO },
    operacao: null,
    handler: async (ctx, args) => {
      const { c } = await alvo(ctx, args);
      return verServicos(c, typeof args.pagina === "number" ? args.pagina : 1);
    },
  },
];

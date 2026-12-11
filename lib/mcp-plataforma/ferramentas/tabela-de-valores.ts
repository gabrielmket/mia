/**
 * FORK MIA (MIA-424) · A TABELA DE VALORES DE NEGOCIAÇÃO (9386) NO MCP DE PLATAFORMA.
 *
 *   plataforma_ver_tabela_de_valores        leitura: as tabelas, itens, importações e um item por código
 *   plataforma_garantir_tabela_de_valores   `implantar_configuracao`: cria a tabela pelo nome, sem duplicar
 *   plataforma_importar_tabela_de_valores   `implantar_configuracao`: as linhas, com prévia, pela porta do upstream
 *
 * A operação mora em `lib/implantacao/tabela-de-valores.ts`, que espelha as duas
 * rotas do upstream (`app/api/v1/tabelas-de-valores/`). O banco é o pool do
 * motor (`getRequestPool`), o mesmo que as rotas usam: o store do upstream é
 * escrito sobre `pg`, não sobre o cliente do Supabase.
 *
 * Nada aqui fala com o agente nem com a conversa: ligar a tabela à negociação é
 * a fatia 2 do upstream (#4612), que chega pela fusão.
 */
import { z } from "zod";

import { getRequestPool } from "@/lib/agent-engine/db/request-pool";
import {
  DESCRICAO_MAX,
  garantirTabelaDeValores,
  importarTabelaDeValoresPeloMcp,
  NOME_MAX,
  NOME_MIN,
  TETO_DE_LINHAS,
  verTabelaDeValores,
  type ContextoDaTabela,
  type LinhaPedida,
} from "@/lib/implantacao/tabela-de-valores";

import type { ContextoDaFerramenta, FerramentaDePlataforma } from "../tipos";
import { alvo, ORGANIZACAO, ORG_DE_EXEMPLO } from "./comum";

async function contexto(ctx: ContextoDaFerramenta, args: Record<string, unknown>): Promise<ContextoDaTabela> {
  const { org } = await alvo(ctx, args);
  return { pool: getRequestPool(), orgId: org.id, autorUserId: ctx.autorUserId, tokenId: ctx.tokenId, requestId: ctx.requestId };
}

const SOBRE_A_TABELA = "A tabela: o NOME (como foi criada) ou o id que plataforma_ver_tabela_de_valores devolve.";
const TABELA = z.string().min(1).describe(SOBRE_A_TABELA);

const CENTAVOS = z.number().int();
const TEXTO_DE_VALOR = z.string().max(40);

// A linha é conferida UMA A UMA pelo leitor da planilha do upstream: aqui fica
// só a forma. Faltar código, descrição ou valor vira recusa DA LINHA, com motivo,
// e não derruba a chamada.
const linha = z
  .object({
    codigo: z.string().max(200).optional().describe("O código do procedimento (de 2 a 60 caracteres). É a identidade na tabela."),
    descricao: z.string().max(1000).optional().describe("A descrição do procedimento (de 2 a 300 caracteres)."),
    valor_brl_partida_cents: CENTAVOS.optional().describe("Valor de PARTIDA em reais, em CENTAVOS (R$ 120,00 = 12000)."),
    valor_brl_limite_cents: CENTAVOS.optional().describe("Valor LIMITE em reais, em centavos. Nunca menor que a partida."),
    valor_us_partida_cents: CENTAVOS.optional().describe("Valor de PARTIDA em US, em centavos (US 30,00 = 3000)."),
    valor_us_limite_cents: CENTAVOS.optional().describe("Valor LIMITE em US, em centavos. Nunca menor que a partida."),
    valor_brl_partida: TEXTO_DE_VALOR.optional().describe('Alternativa a `valor_brl_partida_cents`: o valor em texto, como na planilha ("R$ 1.234,56", "120,00").'),
    valor_brl_limite: TEXTO_DE_VALOR.optional(),
    valor_us_partida: TEXTO_DE_VALOR.optional(),
    valor_us_limite: TEXTO_DE_VALOR.optional(),
    unidade: z.string().max(200).optional().describe("A unidade (ex.: US, sessão, dente). Até 40 caracteres."),
    observacao: z.string().max(2000).optional().describe("Observação do procedimento. Até 500 caracteres."),
  })
  .strict();

export const FERRAMENTAS_DA_TABELA_DE_VALORES: readonly FerramentaDePlataforma[] = [
  {
    name: "plataforma_ver_tabela_de_valores",
    description:
      "Confere a TABELA DE VALORES DE NEGOCIAÇÃO de um cliente (procedimento a procedimento: valor de PARTIDA e valor LIMITE, em US e em reais; a tabela de credenciamento de uma clínica, por exemplo). " +
      "Sem filtro: as tabelas da empresa, cada uma com quantos itens e quantas importações tem. " +
      "Com `tabela` (nome ou id): a tabela, as últimas 10 importações (chave, linhas lidas, aceitas e recusadas) e os primeiros itens por código (`busca` filtra por código ou descrição; `limite` até 200). " +
      "Com `codigo`: aquele procedimento, com os centavos e a faixa escrita (`faixa_brl`, `faixa_us`); com uma tabela só, `tabela` pode faltar. " +
      "O QUE NÃO FAZ: não lê a tabela de outra empresa e não diz o que o agente negocia (a tabela ainda não chega ao agente).",
    inputSchema: {
      organization_id: ORGANIZACAO,
      tabela: z.string().min(1).optional().describe(`${SOBRE_A_TABELA} Com uma tabela só, pode faltar.`),
      codigo: z.string().min(1).max(60).optional().describe("O código de um procedimento, para ler só ele."),
      busca: z.string().max(100).optional().describe("Filtra os itens por código ou descrição (contém)."),
      limite: z.number().int().min(1).max(200).optional().describe("Quantos itens mostrar, de 1 a 200 (padrão 20)."),
    },
    exemplo: { organization_id: ORG_DE_EXEMPLO, tabela: "Credenciamento 2026", codigo: "1010" },
    operacao: null,
    handler: async (ctx, args) =>
      verTabelaDeValores(await contexto(ctx, args), {
        ...(typeof args.tabela === "string" ? { tabela: args.tabela } : {}),
        ...(typeof args.codigo === "string" ? { codigo: args.codigo } : {}),
        ...(typeof args.busca === "string" ? { busca: args.busca } : {}),
        ...(typeof args.limite === "number" ? { limite: args.limite } : {}),
      }),
  },
  {
    name: "plataforma_garantir_tabela_de_valores",
    description:
      "Cria a TABELA DE VALORES DE NEGOCIAÇÃO de um cliente pelo NOME (ex.: \"Credenciamento 2026\"), vazia; os procedimentos entram depois, com plataforma_importar_tabela_de_valores. " +
      "GARANTIR: se já existe tabela com o mesmo nome (sem diferenciar maiúscula nem acento), responde `ja_estava` com ela e não cria outra. " +
      `Nome de ${NOME_MIN} a ${NOME_MAX} caracteres; descrição opcional até ${DESCRICAO_MAX}. ` +
      "O QUE NÃO FAZ: não renomeia, não troca a descrição de uma tabela que já existe, não desativa nem apaga tabela.",
    inputSchema: {
      organization_id: ORGANIZACAO,
      nome: z.string().describe(`O nome da tabela, de ${NOME_MIN} a ${NOME_MAX} caracteres.`),
      descricao: z.string().optional().describe(`Para que serve a tabela, até ${DESCRICAO_MAX} caracteres.`),
    },
    exemplo: { organization_id: ORG_DE_EXEMPLO, nome: "Credenciamento 2026", descricao: "Tabela do convênio odontológico" },
    operacao: "implantar_configuracao",
    handler: async (ctx, args) =>
      garantirTabelaDeValores(await contexto(ctx, args), {
        nome: String(args.nome),
        descricao: typeof args.descricao === "string" ? args.descricao : null,
      }),
  },
  {
    name: "plataforma_importar_tabela_de_valores",
    description:
      "Importa os PROCEDIMENTOS de uma tabela de valores de negociação (crie a tabela antes com plataforma_garantir_tabela_de_valores): cada linha com `codigo`, `descricao` e as pontas da faixa, " +
      "em reais e/ou em US, cada valor em CENTAVOS (`valor_brl_partida_cents`) OU em texto como na planilha (`valor_brl_partida: \"R$ 120,00\"`). " +
      `Até ${TETO_DE_LINHAS} linhas por chamada. Sempre roda a PRÉVIA antes de gravar (a mesma da tela); \`somente_previa: true\` para só conferir. ` +
      "As regras, as mesmas da planilha: código e descrição obrigatórios; ao menos uma moeda; partida e limite vêm juntos na mesma moeda; o LIMITE nunca é menor que a PARTIDA; código repetido na lista fica de fora. " +
      "Linha recusada volta em `recusadas` com a posição na lista (`linha`, a partir de 1), o código do motivo e a frase, e NÃO derruba as outras. " +
      "Procedimento cujo código já está na tabela fica como está (`ja_existe_na_tabela`): o preço gravado nunca é trocado por importação. " +
      "`chave_do_arquivo`: o SHA-256 do arquivo de onde as linhas vieram (ou outra chave estável); sem ela, a chave é tirada das próprias linhas. A MESMA chave de novo responde `repetida: true` e não grava nada. " +
      "O QUE NÃO FAZ: não edita nem apaga procedimento, não sobe arquivo .xlsx (mande as linhas lidas) e não liga a tabela ao agente.",
    inputSchema: {
      organization_id: ORGANIZACAO,
      tabela: TABELA,
      linhas: z.array(linha).min(1).max(TETO_DE_LINHAS).describe(`Os procedimentos, de 1 a ${TETO_DE_LINHAS}.`),
      chave_do_arquivo: z.string().min(8).max(128).optional().describe("A chave estável da importação (de preferência o SHA-256 do arquivo). A mesma chave não grava duas vezes."),
      nome_do_arquivo: z.string().max(200).optional().describe("O nome do arquivo de origem, para o registro da importação."),
      somente_previa: z.boolean().optional().describe("true: só mostra o que entra e o que fica de fora, sem gravar nada."),
    },
    exemplo: {
      organization_id: ORG_DE_EXEMPLO,
      tabela: "Credenciamento 2026",
      linhas: [
        { codigo: "1010", descricao: "Consulta clínica", valor_brl_partida_cents: 12000, valor_brl_limite_cents: 18000 },
        { codigo: "2020", descricao: "Radiografia periapical", valor_brl_partida: "R$ 45,50", valor_brl_limite: "R$ 70,00" },
      ],
      somente_previa: true,
    },
    operacao: "implantar_configuracao",
    // A trilha do servidor (`plataforma.mcp_executado`) leva só contagens: a
    // tabela inteira de preços de um cliente não vai para a auditoria (a rota
    // também só audita contagens).
    redigirParaAuditoria: (args) => ({
      organization_id: args.organization_id,
      tabela: args.tabela,
      linhas: Array.isArray(args.linhas) ? args.linhas.length : 0,
      chave_do_arquivo: args.chave_do_arquivo,
      somente_previa: args.somente_previa === true,
    }),
    handler: async (ctx, args) =>
      importarTabelaDeValoresPeloMcp(await contexto(ctx, args), {
        tabela: String(args.tabela),
        linhas: args.linhas as LinhaPedida[],
        ...(typeof args.chave_do_arquivo === "string" ? { chave_do_arquivo: args.chave_do_arquivo } : {}),
        ...(typeof args.nome_do_arquivo === "string" ? { nome_do_arquivo: args.nome_do_arquivo } : {}),
        ...(args.somente_previa === true ? { somente_previa: true } : {}),
      }),
  },
];

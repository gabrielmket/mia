/**
 * FORK MIA (MIA-547) · AS CAMPANHAS DE WHATSAPP de um cliente: o rascunho, os
 * textos salvos (os modelos de campanha), a lista de exclusão e a prévia do
 * público. As operações moram em `lib/implantacao/campanhas-de-whatsapp.ts`,
 * sobre o mesmo contrato das rotas `app/api/v1/campaigns`, `campaigns/[id]`,
 * `campaigns/preview`, `campaign-templates` e `campaign-suppressions`.
 *
 * As duas de escrita são `implantar_configuracao`: montam, não falam com
 * ninguém de fora. Preparar, iniciar, agendar, pausar, retomar e cancelar
 * (`campaigns/[id]/[acao]`), o ritmo de campanha fora do rascunho e tirar
 * número da lista de exclusão continuam só na tela.
 */
import { z } from "zod";

import {
  garantirCampanhasDeWhatsapp,
  porNaListaDeExclusao,
  TETO_DA_LISTA_DE_EXCLUSAO,
  TETO_DE_CAMPANHAS,
  TETO_DE_TEXTOS_SALVOS,
  verCampanhasDeWhatsapp,
  type ExclusaoPedida,
  type PedidoDasCampanhas,
  type PreviaPedida,
} from "@/lib/implantacao/campanhas-de-whatsapp";

import type { FerramentaDePlataforma } from "../tipos";
import { alvo, ORGANIZACAO, ORG_DE_EXEMPLO } from "./comum";

const PUBLICO = z
  .record(z.string(), z.unknown())
  .describe(
    "O recorte do público, o mesmo da tela: com_todas_tags, com_alguma_tag, sem_tags (etiquetas), funis, etapas, responsaveis (ids), " +
      "situacoes_do_negocio (open, won, lost), sem_interacao_ha_dias, com_interacao_ha_dias, cadastrado_de e cadastrado_ate (data ISO), " +
      "origens, incluir_contatos e excluir_contatos (ids) e limite (até 5000, padrão 500). Pelo menos um critério. " +
      'Ex.: { "com_alguma_tag": ["Lista de Outubro"], "sem_interacao_ha_dias": 30 }.',
  );

export const FERRAMENTAS_DE_CAMPANHAS: readonly FerramentaDePlataforma[] = [
  {
    name: "plataforma_garantir_campanhas_de_whatsapp",
    description:
      "Monta as CAMPANHAS DE WHATSAPP de um cliente (Broadcast › Campanhas) em RASCUNHO, e os TEXTOS SALVOS (os modelos de campanha que a tela oferece para começar). " +
      `Até ${TETO_DE_CAMPANHAS} campanhas e ${TETO_DE_TEXTOS_SALVOS} textos por chamada. ` +
      "GARANTIR quer dizer: pode ser chamada de novo sem duplicar. A chave é o NOME (sem acento e sem caixa): rascunho novo é criado; o que já existe tem gravado SÓ o que veio e mudou; igual, `ja_estava`. " +
      "Com dois rascunhos de mesmo nome, mande o `id`. " +
      "O CONTEÚDO SEGUE O NÚMERO, como na tela: no número por QR vai `texto` (com {{nome}} e as variáveis da tela); no número oficial vai `modelo` APROVADO pela Meta, conferido no número. " +
      "A VELOCIDADE segue o conteúdo: rapida e transmissao só com modelo aprovado no número oficial (no QR a rajada leva ao banimento), e o broadcast pede variáveis de texto fixo. " +
      "A BASE LEGAL é obrigatória no rascunho novo (consentimento, ou interesse_legitimo com `referencia_lia`); quem dispara confere na tela. " +
      "A resposta lista item a item: `criou`, `atualizou` (com o que mudou), `ja_estava`, `tirou`, `ja_nao_estava` ou `recusado`, com o motivo. Um item recusado NÃO derruba os outros. " +
      "O QUE NÃO FAZ: NÃO DISPARA. Não prepara a lista, não inicia, não agenda, não pausa, não retoma e não cancela (é pela tela, por uma pessoa da empresa); " +
      "não edita campanha que já saiu do rascunho, nem o ritmo dela (a tela permite desacelerar uma campanha em andamento; o MCP, não); " +
      "não cria campanha de e-mail (essa é plataforma_criar_campanha_de_email). Na empresa de demonstração o rascunho é recusado (não há número); os textos salvos valem.",
    inputSchema: {
      organization_id: ORGANIZACAO,
      campanhas: z
        .array(
          z
            .object({
              nome: z.string().describe("O nome da campanha, até 160 caracteres. É a chave: o mesmo nome de novo EDITA o rascunho."),
              id: z.string().optional().describe("O id do rascunho, só quando há dois com o mesmo nome (de plataforma_ver_campanhas_de_whatsapp)."),
              descricao: z.string().nullable().optional().describe("Uma nota interna da campanha. Não vai para o contato."),
              numero: z
                .string()
                .optional()
                .describe("O número de WhatsApp que envia: nome, telefone ou id (plataforma_ver_configuracao, seção `canais`). Obrigatório no rascunho novo."),
              numeros_extras: z
                .array(z.string())
                .max(10)
                .optional()
                .describe("Mais números para o rodízio (nome, telefone ou id). Só com `texto`: campanha com modelo sai por um número só. [] tira o rodízio."),
              texto: z.string().nullable().optional().describe("O texto da campanha, no número por QR. Até 4096 caracteres."),
              modelo: z
                .object({
                  nome: z.string().describe("O nome do modelo aprovado na Meta."),
                  idioma: z.string().describe('O idioma do modelo, ex.: "pt_BR".'),
                  variaveis: z
                    .record(z.string(), z.unknown())
                    .optional()
                    .describe('De onde vem cada variável do modelo, como na tela. Ex.: { "1": { "kind": "fixed", "value": "Academia Alfa" } }.'),
                })
                .nullable()
                .optional()
                .describe("O modelo aprovado, no número oficial. null tira o modelo."),
              base_legal: z
                .enum(["consentimento", "interesse_legitimo"])
                .optional()
                .describe("Com base em quê a pessoa recebe. Obrigatória no rascunho novo."),
              referencia_lia: z
                .string()
                .nullable()
                .optional()
                .describe("A referência da avaliação de interesse legítimo (LIA). Obrigatória com interesse_legitimo."),
              publico: PUBLICO.optional(),
              intervalo_segundos: z.number().int().nullable().optional().describe("Segundos entre um envio e outro (1 a 86400). null devolve a decisão ao número."),
              janela_inicio_hora: z.number().int().nullable().optional().describe("A hora em que o envio pode começar no dia (0 a 23). Vai junto com `janela_fim_hora`: as duas, ou as duas nulas."),
              janela_fim_hora: z.number().int().nullable().optional().describe("A hora em que o envio para no dia (1 a 24, depois do início)."),
              teto_diario: z.number().int().nullable().optional().describe("Quantos envios por dia, no máximo (1 a 10000)."),
              teto_horario: z.number().int().nullable().optional().describe("Quantos envios por hora, no máximo (1 a 10000)."),
              velocidade: z
                .enum(["gradual", "rapida", "transmissao"])
                .optional()
                .describe("gradual (padrão), rapida ou transmissao. As duas últimas só com modelo aprovado no número oficial."),
              dividir_em_baloes: z.boolean().optional().describe("true manda o texto em balões, um por parágrafo. Modelo aprovado nunca se divide."),
              funil: z.string().nullable().optional().describe("O funil onde nasce o negócio de quem responder (nome ou id). null devolve ao número."),
              etapa: z.string().nullable().optional().describe("A etapa desse funil (nome ou id). Pede o funil."),
              agente: z.string().nullable().optional().describe("O agente que atende quem responder (nome ou id). null devolve ao número."),
            })
            .strict(),
        )
        .max(TETO_DE_CAMPANHAS)
        .optional()
        .describe("Os rascunhos de campanha de WhatsApp."),
      textos_salvos: z
        .array(
          z
            .object({
              nome: z.string().describe("O nome do texto salvo, até 120 caracteres. É a chave."),
              texto: z.string().describe("O texto, até 4096 caracteres."),
            })
            .strict(),
        )
        .max(TETO_DE_TEXTOS_SALVOS)
        .optional()
        .describe("Os textos salvos (os modelos de campanha). Mudar um texto salvo não muda campanha nenhuma que já o usou."),
      tirar_textos_salvos: z
        .array(z.string())
        .max(TETO_DE_TEXTOS_SALVOS)
        .optional()
        .describe("Nomes (ou ids) dos textos salvos a tirar da lista. Não apaga campanha que o usou. O que já não estava responde `ja_nao_estava`."),
    },
    exemplo: {
      organization_id: ORG_DE_EXEMPLO,
      campanhas: [
        {
          nome: "Volta às aulas",
          numero: "Recepção",
          texto: "Oi, {{nome}}! As turmas de dezembro da Academia Alfa abriram. Quer garantir sua vaga?",
          base_legal: "consentimento",
          publico: { com_alguma_tag: ["Lista de Outubro"] },
        },
      ],
      textos_salvos: [{ nome: "Convite de turma nova", texto: "Oi, {{nome}}! Abrimos uma turma nova. Quer saber os horários?" }],
    },
    operacao: "implantar_configuracao",
    handler: async (ctx, args) => {
      const { c, org } = await alvo(ctx, args);
      const { organization_id: _org, ...pedido } = args;
      return garantirCampanhasDeWhatsapp(c, pedido as unknown as PedidoDasCampanhas, org.demonstracao);
    },
  },

  {
    name: "plataforma_excluir_das_campanhas",
    description:
      "Põe telefones na LISTA DE EXCLUSÃO das campanhas de um cliente: nenhuma campanha manda para eles. " +
      `Até ${TETO_DA_LISTA_DE_EXCLUSAO} por chamada. ` +
      "QUANDO USAR: na implantação, com a lista de quem já pediu para não receber em outra ferramenta. " +
      "Pode ser chamada de novo: o telefone que já está na lista responde `ja_estava`. O telefone é guardado em hash; a resposta traz só os 4 últimos dígitos. " +
      "Não é o descadastro do contato: o atendimento continua normal se a pessoa escrever. " +
      "O QUE NÃO FAZ: não TIRA ninguém da lista (é pela tela, por uma pessoa da empresa: quem pediu para sair não volta pelo MCP) e não manda nada.",
    inputSchema: {
      organization_id: ORGANIZACAO,
      numeros: z
        .array(
          z
            .object({
              telefone: z.string().describe("O telefone com DDI e DDD, ex.: +55 31 900000002."),
              motivo: z.string().nullable().optional().describe("Por que está na lista, até 240 caracteres. Ex.: pediu para não receber."),
              contato_id: z.string().nullable().optional().describe("O id do contato deste cliente, se houver."),
            })
            .strict(),
        )
        .max(TETO_DA_LISTA_DE_EXCLUSAO)
        .describe("Os telefones a pôr na lista."),
    },
    exemplo: {
      organization_id: ORG_DE_EXEMPLO,
      numeros: [{ telefone: "+55 31 900000002", motivo: "pediu para não receber" }],
    },
    operacao: "implantar_configuracao",
    handler: async (ctx, args) => {
      const { c } = await alvo(ctx, args);
      return porNaListaDeExclusao(c, (args.numeros ?? []) as ExclusaoPedida[]);
    },
  },

  {
    name: "plataforma_ver_campanhas_de_whatsapp",
    description:
      "As CAMPANHAS DE WHATSAPP de um cliente: cada campanha com o estado (só o `rascunho` se edita pelo MCP), o número, o texto ou o modelo, a base legal, o ritmo e a lista preparada; " +
      "os TEXTOS SALVOS; e a LISTA DE EXCLUSÃO (quantos e os últimos, só com os 4 últimos dígitos). " +
      "Com `previa`, conta o PÚBLICO como a tela conta antes de preparar (a mesma conta da preparação): quantos entram, quantos saem e por quê. " +
      "A prévia NÃO GRAVA nada e não traz nome de contato, só números. " +
      "QUANDO USAR: antes de plataforma_garantir_campanhas_de_whatsapp, para ver os nomes que já existem, e depois, para conferir o rascunho e o tamanho do público.",
    inputSchema: {
      organization_id: ORGANIZACAO,
      previa: z
        .object({
          campanha: z.string().optional().describe("O nome ou o id de uma campanha: conta pelo público e pelo texto gravados nela."),
          publico: PUBLICO.optional(),
          texto: z.string().optional().describe("O texto, para contar quem fica de fora por falta de um dado que ele usa ({{nome}})."),
        })
        .strict()
        .optional()
        .describe("A prévia do público. Mande `campanha`, ou `publico` (com `texto`, se quiser)."),
    },
    exemplo: { organization_id: ORG_DE_EXEMPLO, previa: { publico: { com_alguma_tag: ["Lista de Outubro"] } } },
    operacao: null,
    handler: async (ctx, args) => {
      const { c } = await alvo(ctx, args);
      return verCampanhasDeWhatsapp(c, { previa: args.previa as PreviaPedida | undefined });
    },
  },
];

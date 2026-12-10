/**
 * FORK MIA (MIA-602, dívida 25) · A CONFIGURAÇÃO DE IA QUE A IMPLANTAÇÃO FAZ E
 * QUE SÓ TINHA TELA. A fatia IA da catraca do MCP
 * (`lib/mcp-plataforma/cobertura-das-rotas.ts`): das 13 rotas de escrita de
 * `app/api/v1/ai/` sem classe, as cinco que a implantação usa ganham ferramenta.
 *
 *   plataforma_ver_respostas_da_ia        leitura: o teto de respostas por conversa (com o
 *                                         da trava de robô ao lado), os ajustes de estilo e a voz
 *   plataforma_configurar_respostas_da_ia `implantar_configuracao`: as três, para a empresa inteira
 *   plataforma_testar_agente              `implantar_configuracao`: simula uma mensagem contra o
 *                                         rascunho (ou a publicada); gasta IA, não envia nada
 *   plataforma_instalar_skill             `implantar_configuracao`: copia uma skill do catálogo da
 *                                         plataforma para a empresa, para editar as etiquetas dela
 *
 * A regra mora em `lib/implantacao/respostas-da-ia.ts`, `lib/implantacao/testar-agente.ts`
 * e `lib/implantacao/skills-do-agente.ts`; aqui só a forma do pedido.
 */
import { z } from "zod";

import { SILENCIO_DO_TETO_DE_RESPOSTAS_MINUTOS_MAXIMO } from "@/lib/agent-engine/agent/teto-de-respostas";
import { AJUSTES_DE_ESTILO } from "@/lib/agent-engine/guardrails/ajustes-de-estilo-da-org";
import { configurarRespostasDaIa, verRespostasDaIa, type PedidoDeRespostasDaIa } from "@/lib/implantacao/respostas-da-ia";
import { instalarSkillDaPlataforma } from "@/lib/implantacao/skills-do-agente";
import { testarAgente, type PedidoDeTeste } from "@/lib/implantacao/testar-agente";

import type { FerramentaDePlataforma } from "../tipos";
import { alvo, ORGANIZACAO, ORG_DE_EXEMPLO } from "./comum";

const DESCRICAO_DO_AJUSTE: Record<(typeof AJUSTES_DE_ESTILO)[number], string> = {
  sem_travessao_longo: "true troca o travessão longo por vírgula em toda resposta da IA (o travessão denuncia texto de máquina).",
};

export const FERRAMENTAS_DA_CONFIGURACAO_DA_IA: readonly FerramentaDePlataforma[] = [
  {
    name: "plataforma_ver_respostas_da_ia",
    description:
      "Mostra como a IA responde, para a EMPRESA INTEIRA (vale para todo agente dela): " +
      "(1) `teto_de_respostas`: quantas respostas automáticas a IA dá na MESMA conversa dentro da janela antes de parar (`efetivo`, o `padrao` da instalação e se a " +
      "empresa já `configurado`); ao bater, a resposta não sai, a equipe é avisada na Central e a conversa fica `silenciar_minutos` sem IA. Ao lado vem o " +
      "`teto_da_trava_de_robo` (o teto do fork, 30 em 60 min por padrão): os dois convivem e o MENOR para a IA primeiro. " +
      "(2) `ajustes_de_estilo`: os ajustes de texto ligados (lista fechada do sistema). " +
      "(3) `voz`: o voice_id da ElevenLabs das respostas em áudio; sem ele, o agente com áudio ligado responde em texto. " +
      "Para mudar: plataforma_configurar_respostas_da_ia.",
    inputSchema: { organization_id: ORGANIZACAO },
    exemplo: { organization_id: ORG_DE_EXEMPLO },
    operacao: null,
    handler: async (ctx, args) => {
      const { c, org } = await alvo(ctx, args);
      return { empresa: org.display_name, ...(await verRespostasDaIa(c, org.settings)) };
    },
  },

  {
    name: "plataforma_configurar_respostas_da_ia",
    description:
      "Grava como a IA responde, para a EMPRESA INTEIRA, na hora (vale para todo agente, sem publicar). Só o que vier no pedido muda. " +
      "(1) `teto_de_respostas`: os TRÊS campos juntos, como na tela (Anti-ban): `por_conversa` respostas em `janela_minutos`, e `silenciar_minutos` de " +
      "pausa da IA naquela conversa quando bate (0 = não pausa: só veta a resposta e avisa a equipe). " +
      "ATENÇÃO: a trava de robô tem o PRÓPRIO teto (plataforma_configurar_trava_de_robo); o menor dos dois para a IA primeiro, então subir só este não " +
      "deixa a IA responder mais que o da trava. Teto mais alto = mais IA gasta numa conversa que virou laço. " +
      "(2) `ajustes_de_estilo`: liga ou desliga cada ajuste de texto da lista fechada. " +
      "(3) `voz`: o voice_id da ElevenLabs (o cliente escolhe ouvindo as prévias na tela, IA › Provedores, cartão Voz). Só a voz: o MODELO de voz e a " +
      "chave são da plataforma e não passam por aqui. Ligar o áudio de um agente é `voz_enabled` em plataforma_garantir_agente. " +
      "Chamar de novo com o mesmo pedido responde `ja_estava` em cada parte, sem gravar. Para ver antes: plataforma_ver_respostas_da_ia.",
    inputSchema: {
      organization_id: ORGANIZACAO,
      teto_de_respostas: z
        .object({
          por_conversa: z.number().int().min(1).max(500).describe("Quantas respostas automáticas na mesma conversa, dentro da janela (1 a 500)."),
          janela_minutos: z.number().int().min(1).max(1_440).describe("A janela, em minutos (1 a 1440)."),
          silenciar_minutos: z
            .number()
            .int()
            .min(0)
            .max(SILENCIO_DO_TETO_DE_RESPOSTAS_MINUTOS_MAXIMO)
            .describe(`Quantos minutos a IA fica calada na conversa quando bate (0 a ${SILENCIO_DO_TETO_DE_RESPOSTAS_MINUTOS_MAXIMO}; 0 não pausa).`),
        })
        .strict()
        .optional()
        .describe("O teto de respostas da IA por conversa. Os três campos são obrigatórios."),
      ajustes_de_estilo: z
        .object(Object.fromEntries(AJUSTES_DE_ESTILO.map((a) => [a, z.boolean().optional().describe(DESCRICAO_DO_AJUSTE[a])])))
        .strict()
        .optional()
        .describe("Os ajustes de texto da empresa; o que não vier fica como está."),
      voz: z.string().trim().min(1).max(64).optional().describe("O voice_id da ElevenLabs, ex.: 21m00Tcm4TlvDq8ikWAM."),
    },
    exemplo: {
      organization_id: ORG_DE_EXEMPLO,
      teto_de_respostas: { por_conversa: 20, janela_minutos: 60, silenciar_minutos: 60 },
      ajustes_de_estilo: { sem_travessao_longo: true },
    },
    operacao: "implantar_configuracao",
    handler: async (ctx, args) => {
      const { c, org } = await alvo(ctx, args);
      const pedido: PedidoDeRespostasDaIa = {
        ...(args.teto_de_respostas !== undefined ? { teto_de_respostas: args.teto_de_respostas as PedidoDeRespostasDaIa["teto_de_respostas"] } : {}),
        ...(args.ajustes_de_estilo !== undefined ? { ajustes_de_estilo: args.ajustes_de_estilo as PedidoDeRespostasDaIa["ajustes_de_estilo"] } : {}),
        ...(typeof args.voz === "string" ? { voz: args.voz } : {}),
      };
      const gravadas = await configurarRespostasDaIa(c, pedido);
      const depois = await alvo(ctx, args);
      const desfechos = [
        gravadas.teto_de_respostas,
        gravadas.voz,
        ...Object.values(gravadas.ajustes_de_estilo ?? {}),
      ].filter((d) => d !== undefined);
      return {
        empresa: org.display_name,
        gravadas,
        ja_estava: desfechos.every((d) => d === "ja_estava"),
        agora: await verRespostasDaIa(depois.c, depois.org.settings),
      };
    },
  },

  {
    name: "plataforma_testar_agente",
    description:
      "TESTA um agente de IA antes de pôr no ar: simula a mensagem de um cliente contra o RASCUNHO (padrão), a versão publicada ou um número de versão, " +
      "e devolve o que a IA RESPONDERIA, as ferramentas que ela chamaria e a avaliação da resposta. É o botão Testar da tela (o mesmo motor do WhatsApp, em prévia): " +
      "nada é enviado a ninguém, nenhum contato, conversa ou negócio muda. GASTA IA a cada chamada, como na tela; repetir roda outro teste. " +
      "Use no passo 14 do roteiro, antes de plataforma_publicar_agente: três ou quatro perguntas reais do cliente (preço, horário, objeção) e uma fora do assunto. " +
      "`historico` monta a conversa até ali (até 30 mensagens e 20.000 caracteres); `etiquetas` simula as etiquetas da conversa, para provar que uma skill entra por etiqueta. " +
      "O QUE NÃO FAZ: não publica (plataforma_publicar_agente), não muda o rascunho (plataforma_garantir_agente) e não manda nada pelo número de WhatsApp.",
    inputSchema: {
      organization_id: ORGANIZACAO,
      agente: z.string().trim().min(1).max(120).describe("Nome ou id do agente (de plataforma_ver_agentes)."),
      versao: z
        .union([z.enum(["rascunho", "publicada"]), z.number().int().min(1)])
        .optional()
        .describe('"rascunho" (o padrão), "publicada" ou o número da versão (de plataforma_ver_versoes_do_agente).'),
      mensagem: z.string().trim().min(1).max(4000).describe("A mensagem do cliente a simular."),
      historico: z
        .array(
          z
            .object({
              direcao: z.enum(["cliente", "agente"]).describe("Quem mandou: o cliente ou o agente."),
              texto: z.string().trim().min(1).max(4000),
            })
            .strict(),
        )
        .max(30)
        .optional()
        .describe("As mensagens anteriores da conversa simulada, da mais antiga para a mais nova."),
      etiquetas: z.array(z.string().trim().min(1).max(60)).max(20).optional().describe("As etiquetas da conversa simulada (até 20)."),
    },
    exemplo: { organization_id: ORG_DE_EXEMPLO, agente: "Bia", mensagem: "Quanto custa a limpeza?" },
    operacao: "implantar_configuracao",
    handler: async (ctx, args) => {
      const { c, org } = await alvo(ctx, args);
      const r = await testarAgente(c, {
        agente: String(args.agente),
        ...(args.versao !== undefined ? { versao: args.versao as PedidoDeTeste["versao"] } : {}),
        mensagem: String(args.mensagem),
        ...(Array.isArray(args.historico) ? { historico: args.historico as PedidoDeTeste["historico"] } : {}),
        ...(Array.isArray(args.etiquetas) ? { etiquetas: args.etiquetas as string[] } : {}),
      });
      return { empresa: org.display_name, ...r };
    },
  },

  {
    name: "plataforma_instalar_skill",
    description:
      "INSTALA na empresa uma skill do catálogo da PLATAFORMA: a empresa ganha a cópia dela (o \"Instalar\" da tela Skills). " +
      "A skill da plataforma já vale para todo agente SEM instalar; instalar serve para EDITAR a cópia da empresa, por exemplo as etiquetas pelas quais ela " +
      "entra (`skills_por_etiqueta` em plataforma_garantir_agente, que recusa a skill da plataforma não instalada). " +
      "ATENÇÃO: a cópia fica parada no texto de hoje; quando a plataforma melhorar a skill, esta empresa não recebe. Instale só a que vai editar. " +
      "A skill que a empresa já tem responde `ja_estava` e nada é copiado por cima. Os nomes estão em plataforma_ver_agentes, `skills_da_empresa` " +
      "(`de: \"plataforma\"` = ainda não instalada). O QUE NÃO FAZ: não importa skill própria (.zip, pela tela) e não volta versão de skill.",
    inputSchema: {
      organization_id: ORGANIZACAO,
      skill: z.string().trim().min(1).max(120).describe("O nome da skill no catálogo da plataforma, ex.: objecoes-de-preco."),
    },
    exemplo: { organization_id: ORG_DE_EXEMPLO, skill: "objecoes-de-preco" },
    operacao: "implantar_configuracao",
    handler: async (ctx, args) => {
      const { c, org } = await alvo(ctx, args);
      return { empresa: org.display_name, ...(await instalarSkillDaPlataforma(c, { skill: String(args.skill) })) };
    },
  },
];

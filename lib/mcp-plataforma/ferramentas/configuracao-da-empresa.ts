/**
 * FORK MIA (MIA-605, dívida 25) · A CONFIGURAÇÃO DA EMPRESA QUE A IMPLANTAÇÃO
 * FAZ NO PRIMEIRO DIA E QUE SÓ TINHA TELA. A fatia configuração da empresa da
 * catraca do MCP (`lib/mcp-plataforma/cobertura-das-rotas.ts`): das 19 rotas
 * de escrita de `settings`, `team` e `extensions` sem classe, as que a
 * implantação usa ganham ferramenta.
 *
 *   plataforma_ajustar_equipe        `convidar_equipe`: troca o papel, cancela convite, revoga e
 *                                    devolve o acesso (tirar acesso só com confirmação)
 *   plataforma_configurar_propostas  `implantar_configuracao`: liga as Propostas da empresa e os
 *                                    padrões (validade, condições, follow-up, aviso no WhatsApp)
 *   plataforma_configurar_catalogo   `implantar_configuracao`: a apresentação do produto pela IA
 *                                    e o campo Capacidade
 *
 * A regra mora em `lib/implantacao/ajustes-da-equipe.ts` e
 * `lib/implantacao/propostas-e-catalogo.ts`; aqui só a forma do pedido.
 */
import { z } from "zod";

import { ajustarEquipe, TETO_DE_AJUSTES } from "@/lib/implantacao/ajustes-da-equipe";
import {
  CONDICOES_MAXIMAS,
  configurarCatalogo,
  configurarPropostas,
  DIAS_MAXIMOS_DA_PROPOSTA,
} from "@/lib/implantacao/propostas-e-catalogo";
import { ROLES } from "@/lib/schemas/team";

import type { FerramentaDePlataforma } from "../tipos";
import { alvo, ORGANIZACAO, ORG_DE_EXEMPLO } from "./comum";

const PESSOA = z.string().trim().min(1).max(320);

export const FERRAMENTAS_DA_CONFIGURACAO_DA_EMPRESA: readonly FerramentaDePlataforma[] = [
  {
    name: "plataforma_ajustar_equipe",
    description:
      "AJUSTA a equipe de um cliente depois do convite, como a tela Equipe: " +
      "(1) `papeis`: troca o papel de quem JÁ é membro (viewer, agent, manager, admin); vale na próxima tela que a pessoa abrir. " +
      "(2) `cancelar_convites`: cancela o convite de um e-mail que ainda não aceitou (o link do e-mail e o link curto deixam de valer). " +
      "(3) `revogar`: TIRA O ACESSO de um membro agora; as conversas abertas dele voltam para a fila. " +
      "(4) `reativar`: devolve o acesso de quem foi revogado, com o papel que tinha (trocar o papel é uma segunda chamada). " +
      "A pessoa é o e-mail (ou o id) de plataforma_ver_configuracao, seção equipe, que também lista os convites. " +
      "ATENÇÃO: revogar e cancelar convite pedem `confirmar_tirar_acesso: true`. Sem isso NADA é gravado e a recusa diz quem perderia o acesso e " +
      "quantas conversas voltariam para a fila: mostre ao humano e só então chame de novo com a confirmação. " +
      "Regras da tela: o último admin não é rebaixado nem revogado; quem criou o token não revoga o próprio acesso; membro revogado não troca de papel; " +
      "devolver o acesso respeita o limite de pessoas do plano. Tudo é conferido antes de gravar: uma recusa não grava metade do pedido. " +
      "Repetir é seguro: o que já está como pedido volta `ja_estava`. Desfazer: a revogação, com `reativar`; o convite cancelado, com plataforma_convidar_pessoas. " +
      "O QUE NÃO FAZ: não convida (plataforma_convidar_pessoas), não cria usuário nem senha e não mexe no menu da pessoa (plataforma_definir_tela_inicial).",
    inputSchema: {
      organization_id: ORGANIZACAO,
      papeis: z
        .array(
          z
            .object({
              pessoa: PESSOA.describe("O e-mail (ou o id) de quem já é membro."),
              papel: z.enum(ROLES).describe("O papel novo: viewer, agent, manager ou admin."),
            })
            .strict(),
        )
        .max(TETO_DE_AJUSTES)
        .optional()
        .describe("Troca de papel de quem já é membro."),
      cancelar_convites: z
        .array(z.string().trim().email())
        .max(TETO_DE_AJUSTES)
        .optional()
        .describe("Os e-mails dos convites a cancelar (quem ainda não aceitou). Pede `confirmar_tirar_acesso: true`."),
      revogar: z
        .array(PESSOA)
        .max(TETO_DE_AJUSTES)
        .optional()
        .describe("Os membros que perdem o acesso agora, pelo e-mail (ou id). Pede `confirmar_tirar_acesso: true`."),
      reativar: z
        .array(PESSOA)
        .max(TETO_DE_AJUSTES)
        .optional()
        .describe("Os membros revogados que voltam, pelo e-mail (ou id), com o papel que tinham."),
      confirmar_tirar_acesso: z
        .boolean()
        .optional()
        .describe("true confirma `revogar` e `cancelar_convites`, depois de o humano ver quem perde o acesso. Sem isto, nada é gravado."),
    },
    exemplo: {
      organization_id: ORG_DE_EXEMPLO,
      papeis: [{ pessoa: "dona@exemplo.invalid", papel: "admin" }],
      cancelar_convites: ["recepcao@exemplo.invalid"],
      confirmar_tirar_acesso: true,
    },
    operacao: "convidar_equipe",
    handler: async (ctx, args) => {
      const { c, org } = await alvo(ctx, args);
      const r = await ajustarEquipe(c, {
        papeis: args.papeis as Array<{ pessoa: string; papel: string }> | undefined,
        cancelar_convites: args.cancelar_convites as string[] | undefined,
        revogar: args.revogar as string[] | undefined,
        reativar: args.reativar as string[] | undefined,
        confirmar_tirar_acesso: args.confirmar_tirar_acesso === true,
      });
      return { empresa: org.display_name, ...r, ja_estava: r.ajustes.every((a) => a.desfecho === "ja_estava") };
    },
  },

  {
    name: "plataforma_configurar_propostas",
    description:
      "LIGA as Propostas comerciais de um cliente (Configurações › Propostas) e grava os padrões de toda proposta nova: " +
      "`ligadas` (sem isto ligado, os modelos de proposta e a proposta pela IA não existem para a empresa), `validade_em_dias`, " +
      "`condicoes` (o texto das condições comerciais padrão, null tira), `followup_dias` (em quantos dias a proposta enviada pede retorno) e " +
      "`avisar_no_whatsapp` (avisar a equipe no WhatsApp quando a IA rascunha uma proposta). Só o que vier no pedido muda. " +
      "As CONDIÇÕES são texto do cliente: grave só o que ele mandou, nunca escreva condição comercial por conta própria. " +
      "Exige o módulo Propostas ligado para a empresa; desligado, a recusa diz quem liga. " +
      "Repetir com o mesmo pedido responde `ja_estava`, sem gravar. O estado atual sai em plataforma_ver_modelos_de_proposta (`configuracao`), e esta " +
      "resposta traz `agora`. " +
      "O QUE NÃO FAZ: não cria nem ajusta modelo (plataforma_importar_modelo_de_proposta, plataforma_ajustar_modelo_de_proposta) e não liga o módulo da instalação.",
    inputSchema: {
      organization_id: ORGANIZACAO,
      ligadas: z.boolean().optional().describe("true liga as Propostas para a empresa; false desliga (o que foi cadastrado fica)."),
      validade_em_dias: z
        .number()
        .int()
        .min(1)
        .max(DIAS_MAXIMOS_DA_PROPOSTA)
        .optional()
        .describe(`A validade padrão de uma proposta nova, em dias (1 a ${DIAS_MAXIMOS_DA_PROPOSTA}).`),
      condicoes: z
        .string()
        .max(CONDICOES_MAXIMAS)
        .nullable()
        .optional()
        .describe(`As condições comerciais padrão, até ${CONDICOES_MAXIMAS} caracteres, como o cliente escreveu. null (ou vazio) tira.`),
      followup_dias: z
        .number()
        .int()
        .min(1)
        .max(DIAS_MAXIMOS_DA_PROPOSTA)
        .optional()
        .describe("Em quantos dias depois do envio a proposta pede retorno ao vendedor."),
      avisar_no_whatsapp: z.boolean().optional().describe("true avisa a equipe no WhatsApp quando a IA rascunha uma proposta."),
    },
    exemplo: { organization_id: ORG_DE_EXEMPLO, ligadas: true, validade_em_dias: 10 },
    operacao: "implantar_configuracao",
    handler: async (ctx, args) => {
      const { c, org } = await alvo(ctx, args);
      const r = await configurarPropostas(c, {
        ...(args.ligadas !== undefined ? { ligadas: args.ligadas as boolean } : {}),
        ...(args.validade_em_dias !== undefined ? { validade_em_dias: args.validade_em_dias as number } : {}),
        ...(args.condicoes !== undefined ? { condicoes: args.condicoes as string | null } : {}),
        ...(args.followup_dias !== undefined ? { followup_dias: args.followup_dias as number } : {}),
        ...(args.avisar_no_whatsapp !== undefined ? { avisar_no_whatsapp: args.avisar_no_whatsapp as boolean } : {}),
      });
      return { empresa: org.display_name, ...r, ja_estava: r.desfecho === "ja_estava" };
    },
  },

  {
    name: "plataforma_configurar_catalogo",
    description:
      "Liga ou desliga as duas OPÇÕES DO CATÁLOGO de um cliente (Configurações › Empresa), na hora: " +
      "`apresentacao_pela_ia` (cada produto pode ter uma apresentação em texto ou áudio, com fotos e preço, que o agente de IA manda em sequência " +
      "quando o cliente pede; sem isto ligado, o campo `apresentacao` de plataforma_garantir_produtos é recusado) e " +
      "`campo_capacidade` (o campo Capacidade do produto, 128GB, 1TB, 500ml, pelo qual o agente acha o produto). " +
      "ATENÇÃO: com a apresentação ligada, o agente que já está no ar passa a apresentar os produtos que têm apresentação ligada. " +
      "Desligar não apaga o que já foi cadastrado. Repetir com o mesmo pedido responde `ja_estava`, sem gravar. " +
      "O estado atual sai em plataforma_ver_catalogo (`opcoes_do_catalogo`), e esta resposta traz `agora`.",
    inputSchema: {
      organization_id: ORGANIZACAO,
      apresentacao_pela_ia: z.boolean().optional().describe("true liga a apresentação do produto pela IA para a empresa."),
      campo_capacidade: z.boolean().optional().describe("true liga o campo Capacidade no catálogo."),
    },
    exemplo: { organization_id: ORG_DE_EXEMPLO, apresentacao_pela_ia: true },
    operacao: "implantar_configuracao",
    handler: async (ctx, args) => {
      const { c, org } = await alvo(ctx, args);
      const r = await configurarCatalogo(c, {
        ...(args.apresentacao_pela_ia !== undefined ? { apresentacao_pela_ia: args.apresentacao_pela_ia as boolean } : {}),
        ...(args.campo_capacidade !== undefined ? { campo_capacidade: args.campo_capacidade as boolean } : {}),
      });
      return { empresa: org.display_name, ...r, ja_estava: Object.values(r.gravadas).every((d) => d === "ja_estava") };
    },
  },
];

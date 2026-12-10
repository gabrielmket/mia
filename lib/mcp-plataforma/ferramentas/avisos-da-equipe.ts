/**
 * FORK MIA (MIA-469) · OS AVISOS DA EQUIPE DO CLIENTE NO MCP DE PLATAFORMA.
 *
 * Uma ferramenta de escrita com duas seções (o aviso de caso, #4989 da 1.123, e
 * o aviso de agendamento, 9434 da 1.122), sob `implantar_configuracao`. A leitura
 * é a seção `avisos_da_equipe` de `plataforma_ver_configuracao`. Toda a regra
 * mora em `lib/implantacao/avisos-da-equipe.ts`; aqui só a forma do pedido e a
 * redação da trilha (o telefone entra só com os 4 últimos dígitos).
 */
import { z } from "zod";

import { mascara } from "@/lib/escalacao/aviso-ao-suporte";
import { configurarAvisosDaEquipe, E164, TETO_DA_EQUIPE_NO_AVISO } from "@/lib/implantacao/avisos-da-equipe";

import type { FerramentaDePlataforma } from "../tipos";
import { alvo, ORGANIZACAO, ORG_DE_EXEMPLO } from "./comum";

const TELEFONE = z
  .string()
  .trim()
  .regex(E164, "use o código do país, só dígitos com + na frente, ex.: +5531999998888");

const PESSOA = z.string().trim().min(1).max(200).describe("O e-mail (ou o user_id) da pessoa da equipe, de plataforma_ver_configuracao, seção equipe.");

const CONFIRMA = z
  .boolean()
  .optional()
  .describe(
    "true = \"eu sei que este número já é de um cliente desta empresa, e quero mesmo assim\". Só mande depois de a ferramenta recusar dizendo isso e de confirmar com o cliente: o número vira interno e as mensagens dele param de chegar ao CRM.",
  );

/** O telefone some da trilha `plataforma.mcp_executado` (append-only): fica o final. */
function redigir(args: Record<string, unknown>): Record<string, unknown> {
  const mascarar = (secao: unknown): unknown => {
    if (!secao || typeof secao !== "object") return secao;
    const s = { ...(secao as Record<string, unknown>) };
    if (typeof s.telefone === "string") s.telefone = mascara(s.telefone);
    if (typeof s.grupo === "string") s.grupo = mascara(s.grupo);
    if (Array.isArray(s.whatsapp_da_equipe)) {
      s.whatsapp_da_equipe = s.whatsapp_da_equipe.map((w) =>
        w && typeof w === "object" && typeof (w as { whatsapp?: unknown }).whatsapp === "string"
          ? { ...(w as Record<string, unknown>), whatsapp: mascara((w as { whatsapp: string }).whatsapp) }
          : w,
      );
    }
    return s;
  };
  return { ...args, aviso_de_caso: mascarar(args.aviso_de_caso), aviso_de_agendamento: mascarar(args.aviso_de_agendamento) };
}

export const FERRAMENTAS_DOS_AVISOS_DA_EQUIPE: readonly FerramentaDePlataforma[] = [
  {
    name: "plataforma_configurar_avisos_da_equipe",
    description:
      "Configura os dois AVISOS NO WHATSAPP DA EQUIPE de um cliente, pelo mesmo caminho das telas Casos › Avisos e Agenda › Avisos. " +
      "`aviso_de_caso`: o caso que a IA abre (e a proposta) vai por WhatsApp a um número da equipe. `conexao` é a conexão que MANDA, `telefone` o número que RECEBE; " +
      "`destino` \"fixo\" manda sempre a esse número, \"responsavel\" manda a quem atende a conversa (depois o dono do negócio, depois o da carteira; sem ninguém, o `telefone`), " +
      "pelo WhatsApp de cada pessoa em `whatsapp_da_equipe`; `nao_avisar` marca quem da equipe NÃO recebe (a cadeia para nessa pessoa e o caso vai ao `telefone`). " +
      "`aviso_de_agendamento`: cada horário marcado, remarcado e cancelado e o resumo das 7h vão ao WhatsApp do dono, pelo número do aviso de caso " +
      "(`usar_numero_do_aviso_de_caso: true`) ou por `conexao` e `telefone` próprios; `grupo` manda também a um grupo da mesma conexão; `lembrar_antes` lembra antes de cada horário; " +
      "`resumo_so_com_agendamento: true` cala o resumo das 7h no dia sem agenda. " +
      "Só o que vier muda; o resto fica como está. Aviso novo nasce DESLIGADO: só `ligado: true` liga. Repetir a chamada responde `ja_estava`. " +
      "ATENÇÃO: o `telefone` que recebe vira INTERNO (o que chegar dele deixa de virar contato e atendimento); se ele já é de um cliente, a ferramenta recusa e pede `confirma_numero_de_cliente`. " +
      "O WhatsApp de uma pessoa da equipe não vira interno. O QUE NÃO FAZ: não manda mensagem de teste, não cria nem troca número de conexão, e na empresa de demonstração não liga aviso. " +
      "Para ler: plataforma_ver_configuracao, seção avisos_da_equipe (telefone só com os 4 últimos dígitos).",
    inputSchema: {
      organization_id: ORGANIZACAO,
      aviso_de_caso: z
        .object({
          conexao: z.string().trim().min(1).max(120).optional().describe("Nome, telefone ou id da conexão que MANDA o aviso (plataforma_ver_configuracao, seção canais). Obrigatório para criar."),
          telefone: TELEFONE.optional().describe("O número que RECEBE (o da empresa). Obrigatório para criar. Ex.: +5531999998888."),
          rotulo: z.string().trim().max(60).nullable().optional().describe("Como o número aparece na tela, ex.: \"Recepção\". null tira."),
          ligado: z.boolean().optional().describe("true liga, false desliga (o número e o resto ficam gravados). Sem ele, fica como está; aviso novo nasce desligado."),
          destino: z.enum(["fixo", "responsavel"]).optional().describe("\"fixo\": sempre o `telefone`. \"responsavel\": quem atende a conversa, pelo WhatsApp da pessoa."),
          responder_pelo_whatsapp: z.boolean().optional().describe("true deixa a equipe responder ao caso pelo próprio WhatsApp do aviso (a resposta retoma a IA com o cliente)."),
          modelo_id: z.string().uuid().nullable().optional().describe("O modelo aprovado que leva o aviso quando a conexão só manda modelo (plataforma_ver_configuracao, seção modelos_aprovados). null tira."),
          confirma_numero_de_cliente: CONFIRMA,
          whatsapp_da_equipe: z
            .array(
              z
                .object({
                  pessoa: PESSOA,
                  whatsapp: z.string().trim().max(30).nullable().describe("O WhatsApp pessoal, com o código do país. null apaga."),
                })
                .strict(),
            )
            .max(TETO_DA_EQUIPE_NO_AVISO)
            .optional()
            .describe("O WhatsApp de cada pessoa que recebe no destino \"responsavel\". Quem não vier fica como está."),
          nao_avisar: z
            .array(z.object({ pessoa: PESSOA, nao_avisar: z.boolean().describe("true: esta pessoa não recebe aviso de caso.") }).strict())
            .max(TETO_DA_EQUIPE_NO_AVISO)
            .optional()
            .describe("\"Não enviar aviso de caso\" por pessoa (só vale no destino \"responsavel\"). Quem não vier fica como está."),
        })
        .strict()
        .optional()
        .describe("O aviso de caso. Sem esta seção, ele não muda."),
      aviso_de_agendamento: z
        .object({
          usar_numero_do_aviso_de_caso: z.boolean().optional().describe("true: o mesmo número e conexão do aviso de caso. false: `conexao` e `telefone` próprios."),
          conexao: z.string().trim().min(1).max(120).optional().describe("Nome, telefone ou id da conexão que MANDA, quando o número é próprio."),
          telefone: TELEFONE.optional().describe("O número próprio que RECEBE. Ex.: +5531999998888."),
          grupo: z
            .string()
            .trim()
            .regex(/^[\d-]+@g\.us$/, "é o id do grupo, terminado em @g.us")
            .nullable()
            .optional()
            .describe("Um grupo da mesma conexão que também recebe (o id termina em @g.us). null tira."),
          ligado: z.boolean().optional().describe("true liga, false desliga. Sem ele, fica como está; aviso novo nasce desligado."),
          lembrar_antes: z.boolean().optional().describe("true também lembra antes de cada horário."),
          resumo_so_com_agendamento: z.boolean().optional().describe("true: o resumo das 7h só sai no dia que tem agendamento. false: sai todo dia (o padrão)."),
          confirma_numero_de_cliente: CONFIRMA,
        })
        .strict()
        .optional()
        .describe("O aviso de agendamento. Sem esta seção, ele não muda."),
    },
    exemplo: {
      organization_id: ORG_DE_EXEMPLO,
      aviso_de_caso: { conexao: "Recepção", telefone: "+5500900000099", destino: "responsavel", nao_avisar: [{ pessoa: "ana@exemplo.invalid", nao_avisar: true }] },
      aviso_de_agendamento: { usar_numero_do_aviso_de_caso: true, resumo_so_com_agendamento: true },
    },
    operacao: "implantar_configuracao",
    redigirParaAuditoria: redigir,
    handler: async (ctx, args) => {
      const { c, org } = await alvo(ctx, args);
      const avisos: string[] = [];
      const r = await configurarAvisosDaEquipe(
        c,
        org,
        ctx.tokenId,
        {
          aviso_de_caso: args.aviso_de_caso as Parameters<typeof configurarAvisosDaEquipe>[3]["aviso_de_caso"],
          aviso_de_agendamento: args.aviso_de_agendamento as Parameters<typeof configurarAvisosDaEquipe>[3]["aviso_de_agendamento"],
        },
        avisos,
      );
      return { empresa: org.display_name, ...r, avisos };
    },
  },
];

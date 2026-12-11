/**
 * FORK MIA (MIA-552) · O BROADCAST PELO NÚMERO OFICIAL de um cliente, em
 * RASCUNHO. A operação mora em `lib/implantacao/broadcasts-oficiais.ts`, sobre o
 * mesmo contrato das rotas `app/api/v1/broadcasts` e `broadcasts/[id]`
 * (`lib/broadcast/esquemas.ts`). A leitura é a seção `broadcasts` de
 * plataforma_ver_configuracao.
 *
 * A escrita é `implantar_configuracao`: monta, não fala com ninguém de fora e
 * não cobra. Disparar e agendar (`broadcasts/[id]/disparar`) e a mídia do
 * disparo (`broadcasts/midia`) continuam só na tela.
 */
import { z } from "zod";

import {
  garantirBroadcastsOficiais,
  TETO_DE_BROADCASTS,
  type PedidoDosBroadcasts,
} from "@/lib/implantacao/broadcasts-oficiais";

import type { FerramentaDePlataforma } from "../tipos";
import { alvo, ORGANIZACAO, ORG_DE_EXEMPLO } from "./comum";

export const FERRAMENTAS_DE_BROADCASTS: readonly FerramentaDePlataforma[] = [
  {
    name: "plataforma_garantir_broadcasts_oficiais",
    description:
      "Monta em RASCUNHO os disparos do BROADCAST PELO NÚMERO OFICIAL de um cliente (Broadcast › Número oficial): um modelo aprovado da Meta para uma lista de contatos, cobrado por mensagem do crédito quando alguém dispara. " +
      `Até ${TETO_DE_BROADCASTS} itens por chamada, somando \`broadcasts\` e \`tirar\`. ` +
      "GARANTIR quer dizer: pode ser chamada de novo sem duplicar. A chave é o NOME (sem acento e sem caixa): rascunho novo é criado com a lista montada; " +
      "o que já existe tem gravado SÓ o que veio e mudou (nome, modelo, ou a lista, quando o filtro produz outra gente); igual, `ja_estava`. Com dois rascunhos de mesmo nome, mande o `id`. " +
      "A LISTA é a da tela: contatos com as `etiquetas` E com negócio aberto nas `etapas` (ou em qualquer etapa do `funil`); sem filtro, todos os contatos com telefone. " +
      "Saem da lista, e a resposta conta, quem não tem telefone, os repetidos, quem pediu para sair e os contatos pessoais. " +
      "O rascunho novo responde se PODE DISPARAR e, se não, por quê (modelo não aprovado, sem preço, saldo que não cobre), com o custo estimado: é só o aviso, nada é reservado nem cobrado. " +
      "`tirar` apaga rascunhos (por nome ou id); o que já não estava responde `ja_nao_estava`. " +
      "A resposta lista item a item: `criou`, `atualizou` (com o que mudou), `ja_estava`, `tirou`, `ja_nao_estava` ou `recusado`, com o motivo. Um item recusado NÃO derruba os outros. " +
      "O QUE NÃO FAZ: NÃO DISPARA e não agenda (é pela tela, por uma pessoa da empresa); não mexe em disparo que já saiu do rascunho; não edita os valores fixos de um rascunho (tire e crie de novo, como na tela); " +
      "não sobe a mídia do disparo (imagem, vídeo ou PDF: pela tela); não muda preço, saldo nem franquia; não monta campanha pelo número por QR. " +
      "Pede o Broadcast (módulo `disparador`) contratado. Na empresa de demonstração o rascunho é recusado (não há número oficial).",
    inputSchema: {
      organization_id: ORGANIZACAO,
      broadcasts: z
        .array(
          z
            .object({
              nome: z.string().describe("O nome do disparo, até 120 caracteres. É a chave: o mesmo nome de novo EDITA o rascunho."),
              id: z.string().optional().describe("O id do rascunho, só quando há dois com o mesmo nome (plataforma_ver_configuracao, seção broadcasts)."),
              modelo: z
                .object({
                  nome: z.string().describe("O nome do modelo na Meta."),
                  idioma: z.string().describe('O idioma do modelo, ex.: "pt_BR".'),
                })
                .strict()
                .optional()
                .describe("O modelo aprovado (plataforma_ver_configuracao, seção modelos_aprovados). Obrigatório no rascunho novo; trocar exige aprovado."),
              valores_fixos: z
                .record(z.string(), z.string())
                .optional()
                .describe('Os valores iguais para todo mundo, por posição da variável do modelo. Ex.: { "2": "Academia Alfa" }. Só no rascunho novo.'),
              etiquetas: z.array(z.string()).optional().describe("Quem recebe, pelas etiquetas do contato (até 10). [] tira o filtro por etiqueta."),
              etapas: z
                .array(z.string())
                .optional()
                .describe("As etapas do funil (nome ou id) cujos negócios ABERTOS entram na lista (até 20). Pelo nome, diga também o `funil`."),
              funil: z
                .string()
                .nullable()
                .optional()
                .describe("O funil (nome ou id). Sem `etapas`, vale qualquer etapa dele. null tira o filtro por funil."),
              variavel_do_nome: z
                .string()
                .nullable()
                .optional()
                .describe('A posição da variável que recebe o nome do contato (padrão "1"). null = nenhuma. Mudar num rascunho pede o filtro junto (a lista é remontada).'),
            })
            .strict(),
        )
        .max(TETO_DE_BROADCASTS)
        .optional()
        .describe("Os rascunhos a criar ou editar."),
      tirar: z
        .array(z.string())
        .max(TETO_DE_BROADCASTS)
        .optional()
        .describe("Nomes (ou ids) de RASCUNHOS a apagar, com a lista deles. Disparo que já saiu do rascunho é recusado."),
    },
    exemplo: {
      organization_id: ORG_DE_EXEMPLO,
      broadcasts: [
        {
          nome: "Turmas de dezembro",
          modelo: { nome: "turmas_novas", idioma: "pt_BR" },
          valores_fixos: { "2": "Academia Alfa" },
          etiquetas: ["Lista de Outubro"],
        },
      ],
    },
    operacao: "implantar_configuracao",
    handler: async (ctx, args) => {
      const { c, org } = await alvo(ctx, args);
      const { organization_id: _org, ...pedido } = args;
      return garantirBroadcastsOficiais(c, pedido as unknown as PedidoDosBroadcasts, org.demonstracao);
    },
  },
];

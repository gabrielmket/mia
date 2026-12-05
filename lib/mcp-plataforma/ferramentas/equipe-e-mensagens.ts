/**
 * As ferramentas de EQUIPE e de MENSAGENS PRONTAS. As operações moram em
 * `lib/implantacao/equipe.ts`, `lib/implantacao/mensagens.ts` e, desde a
 * MIA-535, `lib/implantacao/setores.ts` e `lib/implantacao/grupos-de-respostas.ts`.
 */
import { z } from "zod";

import { convidarPessoas, TETO_DE_CONVITES } from "@/lib/implantacao/equipe";
import { garantirGruposDeRespostas, TETO_DE_GRUPOS, type GrupoPedido } from "@/lib/implantacao/grupos-de-respostas";
import {
  garantirRespostasProntas,
  submeterModeloOficial,
  TETO_DE_RESPOSTAS,
  type ModeloPedido,
  type RespostaPedida,
} from "@/lib/implantacao/mensagens";
import {
  garantirSetores,
  TETO_DE_ATENDENTES,
  TETO_DE_SETORES,
  type PedidoDeSetores,
} from "@/lib/implantacao/setores";
import { ROLES } from "@/lib/schemas/team";

import { Recusa } from "../recusa";
import type { FerramentaDePlataforma } from "../tipos";
import { alvo, DIA_DA_SEMANA, HORA, ORGANIZACAO, ORG_DE_EXEMPLO } from "./comum";

/** O nome de um setor ou de um grupo, como a pessoa o vê na tela (ou o id, de uma leitura). */
const NOME = z.string().trim().min(1).max(80);

export const FERRAMENTAS_DE_EQUIPE_E_MENSAGENS: readonly FerramentaDePlataforma[] = [
  {
    name: "plataforma_convidar_pessoas",
    description:
      "CONVIDA pessoas para a equipe de um cliente, cada uma com um papel. ATENÇÃO: esta ferramenta MANDA UM E-MAIL de convite para cada endereço, " +
      "e quem aceita passa a ler as conversas e os dados dos clientes daquela empresa. Confirme os e-mails e os papéis com o humano antes de chamar. " +
      "Papéis: viewer (só vê), agent (atende), manager (gerencia: funil, agenda, automações), admin (administra a empresa). " +
      `Até ${TETO_DE_CONVITES} pessoas por chamada. ` +
      "REPETIR NÃO REENVIA: quem já é da equipe é pulado (`ja_e_membro`), e quem já tem convite pendente com o mesmo papel não recebe outro e-mail (`ja_convidado`), " +
      "a não ser com `reenviar: true`. " +
      "A pessoa só entra na equipe quando ACEITA o convite, pelo link do e-mail: até lá ela não aparece como membro, e não dá para definir a jornada dela. " +
      "LINK CURTO: cada convite emitido (`convidou`, `reenviou`) volta com `link_curto` (https://<instalação>/c/<código>), o MESMO link do e-mail, " +
      "curto para mandar por WhatsApp. Ele cai no mesmo aceite e vale enquanto o link do e-mail valeria: morre quando o convite vence ou é revogado, e depois de aceito continua levando ao mesmo aceite. Reenviar troca o link: o anterior deixa de valer. " +
      "Quem já tem convite pendente (`ja_convidado`) volta SEM link, porque o código do e-mail não fica guardado; com `gerar_link: true` ganha um link NOVO, " +
      "sem e-mail nenhum, e o anterior (inclusive o do e-mail) deixa de valer. " +
      "Se o e-mail não sair (instalação sem envio de e-mail), o convite existe mesmo assim e a resposta avisa, com o link curto para mandar por outro canal. " +
      "ATENÇÃO: plataforma_criar_cliente NÃO convida o dono informado em `owner_email`. Convide-o aqui, com o papel admin. " +
      "Se o banco não gravar o convite de alguém, essa pessoa volta com `nao_gravou`, nenhum e-mail sai para ela e as outras do pedido seguem. " +
      "FUNCIONA NA EMPRESA DE DEMONSTRAÇÃO, como em qualquer empresa: é o jeito de dar acesso à demonstração a quem ainda não tem login, " +
      "e a resposta avisa que quem aceitar vai ver dados fictícios. O convite é a única coisa que sai de uma demonstração. " +
      "O QUE NÃO FAZ: não cria usuário nem senha, não muda o papel de quem já é membro e não cancela convite (isso é plataforma_ajustar_equipe).",
    inputSchema: {
      organization_id: ORGANIZACAO,
      pessoas: z
        .array(
          z
            .object({
              email: z.string().email().describe("O e-mail de quem vai receber o convite."),
              papel: z.enum(ROLES).describe("O papel na equipe: viewer, agent, manager ou admin."),
            })
            .strict(),
        )
        .min(1)
        .max(TETO_DE_CONVITES),
      reenviar: z.boolean().optional().describe("true manda o e-mail de novo para quem já tem convite pendente. Padrão: falso."),
      gerar_link: z
        .boolean()
        .optional()
        .describe(
          "true devolve um link curto NOVO para quem já tem convite pendente com o mesmo papel, sem mandar e-mail; o link anterior desse convite, inclusive o do e-mail, deixa de valer. Padrão: falso.",
        ),
    },
    exemplo: {
      organization_id: ORG_DE_EXEMPLO,
      pessoas: [
        { email: "dona@exemplo.invalid", papel: "admin" },
        { email: "recepcao@exemplo.invalid", papel: "agent" },
      ],
    },
    operacao: "convidar_equipe",
    handler: async (ctx, args) => {
      const { c, org } = await alvo(ctx, args);
      return convidarPessoas(c, org, {
        pessoas: args.pessoas as Array<{ email: string; papel: string }>,
        reenviar: args.reenviar === true,
        gerar_link: args.gerar_link === true,
      });
    },
  },

  {
    name: "plataforma_garantir_setores",
    description:
      "Cria e arruma os SETORES DE ATENDIMENTO (as filas) de um cliente e põe cada pessoa da equipe nos seus: \"Comercial\", \"Financeiro\", \"Suporte\". " +
      "É para onde a automação `define_sector` manda a conversa e de onde o rodízio tira quem atende. Uma pessoa pode estar em vários setores. " +
      "GARANTIR: a chave é o NOME do setor; repetir responde `ja_estava` e não escreve. `novo_nome` renomeia, e repetir também é seguro. " +
      "`atendentes[].setores` é a lista INTEIRA de setores daquela pessoa (substitui a dela; [] tira de todos), e o setor pode ser um criado na mesma chamada. " +
      "A pessoa precisa JÁ fazer parte da equipe (ter aceitado o convite): os e-mails estão em plataforma_ver_configuracao, seção equipe, que também traz `setores_em_detalhe`. " +
      "ATENÇÃO: vale na hora, o roteamento lê os setores a cada conversa que chega. APAGAR só com `confirmar_apagar: true`: quem estava no setor fica sem ele " +
      "(jornada, carga e conversas da pessoa não mudam); sem a confirmação, a recusa diz quantas pessoas cada setor soltaria. " +
      "Os setores são MÓDULO OPCIONAL: desligado, a ferramenta recusa e diz quem liga. " +
      "O QUE NÃO FAZ: não convida ninguém (plataforma_convidar_pessoas), não define a jornada da pessoa (plataforma_definir_jornada) e não move conversa de setor (é do dia a dia, no Inbox).",
    inputSchema: {
      organization_id: ORGANIZACAO,
      setores: z
        .array(
          z
            .object({
              nome: NOME.describe("O nome do setor (ou o id). Não existe: é criado."),
              novo_nome: NOME.optional().describe("Renomeia o setor `nome` para este (até 60 caracteres)."),
              descricao: z.string().trim().max(280).nullable().optional().describe("Para que serve o setor, até 280 caracteres. null apaga."),
              cor: z.string().nullable().optional().describe('A cor do setor na tela, "#rrggbb" (ex.: "#1a2b3c"). null tira a cor.'),
              fuso: z.string().trim().min(1).max(64).optional().describe("O fuso das janelas. Sem isto, o do setor ou o da empresa."),
              janelas: z
                .array(z.object({ dia: DIA_DA_SEMANA.describe("0 (domingo) a 6 (sábado)."), inicio: HORA, fim: HORA }).strict())
                .max(50)
                .optional()
                .describe("O horário do setor: a lista COMPLETA de janelas. [] é 24 horas. Ausente: o horário não muda."),
            })
            .strict(),
        )
        .min(1)
        .max(TETO_DE_SETORES)
        .optional()
        .describe("Os setores a criar ou ajustar."),
      atendentes: z
        .array(
          z
            .object({
              pessoa: z.string().trim().min(3).max(320).describe("O e-mail (ou o id) de uma pessoa da equipe."),
              setores: z.array(NOME).max(50).describe("TODOS os setores da pessoa, pelo nome. [] tira a pessoa de todos."),
            })
            .strict(),
        )
        .min(1)
        .max(TETO_DE_ATENDENTES)
        .optional()
        .describe("Quem é de cada setor, pessoa a pessoa."),
      apagar: z.array(NOME).min(1).max(TETO_DE_SETORES).optional().describe("Os setores a apagar, pelo nome. O que já não existe volta como `nao_existia`."),
      confirmar_apagar: z.boolean().optional().describe("true confirma o `apagar`. Sem isto, nada é apagado e a recusa diz quantas pessoas cada setor soltaria."),
    },
    exemplo: {
      organization_id: ORG_DE_EXEMPLO,
      setores: [
        { nome: "Comercial", descricao: "Quem fecha a matrícula", janelas: [{ dia: 1, inicio: "08:00", fim: "18:00" }] },
        { nome: "Financeiro" },
      ],
      atendentes: [{ pessoa: "recepcao@exemplo.invalid", setores: ["Comercial", "Financeiro"] }],
    },
    operacao: "implantar_configuracao",
    handler: async (ctx, args) => {
      const { c, org } = await alvo(ctx, args);
      const { organization_id: _org, ...pedido } = args;
      return garantirSetores(c, org.timezone, pedido as unknown as PedidoDeSetores);
    },
  },

  {
    name: "plataforma_garantir_respostas_prontas",
    description:
      "Cria ou ajusta as RESPOSTAS PRONTAS de um cliente: textos que a equipe insere na conversa pelo atalho, sem digitar (boas-vindas, endereço, formas de pagamento). " +
      "São as compartilhadas da empresa, que todo atendente vê. Não saem para ninguém sozinhas: é o atendente que escolhe usar. " +
      "Cada uma pode levar até 5 IMAGENS junto com o texto (`imagens`, endereços https públicos), guardadas no bucket privado do atendimento. " +
      `Até ${TETO_DE_RESPOSTAS} por chamada. GARANTIR quer dizer: pode ser chamada de novo sem duplicar. A chave é o TÍTULO. ` +
      "NÃO CONFUNDA com modelo oficial do WhatsApp, que é submetido à Meta: esse é plataforma_submeter_modelo_whatsapp.",
    inputSchema: {
      organization_id: ORGANIZACAO,
      respostas: z
        .array(
          z
            .object({
              titulo: z.string().trim().min(1).max(80).describe("Como o atendente acha a resposta na lista."),
              texto: z.string().trim().min(1).max(4096).describe("O texto que entra na conversa."),
              atalho: z.string().trim().min(1).max(40).nullable().optional().describe('O atalho para inserir (ex.: "endereco").'),
              // .81 — as imagens da resposta pronta (upstream #2526).
              imagens: z
                .array(z.string().trim().url().max(2000))
                .max(5)
                .optional()
                .describe(
                  "Até 5 imagens que vão JUNTO com o texto, por endereço https público (JPG ou PNG, até 5 MB, conferidos pelo conteúdo). " +
                    "É a lista INTEIRA: a que não vier sai da resposta. Ausente: ficam as que estão. [] tira todas.",
                ),
              grupo: NOME.nullable()
                .optional()
                .describe("O nome do grupo da resposta. O grupo que não existe é criado no fim da lista. null tira a resposta do grupo. Ausente: fica onde está."),
            })
            .strict(),
        )
        .min(1)
        .max(TETO_DE_RESPOSTAS)
        .optional()
        .describe("As respostas a garantir. Pode faltar quando a chamada só arruma os grupos."),
      grupos: z
        .array(
          z
            .object({
              nome: NOME.describe("O nome do grupo (ou o id). Não existe: é criado no fim da lista."),
              novo_nome: NOME.optional().describe("Renomeia o grupo `nome` para este. Repetir é seguro: na segunda vez o grupo já tem o nome novo."),
            })
            .strict(),
        )
        .min(1)
        .max(TETO_DE_GRUPOS)
        .optional()
        .describe("Os grupos a garantir, na ordem em que devem aparecer quando `na_ordem` é true."),
      na_ordem: z
        .boolean()
        .optional()
        .describe("true põe os grupos na ordem de `grupos`: os da lista primeiro, os outros depois, na ordem em que estavam. Padrão: a ordem não muda."),
      apagar_grupos: z
        .array(NOME)
        .min(1)
        .max(TETO_DE_GRUPOS)
        .optional()
        .describe("Os grupos a apagar, pelo nome. Grupo que já não existe volta como `nao_existia`. Pede `confirmar_apagar_grupos: true`."),
      confirmar_apagar_grupos: z
        .boolean()
        .optional()
        .describe("true confirma que os grupos de `apagar_grupos` podem ser apagados (as respostas deles ficam, sem grupo). Sem isto, a recusa diz quantas respostas cada um tem."),
    },
    exemplo: {
      organization_id: ORG_DE_EXEMPLO,
      respostas: [{ titulo: "Endereço", texto: "Ficamos na Rua das Flores, 100, Centro. Há estacionamento ao lado.", atalho: "endereco" }],
    },
    operacao: "implantar_configuracao",
    handler: async (ctx, args) => {
      const { c } = await alvo(ctx, args);
      const pedidas = (args.respostas as RespostaPedida[] | undefined) ?? [];
      const grupos = args.grupos as GrupoPedido[] | undefined;
      const apagarGrupos = args.apagar_grupos as string[] | undefined;
      if (pedidas.length === 0 && !grupos && !apagarGrupos) {
        throw new Recusa("Nada a fazer: mande `respostas`, `grupos` ou `apagar_grupos`.");
      }
      if (args.na_ordem === true && !grupos) {
        throw new Recusa("`na_ordem: true` põe os grupos na ordem de `grupos`: mande a lista `grupos` junto.");
      }
      const dasRespostas = pedidas.flatMap((r) => (typeof r.grupo === "string" ? [r.grupo] : []));
      const arrumaGrupos = grupos !== undefined || apagarGrupos !== undefined || dasRespostas.length > 0;
      const deGrupos = arrumaGrupos
        ? await garantirGruposDeRespostas(c, {
            grupos,
            na_ordem: args.na_ordem === true,
            apagar_grupos: apagarGrupos,
            confirmar_apagar_grupos: args.confirmar_apagar_grupos === true,
            das_respostas: dasRespostas,
          })
        : null;
      const respostas = pedidas.length > 0 ? await garantirRespostasProntas(c, pedidas, deGrupos?.idDoGrupo) : [];
      return {
        criadas: respostas.filter((r) => r.desfecho === "criou").length,
        atualizadas: respostas.filter((r) => r.desfecho === "atualizou").length,
        ja_estavam: respostas.filter((r) => r.desfecho === "ja_estava").length,
        respostas,
        ...(deGrupos && deGrupos.grupos.length > 0 ? { grupos: deGrupos.grupos } : {}),
        ...(deGrupos && deGrupos.apagados.length > 0 ? { grupos_apagados: deGrupos.apagados } : {}),
      };
    },
  },

  {
    name: "plataforma_submeter_modelo_whatsapp",
    description:
      "SUBMETE À META um MODELO OFICIAL de mensagem do WhatsApp de um cliente: o texto aprovado que o sistema usa para falar com alguém FORA da janela de 24 horas. " +
      "ATENÇÃO: é um ato que fala em nome da marca do cliente. Uma reprovação pesa na conta inteira dele: confirme o texto com o humano antes. " +
      "SÓ FUNCIONA se a empresa tem o NÚMERO OFICIAL dela conectado. Sem ele a ferramenta recusa e explica: conectar é com uma pessoa, em Conexões. " +
      "Empresa com número por QR Code não usa modelo oficial. " +
      "O modelo nasce PENDENTE: quem aprova é a Meta, e a situação muda sozinha. Chamar de novo com o mesmo nome e idioma NÃO reenvia: responde `ja_existia`, com a situação atual. " +
      "O nome usa só minúsculas, números e sublinhado. Cada variável do texto ({{1}}, {{2}}) precisa de um exemplo, na ordem. " +
      "O QUE NÃO FAZ: não cria modelo com cabeçalho de imagem, vídeo ou documento (a amostra vai por upload, na tela Configurações › Modelos), não edita nem apaga modelo.",
    inputSchema: {
      organization_id: ORGANIZACAO,
      nome: z
        .string()
        .min(1)
        .max(512)
        .regex(/^[a-z0-9_]+$/, 'só letras minúsculas, números e sublinhado (ex.: "lembrete_de_consulta")')
        .describe("O nome técnico do modelo na Meta."),
      idioma: z.string().min(2).max(10).optional().describe('O idioma do modelo. Padrão: "pt_BR".'),
      categoria: z.enum(["MARKETING", "UTILITY", "AUTHENTICATION"]).describe("MARKETING (oferta, novidade), UTILITY (aviso de algo que a pessoa pediu) ou AUTHENTICATION (código)."),
      texto: z.string().min(1).max(1024).describe("O corpo da mensagem, com {{1}}, {{2}} nos lugares que mudam."),
      exemplos: z.array(z.string().max(200)).max(10).optional().describe("Um exemplo para cada variável, na ordem."),
      botoes: z.array(z.string().min(1).max(25)).max(3).optional().describe('Botões de resposta rápida (até 3). Um botão de sair ("Parar promoções") ajuda na aprovação.'),
      cabecalho: z.string().max(60).optional().describe("Texto curto no topo. Sem variável."),
      rodape: z.string().max(60).optional().describe("Texto curto no fim. Sem variável."),
    },
    exemplo: {
      organization_id: ORG_DE_EXEMPLO,
      nome: "lembrete_de_avaliacao",
      categoria: "UTILITY",
      texto: "Olá, {{1}}! Passando para lembrar da sua avaliação amanhã, às {{2}}.",
      exemplos: ["Maria", "14h30"],
    },
    operacao: "colocar_no_ar",
    handler: async (ctx, args) => {
      const { c, org } = await alvo(ctx, args);
      const { organization_id: _org, ...pedido } = args;
      return submeterModeloOficial(c, org, pedido as unknown as ModeloPedido);
    },
  },
];

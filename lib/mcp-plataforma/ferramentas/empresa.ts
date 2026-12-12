/**
 * As ferramentas dos DADOS DA EMPRESA e da DISTRIBUIÇÃO do atendimento. As
 * operações moram em `lib/implantacao/empresa.ts`.
 */
import { z } from "zod";

import {
  configurarAtendimento,
  configurarEmpresa,
  type PedidoDeAtendimento,
  type PedidoDeEmpresa,
} from "@/lib/implantacao/empresa";
import { JANELA_DA_NOTA_HORAS, JANELA_MAXIMA_HORAS, TEXTO_DA_PERGUNTA_PADRAO } from "@/lib/atendimento/satisfacao";
import { TAMANHO_MAXIMO_DA_TAG } from "@/lib/contacts/tag-normalizada";
import { PRAZO_MAX_MINUTOS, PRAZO_MIN_MINUTOS } from "@/lib/escalacao/devolucao-automatica";
import {
  INDICADORES_DA_META,
  TETO_DE_METAS_POR_CHAMADA,
  TETO_DO_VALOR_EM_CENTAVOS,
} from "@/lib/implantacao/metas-por-vendedor";
import { recusar } from "@/lib/mcp-plataforma/recusa";
import { MOEDAS_SERVIDAS } from "@/lib/money";
import { ROUTING_MODES } from "@/lib/schemas/routing";

import type { FerramentaDePlataforma } from "../tipos";
import { alvo, ORGANIZACAO, ORG_DE_EXEMPLO } from "./comum";

export const FERRAMENTAS_DE_EMPRESA: readonly FerramentaDePlataforma[] = [
  {
    name: "plataforma_configurar_empresa",
    description:
      "Ajusta os DADOS DA EMPRESA de um cliente: nome de exibição, razão social, CNPJ, fuso horário, idioma, moeda, modo de venda (para empresas ou para pessoas), " +
      "e os dados de privacidade (e-mail do encarregado, endereço da política, dias de retenção de mídia e se a limpeza automática de mídia antiga está ligada). " +
      "Grava também a META DO MÊS (`meta_do_mes`, o faturamento dos negócios ganhos da empresa inteira, em centavos): é ela que vira a barra do painel \"Meta do mês\" e do link para o dono. " +
      "Grava as METAS DE CADA VENDEDOR (`metas_por_vendedor`, a tela Configurações › Metas): quantidade de vendas ganhas ou valor vendido no mês, por pessoa da equipe. " +
      "Grava as ALÍNEAS DO ART. 15 (`art15`, o cartão de Configurações › Empresa): o texto que o relatório de acesso imprime em nome do cliente. O TEXTO VEM DO CLIENTE: grave só o que ele escreveu. " +
      "Só os campos que VIERAM mudam; o que veio igual ao que está gravado responde `ja_estava`. " +
      "Trocar o `pais` sem mandar `fuso` leva o fuso sugerido do país, como na tela. " +
      "ATENÇÃO: `limpeza_automatica_de_midia` ligada apaga, na limpeza diária, a mídia das conversas e o anexo de nota interna mais velhos que `dias_de_retencao_de_midia`, sem volta. Ela nasce ligada em toda empresa. " +
      "QUANDO USAR: logo depois de criar o cliente, antes do catálogo (a MOEDA da empresa é a que os produtos novos recebem) e da agenda (o FUSO é o das jornadas e dos horários). " +
      "`modo_de_venda`: \"b2b\" mostra a aba Empresas e pede empresa, cargo e setor no cadastro; \"misto\" (vende para empresas e para pessoas) mostra igual, com a empresa sempre opcional; \"b2c\" esconde tudo isso. " +
      "O QUE NÃO FAZ: não muda o identificador da empresa na URL, não suspende nem apaga a empresa, e não mexe na marca (logo e cor).",
    inputSchema: {
      organization_id: ORGANIZACAO,
      nome: z.string().trim().min(1).max(120).optional().describe("O nome que aparece no produto e nas mensagens."),
      razao_social: z.string().trim().min(1).max(200).optional(),
      cnpj: z.string().trim().max(20).nullable().optional().describe('O CNPJ (ex.: "00.000.000/0001-00"). null apaga.'),
      pais: z
        .string()
        .regex(/^[A-Z]{2}$/, 'duas letras maiúsculas, ex.: "BR"')
        .nullable()
        .optional()
        .describe(
          'O país da empresa, em duas letras (ex.: "BR", "PT"). Decide a lei citada e a língua dos avisos ao encarregado. ' +
            "TROCAR o país sem mandar `fuso` leva o fuso sugerido do país (Portugal: Europe/Lisbon), como a tela faz; mande `fuso` junto para escolher outro.",
        ),
      fuso: z.string().trim().min(1).max(64).optional().describe('O fuso da empresa, pelo nome da região sem acento (ex.: "America/Sao_Paulo").'),
      idioma: z.string().trim().min(2).max(10).optional().describe('O idioma da interface para a equipe (ex.: "pt-BR").'),
      moeda: z.enum(MOEDAS_SERVIDAS).optional().describe("A moeda dos valores e dos produtos novos."),
      modo_de_venda: z
        .enum(["b2b", "misto", "b2c"])
        .optional()
        .describe('"b2b" = vende para empresas; "misto" = para empresas e para pessoas; "b2c" = vende para pessoas.'),
      dias_de_retencao_de_midia: z.number().int().min(30).max(3650).optional().describe("Por quantos dias a mídia das conversas é guardada."),
      limpeza_automatica_de_midia: z
        .boolean()
        .optional()
        .describe(
          "Liga (true) ou desliga (false) a limpeza automática de mídia antiga. Ligada, a limpeza diária apaga fotos, áudios, documentos e o anexo de nota interna " +
            "com mais de `dias_de_retencao_de_midia` dias; a conversa mostra que a mídia foi apagada. Desligada, nada é apagado por idade e o armazenamento cresce sem teto.",
        ),
      email_do_encarregado: z.string().email().max(200).nullable().optional().describe("O e-mail de quem responde pelos dados pessoais na empresa."),
      politica_de_privacidade_url: z
        .string()
        .url()
        .max(2048)
        .nullable()
        .optional()
        .describe("O endereço (https://...) da política de privacidade da empresa."),
      meta_do_mes: z
        .object({
          valor_cents: z
            .number()
            .int()
            .positive()
            .max(1_000_000_000_000)
            .describe("A meta de faturamento do mês, em CENTAVOS (ex.: 10000000 = R$ 100.000,00)."),
          mes: z
            .string()
            .regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'use AAAA-MM, ex.: "2026-10"')
            .optional()
            .describe('O mês da meta, AAAA-MM. Ausente: o mês corrente no fuso da empresa.'),
        })
        .strict()
        .optional()
        .describe(
          "A meta do mês da empresa inteira: a soma do valor dos negócios GANHOS no mês, nos funis em que ganhar é receita. " +
            "É a mesma meta da tela Desempenho (sem pessoa nem agente). A mesma meta já gravada responde `ja_estava`.",
        ),
      // Upstream 1.119 (9410, MIA-442): a meta de `definirMetaMensal`, por vendedor.
      metas_por_vendedor: z
        .array(
          z
            .object({
              vendedor: z
                .string()
                .trim()
                .min(1)
                .max(200)
                .describe("O NOME COMPLETO ou o E-MAIL de quem está na equipe (veja `equipe` em plataforma_ver_configuracao). Nome de duas pessoas é recusado: use o e-mail."),
              indicador: z
                .enum(INDICADORES_DA_META)
                .describe('"vendas_ganhas": a QUANTIDADE de negócios ganhos pela pessoa no mês. "valor_vendido": a soma do VALOR deles, em centavos.'),
              alvo: z
                .number()
                .int()
                .min(1)
                .max(TETO_DO_VALOR_EM_CENTAVOS)
                .describe("Quantidade de vendas (até 1.000.000) em `vendas_ganhas`; CENTAVOS (ex.: 5000000 = R$ 50.000,00, até R$ 20 milhões) em `valor_vendido`."),
              mes: z
                .string()
                .regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'use AAAA-MM, ex.: "2026-12"')
                .optional()
                .describe("O mês da meta, AAAA-MM. Ausente: o mês corrente no fuso da empresa."),
            })
            .strict(),
        )
        .min(1)
        .max(TETO_DE_METAS_POR_CHAMADA)
        .optional()
        .describe(
          "A META DE VENDAS DE CADA VENDEDOR no mês (a tela Configurações › Metas; o Desempenho mostra o realizado da pessoa contra ela). " +
            "Uma linha por vendedor e indicador; gravar de novo CORRIGE o alvo. O lote inteiro é conferido antes de gravar: vendedor ambíguo, fora da equipe ou que já saiu é recusado com o motivo. " +
            "Não há meta por agente de IA. Não apaga meta. A leitura é a seção `metas` de plataforma_ver_configuracao.",
        ),
      // MIA-553: as alíneas do art. 15 (PATCH /api/v1/settings/art15).
      art15: z
        .object({
          finalidades: z.string().max(2000).nullable().optional().describe("a) As finalidades do tratamento, no texto do cliente. Até 2000 caracteres."),
          destinatarios: z.string().max(2000).nullable().optional().describe("c) Os destinatários ou categorias de destinatários, no texto do cliente. Até 2000 caracteres."),
          prazo_conservacao: z.string().max(500).nullable().optional().describe("d) O prazo de conservação (ou o critério), no texto do cliente. Até 500 caracteres."),
        })
        .strict()
        .optional()
        .describe(
          "As alíneas a), c) e d) do art. 15.º, n.º 1 do RGPD que o RELATÓRIO DE ACESSO entregue ao titular imprime EM NOME DO CLIENTE (o controlador). " +
            "É texto legal do cliente: o dado VEM DELE. Grave só o que ele escreveu, palavra por palavra; NUNCA redija, complete, resuma ou sugira texto, nem copie de outra empresa. " +
            "Sem o texto do cliente, não mande o campo: o relatório imprime \"não informado pelo controlador\", que é o certo. " +
            "Só as alíneas que vierem mudam; `null` ou vazio apaga aquela alínea. A leitura está em plataforma_ver_cliente (`cliente.settings.art15`) e na resposta.",
        ),
    },
    exemplo: { organization_id: ORG_DE_EXEMPLO, nome: "Clínica Exemplo", fuso: "America/Sao_Paulo", moeda: "BRL", modo_de_venda: "b2c" },
    operacao: "implantar_configuracao",
    handler: async (ctx, args) => {
      const { organization_id: _org, ...pedido } = args;
      if (Object.keys(pedido).length === 0) {
        recusar('Informe ao menos um campo para ajustar. Ex.: { "fuso": "America/Sao_Paulo", "modo_de_venda": "b2c" }');
      }
      const { c, org } = await alvo(ctx, args);
      return configurarEmpresa(c, org, pedido as PedidoDeEmpresa);
    },
  },

  {
    name: "plataforma_configurar_atendimento",
    description:
      "Ajusta a DISTRIBUIÇÃO DO ATENDIMENTO de um cliente: quem recebe o cliente novo, o que cada atendente enxerga, quando a IA volta a responder e se a mensagem mostra quem fala. " +
      "`modo`: \"manual\" (alguém assume cada conversa), \"round_robin\" (rodízio entre quem está de plantão) ou \"load\" (vai para quem está com MENOS conversas abertas; no empate, o rodízio decide). " +
      "O `modo` daqui vale para os números SEM regra própria: um número com modo próprio (plataforma_configurar_canal, `distribuicao`) segue o dele. " +
      "`visibilidade` do papel Atendente: \"all\" (vê tudo), \"own_and_unassigned\" (o que é dele e o que não tem dono) ou \"own\" (só o que é dele). " +
      "A mesma régua decide o que o atendente pode ASSUMIR e TRANSFERIR: conversa que ele não enxerga, ele também não assume nem repassa (gestor e administrador seguem com tudo). " +
      "`devolver_para_a_ia_apos_minutos`: depois de quanto tempo sem sinal de uma pessoa a conversa volta para o agente (null = nunca volta sozinha). " +
      "`conversa_fica_com_quem_atendeu`: quem responde pelo Inbox assume a conversa, e ela volta para a mesma pessoa quando o cliente escreve de novo. " +
      "`ia_espera_apos_resposta_pelo_celular_minutos`: quanto a IA fica calada depois que alguém da equipe responde pelo celular, fora do sistema. " +
      "`assinatura`: o nome de quem fala (o atendente, ou a IA) em negrito, na linha de cima de cada mensagem enviada ao cliente. Nasce desligada. " +
      "`ia_decide_nas_automacoes`: o freio da empresa inteira para o passo \"a IA decide\" das automações; false faz toda regra com esse passo parar sem consultar a IA (e sem gastar). Nasce ligado. " +
      "`colegas_podem_mexer_na_agenda`: o atendente marca, remarca e cancela na agenda dos colegas (nasce ligado); false deixa cada atendente só na própria agenda (gestor e administrador seguem mexendo em todas). " +
      "`google_meet_com_acesso_aberto`: a reunião do Google Meet que o sistema cria já nasce com o acesso aberto a quem tem o link, sem sala de espera (nasce desligado). " +
      "Desde a .86 (upstream 1.87 e 1.88): `assinatura.nome_de_cada_agente` (cada agente assina com o próprio nome), `devolver_a_fila_sem_resposta_minutos` (a conversa do rodízio sem resposta humana volta para a fila), " +
      "`telefone_de_ficha_vazia` (o telefone dito na conversa entra sozinho na ficha sem número) e `etiquetas_de_contato_interno` (o contato com uma delas não vira card e a IA não responde). " +
      "Do upstream 1.112: `pesquisa_de_satisfacao` (a nota de 1 a 5 pedida ao cliente quando o atendimento é encerrado). " +
      "Do upstream 1.119: `aviso_de_transferencia_com_nome` (o primeiro nome do cliente no aviso de transferência que vai ao número de avisos da EQUIPE) e " +
      "`operacao_do_dia` (as etiquetas de cada seção da tela Operação do dia, as etapas que contam como proposta e a hora do relatório diário). " +
      "Do upstream 1.117: `cor_por_canal_no_aviso` (o aviso de mensagem nova da equipe na cor do canal, ou no neutro). " +
      "Do upstream 1.131/1.132: `tag_de_contato_novo` (a etiqueta que toda ficha NOVA recebe ao nascer; vazio desliga). " +
      "Só os campos que VIERAM mudam; pedido igual ao que está gravado responde `ja_estava`. As duas primeiras decisões andam juntas: rodízio sem restringir a visibilidade deixa todo mundo vendo a carteira do colega. " +
      "ATENÇÃO: tudo aqui vale na hora, inclusive para o agente que já está no ar. A assinatura ligada aparece na PRÓXIMA mensagem que o cliente final receber. " +
      "O QUE NÃO FAZ: não define a distribuição de cada NÚMERO (quem recebe, o modo próprio e o atendente padrão do número: é plataforma_configurar_canal, `distribuicao`) " +
      "e não escolhe o grupo de avisos (Admin › Número de avisos). " +
      // FORK MIA (MIA-48).
      "`aviso_da_queda_do_numero`: o número de avisos manda UMA mensagem no grupo de avisos do cliente quando um número de WhatsApp dele (por QR) cai, " +
      "com o passo a passo para reconectar, e uma curta quando ele volta. Nasce LIGADO; sem grupo de avisos escolhido, não manda nada. " +
      "O estado (e os últimos avisos) aparece em plataforma_ver_cliente, `aviso_da_queda`.",
    inputSchema: {
      organization_id: ORGANIZACAO,
      modo: z.enum(ROUTING_MODES).optional(),
      visibilidade: z.enum(["all", "own_and_unassigned", "own"]).optional(),
      devolver_para_a_ia_apos_minutos: z
        .number()
        .int()
        .min(PRAZO_MIN_MINUTOS)
        .max(PRAZO_MAX_MINUTOS)
        .nullable()
        .optional()
        .describe(`De ${PRAZO_MIN_MINUTOS} a ${PRAZO_MAX_MINUTOS} minutos. null = a conversa nunca volta sozinha para o agente.`),
      conversa_fica_com_quem_atendeu: z.boolean().optional(),
      ia_espera_apos_resposta_pelo_celular_minutos: z
        .number()
        .int()
        .min(PRAZO_MIN_MINUTOS)
        .max(PRAZO_MAX_MINUTOS)
        .nullable()
        .optional()
        .describe(
          `De ${PRAZO_MIN_MINUTOS} a ${PRAZO_MAX_MINUTOS} minutos. null = o padrão de 60. Cada resposta pelo celular renova o prazo: ` +
            "numa empresa que atende o dia inteiro pelo celular, um prazo longo deixa a IA sem responder ninguém.",
        ),
      assinatura: z
        .object({
          atendentes: z.boolean().optional().describe("Assina as mensagens das pessoas da equipe com o nome de quem respondeu."),
          ia: z.boolean().optional().describe("Assina as mensagens do agente de IA com `nome_da_ia`."),
          // A régua do nome (1 a 120, sem asterisco nem quebra de linha) é a da
          // tela, `assinaturaEntradaSchema`, conferida na operação.
          nome_da_ia: z
            .string()
            .max(200)
            .optional()
            .describe('O nome que assina as mensagens da IA (ex.: "Assistente Virtual", ou o nome do agente). De 1 a 120 caracteres, sem asterisco e sem quebra de linha.'),
          // .86 — upstream 1.88 (#3318).
          nome_de_cada_agente: z
            .boolean()
            .optional()
            .describe(
              "Com `ia` ligada: true faz cada agente assinar com o PRÓPRIO nome (o do cadastro do agente) em vez de `nome_da_ia`; útil quando o cliente tem mais de um agente no mesmo número. Nasce desligada; ausente mantém o que está gravado.",
            ),
        })
        .strict()
        .optional()
        .describe(
          "Mostra QUEM FALA em negrito, na linha de cima da mensagem que vai ao cliente, para ele saber quando a conversa passa de uma pessoa para outra ou para a IA. " +
            'Só as chaves que vieram mudam. Ex.: { "atendentes": true, "ia": true, "nome_da_ia": "Assistente Virtual" }. Mensagem de automação não é assinada.',
        ),
      ia_decide_nas_automacoes: z
        .boolean()
        .optional()
        .describe(
          'Liga (true) ou desliga (false), para a empresa inteira, o passo "a IA decide" das automações (a ação `ai_decide` de plataforma_garantir_automacao). ' +
            "Desligado, cada regra com esse passo para nele sem chamar a IA, e a aba Atividade das automações diz que a empresa desligou. As outras ações da regra seguem.",
        ),
      // .81 — as duas opções da agenda do upstream (1.80 #978 e 1.81 #2063, 0648).
      colegas_podem_mexer_na_agenda: z
        .boolean()
        .optional()
        .describe(
          "true (o padrão): o atendente pode marcar, remarcar e cancelar compromissos na agenda dos colegas. false: cada atendente só mexe na própria agenda. " +
            "Gestor e administrador mexem em todas nos dois casos.",
        ),
      google_meet_com_acesso_aberto: z
        .boolean()
        .optional()
        .describe(
          "true: a reunião do Google Meet criada pelo sistema já nasce com o acesso aberto (quem tem o link entra sem esperar ser admitido). false (o padrão): a sala de espera do Google vale.",
        ),
      // .86 — upstream 1.88 (#2988).
      devolver_a_fila_sem_resposta_minutos: z
        .number()
        .int()
        .min(PRAZO_MIN_MINUTOS)
        .max(PRAZO_MAX_MINUTOS)
        .nullable()
        .optional()
        .describe(
          `Só com distribuição em RODÍZIO: a conversa que o rodízio entregou e ninguém da equipe respondeu neste prazo volta para a fila (de ${PRAZO_MIN_MINUTOS} a ${PRAZO_MAX_MINUTOS} minutos); ` +
            "quem não respondeu fica fora dela por 24 horas, no máximo duas devoluções, só para entregas das últimas 3 horas. Num número com atendente de destino padrão, ela volta para a mesma pessoa. " +
            "null (o padrão) desliga. Não manda mensagem nenhuma ao cliente.",
        ),
      // .86 — upstream 1.87 (#2593).
      telefone_de_ficha_vazia: z
        .boolean()
        .optional()
        .describe(
          "true: o telefone que o cliente informa na conversa entra SOZINHO na ficha que está SEM número (em formato internacional), em vez de virar proposta para uma pessoa confirmar. " +
            "Nunca troca o número de quem já tem um. false (o padrão): todo dado ouvido vira proposta.",
        ),
      // .86 — upstream 1.88 (refs #2353).
      etiquetas_de_contato_interno: z
        .array(z.string().trim().min(1).max(TAMANHO_MAXIMO_DA_TAG))
        .max(50)
        .optional()
        .describe(
          "As etiquetas de CONTATO INTERNO (a lista inteira; [] tira todas): o contato marcado com uma delas (equipe, sócio, família, fornecedor) não vira card no funil e a IA NÃO responde a ele. " +
            "A conversa continua normal no Inbox, inclusive para envio manual. As etiquetas são comparadas sem diferença de maiúscula e acento.",
        ),
      // FORK MIA (MIA-48).
      aviso_da_queda_do_numero: z
        .boolean()
        .optional()
        .describe(
          "true (o padrão): quando um número de WhatsApp do cliente cai, o grupo de avisos dele recebe um recado (um por queda, por dia) com o passo a passo do QR, e outro quando volta. " +
            "false: o grupo do cliente não recebe esses recados (o report interno da plataforma continua avisando a Time). Precisa do grupo de avisos escolhido em Admin › Número de avisos.",
        ),
      // Upstream 1.112 (#4023, 9352).
      pesquisa_de_satisfacao: z
        .object({
          ligado: z.boolean().optional().describe("true liga. Nasce desligada."),
          janela_horas: z
            .number()
            .int()
            .min(1)
            .max(JANELA_MAXIMA_HORAS)
            .optional()
            .describe(`Por quantas horas a resposta do cliente vale como nota (1 a ${JANELA_MAXIMA_HORAS}; o padrão é ${JANELA_DA_NOTA_HORAS}).`),
          pergunta: z
            .string()
            .max(400)
            .optional()
            .describe(`O texto que o cliente lê, de 10 a 300 caracteres. O padrão é «${TEXTO_DA_PERGUNTA_PADRAO}».`),
        })
        .strict()
        .optional()
        .describe(
          "A PESQUISA DE SATISFAÇÃO: quando a equipe ENCERRA um atendimento, o cliente recebe no WhatsApp UMA pergunta de 1 a 5, e a resposta vira a nota daquele atendimento (só gestor e administrador veem). " +
            "FALA COM O CLIENTE: ligada, a pergunta sai no próximo encerramento. Não sai para contato bloqueado ou pessoal, nem fora da janela de envio do número. " +
            "Só as chaves que vieram mudam; a pergunta e a janela ficam guardadas ao desligar.",
        ),
      // Upstream 1.119 (MIA-96): a opção de `definirNomeNaTransferencia`.
      aviso_de_transferencia_com_nome: z
        .boolean()
        .optional()
        .describe(
          "true: o aviso de TRANSFERÊNCIA para atendimento humano, que vai ao número de avisos da EQUIPE (IA › Casos › Avisos), passa a mostrar o PRIMEIRO NOME do cliente além do link. " +
            "false (o padrão, por privacidade): o aviso leva só o link. O motivo da transferência nunca entra. Não muda nada do que o cliente recebe. " +
            "Só tem efeito com o aviso das transferências ligado (`aviso_de_transferencia.avisar_nas_transferencias` na seção atendimento de plataforma_ver_configuracao). " +
            "É dado pessoal saindo para um WhatsApp fora do sistema: ligue só a pedido da empresa.",
        ),
      // Upstream 1.119 (MIA-96): a configuração de `PATCH /api/v1/operacao/configuracao`.
      operacao_do_dia: z
        .object({
          etiquetas: z
            .object({
              produto: z.string().max(80).optional(),
              projeto: z.string().max(80).optional(),
              reclamacao: z.string().max(80).optional(),
              urgente: z.string().max(80).optional(),
            })
            .strict()
            .optional()
            .describe(
              'A etiqueta de CONVERSA que põe a conversa em cada seção da tela (padrão: "produto", "projeto", "reclamação", "urgente"). 1 a 40 caracteres, gravada em minúsculas. ' +
                "Só as chaves que vieram mudam. Use as etiquetas que a equipe (ou a IA) já põe nas conversas.",
            ),
          etapas_de_proposta: z
            .array(z.string().max(80))
            .max(20)
            .optional()
            .describe(
              'A lista INTEIRA de pedaços de nome de etapa que contam como "proposta" (padrão: proposta, orcamento, presupuesto, cotacao, proposal, quote). ' +
                'Comparados sem acento e sem caixa: "proposta" casa a etapa "Proposta enviada". Até 20, de 1 a 60 caracteres.',
            ),
          relatorio: z
            .object({
              ligado: z.boolean().optional().describe("O relatório diário da operação. Nasce ligado."),
              hora: z.number().int().min(0).max(23).optional().describe("A hora em que o relatório do dia é gerado, de 0 a 23, no fuso da empresa (padrão 21)."),
            })
            .strict()
            .optional()
            .describe("O relatório diário: fica guardado na tela Operação do dia, para a equipe. Não é enviado a ninguém."),
        })
        .strict()
        .optional()
        .describe(
          "A tela OPERAÇÃO DO DIA (gestor e administrador): quem espera uma pessoa, as conversas de produto, projeto e reclamação, as propostas do dia e o relatório diário. " +
            "Sem nada gravado, valem os padrões, que já servem. Só o que veio muda. Não fala com o cliente.",
        ),
      // Upstream 1.117 (#4094, MIA-442): a opção de `definirCorPorCanal`.
      cor_por_canal_no_aviso: z
        .boolean()
        .optional()
        .describe(
          "true (o padrão): o aviso de MENSAGEM NOVA que a equipe recebe no sistema (o toast e a notificação) mostra uma faixa e o logo da rede na cor dela (WhatsApp verde, Telegram azul). " +
            "false: o aviso volta ao neutro. O nome do canal abre o texto nos dois casos. Vale para a empresa inteira; o cliente final não vê nada diferente. " +
            "A leitura (`aviso_de_mensagem` na seção atendimento de plataforma_ver_configuracao) devolve a cor de cada canal.",
        ),
      // Upstream 1.131/1.132 (9611, #5441, MIA-898): a opção de `definirTagDeContatoNovo`.
      tag_de_contato_novo: z
        .string()
        .max(TAMANHO_MAXIMO_DA_TAG)
        .optional()
        .describe(
          'A TAG DE CONTATO NOVO (a tela Configurações › Tags): a etiqueta que toda ficha que NASCE recebe, de uma conversa nova no WhatsApp, Instagram ou Messenger, ou da importação da agenda do celular ou do histórico. ' +
            `Até ${TAMANHO_MAXIMO_DA_TAG} caracteres, gravada aparada e em minúsculas. "" desliga (o padrão de toda empresa). ` +
            "Contato que já existe NUNCA é tocado: não há como aplicar a tag nas fichas antigas por aqui. " +
            "Não use uma etiqueta de `etiquetas_de_contato_interno`: toda ficha nova nasceria interna, sem card e sem IA (a resposta avisa). " +
            "A leitura é `tag_de_contato_novo` na seção atendimento de plataforma_ver_configuracao (null = desligada).",
        ),
    },
    exemplo: { organization_id: ORG_DE_EXEMPLO, modo: "round_robin", visibilidade: "own_and_unassigned", devolver_para_a_ia_apos_minutos: 60 },
    operacao: "implantar_configuracao",
    handler: async (ctx, args) => {
      const { organization_id: _org, ...pedido } = args;
      if (Object.keys(pedido).length === 0) {
        recusar('Informe ao menos um campo para ajustar. Ex.: { "modo": "round_robin" }');
      }
      const { c } = await alvo(ctx, args);
      return configurarAtendimento(c, pedido as PedidoDeAtendimento);
    },
  },
];

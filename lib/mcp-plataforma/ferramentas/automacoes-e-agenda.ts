/**
 * As ferramentas de AUTOMAÇÃO e de AGENDA. As operações moram em
 * `lib/implantacao/automacoes.ts` e `lib/implantacao/agenda.ts`.
 *
 * Em cada área há duas operações do token: criar e ajustar é montagem
 * (`implantar_configuracao`); LIGAR a regra, LIGAR o lembrete e LIGAR a lista
 * de espera fazem o sistema passar a agir sozinho com o cliente final, e são
 * `colocar_no_ar`.
 */
import { z } from "zod";

import { CATEGORIAS_DE_TIPO, LOCAIS_DE_TIPO } from "@/lib/agenda/tipos-de-agendamento";
import { OPS_DE_CONDICAO } from "@/lib/automation/conditions";
import {
  definirJornada,
  definirTituloDaAgenda,
  garantirTiposDeAgendamento,
  ligarLembrete,
  TETO_DE_TIPOS,
  type PedidoDeJornada,
  type PedidoDeLembrete,
  type TipoPedido,
} from "@/lib/implantacao/agenda";
import { garantirAutomacao, ligarAutomacao, type PedidoDeAutomacao } from "@/lib/implantacao/automacoes";
import { configurarListaDeEspera } from "@/lib/implantacao/lista-de-espera";
import {
  garantirDiasForaDaRotina,
  garantirEnderecosDaAgenda,
  TETO_DE_DIAS_POR_CHAMADA,
  TETO_DE_ENDERECOS_POR_CHAMADA,
  type DiaPedido,
} from "@/lib/implantacao/agenda-da-empresa";
import { garantirPlanosDeTarefa, TETO_DE_PASSOS, TETO_DE_PLANOS, type PlanoPedido } from "@/lib/implantacao/planos-de-tarefa";
import { GATILHOS_OFERECIDOS } from "@/lib/schemas/webhooks";
import { PRIORIDADES_DA_TAREFA } from "@/lib/tarefas/tipos";

import { Recusa } from "../recusa";
import type { FerramentaDePlataforma } from "../tipos";
import { alvo, DIA_DA_SEMANA, HORA, ORGANIZACAO, ORG_DE_EXEMPLO } from "./comum";

/**
 * Os tipos de ação que a ferramenta aceita. É a lista do upstream
 * (`actionSchema`, `lib/schemas/webhooks.ts`) escrita por extenso para a recusa
 * ensinar os nomes; `tests/unit/mcp-de-implantacao-novidades-do-upstream.test.ts`
 * reprova quando o upstream acrescenta uma ação que não está aqui.
 */
export const TIPOS_DE_ACAO = [
  "create_or_move_lead",
  "add_tag",
  // upstream 1.104: a irmã da `add_tag`, que TIRA etiquetas do card ou do contato
  "remove_tag",
  "assign_owner",
  // upstream 1.103 (#3881): põe a conversa num SETOR de atendimento
  "define_sector",
  "create_task",
  // upstream 1.77 (#1752): aplica um plano de tarefas ao negócio
  "apply_task_plan",
  "start_message_flow",
  "send_whatsapp_message",
  // upstream 1.81 (#2726): o e-mail como saída da regra
  "send_email",
  "send_ai_message",
  "notify_group",
  // upstream 1.88 (#2642): o resumo do negócio no WhatsApp da equipe (o número de Avisos)
  "notify_team",
  // upstream 1.99 (#3727): grava a data do comparecimento num campo de DATA do negócio
  "set_lead_date_field",
  "call_webhook",
  // upstream 1.74 (#1970): a IA escolhe uma entre as opções da regra
  "ai_decide",
] as const;

export const FERRAMENTAS_DE_AUTOMACAO_E_AGENDA: readonly FerramentaDePlataforma[] = [
  {
    name: "plataforma_garantir_automacao",
    description:
      "Cria ou ajusta uma REGRA DE AUTOMAÇÃO de um cliente: quando um gatilho acontece (negócio criado, mudou de etapa, foi GANHO, PERDIDO, reaberto ou trocou de responsável, " +
      "mensagem recebida, etiqueta, horário marcado, silêncio...) " +
      "e as condições batem, as ações rodam (mover para uma etapa, pôr etiqueta no negócio ou no contato, criar tarefa, aplicar um plano de tarefas, inscrever em follow-up ou iniciar um fluxo de atendimento, mandar mensagem, mandar e-mail, o «Aviso no grupo» (`notify_group`: um grupo do WhatsApp, pelo número da própria empresa), chamar um webhook, " +
      'ou o passo "a IA decide", `ai_decide`, em que a IA escolhe UMA entre 2 e 6 opções montadas na regra, cada uma com uma dessas ações em `config.opcoes[].acao`). ' +
      "O WEBHOOK DE SAÍDA é isto: uma regra com a ação `call_webhook` (ex.: avisar o faturamento quando o negócio é ganho, com o gatilho `lead.won`). " +
      "Nos gatilhos de ganho, perda, reabertura e troca de responsável a regra não pode atribuir responsável nem mover o negócio, nem dentro de um `ai_decide`: a própria mudança dispararia a regra de novo. " +
      "ATENÇÃO: `ai_decide` gasta IA a cada execução e só é aceito com `custo_de_token: true` escrito na config; o freio da empresa inteira está em plataforma_configurar_atendimento. " +
      "`configuracao_do_gatilho.webhook_source_id` faz o gatilho `lead.created` valer só para o negócio que veio daquela fonte de formulário. " +
      "A regra NASCE DESLIGADA e continua desligada: para ela rodar, plataforma_ligar_automacao. " +
      "GARANTIR quer dizer: pode ser chamada de novo sem duplicar. A chave é o NOME da regra. " +
      "Regra LIGADA não é editada por aqui (a mudança valeria no próximo evento): desligue, ajuste e religue. " +
      "COMO MONTAR: os gatilhos, os tipos de ação e o formato de cada `config` estão em plataforma_listar_modelos, seção automacoes. " +
      "Os ids (funil, etapa, número, agente, fluxo, pessoa) vêm de plataforma_ver_funis, plataforma_ver_agentes e plataforma_ver_configuracao, " +
      "e são conferidos contra o cliente: id de outra empresa é recusado. Até 10 condições e 10 ações por regra. " +
      "O QUE NÃO FAZ: não liga a regra, não apaga regra, e não recebe o SEGREDO de um webhook (é credencial: uma pessoa põe pela tela).",
    inputSchema: {
      organization_id: ORGANIZACAO,
      nome: z.string().trim().min(1).max(120).describe("O nome da regra. É a chave para atualizar."),
      gatilho: z.enum(GATILHOS_OFERECIDOS as [string, ...string[]]).describe("O evento que dispara a regra."),
      condicoes: z
        .array(
          z
            .object({
              field: z.string().min(1).max(200).describe('O campo a conferir (ex.: "lead.tags", "contact.name", "event.to_stage_id").'),
              op: z
                .enum(OPS_DE_CONDICAO)
                .describe(
                  '"eq" igual, "neq" diferente, "contains" contém, "not_contains" não contém, "is_empty" está vazio, "is_not_empty" está preenchido, ' +
                    '"gt"/"gte"/"lt"/"lte" maior, maior ou igual, menor, menor ou igual (número ou data). Desde a v1.85 do upstream o "contains" ignora maiúscula, ACENTO e pontuação ' +
                    '("anúncio" casa "anuncio"); "eq" continua exato. ATENÇÃO (v1.87): "neq" num campo AUSENTE (nunca preenchido) não casa mais; para pegar "não preencheu", use "is_empty". ' +
                    '"campo_alterado" (só no gatilho lead.updated): field "event.fields" e value o nome do campo do negócio (ex.: "expected_close_date"); a lista está em plataforma_listar_modelos, seção automacoes.',
                ),
              value: z.string().max(500).optional().describe('O valor a comparar. Sem valor em "is_empty" e "is_not_empty".'),
            })
            .strict(),
        )
        .max(10)
        .optional()
        .describe("As condições da regra. Sem condições, a regra roda em todo evento do gatilho."),
      // .86 — upstream 1.87 (#2727).
      combinar_condicoes: z
        .enum(["todas", "qualquer"])
        .optional()
        .describe('"todas" (o padrão): todas as condições precisam bater. "qualquer": basta uma.'),
      acoes: z
        .array(
          z
            .object({
              type: z.enum(TIPOS_DE_ACAO).describe("O tipo da ação."),
              config: z.record(z.string(), z.unknown()).describe("A configuração da ação, no formato do tipo."),
            })
            .strict(),
        )
        .min(1)
        .max(10)
        .describe("O que a regra faz, na ordem."),
      configuracao_do_gatilho: z
        .record(z.string(), z.unknown())
        .optional()
        .describe(
          "Para os gatilhos de data do funil, de silêncio, de etapa parada e de documentos e obrigações (`obrigacao.*`): o que eles precisam saber (funil, etapa, campo, dias, tipo). " +
            "E, no `lead.created`, `webhook_source_id`: o id de uma fonte de formulário (plataforma_garantir_fonte_de_formulario), para a regra valer só para quem veio dela. " +
            "Os ids de funil, etapa e fonte são conferidos contra o cliente. O formato de cada um está em plataforma_listar_modelos, seção automacoes.",
        ),
    },
    exemplo: {
      organization_id: ORG_DE_EXEMPLO,
      nome: "Etiquetar quem veio de anúncio",
      gatilho: "lead.created",
      condicoes: [{ field: "lead.source", op: "eq", value: "meta_ads" }],
      acoes: [{ type: "add_tag", config: { tags: ["Anúncio"] } }],
    },
    operacao: "implantar_configuracao",
    handler: async (ctx, args) => {
      const { c } = await alvo(ctx, args);
      const { organization_id: _org, ...pedido } = args;
      return garantirAutomacao(c, pedido as unknown as PedidoDeAutomacao);
    },
  },

  {
    name: "plataforma_garantir_planos_de_tarefa",
    description:
      "Cria ou ajusta os PLANOS DE TAREFA de um cliente: a sequência de tarefas da equipe salva uma vez (ex.: proposta enviada: ligar em 2 dias, mandar o caso de sucesso em 5, cobrar em 10) " +
      "e aplicada a cada negócio por uma regra de automação com a ação `apply_task_plan`, que cria todas as tarefas de uma vez, na ordem, e uma vez só por negócio. É o que a tela Tarefas › Planos grava. " +
      "Cada passo tem título, prazo (em dias contados da aplicação, `vence_em_dias`, ou contado de um campo de data do negócio, `prazo`), prioridade e responsável (o dono do negócio, ou uma pessoa da equipe pelo e-mail). " +
      "GARANTIR quer dizer: pode ser chamada de novo sem duplicar. A chave é o `id` do plano (o que a automação guarda em `plano_id`) ou, sem `id`, o NOME; plano novo ganha um id a partir do nome, e a resposta o devolve. " +
      `Os passos de um plano citado são a lista COMPLETA dele, na ordem. Planos que o pedido não cita ficam. Até ${TETO_DE_PLANOS} planos por empresa e ${TETO_DE_PASSOS} passos por plano. ` +
      "O QUE NÃO FAZ: não aplica o plano a negócio nenhum (isso é a regra de automação, que nasce desligada), não apaga plano e não fala com o cliente: tarefa é trabalho interno da equipe. " +
      "O passo não tem setor nem recorrência (a tela de planos também não): o setor da tarefa é deduzido da conversa, do negócio ou do responsável, e a tarefa que se repete é a avulsa.",
    inputSchema: {
      organization_id: ORGANIZACAO,
      planos: z
        .array(
          z
            .object({
              id: z.string().trim().min(1).max(64).optional().describe("O id de um plano que já existe (de plataforma_ver_configuracao, seção planos_de_tarefa). Só é preciso para renomear; sem ele, o plano é achado pelo nome."),
              nome: z.string().trim().min(1).max(120).describe('O nome do plano (ex.: "Proposta enviada").'),
              descricao: z.string().trim().max(300).nullable().optional().describe("Para que serve o plano, em uma frase. null apaga."),
              passos: z
                .array(
                  z
                    .object({
                      titulo: z
                        .string()
                        .trim()
                        .min(1)
                        .max(200)
                        .describe("O título da tarefa. Aceita {{lead.title}} e {{contact.name}}, como a tarefa da automação."),
                      descricao: z.string().trim().max(1000).nullable().optional().describe("O detalhe da tarefa, para quem vai fazer."),
                      vence_em_dias: z
                        .number()
                        .int()
                        .min(0)
                        .max(365)
                        .optional()
                        .describe(
                          "Em quantos dias, contados de quando o plano é aplicado, a tarefa vence. 0 = no mesmo dia. " +
                            "Para contar de uma data do card, use `prazo`. Sem este campo e sem `prazo`, o passo mantém o prazo que o passo da mesma posição já tinha.",
                        ),
                      prazo: z
                        .object({
                          modo: z
                            .enum(["dias_a_partir_de_hoje", "campo_de_data"])
                            .describe('"dias_a_partir_de_hoje" (o mesmo que `vence_em_dias`) ou "campo_de_data" (conta de um campo de data do negócio).'),
                          campo: z
                            .string()
                            .trim()
                            .min(1)
                            .max(64)
                            .nullable()
                            .optional()
                            .describe(
                              "No modo campo_de_data: a CHAVE de um campo de DATA do NEGÓCIO de um funil desta empresa (a lista está em plataforma_ver_funis, `campos` de cada funil). Campo do contato ou de outra empresa é recusado.",
                            ),
                          dias: z
                            .number()
                            .int()
                            .min(-365)
                            .max(365)
                            .describe("Dias depois (positivo) ou antes (negativo) da data do campo; 0 = no próprio dia. No modo dias_a_partir_de_hoje, de 0 a 365."),
                        })
                        .strict()
                        .optional()
                        .describe(
                          'O prazo na forma da tela Tarefas › Planos. Ex.: { "modo": "campo_de_data", "campo": "data_da_matricula", "dias": -3 } = 3 dias antes da data do campo. ' +
                            "Card com o campo vazio: a tarefa nasce sem prazo, e a linha do tempo do negócio diz qual campo falta.",
                        ),
                      prioridade: z.enum(PRIORIDADES_DA_TAREFA).optional().describe('"low", "medium" (o padrão), "high" ou "urgent".'),
                      responsavel: z
                        .string()
                        .trim()
                        .min(1)
                        .max(200)
                        .optional()
                        .describe('"dono_do_lead" (o padrão: quem é o responsável pelo negócio) ou o e-mail de uma pessoa que JÁ é da equipe.'),
                    })
                    .strict(),
                )
                .min(1)
                .max(TETO_DE_PASSOS)
                .describe("Os passos do plano, na ordem. Lista completa: substitui os passos que o plano tinha."),
            })
            .strict(),
        )
        .min(1)
        .max(TETO_DE_PLANOS)
        .describe("Os planos a criar ou ajustar."),
    },
    exemplo: {
      organization_id: ORG_DE_EXEMPLO,
      planos: [
        {
          nome: "Proposta enviada",
          descricao: "O acompanhamento de quem recebeu proposta.",
          passos: [
            { titulo: "Ligar para {{contact.name}} sobre a proposta", vence_em_dias: 2, prioridade: "high" },
            { titulo: "Mandar o caso de sucesso", vence_em_dias: 5 },
            { titulo: "Cobrar a resposta da proposta", vence_em_dias: 10, responsavel: "dono_do_lead" },
          ],
        },
      ],
    },
    operacao: "implantar_configuracao",
    handler: async (ctx, args) => {
      const { c } = await alvo(ctx, args);
      return garantirPlanosDeTarefa(c, args.planos as PlanoPedido[]);
    },
  },

  {
    name: "plataforma_ligar_automacao",
    description:
      "LIGA ou desliga uma regra de automação. Ligada, a regra roda sozinha a cada evento do gatilho, e pode mandar mensagem para os clientes da empresa, " +
      "avisar um grupo ou chamar outro sistema. ANTES DE LIGAR: confira o que a regra faz em plataforma_ver_configuracao, seção automacoes. " +
      'Na empresa de demonstração, regra com webhook ou aviso de grupo não liga, inclusive quando a ação está entre as opções do passo "a IA decide": a recusa explica.',
    inputSchema: {
      organization_id: ORGANIZACAO,
      regra: z.string().trim().min(1).max(120).describe("Nome ou id da regra."),
      ligada: z.boolean().describe("true liga, false desliga."),
    },
    exemplo: { organization_id: ORG_DE_EXEMPLO, regra: "Etiquetar quem veio de anúncio", ligada: true },
    operacao: "colocar_no_ar",
    handler: async (ctx, args) => {
      const { c, org } = await alvo(ctx, args);
      return ligarAutomacao(c, { regra: String(args.regra), ligada: args.ligada === true }, org.demonstracao);
    },
  },

  {
    name: "plataforma_garantir_tipos_de_agendamento",
    description:
      "Cria ou ajusta os TIPOS DE AGENDAMENTO de um cliente: o que a empresa marca na agenda (consulta, visita, reunião, aula experimental), com a duração, " +
      "o local, as folgas, a antecedência mínima e até quantos dias à frente se agenda. É o que o agente oferece quando alguém quer marcar um horário. " +
      `Até ${TETO_DE_TIPOS} por chamada. GARANTIR quer dizer: pode ser chamada de novo sem duplicar. A chave é o NOME do tipo. ` +
      "Tipo novo nasce; o que já existe tem atualizados só os campos que vieram; igual, nada acontece. Tipos que o pedido não cita ficam. " +
      "Toda organização nasce com três tipos de exemplo: confira em plataforma_ver_configuracao, seção agenda, antes de criar. " +
      "Categorias e locais aceitos: plataforma_listar_modelos, seção agenda. " +
      "`canal_do_lembrete` escolhe o NÚMERO que manda o lembrete do tipo: com 2 ou mais números na empresa, sem ele o lembrete de compromisso marcado sem conversa fica pendente (a resposta avisa). " +
      "`modelo_do_lembrete` escolhe o MODELO APROVADO da Meta que leva o lembrete quando a janela de 24 h do cliente fechou (número oficial): só entre os aprovados do número que manda o lembrete (plataforma_ver_configuracao, seção modelos_aprovados). " +
      "`titulo_da_agenda` muda o TÍTULO que a tela Agenda mostra no lugar de «Agendamentos» (ex.: «Consultas», «Aulas»); null ou vazio volta ao padrão. Pode vir sozinho, sem `tipos`, e o mesmo título de novo responde `ja_estava`. " +
      "O QUE NÃO FAZ: não liga o lembrete (plataforma_ligar_lembrete), não cria nem submete modelo à Meta, não escolhe o modelo do aviso à equipe (é pela tela Aviso no WhatsApp, que pede a verificação em duas etapas), não desativa nem reativa tipo, não define a jornada de ninguém (plataforma_definir_jornada), " +
      "não cria tipo com Microsoft Teams e não mexe nos prazos da agenda (esses são pela tela: Configurações › Agenda).",
    inputSchema: {
      organization_id: ORGANIZACAO,
      tipos: z
        .array(
          z
            .object({
              nome: z.string().trim().min(2).max(80).describe("O nome do tipo, como o cliente final o ouve."),
              categoria: z.enum(CATEGORIAS_DE_TIPO),
              duracao_minutos: z.number().int().min(5).max(1440),
              local: z.enum(LOCAIS_DE_TIPO).describe("in_person (presencial), phone, whatsapp, video_link ou google_meet."),
              descricao: z.string().trim().max(500).nullable().optional(),
              detalhes_do_local: z.string().trim().max(300).nullable().optional().describe("O endereço, ou o link da sala."),
              responsavel_padrao: z.string().trim().max(200).nullable().optional().describe("E-mail de uma pessoa que JÁ é da equipe: quem atende este tipo por padrão."),
              exige_confirmacao: z.boolean().optional().describe("true: o horário fica como pedido até uma pessoa confirmar."),
              folga_antes_minutos: z.number().int().min(0).max(720).optional(),
              folga_depois_minutos: z.number().int().min(0).max(720).optional(),
              antecedencia_minima_minutos: z.number().int().min(0).max(43_200).optional().describe("Com quanto tempo de antecedência, no mínimo, se agenda."),
              janela_de_agendamento_dias: z.number().int().min(1).max(365).optional().describe("Até quantos dias à frente se agenda."),
              preco_padrao_cents: z.number().int().min(0).max(100_000_000).nullable().optional().describe("O preço padrão do serviço, em centavos."),
              // .81 — o canal do lembrete (upstream v1.83).
              canal_do_lembrete: z
                .string()
                .trim()
                .min(1)
                .max(120)
                .nullable()
                .optional()
                .describe(
                  "O NÚMERO que manda o lembrete deste tipo: id, nome ou telefone de uma conexão (plataforma_ver_configuracao, seção canais). " +
                    "null = automático (a conversa da reserva, ou o único número). Com 2 ou mais números, sem isto o lembrete de compromisso marcado sem conversa fica pendente.",
                ),
              // .86 — upstream 1.87 (0716, #3132).
              servico_em_rascunho: z
                .boolean()
                .optional()
                .describe(
                  "Só para tipo NOVO: true cria o tipo como SERVIÇO EM RASCUNHO (agenda por serviço: individual por profissional, ou turma com capacidade), desativado e sem responsável padrão. " +
                    "Nenhuma reserva é oferecida até uma pessoa configurar a programação (horários, profissionais, capacidade, recursos, calendário Google) e ATIVAR na tela, em Configurações › Agenda › Configurar.",
                ),
              // Upstream v1.104 (9209, #4006): o bloco do negócio no evento do Google.
              levar_dados_do_negocio: z
                .boolean()
                .optional()
                .describe(
                  "true: o evento do Google deste tipo leva na descrição os dados do negócio (contato, etapa, valor) para quem atende conferir. " +
                    "Nasce desligado: é dado do cliente indo ao Google, então só ligue com o combinado do cliente.",
                ),
              // Upstream 1.100 (9092): o lembrete por modelo aprovado fora da janela de 24 h.
              modelo_do_lembrete: z
                .string()
                .trim()
                .max(200)
                .nullable()
                .optional()
                .describe(
                  "Id ou nome de um modelo APROVADO do número que manda o lembrete: sai quando a janela de 24 h do cliente fechou (no número oficial, fora dela só modelo). " +
                    "As variáveis do corpo recebem, nesta ordem: {{1}} primeiro nome, {{2}} dia e hora, {{3}} título, {{4}} endereço. null tira (fora da janela o lembrete não sai e a equipe é avisada). " +
                    "Recusa modelo não aprovado, de outro número ou com variável que o lembrete não preenche.",
                ),
            })
            .strict(),
        )
        .min(1)
        .max(TETO_DE_TIPOS)
        .optional()
        .describe("Os tipos a criar ou ajustar. Pode faltar quando a chamada só muda `titulo_da_agenda`."),
      // FORK MIA (MIA-539): o PATCH /api/v1/settings/agenda-apresentacao.
      titulo_da_agenda: z
        .string()
        .max(200)
        .nullable()
        .optional()
        .describe("O título da tela Agenda, até 80 caracteres (ex.: «Consultas»). null ou vazio volta a «Agendamentos». Só muda o nome mostrado."),
    },
    exemplo: {
      organization_id: ORG_DE_EXEMPLO,
      tipos: [{ nome: "Avaliação inicial", categoria: "consulta", duracao_minutos: 40, local: "in_person", antecedencia_minima_minutos: 120 }],
      titulo_da_agenda: "Consultas",
    },
    operacao: "implantar_configuracao",
    handler: async (ctx, args) => {
      const { c } = await alvo(ctx, args);
      const tipos = (args.tipos as TipoPedido[] | undefined) ?? [];
      const titulo = args.titulo_da_agenda as string | null | undefined;
      if (tipos.length === 0 && titulo === undefined) {
        throw new Recusa("Informe `tipos` (os tipos de agendamento a criar ou ajustar), `titulo_da_agenda`, ou os dois.");
      }
      const r = tipos.length > 0 ? await garantirTiposDeAgendamento(c, tipos) : { tipos: [], avisos: [] };
      return titulo === undefined ? r : { ...r, titulo_da_agenda: await definirTituloDaAgenda(c, titulo) };
    },
  },

  {
    name: "plataforma_definir_jornada",
    description:
      "Define a JORNADA de uma pessoa da equipe de um cliente: em que dias e horários ela atende. É a partir da jornada que a agenda oferece horário " +
      "e que o rodízio decide quem está de plantão. Sem jornada publicada, a agenda daquela pessoa não oferece horário nenhum. " +
      "A pessoa precisa JÁ fazer parte da equipe (ter aceitado o convite): veja os e-mails em plataforma_ver_configuracao, seção equipe. " +
      "`janelas` é a lista COMPLETA de janelas (substitui a jornada da pessoa); lista vazia tira a restrição de horário. " +
      "Chamar de novo com o mesmo pedido responde `ja_estava`. " +
      "O QUE NÃO FAZ: não conecta a agenda do Google ou do Outlook da pessoa (é o login dela, pela tela Agenda), e não cria folga ou feriado (plataforma_garantir_dias_fora_da_rotina).",
    inputSchema: {
      organization_id: ORGANIZACAO,
      pessoa: z.string().trim().min(3).max(200).describe("O e-mail (ou o id) de uma pessoa da equipe."),
      fuso: z.string().trim().min(1).max(64).optional().describe("O fuso das janelas. Sem isto, o da empresa."),
      janelas: z
        .array(
          z
            .object({
              dia: DIA_DA_SEMANA.describe("0 (domingo) a 6 (sábado)."),
              inicio: HORA,
              fim: HORA,
            })
            .strict(),
        )
        .max(50)
        .optional()
        .describe('As janelas de atendimento. Ex.: segunda de manhã e à tarde são duas janelas com `dia: 1`.'),
      disponivel: z.boolean().optional().describe("A pessoa está de plantão para receber conversas no rodízio."),
      capacidade: z.number().int().min(1).max(1000).optional().describe("Quantas conversas a pessoa atende ao mesmo tempo."),
    },
    exemplo: {
      organization_id: ORG_DE_EXEMPLO,
      pessoa: "recepcao@exemplo.invalid",
      janelas: [
        { dia: 1, inicio: "08:00", fim: "12:00" },
        { dia: 1, inicio: "13:00", fim: "18:00" },
        { dia: 2, inicio: "08:00", fim: "18:00" },
      ],
      disponivel: true,
    },
    operacao: "implantar_configuracao",
    handler: async (ctx, args) => {
      const { c, org } = await alvo(ctx, args);
      const { organization_id: _org, ...pedido } = args;
      return definirJornada(c, org.timezone, pedido as unknown as PedidoDeJornada);
    },
  },

  {
    name: "plataforma_ligar_lembrete",
    description:
      "LIGA ou desliga o LEMBRETE de um tipo de agendamento. Ligado, o sistema MANDA MENSAGEM no WhatsApp de quem tem horário marcado daquele tipo, " +
      "com a antecedência escolhida. Pode haver lembretes extras (por exemplo, um dia antes e de novo três horas antes) e um texto próprio. " +
      "A antecedência vai de 15 minutos a 7 dias. Chamar de novo com o mesmo pedido responde `ja_estava`. " +
      "O lembrete sai pelo número conectado da empresa: sem número, nada é enviado. " +
      "ANTES DE LIGAR: confirme com o humano o texto e a antecedência, porque a mensagem vai para o cliente final. " +
      "O QUE NÃO FAZ: não cria o tipo de agendamento (plataforma_garantir_tipos_de_agendamento) e não manda lembrete de horário que já passou.",
    inputSchema: {
      organization_id: ORGANIZACAO,
      tipo: z.string().trim().min(1).max(120).describe("Nome, identificador curto ou id do tipo de agendamento."),
      ligado: z.boolean().describe("true liga, false desliga."),
      minutos_antes: z.number().int().min(15).max(10_080).optional().describe("Com quantos minutos de antecedência o lembrete principal sai. 1440 = um dia."),
      extras_minutos: z.array(z.number().int().min(15).max(10_080)).max(5).optional().describe("Lembretes adicionais, em minutos antes do horário."),
      mensagem: z.string().max(1000).nullable().optional().describe("O texto do lembrete. null ou vazio volta à frase padrão."),
    },
    exemplo: { organization_id: ORG_DE_EXEMPLO, tipo: "Avaliação inicial", ligado: true, minutos_antes: 1440, extras_minutos: [180] },
    operacao: "colocar_no_ar",
    handler: async (ctx, args) => {
      const { c } = await alvo(ctx, args);
      const { organization_id: _org, ...pedido } = args;
      return ligarLembrete(c, pedido as unknown as PedidoDeLembrete);
    },
  },

  // Upstream 1.105 (9235, #3414, doc 208): a lista de espera é módulo opcional, e os prazos são da EMPRESA.
  {
    name: "plataforma_configurar_lista_de_espera",
    description:
      "LIGA ou desliga a LISTA DE ESPERA da agenda de um cliente e escolhe os três prazos da oferta. Ligada, quando um horário abre (alguém desmarcou), " +
      "o sistema OFERECE a vaga pelo WhatsApp a uma pessoa da fila por vez, entre quem aceitou ser avisado, e segura a vaga até ela responder. " +
      "É por EMPRESA, não por tipo: quem entra na fila escolhe o serviço na inscrição. " +
      "Os três prazos não têm padrão: para ligar pela primeira vez, mande os três. Depois, o que não vier fica o gravado. Chamar de novo com o mesmo pedido responde `ja_estava`. " +
      "MÓDULO OPCIONAL: sem o módulo instalado nesta instalação, a ferramenta recusa com \"módulo não instalado\" e NÃO instala (quem instala é uma pessoa, em Admin › Módulos). " +
      "ANTES DE LIGAR: confirme com o humano, porque a oferta é mensagem para o cliente final. " +
      "O QUE NÃO FAZ: não inscreve ninguém na fila (a inscrição pede o aceite da pessoa e é pela tela Agenda › Lista de espera), " +
      "e não configura LUGAR com capacidade (mesa, camarote, quadra), que é da programação do serviço na tela (Configurações › Agenda › Configurar); a leitura mostra os lugares em plataforma_ver_configuracao, seção agenda.",
    inputSchema: {
      organization_id: ORGANIZACAO,
      ligada: z.boolean().describe("true liga, false desliga. Desligar mantém os prazos gravados."),
      prazo_maximo_minutos: z.number().int().min(1).max(1440).optional().describe("Quanto tempo, no máximo, a vaga fica segurada para uma pessoa responder (1 a 1440)."),
      margem_antes_minutos: z.number().int().min(0).max(1440).optional().describe("A folga entre o fim do prazo da oferta e o início do horário (0 a 1440)."),
      prazo_minimo_minutos: z
        .number()
        .int()
        .min(1)
        .max(1440)
        .optional()
        .describe("Prazo menor que este não dá tempo de responder: a vaga nem é oferecida. Não pode passar do máximo."),
    },
    exemplo: { organization_id: ORG_DE_EXEMPLO, ligada: true, prazo_maximo_minutos: 120, margem_antes_minutos: 60, prazo_minimo_minutos: 15 },
    operacao: "colocar_no_ar",
    handler: async (ctx, args) => {
      const { c } = await alvo(ctx, args);
      return configurarListaDeEspera(c, {
        ligada: args.ligada === true,
        prazo_maximo_minutos: args.prazo_maximo_minutos as number | undefined,
        margem_antes_minutos: args.margem_antes_minutos as number | undefined,
        prazo_minimo_minutos: args.prazo_minimo_minutos as number | undefined,
      });
    },
  },

  // FORK MIA (MIA-607): os endereços salvos, o POST /api/v1/agenda/enderecos.
  {
    name: "plataforma_garantir_enderecos_da_agenda",
    description:
      "Salva os ENDEREÇOS da agenda de um cliente: os lugares onde a empresa atende (unidade, sala, consultório), que a tela oferece ao marcar um horário presencial. " +
      `Até ${TETO_DE_ENDERECOS_POR_CHAMADA} por chamada, cada um com até 300 caracteres. GARANTIR quer dizer: o endereço que já está salvo (sem diferença de maiúscula nem de espaço) responde \`ja_estava\` e não duplica. ` +
      "Cada endereço recusado vem com o motivo e não derruba os outros. Veja os salvos em plataforma_ver_configuracao, seção agenda (`enderecos_salvos`). " +
      "O QUE NÃO FAZ: não apaga endereço (a tela também não), não põe o endereço num tipo de agendamento (é o `detalhes_do_local` de plataforma_garantir_tipos_de_agendamento) e não grava endereço de contato.",
    inputSchema: {
      organization_id: ORGANIZACAO,
      enderecos: z
        .array(z.string().max(1000))
        .min(1)
        .max(TETO_DE_ENDERECOS_POR_CHAMADA)
        .describe("Os endereços, como a equipe os escolhe na tela. Ex.: «Rua Exemplo, 100 · Sala 2»."),
    },
    exemplo: { organization_id: ORG_DE_EXEMPLO, enderecos: ["Rua Exemplo, 100 · Sala 2", "Unidade Centro"] },
    operacao: "implantar_configuracao",
    handler: async (ctx, args) => {
      const { c } = await alvo(ctx, args);
      return garantirEnderecosDaAgenda(c, args.enderecos as string[]);
    },
  },

  // FORK MIA (MIA-607): os dias fora da rotina, o POST e o DELETE /api/v1/agenda/excecoes.
  {
    name: "plataforma_garantir_dias_fora_da_rotina",
    description:
      "Fecha (ou abre) a AGENDA de pessoas da equipe de um cliente num DIA: o feriado, a folga, as férias, o congresso, ou o sábado excepcional em que se atende. " +
      "Fechado, a agenda daquela pessoa não oferece horário naquele dia (ou naquela faixa), nem pelo agente nem pela tela. É o que a implantação faz para a empresa não atender num feriado. " +
      "Cada dia vale para `pessoas` (e-mails de quem JÁ é da equipe) ou para `toda_a_equipe: true` (cada pessoa ativa HOJE; quem entrar depois não ganha o bloqueio). " +
      "Sem `inicio` e `fim`, o dia inteiro. `abre: true` ABRE a faixa fora da jornada semanal. Os horários são no fuso da jornada de cada pessoa. " +
      "GARANTIR quer dizer: a mesma pessoa, no mesmo dia, começando no mesmo horário, com o mesmo fim, sentido e motivo, responde `ja_estava`. Se já houver um registro diferente nessa chave, a pessoa é recusada e a recusa diz o que está lá: " +
      "para trocar, mande o mesmo dia com `remover: true` e depois o novo. `remover: true` tira o registro daquela pessoa, daquele dia, que começa naquele horário (o que não existe responde `ja_estava`). " +
      `Até ${TETO_DE_DIAS_POR_CHAMADA} dias por chamada; cada pessoa recusada vem com o motivo e não derruba as outras. Veja os que vêm pela frente em plataforma_ver_configuracao, seção agenda (\`dias_fora_da_rotina\`). ` +
      "O QUE NÃO FAZ: não muda a jornada semanal (plataforma_definir_jornada), não desmarca horário já marcado no dia e não mexe na agenda do Google ou do Outlook.",
    inputSchema: {
      organization_id: ORGANIZACAO,
      dias: z
        .array(
          z
            .object({
              data: z.string().trim().describe("O dia, em AAAA-MM-DD."),
              pessoas: z.array(z.string().trim().min(3).max(200)).max(200).optional().describe("E-mails (ou ids) de pessoas da equipe."),
              toda_a_equipe: z.boolean().optional().describe("true: vale para cada pessoa ativa da equipe hoje. Use isto OU `pessoas`."),
              inicio: z.string().trim().optional().describe('"HH:MM". Sem `inicio` e `fim`, o dia inteiro.'),
              fim: z.string().trim().optional().describe('"HH:MM", ou "24:00" para o fim do dia.'),
              abre: z.boolean().optional().describe("true ABRE a faixa fora da jornada (o sábado excepcional). Padrão: fecha."),
              motivo: z.string().max(400).nullable().optional().describe("Até 200 caracteres. Ex.: «Feriado municipal»."),
              remover: z.boolean().optional().describe("true tira o registro desta pessoa, deste dia, que começa neste horário."),
            })
            .strict(),
        )
        .min(1)
        .max(TETO_DE_DIAS_POR_CHAMADA)
        .describe("Os dias a fechar, abrir ou tirar. Cada um com `pessoas` OU `toda_a_equipe`."),
    },
    exemplo: {
      organization_id: ORG_DE_EXEMPLO,
      dias: [
        { data: "2026-12-25", toda_a_equipe: true, motivo: "Natal" },
        { data: "2026-12-26", pessoas: ["recepcao@exemplo.invalid"], inicio: "08:00", fim: "12:00", abre: true, motivo: "Mutirão de sábado" },
      ],
    },
    operacao: "implantar_configuracao",
    handler: async (ctx, args) => {
      const { c } = await alvo(ctx, args);
      return garantirDiasForaDaRotina(c, args.dias as DiaPedido[]);
    },
  },
];

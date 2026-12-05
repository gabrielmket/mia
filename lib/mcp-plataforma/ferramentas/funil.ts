/**
 * `plataforma_garantir_funil` — o funil de um cliente, com etapas, passo do
 * agente, campos e motivos. A operação mora em `lib/implantacao/funil.ts`.
 *
 * `plataforma_garantir_cold_call` (MIA-562) — o funil de cold call, que tem
 * etapas FIXAS (a fila e os resultados da ligação movem o negócio pelo slug de
 * cada uma) e por isso não é um campo de `plataforma_garantir_funil`: lá a lista
 * de etapas é do pedido. A operação mora em `lib/implantacao/cold-call.ts`; a
 * leitura do roteiro é `cold_call` em `plataforma_ver_funis`.
 */
import { z } from "zod";

import { LEAD_STAGES } from "@/lib/agent-engine/agent/lead-state";
import { roteiroSchema } from "@/lib/cold-call/regras";
import { garantirColdCall } from "@/lib/implantacao/cold-call";
import { garantirFunil, TETO_DE_ETAPAS, type PedidoDeFunil } from "@/lib/implantacao/funil";
import { DIAS_MAXIMO_PARA_REABRIR } from "@/lib/leads/janela-do-perdido";
import { TETO_DA_DESCRICAO_DA_ETAPA } from "@/lib/leads/stage-editing";
import { MAX_CARACTERES_DA_CATEGORIA_DE_PERDA, MAX_CATEGORIAS_DE_PERDA } from "@/lib/schemas/leads";
import { mostrarQuandoSchema } from "@/lib/schemas/mostrar-quando";
import { MAX_CAMPOS_DO_NEGOCIO } from "@/lib/schemas/settings";

import type { FerramentaDePlataforma } from "../tipos";
import { alvo, ORGANIZACAO, ORG_DE_EXEMPLO } from "./comum";

const etapa = z
  .object({
    nome: z.string().trim().min(1).max(80).describe("O que aparece no topo da coluna do quadro."),
    passo: z
      .enum(LEAD_STAGES)
      .nullable()
      .describe(
        'Quando o AGENTE move o negócio para esta etapa: "new" (acabou de chamar), "contacted" (já foi respondido), "qualifying" (entendendo o que precisa), ' +
          '"qualified" (já dá para oferecer), "negotiating" (fechando condições), "won" (FECHOU: esta é a etapa de ganho), "lost" (NÃO FECHOU: esta é a de perda). ' +
          "null = etapa que só pessoas movem. Cada passo vale para UMA etapa só.",
      ),
    probabilidade: z
      .number()
      .int()
      .min(0)
      .max(100)
      .nullable()
      .optional()
      .describe("Chance de fechamento, de 0 a 100, usada na previsão do funil. Não se aplica às etapas de ganho e de perda."),
    // A régua (1 a 8760 horas inteiras) é a da tela de etapas, upstream 1.70 (#2161).
    prazo_esperado_horas: z
      .number()
      .int()
      .min(1)
      .max(8760)
      .nullable()
      .optional()
      .describe(
        "A janela de ESFRIANDO da etapa: quantas horas INTEIRAS um negócio costuma ficar nela (de 1 a 8760). Passou disso, o radar de risco o marca como esfriando. " +
          "null volta ao padrão do radar (24 h e 72 h). ATENÇÃO: diminuir a janela de uma etapa cheia esfria vários negócios de uma vez na passada seguinte do radar.",
      ),
    cor: z
      .string()
      .regex(/^#[0-9a-fA-F]{6}$/, 'use o formato #rrggbb, ex.: "#12a594"')
      .nullable()
      .optional()
      .describe("A cor da coluna no quadro, em #rrggbb. A tela oferece os oito tons da paleta das etiquetas (plataforma_listar_modelos, seção etiquetas). null volta ao padrão."),
    // Upstream 1.118 (#4836): o critério da etapa, que o agente lê para decidir mover o card.
    criterio: z
      .string()
      .max(TETO_DA_DESCRICAO_DA_ETAPA)
      .nullable()
      .optional()
      .describe(
        `O CRITÉRIO da etapa: quando um negócio entra nela, em texto livre (até ${TETO_DA_DESCRICAO_DA_ETAPA} caracteres), ex.: "Pediu o orçamento e informou a data do evento". ` +
          "O agente lê este texto a cada decisão de mover o negócio, então ele muda para onde o agente move os cards. null ou vazio limpa.",
      ),
    avisar_na_central: z.boolean().optional().describe("Negócio que ENTRA nesta etapa abre um aviso na Central da equipe."),
  })
  .strict();

const campo = z
  .object({
    key: z
      .string()
      .min(1)
      .max(40)
      .regex(/^[a-z][a-z0-9_]*$/i, 'use letras, números e sublinhado, começando por letra (ex.: "plano_de_interesse")')
      .describe("A chave técnica do campo. É por ela que uma nova chamada atualiza o campo em vez de criar outro."),
    label: z.string().min(1).max(80).describe("O nome do campo como aparece na ficha do negócio."),
    type: z
      // .84 — `searchable_select`, a lista pesquisável do upstream 1.86 (#2521).
      .enum(["text", "textarea", "number", "date", "select", "multiselect", "searchable_select", "boolean", "email", "phone", "url"])
      .describe(
        "O tipo do campo. `select` e `multiselect` pedem `options`. `searchable_select` é a LISTA PESQUISÁVEL, para listas longas (cidade, destino, especialidade): " +
          "na ficha a pessoa digita e escolhe, a busca ignora maiúscula, acento e espaço e casa também pelos apelidos, e o que fica gravado é sempre o `value` da opção.",
      ),
    required: z.boolean().optional().describe("Destaca o campo no formulário. Quem BARRA movimento é `obrigatorio_em`."),
    options: z
      .array(
        z
          .object({
            value: z.string().min(1),
            label: z.string().min(1),
            // .84 — upstream 1.86 (#2521): os apelidos da opção na lista pesquisável.
            aliases: z
              .array(z.string().min(1).max(80))
              .max(20)
              .optional()
              .describe('Outras grafias que casam com a opção na lista pesquisável (ex.: ["mcz", "maceio"]).'),
          })
          .strict(),
      )
      .optional()
      .describe(
        'As opções de um campo de escolha: [{ "value": "mensal", "label": "Mensal" }]. Na lista pesquisável: [{ "value": "maceio-al", "label": "Maceió (AL)", "aliases": ["mcz"] }].',
      ),
    // .84 — upstream 1.86 (#2791): de quem é o campo.
    escopo: z
      .enum(["negocio", "contato"])
      .optional()
      .describe(
        'De quem é o campo. "negocio" (o padrão): aparece no card e no dossiê do negócio, gravado no negócio. "contato": sai do card e vai para a FICHA DO CONTATO (ex.: CPF, nascimento), gravado no contato. ' +
          "Só no funil PADRÃO (a ficha do contato lê só os campos dele). Um campo do contato não entra em `obrigatorio_em` nem serve ao gatilho por data das automações.",
      ),
    // .84 — upstream 1.86 (#2521).
    allow_new: z
      .boolean()
      .optional()
      .describe("Só na lista pesquisável: true aceita, na ficha, um valor que não está na lista (gravado como digitado). Padrão: falso, só valores da lista."),
    obrigatorio_em: z
      .object({
        etapas: z.array(z.string().min(1)).max(50).optional().describe("NOMES das etapas em que entrar já exige o campo preenchido."),
        ao_ganhar: z.boolean().optional(),
        ao_perder: z.boolean().optional(),
      })
      .strict()
      .optional()
      .describe("Quando o campo passa a OBRIGAR: ao entrar em certas etapas, ao ganhar ou ao perder."),
    // .81 — o campo condicional do upstream (v1.81, #2728).
    mostrar_quando: mostrarQuandoSchema
      .nullable()
      .optional()
      .describe(
        'Mostrar o campo SÓ quando outro campo do funil tem um valor: { "campo": "<key do outro campo>", "operador": "igual" | "contem" | "maior_que", "valor": "..." }. ' +
          "Ou uma LISTA (upstream 1.107): { \"modo\": \"qualquer\" | \"todas\", \"condicoes\": [ ...condições ] }. " +
          "Esconder nunca apaga o valor gravado. null tira a condição.",
      ),
    // Upstream 1.118 (#4684): a marca "A IA pode ler este campo".
    ia_pode_ler: z
      .boolean()
      .optional()
      .describe(
        "\"A IA pode ler este campo\": true deixa o valor do campo ir para a IA (o agente e o follow-up passam a lê-lo); false tira a marca. " +
          "Sem a marca, o valor fica no card e a IA não o vê: campo novo nasce assim, e os campos antigos também, até alguém marcar. " +
          "Sem o campo no pedido, a marca de um campo que já existe não muda. Só no campo do NEGÓCIO. Marque só o que a empresa pediu: CPF e dado de saúde, por exemplo, ficam desmarcados.",
      ),
  })
  .strict();

export const FERRAMENTAS_DE_FUNIL: readonly FerramentaDePlataforma[] = [
  {
    name: "plataforma_garantir_funil",
    description:
      "Cria ou ajusta um FUNIL de um cliente, com as etapas na ordem, o passo do agente em cada etapa, os campos personalizados e os motivos de perda e de ganho. " +
      "GARANTIR quer dizer: pode ser chamada de novo com o mesmo pedido sem duplicar nada. A chave é o NOME do funil; cada etapa casa pelo NOME; cada campo pela `key`. " +
      "A resposta diz, por funil, etapa e configuração, se CRIOU, ATUALIZOU ou JÁ ESTAVA. " +
      "COMO FUNCIONA: (1) funil com esse nome não existe → é criado com as etapas do pedido. Toda organização nova nasce com um funil de e-commerce chamado «Pedidos»; " +
      "para transformá-lo no funil do cliente em vez de criar um segundo, mande `adotar_funil_padrao: true` (só funciona se ele ainda não tem negócio). " +
      "(2) funil já existe → as etapas são ajustadas uma a uma, sem trocar os ids (follow-ups e automações continuam apontando para elas). " +
      "ETAPAS: mande a lista COMPLETA, na ordem do quadro, com exatamente uma etapa `passo: \"won\"` e uma `passo: \"lost\"`. " +
      `Até ${TETO_DE_ETAPAS} etapas. Etapa que existe e o pedido não cita NÃO é apagada: fica no quadro, e a resposta avisa. ` +
      "Para tirá-la, `arquivar_etapas_fora_da_lista: true` arquiva as que estão sem negócio (a resposta diz quais não pôde arquivar e por quê). " +
      "CAMPOS e MOTIVOS: os do pedido são acrescentados ou atualizados; os que já existem e o pedido não cita ficam. " +
      "ORDEM RECOMENDADA: crie o funil ANTES de autorizar o agente nele (plataforma_garantir_agente, `funis`), e antes de follow-up ou automação que citem etapa. " +
      "Modelos de funil por tipo de negócio: plataforma_listar_modelos, seção funis. " +
      "O QUE NÃO FAZ: não apaga funil, não move negócio de etapa, não mexe em negócio nenhum.",
    inputSchema: {
      organization_id: ORGANIZACAO,
      nome: z.string().trim().min(1).max(80).describe("O nome do funil (ex.: \"Agendamentos\"). É a chave: chamar de novo com o mesmo nome ajusta o mesmo funil."),
      funil_id: z
        .string()
        .uuid()
        .optional()
        .describe("O id de um funil que já existe. Só é preciso para RENOMEAR um funil (o id acha o funil, `nome` é o nome novo)."),
      descricao: z.string().trim().max(280).nullable().optional().describe("Uma frase sobre para que serve o funil."),
      padrao: z.boolean().optional().describe("true faz deste o funil PADRÃO da empresa (para onde vai o negócio criado sem funil escolhido)."),
      funil_de_clientes: z.boolean().optional().describe("true marca este funil como o de quem JÁ É CLIENTE."),
      adotar_funil_padrao: z
        .boolean()
        .optional()
        .describe(
          "Se NÃO existe funil com este nome: em vez de criar um funil novo, renomeia o funil padrão da organização (o «Pedidos» que nasce com ela) e troca as etapas dele. " +
            "Só funciona enquanto o funil padrão não tem negócio. Se o funil com este nome já existe, o campo é ignorado.",
        ),
      etapas: z.array(etapa).min(2).max(TETO_DE_ETAPAS).describe("As etapas, na ordem do quadro. Lista completa, com uma de ganho e uma de perda."),
      arquivar_etapas_fora_da_lista: z
        .boolean()
        .optional()
        .describe("true ARQUIVA as etapas do funil que não estão em `etapas`, desde que estejam sem negócio. Padrão: falso (nada é tirado)."),
      // Upstream v1.122 (#4780): o teto é o da tela (`MAX_CAMPOS_DO_NEGOCIO`, 100),
      // lido da constante para não envelhecer de novo. A cota do negócio quem
      // confere é `gravarConfiguracaoDoFunil`, a mesma gravação da tela.
      campos: z
        .array(campo)
        .max(MAX_CAMPOS_DO_NEGOCIO)
        .optional()
        .describe(
          "Campos personalizados deste funil: do negócio (o padrão) ou, só no funil padrão, do contato (`escopo`). " +
            "Marcar como do contato um campo de data que uma automação ligada usa no gatilho por data é recusado: troque o campo da regra ou desligue-a antes.",
        ),
      motivos_de_perda: z
        .array(
          z.union([
            z.string().min(1).max(80),
            z.object({ label: z.string().min(1).max(80), categoria: z.string().min(1).max(40).optional() }).strict(),
          ]),
        )
        .max(50)
        .optional()
        .describe('Os motivos de perda oferecidos ao fechar como perdido: texto, ou { "label": "Achou caro", "categoria": "Cliente" }.'),
      // Upstream v1.111 (#4437): as categorias de perda próprias do funil.
      categorias_de_perda: z
        .array(z.string().trim().min(1).max(MAX_CARACTERES_DA_CATEGORIA_DE_PERDA))
        .max(MAX_CATEGORIAS_DE_PERDA)
        .optional()
        .describe(
          'As categorias que agrupam os motivos de perda deste funil, na ordem da tela (ex.: ["Preço", "Risco", "Desistência"]). ' +
            "SUBSTITUI a lista do funil; sem o campo, nada muda. Sem nunca declarar, o funil usa as de fábrica (Cliente, Concorrência, Mérito, Nós, Ausência). " +
            "[] esconde todas. Tirar uma categoria não muda os motivos que já a usam: eles continuam agrupados nela. " +
            "Ponha o mesmo nome no `categoria` de cada motivo em `motivos_de_perda`.",
        ),
      motivos_de_ganho: z.array(z.string().min(1).max(80)).max(50).optional().describe("Os motivos de ganho oferecidos ao fechar como ganho."),
      motivo_de_ganho_obrigatorio: z.boolean().optional().describe("true exige o motivo ao fechar como ganho."),
      vocabulario: z
        .object({
          lead: z.string().min(1).max(40).optional(),
          deal: z.string().min(1).max(40).optional(),
          won: z.string().min(1).max(40).optional(),
          lost: z.string().min(1).max(40).optional(),
          compromisso: z.string().min(1).max(40).optional(),
          compromisso_plural: z.string().min(1).max(40).optional(),
          // FORK MIA (.109): a palavra do produto no negócio ("" = o padrão do sistema).
          produto: z.string().trim().max(40).optional(),
        })
        .strict()
        .optional()
        .describe(
          'Como este funil chama as coisas: { "lead": "Paciente", "deal": "Agendamento", "won": "Consulta marcada", "lost": "Não marcou", ' +
            '"compromisso": "Avaliação", "compromisso_plural": "Avaliações", "produto": "Tratamento" }. O compromisso é o que a agenda marca; o plural vira o título do painel pronto de agenda (e do link para o dono). ' +
            '"produto" é como o funil chama o que o negócio vende (o bloco de itens, a janela de ganho e o relatório); "" volta ao padrão "Produto ou serviço".',
        ),
      reabertura: z
        .enum(["mesmo_registro", "novo_negocio"])
        .optional()
        .describe("O que acontece quando um negócio encerrado volta: reabre o mesmo, ou nasce um negócio novo."),
      // Upstream v1.103 (#4076).
      reabrir_perdido_dias: z
        .number()
        .int()
        .min(0)
        .max(DIAS_MAXIMO_PARA_REABRIR)
        .optional()
        .describe(
          "Por quantos dias um negócio PERDIDO volta a ser o mesmo card quando o contato reaparece (em vez de nascer um negócio novo). 0 desliga, que é o padrão.",
        ),
      vitoria_e_receita: z.boolean().optional().describe("false para funil em que vencer NÃO é dinheiro entrando (ex.: funil de pré-venda)."),
      // FORK MIA (.109): as duas opções do produto no negócio.
      pedir_produto_no_ganho: z.boolean().optional().describe("true: Marcar como ganho só confirma com pelo menos um item do negócio (o padrão é não pedir)."),
      mostrar_valor_recorrente: z
        .boolean()
        .optional()
        .describe("false: esconde o valor recorrente, a duração e o Tipo de receita do funil, que conta como avulso nas metas (o padrão é mostrar)."),
    },
    exemplo: {
      organization_id: ORG_DE_EXEMPLO,
      nome: "Agendamentos",
      adotar_funil_padrao: true,
      etapas: [
        { nome: "Novo contato", passo: "new" },
        { nome: "Já respondi", passo: "contacted" },
        { nome: "Entendendo o caso", passo: "qualifying", probabilidade: 20 },
        { nome: "Quer agendar", passo: "qualified", probabilidade: 50, criterio: "Disse qual procedimento quer e pediu um horário." },
        { nome: "Escolhendo horário", passo: "negotiating", probabilidade: 80, prazo_esperado_horas: 48 },
        { nome: "Consulta marcada", passo: "won" },
        { nome: "Não vai marcar", passo: "lost" },
      ],
      campos: [{ key: "procedimento", label: "Procedimento de interesse", type: "text", ia_pode_ler: true }],
      motivos_de_perda: ["Achou caro", "Parou de responder"],
    },
    operacao: "implantar_configuracao",
    handler: async (ctx, args) => {
      const { c } = await alvo(ctx, args);
      const { organization_id: _org, ...pedido } = args;
      return garantirFunil(c, pedido as unknown as PedidoDeFunil);
    },
  },

  {
    name: "plataforma_garantir_cold_call",
    description:
      "Cria o FUNIL DE COLD CALL de um cliente (a fila de ligações da tela Cold Call, /app/cold-call) e troca o ROTEIRO que aparece na ligação. " +
      "O funil é um funil comum, com etapas FIXAS (Na fila, Não atendeu, Caixa postal, Follow-up, Reunião pedida, Ganho, Perdido) e os motivos de perda " +
      "que os resultados da ligação gravam: é por elas que a fila e os botões de resultado andam, então não se montam com plataforma_garantir_funil. " +
      "Cada empresa tem UM: pedir de novo responde `ja_estava` e não duplica. Nasce com o nome «Cold Call» (ou «Cold Call (ligações)», se o nome já está em uso). " +
      "ROTEIRO: o texto é da equipe do cliente, e a ferramenta grava SÓ o que vier em `roteiro`, nunca escreve nem sugere roteiro. Sem `roteiro`, o funil novo nasce " +
      "com o roteiro padrão do sistema (o mesmo da tela: neutro, com lacunas entre colchetes) e o funil que já existe fica com o que tem. Roteiro igual ao gravado " +
      "responde `ja_estava` e não escreve. Formato: \"# Abertura\" vira título; \"- [Sem tempo] Qual o melhor horário?\" vira fala com a marca entre colchetes; " +
      "[nome do lead], [seu nome] e [sua empresa] são preenchidos na hora da ligação. " +
      "MÓDULO: o Cold Call nasce desligado. Desligado na instalação, recusa (quem liga é o dono do servidor, em /admin/sistema); desligado só para a empresa, " +
      "recusa e aponta plataforma_definir_modulo_da_empresa. " +
      "LEITURA: o roteiro e o funil estão em `cold_call` de plataforma_ver_funis. " +
      "O QUE NÃO FAZ: não liga para ninguém, não envia nada a contato, não põe lead na fila (a fila sai dos negócios abertos do funil: importe ou crie negócios nele), " +
      "não apaga nem arquiva o funil e não registra resultado de ligação (isso é do dia a dia, na tela).",
    inputSchema: {
      organization_id: ORGANIZACAO,
      // A régua da rota (`roteiroSchema`, 1 a 10.000 caracteres), não uma cópia dela.
      roteiro: roteiroSchema.shape.roteiro
        .optional()
        .describe(
          "O roteiro da ligação, escrito pela equipe do cliente (até 10.000 caracteres). Linha com # é título; linha com - é fala, e [marca] no começo diz quando usar. " +
            "Sem isto, o roteiro não muda (e o funil novo nasce com o padrão do sistema).",
        ),
    },
    exemplo: {
      organization_id: ORG_DE_EXEMPLO,
      roteiro: "# Abertura\n- Olá, falo com alguém da [nome do lead]?\n- [Sem tempo] Sem problema. Qual o melhor horário para eu ligar de novo?",
    },
    operacao: "implantar_configuracao",
    handler: async (ctx, args) => {
      const { c, org } = await alvo(ctx, args);
      const r = await garantirColdCall(c, org, typeof args.roteiro === "string" ? { roteiro: args.roteiro } : {});
      return { empresa: org.display_name, ...r, onde: "/app/cold-call" };
    },
  },
];

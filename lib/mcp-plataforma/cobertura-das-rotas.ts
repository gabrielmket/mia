/**
 * FORK MIA (MIA-463, dívida 19) · A COBERTURA DAS ROTAS DE ESCRITA NO MCP DE PLATAFORMA.
 *
 * ── A regra que este mapa confere ────────────────────────────────────────
 *
 * "Toda função nova entra no MCP de plataforma na mesma versão"
 * (`docs/fork/mcp-de-implantacao.md`). Até aqui ela era conferida à mão, lendo
 * o CHANGELOG depois de cada fusão. Desde 29/11 foram seis tarefas achadas assim
 * (MIA-408, 410, 414, 419, 424, 442). Agora a CI confere:
 * `tests/unit/mcp-cobertura-das-rotas.test.ts` lista todo
 * `app/api/v1/**\/route.ts` que exporta `POST`, `PATCH`, `PUT` ou `DELETE` e
 * exige que cada um esteja num destes três lugares:
 *
 * 1. `PREFIXOS_DE_INFRAESTRUTURA`: o prefixo inteiro fica fora da regra, com o
 *    motivo (webhook, cron, página pública, o próprio MCP). O `webchat` é só o
 *    navegador do visitante: rota de admin do chat no site vai em
 *    `/api/v1/channels/webchat`, nunca em `/api/v1/webchat/*` (o prefixo a
 *    deixaria passar sem classe).
 * 2. `CLASSE_DA_ROTA`: a rota tem uma classe (ver `ClasseDaRota`).
 * 3. `AINDA_SEM_CLASSE`: as rotas que já existiam em 01/12/2026, congeladas. A
 *    lista SÓ DIMINUI (é a catraca): toda rota dela tem de estar em
 *    `CONGELADAS_NA_ORIGEM`, no teste, que nunca é editada.
 *
 * ── Rota nova reprovou. E agora? ─────────────────────────────────────────
 *
 * Dê uma classe em `CLASSE_DA_ROTA`, neste arquivo. NÃO ponha a rota em
 * `AINDA_SEM_CLASSE`: ela não aceita rota nova (o teste confere contra a
 * lista de origem, fechada), e abrir caminho para isso desfaz a regra. Se
 * ainda não dá para decidir, use `pendente` com o número da tarefa que vai
 * decidir.
 *
 * ── A chave ──────────────────────────────────────────────────────────────
 *
 * O caminho a partir de `app/api/v1/`, sem `/route.ts`, com os colchetes do
 * Next: `"settings/api-tokens/[id]/revoke"`. A classe vale para a rota toda
 * (todos os métodos de escrita dela).
 *
 * ── Por que este arquivo não importa a lista de ferramentas ──────────────
 *
 * O juiz (`julgarCoberturaDasRotas`) recebe os nomes das ferramentas como
 * argumento. Quem passa `FERRAMENTA_POR_NOME` de `./ferramentas` é o teste. Assim
 * o mapa não carrega o servidor do MCP inteiro, e o teste prova o juiz com uma
 * árvore inventada.
 */

/** Classe de uma rota de escrita diante da regra do MCP de plataforma. */
export type ClasseDaRota =
  /** Coberta por uma ou mais ferramentas; cada nome tem de existir em `FERRAMENTA_POR_NOME`. */
  | { classe: "ferramenta"; ferramentas: readonly string[] }
  /** Decidido que fica só na tela (ex.: ato de pessoa com MFA). O motivo é obrigatório. */
  | { classe: "fica_na_tela"; motivo: string }
  /** Credencial e acesso (conectar número, token, chave de IA, SMTP): a regra deixa de fora. */
  | { classe: "credencial"; motivo?: string }
  /** Operação do atendimento no dia a dia (mandar mensagem, mover card), não configuração. */
  | { classe: "dia_a_dia"; motivo?: string }
  /** Ainda sem decisão, com a tarefa que vai decidir. */
  | { classe: "pendente"; tarefa: string };

export type PrefixoDeInfraestrutura = { prefixo: string; motivo: string };

/**
 * Prefixos que saem da regra inteiros. Casam por segmento: `"cron"` pega
 * `cron/x`, não `cronograma`. Cada um precisa casar com ao menos uma rota de
 * hoje (o teste cobra), senão a lista apodrece.
 */
export const PREFIXOS_DE_INFRAESTRUTURA: readonly PrefixoDeInfraestrutura[] = [
  {
    prefixo: "cron",
    motivo: "chamado pelo agendador com o segredo do cron, não por pessoa nem por token",
  },
  {
    prefixo: "webhooks",
    motivo: "entrada de provedor (canal, pagamento, formulário), não é função do sistema",
  },
  { prefixo: "channels/official/webhook", motivo: "webhook da Meta para a conexão oficial" },
  {
    prefixo: "publico",
    motivo: "páginas públicas sem login (cadastro, cupom, CEP, CNPJ, raio-x do visitante)",
  },
  { prefixo: "mcp", motivo: "o próprio MCP (consentimento OAuth da conexão ao MCP da empresa)" },
  {
    prefixo: "webchat",
    motivo:
      "o navegador do visitante do chat no site (chave pública wck_ e token de visitante, sem login): entrada do canal, não é função do sistema",
  },
  // MIA-665: as duas rotas de máquina de system/*, cada uma pelo prefixo exato, para não abrir
  // system/update (o clique do dono, que fica na tela em CLASSE_DA_ROTA).
  {
    prefixo: "system/agent",
    motivo:
      "o agente do host, chamado com INTERNAL_CRON_SECRET ou INTERNAL_SECRET, como o cron: rota de máquina, não é função do sistema",
  },
  {
    prefixo: "system/relogio/tick",
    motivo:
      "o tique do relógio, chamado pelo cron externo com INTERNAL_SECRET (ou por um admin na sessão, para testar): rota de máquina, como o cron",
  },
];

/**
 * A classe de cada rota já decidida. Comece por aqui ao classificar: tire a rota
 * de `AINDA_SEM_CLASSE`, e só. Não há número para baixar.
 */
export const CLASSE_DA_ROTA: Readonly<Record<string, ClasseDaRota>> = {
  // MIA-692: estava em AINDA_SEM_CLASSE desde 01/12 com "pede decisão"; classe do pacote da MIA-687.
  "admin/ai-saldo": {
    classe: "fica_na_tela",
    motivo:
      "o lançamento (saldo lido na conta do provedor, recarga paga, cotação do dólar) vem de quem olhou a conta ou pagou, e o MCP não tem essa fonte; escrita de dono com MFA, como a irmã admin/modelo-de-ia (MIA-687)",
  },
  "admin/ai-saldo/[id]": {
    classe: "fica_na_tela",
    motivo:
      "apaga um lançamento do mesmo livro do saldo de IA: o par de admin/ai-saldo, escrita de dono com MFA (MIA-687)",
  },
  "admin/assistente/melhorias": {
    classe: "ferramenta",
    ferramentas: ["plataforma_anotar_melhoria_do_produto"],
  },
  // MIA-642: esperavam a MIA-402 (fechada em 02/12) em AINDA_SEM_CLASSE desde 01/12.
  "admin/cadastro-incorporado": {
    classe: "credencial",
    motivo:
      "amarra uma conta da Meta que chegou pelo cadastro incorporado a um cliente e cria o canal oficial (o PUT grava o link do login da Meta): conectar número",
  },
  "admin/cadastro-incorporado/numeros": {
    classe: "credencial",
    motivo: "pergunta à Meta os números da conta que chegou, só para escolher qual amarrar: conectar número",
  },
  "admin/carteira": {
    classe: "ferramenta",
    ferramentas: ["plataforma_lancar_credito", "plataforma_definir_preco"],
  },
  "admin/chamados/[id]": { classe: "ferramenta", ferramentas: ["plataforma_responder_chamado"] },
  // MIA-692: estava em AINDA_SEM_CLASSE desde 01/12 com "pede decisão"; classe do pacote da MIA-687.
  "admin/cobranca/comissao": {
    classe: "fica_na_tela",
    motivo:
      "a alíquota e o calendário do repasse valem para todo parceiro, e o MCP não manda dinheiro (docs/fork/mcp-de-implantacao.md, 'Cupons, parceiros e comissão'); como a irmã admin/planos-mia/[id]/setup, só no painel",
  },
  "admin/cobranca/conexao": {
    classe: "credencial",
    motivo: "a única escritora das credenciais do provedor de cobrança",
  },
  "admin/cobranca/planos": { classe: "ferramenta", ferramentas: ["plataforma_garantir_planos"] },
  "admin/cobranca/planos/[id]": {
    classe: "ferramenta",
    ferramentas: ["plataforma_garantir_planos"],
  },
  // MIA-692: estava em AINDA_SEM_CLASSE desde 01/12 com "pede decisão"; classe do pacote da MIA-687.
  "admin/cobranca/nota-fiscal": {
    classe: "fica_na_tela",
    motivo:
      "o serviço municipal e os impostos da nota que a Time emite: um valor errado sai em toda assinatura na rodada seguinte (docs/fork/pagamento-no-inicio.md, decisão 8; docs/fork/mcp-de-implantacao.md, 'O pagamento no início': o MCP não muda dados fiscais)",
  },
  "admin/cobranca/regua": {
    classe: "fica_na_tela",
    motivo:
      "quantos dias de atraso até suspender: é a régua da suspensão de todos os clientes, escrita de dono com MFA. O caso de um cliente já sai no MCP por plataforma_ajustar_cobranca (dar prazo, isentar)",
  },
  "admin/coexistencia": { classe: "ferramenta", ferramentas: ["plataforma_ligar_coexistencia"] },
  "admin/cupons": { classe: "ferramenta", ferramentas: ["plataforma_garantir_cupom"] },
  "admin/cupons/[id]": { classe: "ferramenta", ferramentas: ["plataforma_garantir_cupom"] },
  "admin/custo-da-meta": {
    classe: "ferramenta",
    ferramentas: ["plataforma_definir_precos_da_meta"],
  },
  "admin/empresas-do-cadastro/[id]/apagar": {
    classe: "fica_na_tela",
    motivo:
      "apagar um cadastro sem pagamento é da Time, na tela, com a verificação em duas etapas (docs/fork/mcp-de-implantacao.md, 'A área de cobrança')",
  },
  // MIA-692: estava em AINDA_SEM_CLASSE desde 01/12 com "pede decisão"; classe do pacote da MIA-687.
  "admin/fila-morta": {
    classe: "fica_na_tela",
    motivo:
      "devolver jobs à fila faz o agente responder agora mensagens de horas atrás, em várias empresas, e o cabeçalho da rota diz que isso é errado se uma pessoa já atendeu; o MCP de plataforma não envia mensagem (docs/fork/mcp-de-implantacao.md, seção 4)",
  },
  // MIA-665: estava em AINDA_SEM_CLASSE desde 01/12 com "pede decisão", mas a regra já estava escrita.
  "admin/impersonate/end": {
    classe: "credencial",
    motivo:
      "encerra o acompanhamento da conta de um cliente por uma pessoa da Time: o par de admin/tenants/[id]/impersonate. Acesso à conta é credencial, e o MCP tem token próprio",
  },
  // MIA-546: a baixa de incidente (a leitura dos sem baixa está em plataforma_ver_saude).
  "admin/incidents/[id]/resolve": { classe: "ferramenta", ferramentas: ["plataforma_resolver_incidente"] },
  "admin/modelo-de-ia": {
    classe: "fica_na_tela",
    motivo:
      "trocar o modelo padrão da plataforma é ato de pessoa com MFA, sem ferramenta de troca (docs/fork/ia-da-plataforma.md, seção 6)",
  },
  "admin/modulos": { classe: "ferramenta", ferramentas: ["plataforma_liberar_modulo"] },
  // MIA-692: estava em AINDA_SEM_CLASSE desde 01/12 com "pede decisão"; classe do pacote da MIA-687.
  "admin/numero-de-avisos": {
    classe: "fica_na_tela",
    motivo:
      "escolhe o número que avisa todos os clientes, na mesma tela e lista das irmãs admin/numero-de-avisos/grupo e .../report, que já ficam na tela (docs/fork/mcp-de-implantacao.md, seção 4)",
  },
  "admin/numero-de-avisos/conectar": {
    classe: "credencial",
    motivo: "pareia o número de avisos da plataforma",
  },
  "admin/numero-de-avisos/grupo": {
    classe: "fica_na_tela",
    motivo:
      "o grupo é escolhido de uma lista, e um id errado manda nome e resumo de lead para o lugar errado (docs/fork/mcp-de-implantacao.md, seção 4)",
  },
  // MIA-692: estava em AINDA_SEM_CLASSE desde 01/12 com "pede decisão"; classe do pacote da MIA-687.
  "admin/numero-de-avisos/origem": {
    classe: "fica_na_tela",
    motivo:
      "por qual número sai o aviso de um cliente: a terceira metade do par número+grupo (cabeçalho da rota), mesmo gesto e mesma tela de admin/numero-de-avisos/grupo",
  },
  // MIA-562: a irmã do `grupo`, pelo mesmo motivo (o mesmo número, a mesma lista, a mesma tela).
  "admin/numero-de-avisos/report": {
    classe: "fica_na_tela",
    motivo:
      "o grupo INTERNO é escolhido da mesma lista do número de avisos, e um id errado manda saldo de IA, número caído de cliente e resumo do dia da plataforma para o lugar errado (docs/fork/mcp-de-implantacao.md, seção 4)",
  },
  "admin/paginas-da-meta": {
    classe: "fica_na_tela",
    motivo:
      "quem define o dono de cada Página e a conexão emprestada é o dono da plataforma, no painel (docs/fork/leads-da-meta.md)",
  },
  "admin/parceiros": { classe: "ferramenta", ferramentas: ["plataforma_garantir_parceiro"] },
  "admin/parceiros/[id]": { classe: "ferramenta", ferramentas: ["plataforma_garantir_parceiro"] },
  "admin/parceiros/[id]/anonimizar": {
    classe: "fica_na_tela",
    motivo:
      "o MCP não anonimiza parceiro (docs/fork/mcp-de-implantacao.md, 'Cupons, parceiros e comissão')",
  },
  "admin/planos-mia/[id]": { classe: "ferramenta", ferramentas: ["plataforma_garantir_planos"] },
  "admin/planos-mia/[id]/setup": {
    classe: "fica_na_tela",
    motivo:
      "o preço do setup é só do painel, o MCP não mexe nele (docs/fork/mcp-de-implantacao.md, 'O rastro de cada mudança de plano')",
  },
  // MIA-692: estava em AINDA_SEM_CLASSE desde 01/12 com "pede decisão"; classe do pacote da MIA-687.
  "admin/platform-admins": {
    classe: "credencial",
    motivo:
      "quem é admin da plataforma é acesso; e a rota nem escreve: POST, PATCH e DELETE respondem 405 (T-04, só por SQL, no fim da rota)",
  },
  "admin/raio-x": { classe: "ferramenta", ferramentas: ["plataforma_criar_raio_x"] },
  // MIA-546: a empresa da MIA e o teto de custo, depois de criado (o GET é o plataforma_ver_raio_x).
  "admin/raio-x/[id]": { classe: "ferramenta", ferramentas: ["plataforma_ajustar_raio_x"] },
  "admin/raio-x/[id]/desconectar": {
    classe: "credencial",
    motivo:
      "derrubar a conexão do aparelho do dono agora (logout e sessão apagada no leitor): o par de conectar (como channel-sessions/[id])",
  },
  "admin/raio-x/[id]/encerrar": {
    classe: "ferramenta",
    ferramentas: ["plataforma_encerrar_raio_x"],
  },
  "admin/raio-x/[id]/ler-de-novo": {
    classe: "ferramenta",
    ferramentas: ["plataforma_reler_raio_x"],
  },
  "admin/raio-x/[id]/link-de-conexao": {
    classe: "credencial",
    motivo:
      "o link para o dono conectar o número ao raio-X: o código troca e o anterior deixa de valer (conectar número, como channel-sessions/[id]/pairing-code)",
  },
  "admin/raio-x/[id]/link-do-dono": {
    classe: "ferramenta",
    ferramentas: ["plataforma_publicar_raio_x"],
  },
  "admin/raio-x/[id]/relatorio": {
    classe: "ferramenta",
    ferramentas: ["plataforma_publicar_raio_x"],
  },
  "admin/raio-x/precos": { classe: "ferramenta", ferramentas: ["plataforma_precos_do_raio_x"] },
  "admin/repasses/[id]/anexo": {
    classe: "fica_na_tela",
    motivo:
      "a nota ou o recibo do repasse só se anexa pela tela, com o arquivo (docs/fork/mcp-de-implantacao.md, 'Cupons, parceiros e comissão')",
  },
  "admin/repasses/[id]/pago": {
    classe: "ferramenta",
    ferramentas: ["plataforma_marcar_repasse_pago"],
  },
  // MIA-692: estava em AINDA_SEM_CLASSE desde 01/12 com "pede decisão"; classe do pacote da MIA-687.
  "admin/repasses/extratos": {
    classe: "fica_na_tela",
    motivo:
      "reenvia por e-mail o extrato a todos os parceiros do mês: mensagem para fora, que o fechamento já manda sozinho; como a irmã admin/repasses/[id]/anexo, na tela",
  },
  "admin/tenants": { classe: "ferramenta", ferramentas: ["plataforma_criar_cliente"] },
  "admin/tenants/[id]": { classe: "ferramenta", ferramentas: ["plataforma_configurar_empresa"] },
  // MIA-692: estava em AINDA_SEM_CLASSE desde 01/12 com "pede decisão"; classe do pacote da MIA-687.
  "admin/tenants/[id]/agencia": {
    classe: "fica_na_tela",
    motivo:
      "dá a uma organização o poder de criar e abrir outras: acesso, ato de pessoa da Time com MFA. O módulo agencias está desligado",
  },
  "admin/tenants/[id]/assinatura": {
    classe: "ferramenta",
    ferramentas: ["plataforma_atribuir_plano", "plataforma_ajustar_cobranca"],
  },
  "admin/tenants/[id]/assinatura/checkout": {
    classe: "ferramenta",
    ferramentas: ["plataforma_gerar_link_de_pagamento"],
  },
  "admin/tenants/[id]/assinatura/prazo": {
    classe: "ferramenta",
    ferramentas: ["plataforma_ajustar_cobranca"],
  },
  "admin/tenants/[id]/cupom-e-parceiro": {
    classe: "fica_na_tela",
    motivo:
      "pôr ou trocar o cupom ou o parceiro de um cliente é na ficha da empresa, com a verificação em duas etapas (docs/fork/mcp-de-implantacao.md, 'Cupons, parceiros e comissão')",
  },
  "admin/tenants/[id]/delete": {
    classe: "fica_na_tela",
    motivo:
      "excluir organização ficou fora do MCP por decisão na fusão da .76 (docs/fork/mcp-de-implantacao.md, seção 3, 'O que chegou do upstream 1.85')",
  },
  // MIA-692: estava em AINDA_SEM_CLASSE desde 01/12 com "pede decisão"; classe do pacote da MIA-687.
  "admin/tenants/[id]/suspend": {
    classe: "fica_na_tela",
    motivo:
      "suspensão administrativa: numa transação, derruba os jobs pendentes e as mensagens na fila do cliente. Ato de pessoa da Time com MFA, como a irmã admin/tenants/[id]/delete, fora do MCP desde a .76",
  },
  "admin/tenants/[id]/reactivate": {
    classe: "fica_na_tela",
    motivo:
      "o par de admin/tenants/[id]/suspend. A suspensão por cobrança não sai por aqui (409) e já tem saída no MCP por plataforma_ajustar_cobranca",
  },
  // MIA-665: estava em AINDA_SEM_CLASSE desde 01/12 com "pede decisão", mas a regra já estava escrita.
  "admin/tenants/[id]/impersonate": {
    classe: "credencial",
    motivo:
      "o acompanhamento é acesso à conta do cliente por uma pessoa da Time, com a verificação em duas etapas (mfa_required); o MCP tem token próprio e não entra na conta de ninguém",
  },
  "admin/tenants/[id]/members/[userId]/email": {
    classe: "fica_na_tela",
    motivo:
      "trocar o e-mail de login de alguém ficou fora do MCP por decisão na fusão da .76 (docs/fork/mcp-de-implantacao.md, seção 3, 'O que chegou do upstream 1.85')",
  },
  // A nossa agenda do Outlook mudou de `agenda/microsoft` para `agenda-mia/microsoft`
  // na fusão v1.127 a v1.129 (MIA-391), porque o upstream passou a usar o caminho
  // antigo para a dele. As três rotas eram congeladas no caminho antigo; no novo
  // ganham classe, porque a catraca (MIA-601) não deixa rota entrar em AINDA_SEM_CLASSE.
  // Nesta faixa, `agenda/microsoft/calendarios` e `agenda/microsoft/desconectar`
  // (abaixo) são da agenda do upstream, que só lê o ocupado; `agenda/microsoft/notificacoes`
  // segue nossa, porque as assinaturas vivas da Graph apontam para lá.
  "agenda-mia/microsoft/calendarios": {
    classe: "fica_na_tela",
    motivo:
      "a pessoa escolhe quais agendas da própria conta do Outlook bloqueiam horário: a lista só existe pelo token OAuth dela, que o MCP de plataforma não tem",
  },
  "agenda-mia/microsoft/calendarios/atualizar": {
    classe: "credencial",
    motivo: "relê na Microsoft a lista de agendas pelo token OAuth da própria pessoa",
  },
  "agenda-mia/microsoft/desconectar": {
    classe: "credencial",
    motivo:
      "desliga o Outlook da pessoa (tokens apagados, assinaturas canceladas): o par de conectar, como channel-sessions/[id]",
  },
  // MIA-607: as rotas da Agenda, que estavam em AINDA_SEM_CLASSE desde 01/12.
  "agenda/agendamentos": { classe: "dia_a_dia", motivo: "marcar, remarcar e cancelar um horário" },
  "agenda/agendamentos/[id]/google/meet/deliver": { classe: "dia_a_dia", motivo: "a sincronia de UM compromisso com a agenda do Google ou do Outlook da pessoa responsável (decidir o conflito, tentar de novo, entregar o link da reunião): operação sobre um horário marcado, decidida por quem o atende" },
  "agenda/agendamentos/[id]/google/meet/resend": { classe: "dia_a_dia", motivo: "a sincronia de UM compromisso com a agenda do Google ou do Outlook da pessoa responsável (decidir o conflito, tentar de novo, entregar o link da reunião): operação sobre um horário marcado, decidida por quem o atende" },
  "agenda/agendamentos/[id]/google/meet/retry": { classe: "dia_a_dia", motivo: "a sincronia de UM compromisso com a agenda do Google ou do Outlook da pessoa responsável (decidir o conflito, tentar de novo, entregar o link da reunião): operação sobre um horário marcado, decidida por quem o atende" },
  "agenda/agendamentos/[id]/google/resolver": { classe: "dia_a_dia", motivo: "a sincronia de UM compromisso com a agenda do Google ou do Outlook da pessoa responsável (decidir o conflito, tentar de novo, entregar o link da reunião): operação sobre um horário marcado, decidida por quem o atende" },
  "agenda/agendamentos/[id]/google/retry": { classe: "dia_a_dia", motivo: "a sincronia de UM compromisso com a agenda do Google ou do Outlook da pessoa responsável (decidir o conflito, tentar de novo, entregar o link da reunião): operação sobre um horário marcado, decidida por quem o atende" },
  "agenda/agendamentos/[id]/microsoft/resolver": { classe: "dia_a_dia", motivo: "a sincronia de UM compromisso com a agenda do Google ou do Outlook da pessoa responsável (decidir o conflito, tentar de novo, entregar o link da reunião): operação sobre um horário marcado, decidida por quem o atende" },
  // O PUT do aviso de agendamento no WhatsApp (MIA-469).
  "agenda/aviso": { classe: "ferramenta", ferramentas: ["plataforma_configurar_avisos_da_equipe"] },
  "agenda/aviso/teste": {
    classe: "fica_na_tela",
    motivo:
      "o teste manda WhatsApp de verdade ao destino do aviso, e o MCP de plataforma não envia mensagem (docs/fork/mcp-de-implantacao.md, seção 4)",
  },
  "agenda/configuracao": {
    classe: "fica_na_tela",
    motivo: "a gravação exige sessão com MFA (fn_agenda_settings)",
  },
  "agenda/enderecos": { classe: "ferramenta", ferramentas: ["plataforma_garantir_enderecos_da_agenda"] },
  "agenda/excecoes": { classe: "ferramenta", ferramentas: ["plataforma_garantir_dias_fora_da_rotina"] },
  "agenda/google/calendarios": {
    classe: "credencial",
    motivo: "os calendários da conta Google de cada pessoa: a conta é dela, e o login também",
  },
  "agenda/google/calendarios/atualizar": {
    classe: "credencial",
    motivo: "relê os calendários da conta Google conectada pela própria pessoa",
  },
  "agenda/google/desconectar": { classe: "credencial", motivo: "desconecta a conta Google da pessoa" },
  // O PATCH liga a lista e escolhe os prazos (a ferramenta). O POST inscreve um contato com o aceite dele: dia a dia, na tela.
  "agenda/lista-de-espera": { classe: "ferramenta", ferramentas: ["plataforma_configurar_lista_de_espera"] },
  "agenda/lista-de-espera/[id]": {
    classe: "dia_a_dia",
    motivo: "registrar a resposta de uma pessoa à oferta da vaga (aceitar, recusar, sair da fila)",
  },
  "agenda/microsoft/calendarios": {
    classe: "credencial",
    motivo: "os calendários da conta Microsoft de cada pessoa: a conta é dela, e o login também",
  },
  "agenda/microsoft/desconectar": { classe: "credencial", motivo: "desconecta a conta Microsoft da pessoa" },
  "agenda/microsoft/notificacoes": {
    classe: "credencial",
    motivo:
      "a entrada das notificações da Microsoft (Graph) da conta conectada, provada pelo segredo de cada assinatura: parte da conexão, não é função do sistema",
  },
  "agenda/servicos": {
    classe: "fica_na_tela",
    motivo:
      "a programação do serviço (profissionais, capacidade, recursos, lugares) e a ativação: a porta do banco confere gerente MEMBRO ou token da própria empresa, e o lugar com capacidade é o módulo reservas_de_lugar, desligado. O MCP cria o tipo como serviço em rascunho (docs/fork/mcp-de-implantacao.md, MIA-18)",
  },
  "agenda/servicos/atualizar": {
    classe: "fica_na_tela",
    motivo: "relê as fontes de disponibilidade (agendas Google conectadas por pessoa) de um serviço configurado na tela",
  },
  "agenda/tipos": { classe: "ferramenta", ferramentas: ["plataforma_garantir_tipos_de_agendamento"] },
  "agenda/tipos/reativar": {
    classe: "fica_na_tela",
    motivo:
      "desativar e reativar um tipo têm rota e trilha próprias na tela: reativar volta a oferecer horário ao cliente final, e a implantação cria e ajusta, não desfaz (lib/implantacao/agenda.ts)",
  },
  // MIA-692: estava em AINDA_SEM_CLASSE desde 01/12 com "pede decisão"; classe do pacote da MIA-687.
  "agencia/clientes": {
    classe: "fica_na_tela",
    motivo:
      "é a agência (cliente nosso), pela sessão dela, criando o cliente dela; a Time cria cliente por plataforma_criar_cliente (irmã admin/tenants)",
  },
  "agencia/clientes/[id]/abrir": {
    classe: "credencial",
    motivo:
      "a agência entra na conta do cliente dela: acesso à conta, como admin/tenants/[id]/impersonate (MIA-665)",
  },
  "agencia/sessao/encerrar": {
    classe: "credencial",
    motivo:
      "encerra a entrada da agência na conta do cliente: o par de agencia/clientes/[id]/abrir, como admin/impersonate/end (MIA-665)",
  },
  "ai/agents": { classe: "ferramenta", ferramentas: ["plataforma_garantir_agente"] },
  "ai/agents/[id]": { classe: "ferramenta", ferramentas: ["plataforma_garantir_agente"] },
  // MIA-546: duplicar é o `copiar_de` do garantir, pelo nome de destino.
  "ai/agents/[id]/duplicate": { classe: "ferramenta", ferramentas: ["plataforma_garantir_agente"] },
  "ai/agents/[id]/pause": { classe: "ferramenta", ferramentas: ["plataforma_pausar_agente"] },
  // MIA-602: aplicar proposta do aprendizado publica versão nova; a rota diz "o clique É o gate humano".
  "ai/agents/[id]/proposals/[pid]/apply": {
    classe: "fica_na_tela",
    motivo:
      "aplicar uma proposta do aprendizado publica versão nova do agente e a rota a declara o gate humano; a proposta só nasce de conversas reais, depois da implantação",
  },
  "ai/agents/[id]/publish": { classe: "ferramenta", ferramentas: ["plataforma_publicar_agente"] },
  "ai/agents/[id]/reconcile": {
    classe: "fica_na_tela",
    motivo:
      "conserto do agente legado (anterior às versões) que nunca foi ao ar; o agente da implantação nasce com versão (plataforma_garantir_agente e plataforma_publicar_agente)",
  },
  "ai/agents/[id]/versions": { classe: "ferramenta", ferramentas: ["plataforma_garantir_agente"] },
  "ai/agents/[id]/versions/[vid]": {
    classe: "ferramenta",
    ferramentas: ["plataforma_garantir_agente"],
  },
  // MIA-602: o Testar da tela, pela mesma `testarVersaoDoAgente`.
  "ai/agents/[id]/versions/[vid]/test": { classe: "ferramenta", ferramentas: ["plataforma_testar_agente"] },
  "ai/budget": { classe: "ferramenta", ferramentas: ["plataforma_definir_teto_de_ia"] },
  "ai/cases/[id]/chat": { classe: "dia_a_dia", motivo: "conversa com a IA sobre um caso aberto" },
  "ai/cases/[id]/close": { classe: "dia_a_dia", motivo: "fechar um caso" },
  "ai/cases/[id]/reply": { classe: "dia_a_dia", motivo: "responder ao cliente de um caso" },
  "ai/cases/alerta": {
    classe: "ferramenta",
    ferramentas: ["plataforma_configurar_avisos_da_equipe"],
  },
  "ai/cases/alerta/teste": {
    classe: "fica_na_tela",
    motivo:
      "o aviso de teste manda WhatsApp, e o MCP de plataforma não envia mensagem (docs/fork/mcp-de-implantacao.md, seção 4)",
  },
  "ai/credentials": { classe: "credencial", motivo: "cadastra chave de IA" },
  "ai/credentials/[id]": { classe: "credencial", motivo: "troca ou remove chave de IA" },
  "ai/credentials/[id]/revalidate": { classe: "credencial", motivo: "revalida chave de IA" },
  "ai/credentials/test": { classe: "credencial", motivo: "testa chave de IA" },
  "ai/followup-flows": { classe: "ferramenta", ferramentas: ["plataforma_garantir_followup"] },
  "ai/followup-flows/[id]": { classe: "ferramenta", ferramentas: ["plataforma_garantir_followup"] },
  "ai/followup-flows/[id]/disable": {
    classe: "ferramenta",
    ferramentas: ["plataforma_publicar_followup"],
  },
  "ai/followup-flows/[id]/duplicate": {
    classe: "ferramenta",
    ferramentas: ["plataforma_copiar_followup"],
  },
  "ai/followup-flows/[id]/publish": {
    classe: "ferramenta",
    ferramentas: ["plataforma_publicar_followup"],
  },
  "ai/followup-flows/[id]/rollback": {
    classe: "fica_na_tela",
    motivo:
      "voltar um fluxo a uma versão anterior é conserto depois do uso, escolhendo no histórico da tela; na implantação o fluxo é refeito por plataforma_garantir_followup e publicado por plataforma_publicar_followup",
  },
  "ai/followup-flows/from-model": {
    classe: "ferramenta",
    ferramentas: ["plataforma_garantir_followup"],
  },
  "ai/followup-flows/import": { classe: "ferramenta", ferramentas: ["plataforma_copiar_followup"] },
  "ai/followups/enrollments": { classe: "dia_a_dia", motivo: "inscrever um negócio num follow-up" },
  "ai/followups/enrollments/[id]/cancel": { classe: "dia_a_dia", motivo: "cancelar uma inscrição" },
  "ai/followups/enrollments/[id]/pause": { classe: "dia_a_dia", motivo: "pausar uma inscrição" },
  "ai/followups/enrollments/[id]/resume": { classe: "dia_a_dia", motivo: "retomar uma inscrição" },
  "ai/followups/enrollments/[id]/skip": {
    classe: "dia_a_dia",
    motivo: "pular um passo de uma inscrição",
  },
  "ai/followups/enrollments/[id]/snooze": { classe: "dia_a_dia", motivo: "adiar uma inscrição" },
  "ai/followups/promises/[id]/cancel": {
    classe: "dia_a_dia",
    motivo: "cancelar o retorno prometido a um cliente",
  },
  "ai/guardrail-layers": { classe: "ferramenta", ferramentas: ["plataforma_garantir_agente"] },
  "ai/inbox/[id]": {
    classe: "dia_a_dia",
    motivo: "marcar um aviso do agente como visto ou resolvido",
  },
  "ai/inbox/resolve-all": { classe: "dia_a_dia", motivo: "resolver os avisos abertos do agente" },
  "ai/jev": {
    classe: "fica_na_tela",
    motivo:
      "as tarefas do Jev dependem da chave dele e do aceite de mandar a conversa a um fornecedor de fora: atos de pessoa (docs/fork/mcp-de-implantacao.md, seção 4)",
  },
  "ai/knowledge/busca": {
    classe: "dia_a_dia",
    motivo:
      "o operador pergunta ao acervo no atendimento e a pergunta vira métrica (knowledge_searches); na implantação a base é conferida pelo teste do agente (plataforma_testar_agente), que faz a mesma busca",
  },
  "ai/knowledge/provedor": {
    classe: "fica_na_tela",
    motivo:
      "escolher a família da base (OpenAI ou Google) é escolher a IA (MIA-262): só passa quem escolhe IA, exige a chave da família cadastrada e refaz a base inteira",
  },
  "ai/knowledge/sources": {
    classe: "ferramenta",
    ferramentas: ["plataforma_garantir_conhecimento"],
  },
  "ai/knowledge/sources/[id]": {
    classe: "ferramenta",
    ferramentas: ["plataforma_garantir_conhecimento"],
  },
  // MIA-536: trocar o texto colado é o "garantir" do documento que já existe; reindexar tem ferramenta própria.
  "ai/knowledge/sources/[id]/texto": {
    classe: "ferramenta",
    ferramentas: ["plataforma_garantir_conhecimento"],
  },
  "ai/knowledge/sources/[id]/reindex": {
    classe: "ferramenta",
    ferramentas: ["plataforma_reindexar_conhecimento"],
  },
  "ai/knowledge/reindex-all": {
    classe: "ferramenta",
    ferramentas: ["plataforma_reindexar_conhecimento"],
  },
  "ai/knowledge/sources/upload": {
    classe: "ferramenta",
    ferramentas: ["plataforma_importar_conhecimento"],
  },
  "ai/mapas": { classe: "credencial", motivo: "grava ou remove a chave de mapas" },
  "ai/mapas/testar": { classe: "credencial", motivo: "testa a chave de mapas" },
  "ai/memory": { classe: "ferramenta", ferramentas: ["plataforma_gravar_memoria"] },
  "ai/memory/entries": { classe: "ferramenta", ferramentas: ["plataforma_gravar_memoria"] },
  // MIA-546: arquivar, reativar e a validade de uma anotação (`ajustar_anotacoes`).
  "ai/memory/entries/[id]": { classe: "ferramenta", ferramentas: ["plataforma_gravar_memoria"] },
  "ai/pacing": { classe: "ferramenta", ferramentas: ["plataforma_configurar_canal"] },
  "ai/pacing/teto-de-respostas": {
    classe: "ferramenta",
    ferramentas: ["plataforma_configurar_respostas_da_ia", "plataforma_ver_respostas_da_ia"],
  },
  "ai/providers": {
    classe: "fica_na_tela",
    motivo:
      "trocar provedor e modelo é ato de pessoa com MFA, sem ferramenta de troca (docs/fork/ia-da-plataforma.md, seção 6)",
  },
  "ai/replies/[id]": {
    classe: "dia_a_dia",
    motivo: "aprovar ou recusar a resposta sugerida numa conversa",
  },
  "ai/routers": { classe: "ferramenta", ferramentas: ["plataforma_garantir_roteador"] },
  "ai/routers/[id]": {
    classe: "ferramenta",
    ferramentas: ["plataforma_garantir_roteador", "plataforma_ligar_roteador"],
  },
  "ai/routers/[id]/members": {
    classe: "ferramenta",
    ferramentas: ["plataforma_garantir_roteador"],
  },
  "ai/routers/[id]/test": {
    classe: "fica_na_tela",
    motivo:
      "o teste chama o classificador com a mensagem digitada na tela (docs/fork/mcp-de-implantacao.md, seção 4)",
  },
  "ai/routing-results/[id]": {
    classe: "dia_a_dia",
    motivo: "revisar uma decisão do roteador numa conversa",
  },
  "ai/skills/[name]": { classe: "ferramenta", ferramentas: ["plataforma_garantir_agente"] },
  "ai/skills/[name]/install": { classe: "ferramenta", ferramentas: ["plataforma_instalar_skill"] },
  "ai/skills/[name]/restore": {
    classe: "fica_na_tela",
    motivo:
      "voltar uma skill a uma versão anterior é conserto depois do uso, escolhendo no histórico da tela Skills; a skill instalada pela implantação nasce na versão do catálogo",
  },
  "ai/skills/import": {
    classe: "fica_na_tela",
    motivo:
      "o pacote da skill própria é um arquivo .zip enviado por formulário, que não cabe no JSON de uma chamada de ferramenta (o motivo do broadcasts/midia, MIA-552)",
  },
  "ai/style-adjustments": {
    classe: "ferramenta",
    ferramentas: ["plataforma_configurar_respostas_da_ia", "plataforma_ver_respostas_da_ia"],
  },
  "ai/voz": {
    classe: "ferramenta",
    ferramentas: ["plataforma_configurar_respostas_da_ia", "plataforma_ver_respostas_da_ia"],
  },
  "ai/voz/preview": {
    classe: "fica_na_tela",
    motivo:
      "a prévia é um áudio para uma pessoa ouvir antes de escolher a voz, e cada uma é síntese paga; o MCP não ouve (grava o voice_id escolhido em plataforma_configurar_respostas_da_ia)",
  },
  "assistente/chamados": {
    classe: "dia_a_dia",
    motivo:
      "a pessoa abre um chamado à Time pelo assistente; o MCP fica do outro lado (plataforma_responder_chamado)",
  },
  "assistente/chat": { classe: "dia_a_dia", motivo: "a pessoa pergunta ao assistente da MIA" },
  "assistente/empresa": {
    classe: "ferramenta",
    ferramentas: [
      "plataforma_configurar_assistente",
      "plataforma_garantir_conhecimento_do_assistente",
    ],
  },
  "assistente/o-que-falta": {
    classe: "fica_na_tela",
    motivo:
      "o retrato é guardado a cada rodada do 'o que falta' de quem administra, na tela; a leitura do MCP não grava nada, nem retrato (docs/fork/assistente.md, seção 9; docs/fork/mcp-de-implantacao.md, seção .91)",
  },
  "assistente/pedir": {
    classe: "dia_a_dia",
    motivo: "o 'Pedir à pessoa': quem não pode pede a quem pode, como aviso na Central",
  },
  "assistente/preferencias": {
    classe: "fica_na_tela",
    motivo:
      "o resumo da manhã: cada pessoa liga o seu; o MCP só diz se nasce ligado (docs/fork/assistente.md, seção 6; docs/fork/mcp-de-implantacao.md, plataforma_configurar_assistente)",
  },
  "assistente/propostas/[id]": {
    classe: "ferramenta",
    ferramentas: ["plataforma_decidir_proposta_do_assistente"],
  },
  "assistente/propostas/[id]/ajustar": {
    classe: "fica_na_tela",
    motivo:
      "ajustar prepara a proposta de novo, e o MCP não propõe: propor é do assistente, na conversa de quem administra ou gere (docs/fork/mcp-de-implantacao.md, seção .91)",
  },
  "assistente/propostas/[id]/desfazer": {
    classe: "ferramenta",
    ferramentas: ["plataforma_desfazer_proposta_do_assistente"],
  },
  "assistente/propostas/[id]/pedir": {
    classe: "fica_na_tela",
    motivo:
      "mandar o cartão pronto a quem aprova é parte de propor, e o MCP não propõe (docs/fork/mcp-de-implantacao.md, seção .91; docs/fork/assistente.md, seção 12)",
  },
  "assistente/trilhas": {
    classe: "dia_a_dia",
    motivo: "o progresso da própria pessoa numa trilha do 'Me mostra como'",
  },
  "attendants/availability/[user_id]": {
    classe: "ferramenta",
    ferramentas: ["plataforma_definir_jornada"],
  },
  "attendants/presence": {
    classe: "dia_a_dia",
    motivo: "o sinal de presença do atendente com a tela aberta",
  },
  // MIA-535: os setores de atendimento e quem é de cada um.
  "attendants/sector/[user_id]": { classe: "ferramenta", ferramentas: ["plataforma_garantir_setores"] },
  "attendants/sectors": { classe: "ferramenta", ferramentas: ["plataforma_garantir_setores"] },
  "attendants/sectors/[id]": { classe: "ferramenta", ferramentas: ["plataforma_garantir_setores"] },
  "automation-rules": { classe: "ferramenta", ferramentas: ["plataforma_garantir_automacao"] },
  "automation-rules/[id]": {
    classe: "ferramenta",
    ferramentas: ["plataforma_garantir_automacao", "plataforma_ligar_automacao"],
  },
  // MIA-665: estavam em AINDA_SEM_CLASSE desde 01/12 com "pede decisão", mas a regra já estava escrita.
  "automation-rules/runs/[runId]/disparar": {
    classe: "dia_a_dia",
    motivo:
      "o botão do aviso na Central solta as ações que a automação segurou no modo assistido: operação do atendimento, não configuração. A regra é plataforma_garantir_automacao",
  },
  "automation-rules/runs/[runId]/resend": {
    classe: "dia_a_dia",
    motivo:
      "repete o webhook de um run de automação que falhou: operação do atendimento, não configuração. A regra é plataforma_garantir_automacao",
  },
  avisos: {
    classe: "dia_a_dia",
    motivo:
      "o administrador publica um aviso à equipe, que sai na hora como push nos aparelhos dela",
  },
  // MIA-552: o Broadcast pelo número oficial em RASCUNHO (POST, PATCH e DELETE; a rota de edição já só
  // aceita rascunho). Disparar e agendar (`broadcasts/[id]/disparar`) são dia a dia desde a MIA-665;
  // a mídia (`broadcasts/midia`) fica na tela desde a MIA-616.
  broadcasts: {
    classe: "ferramenta",
    ferramentas: ["plataforma_garantir_broadcasts_oficiais", "plataforma_ver_configuracao"],
  },
  "broadcasts/[id]": {
    classe: "ferramenta",
    ferramentas: ["plataforma_garantir_broadcasts_oficiais"],
  },
  // MIA-665: estava em AINDA_SEM_CLASSE desde 01/12 com "pede decisão", mas a regra já estava escrita.
  "broadcasts/[id]/disparar": {
    classe: "dia_a_dia",
    motivo:
      "disparar e agendar o Broadcast gastam o crédito e falam com contatos: são de uma pessoa da empresa, na tela. O MCP monta o rascunho e nunca dispara nem cobra (docs/fork/mcp-de-implantacao.md, MIA-552). A irmã campaigns/[id]/[acao] já é dia a dia",
  },
  // MIA-616: estava em AINDA_SEM_CLASSE desde 01/12.
  "broadcasts/midia": {
    classe: "fica_na_tela",
    motivo:
      "arquivo binário de até 16 MB que sobe para a Meta e volta como media_id: não cabe no JSON de uma chamada do MCP (MIA-552). O rascunho do Broadcast é plataforma_garantir_broadcasts_oficiais",
  },
  // MIA-616: as cadências de e-mail esperam a decisão da MIA-20 (encostam no e-mail marketing e na
  // marca travada). MIA-692: `cadencias/[id]` (editar e apagar) tem a mesma espera, e
  // `cadencias/[id]/inscricoes` (pôr um negócio) é dia a dia, como a irmã que tira.
  cadencias: { classe: "pendente", tarefa: "MIA-20" },
  "cadencias/[id]": { classe: "pendente", tarefa: "MIA-20" },
  "cadencias/configuracao": { classe: "pendente", tarefa: "MIA-20" },
  "cadencias/[id]/inscricoes": {
    classe: "dia_a_dia",
    motivo:
      "pôr um negócio na cadência é o vendedor decidindo que este lead entra (cabeçalho da rota, papel agent); a irmã cadencias/[id]/inscricoes/[inscricaoId] (tirar) já é dia a dia",
  },
  "cadencias/[id]/inscricoes/[inscricaoId]": {
    classe: "dia_a_dia",
    motivo: "tirar um negócio de uma cadência: os próximos passos não saem",
  },
  calls: {
    classe: "dia_a_dia",
    motivo: "ligar para um contato agora, pelo trunk SIP: ato do atendimento",
  },
  // MIA-547: a lista de exclusão, só PÔR (POST). Tirar (`campaign-suppressions/[id]`) fica na
  // tela: quem pediu para sair não volta pelo MCP.
  "campaign-suppressions": {
    classe: "ferramenta",
    ferramentas: ["plataforma_excluir_das_campanhas", "plataforma_ver_campanhas_de_whatsapp"],
  },
  "campaign-suppressions/[id]": {
    classe: "fica_na_tela",
    motivo:
      "tirar um número da lista de exclusão das campanhas de WhatsApp: quem pediu para sair não volta pelo MCP (MIA-547); a decisão é de uma pessoa da empresa, sobre um contato",
  },
  // MIA-547: os textos salvos (os modelos de campanha): criar, reescrever e tirar da lista.
  "campaign-templates": {
    classe: "ferramenta",
    ferramentas: ["plataforma_garantir_campanhas_de_whatsapp", "plataforma_ver_campanhas_de_whatsapp"],
  },
  "campaign-templates/[id]": {
    classe: "ferramenta",
    ferramentas: ["plataforma_garantir_campanhas_de_whatsapp"],
  },
  // MIA-547: o RASCUNHO (POST e PATCH). O PATCH da rota aceita mudar o ritmo de uma campanha
  // em andamento; o MCP só edita rascunho. Disparar, pausar e cancelar (`campaigns/[id]/[acao]`)
  // são do dia a dia, na tela.
  campaigns: {
    classe: "ferramenta",
    ferramentas: ["plataforma_garantir_campanhas_de_whatsapp", "plataforma_ver_campanhas_de_whatsapp"],
  },
  "campaigns/[id]": {
    classe: "ferramenta",
    ferramentas: ["plataforma_garantir_campanhas_de_whatsapp"],
  },
  // MIA-609: o "pede decisão" das duas rotas da MIA-547 virou classe.
  "campaigns/[id]/[acao]": {
    classe: "dia_a_dia",
    motivo:
      "preparar a lista, iniciar, agendar, pausar, retomar, cancelar, duplicar e testar uma campanha de WhatsApp: é o envio, de uma pessoa da empresa, na tela. O MCP monta o rascunho e não dispara (docs/fork/mcp-de-implantacao.md, MIA-547)",
  },
  // MIA-547: a prévia do público, que não grava (`previa` da ferramenta de ver).
  "campaigns/preview": {
    classe: "ferramenta",
    ferramentas: ["plataforma_ver_campanhas_de_whatsapp"],
  },
  // MIA-665: estavam em AINDA_SEM_CLASSE desde 01/12 com "pede decisão", mas a regra já estava escrita.
  "carteira/compras": {
    classe: "fica_na_tela",
    motivo:
      "comprar créditos gera o Pix do pacote no Asaas da instalação: é pagamento. O MCP nunca dispara nem cobra (docs/fork/mcp-de-implantacao.md, MIA-552) e não gera cobrança (docs/fork/pagamento-no-inicio.md, seção 8)",
  },
  "carteira/compras/[id]/conferir": {
    classe: "fica_na_tela",
    motivo:
      "o 'Já paguei' da compra de créditos, que relê a cobrança no Asaas: o par de carteira/compras. O MCP nunca dispara nem cobra (docs/fork/mcp-de-implantacao.md, MIA-552)",
  },
  "channel-schedules": { classe: "ferramenta", ferramentas: ["plataforma_configurar_canal"] },
  "channel-schedules/[id]": { classe: "ferramenta", ferramentas: ["plataforma_configurar_canal"] },
  "channel-sessions": { classe: "credencial", motivo: "conectar um número novo por QR Code" },
  "channel-sessions/[id]": {
    classe: "credencial",
    motivo: "excluir a conexão desliga o número no provedor: é o par de conectar",
  },
  "channel-sessions/[id]/acervo": {
    classe: "ferramenta",
    ferramentas: ["plataforma_configurar_canal"],
  },
  "channel-sessions/[id]/disabled": {
    classe: "fica_na_tela",
    motivo:
      "pausar um número agora é operação do dia; a pausa agendada é ferramenta (docs/fork/mcp-de-implantacao.md, seção 4)",
  },
  "channel-sessions/[id]/entrada": {
    classe: "ferramenta",
    ferramentas: ["plataforma_configurar_canal"],
  },
  // MIA-692: estava em AINDA_SEM_CLASSE desde 01/12 com "pede decisão"; classe do pacote da MIA-687.
  "channel-sessions/[id]/groups": {
    classe: "fica_na_tela",
    motivo:
      "qual grupo do número entra na Inbox e onde a IA responde: o grupo sai da lista que o número enxerga, e um id errado põe a IA falando no grupo errado (mesmo motivo de admin/numero-de-avisos/grupo, docs/fork/mcp-de-implantacao.md, seção 4)",
  },
  "channel-sessions/[id]/historico": {
    classe: "fica_na_tela",
    motivo:
      "a importação pode criar fichas em volume (escopo todos) e a análise gasta IA da plataforma contra o teto do mês, com a prévia do custo na tela. Guardar o histórico já é plataforma_configurar_canal (guardar_historico), e o andamento é plataforma_ver_sincronizacao_do_app",
  },
  "channel-sessions/[id]/name": {
    classe: "ferramenta",
    ferramentas: ["plataforma_configurar_canal"],
  },
  "channel-sessions/[id]/pairing-code": {
    classe: "credencial",
    motivo: "conectar número por código",
  },
  "channel-sessions/[id]/reconnect": { classe: "credencial", motivo: "reconectar um número caído" },
  "channel-sessions/disabled": {
    classe: "fica_na_tela",
    motivo:
      "pausar ou retomar vários números agora é operação do dia (docs/fork/mcp-de-implantacao.md, seção 4)",
  },
  "channels/bot": { classe: "credencial", motivo: "token do robô e registro do webhook" },
  "channels/graph-partner": {
    classe: "credencial",
    motivo: "token e segredo de assinatura do canal parceiro",
  },
  // MIA-692: estava em AINDA_SEM_CLASSE desde 01/12 com "pede decisão"; classe do pacote da MIA-687.
  "channels/graph-partner/templates": {
    classe: "fica_na_tela",
    motivo:
      "o mesmo de channels/partner/templates, no canal parceiro que espelha a API oficial, desligado na instalação: nenhum número nele",
  },
  "channels/official": { classe: "credencial", motivo: "token da Meta do número oficial" },
  "channels/official/coexistencia": {
    classe: "credencial",
    motivo:
      "conectar o número pelo app da Meta (a chave da empresa é plataforma_ligar_coexistencia)",
  },
  "channels/official/embedded-signup": { classe: "credencial", motivo: "conectar número oficial" },
  "channels/partner": { classe: "credencial", motivo: "chave do provedor parceiro" },
  // MIA-692: estava em AINDA_SEM_CLASSE desde 01/12 com "pede decisão"; classe do pacote da MIA-687.
  "channels/partner/templates": {
    classe: "fica_na_tela",
    motivo:
      "sincroniza, cria, edita e apaga modelo no provedor intermediado. Nenhum número da produção está nele, e a imagem do cabeçalho (channels/partner/templates/media) já fica na tela. Volta se um cliente usar, com o submeter ganhando o adaptador",
  },
  "channels/partner/templates/media": {
    classe: "fica_na_tela",
    motivo:
      "a imagem do cabeçalho do modelo sobe por upload (docs/fork/mcp-de-implantacao.md, seção 4)",
  },
  "channels/partner/um-clique": {
    classe: "credencial",
    motivo: "conectar o número oficial com um clique, com verificação em duas etapas",
  },
  "channels/social": {
    classe: "credencial",
    motivo: "chave do intermediário social e autorização das contas de rede social",
  },
  "channels/templates": {
    classe: "ferramenta",
    ferramentas: ["plataforma_submeter_modelo_whatsapp"],
  },
  // MIA-692: estava em AINDA_SEM_CLASSE desde 01/12 com "pede decisão"; classe do pacote da MIA-687.
  "channels/templates/[id]": {
    classe: "fica_na_tela",
    motivo:
      "editar modelo aprovado o devolve à análise da Meta e ele para de disparar; apagar tira de uso. A implantação monta; desfazer é decisão de uma pessoa (docs/fork/mcp-de-implantacao.md, seção 4). Criar já é plataforma_submeter_modelo_whatsapp",
  },
  "channels/templates/criar": {
    classe: "ferramenta",
    ferramentas: ["plataforma_submeter_modelo_whatsapp"],
  },
  "channels/templates/media": {
    classe: "fica_na_tela",
    motivo:
      "a imagem do cabeçalho do modelo sobe por upload (docs/fork/mcp-de-implantacao.md, seção 4)",
  },
  "channels/templates/midia": {
    classe: "fica_na_tela",
    motivo:
      "a amostra de mídia do modelo oficial é enviada por upload (docs/fork/mcp-de-implantacao.md, seção 4)",
  },
  // Chat no site (v1.126). Fora do MCP até a MIA-498 decidir: o módulo nasce travado.
  "channels/webchat": { classe: "pendente", tarefa: "MIA-498" },
  "channels/webchat/girar": { classe: "credencial", motivo: "troca a chave do chat no site" },
  companies: { classe: "ferramenta", ferramentas: ["plataforma_importar_empresas"] },
  "companies/[id]": { classe: "ferramenta", ferramentas: ["plataforma_importar_empresas"] },
  "companies/[id]/contatos": {
    classe: "ferramenta",
    ferramentas: ["plataforma_importar_contatos"],
  },
  "companies/[id]/enrich": {
    classe: "fica_na_tela",
    motivo:
      "a consulta à Receita é só pela tela, por uma pessoa (docs/fork/empresa-unica.md, seção 3; docs/fork/mcp-de-implantacao.md, seção 4)",
  },
  "company-people": {
    classe: "ferramenta",
    ferramentas: ["plataforma_vincular_pessoas_a_empresas"],
  },
  "company-people/[id]": {
    classe: "ferramenta",
    ferramentas: ["plataforma_vincular_pessoas_a_empresas"],
  },
  contacts: { classe: "ferramenta", ferramentas: ["plataforma_importar_contatos"] },
  "cold-call": { classe: "ferramenta", ferramentas: ["plataforma_garantir_cold_call"] },
  "cold-call/resultado": {
    classe: "dia_a_dia",
    motivo: "registrar o que aconteceu numa ligação, movendo ou encerrando o negócio",
  },
  "cobranca/area/cartao": {
    classe: "fica_na_tela",
    motivo:
      "trocar o cartão é do cliente, na tela (docs/fork/mcp-de-implantacao.md, 'A área de cobrança (.96, segunda frente)')",
  },
  "cobranca/area/dados-fiscais": {
    classe: "fica_na_tela",
    motivo:
      "corrigir os dados fiscais é do cliente, na tela (docs/fork/mcp-de-implantacao.md, 'A área de cobrança (.96, segunda frente)')",
  },
  "cobranca/area/nota-errada": {
    classe: "fica_na_tela",
    motivo:
      "o pedido do cliente vira chamado, e a Time responde com plataforma_responder_chamado (docs/fork/mcp-de-implantacao.md, 'A área de cobrança (.96, segunda frente)')",
  },
  "cobranca/assinatura/cancelar": {
    classe: "fica_na_tela",
    motivo:
      "cancelar a assinatura é decisão do cliente, na tela dele (docs/fork/mcp-de-implantacao.md, 'A cobrança da jornada de assinatura (.90)')",
  },
  "cobranca/assinatura/checkout": {
    classe: "ferramenta",
    ferramentas: ["plataforma_gerar_link_de_pagamento"],
  },
  "cobranca/assinatura/gerenciar": {
    classe: "fica_na_tela",
    motivo:
      "o portal do provedor é onde o cliente troca o cartão; o MCP não troca cartão (docs/fork/mcp-de-implantacao.md, 'A área de cobrança (.96, segunda frente)')",
  },
  "cobranca/assinatura/plano": { classe: "ferramenta", ferramentas: ["plataforma_atribuir_plano"] },
  // MIA-665: estava em AINDA_SEM_CLASSE desde 01/12 com "pede decisão", mas a regra já estava escrita.
  "cobranca/assinatura/sincronizar": {
    classe: "fica_na_tela",
    motivo:
      "o 'Já paguei' do cliente, que confere a assinatura no provedor. As irmãs cobranca/assinatura/cancelar e .../gerenciar já ficam na tela (docs/fork/mcp-de-implantacao.md, 'A área de cobrança (.96, segunda frente)')",
  },
  "cobranca/pagamento-inicial/cartao": {
    classe: "fica_na_tela",
    motivo:
      "pagar e cadastrar o cartão são sempre do cliente (docs/fork/pagamento-no-inicio.md, seção 8)",
  },
  // MIA-665: estavam em AINDA_SEM_CLASSE desde 01/12 com "pede decisão", mas a regra já estava escrita.
  "cobranca/pagamento-inicial/conferir": {
    classe: "fica_na_tela",
    motivo:
      "o cliente confere se o pagamento caiu: pagar é sempre do cliente (docs/fork/pagamento-no-inicio.md, seção 8), como as irmãs cartao, gerar, setup e dados-fiscais",
  },
  "cobranca/pagamento-inicial/cupom": {
    classe: "fica_na_tela",
    motivo:
      "o cliente põe o cupom no passo do pagamento. O MCP não põe nem troca o cupom de um cliente (docs/fork/mcp-de-implantacao.md, 'Cupons, parceiros e comissão (.98)')",
  },
  "cobranca/pagamento-inicial/dados-fiscais": {
    classe: "fica_na_tela",
    motivo:
      "o MCP não muda os dados fiscais (docs/fork/mcp-de-implantacao.md, 'O pagamento no início (.96)')",
  },
  "cobranca/pagamento-inicial/gerar": {
    classe: "fica_na_tela",
    motivo:
      "pagar e escolher a forma são sempre do cliente; o MCP não gera cobrança (docs/fork/pagamento-no-inicio.md, seção 8)",
  },
  // MIA-665: estava em AINDA_SEM_CLASSE desde 01/12 com "pede decisão", mas a regra já estava escrita.
  "cobranca/pagamento-inicial/plano": {
    classe: "fica_na_tela",
    motivo:
      "o cliente escolhe o plano no passo do pagamento, que é sempre dele (docs/fork/pagamento-no-inicio.md, seção 8). A Time troca o plano por plataforma_atribuir_plano",
  },
  "cobranca/pagamento-inicial/setup": {
    classe: "fica_na_tela",
    motivo:
      "a cobrança avulsa da implantação é paga pelo cliente no passo do pagamento; o MCP não gera cobrança (docs/fork/pagamento-no-inicio.md, seção 8)",
  },
  "contacts/[id]": {
    classe: "dia_a_dia",
    motivo: "editar ou excluir um contato pela ficha (o DELETE é de um contato só)",
  },
  "contacts/[id]/always-human": {
    classe: "dia_a_dia",
    motivo: "marcar ou desmarcar um contato como sempre atendido por pessoa",
  },
  "contacts/[id]/carteira": {
    classe: "dia_a_dia",
    motivo: "pôr ou tirar um cliente da carteira de um vendedor",
  },
  "contacts/[id]/consentimento-de-email": {
    classe: "dia_a_dia",
    motivo: "registrar na ficha o aceite ou a recusa de e-mail que a pessoa deu",
  },
  "contacts/[id]/empresa-da-prospeccao": {
    classe: "dia_a_dia",
    motivo: "transformar o contato da prospecção em empresa, pelo botão da ficha",
  },
  "contacts/[id]/mesma-pessoa": {
    classe: "dia_a_dia",
    motivo:
      "juntar ou separar números da mesma pessoa; o DELETE desfaz e cada número segue com a sua conversa",
  },
  "contacts/[id]/person": { classe: "dia_a_dia", motivo: "ligar um contato a uma pessoa" },
  "contacts/[id]/personal": {
    classe: "fica_na_tela",
    motivo:
      "marcar um contato como pessoal é decisão do gerente sobre um contato, não montagem (docs/fork/mcp-de-implantacao.md, seção 4)",
  },
  "contacts/[id]/phones": { classe: "dia_a_dia", motivo: "pôr um telefone a mais num contato" },
  "contacts/[id]/phones/[phoneId]": {
    classe: "dia_a_dia",
    motivo: "editar ou tirar um telefone de um contato",
  },
  "contacts/[id]/phones/[phoneId]/primary": {
    classe: "dia_a_dia",
    motivo: "escolher o telefone principal de um contato",
  },
  "contacts/[id]/proposals/[proposal_id]": {
    classe: "dia_a_dia",
    motivo: "aceitar ou recusar o dado do contato que a IA ouviu",
  },
  "contacts/[id]/roteiros/[enrollmentId]/negocio": {
    classe: "dia_a_dia",
    motivo: "escolher o negócio de uma execução de roteiro",
  },
  "contacts/[id]/sem-interesse": {
    classe: "dia_a_dia",
    motivo: 'registrar o "não tenho interesse" que o atendente ouviu, e desfazer',
  },
  "contacts/[id]/unblock": { classe: "dia_a_dia", motivo: "desfazer o descadastro de um contato" },
  "contacts/bulk": {
    classe: "ferramenta",
    ferramentas: ["plataforma_etiquetar_contatos", "plataforma_importar_contatos"],
  },
  "contacts/bulk/filtro": { classe: "ferramenta", ferramentas: ["plataforma_etiquetar_contatos"] },
  "contacts/duplicates/dismiss": {
    classe: "dia_a_dia",
    motivo: "dispensar um par da lista de duplicados",
  },
  "contacts/import": { classe: "ferramenta", ferramentas: ["plataforma_importar_contatos"] },
  // MIA-616: estava em AINDA_SEM_CLASSE desde 01/12.
  "contacts/import/agenda": {
    classe: "fica_na_tela",
    motivo:
      "lê a agenda do celular pareado por QR Code, em passadas de mil linhas com o cursor que o clique anterior devolve, e só funciona com a opção do acervo ligada no número. A base da implantação entra por plataforma_importar_contatos e plataforma_importar_planilha",
  },
  // MIA-665: estava em AINDA_SEM_CLASSE desde 01/12 com "pede decisão", mas a regra já estava escrita.
  "contacts/merge": {
    classe: "dia_a_dia",
    motivo:
      "juntar dois contatos que são a mesma pessoa, na ficha: a irmã contacts/[id]/mesma-pessoa já é dia a dia",
  },
  "conversations/[id]": {
    classe: "dia_a_dia",
    motivo: "mudar o status ou as etiquetas de uma conversa",
  },
  "conversations/[id]/claim": { classe: "dia_a_dia", motivo: "assumir uma conversa" },
  "conversations/[id]/close": { classe: "dia_a_dia", motivo: "fechar uma conversa" },
  "conversations/[id]/draft-reply": {
    classe: "dia_a_dia",
    motivo: "pedir à IA uma sugestão de resposta numa conversa",
  },
  "conversations/[id]/drafts": {
    classe: "dia_a_dia",
    motivo: "deixar um rascunho de resposta numa conversa",
  },
  "conversations/[id]/drafts/consume": {
    classe: "dia_a_dia",
    motivo: "usar o rascunho de resposta de uma conversa",
  },
  "conversations/[id]/ia-com-dono": {
    classe: "dia_a_dia",
    motivo: "ligar ou desligar a IA numa conversa que tem dono",
  },
  "conversations/[id]/mark-read": { classe: "dia_a_dia", motivo: "marcar uma conversa como lida" },
  "conversations/[id]/media": { classe: "dia_a_dia", motivo: "enviar arquivo numa conversa" },
  "conversations/[id]/notes": {
    classe: "dia_a_dia",
    motivo: "escrever nota interna numa conversa",
  },
  "conversations/[id]/notes/[noteId]": {
    classe: "dia_a_dia",
    motivo: "apagar uma nota interna de uma conversa",
  },
  "conversations/[id]/notes/media": {
    classe: "dia_a_dia",
    motivo: "anexar arquivo a uma nota interna",
  },
  "conversations/[id]/pagamentos": {
    classe: "dia_a_dia",
    motivo: "registrar um recebimento numa conversa",
  },
  "conversations/[id]/participants": {
    classe: "dia_a_dia",
    motivo: "pôr ou tirar alguém do atendimento conjunto de uma conversa",
  },
  "conversations/[id]/pause-ai": { classe: "dia_a_dia", motivo: "pausar a IA numa conversa" },
  "conversations/[id]/reactivate-bot": { classe: "dia_a_dia", motivo: "devolver a conversa à IA" },
  "conversations/[id]/release": { classe: "dia_a_dia", motivo: "soltar uma conversa assumida" },
  "conversations/[id]/reopen": { classe: "dia_a_dia", motivo: "reabrir uma conversa" },
  "conversations/[id]/sector": { classe: "dia_a_dia", motivo: "pôr uma conversa num setor" },
  "conversations/[id]/snooze": { classe: "dia_a_dia", motivo: "adiar uma conversa, e desfazer" },
  "conversations/[id]/transfer": {
    classe: "dia_a_dia",
    motivo: "transferir uma conversa para outro atendente",
  },
  "conversations/[id]/transferir-agente": {
    classe: "dia_a_dia",
    motivo: "passar uma conversa de um agente de IA para outro",
  },
  "conversations/[id]/usable-for-rag": {
    classe: "dia_a_dia",
    motivo: "marcar uma conversa como fonte do conhecimento do agente, e desmarcar",
  },
  "conversations/bulk": {
    classe: "dia_a_dia",
    motivo: "fechar, arquivar, ler, pausar, devolver à IA ou transferir as conversas marcadas",
  },
  "conversations/open-with-contact": {
    classe: "dia_a_dia",
    motivo: "abrir a conversa com um contato compartilhado",
  },
  "conversions/meta-clicks/[id]/retry": {
    classe: "fica_na_tela",
    motivo:
      "reprocessar uma conversão pendente é operação do dia e envia dado do cliente final à plataforma de anúncio (docs/fork/mcp-de-implantacao.md, seção 4)",
  },
  "demandas/[id]": {
    classe: "dia_a_dia",
    motivo: "marcar o próximo passo de uma demanda aberta, ou encerrá-la",
  },
  // MIA-609: as rotas do e-mail marketing (.89), que estavam em AINDA_SEM_CLASSE desde 01/12.
  // As que montam já tinham ferramenta desde a .89 (lib/mcp-plataforma/ferramentas/email-marketing.ts);
  // a dos textos de consentimento ganhou a sua aqui. O MCP NUNCA DISPARA: confirmar, pausar, retomar
  // e cancelar são do cliente, na tela (docs/fork/email-marketing.md, seção 11).
  "email-marketing/campanhas": {
    classe: "ferramenta",
    ferramentas: ["plataforma_criar_campanha_de_email", "plataforma_ver_campanhas_de_email"],
  },
  // O PATCH do RASCUNHO (o `campanha_id` da ferramenta). Agendada ou enviada, o conteúdo fica congelado nos dois.
  "email-marketing/campanhas/[id]": {
    classe: "ferramenta",
    ferramentas: ["plataforma_criar_campanha_de_email"],
  },
  "email-marketing/campanhas/[id]/acoes": {
    classe: "dia_a_dia",
    motivo:
      "o que fazer com quem clicou numa campanha já enviada (um segmento, uma tarefa ou um negócio por contato): operação sobre o resultado, decidida por quem acompanha a campanha",
  },
  // Só leitura (POST porque o pedido não cabe na URL): a ferramenta devolve a mesma conferência.
  "email-marketing/campanhas/[id]/conferencia": {
    classe: "ferramenta",
    ferramentas: ["plataforma_criar_campanha_de_email"],
  },
  "email-marketing/campanhas/[id]/confirmar": {
    classe: "dia_a_dia",
    motivo:
      "o DISPARO de verdade, com a declaração da base legal assinada por uma pessoa da empresa. O MCP nunca dispara: nenhum arquivo de lib/mcp-plataforma chama a confirmação da campanha (a cerca está em tests/unit/mcp-de-implantacao-email-marketing.test.ts)",
  },
  "email-marketing/campanhas/[id]/controle": {
    classe: "dia_a_dia",
    motivo:
      "pausar, retomar e cancelar uma campanha em andamento: é o envio, de uma pessoa da empresa. Retomar a pausa da trava de saúde arrisca a conta da Amazon",
  },
  // O `teste_para` da ferramenta, mais estreito que a rota: SÓ para e-mails da equipe do cliente ou de quem
  // criou o token, e nunca na demonstração (desde a .89).
  "email-marketing/campanhas/[id]/teste": {
    classe: "ferramenta",
    ferramentas: ["plataforma_criar_campanha_de_email"],
  },
  "email-marketing/configuracao": {
    classe: "ferramenta",
    ferramentas: ["plataforma_configurar_email_marketing"],
  },
  // Operação própria do token (`importar_consentimentos`): o aceite importado libera envio.
  "email-marketing/consentimentos/importar": {
    classe: "ferramenta",
    ferramentas: ["plataforma_importar_consentimentos"],
  },
  // Cadastra o domínio na Amazon e confere o DNS. A chave da Amazon é do servidor e fica fora (só "ligada" ou não).
  "email-marketing/dominio": {
    classe: "ferramenta",
    ferramentas: ["plataforma_verificar_dominio_de_email"],
  },
  "email-marketing/imagens": {
    classe: "dia_a_dia",
    motivo:
      "a imagem de um bloco de campanha, arquivo de até 1 MB que sobe para o bucket: material da campanha que o cliente monta. O bloco de imagem do MCP leva o endereço da imagem",
  },
  "email-marketing/publico": {
    classe: "dia_a_dia",
    motivo:
      "a contagem de quem recebe um recorte ao montar a campanha, com os primeiros nomes de quem fica de fora (dado de contato). Não grava; pelo MCP a contagem, sem nomes, vem na conferência de plataforma_criar_campanha_de_email",
  },
  "email-marketing/remetentes": {
    classe: "ferramenta",
    ferramentas: ["plataforma_configurar_email_marketing"],
  },
  "email-marketing/remetentes/[id]": {
    classe: "fica_na_tela",
    motivo:
      "arquivar um remetente: a implantação cria e ajusta, não desfaz (a campanha antiga continua dizendo de quem saiu)",
  },
  "email-marketing/segmentos": {
    classe: "ferramenta",
    ferramentas: ["plataforma_garantir_segmentos"],
  },
  "email-marketing/segmentos/[id]": {
    classe: "fica_na_tela",
    motivo:
      "arquivar um segmento: a implantação cria e ajusta, não desfaz (a campanha que o usou fica com o recorte congelado)",
  },
  "email-marketing/supressao": {
    classe: "dia_a_dia",
    motivo:
      "pôr na lista de supressão quem pediu, por telefone ou WhatsApp, para não receber mais: pedido de uma pessoa, registrado por quem atende. A lista da ferramenta anterior é plataforma_importar_supressao",
  },
  "email-marketing/supressao/importar": {
    classe: "ferramenta",
    ferramentas: ["plataforma_importar_supressao"],
  },
  // O POST, pela mesma `salvarVersaoDoTexto` (MIA-609). O GET é leitura (plataforma_ver_email_marketing).
  "email-marketing/textos": {
    classe: "ferramenta",
    ferramentas: ["plataforma_garantir_textos_de_consentimento"],
  },
  empresas: { classe: "ferramenta", ferramentas: ["plataforma_importar_empresas"] },
  "empresas/[id]": { classe: "ferramenta", ferramentas: ["plataforma_importar_empresas"] },
  "empresas/[id]/pessoas": {
    classe: "ferramenta",
    ferramentas: ["plataforma_vincular_pessoas_a_empresas"],
  },
  "empresas/[id]/receita": {
    classe: "fica_na_tela",
    motivo:
      "a consulta à Receita é só pela tela, por uma pessoa (docs/fork/empresa-unica.md, seção 3; docs/fork/mcp-de-implantacao.md, seção 4)",
  },
  // MIA-665: estava em AINDA_SEM_CLASSE desde 01/12 com "pede decisão", mas a regra já estava escrita.
  "empresas/mesclar": {
    classe: "dia_a_dia",
    motivo:
      "juntar duas empresas que são a mesma, como contacts/merge: a irmã contacts/[id]/mesma-pessoa já é dia a dia",
  },
  // MIA-605 (dívida 25, fatia configuração da empresa): o módulo conectado fica na tela. As seis da instalação são
  // de platform admin com MFA e valem para todas as empresas; as duas da empresa são só de sessão por desenho do
  // upstream. Nenhuma implantação instala módulo (docs/fork/mcp-de-implantacao.md, 1.122 e "A fatia configuração da empresa").
  "extensions/[id]/configuration": {
    classe: "fica_na_tela",
    motivo:
      "a configuração do módulo na empresa é só de sessão de quem a administra, por desenho do upstream (spec 33: nenhum token alcança a rota), e nenhuma implantação instala módulo conectado",
  },
  "extensions/[id]/consentimento": {
    classe: "fica_na_tela",
    motivo:
      "consentir que um módulo de terceiro leia áreas do CRM é ato de quem administra a empresa, só por sessão (spec 33, F3: nenhum token alcança a rota); o MCP não consente em nome do cliente",
  },
  "extensions/[id]/remove": {
    classe: "fica_na_tela",
    motivo: "remover o módulo da instalação é ato do administrador da INSTALAÇÃO, com a verificação em duas etapas (requireExtensionPlatform), que vale para todas as empresas de uma vez: não é implantação de um cliente, e nenhum token alcança a rota (spec 33)",
  },
  "extensions/[id]/revert": {
    classe: "fica_na_tela",
    motivo: "desfazer a troca de versão do módulo é ato do administrador da INSTALAÇÃO, com a verificação em duas etapas (requireExtensionPlatform), que vale para todas as empresas de uma vez: não é implantação de um cliente, e nenhum token alcança a rota (spec 33)",
  },
  "extensions/[id]/switch": {
    classe: "fica_na_tela",
    motivo: "o interruptor do módulo na instalação é ato do administrador da INSTALAÇÃO, com a verificação em duas etapas (requireExtensionPlatform), que vale para todas as empresas de uma vez: não é implantação de um cliente, e nenhum token alcança a rota (spec 33)",
  },
  "extensions/catalogs": {
    classe: "fica_na_tela",
    motivo: "admitir um catálogo assinado de módulos (arquivo de até 512 KB) é ato do administrador da INSTALAÇÃO, com a verificação em duas etapas (requireExtensionPlatform), que vale para todas as empresas de uma vez: não é implantação de um cliente, e nenhum token alcança a rota (spec 33)",
  },
  "extensions/install": {
    classe: "fica_na_tela",
    motivo: "baixar e instalar o pacote de um módulo de terceiro é ato do administrador da INSTALAÇÃO, com a verificação em duas etapas (requireExtensionPlatform), que vale para todas as empresas de uma vez: não é implantação de um cliente, e nenhum token alcança a rota (spec 33)",
  },
  "extensions/operations/[id]/cancel": {
    classe: "fica_na_tela",
    motivo: "cancelar a instalação de um módulo em andamento é ato do administrador da INSTALAÇÃO, com a verificação em duas etapas (requireExtensionPlatform), que vale para todas as empresas de uma vez: não é implantação de um cliente, e nenhum token alcança a rota (spec 33)",
  },
  "extensions/[id]/contexto": {
    classe: "credencial",
    motivo:
      "emite o JWT de contexto de 5 minutos da pessoa logada para a tela do módulo (o par de extensions/token)",
  },
  "extensions/[id]/open": {
    classe: "dia_a_dia",
    motivo: "o clique de quem usa no card do módulo: devolve o endereço da tela, não grava",
  },
  "extensions/[id]/segredo": {
    classe: "credencial",
    motivo:
      "gera ou gira o segredo da instalação do módulo, que sai uma vez na resposta (segredo é credencial: docs/fork/mcp-de-implantacao.md, seção 4)",
  },
  "extensions/token": { classe: "credencial", motivo: "emite token de módulo" },
  "external-db/connections": {
    classe: "credencial",
    motivo:
      "criar a conexão com o banco do cliente: endereço, usuário e senha (docs/fork/mcp-de-implantacao.md, seção 4)",
  },
  "external-db/connections/[id]": {
    classe: "credencial",
    motivo:
      "trocar endereço, usuário ou senha e apagar a conexão (docs/fork/mcp-de-implantacao.md, seção 4); a coluna do cliente nas conversas é plataforma_configurar_banco_externo",
  },
  "external-db/connections/[id]/recipes": {
    classe: "ferramenta",
    ferramentas: ["plataforma_configurar_banco_externo"],
  },
  // MIA-616: estava em AINDA_SEM_CLASSE desde 01/12.
  "external-db/connections/[id]/recipes/preview": {
    classe: "fica_na_tela",
    motivo:
      "a prévia da receita roda a consulta no banco do cliente, com a credencial dele, e devolve as linhas para a tela. Não grava nada, e linha do banco do cliente não passa pelo MCP de plataforma",
  },
  "external-db/connections/[id]/sources": {
    classe: "ferramenta",
    ferramentas: ["plataforma_configurar_banco_externo"],
  },
  "external-db/connections/[id]/test": {
    classe: "credencial",
    motivo:
      "testar a conexão com a credencial do banco do cliente (docs/fork/mcp-de-implantacao.md, seção 4)",
  },
  // MIA-539: contas, formas de pagamento e plano de contas (POST e PATCH). O DELETE fica na tela:
  // inativa sem conferir se o item está em uso e não tem volta pela API (o PATCH não reativa).
  // A regra de comissão e a recorrência, da mesma rota, não entraram (pedidos próprios).
  "financeiro/catalogo/[tipo]": {
    classe: "ferramenta",
    ferramentas: ["plataforma_garantir_catalogo_financeiro", "plataforma_ver_catalogo_financeiro"],
  },
  // MIA-613: as rotas da comanda, dos lançamentos, da fidelidade e dos honorários, que estavam em
  // AINDA_SEM_CLASSE desde 01/12. Todas são dinheiro e ponto do cliente, no dia a dia: o MCP NÃO
  // ABRE, NÃO FINALIZA, NÃO ESTORNA, NÃO FATURA, NÃO LANÇA E NÃO PAGA (a cerca está em
  // tests/unit/mcp-nao-mexe-no-dinheiro-do-cliente.test.ts). O que a implantação monta no
  // financeiro (contas, formas de pagamento, plano de contas) já é ferramenta, na rota acima.
  "financeiro/comandas": {
    classe: "dia_a_dia",
    motivo: "abrir a comanda de um atendimento no balcão: operação do caixa do cliente",
  },
  "financeiro/comandas/[id]": {
    classe: "dia_a_dia",
    motivo: "dar desconto ou cancelar uma comanda aberta: decisão de quem opera o caixa",
  },
  "financeiro/comandas/[id]/estornar": {
    classe: "dia_a_dia",
    motivo:
      "desfazer dinheiro que já entrou (contra-lançamento, comissão revertida, ponto tirado), com papel de gestor exigido pela função no banco: decisão de quem responde pelo caixa, nunca do MCP",
  },
  "financeiro/comandas/[id]/finalizar": {
    classe: "dia_a_dia",
    motivo:
      "fechar a comanda: lança a entrada, gera a comissão e o ponto de fidelidade e conclui o agendamento. É dinheiro de verdade, com a sessão de uma pessoa (a função recusa sem auth.uid())",
  },
  "financeiro/comandas/[id]/itens": {
    classe: "dia_a_dia",
    motivo: "pôr um serviço ou produto na comanda aberta, com a comissão resolvida na hora",
  },
  "financeiro/comandas/[id]/itens/[itemId]": {
    classe: "dia_a_dia",
    motivo: "tirar um item digitado errado da comanda aberta, antes de fechar",
  },
  "financeiro/comandas/faturar-lote": {
    classe: "dia_a_dia",
    motivo:
      "faturar os atendimentos que ficaram sem comanda, com a forma de pagamento do lote: transforma atendimento em dinheiro, conferido por uma pessoa na lista de pendentes",
  },
  "financeiro/fidelidade": {
    classe: "dia_a_dia",
    motivo:
      "dar ou resgatar pontos de um cliente, com motivo. Não há regra de programa para configurar: o ponto da comanda vem de cada finalização",
  },
  "financeiro/lancamentos": {
    classe: "dia_a_dia",
    motivo: "lançar uma entrada ou saída à mão (aluguel, material, salário): o caixa do cliente",
  },
  "financeiro/lancamentos/[id]": {
    classe: "dia_a_dia",
    motivo: "marcar um lançamento como pago, ou apagar um ainda pendente: o caixa do cliente",
  },
  "honorarios/contratos": {
    classe: "dia_a_dia",
    motivo:
      "o contrato de honorários de um caso (fixo, êxito ou misto, ligado ao negócio): operação do escritório, caso a caso",
  },
  "honorarios/contratos/[id]/parcelas": {
    classe: "dia_a_dia",
    motivo: "o calendário de pagamento de um contrato de honorários: operação do escritório",
  },
  "honorarios/parcelas/[id]/pagar": {
    classe: "dia_a_dia",
    motivo:
      "marcar a parcela como paga, o que cria a entrada no caixa: dinheiro de verdade, de uma pessoa do escritório",
  },
  leads: { classe: "ferramenta", ferramentas: ["plataforma_importar_negocios"] },
  // MIA-553: a planilha da tela Importações, em CSV.
  imports: { classe: "ferramenta", ferramentas: ["plataforma_importar_planilha"] },
  "integrations/amigo": {
    classe: "credencial",
    motivo: "o token do sistema Amigo (a configuração vai na mesma escrita) e desconectar",
  },
  "integrations/amigo/execute": {
    classe: "dia_a_dia",
    motivo: "consultar ou marcar paciente e atendimento no sistema Amigo",
  },
  "integrations/amigo/links": {
    classe: "dia_a_dia",
    motivo: "ligar um contato a um paciente do Amigo",
  },
  "integrations/amigo/sync": {
    classe: "dia_a_dia",
    motivo: "conferir agora os vínculos com o Amigo",
  },
  "integrations/amigo/test": {
    classe: "credencial",
    motivo: "testar a conexão com o token do Amigo",
  },
  "leads-da-meta/ler-agora": {
    classe: "dia_a_dia",
    motivo: "rodar agora a leitura que a rotina faz de 5 em 5 minutos",
  },
  "leads-da-meta/paginas/escolha": {
    classe: "credencial",
    motivo:
      "assumir ou soltar uma Página pela conta própria da Meta da empresa, conferida com o token dela",
  },
  "leads/[id]": { classe: "dia_a_dia", motivo: "editar um negócio" },
  "leads/[id]/attachments": {
    classe: "dia_a_dia",
    motivo: "anexar ou tirar arquivo de um negócio",
  },
  "leads/[id]/campos-confirmados": {
    classe: "dia_a_dia",
    motivo: "confirmar o campo do negócio que a IA preencheu",
  },
  "leads/[id]/checklist/[tarefaId]": {
    classe: "dia_a_dia",
    motivo: "marcar um item do checklist de uma tarefa do negócio",
  },
  "leads/[id]/classificacao-comercial": {
    classe: "dia_a_dia",
    motivo: "marcar um negócio como não comercial, e devolver",
  },
  "leads/[id]/clone": { classe: "dia_a_dia", motivo: "copiar um negócio para um funil" },
  "leads/[id]/contact": { classe: "dia_a_dia", motivo: "criar o contato de um negócio" },
  "leads/[id]/contatos-relacionados": {
    classe: "dia_a_dia",
    motivo: "ligar ou desligar outra pessoa de um negócio",
  },
  "leads/[id]/conversion/retry": {
    classe: "fica_na_tela",
    motivo:
      "reprocessar uma conversão pendente é operação do dia sobre uma venda e envia dado do cliente final à plataforma de anúncio (docs/fork/mcp-de-implantacao.md, seção 4)",
  },
  "leads/[id]/envolvidos": {
    classe: "dia_a_dia",
    motivo: "pôr ou tirar um envolvido de um negócio, com o papel",
  },
  "leads/[id]/field-proposals/[pid]": {
    classe: "dia_a_dia",
    motivo: "aceitar ou recusar o campo do negócio que a IA leu",
  },
  "leads/[id]/itens": { classe: "dia_a_dia", motivo: "os produtos ou serviços de um negócio" },
  "leads/[id]/lose": { classe: "dia_a_dia", motivo: "dar um negócio como perdido" },
  "leads/[id]/move": { classe: "dia_a_dia", motivo: "mover um negócio de etapa" },
  "leads/[id]/next-action": { classe: "dia_a_dia", motivo: "marcar a próxima ação de um negócio" },
  "leads/[id]/notas": { classe: "dia_a_dia", motivo: "escrever nota num negócio" },
  "leads/[id]/reactivation": {
    classe: "dia_a_dia",
    motivo: "aceitar ou recusar a reativação sugerida de um negócio",
  },
  "leads/[id]/retomar": {
    classe: "dia_a_dia",
    motivo: "retomar um negócio perdido como negócio novo",
  },
  "leads/[id]/win": { classe: "dia_a_dia", motivo: "dar um negócio como ganho" },
  // MIA-665: estava em AINDA_SEM_CLASSE desde 01/12 com "pede decisão", mas a regra já estava escrita.
  "leads/bulk": {
    classe: "dia_a_dia",
    motivo:
      "mover, atribuir, etiquetar e apagar cards em lote: é o exemplo do próprio tipo dia_a_dia (mover card)",
  },
  "leads/import": { classe: "ferramenta", ferramentas: ["plataforma_importar_negocios"] },
  // MIA-665: estavam em AINDA_SEM_CLASSE desde 01/12 com "pede decisão", mas a regra já estava escrita.
  "lgpd/anonymize": {
    classe: "fica_na_tela",
    motivo:
      "anonimizar um titular é irreversível: ato de uma pessoa, na tela. O MCP não anonimiza parceiro, e a cópia LGPD dos dados de cobrança fica fora do MCP, de propósito (docs/fork/mcp-de-implantacao.md, 'Cupons, parceiros e comissão' e 'A área de cobrança')",
  },
  "lgpd/requests/[id]/approve": {
    classe: "fica_na_tela",
    motivo:
      "aprovar o pedido do titular tem prazo legal e efeito sobre os dados dele: ato de uma pessoa, na tela. A cópia LGPD fica fora do MCP, de propósito (docs/fork/mcp-de-implantacao.md, 'A área de cobrança')",
  },
  "lgpd/requests/[id]/art12": {
    classe: "fica_na_tela",
    motivo:
      "o aviso de recusa ou prorrogação ao titular (art. 12 do RGPD) tem motivo obrigatório e prazo de um mês: ato de uma pessoa, na tela. A cópia LGPD fica fora do MCP, de propósito (docs/fork/mcp-de-implantacao.md, 'A área de cobrança')",
  },
  "marca/logo": {
    classe: "fica_na_tela",
    motivo:
      "arquivo binário (a imagem do logo), que não cabe no JSON de uma chamada do MCP, como broadcasts/midia (MIA-552 e MIA-616)",
  },
  "mensagens-agendadas": {
    classe: "dia_a_dia",
    motivo:
      "agendar uma mensagem numa conversa: mandar mensagem é o exemplo do próprio tipo dia_a_dia",
  },
  "mensagens-agendadas/[id]": {
    classe: "dia_a_dia",
    motivo:
      "editar ou cancelar uma mensagem agendada numa conversa: mandar mensagem é o exemplo do próprio tipo dia_a_dia",
  },
  // MIA-535: os grupos das respostas prontas são campos da ferramenta delas.
  "message-template-groups": {
    classe: "ferramenta",
    ferramentas: ["plataforma_garantir_respostas_prontas"],
  },
  "message-template-groups/[id]": {
    classe: "ferramenta",
    ferramentas: ["plataforma_garantir_respostas_prontas"],
  },
  "message-template-groups/[id]/ordem": {
    classe: "ferramenta",
    ferramentas: ["plataforma_garantir_respostas_prontas"],
  },
  "message-templates": {
    classe: "ferramenta",
    ferramentas: ["plataforma_garantir_respostas_prontas"],
  },
  "message-templates/[id]": {
    classe: "ferramenta",
    ferramentas: ["plataforma_garantir_respostas_prontas"],
  },
  "message-templates/[id]/midias": {
    classe: "ferramenta",
    ferramentas: ["plataforma_garantir_respostas_prontas"],
  },
  "message-templates/[id]/ordem": {
    classe: "fica_na_tela",
    motivo:
      "mudar o lugar de uma resposta pronta que já existe é escolha de quem usa a tela; a ferramenta só põe as novas no topo (docs/fork/mcp-de-implantacao.md, 'O que chegou do upstream 1.87 e 1.88')",
  },
  "message-templates/importar": {
    classe: "ferramenta",
    ferramentas: ["plataforma_garantir_respostas_prontas"],
  },
  messages: { classe: "dia_a_dia", motivo: "enviar mensagem na conversa" },
  "messages/[id]": {
    classe: "dia_a_dia",
    motivo: "editar ou apagar uma mensagem que o atendente enviou",
  },
  "messages/[id]/forward": { classe: "dia_a_dia", motivo: "encaminhar uma mensagem" },
  "messages/[id]/hide": {
    classe: "dia_a_dia",
    motivo: "esconder ou mostrar de novo uma mensagem na conversa",
  },
  "messages/[id]/reactions": { classe: "dia_a_dia", motivo: "reagir a uma mensagem" },
  "messages/[id]/retry": { classe: "dia_a_dia", motivo: "reenviar uma mensagem que falhou" },
  "messages/[id]/texto-retido": {
    classe: "dia_a_dia",
    motivo: "revelar numa conversa o texto que o contato apagou, com a trilha do clique",
  },
  metas: { classe: "ferramenta", ferramentas: ["plataforma_configurar_empresa"] },
  // MIA-616: estava em AINDA_SEM_CLASSE desde 01/12.
  "metrics/atrito": {
    classe: "fica_na_tela",
    motivo:
      "o PATCH troca a régua do abandono do Índice de Atrito (padrão 72 h), o que muda a leitura de todos os períodos daí em diante: decisão do gestor que responde pelo resultado. A implantação não precisa mexer, o padrão vale até alguém mudar",
  },
  // MIA-665: estava em AINDA_SEM_CLASSE desde 01/12 com "pede decisão", mas a regra já estava escrita.
  "modulos/instalar": {
    classe: "fica_na_tela",
    motivo:
      "mesmo contrato e mesma guarda (requireExtensionPlatform) de extensions/install, que já fica na tela: nenhuma implantação instala módulo",
  },
  "notifications/push": {
    classe: "dia_a_dia",
    motivo: "a inscrição do aparelho de cada pessoa no push e os tipos de aviso que ela calou",
  },
  obrigacoes: { classe: "ferramenta", ferramentas: ["plataforma_garantir_obrigacoes"] },
  "obrigacoes/[id]": {
    classe: "dia_a_dia",
    motivo: "editar ou arquivar um item de Documentos e obrigações pela ficha",
  },
  "obrigacoes/[id]/arquivo": {
    classe: "dia_a_dia",
    motivo: "anexar ou trocar o arquivo do documento de um item",
  },
  "obrigacoes/[id]/feita": { classe: "dia_a_dia", motivo: "marcar feita uma atividade de um item" },
  "obrigacoes/[id]/pedir": {
    classe: "dia_a_dia",
    motivo: "registrar que o documento de um item foi pedido ao cliente (não envia nada)",
  },
  "obrigacoes/[id]/receber": {
    classe: "dia_a_dia",
    motivo: "marcar recebido o documento de um item, com o arquivo e o válido até",
  },
  "obrigacoes/propostas/[id]": {
    classe: "dia_a_dia",
    motivo:
      "uma pessoa confirma ou recusa o documento que o agente achou na conversa (docs/fork/obrigacoes.md, seção 6)",
  },
  "obrigacoes/tipos": {
    classe: "ferramenta",
    ferramentas: ["plataforma_garantir_tipos_de_obrigacao"],
  },
  // MIA-539: o DELETE arquiva o tipo (`arquivarTipo`); os itens guardam as próprias regras.
  "obrigacoes/tipos/[id]": {
    classe: "ferramenta",
    ferramentas: ["plataforma_garantir_tipos_de_obrigacao"],
  },
  "onboarding/whatsapp/session": {
    classe: "credencial",
    motivo: "conecta o número de WhatsApp pelo QR no passo a passo",
  },
  "operacao/configuracao": {
    classe: "ferramenta",
    ferramentas: ["plataforma_configurar_atendimento"],
  },
  "operacao/relatorios": {
    classe: "dia_a_dia",
    motivo: "gerar de novo o relatório de um dia da Operação do dia (o agendador gera o do dia)",
  },
  "paineis/links": { classe: "ferramenta", ferramentas: ["plataforma_garantir_link_do_dono"] },
  "paineis/links/[id]": { classe: "ferramenta", ferramentas: ["plataforma_revogar_link_do_dono"] },
  // MIA-616: estava em AINDA_SEM_CLASSE desde 01/12.
  "phone-numbers": {
    classe: "fica_na_tela",
    motivo:
      "sem fiação no fork: o número de voz (DID) só serve ao agente de voz, que pede o contêiner asterisk e a compose do fork não traz (docs/FORK-MIA.md, 'A voz precisa de fiação')",
  },
  "phone-numbers/[id]": {
    classe: "fica_na_tela",
    motivo: "sem fiação no fork: editar o número de voz (DID), pelo mesmo motivo de phone-numbers",
  },
  // MIA-553: no fork a pessoa nasce do contato com empresa (gatilho da 9034), e a planilha cria a pessoa da linha.
  people: { classe: "ferramenta", ferramentas: ["plataforma_importar_contatos", "plataforma_importar_planilha"] },
  "people/[id]": { classe: "dia_a_dia", motivo: "editar uma pessoa pela ficha" },
  pipelines: { classe: "ferramenta", ferramentas: ["plataforma_garantir_funil"] },
  "pipelines/[id]": { classe: "ferramenta", ferramentas: ["plataforma_garantir_funil"] },
  "pipelines/[id]/agent-mapping": {
    classe: "ferramenta",
    ferramentas: ["plataforma_garantir_funil"],
  },
  "pipelines/[id]/negocios": {
    classe: "fica_na_tela",
    motivo:
      "levar ou apagar os negócios de um funil que vai ser arquivado ou excluído: desfazer é decisão de uma pessoa (docs/fork/mcp-de-implantacao.md, seção 4)",
  },
  "pipelines/[id]/stages": { classe: "ferramenta", ferramentas: ["plataforma_garantir_funil"] },
  "pipelines/[id]/stages/[stageId]": {
    classe: "ferramenta",
    ferramentas: ["plataforma_garantir_funil"],
  },
  "pipelines/importar": { classe: "ferramenta", ferramentas: ["plataforma_garantir_funil"] },
  products: { classe: "ferramenta", ferramentas: ["plataforma_garantir_produtos"] },
  "products/[id]": { classe: "ferramenta", ferramentas: ["plataforma_garantir_produtos"] },
  // MIA-536: o catálogo de serviços (módulo `catalogo_servicos`), o POST e o PATCH da tela em lote.
  servicos: { classe: "ferramenta", ferramentas: ["plataforma_garantir_servicos"] },
  "servicos/[id]": { classe: "ferramenta", ferramentas: ["plataforma_garantir_servicos"] },
  // MIA-552: a apresentação do produto pela IA (PATCH), o campo `apresentacao` do item; a leitura é
  // `com_apresentacao` de plataforma_ver_catalogo. Ligar a capacidade (`settings/catalogo`) segue "pede decisão".
  "products/[id]/ai-presentation": {
    classe: "ferramenta",
    ferramentas: ["plataforma_garantir_produtos", "plataforma_ver_catalogo"],
  },
  "products/[id]/fotos": {
    classe: "ferramenta",
    ferramentas: ["plataforma_importar_fotos_de_produto"],
  },
  // MIA-616: estava em AINDA_SEM_CLASSE desde 01/12.
  "products/[id]/ai-presentation/audio": {
    classe: "fica_na_tela",
    motivo:
      "o POST é arquivo binário de até 16 MB convertido em nota de voz: não cabe no JSON de uma chamada do MCP (MIA-552). O DELETE fica junto, a rota é uma só. O texto da apresentação é plataforma_garantir_produtos",
  },
  // MIA-692: estava em AINDA_SEM_CLASSE desde 01/12 com "pede decisão"; classe do pacote da MIA-687.
  "products/feed": {
    classe: "fica_na_tela",
    motivo:
      "escreve o preço que a IA responde; o módulo catalogo_por_feed está desligado e entra se o módulo for ligado, com a régua feed contra plataforma_garantir_produtos em aberto (docs/fork/mcp-de-implantacao.md, 'O que chegou do upstream 1.108 a 1.116')",
  },
  "products/import": {
    classe: "ferramenta",
    ferramentas: ["plataforma_garantir_produtos", "plataforma_importar_fotos_de_produto"],
  },
  proposals: { classe: "dia_a_dia", motivo: "abrir o rascunho de uma proposta de um negócio" },
  "proposals/[id]": {
    classe: "dia_a_dia",
    motivo: "editar ou descartar o rascunho de uma proposta",
  },
  "proposals/[id]/assistant": {
    classe: "dia_a_dia",
    motivo: "pedir à IA mudanças numa proposta em rascunho",
  },
  "proposals/[id]/assistant/apply": {
    classe: "dia_a_dia",
    motivo: "aplicar as mudanças que a IA sugeriu numa proposta",
  },
  "proposals/[id]/decide": {
    classe: "dia_a_dia",
    motivo: "registrar que o cliente aceitou ou recusou a proposta",
  },
  "proposals/[id]/documento": {
    classe: "dia_a_dia",
    motivo: "editar o texto do documento de uma proposta",
  },
  "proposals/[id]/modelo": {
    classe: "dia_a_dia",
    motivo: "escolher o modelo do documento de uma proposta",
  },
  "proposals/[id]/preencher-com-conversa": {
    classe: "dia_a_dia",
    motivo: "preencher a proposta com o que o cliente disse na conversa",
  },
  "proposals/[id]/revise": {
    classe: "dia_a_dia",
    motivo: "abrir a revisão de uma proposta enviada",
  },
  "proposals/[id]/send": { classe: "dia_a_dia", motivo: "enviar a proposta ao cliente" },
  prospecting: {
    classe: "fica_na_tela",
    motivo:
      "a prospecção é operação de campanha e o MCP de plataforma não tem ferramenta de prospecção (docs/fork/mcp-de-implantacao.md, seção 4, 'Prospecção')",
  },
  "prospecting/agents": {
    classe: "fica_na_tela",
    motivo:
      "a prospecção é operação de campanha e o MCP de plataforma não tem ferramenta de prospecção (docs/fork/mcp-de-implantacao.md, seção 4, 'Prospecção')",
  },
  "prospecting/agents/chat": {
    classe: "fica_na_tela",
    motivo:
      "a prospecção é operação de campanha e o MCP de plataforma não tem ferramenta de prospecção (docs/fork/mcp-de-implantacao.md, seção 4, 'Prospecção')",
  },
  "prospecting/agents/prepare": {
    classe: "fica_na_tela",
    motivo:
      "a prospecção é operação de campanha e o MCP de plataforma não tem ferramenta de prospecção (docs/fork/mcp-de-implantacao.md, seção 4, 'Prospecção')",
  },
  "prospecting/agents/session": {
    classe: "fica_na_tela",
    motivo:
      "a prospecção é operação de campanha e o MCP de plataforma não tem ferramenta de prospecção (docs/fork/mcp-de-implantacao.md, seção 4, 'Prospecção')",
  },
  "prospecting/arquivo": {
    classe: "fica_na_tela",
    motivo:
      "a prospecção é operação de campanha e o MCP de plataforma não tem ferramenta de prospecção (docs/fork/mcp-de-implantacao.md, seção 4, 'Prospecção')",
  },
  "prospecting/importar": {
    classe: "fica_na_tela",
    motivo:
      "a prospecção é operação de campanha e o MCP de plataforma não tem ferramenta de prospecção (docs/fork/mcp-de-implantacao.md, seção 4, 'Prospecção')",
  },
  relatorios: { classe: "ferramenta", ferramentas: ["plataforma_garantir_relatorios"] },
  "relatorios/[id]": { classe: "ferramenta", ferramentas: ["plataforma_garantir_relatorios"] },
  "relatorios/calcular": { classe: "ferramenta", ferramentas: ["plataforma_ver_relatorios"] },
  // MIA-665: estavam em AINDA_SEM_CLASSE desde 01/12 com "pede decisão", mas a regra já estava escrita.
  "relatorios/exportar": {
    classe: "fica_na_tela",
    motivo:
      "a planilha sai linha a linha, com nome e telefone de cliente: linha do cliente não passa pelo MCP, como external-db/connections/[id]/recipes/preview (MIA-616). O relatório em si é plataforma_garantir_relatorios e plataforma_ver_relatorios",
  },
  "relatorios/lista": {
    classe: "fica_na_tela",
    motivo:
      "não grava: devolve linha a linha, com nome e telefone de cliente. Linha do cliente não passa pelo MCP, como external-db/connections/[id]/recipes/preview (MIA-616). O relatório em si é plataforma_garantir_relatorios e plataforma_ver_relatorios",
  },
  "relatorios/paineis": { classe: "ferramenta", ferramentas: ["plataforma_garantir_relatorios"] },
  "relatorios/paineis/[id]": {
    classe: "ferramenta",
    ferramentas: ["plataforma_garantir_relatorios"],
  },
  "relatorios/paineis/[id]/itens": {
    classe: "ferramenta",
    ferramentas: ["plataforma_garantir_relatorios"],
  },
  "relatorios/paineis/[id]/itens/[itemId]": {
    classe: "fica_na_tela",
    motivo:
      "o tamanho, a ordem e o que sai do painel são do cliente: o MCP só completa o que falta (docs/fork/mcp-de-implantacao.md, seção 3, plataforma_garantir_relatorios)",
  },
  // MIA-616: estava em AINDA_SEM_CLASSE desde 01/12.
  "relatorios/valores": {
    classe: "fica_na_tela",
    motivo:
      "só lê: os valores que existem num filtro do editor de relatórios, com a contagem de cada um, para a pessoa escolher. O relatório em si é plataforma_garantir_relatorios",
  },
  // MIA-605 (dívida 25, fatia configuração da empresa): campanhas, catálogo, links, propostas, prospecção e sons.
  "settings/campanhas": {
    classe: "fica_na_tela",
    motivo:
      "os padrões de campanha só pré-preenchem o formulário de campanha nova na tela (o único leitor fora da rota é hooks/campanhas/useConfiguracao.ts); o rascunho do MCP já grava o ritmo de cada campanha (plataforma_garantir_campanhas_de_whatsapp)",
  },
  "settings/catalogo": {
    classe: "ferramenta",
    ferramentas: ["plataforma_configurar_catalogo", "plataforma_ver_catalogo"],
  },
  // O campo `links_de_contato` de plataforma_configurar_empresa está no #202, que parte da fusão do #195.
  "settings/links-de-contato": { classe: "pendente", tarefa: "MIA-410" },
  "settings/proposals": {
    classe: "ferramenta",
    ferramentas: ["plataforma_configurar_propostas", "plataforma_ver_modelos_de_proposta"],
  },
  "settings/prospeccao": {
    classe: "fica_na_tela",
    motivo:
      "a voz e o vocabulário da campanha de prospecção, que o MCP não monta (docs/fork/mcp-de-implantacao.md, 1.120 e 1.124): o texto da abordagem é do cliente, na tela da campanha",
  },
  "settings/sons": {
    classe: "fica_na_tela",
    motivo:
      "o som do aviso é um arquivo de áudio enviado por formulário, que não cabe no JSON de uma chamada (o motivo de broadcasts/midia e ai/skills/import)",
  },
  // MIA-539: o título da tela Agenda, pela plataforma_garantir_tipos_de_agendamento (`titulo_da_agenda`).
  "settings/agenda-apresentacao": {
    classe: "ferramenta",
    ferramentas: ["plataforma_garantir_tipos_de_agendamento"],
  },
  "settings/api-tokens": { classe: "credencial", motivo: "emite token de API" },
  "settings/api-tokens/[id]/revoke": { classe: "credencial", motivo: "revoga token de API" },
  // MIA-553: as alíneas do art. 15, campo `art15`.
  "settings/art15": { classe: "ferramenta", ferramentas: ["plataforma_configurar_empresa"] },
  "settings/assinatura": {
    classe: "ferramenta",
    ferramentas: ["plataforma_configurar_atendimento"],
  },
  "settings/atendimento": {
    classe: "ferramenta",
    ferramentas: ["plataforma_configurar_atendimento"],
  },
  "settings/proposal-templates": {
    classe: "ferramenta",
    ferramentas: ["plataforma_importar_modelo_de_proposta"],
  },
  "settings/proposal-templates/importar": {
    classe: "ferramenta",
    ferramentas: ["plataforma_importar_modelo_de_proposta"],
  },
  // MIA-539: o PATCH é a plataforma_ajustar_modelo_de_proposta. O DELETE fica na tela: desativa a
  // cópia da empresa sem conferir as propostas em rascunho que ainda a usam (elas ficariam sem documento).
  "settings/proposal-templates/[slug]": {
    classe: "ferramenta",
    ferramentas: ["plataforma_ajustar_modelo_de_proposta", "plataforma_ver_modelos_de_proposta"],
  },
  "settings/routing": { classe: "ferramenta", ferramentas: ["plataforma_configurar_atendimento"] },
  "settings/routing/channels": {
    classe: "ferramenta",
    ferramentas: ["plataforma_configurar_canal"],
  },
  "settings/task-plans": {
    classe: "ferramenta",
    ferramentas: ["plataforma_garantir_planos_de_tarefa"],
  },
  "tags/vocabulario": { classe: "ferramenta", ferramentas: ["plataforma_garantir_etiquetas"] },
  tasks: { classe: "dia_a_dia", motivo: "criar uma tarefa de uma pessoa da equipe" },
  "tasks/[id]": { classe: "dia_a_dia", motivo: "editar ou apagar uma tarefa" },
  // MIA-605 (dívida 25): o conserto da equipe depois do convite. Revogar e cancelar convite pedem confirmação na entrada.
  "team/[user_id]": { classe: "ferramenta", ferramentas: ["plataforma_ajustar_equipe"] },
  "team/[user_id]/reactivate": { classe: "ferramenta", ferramentas: ["plataforma_ajustar_equipe"] },
  "team/[user_id]/revoke": { classe: "ferramenta", ferramentas: ["plataforma_ajustar_equipe"] },
  "team/[user_id]/role": { classe: "ferramenta", ferramentas: ["plataforma_ajustar_equipe"] },
  "team/invites/[id]/revoke": { classe: "ferramenta", ferramentas: ["plataforma_ajustar_equipe"] },
  // MIA-553: o menu e a tela inicial da pessoa (Equipe › Interface do membro).
  "team/[user_id]/interface": { classe: "ferramenta", ferramentas: ["plataforma_definir_tela_inicial"] },
  "team/invite": { classe: "ferramenta", ferramentas: ["plataforma_convidar_pessoas"] },
  "team/invites/[id]/link-curto": {
    classe: "ferramenta",
    ferramentas: ["plataforma_convidar_pessoas"],
  },
  "team/invites/[id]/resend": {
    classe: "ferramenta",
    ferramentas: ["plataforma_convidar_pessoas"],
  },
  "team/users": {
    classe: "fica_na_tela",
    motivo:
      "criar pessoa com senha provisória é acesso, e a resposta traria a senha; a equipe entra pelo convite (docs/fork/mcp-de-implantacao.md, 'Fica de fora por natureza')",
  },
  // MIA-665: estavam em AINDA_SEM_CLASSE desde 01/12 com "pede decisão", mas a regra já estava escrita.
  "system/update": {
    classe: "fica_na_tela",
    motivo:
      "o clique do dono para atualizar a instalação. Na MIA a versão sai pela implantação da noite (mia-implantacao), nunca pelo MCP",
  },
  "tenants/provision": {
    classe: "credencial",
    motivo:
      "um sistema de fora cria a organização e recebe a chave dsk_: chave é credencial",
  },
  vendas: { classe: "dia_a_dia", motivo: "registrar uma venda de um negócio ou de um contato" },
  "vendas/[id]": { classe: "dia_a_dia", motivo: "apagar uma venda registrada" },
  "voice/calls": { classe: "dia_a_dia", motivo: "ligar para um contato agora, pelo WhatsApp" },
  "voice/calls/[id]": { classe: "dia_a_dia", motivo: "desligar a ligação em andamento" },
  "voice/calls/[id]/accept": { classe: "dia_a_dia", motivo: "atender a ligação que está tocando" },
  "voice/calls/[id]/reject": { classe: "dia_a_dia", motivo: "recusar a ligação que está tocando" },
  "voice/calls/[id]/webrtc": {
    classe: "dia_a_dia",
    motivo: "a troca de oferta e resposta do áudio da ligação em andamento, no navegador",
  },
  // MIA-692: estava em AINDA_SEM_CLASSE desde 01/12 com "pede decisão"; classe do pacote da MIA-687.
  "voice/opt-in": {
    classe: "fica_na_tela",
    motivo:
      "ligar a voz é a empresa aceitar o risco de bloqueio da conta do WhatsApp: consentimento do cliente, dado por um gerente dele; a rota usa o cliente da sessão de propósito, para o RLS segurar papel e empresa",
  },
  "voice/sessions": {
    classe: "credencial",
    motivo:
      "desconectar o aparelho da chamada de voz: o par de parear (como channel-sessions/[id])",
  },
  "voice/sessions/pair": {
    classe: "credencial",
    motivo:
      "parear um segundo aparelho no número por QR Code: conectar número (docs/fork/mcp-de-implantacao.md, seção 4)",
  },
  "voip/trunk": {
    classe: "credencial",
    motivo: "o trunk SIP: endereço, usuário e senha do provedor de telefonia",
  },
  "webhook-sources": {
    classe: "ferramenta",
    ferramentas: ["plataforma_garantir_fonte_de_formulario"],
  },
  "webhook-sources/[id]": {
    classe: "ferramenta",
    ferramentas: ["plataforma_garantir_fonte_de_formulario"],
  },
};

/** Conjunto de nomes de ferramenta; `FERRAMENTA_POR_NOME` (um `Map`) serve. */
export type NomesDeFerramenta = { has(nome: string): boolean };

const ONDE = "lib/mcp-plataforma/cobertura-das-rotas.ts";

function casaPrefixo(rota: string, prefixo: string): boolean {
  return rota === prefixo || rota.startsWith(`${prefixo}/`);
}

/**
 * Confere uma árvore de rotas contra o mapa e devolve os problemas, um por
 * linha, cada um dizendo onde corrigir. Lista vazia é árvore coberta.
 */
export function julgarCoberturaDasRotas(entrada: {
  rotas: readonly string[];
  ferramentas: NomesDeFerramenta;
  prefixos?: readonly PrefixoDeInfraestrutura[];
  classes?: Readonly<Record<string, ClasseDaRota>>;
  semClasse?: readonly string[];
}): string[] {
  const prefixos = entrada.prefixos ?? PREFIXOS_DE_INFRAESTRUTURA;
  const classes = entrada.classes ?? CLASSE_DA_ROTA;
  const semClasse = entrada.semClasse ?? AINDA_SEM_CLASSE;
  const rotas = new Set(entrada.rotas);
  const congeladas = new Set(semClasse);
  const problemas: string[] = [];
  const infra = (r: string) => prefixos.some((p) => casaPrefixo(r, p.prefixo));

  for (const p of prefixos) {
    if (!p.motivo.trim())
      problemas.push(`Prefixo de infraestrutura "${p.prefixo}" sem motivo em ${ONDE}.`);
    if (![...rotas].some((r) => casaPrefixo(r, p.prefixo))) {
      problemas.push(
        `Prefixo de infraestrutura "${p.prefixo}" não casa com nenhuma rota de escrita: tire de PREFIXOS_DE_INFRAESTRUTURA em ${ONDE}.`,
      );
    }
  }

  for (const rota of [...rotas].sort()) {
    if (infra(rota) || rota in classes || congeladas.has(rota)) continue;
    problemas.push(
      `Rota nova de escrita sem classe: /api/v1/${rota}. Dê uma classe em CLASSE_DA_ROTA (${ONDE}): ` +
        `"ferramenta" com o nome da ferramenta do MCP de plataforma, "fica_na_tela" com motivo, ` +
        `"credencial", "dia_a_dia" ou "pendente" com o número da tarefa. Não ponha em AINDA_SEM_CLASSE: essa lista só diminui.`,
    );
  }

  for (const [rota, c] of Object.entries(classes)) {
    if (!rotas.has(rota)) {
      problemas.push(
        `CLASSE_DA_ROTA tem "${rota}", que não é rota de escrita em app/api/v1: tire de ${ONDE}.`,
      );
    } else if (infra(rota)) {
      problemas.push(
        `"${rota}" está em CLASSE_DA_ROTA e num prefixo de infraestrutura: fique com um só, em ${ONDE}.`,
      );
    }
    if (congeladas.has(rota)) {
      problemas.push(
        `"${rota}" ganhou classe: tire de AINDA_SEM_CLASSE (${ONDE}).`,
      );
    }
    if (c.classe === "ferramenta") {
      if (c.ferramentas.length === 0)
        problemas.push(`"${rota}" é "ferramenta" sem nenhum nome, em ${ONDE}.`);
      for (const nome of c.ferramentas) {
        if (!entrada.ferramentas.has(nome)) {
          problemas.push(
            `"${rota}" aponta a ferramenta "${nome}", que não existe em FERRAMENTA_POR_NOME (lib/mcp-plataforma/ferramentas.ts). Corrija o nome em ${ONDE}.`,
          );
        }
      }
    } else if (c.classe === "fica_na_tela" && !c.motivo.trim()) {
      problemas.push(`"${rota}" é "fica_na_tela" sem motivo, em ${ONDE}.`);
    } else if (c.classe === "pendente" && !/^MIA-\d+$/.test(c.tarefa)) {
      problemas.push(`"${rota}" é "pendente" sem o número da tarefa (MIA-123), em ${ONDE}.`);
    }
  }

  const vistas = new Set<string>();
  for (const rota of semClasse) {
    if (vistas.has(rota))
      problemas.push(`"${rota}" aparece duas vezes em AINDA_SEM_CLASSE (${ONDE}).`);
    vistas.add(rota);
    if (!rotas.has(rota)) {
      problemas.push(
        `AINDA_SEM_CLASSE tem "${rota}", que não é mais rota de escrita: tire de ${ONDE}.`,
      );
    } else if (infra(rota)) {
      problemas.push(
        `"${rota}" está em AINDA_SEM_CLASSE e num prefixo de infraestrutura: tire da lista, em ${ONDE}.`,
      );
    }
  }

  return problemas;
}

/**
 * As rotas de escrita que existiam em 01/12/2026 sem classe, congeladas. SÓ
 * DIMINUI: rota que ganha classe sai daqui. Rota nova não entra (o teste
 * confere cada uma contra `CONGELADAS_NA_ORIGEM`).
 */
export const AINDA_SEM_CLASSE: readonly string[] = [
  "channel-sessions/[id]/ai-access", // pede decisão
  "channel-sessions/[id]/negocio-da-conversa", // lacuna (ferramenta só no #202)
  "leads-da-meta", // lacuna (MIA-481)
  "leads-da-meta/formularios", // lacuna (MIA-481)
  "tabelas-de-valores", // ferramenta só no #209
  "tabelas-de-valores/[id]/importar", // ferramenta só no #209
];

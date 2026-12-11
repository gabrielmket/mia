/**
 * O CATÁLOGO DAS OPERAÇÕES DE PLATAFORMA — e o raio de cada uma (item E6).
 *
 * ── O problema que este arquivo resolve antes de existir código ───────────
 *
 * O MCP de hoje é POR ORGANIZAÇÃO: o token carrega um `organizationId` e um
 * papel, e todo erro dele acontece dentro de um cliente. Um token de
 * PLATAFORMA erra em todos — e mora num arquivo de configuração que qualquer
 * sessão carrega.
 *
 * A resposta não é "não fazer": implantar cliente hoje é tela por tela, e o que
 * se repete em toda implantação é sempre a mesma meia dúzia de atos. A resposta
 * é que ESCREVER seja nomeado, um ato por vez, e que LER seja livre.
 *
 * ── Por que no código, e não numa tabela ──────────────────────────────────
 *
 * Mesma razão do catálogo de módulos e do de navegação: o que uma operação FAZ
 * muda junto com o código que a executa. Uma tabela de catálogo envelheceria em
 * silêncio, e o sintoma seria um token autorizado a uma operação que já não é
 * mais aquela.
 */

// As operações das ferramentas de importação (docs/fork/mcp-de-migracao.md).
// O import vem de `./importacao/operacoes`, e não do índice da pasta, para a
// tela dos tokens não puxar os handlers junto.
import { OPERACOES_DE_IMPORTACAO } from "./importacao/operacoes";

/** Uma escrita que um token de plataforma pode receber, nominalmente. */
export interface OperacaoDePlataforma {
  /** O que vai gravado em `platform_api_tokens.operacoes`. */
  chave: string;
  /** Como aparece na tela de quem concede. */
  rotulo: string;
  /**
   * O ESTRAGO possível, em uma frase, escrito para quem vai marcar a caixinha.
   *
   * Não é a descrição da funcionalidade: é a resposta para "e se este token
   * vazar?". Quem concede acesso precisa ler isso, não "cria uma organização".
   */
  raio: string;
}

export const OPERACOES: readonly OperacaoDePlataforma[] = [
  {
    chave: "criar_cliente",
    rotulo: "Criar organização",
    raio:
      "Cria clientes novos na instalação. Um token vazado enche a lista de " +
      "organizações — e cada uma nasce com o dono que ele indicar.",
  },
  {
    chave: "liberar_modulo",
    rotulo: "Liberar ou tirar módulo",
    raio:
      "Liga e desliga módulo vendido em QUALQUER cliente. Desligar tira a tela " +
      "de quem pagou; ligar entrega o que não foi contratado.",
  },
  {
    chave: "lancar_credito",
    rotulo: "Lançar crédito na carteira",
    raio:
      "Põe e tira saldo de disparo de qualquer cliente. É dinheiro: crédito " +
      "lançado por engano vira mensagem enviada que ninguém pagou.",
  },
  {
    chave: "definir_preco",
    rotulo: "Definir preço por mensagem",
    raio:
      "Muda quanto cada mensagem custa ao cliente. Um valor errado aqui não " +
      "quebra nada na hora — aparece na fatura do mês, já cobrado.",
  },
  // ── IMPLANTAÇÃO DE CLIENTE (docs/fork/mcp-de-implantacao.md) ─────────────
  //
  // Três chaves, cortadas pelo TAMANHO DO ESTRAGO e não pela área do produto:
  // montar (não fala com ninguém de fora), pôr no ar (passa a falar com o
  // cliente final) e convidar (dá acesso às conversas a um e-mail). Um token de
  // quem só monta não consegue fazer nada conversar com cliente; quem publica é
  // outra caixinha, que pode ir num segundo token ou ficar com uma pessoa.
  {
    chave: "implantar_configuracao",
    rotulo: "Montar a configuração de um cliente",
    raio:
      "Grava dados da empresa, funis e etapas, catálogo e preços, etiquetas, memória, " +
      "conhecimento, agenda, respostas prontas, as regras de conversão DESLIGADAS, o " +
      "roteador de intenção DESLIGADO e os RASCUNHOS de agente, follow-up e " +
      "automação de QUALQUER cliente. Não publica nada, mas atenção: o agente que já " +
      "está no ar lê o catálogo, a memória e o conhecimento na hora. Um preço errado " +
      "gravado por este token vira preço errado dito ao cliente final. Também valem na " +
      "hora a distribuição do atendimento, o nome de quem fala na mensagem, a janela de " +
      "esfriando das etapas e o limiar de sentimento do agente (que decide quando a " +
      "conversa passa para uma pessoa). Também valem na hora: o bloqueio de afirmação " +
      "clínica de todos os agentes, o freio do passo \"a IA decide\" das automações, a " +
      "limpeza automática de mídia antiga (ligada, apaga mídia velha sem volta), os " +
      "planos de tarefa, as perguntas e a autorização de IA de uma fonte de formulário, a " +
      "coluna do cliente no banco externo, os dias da prospecção e guardar o histórico " +
      "de um número; e a pausa agendada, que cala um número (ou todos) por até 24 horas. " +
      "E os relatórios e o painel do segmento (montador de relatórios), compartilhados com a " +
      "equipe do cliente: toda a equipe passa a ver aqueles números, cada um só com o que já vê no CRM. " +
      // FORK MIA (.88): o assistente da MIA.
      "E o assistente da MIA: ligar e desligar por empresa e por papel, o limite de perguntas por dia e a base " +
      "própria, que toda a equipe do cliente passa a ler nas respostas do assistente. " +
      // FORK MIA (.108): a trava de robô.
      "E a trava de robô e o teto de respostas da IA: desligar ou afrouxar deixa a IA responder outro robô sem parar, " +
      "gastando IA, até alguém perceber. " +
      // FORK MIA (.109): o produto no negócio.
      "E a palavra do produto no negócio e as duas opções do funil: ligar \"pedir o produto no ganho\" faz a equipe deixar " +
      "de fechar como ganho o negócio sem item, e esconder o valor recorrente passa a contar o funil como avulso nas metas. " +
      // FORK MIA (MIA-469): os avisos da equipe do cliente.
      "E os avisos no WhatsApp da equipe (o de caso e o de agendamento): para onde vão e quem não recebe. O número que recebe vira " +
      "interno: o que chegar dele deixa de virar contato e atendimento. Ligar um aviso faz o sistema mandar WhatsApp à equipe do cliente. " +
      // FORK MIA (MIA-535): os setores de atendimento e os grupos das respostas prontas.
      "E os setores de atendimento e quem é de cada um: o roteamento lê na hora, e apagar um setor (só com confirmação) tira as pessoas dele. " +
      // FORK MIA (MIA-547): as campanhas de WhatsApp em rascunho.
      "E os RASCUNHOS de campanha de WhatsApp (texto, público, base legal e ritmo), os textos salvos de campanha e a lista de exclusão " +
      "das campanhas: nada é disparado (preparar e iniciar são de uma pessoa, na tela), mas o rascunho gravado é o que a empresa " +
      "dispara se não conferir; e o número posto na lista de exclusão deixa de receber campanha (tirar é só pela tela). " +
      // FORK MIA (MIA-552): o Broadcast oficial em rascunho e a apresentação do produto pela IA.
      "E os RASCUNHOS do Broadcast pelo número oficial (modelo e lista montada): nada é disparado nem cobrado (disparar e agendar são de uma " +
      "pessoa, na tela), mas o rascunho gravado é o que a empresa dispara se não conferir. E a apresentação de um produto pela IA: ligada, " +
      "o agente passa a mandar aquele texto quando apresenta o produto na conversa. " +
      // FORK MIA (MIA-424): a tabela de valores de negociação (9386).
      "E a tabela de valores de negociação (valor de partida e valor limite por procedimento): hoje nenhum agente a lê, " +
      "mas quando a negociação pelo agente chegar, um limite errado gravado aqui vira o preço que o agente aceita.",
  },
  {
    chave: "colocar_no_ar",
    rotulo: "Pôr no ar o que fala com o cliente final",
    raio:
      "Publica e pausa agente de IA, publica follow-up, liga automação, liga lembrete de " +
      "agenda e submete modelo de mensagem à Meta em QUALQUER cliente. É a operação que faz o sistema começar a " +
      "mandar mensagem para os clientes do cliente: um token vazado põe no ar um agente " +
      "com o texto que ele quiser, falando em nome da empresa. Também liga as regras de " +
      "conversão por etapa e a volta dos leads de formulário: o sistema passa a mandar " +
      "evento com dado dos clientes do cliente para a Meta e o Google Ads. E liga o " +
      "roteador de intenção, que passa a escolher o agente a cada mensagem do número e " +
      "a mover o negócio do cliente para o funil de destino da intenção. " +
      // FORK MIA (.108): desfazer a trava de robô devolve a IA a um contato.
      "E desfaz a trava de robô de uma conversa: a IA volta a mandar mensagem para aquele contato. " +
      // FORK MIA (S3): a chave da coexistência do WhatsApp.
      "E liga a coexistência do WhatsApp de uma empresa: ela passa a ver o botão de conectar pela API o número que já usa no " +
      "app WhatsApp Business, e a IA passa a atender por ele (quem conecta é a empresa, pela janela da Meta; desligar não " +
      "derruba o número já conectado).",
  },
  {
    chave: "convidar_equipe",
    rotulo: "Convidar pessoas para a equipe de um cliente",
    raio:
      "Manda e-mail de convite, com o papel que o token escolher, para entrar na empresa " +
      "de QUALQUER cliente. Quem aceita passa a ler as conversas e os dados dos clientes " +
      "daquela empresa. É a operação que entrega dado de terceiro, e a mais difícil de " +
      "desfazer: um token vazado convida um e-mail de fora como administrador. " +
      // FORK MIA (MIA-605): ajustar a equipe depois do convite.
      "E ajusta a equipe: troca o papel de quem já é membro (inclusive para administrador), devolve o acesso de quem foi " +
      "revogado, cancela convite e revoga o acesso de um membro (os dois últimos só com confirmação na chamada): um token " +
      "vazado promove a administrador quem já está na equipe, ou tira o acesso de quem atende.",
  },
  // O fluxo de convite que justificava a ausência desta operação foi atravessado
  // com o cuidado que a tela tem: papel conferido, expiração do convite e linha em
  // `team_invites` (que a tela lista e revoga), gravada antes de o e-mail sair.
  // Desde a 9020 o convite funciona também na empresa de demonstração. Ver
  // `lib/implantacao/equipe.ts`.
  //
  // FORK MIA (9031): o link dos painéis para o dono do negócio. Chave própria,
  // e não `convidar_equipe` nem `implantar_configuracao`, porque o estrago é
  // outro: não dá login a ninguém e não fala com o cliente final, mas abre os
  // NÚMEROS da empresa (faturamento, funil, metas) a quem tiver o endereço.
  {
    chave: "compartilhar_paineis",
    rotulo: "Criar e revogar o link dos painéis para o dono",
    raio:
      "Cria e revoga, em QUALQUER cliente, o endereço sem senha que mostra os painéis prontos da empresa " +
      "(resultado, meta, funil, atendimento, agenda, anúncios) a quem o tiver. Nenhum nome, telefone ou " +
      "conversa de cliente sai por ele, mas o faturamento e a meta saem, se o link mostrar valores: um token " +
      "vazado gera um link dos números de qualquer empresa, e quem o receber vê até a validade acabar ou " +
      "alguém revogar.",
  },
  // FORK MIA (.88): responder os chamados do assistente da MIA. Chave própria,
  // e não `implantar_configuracao`, porque o estrago é outro: não muda a
  // configuração de ninguém, mas FALA, em nome da Time Company, com a equipe do
  // cliente (no assistente, no sino e por e-mail).
  {
    chave: "responder_chamados",
    rotulo: "Responder os chamados do assistente",
    raio:
      "Responde e muda a situação dos chamados que as equipes de QUALQUER cliente abriram pelo assistente da MIA. " +
      "A resposta chega a quem abriu no assistente, no sino e por e-mail, em nome da Time Company: um token vazado " +
      "manda a qualquer pessoa que abriu chamado o texto que quiser, e marca como resolvido o que não foi.",
  },
  ...OPERACOES_DE_IMPORTACAO,
  // FORK MIA (.89): o disparo de e-mail marketing (docs/fork/email-marketing.md).
  // Duas chaves próprias, porque o estrago é outro: uma LIBERA envio para pessoas
  // (o aceite importado), a outra manda e-mail com o domínio do cliente (o teste).
  // Disparar a campanha não tem chave: é só pela tela, assinado por uma pessoa.
  {
    chave: "importar_consentimentos",
    rotulo: "Importar aceites de e-mail marketing",
    raio:
      "Grava, em QUALQUER cliente, que uma lista de pessoas aceitou receber e-mail marketing (com data, origem e evidência). " +
      "Aceite gravado libera o envio: um token vazado faz a empresa mandar e-mail para quem nunca pediu, em nome dela, e a " +
      "prova do aceite passa a ser o que o token escreveu. Descadastro não volta por aqui.",
  },
  {
    chave: "criar_campanha_de_email",
    rotulo: "Criar campanha de e-mail em rascunho e mandar o teste",
    raio:
      "Cria e edita rascunhos de campanha de e-mail em QUALQUER cliente e manda o TESTE (até 5 endereços por vez, só da equipe " +
      "daquele cliente ou de quem criou o token) pelo domínio verificado da empresa, com [TESTE] no assunto. Não dispara a " +
      "campanha: o envio é só pela tela, com a declaração da base legal assinada por uma pessoa da empresa.",
  },
  // FORK MIA (.90): a cobrança da jornada de assinatura (docs/fork/jornada-de-assinatura.md).
  // Três chaves, pelo estrago: mexer no que TODOS pagam (os planos), no que UMA
  // empresa paga (atribuir, link, prazo, isenção) e em QUEM ENTRA (os pedidos).
  {
    chave: "gerir_planos",
    rotulo: "Criar e ajustar os planos e os pacotes de crédito",
    raio:
      "Cria e ajusta os planos de QUALQUER cliente novo: preço, teste, limites, teto de IA, os módulos que cada plano liga, o preço do Broadcast, qual é o " +
      "do cadastro e quais aparecem na página de preços; e os pacotes de crédito por Pix. Ligar módulo num plano liga para todas as empresas dele na hora. " +
      "Um token vazado põe um plano de R$ 5 como padrão do cadastro ou dá Broadcast a quem não pagou por ele. Plano já assinado não muda de preço nem perde módulo. " +
      "Não mexe em cupom (é `gerir_cupons`).",
  },
  // FORK MIA (MIA-256): o cupom saiu de `gerir_planos`. Cupom é desconto: um
  // token que só ajusta plano não ganha, em silêncio, o poder de dar 100% off.
  {
    chave: "gerir_cupons",
    rotulo: "Criar, mudar e pausar cupons de desconto",
    raio:
      "Cria e muda cupons de desconto em % ou em R$, por quantas mensalidades quiser, ou de dias grátis, e o desconto no setup, em QUALQUER plano. " +
      "Um token vazado cria um cupom de 100% sem limite de usos e o divulga: todo cliente novo entra sem pagar. Não aplica cupom em cliente que já pagou " +
      "e não apaga cupom (só pausa).",
  },
  {
    chave: "gerir_cobranca",
    rotulo: "Atribuir plano, gerar link, dar prazo, isentar, parceiros e repasses",
    raio:
      "Atribui e troca o plano de QUALQUER empresa (inclusive o escondido, negociado), gera o link de pagamento dela, dá prazo de até 60 dias e torna isenta " +
      "(não paga e não tem limites). Desde a .98, cadastra parceiros e marca como pago o repasse que a Time já fez por fora, se a nota ou o recibo estiver anexado. Um token vazado isenta todo mundo ou põe uma empresa num plano que ela não contratou. Não marca mensalidade como paga e não manda dinheiro.",
  },
  {
    chave: "decidir_cadastro",
    rotulo: "Aprovar e recusar pedidos de cadastro",
    raio:
      "Aprova pedidos de cadastro (a empresa nasce e quem pediu vira administrador dela, com o teste começando) e recusa com o motivo, que vai por e-mail " +
      "a quem pediu. Um token vazado deixa entrar quem a Time não conferiu, gastando IA da plataforma no teste.",
  },
  // FORK MIA (.101): o raio-X do atendimento (docs/fork/raio-x-do-atendimento.md).
  // Chave própria: não mexe em cliente nenhum da MIA, mas gera o link que conecta
  // o WhatsApp de uma empresa à leitura da Time, publica o relatório para o dono e
  // derruba a conexão.
  {
    chave: "gerir_raio_x",
    rotulo: "Criar, publicar e encerrar o raio-X do atendimento",
    raio:
      "Cadastra raio-X de QUALQUER empresa e devolve o link que, aceito pelo dono, conecta o WhatsApp comercial dela à leitura da Time " +
      "(só leitura, mas a Time passa a ler as conversas dos clientes dela). Marca o relatório como revisado e gera o link do dono, que mostra " +
      "os números do atendimento a quem o tiver, sem login, até vencer ou ser revogado. E encerra: derruba a conexão e agenda a exclusão das " +
      "conversas. Um token vazado gera links de conexão em nome da Time e publica relatório que ninguém revisou de verdade.",
  },
  // FORK MIA (upstream 1.117, migration 9390, MIA-67): revogar a conexão de um
  // aplicativo (o ChatGPT) ao MCP da empresa. Chave própria: não monta nada e não
  // fala com ninguém, mas CORTA um acesso que a empresa deu. Criar conexão não tem
  // chave: só o administrador da empresa conecta, no aplicativo.
  {
    chave: "revogar_conexao_do_mcp",
    rotulo: "Revogar a conexão de um aplicativo ao MCP da empresa",
    raio:
      "Revoga, em QUALQUER cliente, a conexão de um aplicativo (como o ChatGPT) ao MCP da empresa, feita pelo OAuth: o aplicativo deixa de ler e de alterar " +
      "o CRM na hora, e o administrador da empresa precisa autorizar de novo. Um token vazado derruba as integrações de IA de todos os clientes. " +
      "Não cria conexão, não lê o token e não mexe nos tokens colados à mão.",
  },
  // FORK MIA (upstream 1.118, migration 9416, MIA-79): o módulo OPCIONAL do
  // upstream por empresa. Chave própria, e não `liberar_modulo` (o módulo
  // VENDIDO do fork): um token que já tinha aquela não ganha esta em silêncio.
  // Na tela do upstream, só o admin de plataforma decide.
  {
    chave: "gerir_modulo_opcional",
    rotulo: "Ligar ou desligar módulo opcional por empresa",
    raio:
      "Desliga (ou devolve ao padrão) um módulo opcional da instalação em QUALQUER cliente: as telas e as rotas do módulo somem para a equipe da empresa e o que ele faz " +
      "sozinho para (a IA deixa de seguir os fluxos de atendimento, a fila de ligações some). Um token vazado tira recurso de todos os clientes. " +
      "Não apaga dado, não liga nada na instalação e não mexe nos módulos vendidos.",
  },
  // FORK MIA (MIA-99): o preço que a META cobra por mensagem (docs/fork/consumo-de-ia.md,
  // seção 9). Chave própria, e não `definir_preco`: aquela muda o que UM cliente paga;
  // esta, o custo de TODOS, que é outro estrago.
  {
    chave: "definir_custo_da_meta",
    rotulo: "Definir o preço que a Meta cobra por mensagem",
    raio:
      "Muda o preço de CUSTO de cada categoria de mensagem da Meta, que entra no custo de QUALQUER cliente nas telas da plataforma a partir de agora (o mês fechado não muda). " +
      "Um token vazado faz o custo e a margem de todos os clientes parecerem outros, e quem decide preço por esses números decide errado. " +
      "Não muda o que nenhum cliente paga, não envia mensagem e não apaga preço.",
  },
  // FORK MIA (MIA-309): o teto de IA de uma empresa (`ai_budgets`, o freio de
  // emergência). Chave própria e de DINHEIRO: decide quanto a plataforma gasta
  // com a IA de um cliente e se essa IA para. Fica só no token do Gabriel.
  {
    chave: "definir_teto_de_ia",
    rotulo: "Definir o teto mensal de IA de uma empresa",
    raio:
      "Muda, em QUALQUER cliente, o teto mensal de gasto de IA (em dólar), o limiar do aviso e o modo: só acompanhar, avisar ou PARAR a IA no teto. É dinheiro e é atendimento: " +
      "um token vazado tira o freio de todas as empresas (a IA gasta sem limite, na conta da plataforma) ou arma a parada com um teto baixo, e a IA deixa de responder aos clientes " +
      "do cliente quando a carência de 72 horas acabar (ou na hora, se ele renunciar a ela). Não muda o teto do plano, não cobra nada e não apaga histórico de gasto. Marque só no token do Gabriel.",
  },
  // FORK MIA (MIA-546): dar baixa num incidente (Admin › Incidentes). Chave própria:
  // não muda nada de cliente nenhum, mas tira da lista um alerta que a Time precisa ver.
  {
    chave: "resolver_incidentes",
    rotulo: "Dar baixa em incidente",
    raio:
      "Marca como resolvido, com a nota de resolução, incidente de QUALQUER cliente ou da própria instalação (Admin › Incidentes). Não conserta nada " +
      "e não fala com ninguém: um token vazado tira da lista um problema que continua acontecendo, e a Time deixa de olhar para ele.",
  },
] as const;

const POR_CHAVE = new Map(OPERACOES.map((o) => [o.chave, o]));

export function operacaoPorChave(chave: string): OperacaoDePlataforma | null {
  return POR_CHAVE.get(chave) ?? null;
}

/**
 * Este token pode executar esta escrita?
 *
 * ⚠️ Lista BRANCA, e sem caso especial de "tudo". Um `if (operacoes.includes
 * ("*"))` aqui seria o atalho que todo mundo usa no primeiro token, e a partir
 * dele a lista deixaria de significar coisa alguma.
 *
 * Operação desconhecida devolve `false`: um token que carrega uma chave que o
 * código não reconhece mais (renomeada, removida) não herda permissão por
 * dúvida.
 */
export function podeExecutar(operacoes: readonly string[], chave: string): boolean {
  if (!POR_CHAVE.has(chave)) return false;
  return operacoes.includes(chave);
}

/** As chaves que o código conhece — para a tela oferecer e o schema validar. */
export const CHAVES_DE_OPERACAO: readonly string[] = OPERACOES.map((o) => o.chave);

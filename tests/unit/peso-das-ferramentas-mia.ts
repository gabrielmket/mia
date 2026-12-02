/**
 * FORK MIA (MIA-400): O QUE O FORK SOMA AOS TETOS DE PESO DAS FERRAMENTAS.
 *
 * `tests/unit/peso-das-ferramentas.test.ts` é do upstream. A tabela `TETO_DO_UPSTREAM` e o
 * `TETO_TOTAL` dele ficam como ele escreve, com os números dele. O fork pesa diferente em
 * dois pontos: tem ferramentas que o upstream não tem e estende a descrição (ou tira campos)
 * de algumas dele. Esse acréscimo mora AQUI, uma entrada por ferramenta, cada uma com o motivo.
 *
 * O teste usa `comOFork(TETO_DO_UPSTREAM)` como teto de cada ferramenta e
 * `TETO_TOTAL + PESO_DO_FORK` como teto da soma. Na fusão do upstream:
 *  - conflito em `peso-das-ferramentas.test.ts`: fique com o lado do upstream e recoloque as
 *    4 linhas `FORK MIA (MIA-400)` (o import, o nome `TETO_DO_UPSTREAM`, o `const TETO` e o
 *    `+ PESO_DO_FORK` na soma). Não refaça conta nenhuma;
 *  - o upstream mexeu numa ferramenta deste mapa (subiu a sala do `crm_book_appointment`, por
 *    exemplo): o acréscimo daqui vai por cima do número novo dele, sozinho;
 *  - o teste reprovou numa ferramenta daqui: a medida do fork mudou. Ajuste o acréscimo e o motivo
 *    AQUI, nunca o número do upstream. A tabela sugerida na mensagem de erro traz o peso MEDIDO,
 *    com o fork dentro: nas linhas deste mapa, tire o acréscimo antes de comparar com a do upstream.
 *
 * `tokens` é o que o fork soma ao teto do upstream (negativo quando o fork tira peso). Na
 * ferramenta que só o fork tem, é o teto inteiro.
 */

type Teto = { tokens: number; motivo: string };

const SO_DO_FORK = "FORK MIA: ferramenta só do fork";

export const ACRESCIMOS_DO_FORK: Readonly<Record<string, Teto>> = {
  // Ferramentas só do fork (B2B, passagem ao comercial, obrigações, documentos): +1854.
  "crm_registrar_empresa_do_contato": { tokens: 312, motivo: `${SO_DO_FORK}: a empresa do contato (CRM B2B)` },
  "crm_passar_para_o_comercial": { tokens: 682, motivo: `${SO_DO_FORK}: a passagem do lead qualificado ao comercial, com o resumo da qualificação` },
  "crm_listar_obrigacoes_pendentes": { tokens: 280, motivo: `${SO_DO_FORK}: as obrigações pendentes do contato` },
  "crm_propor_recebimento_de_documento": { tokens: 580, motivo: `${SO_DO_FORK}: o documento recebido do contato vira proposta para a equipe conferir` },

  // Descrições do upstream que o fork estende: +174.
  "crm_propose_contact_field": {
    tokens: 33,
    motivo: "FORK MIA: +33 do e-mail gravado direto no cadastro (`gravado: true`), que a IA precisa saber para não dizer que alguém vai conferir",
  },
  "crm_find_and_book_appointment": {
    tokens: 15,
    motivo: "FORK MIA: +15 do e-mail que o CLIENTE informa para o convite (vai para a ficha e para o Google)",
  },
  "crm_book_appointment": {
    tokens: 126,
    motivo: "FORK MIA: +126 do resumo da qualificação na anotação (o vendedor recebe o que a IA apurou) e do e-mail do cliente para o convite",
  },

  // O que o fork tira: -79.
  "crm_save_ai_agent_draft": {
    tokens: -79,
    motivo:
      "FORK MIA: -75 sem `provedor` e `modelo` (a IA é da plataforma, MIA-115), medido contra os 1015 de então, e -4 do provedor aimlapi que o upstream pôs no enum de `provedor`, que no fork não existe",
  },
};

/** O que o fork soma ao `TETO_TOTAL` do upstream: a soma das entradas do mapa. */
export const PESO_DO_FORK: number = Object.values(ACRESCIMOS_DO_FORK).reduce((soma, a) => soma + a.tokens, 0);

/** A tabela do upstream com o mapa do fork por cima. Não muda a do upstream. */
export function comOFork(tetoDoUpstream: Readonly<Record<string, Teto>>): Readonly<Record<string, Teto>> {
  const teto: Record<string, Teto> = { ...tetoDoUpstream };
  for (const [chave, acrescimo] of Object.entries(ACRESCIMOS_DO_FORK)) {
    const doUpstream = tetoDoUpstream[chave];
    const tokens = (doUpstream?.tokens ?? 0) + acrescimo.tokens;
    // Acréscimo negativo sem ferramenta do upstream por baixo: o upstream apagou ou renomeou
    // a ferramenta, e a entrada daqui ficou sem chão.
    if (tokens <= 0) {
      throw new Error(`peso-das-ferramentas-mia.ts: ${chave} fica com teto ${tokens}; o upstream tirou a ferramenta? Apague ou renomeie a entrada.`);
    }
    teto[chave] = {
      tokens,
      motivo: doUpstream === undefined ? acrescimo.motivo : `${doUpstream.motivo} · ${acrescimo.motivo}`,
    };
  }
  return teto;
}

/*
 * Histórico (antes da MIA-400 a conta do fork era refeita à mão em cada fusão, dentro do arquivo
 * do upstream):
 *  - fusão da v1.107: a diferença do fork medida em +2027 (32639 contra 30612 do upstream),
 *    +1854 das quatro ferramentas e +173 das descrições estendidas; na v1.116, a CI mediu 1 token
 *    a mais (42237 contra 42236 da conta), e a diferença ficou em +2028;
 *  - fusões da v1.117 a v1.124: o teto do fork era o do upstream + 2028 (49559 = 47531 + 2028
 *    na v1.124);
 *  - versão .116 (MIA-115): -75 em `crm_save_ai_agent_draft` (1015 → 940), 49484;
 *  - fusão da v1.126: os +4 do aimlapi no enum de `crm_save_ai_agent_draft` não entraram no
 *    fork (ele não oferece provedor);
 *  - fusões da v1.125 a v1.129: o teto do fork seguia cada acréscimo do upstream somado à mão,
 *    até 50479 = 49935 + 544. Com este mapa: 48530 do upstream + 1949 do fork = 50479.
 */

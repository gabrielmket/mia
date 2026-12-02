/**
 * FORK MIA — o que é nosso na cópia do titular (LGPD art. 18, II), fora do coletor
 * do upstream (`lib/lgpd/export-collector.ts`). Dívida 1 da MIA-137 (MIA-470).
 *
 * Aqui moram os tipos e as leituras das seções que só a MIA tem: documentos e
 * obrigações (9018), e-mail marketing (9061, 9062), o histórico do assistente
 * (9050 a 9052), o traço do turno (9047), a cópia do parceiro de indicação (.98) e a
 * dos dados de cobrança da empresa cliente (.99). No coletor fica uma chamada por
 * ponto, com uma marca `FORK MIA`.
 *
 * ═══ Por que a tabela chega aqui como função, e não pelo nome ═══
 *
 * As cercas de LGPD (`tests/unit/lgpd-exporta-o-que-redige.test.ts` e
 * `tests/unit/lgpd-empresa-redigida-exporta.test.ts`) acham as tabelas que a cópia
 * visita pelo `.from("<nome>")` LITERAL no texto do coletor. Por isso quem chama
 * passa `() => admin.from("<nome>")` e este arquivo monta a consulta em cima: a
 * declaração de quais tabelas a cópia visita continua no coletor, onde as cercas
 * olham, e a lógica mora aqui. É o mesmo padrão do `lePaginado` do upstream no
 * próprio coletor ("a tabela entra por `.from` literal em quem chama, não por
 * parâmetro"). Um `.from("...")` escrito aqui ficaria invisível para as cercas.
 *
 * A saída é a de antes, campo por campo e na mesma ordem:
 * `tests/unit/lgpd-export-mia-saida-identica.test.ts` compara com o dourado gerado
 * antes da mudança. Mudar o que a cópia entrega é decisão do dono, não deste arquivo.
 */

import type { SupabaseClient } from "@supabase/supabase-js";

import { logger } from "@/lib/logger";
import { clientesDoParceiro } from "@/lib/parceiros/banco";

/** Uma tabela, já escolhida por quem chama: `() => admin.from("<nome>")`. */
export type TabelaDaCopia = () => ReturnType<SupabaseClient["from"]>;

/** O que toda leitura do titular recebe. Sem contato, a seção sai vazia. */
interface TitularDaCopia {
  organizationId: string;
  contactId: string | null;
  requestId: string;
}

// ---------------------------------------------------------------------------
// Tipos
// ---------------------------------------------------------------------------

/** A linha de `mia_obrigacoes` como o relatório de acesso a lê. */
interface LinhaDeObrigacaoExportada {
  id: string;
  nome: string;
  categoria: string;
  lead_id: string | null;
  contact_id: string | null;
  quem_entrega: string;
  recorrencia: string;
  pedido_em: string | null;
  prazo_em: string | null;
  recebido_em: string | null;
  valido_ate: string | null;
  proxima_em: string | null;
  feita_em: string | null;
  ciclo: number;
  arquivo_nome: string | null;
  arquivo_mime: string | null;
  observacao: string | null;
  created_at: string;
}

/** Um documento ou atividade do titular, com o histórico dele (migration 9018). */
export interface ObrigacaoExportada extends Omit<LinhaDeObrigacaoExportada, "contact_id"> {
  /** O item é da própria pessoa, ou de um negócio dela. */
  ligado_a: "contato" | "negocio";
  ciclos: Array<{
    ciclo: number;
    como: string;
    pedido_em: string | null;
    recebido_em: string | null;
    valido_ate: string | null;
    proxima_em: string | null;
    feita_em: string | null;
    arquivo_nome: string | null;
    encerrado_em: string;
  }>;
  propostas: Array<{ arquivo_nome: string | null; situacao: string; created_at: string; decidida_em: string | null }>;
}

/**
 * (.89) Um e-mail de marketing que chegou (ou foi tentado) ao titular (migration
 * 9062), com a campanha, o que aconteceu e os cliques de gente (o do robô de
 * segurança fica de fora, como na tela).
 */
export interface EmailDeMarketingExportado {
  campanha: string | null;
  assunto: string | null;
  email: string | null;
  status: string;
  motivo: string | null;
  enviado_em: string | null;
  entregue_em: string | null;
  rejeitado_em: string | null;
  rejeicao_tipo: string | null;
  reclamacao_em: string | null;
  primeira_abertura_em: string | null;
  aberturas: number;
  descadastrado_em: string | null;
  cliques: Array<{ url: string | null; clicado_em: string }>;
}

/** (.89) Um aceite ou uma recusa de e-mail marketing do titular (migration 9061). */
export interface ConsentimentoDeEmailExportado {
  tipo: string;
  ocorrido_em: string;
  origem: string | null;
  versao_do_texto: string | null;
  texto_aceito: string | null;
  aceitou_medicao: boolean | null;
  evidencia: string | null;
  registrado_pelo: string;
}

/** (9047) Um turno do agente com o titular, como a cópia o entrega. */
export interface TracoDoTurnoExportado {
  id: string;
  created_at: string | null;
  agent_id: string | null;
  model: string | null;
  status: string;
  abort_reason: string | null;
  error_message: string | null;
  messages_sent: number;
  ferramentas: unknown;
}

/** (9050/9051/9052) Uma mensagem do assistente da MIA que cita o titular. */
export interface MensagemDoAssistenteExportada {
  tipo: string;
  texto: string;
  tela: string | null;
  created_at: string;
}

/**
 * As seções da MIA no `ExportPayload` do upstream (`export-collector.ts` o estende
 * com esta interface). Todas opcionais: o tipo é montado à mão nos testes de PDF, e
 * payload gerado antes de cada uma não a tem.
 */
export interface SecoesDaMiaNoExport {
  /**
   * Os documentos e as obrigações do titular (migration 9018): os itens ligados a
   * ele e os dos negócios dele, com o histórico dos ciclos e as propostas que o
   * agente registrou a partir de arquivos que ele mandou. A anonimização apaga os
   * itens dele e o arquivo de todos; o que se apaga a pedido dele é o que se entrega
   * a pedido dele (Art. 18 II). O arquivo entra como METADADO (nome e formato): o
   * export é `data.json` + `report.pdf`.
   */
  obrigacoes?: ObrigacaoExportada[];
  /**
   * (.89) Os e-mails de marketing que chegaram a ele e o registro de cada aceite e
   * recusa (migrations 9061 e 9062). A anonimização (9064) apaga o endereço legível
   * e a origem e a evidência dos registros; o que se apaga a pedido dele é o que se
   * entrega a pedido dele (Art. 18 II).
   */
  emails_de_marketing?: EmailDeMarketingExportado[];
  consentimentos_de_email?: ConsentimentoDeEmailExportado[];
  /**
   * (9047) O traço de cada turno do agente com o titular (0721 do upstream):
   * quando, qual agente e modelo, como terminou, quantas mensagens saíram e as
   * ferramentas chamadas, com o texto de erro do turno e de cada ferramenta. A
   * anonimização (9047) apaga esses textos de erro; o que se apaga a pedido dele é o
   * que se entrega a pedido dele (Art. 18 II). Pelo contato e pelas conversas dele,
   * como a redação.
   */
  tracos_do_turno?: TracoDoTurnoExportado[];
  /**
   * (9050/9051/9052) As mensagens do assistente da MIA que citam o titular
   * (`mia_assistente_citacoes`, o índice da lista `contatos`): a pergunta de alguém
   * da equipe e a resposta do assistente, com a data e a tela. A anonimização (9051)
   * apaga esse texto; o que se apaga a pedido dele é o que se entrega a pedido dele
   * (Art. 18 II). É conversa interna da equipe com a IA, como a do caso: vai no
   * relatório e não no arquivo do titular (`SECOES_DA_EQUIPE`).
   */
  assistente_da_mia?: MensagemDoAssistenteExportada[];
}

// ---------------------------------------------------------------------------
// 9050, 9051, 9052 — o histórico do assistente da MIA
// ---------------------------------------------------------------------------

/**
 * O histórico do assistente da MIA que cita o titular, pelo MESMO alcance da
 * anonimização: as citações dele (`mia_assistente_citacoes`, o índice da lista
 * `contatos` da mensagem), por igualdade de `contact_id` como toda outra seção do
 * coletor, e depois as mensagens citadas. É a outra metade do par que
 * `tests/unit/lgpd-exporta-o-que-redige.test.ts` deriva da fonte.
 */
export async function assistenteDaMiaDoTitular(
  { organizationId, contactId, requestId }: TitularDaCopia,
  tabelas: { citacoes: TabelaDaCopia; mensagens: TabelaDaCopia },
): Promise<MensagemDoAssistenteExportada[]> {
  const assistente_da_mia: MensagemDoAssistenteExportada[] = [];
  if (contactId) {
    const citacoes = await tabelas
      .citacoes()
      .select("mensagem_id")
      .eq("organization_id", organizationId)
      .eq("contact_id", contactId)
      .limit(500);
    if (citacoes.error) {
      logger.warn("[lgpd-export-worker] assistente_da_mia citacoes load failed", { request_id: requestId, error: citacoes.error.message });
    }
    const idsCitados = [...new Set(((citacoes.data ?? []) as Array<{ mensagem_id: string }>).map((c) => c.mensagem_id))];
    for (let batch = 0; batch < idsCitados.length; batch += 100) {
      const { data, error } = await tabelas
        .mensagens()
        .select("tipo, texto, tela, created_at")
        .eq("organization_id", organizationId)
        .in("id", idsCitados.slice(batch, batch + 100))
        .order("created_at", { ascending: true });
      if (error) {
        logger.warn("[lgpd-export-worker] assistente_da_mia load failed", { request_id: requestId, error: error.message });
        break;
      }
      assistente_da_mia.push(...((data ?? []) as MensagemDoAssistenteExportada[]));
    }
    assistente_da_mia.sort((a, b) => (a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : 0));
  }
  return assistente_da_mia;
}

// ---------------------------------------------------------------------------
// 9018 — documentos e obrigações
// ---------------------------------------------------------------------------

/**
 * Documentos e obrigações (migration 9018). O MESMO escopo que o gatilho de
 * anonimização usa (`fn_mia_obrigacoes_do_contato_anonimizado`): os itens ligados à
 * pessoa e os dos negócios dela. É a outra metade do par que
 * `tests/unit/lgpd-exporta-o-que-redige.test.ts` deriva da fonte.
 */
export async function obrigacoesDoTitular(
  { organizationId, contactId, requestId, leadIds }: TitularDaCopia & { leadIds: string[] },
  tabelas: { obrigacoes: TabelaDaCopia; ciclos: TabelaDaCopia; propostas: TabelaDaCopia },
): Promise<ObrigacaoExportada[]> {
  const obrigacoes: ObrigacaoExportada[] = [];
  if (contactId) {
    const linhas: LinhaDeObrigacaoExportada[] = [];
    const doContato = await tabelas
      .obrigacoes()
      .select("id, nome, categoria, lead_id, contact_id, quem_entrega, recorrencia, pedido_em, prazo_em, recebido_em, valido_ate, proxima_em, feita_em, ciclo, arquivo_nome, arquivo_mime, observacao, created_at")
      .eq("organization_id", organizationId)
      .eq("contact_id", contactId)
      .order("created_at", { ascending: true })
      .limit(500);
    if (doContato.error) {
      logger.warn("[lgpd-export-worker] obrigacoes load failed", { request_id: requestId, error: doContato.error.message });
    } else {
      linhas.push(...((doContato.data ?? []) as LinhaDeObrigacaoExportada[]));
    }
    for (let batch = 0; batch < leadIds.length; batch += 100) {
      const dosNegocios = await tabelas
        .obrigacoes()
        .select("id, nome, categoria, lead_id, contact_id, quem_entrega, recorrencia, pedido_em, prazo_em, recebido_em, valido_ate, proxima_em, feita_em, ciclo, arquivo_nome, arquivo_mime, observacao, created_at")
        .eq("organization_id", organizationId)
        .in("lead_id", leadIds.slice(batch, batch + 100))
        .limit(500);
      if (dosNegocios.error) {
        logger.warn("[lgpd-export-worker] obrigacoes dos negocios load failed", { request_id: requestId, error: dosNegocios.error.message });
        break;
      }
      for (const linha of (dosNegocios.data ?? []) as LinhaDeObrigacaoExportada[]) {
        if (!linhas.some((l) => l.id === linha.id)) linhas.push(linha);
      }
    }
    const idsDasObrigacoes = linhas.map((l) => l.id);
    const ciclosPorItem = new Map<string, ObrigacaoExportada["ciclos"]>();
    for (let batch = 0; batch < idsDasObrigacoes.length; batch += 100) {
      const { data, error } = await tabelas
        .ciclos()
        .select("obrigacao_id, ciclo, como, pedido_em, recebido_em, valido_ate, proxima_em, feita_em, arquivo_nome, encerrado_em")
        .eq("organization_id", organizationId)
        .in("obrigacao_id", idsDasObrigacoes.slice(batch, batch + 100))
        .order("ciclo", { ascending: true });
      if (error) {
        logger.warn("[lgpd-export-worker] ciclos de obrigacao load failed", { request_id: requestId, error: error.message });
        break;
      }
      for (const { obrigacao_id: item, ...ciclo } of (data ?? []) as Array<ObrigacaoExportada["ciclos"][number] & { obrigacao_id: string }>) {
        ciclosPorItem.set(item, [...(ciclosPorItem.get(item) ?? []), ciclo]);
      }
    }
    const propostasPorItem = new Map<string, ObrigacaoExportada["propostas"]>();
    const propostasDoContato = await tabelas
      .propostas()
      .select("obrigacao_id, arquivo_nome, situacao, created_at, decidida_em")
      .eq("organization_id", organizationId)
      .eq("contact_id", contactId)
      .order("created_at", { ascending: true })
      .limit(500);
    if (propostasDoContato.error) {
      logger.warn("[lgpd-export-worker] propostas de obrigacao load failed", { request_id: requestId, error: propostasDoContato.error.message });
    } else {
      for (const { obrigacao_id: item, ...proposta } of (propostasDoContato.data ?? []) as Array<ObrigacaoExportada["propostas"][number] & { obrigacao_id: string }>) {
        propostasPorItem.set(item, [...(propostasPorItem.get(item) ?? []), proposta]);
      }
    }
    for (const { contact_id: doTitular, ...linha } of linhas) {
      obrigacoes.push({
        ...linha,
        ligado_a: doTitular === contactId ? "contato" : "negocio",
        ciclos: ciclosPorItem.get(linha.id) ?? [],
        propostas: propostasPorItem.get(linha.id) ?? [],
      });
    }
  }
  return obrigacoes;
}

// ---------------------------------------------------------------------------
// .89 — e-mail marketing (migrations 9061 e 9062)
// ---------------------------------------------------------------------------

/**
 * O e-mail marketing (migrations 9061 e 9062). O MESMO escopo do gatilho de
 * anonimização (`fn_mia_redigir_email_marketing_do_contato_anonimizado`): as linhas
 * com o `contact_id` do titular. A campanha vem pelo nome e o clique pelo endereço
 * do link; quem registrou (o id da pessoa da equipe) não sai.
 */
export async function emailMarketingDoTitular(
  { organizationId, contactId, requestId }: TitularDaCopia,
  tabelas: {
    destinatarios: TabelaDaCopia;
    campanhas: TabelaDaCopia;
    cliques: TabelaDaCopia;
    links: TabelaDaCopia;
    consentimentos: TabelaDaCopia;
  },
): Promise<{ emails_de_marketing: EmailDeMarketingExportado[]; consentimentos_de_email: ConsentimentoDeEmailExportado[] }> {
  const emails_de_marketing: EmailDeMarketingExportado[] = [];
  const consentimentos_de_email: ConsentimentoDeEmailExportado[] = [];
  if (contactId) {
    const recebidos = await tabelas
      .destinatarios()
      .select(
        "id, campanha_id, email, status, motivo, enviado_em, entregue_em, rejeitado_em, rejeicao_tipo, reclamacao_em, primeira_abertura_em, aberturas, descadastrado_em, created_at",
      )
      .eq("organization_id", organizationId)
      .eq("contact_id", contactId)
      .order("created_at", { ascending: false })
      .limit(500);
    if (recebidos.error) {
      logger.warn("[lgpd-export-worker] emails de marketing load failed", { request_id: requestId, error: recebidos.error.message });
    } else {
      const linhas = (recebidos.data ?? []) as Array<Record<string, unknown>>;
      const idsDasCampanhas = [...new Set(linhas.map((l) => String(l.campanha_id)))];
      const idsDosEnvios = linhas.map((l) => String(l.id));
      const campanhas = new Map<string, { nome: string | null; assunto: string | null }>();
      if (idsDasCampanhas.length > 0) {
        const { data } = await tabelas
          .campanhas()
          .select("id, nome, assunto")
          .eq("organization_id", organizationId)
          .in("id", idsDasCampanhas.slice(0, 500));
        for (const c of (data ?? []) as Array<{ id: string; nome: string | null; assunto: string | null }>) {
          campanhas.set(c.id, { nome: c.nome, assunto: c.assunto });
        }
      }
      const cliquesPorEnvio = new Map<string, Array<{ link_id: string; clicado_em: string }>>();
      for (let batch = 0; batch < idsDosEnvios.length; batch += 100) {
        const { data, error } = await tabelas
          .cliques()
          .select("destinatario_id, link_id, clicado_em")
          .eq("organization_id", organizationId)
          .eq("robo", false)
          .in("destinatario_id", idsDosEnvios.slice(batch, batch + 100))
          .limit(1000);
        if (error) {
          logger.warn("[lgpd-export-worker] cliques de e-mail load failed", { request_id: requestId, error: error.message });
          break;
        }
        for (const c of (data ?? []) as Array<{ destinatario_id: string; link_id: string; clicado_em: string }>) {
          cliquesPorEnvio.set(c.destinatario_id, [...(cliquesPorEnvio.get(c.destinatario_id) ?? []), c]);
        }
      }
      const idsDosLinks = [...new Set([...cliquesPorEnvio.values()].flat().map((c) => c.link_id))];
      const urlDoLink = new Map<string, string>();
      if (idsDosLinks.length > 0) {
        const { data } = await tabelas
          .links()
          .select("id, url")
          .eq("organization_id", organizationId)
          .in("id", idsDosLinks.slice(0, 500));
        for (const l of (data ?? []) as Array<{ id: string; url: string }>) urlDoLink.set(l.id, l.url);
      }
      for (const l of linhas) {
        const campanha = campanhas.get(String(l.campanha_id));
        emails_de_marketing.push({
          campanha: campanha?.nome ?? null,
          assunto: campanha?.assunto ?? null,
          email: (l.email as string | null) ?? null,
          status: String(l.status),
          motivo: (l.motivo as string | null) ?? null,
          enviado_em: (l.enviado_em as string | null) ?? null,
          entregue_em: (l.entregue_em as string | null) ?? null,
          rejeitado_em: (l.rejeitado_em as string | null) ?? null,
          rejeicao_tipo: (l.rejeicao_tipo as string | null) ?? null,
          reclamacao_em: (l.reclamacao_em as string | null) ?? null,
          primeira_abertura_em: (l.primeira_abertura_em as string | null) ?? null,
          aberturas: Number(l.aberturas ?? 0),
          descadastrado_em: (l.descadastrado_em as string | null) ?? null,
          cliques: (cliquesPorEnvio.get(String(l.id)) ?? []).map((c) => ({ url: urlDoLink.get(c.link_id) ?? null, clicado_em: c.clicado_em })),
        });
      }
    }
    const registros = await tabelas
      .consentimentos()
      .select("tipo, ocorrido_em, origem, versao_do_texto, texto_aceito, aceitou_medicao, evidencia, registrado_pelo")
      .eq("organization_id", organizationId)
      .eq("contact_id", contactId)
      .order("ocorrido_em", { ascending: true })
      .limit(500);
    if (registros.error) {
      logger.warn("[lgpd-export-worker] consentimentos de email load failed", { request_id: requestId, error: registros.error.message });
    } else {
      consentimentos_de_email.push(...((registros.data ?? []) as ConsentimentoDeEmailExportado[]));
    }
  }
  return { emails_de_marketing, consentimentos_de_email };
}

// ---------------------------------------------------------------------------
// 9047 — o traço do turno
// ---------------------------------------------------------------------------

/** O `lePaginado` do coletor: lê de 500 em 500 e LANÇA no erro, como ele. */
export type LePaginado = (
  pagina: (de: number, ate: number) => PromiseLike<{ data: unknown[] | null; error: unknown }>,
) => Promise<Record<string, unknown>[]>;

/**
 * A leitura de uma tabela que tem `organization_id`, já com o filtro do tenant.
 * O coletor monta `admin.from("<tabela>").select(colunas).eq("organization_id", …)`:
 * a cerca `admin-client-exige-filtro-de-tenant` olha a cadeia do cliente de serviço
 * no arquivo dele, então o filtro do tenant fica lá, à vista dela.
 */
export type TabelaDoTenant = (colunas: string) => ConsultaDoTenant;

/** O pedaço do construtor de consulta do Supabase que as leituras daqui usam. */
interface ConsultaDoTenant {
  eq(coluna: string, valor: unknown): ConsultaDoTenant;
  or(filtro: string): ConsultaDoTenant;
  order(coluna: string): { range(de: number, ate: number): PromiseLike<{ data: unknown[] | null; error: unknown }> };
}

/**
 * O traço do turno, com o MESMO alcance da redação (o contato e as conversas dele).
 * Só turno real: a prévia (`is_dry_run`) é o teste do agente pela equipe, não
 * atendimento a ele. Lido pelo `lePaginado` do coletor, que lança no erro como as
 * leituras vizinhas (`lead_notes`, `ai_agent_runs`, `lead_state`).
 */
export async function tracosDoTurnoDoTitular(
  lePaginado: LePaginado,
  tabelaDaOrganizacao: TabelaDoTenant,
  { contactId, idsDeConversaDoTitular }: { contactId: string; idsDeConversaDoTitular: string[] },
): Promise<TracoDoTurnoExportado[]> {
  const tracos_do_turno: TracoDoTurnoExportado[] = [];
  for (const traco of await lePaginado((de, ate) => {
    const q = tabelaDaOrganizacao(
      "id, created_at, agent_id, model, status, abort_reason, error_message, messages_sent, ferramentas",
    ).eq("is_dry_run", false);
    return (
      idsDeConversaDoTitular.length > 0
        ? q.or(
            `contact_id.eq.${contactId},conversation_id.in.(${idsDeConversaDoTitular.join(",")})`,
          )
        : q.eq("contact_id", contactId)
    )
      .order("id")
      .range(de, ate);
  })) {
    tracos_do_turno.push(traco as unknown as TracoDoTurnoExportado);
  }
  return tracos_do_turno;
}

// ---------------------------------------------------------------------------
// .98 — o parceiro de indicação (docs/fork/cupons-e-parceiros.md)
// ---------------------------------------------------------------------------

/** O link de cada anexo vale um dia: a Time baixa os arquivos e entrega ao parceiro. */
const VALIDADE_DO_LINK_DO_ANEXO_S = 24 * 60 * 60;

/**
 * A cópia dos dados do parceiro (o acesso do titular). Ele é uma pessoa e não é um
 * contato: não há `organization_id` aqui porque o parceiro é da instalação, e só a
 * Time chega nesta leitura. As tabelas vêm de `exportarDadosDoParceiro`, no coletor,
 * porque a cerca `lgpd-exporta-o-que-redige` confere lá as tabelas que
 * `fn_mia_anonimizar_parceiro` limpa. Os anexos saem com um link assinado: a
 * anonimização apaga os arquivos, então a cópia entrega os arquivos, e não só o nome
 * deles.
 */
export async function copiaDoParceiro(
  admin: SupabaseClient,
  parceiroId: string,
  tabelas: { parceiros: TabelaDaCopia; cupons: TabelaDaCopia; comissoes: TabelaDaCopia; repasses: TabelaDaCopia },
): Promise<Record<string, unknown> | null> {
  const { data: lido } = await tabelas
    .parceiros()
    .select("nome, tipo_documento, documento, email, chave_pix, comissao_pct, comissao_meses, comissao_setup_pct, ativo, anonimizado_em, created_at")
    .eq("id", parceiroId)
    .maybeSingle();
  if (!lido) return null;
  const { created_at: cadastradoEm, ...parceiro } = lido as Record<string, unknown>;
  const [cupons, clientes, comissoes, repasses] = await Promise.all([
    tabelas.cupons().select("codigo, beneficio, valor, meses, setup_tipo, setup_valor, vale_ate, comissao_pct, ativo, created_at").eq("parceiro_id", parceiroId),
    clientesDoParceiro(admin, parceiroId),
    tabelas
      .comissoes()
      .select("tipo, pago_em, competencia, valor_pago_cents, aliquota_pct, imposto_cents, taxa_cents, liquido_cents, comissao_pct, comissao_cents, organization_id")
      .eq("parceiro_id", parceiroId)
      .order("pago_em"),
    tabelas.repasses().select("competencia, total_cents, fechado_em, extrato_enviado_em, anexo_path, anexo_nome, anexo_em, pago_em").eq("parceiro_id", parceiroId).order("competencia"),
  ]);
  const nomeDa = new Map(clientes.map((c) => [c.organization_id, c.nome]));
  const linhasDosRepasses = await Promise.all(
    ((repasses.data ?? []) as Array<Record<string, unknown>>).map(async ({ anexo_path: caminho, ...resto }) => {
      if (typeof caminho !== "string" || caminho === "") return { ...resto, anexo_link: null };
      const { data: assinado } = await admin.storage.from("mia-repasses").createSignedUrl(caminho, VALIDADE_DO_LINK_DO_ANEXO_S);
      return { ...resto, anexo_link: assinado?.signedUrl ?? null };
    }),
  );
  return {
    gerado_em: new Date().toISOString(),
    parceiro: { ...parceiro, cadastrado_em: cadastradoEm },
    cupons: cupons.data ?? [],
    clientes: clientes.map((c) => ({ empresa: c.nome, cupom: c.codigo, entrou_em: c.entrou_em, plano: c.plano })),
    comissoes: ((comissoes.data ?? []) as Array<Record<string, unknown>>).map(({ organization_id, ...resto }) => ({
      ...resto,
      empresa: organization_id ? (nomeDa.get(String(organization_id)) ?? null) : null,
    })),
    repasses: linhasDosRepasses,
  };
}

// ---------------------------------------------------------------------------
// .99 — os dados de cobrança da empresa cliente (docs/fork/pagamento-no-inicio.md, seção 2)
// ---------------------------------------------------------------------------

/** O que sai de cada tabela na cópia. O `select` lê o mesmo (mais as datas), e só isto vai ao arquivo. */
const FISCAIS_DA_COPIA = [
  "tipo", "documento", "razao_social", "cep", "logradouro", "numero", "complemento", "bairro", "cidade", "uf",
  "inscricao_municipal", "inscricao_estadual", "telefone",
] as const;
const PASSO_DA_COPIA = [
  "modo", "situacao", "forma", "valor_cents", "primeira_cobranca_em", "vence_em", "cartao_final", "cartao_bandeira",
  "cartao_recusas", "cartao_recusado_em", "cartao_recorrente", "gerada_em", "pago_em", "forma_paga", "lembrete_enviado_em",
] as const;
const CARTAO_DA_COPIA = ["cartao_final", "cartao_bandeira", "trocado_em"] as const;

/** Só as chaves pedidas, mesmo que a linha traga mais. */
function soAsColunas(linha: Record<string, unknown>, colunas: readonly string[]): Record<string, unknown> {
  return Object.fromEntries(colunas.map((c) => [c, linha[c] ?? null]));
}

/**
 * A cópia dos dados de cobrança de uma empresa cliente (o acesso do titular, LGPD art.
 * 18, II e V): os dados fiscais por inteiro (na pessoa física, o CPF, o nome completo, o
 * endereço e o WhatsApp de quem assina), o passo "Pagamento" do início, o cartão das
 * mensalidades (só o final e a bandeira) e quando esses dados foram ao Asaas, que emite a
 * cobrança e a nota. O titular não é um contato, é quem assina a MIA: as catracas do
 * catálogo de `contacts` não o alcançam, e só a Time chega nesta leitura
 * (`GET /api/v1/admin/tenants/[id]/dados-de-cobranca`, com a verificação em duas etapas).
 *
 * As tabelas vêm de `exportarDadosDeCobrancaDaEmpresa`, no coletor, porque a cerca
 * `lgpd-empresa-redigida-exporta` confere no corpo dela as tabelas que os gatilhos da
 * empresa redigida (9120, 9121, 9125) apagam: o que sai a pedido do titular é o que se
 * entrega a pedido dele. Até a .98 a anonimização alcançava estes dados e a cópia não.
 *
 * Fica fora o que é instrumento de pagamento e não diz nada da pessoa: o Pix copia e cola,
 * a linha e o link do boleto, o link da fatura e os ids internos do Asaas. Leitura que
 * falha LANÇA: uma cópia incompleta entregue como completa é pior que nenhuma.
 */
export async function copiaDosDadosDeCobranca(
  orgId: string,
  tabelas: { empresa: TabelaDaCopia; fiscais: TabelaDaCopia; pagamento: TabelaDaCopia; cartao: TabelaDaCopia; nota: TabelaDaCopia },
): Promise<Record<string, unknown> | null> {
  const empresa = await tabelas.empresa().select("display_name, legal_name, cnpj, created_at").eq("id", orgId).maybeSingle();
  if (empresa.error) throw new Error(`dados de cobrança: leitura da empresa falhou (${empresa.error.code ?? "sem_codigo"})`);
  if (!empresa.data) return null;
  const [fiscais, pagamento, cartao, nota] = await Promise.all([
    tabelas
      .fiscais()
      .select(
        "tipo, documento, razao_social, cep, logradouro, numero, complemento, bairro, cidade, uf, inscricao_municipal, inscricao_estadual, telefone, asaas_sincronizado_em, created_at, updated_at",
      )
      .eq("organization_id", orgId)
      .maybeSingle(),
    tabelas
      .pagamento()
      .select(
        "modo, situacao, forma, valor_cents, primeira_cobranca_em, vence_em, cartao_final, cartao_bandeira, cartao_recusas, cartao_recusado_em, cartao_recorrente, gerada_em, pago_em, forma_paga, lembrete_enviado_em, created_at",
      )
      .eq("organization_id", orgId)
      .maybeSingle(),
    tabelas.cartao().select("cartao_final, cartao_bandeira, trocado_em").eq("organization_id", orgId).maybeSingle(),
    tabelas.nota().select("configurada_em").eq("organization_id", orgId).maybeSingle(),
  ]);
  const falha = [fiscais, pagamento, cartao, nota].find((r) => r.error);
  if (falha?.error) throw new Error(`dados de cobrança: leitura falhou (${falha.error.code ?? "sem_codigo"})`);

  const e = empresa.data as { display_name: string | null; legal_name: string | null; cnpj: string | null; created_at: string };
  const f = fiscais.data as Record<string, unknown> | null;
  const p = pagamento.data as Record<string, unknown> | null;
  const c = cartao.data as Record<string, unknown> | null;
  return {
    gerado_em: new Date().toISOString(),
    empresa: { nome: e.display_name, razao_social: e.legal_name, cnpj_no_cadastro: e.cnpj, criada_em: e.created_at },
    dados_fiscais: f ? { ...soAsColunas(f, FISCAIS_DA_COPIA), gravados_em: f.created_at ?? null, mudaram_em: f.updated_at ?? null } : null,
    pagamento_do_inicio: p ? { ...soAsColunas(p, PASSO_DA_COPIA), desde: p.created_at ?? null } : null,
    cartao_das_mensalidades: c ? soAsColunas(c, CARTAO_DA_COPIA) : null,
    // Com quem os dados foram compartilhados (art. 18, VII): o Asaas, que cobra e emite a nota.
    compartilhado_com_o_asaas: {
      dados_fiscais_enviados_em: f?.asaas_sincronizado_em ?? null,
      nota_fiscal_pedida_em: (nota.data as { configurada_em: string | null } | null)?.configurada_em ?? null,
    },
  };
}

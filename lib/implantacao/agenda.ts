/**
 * FORK MIA — a AGENDA de um cliente: os tipos de agendamento e a jornada de
 * quem atende.
 *
 * ── O caminho da tela que isto reusa ──────────────────────────────────────
 *
 *   tipo novo       o contrato de `POST /api/v1/agenda/tipos` (`criarSchema`,
 *                   `slugDe`, em `lib/agenda/tipos-de-agendamento.ts`)
 *   alterar tipo    o contrato do `PATCH` da mesma rota (`alterarSchema`): só
 *                   o campo que veio muda, e o slug nunca muda
 *   jornada         `availabilityPatchSchema`, o de
 *                   `PATCH /api/v1/attendants/availability/[user_id]`: a agenda
 *                   da pessoa, em janelas por dia da semana, com o fuso
 *
 * ── O que fica na tela, e por quê ─────────────────────────────────────────
 *
 *  - os PRAZOS da agenda (confirmação, proteção, expiração do pedido): a
 *    função do banco que os grava exige uma pessoa logada e com a verificação
 *    em duas etapas provada na sessão. Um token não tem sessão. (A leitura mora
 *    em `./agenda-da-empresa.ts`; os endereços salvos e os dias fora da rotina
 *    saíram desta lista na MIA-607 e também moram lá.)
 *  - a conta Google ou Microsoft de quem atende: é acesso, não configuração.
 *  - o MODELO do aviso à equipe (upstream 1.100, 9094): a função do banco que o
 *    grava (`fn_definir_aviso_de_caso`) exige a mesma sessão com as duas etapas.
 *    O modelo do LEMBRETE é do tipo e entra aqui (`modelo_do_lembrete`).
 *  - o tipo "Microsoft Teams": depende da conta Microsoft conectada.
 *  - desativar e reativar um tipo: têm rota própria e trilha própria na tela.
 *  - a PROGRAMAÇÃO do serviço (upstream 1.87, 0716, #3132: individual por
 *    profissional ou turma com capacidade, horários, exceções, profissionais,
 *    recursos, bloqueios e o calendário Google de destino) e a ATIVAÇÃO dele:
 *    a porta do banco (`fn_calendar_service_configure`) confere o ator como
 *    MEMBRO gerente da empresa ou token da própria empresa, e a programação
 *    depende das agendas Google conectadas por pessoa. O MCP cria o tipo como
 *    serviço em RASCUNHO (`servico_em_rascunho`, o mesmo atalho da tela): nenhuma
 *    reserva é oferecida até a pessoa configurar e ativar na tela.
 *
 * ── O lembrete é outra operação ───────────────────────────────────────────
 *
 * Ligar o lembrete de um tipo faz o sistema mandar mensagem no WhatsApp de quem
 * tem horário marcado. É pôr no ar algo que fala com o cliente final, e por
 * isso não entra em "garantir tipos": tem função própria (`ligarLembrete`) e
 * ferramenta própria, que exige a operação de pôr no ar. O tipo nasce com o
 * lembrete desligado, como na tela.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { lerDegrausSemLink } from "@/lib/agenda/lembretes";
import { tituloDaAgendaEntradaSchema } from "@/lib/agenda/apresentacao";
import { alterarSchema, canalDoLembreteValido, criarComRascunhoSchema, slugDe } from "@/lib/agenda/tipos-de-agendamento";
import { audit } from "@/lib/audit";
import { nomeDoCanal } from "@/lib/channels/estado";
import { Recusa } from "@/lib/mcp-plataforma/recusa";
import { availabilityPatchSchema } from "@/lib/schemas/routing";

import { chaveDoNome, mesmoConteudo, mudarSettingsDaOrganizacao, type Desfecho, type Implantacao } from "./base";
import { acharCanal, lerCanais, type CanalDaEmpresa } from "./canal";
import { acharMembro, lerMembros } from "./equipe";
import { modeloDoLembretePedido } from "./modelos-aprovados";

/** Quantos tipos de agendamento uma chamada aceita. */
export const TETO_DE_TIPOS = 30;

export interface TipoPedido {
  nome: string;
  categoria: string;
  duracao_minutos: number;
  local: string;
  descricao?: string | null;
  detalhes_do_local?: string | null;
  /** E-mail de uma pessoa da equipe: quem atende este tipo por padrão. */
  responsavel_padrao?: string | null;
  exige_confirmacao?: boolean;
  folga_antes_minutos?: number;
  folga_depois_minutos?: number;
  antecedencia_minima_minutos?: number;
  janela_de_agendamento_dias?: number;
  preco_padrao_cents?: number | null;
  /**
   * .81 — o NÚMERO que manda o lembrete deste tipo (upstream v1.83,
   * `calendar_event_types.reminder_channel_session_id`): id, nome ou telefone de
   * uma conexão da empresa. `null` volta ao automático (a conversa da reserva,
   * ou o único número). Com 2 ou mais números, compromisso marcado sem conversa
   * fica com o lembrete pendente (`remetente_ambiguo`) até isto ser escolhido.
   */
  canal_do_lembrete?: string | null;
  /**
   * .86 (upstream 1.87, 0716): o tipo NOVO nasce como SERVIÇO EM RASCUNHO (o
   * "Criar como serviço em rascunho" da tela): agenda por serviço, desativado e
   * sem responsável padrão, até a programação ser configurada e ativada na tela.
   * Só na criação, como a rota: o tipo que já existe não vira serviço por aqui.
   */
  servico_em_rascunho?: boolean;
  /**
   * Upstream v1.104 (9209, #4006): o bloco do negócio na descrição do evento do
   * Google. Nasce desligado (dado do cliente só vai ao Google quando alguém
   * decide), como a chave da tela do tipo.
   */
  levar_dados_do_negocio?: boolean;
  /**
   * Upstream 1.100 (9092): o MODELO APROVADO da Meta que leva o lembrete quando a
   * janela de 24 h do cliente fechou (`reminder_meta_template_id`). Id ou nome
   * de um modelo APROVADO do número que manda o lembrete; `null` tira. Conferido
   * em `modeloDoLembretePedido` (`lib/implantacao/modelos-aprovados.ts`).
   */
  modelo_do_lembrete?: string | null;
}

const COLUNAS_DO_TIPO =
  "id, name, slug, description, category, duration_minutes, location_kind, location_details, requires_confirmation, is_active, default_owner_user_id, buffer_before_minutes, buffer_after_minutes, minimum_notice_minutes, booking_window_days, reminder_enabled, reminder_channel_session_id, reminder_meta_template_id, reminder_minutes_before, reminder_extra_offsets_minutes, reminder_body, reminder_sem_link_offsets_minutes, default_price_cents, service_enabled, booking_mode, service_capacity, levar_dados_do_negocio";

export async function lerTipos(admin: SupabaseClient, orgId: string): Promise<Array<Record<string, unknown>>> {
  const { data, error } = await admin
    .from("calendar_event_types")
    .select(COLUNAS_DO_TIPO)
    .eq("organization_id", orgId)
    .order("name");
  if (error) throw new Error(`não consegui ler os tipos de agendamento: ${error.message}`);
  return (data ?? []) as unknown as Array<Record<string, unknown>>;
}

const ROTULO_DO_CAMPO: Record<string, string> = {
  name: "nome",
  category: "categoria",
  duration_minutes: "duração",
  location_kind: "local",
  description: "descrição",
  location_details: "detalhes do local",
  default_owner_user_id: "responsável padrão",
  requires_confirmation: "exige confirmação",
  buffer_before_minutes: "folga antes",
  buffer_after_minutes: "folga depois",
  minimum_notice_minutes: "antecedência mínima",
  booking_window_days: "janela de agendamento",
  default_price_cents: "preço padrão",
  reminder_enabled: "lembrete",
  reminder_channel_session_id: "canal do lembrete",
  reminder_meta_template_id: "modelo do lembrete",
  reminder_minutes_before: "antecedência do lembrete",
  reminder_extra_offsets_minutes: "lembretes extras",
  reminder_body: "mensagem do lembrete",
  reminder_sem_link_offsets_minutes: "lembretes sem o link da reunião",
  levar_dados_do_negocio: "dados do negócio no evento do Google",
};

function recusaDoTipo(posicao: number, erro: { issues: Array<{ path: PropertyKey[]; message: string }> }): never {
  const dicas: Record<string, string> = {
    name: "`nome` precisa de 2 a 80 caracteres.",
    category: "`categoria` aceita: consulta, procedimento, retorno, visita, vistoria, reuniao, call, orcamento, demonstracao, outro.",
    duration_minutes: "`duracao_minutos` vai de 5 a 1440.",
    location_kind: "`local` aceita: in_person (presencial), phone (telefone), whatsapp, video_link (link de vídeo), google_meet.",
    booking_window_days: "`janela_de_agendamento_dias` vai de 1 a 365.",
    minimum_notice_minutes: "`antecedencia_minima_minutos` vai de 0 a 43200.",
    buffer_before_minutes: "`folga_antes_minutos` vai de 0 a 720.",
    buffer_after_minutes: "`folga_depois_minutos` vai de 0 a 720.",
  };
  const linhas = erro.issues.map((i) => dicas[String(i.path[0])] ?? i.message);
  throw new Recusa(`tipos[${posicao}] não passou na conferência:\n- ${[...new Set(linhas)].join("\n- ")}`);
}

export async function garantirTiposDeAgendamento(
  c: Implantacao,
  pedidos: TipoPedido[],
): Promise<{ tipos: Array<{ id: string; nome: string; slug: string; desfecho: Desfecho; mudancas: string[] }>; avisos: string[] }> {
  const avisos: string[] = [];
  const existentes = await lerTipos(c.admin, c.orgId);
  const precisaDeEquipe = pedidos.some((p) => p.responsavel_padrao);
  const membros = precisaDeEquipe ? await lerMembros(c.admin, c.orgId) : [];
  // .81: as conexões, para o canal do lembrete e para o aviso dos 2+ números.
  const canais = await lerCanais(c.admin, c.orgId);
  const resultado: Array<{ id: string; nome: string; slug: string; desfecho: Desfecho; mudancas: string[] }> = [];

  for (const [i, pedido] of pedidos.entries()) {
    // O pedido em português vira o corpo que a rota recebe: só o que veio.
    const corpo: Record<string, unknown> = {
      name: pedido.nome,
      category: pedido.categoria,
      duration_minutes: pedido.duracao_minutos,
      location_kind: pedido.local,
    };
    if (pedido.descricao !== undefined) corpo.description = pedido.descricao;
    if (pedido.detalhes_do_local !== undefined) corpo.location_details = pedido.detalhes_do_local;
    if (pedido.responsavel_padrao !== undefined) {
      corpo.default_owner_user_id = pedido.responsavel_padrao ? acharMembro(membros, pedido.responsavel_padrao).user_id : null;
    }
    if (pedido.exige_confirmacao !== undefined) corpo.requires_confirmation = pedido.exige_confirmacao;
    if (pedido.folga_antes_minutos !== undefined) corpo.buffer_before_minutes = pedido.folga_antes_minutos;
    if (pedido.folga_depois_minutos !== undefined) corpo.buffer_after_minutes = pedido.folga_depois_minutos;
    if (pedido.antecedencia_minima_minutos !== undefined) corpo.minimum_notice_minutes = pedido.antecedencia_minima_minutos;
    if (pedido.janela_de_agendamento_dias !== undefined) corpo.booking_window_days = pedido.janela_de_agendamento_dias;
    if (pedido.preco_padrao_cents !== undefined) corpo.default_price_cents = pedido.preco_padrao_cents;
    if (pedido.levar_dados_do_negocio !== undefined) corpo.levar_dados_do_negocio = pedido.levar_dados_do_negocio;
    if (pedido.canal_do_lembrete !== undefined) {
      corpo.reminder_channel_session_id =
        pedido.canal_do_lembrete === null ? null : await canalDoLembrete(c, canais, pedido.canal_do_lembrete);
    }

    const slug = slugDe(pedido.nome);
    const existente = existentes.find((t) => t.slug === slug || chaveDoNome(String(t.name)) === chaveDoNome(pedido.nome));

    // Upstream 1.100 (9092): o modelo do lembrete, conferido contra o número que
    // MANDA o lembrete deste tipo (o do pedido, o já gravado ou o único).
    if (pedido.modelo_do_lembrete !== undefined) {
      if (pedido.modelo_do_lembrete === null || pedido.modelo_do_lembrete.trim() === "") {
        corpo.reminder_meta_template_id = null;
      } else {
        const canalDoTipo =
          corpo.reminder_channel_session_id !== undefined
            ? (corpo.reminder_channel_session_id as string | null)
            : ((existente?.reminder_channel_session_id as string | null | undefined) ?? null);
        const canalQueEnvia = canalDoTipo ?? (canais.length === 1 ? canais[0]!.id : null);
        const modelo = await modeloDoLembretePedido(c.admin, c.orgId, canais, pedido.modelo_do_lembrete, canalQueEnvia);
        corpo.reminder_meta_template_id = modelo.id;
        if (!canalQueEnvia && canais.length >= 2) {
          avisos.push(
            `O tipo «${pedido.nome}» está com o número do lembrete no automático e a empresa tem ${canais.length} números: o modelo só sai quando o lembrete cair no número dono dele. ` +
              "Diga `canal_do_lembrete` com esse número para o modelo valer sempre.",
          );
        }
        if (existente?.reminder_enabled !== true) {
          avisos.push(
            `O modelo do lembrete de «${pedido.nome}» ficou guardado, mas só vale com o lembrete LIGADO (plataforma_ligar_lembrete).`,
          );
        }
      }
    }

    if (!existente) {
      const lido = criarComRascunhoSchema.safeParse({
        ...corpo,
        ...(pedido.servico_em_rascunho === true ? { service_draft: true } : {}),
      });
      if (!lido.success) recusaDoTipo(i, lido.error);
      // A mesma gravação de `POST /api/v1/agenda/tipos`: o rascunho de serviço
      // nasce desativado e sem responsável padrão (quem atende é a programação).
      const { service_draft, ...campos } = lido.data;
      const { data, error } = await c.admin
        .from("calendar_event_types")
        .insert({
          ...campos,
          ...(service_draft ? { service_enabled: true, is_active: false, default_owner_user_id: null } : {}),
          organization_id: c.orgId,
          slug,
        })
        .select("id, slug")
        .single();
      if (error || !data) {
        if (error?.code === "23505") throw new Recusa(`Já existe um tipo com o nome "${pedido.nome}". Chame de novo: ele será atualizado.`);
        throw new Error(`não consegui criar o tipo «${pedido.nome}»: ${error?.message ?? "sem linha"}`);
      }
      const criado = data as { id: string; slug: string };
      void audit({
        actorUserId: c.autorUserId,
        action: "agenda.tipo_criado",
        organizationId: c.orgId,
        resourceType: "calendar_event_types",
        resourceId: criado.id,
        requestId: c.requestId,
        metadata: { nome: lido.data.name, categoria: lido.data.category, duracao: lido.data.duration_minutes, via: "mcp_plataforma" },
      });
      if (service_draft) {
        avisos.push(
          `O tipo «${pedido.nome}» nasceu como SERVIÇO EM RASCUNHO (agenda por serviço): desativado, sem responsável padrão, e nenhuma reserva é oferecida até ele ser ativado. ` +
            "A programação (individual por profissional ou turma com capacidade, os horários, as exceções, os profissionais, os recursos e o calendário Google de destino) e a ativação são de uma pessoa na tela: Configurações › Agenda › Configurar.",
        );
      }
      resultado.push({ id: criado.id, nome: pedido.nome, slug: criado.slug, desfecho: "criou", mudancas: [] });
      continue;
    }
    if (pedido.servico_em_rascunho === true && existente.service_enabled !== true) {
      throw new Recusa(
        `tipos[${i}]: o tipo «${String(existente.name)}» já existe e não é serviço. Virar serviço é só na criação (como na tela) ou pela configuração do serviço na tela (Configurações › Agenda › Configurar). Tire \`servico_em_rascunho\` do pedido.`,
      );
    }

    if (existente.is_active === false) {
      avisos.push(`O tipo «${String(existente.name)}» está DESATIVADO. Ele foi atualizado, e reativar é pela tela (Configurações › Agenda).`);
    }
    const lido = alterarSchema.safeParse({ id: String(existente.id), ...corpo });
    if (!lido.success) recusaDoTipo(i, lido.error);
    const { id: _id, ...campos } = lido.data;
    const patch = Object.fromEntries(
      Object.entries(campos).filter(([campo, valor]) => valor !== undefined && !mesmoConteudo(existente[campo], valor)),
    );
    if (Object.keys(patch).length === 0) {
      resultado.push({ id: String(existente.id), nome: String(existente.name), slug: String(existente.slug), desfecho: "ja_estava", mudancas: [] });
      continue;
    }
    const existenteId = String(existente.id);
    const { error } = await c.admin
      .from("calendar_event_types")
      .update(patch)
      .eq("id", existenteId)
      .eq("organization_id", c.orgId);
    if (error) throw new Error(`não consegui alterar o tipo «${pedido.nome}»: ${error.message}`);
    void audit({
      actorUserId: c.autorUserId,
      action: "agenda.tipo_alterado",
      organizationId: c.orgId,
      resourceType: "calendar_event_types",
      // A cerca do audit exige um nome que termine em id: o uuid do tipo.
      resourceId: existenteId,
      requestId: c.requestId,
      metadata: { campos: Object.keys(patch), via: "mcp_plataforma" },
    });
    resultado.push({
      id: String(existente.id),
      nome: pedido.nome,
      slug: String(existente.slug),
      desfecho: "atualizou",
      mudancas: Object.keys(patch).map((k) => ROTULO_DO_CAMPO[k] ?? k),
    });
  }

  // .81 — com 2 ou mais números, o lembrete de compromisso marcado SEM conversa
  // (pela tela, pela agenda, por automação) não sabe por qual número sair e fica
  // pendente (`remetente_ambiguo`). O tipo com lembrete ligado precisa do canal.
  if (canais.length >= 2) {
    const semCanal = (await lerTipos(c.admin, c.orgId)).filter(
      (t) => t.is_active !== false && t.reminder_enabled === true && !t.reminder_channel_session_id,
    );
    if (semCanal.length > 0) {
      avisos.push(
        `Esta empresa tem ${canais.length} números, e ${semCanal.map((t) => `«${String(t.name)}»`).join(", ")} tem lembrete ligado sem o canal do lembrete: ` +
          "compromisso marcado sem conversa fica com o lembrete pendente (remetente ambíguo). Diga `canal_do_lembrete` em cada um.",
      );
    }
  }

  return { tipos: resultado, avisos };
}

/**
 * O canal do lembrete por id, nome ou telefone, conferido pela MESMA régua da
 * rota do upstream (`canalDoLembreteValido`): número desta empresa, não
 * arquivado e que transporta mensagem.
 */
async function canalDoLembrete(c: Implantacao, canais: CanalDaEmpresa[], referencia: string): Promise<string> {
  const canal = acharCanal(canais, referencia);
  const veredito = await canalDoLembreteValido(c.admin, c.orgId, canal.id);
  if (veredito === "erro_de_consulta") throw new Error("não consegui consultar o canal do lembrete");
  if (veredito === "invalido") {
    throw new Recusa(
      `A conexão «${nomeDoCanal(canal)}» não serve para mandar o lembrete: escolha um canal de mensagem não arquivado desta organização.`,
    );
  }
  return canal.id;
}

// ---------------------------------------------------------------------------
// lembrete do tipo
// ---------------------------------------------------------------------------

export interface PedidoDeLembrete {
  /** Nome, slug ou id do tipo de agendamento. */
  tipo: string;
  ligado: boolean;
  minutos_antes?: number;
  extras_minutos?: number[];
  /** O texto do lembrete. `null` ou vazio volta à frase padrão. */
  mensagem?: string | null;
  /**
   * Upstream 1.127 (#5154, 9479): os degraus (minutos antes) que saem SEM a
   * linha automática do link da reunião. `[]` = todos levam, o padrão. Ausente
   * = fica o gravado.
   */
  sem_link_minutos?: number[];
}

/** Os degraus em ordem decrescente, a forma que o PATCH da tela grava. */
const decrescente = (degraus: Iterable<number>) => [...new Set(degraus)].sort((a, b) => b - a);

export async function ligarLembrete(
  c: Implantacao,
  pedido: PedidoDeLembrete,
): Promise<{ tipo: { id: string; nome: string }; lembrete_ligado: boolean; desfecho: Desfecho; mudancas: string[] }> {
  const tipos = await lerTipos(c.admin, c.orgId);
  const ref = pedido.tipo.trim();
  const tipo = tipos.find(
    (t) => t.id === ref || t.slug === ref || t.slug === slugDe(ref) || chaveDoNome(String(t.name)) === chaveDoNome(ref),
  );
  if (!tipo) {
    throw new Recusa(
      `Não achei o tipo de agendamento «${ref}». Os tipos são: ${tipos.map((t) => `«${String(t.name)}»`).join(", ") || "nenhum"}. ` +
        "Crie o tipo com plataforma_garantir_tipos_de_agendamento.",
    );
  }

  // Upstream 1.127 (#5154, 9479): quais degraus saem sem o link. Os degraus são
  // os que o tipo terá DEPOIS deste pedido (o principal e os extras, pedidos ou
  // gravados). A tela só deixa desligar o link de um cartão que existe; aqui, o
  // degrau que não existe é recusado com a lista dos que existem.
  const principal = pedido.minutos_antes ?? Number(tipo.reminder_minutes_before);
  const extras = pedido.extras_minutos ?? ((tipo.reminder_extra_offsets_minutes as number[] | null) ?? []);
  const degraus = new Set([principal, ...extras].filter((m) => Number.isInteger(m)));
  const semLinkGravado = decrescente(lerDegrausSemLink(tipo.reminder_sem_link_offsets_minutes));
  let semLink: number[] | undefined;
  if (pedido.sem_link_minutos !== undefined) {
    const fora = pedido.sem_link_minutos.filter((m) => !degraus.has(m));
    if (fora.length > 0) {
      throw new Recusa(
        `\`sem_link_minutos\`: ${fora.join(", ")} não é degrau do lembrete de «${String(tipo.name)}». ` +
          `Os degraus são ${decrescente(degraus).join(", ")} (minutos antes): cite só esses, ou mude os degraus no mesmo pedido com \`minutos_antes\` e \`extras_minutos\`. ` +
          "`[]` faz todos levarem o link. Nada foi gravado.",
      );
    }
    semLink = pedido.sem_link_minutos;
  } else if (semLinkGravado.some((m) => !degraus.has(m))) {
    // Degrau que sumiu (ou mudou de minutos) não deixa entrada velha para trás,
    // como na tela, que grava a lista inteira a cada salvamento: senão um degrau
    // futuro com os mesmos minutos nasceria sem o link, calado. Os que ficaram
    // continuam sem o link.
    semLink = semLinkGravado.filter((m) => degraus.has(m));
  }

  const lido = alterarSchema.safeParse({
    id: String(tipo.id),
    reminder_enabled: pedido.ligado,
    ...(pedido.minutos_antes !== undefined ? { reminder_minutes_before: pedido.minutos_antes } : {}),
    ...(pedido.extras_minutos !== undefined ? { reminder_extra_offsets_minutes: pedido.extras_minutos } : {}),
    ...(pedido.mensagem !== undefined ? { reminder_body: pedido.mensagem } : {}),
    ...(semLink !== undefined ? { reminder_sem_link_offsets_minutes: semLink } : {}),
  });
  if (!lido.success) {
    throw new Recusa(
      "O lembrete não passou na conferência: `minutos_antes` e cada item de `extras_minutos` e de `sem_link_minutos` vão de 15 a 10080 (7 dias), e `mensagem` cabe em 1000 caracteres.",
    );
  }
  const { id: _id, ...campos } = lido.data;
  const patch = Object.fromEntries(
    Object.entries(campos).filter(([campo, valor]) => {
      if (valor === undefined) return false;
      // A ordem não é escolha: a lista gravada é comparada já em ordem decrescente.
      if (campo === "reminder_sem_link_offsets_minutes") return !mesmoConteudo(semLinkGravado, valor);
      return !mesmoConteudo(tipo[campo], valor);
    }),
  );
  if (Object.keys(patch).length === 0) {
    return { tipo: { id: String(tipo.id), nome: String(tipo.name) }, lembrete_ligado: pedido.ligado, desfecho: "ja_estava", mudancas: [] };
  }
  const tipoId = String(tipo.id);
  const { error } = await c.admin
    .from("calendar_event_types")
    .update(patch)
    .eq("id", tipoId)
    .eq("organization_id", c.orgId);
  if (error) throw new Error(`não consegui gravar o lembrete: ${error.message}`);
  void audit({
    actorUserId: c.autorUserId,
    action: "agenda.tipo_alterado",
    organizationId: c.orgId,
    resourceType: "calendar_event_types",
    resourceId: tipoId,
    requestId: c.requestId,
    metadata: { campos: Object.keys(patch), via: "mcp_plataforma" },
  });
  return {
    tipo: { id: String(tipo.id), nome: String(tipo.name) },
    lembrete_ligado: pedido.ligado,
    desfecho: "atualizou",
    mudancas: Object.keys(patch).map((k) => ROTULO_DO_CAMPO[k] ?? k),
  };
}

// ---------------------------------------------------------------------------
// jornada de quem atende
// ---------------------------------------------------------------------------

export interface PedidoDeJornada {
  /** E-mail (ou id) de uma pessoa que JÁ faz parte da equipe. */
  pessoa: string;
  fuso?: string;
  /** Janelas de atendimento: dia 0 (domingo) a 6 (sábado), "HH:MM" a "HH:MM". Lista vazia = sem restrição. */
  janelas?: Array<{ dia: number; inicio: string; fim: string }>;
  disponivel?: boolean;
  capacidade?: number;
}

export async function definirJornada(
  c: Implantacao,
  fusoDaEmpresa: string,
  pedido: PedidoDeJornada,
): Promise<{ pessoa: { user_id: string; email: string | null }; desfecho: Desfecho; mudancas: string[] }> {
  const membro = acharMembro(await lerMembros(c.admin, c.orgId), pedido.pessoa);

  const { data: atual, error: readErr } = await c.admin
    .from("attendant_availability")
    .select("user_id, is_available, capacity, schedule")
    .eq("organization_id", c.orgId)
    .eq("user_id", membro.user_id)
    .maybeSingle();
  if (readErr) throw new Error(`não consegui ler a jornada: ${readErr.message}`);
  const linha = atual as { is_available: boolean; capacity: number; schedule: { timezone?: string; windows?: unknown[] } | null } | null;

  const entrada: Record<string, unknown> = {};
  if (pedido.janelas !== undefined || pedido.fuso !== undefined) {
    entrada.schedule = {
      timezone: pedido.fuso ?? linha?.schedule?.timezone ?? fusoDaEmpresa,
      windows:
        pedido.janelas !== undefined
          ? pedido.janelas.map((j) => ({ dow: j.dia, start: j.inicio, end: j.fim }))
          : (linha?.schedule?.windows ?? []),
    };
  }
  if (pedido.disponivel !== undefined) entrada.is_available = pedido.disponivel;
  if (pedido.capacidade !== undefined) entrada.capacity = pedido.capacidade;

  const lido = availabilityPatchSchema.safeParse(entrada);
  if (!lido.success) {
    throw new Recusa(
      "A jornada não passou na conferência. Informe ao menos um de `janelas`, `disponivel` ou `capacidade`. " +
        'Cada janela é { "dia": 1, "inicio": "08:00", "fim": "18:00" }: dia de 0 (domingo) a 6 (sábado), hora em "HH:MM" de 24 horas, com o fim depois do início. ' +
        '`fuso` é o nome da região sem acento (ex.: "America/Sao_Paulo"). `capacidade` vai de 1 a 1000.',
    );
  }

  const mudancas: string[] = [];
  if (lido.data.schedule !== undefined && !mesmoConteudo(linha?.schedule ?? {}, lido.data.schedule)) mudancas.push("jornada");
  if (lido.data.is_available !== undefined && lido.data.is_available !== (linha?.is_available ?? false)) mudancas.push("disponível");
  if (lido.data.capacity !== undefined && lido.data.capacity !== (linha?.capacity ?? 5)) mudancas.push("capacidade");
  if (linha && mudancas.length === 0) {
    return { pessoa: { user_id: membro.user_id, email: membro.email }, desfecho: "ja_estava", mudancas: [] };
  }

  const { error } = await c.admin.from("attendant_availability").upsert(
    {
      organization_id: c.orgId,
      user_id: membro.user_id,
      updated_at: new Date().toISOString(),
      ...(lido.data.is_available !== undefined ? { is_available: lido.data.is_available } : {}),
      ...(lido.data.capacity !== undefined ? { capacity: lido.data.capacity } : {}),
      ...(lido.data.schedule !== undefined ? { schedule: lido.data.schedule } : {}),
    },
    { onConflict: "organization_id,user_id" },
  );
  if (error) throw new Error(`não consegui gravar a jornada: ${error.message}`);

  void audit({
    action: "attendant.availability_changed",
    actorUserId: c.autorUserId,
    organizationId: c.orgId,
    resourceType: "attendant_availability",
    resourceId: membro.user_id,
    requestId: c.requestId,
    metadata: { target_user_id: membro.user_id, changed_by_self: false, fields_changed: Object.keys(lido.data), via: "mcp_plataforma" },
  });
  return { pessoa: { user_id: membro.user_id, email: membro.email }, desfecho: linha ? "atualizou" : "criou", mudancas };
}

// ── O título da agenda ────────────────────────────────────────────────────

/**
 * FORK MIA (MIA-539) · O TÍTULO da agenda: o nome que a tela Agenda e
 * Configurações › Agenda mostram no lugar de "Agendamentos". Espelha a rota
 * `PATCH /api/v1/settings/agenda-apresentacao`:
 *
 *  - o mesmo contrato (`tituloDaAgendaEntradaSchema`: até 80 caracteres, sem
 *    espaço nas pontas; vazio volta a "Agendamentos");
 *  - a mesma recusa quando `settings.agenda_presentation` está gravado com outra
 *    forma (a rota responde 409 "Confira os campos");
 *  - grava SÓ `agenda_presentation.title`, mantendo as outras chaves dele e de
 *    `settings`, com comparar-e-trocar (`mudarSettingsDaOrganizacao`, o mesmo
 *    cuidado do CAS da rota);
 *  - a mesma trilha (`settings.agenda_presentation_updated`, com `custom_title`).
 *
 * A mais que a rota: o mesmo título de novo responde `ja_estava` e não grava.
 * É metadado de apresentação: não muda tipo, horário nem o que o agente oferece.
 */
export async function definirTituloDaAgenda(
  c: Implantacao,
  pedido: string | null,
): Promise<{ desfecho: Desfecho; titulo: string | null; na_tela: string }> {
  const lido = tituloDaAgendaEntradaSchema.safeParse({ title: pedido ?? "" });
  if (!lido.success) {
    throw new Recusa("`titulo_da_agenda` aceita até 80 caracteres. null ou vazio volta ao padrão, «Agendamentos». Nada foi gravado.");
  }
  const titulo = lido.data.title || null;
  const { mudou } = await mudarSettingsDaOrganizacao(c.admin, c.orgId, (settings) => {
    const atual = settings.agenda_presentation;
    if (atual != null && (typeof atual !== "object" || Array.isArray(atual))) {
      throw new Recusa(
        "A apresentação da agenda deste cliente está gravada num formato que a tela não reconhece. " +
          "Abra Configurações › Agenda e salve o título por lá uma vez. Nada foi gravado.",
      );
    }
    const presentation = (atual ?? {}) as Record<string, unknown>;
    const antes = typeof presentation.title === "string" ? presentation.title : null;
    if (antes === titulo) return null;
    return { ...settings, agenda_presentation: { ...presentation, title: titulo } };
  });
  if (mudou) {
    await audit({
      action: "settings.agenda_presentation_updated",
      actorUserId: c.autorUserId,
      organizationId: c.orgId,
      resourceType: "organization",
      resourceId: c.orgId,
      requestId: c.requestId,
      metadata: { custom_title: titulo !== null, via: "mcp_plataforma" },
    });
  }
  return { desfecho: mudou ? "atualizou" : "ja_estava", titulo, na_tela: titulo ?? "Agendamentos" };
}

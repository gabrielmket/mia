/**
 * FORK MIA — o cenário dos testes do MCP de implantação: uma instalação de
 * mentira, com UMA organização fictícia recém-criada, e um cliente MCP falando
 * com o servidor de plataforma em memória.
 *
 * O banco é o de `tests/helpers/banco-em-memoria.ts` (tabelas de verdade em
 * memória), com as funções do banco que a implantação chama escritas em JS:
 * elas fazem aqui o MESMO efeito que as do Postgres fazem lá, para o teste
 * medir o que foi gravado em qual linha, e não o que a resposta diz. A prova
 * contra o Postgres de verdade mora em
 * `tests/invariants/mcp-de-implantacao-ponta-a-ponta.test.ts`.
 *
 * Nenhum dado daqui é de cliente real: empresa fictícia, e-mails
 * `@exemplo.invalid` (domínio reservado, que nenhum servidor aceita).
 */
import { randomUUID } from "node:crypto";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import { PROVIDERS_DE_MENSAGEM } from "@/lib/channels/capabilities";
import { bancoEmMemoria, type Linha, type RpcDeMentira } from "@/tests/helpers/banco-em-memoria";

export const ORG = "0a000000-0000-4000-8000-000000000001";
export const OUTRA_ORG = "0a000000-0000-4000-8000-000000000002";
export const AUTOR = "0b000000-0000-4000-8000-000000000001";
export const TOKEN = "0c000000-0000-4000-8000-000000000001";
export const FUNIL_SEMEADO = "0d000000-0000-4000-8000-000000000001";
export const NUMERO = "0e000000-0000-4000-8000-000000000001";

/** Todas as operações de escrita da implantação: o token de quem implanta de ponta a ponta. */
export const TODAS_AS_OPERACOES = [
  "criar_cliente",
  "liberar_modulo",
  "implantar_configuracao",
  "colocar_no_ar",
  "convidar_equipe",
  // FORK MIA (.79): o link dos painéis para o dono do negócio.
  "compartilhar_paineis",
  // FORK MIA (.88): responder os chamados do assistente da MIA.
  "responder_chamados",
  // FORK MIA (.89): o e-mail marketing (aceites importados e o rascunho com teste).
  "importar_consentimentos",
  "criar_campanha_de_email",
  // FORK MIA (.90): a cobrança da jornada de assinatura.
  "gerir_planos",
  // FORK MIA (MIA-256): o cupom em caixinha própria.
  "gerir_cupons",
  "gerir_cobranca",
  "decidir_cadastro",
  // FORK MIA (.101): o raio-X do atendimento.
  "gerir_raio_x",
  // FORK MIA (upstream 1.117, MIA-67): revogar a conexão OAuth de um aplicativo ao MCP da empresa.
  "revogar_conexao_do_mcp",
  // FORK MIA (upstream 1.118, MIA-79): o módulo opcional por empresa.
  "gerir_modulo_opcional",
  // FORK MIA (MIA-99): o preço que a Meta cobra por mensagem.
  "definir_custo_da_meta",
  // FORK MIA (MIA-309): o teto de IA de uma empresa.
  "definir_teto_de_ia",
  // FORK MIA (MIA-546): dar baixa num incidente.
  "resolver_incidentes",
];

/** O funil de e-commerce que o gatilho de seed entrega a toda organização nova. */
function funilSemeado(orgId: string): { funis: Linha[]; etapas: Linha[] } {
  const etapas: Array<[string, string, boolean, boolean]> = [
    ["Carrinho abandonado", "carrinho_abandonado", false, false],
    ["Aguardando pagamento", "aguardando_pagamento", false, false],
    ["Pago", "pago", true, false],
    ["Em separação", "em_separacao", false, false],
    ["Enviado", "enviado", false, false],
    ["Entregue", "entregue", false, false],
    ["Pós-venda", "pos_venda", false, false],
    ["Cancelado", "cancelado", false, true],
  ];
  return {
    funis: [
      {
        id: FUNIL_SEMEADO,
        organization_id: orgId,
        name: "Pedidos",
        slug: "pedidos",
        description: null,
        position: 1000,
        is_default: true,
        is_client_pipeline: false,
        is_archived: false,
        vocabulary: {},
        settings: { fields: [], lost_reasons: [] },
      },
    ],
    etapas: etapas.map(([name, slug, won, lost], i) => ({
      id: randomUUID(),
      organization_id: orgId,
      pipeline_id: FUNIL_SEMEADO,
      name,
      slug,
      position: (i + 1) * 1000,
      is_won: won,
      is_lost: lost,
      is_archived: false,
      win_probability: null,
      agent_stage_hint: null,
      avisar_na_central: false,
      expected_duration_hours: null,
      color: null,
    })),
  };
}

/** As funções do banco que a implantação chama, com o efeito que têm no Postgres. */
const RPCS: Record<string, RpcDeMentira> = {
  fn_aplicar_quadro_do_onboarding: (args, db) => {
    const funil = (db.crm_pipelines ?? []).find(
      (f) => f.id === args.p_pipeline_id && f.organization_id === args.p_organization_id,
    );
    if (!funil) return { data: { ok: false, motivo: "funil_nao_encontrado" }, error: null };
    const negocios = (db.crm_leads ?? []).filter((l) => l.pipeline_id === funil.id).length;
    if (negocios > 0) return { data: { ok: false, motivo: "funil_com_negocios", quantos: negocios }, error: null };
    db.crm_stages = (db.crm_stages ?? []).filter((e) => e.pipeline_id !== funil.id);
    for (const e of args.p_etapas as Linha[]) {
      db.crm_stages.push({
        id: randomUUID(),
        organization_id: args.p_organization_id,
        pipeline_id: funil.id,
        name: e.nome,
        slug: e.slug,
        position: e.position,
        is_won: e.is_won === true,
        is_lost: e.is_lost === true,
        is_archived: false,
        win_probability: null,
        agent_stage_hint: e.agent_stage_hint ?? null,
        avisar_na_central: false,
        expected_duration_hours: null,
        color: null,
      });
    }
    funil.name = args.p_nome;
    funil.slug = args.p_slug;
    return { data: { ok: true, etapas: (args.p_etapas as unknown[]).length }, error: null };
  },

  fn_publish_ai_agent_version: (args, db) => {
    const agente = (db.ai_agents ?? []).find((a) => a.id === args.p_agent_id && a.organization_id === args.p_org_id);
    const versao = (db.ai_agent_versions ?? []).find((v) => v.id === args.p_version_id && v.agent_id === args.p_agent_id);
    if (!agente) return { data: null, error: { message: "agent_not_found", code: "P0001" } };
    if (!versao) return { data: null, error: { message: "version_not_found", code: "P0001" } };
    const numero = (db.channel_sessions ?? []).find((s) => s.id === versao.channel_session_id);
    if (!numero) return { data: null, error: { message: "channel_session_not_found", code: "P0001" } };
    if (numero.status !== "WORKING") return { data: null, error: { message: "channel_session_offline", code: "P0001" } };
    const anterior = (agente.published_version_id as string | null) ?? null;
    for (const v of db.ai_agent_versions ?? []) {
      if (v.id === anterior) v.status = "superseded";
    }
    const publicadoEm = new Date().toISOString();
    versao.status = "published";
    versao.published_at = publicadoEm;
    agente.published_version_id = versao.id;
    return {
      data: [{ agent_id: agente.id, version_id: versao.id, previous_version_id: anterior, published_at: publicadoEm }],
      error: null,
    };
  },

  fn_publish_followup_flow_version: (args, db) => {
    const fluxo = (db.followup_flow_pointers ?? []).find((f) => f.id === args.p_pointer && f.organization_id === args.p_org);
    if (!fluxo) return { data: null, error: { message: "pointer_not_found" } };
    const id = randomUUID();
    (db.followup_flow_versions ??= []).push({ id, organization_id: args.p_org, pointer_id: fluxo.id, graph: args.p_graph });
    fluxo.status = "active";
    fluxo.active_version_id = id;
    return { data: id, error: null };
  },

  // .83 — a cópia do fork (9045) de `fn_set_channel_routing` (0663): a regra de
  // atendimento de um número. O mesmo efeito: número da empresa e não arquivado,
  // responsáveis e destino membros ativos agent/manager/admin, upsert da regra,
  // troca dos responsáveis, `reset` que apaga. A prova no Postgres de verdade é
  // `tests/invariants/distribuicao-do-numero-pela-plataforma.test.ts`.
  fn_mia_distribuicao_do_numero_pela_plataforma: (args, db) => {
    const org = args.p_org as string;
    const canal = args.p_channel as string;
    if (!args.p_token) return { data: null, error: { message: "distribuicao_sem_token_de_plataforma", code: "42501" } };
    const usuarios = (args.p_users as string[] | null) ?? null;
    if (usuarios === null || usuarios.some((u) => u === null)) {
      return { data: null, error: { message: "routing_invalid_members", code: "22023" } };
    }
    const modo = (args.p_mode as string | null) ?? null;
    if (modo !== null && !["manual", "round_robin", "load"].includes(modo)) {
      return { data: null, error: { message: "routing_invalid_mode", code: "22023" } };
    }
    const numero = (db.channel_sessions ?? []).find((s) => s.id === canal && s.organization_id === org && !s.archived_at);
    if (!numero) return { data: null, error: { message: "routing_channel_not_found", code: "P0002" } };
    const recebe = (id: string) =>
      (db.user_organizations ?? []).some(
        (m) => m.organization_id === org && m.user_id === id && !m.revoked_at && ["agent", "manager", "admin"].includes(String(m.role)),
      );
    if (args.p_reset === true) {
      const politica = (db.channel_routing_policies ?? []).find((p) => p.organization_id === org && p.channel_session_id === canal);
      db.channel_routing_policies = (db.channel_routing_policies ?? []).filter((p) => p !== politica);
      if (politica) db.channel_routing_responsibles = (db.channel_routing_responsibles ?? []).filter((r) => r.policy_id !== politica.id);
      return { data: { channel_session_id: canal, policy_id: null, mode: "legacy_unconfigured", user_ids: [] }, error: null };
    }
    const destino = (args.p_default_assignee as string | null) ?? null;
    if (!usuarios.every(recebe) || (destino !== null && !recebe(destino))) {
      return { data: null, error: { message: "routing_invalid_members", code: "22023" } };
    }
    let politica = (db.channel_routing_policies ?? []).find((p) => p.organization_id === org && p.channel_session_id === canal);
    if (!politica) {
      politica = { id: randomUUID(), organization_id: org, channel_session_id: canal };
      (db.channel_routing_policies ??= []).push(politica);
    }
    politica.distribution_mode = modo;
    politica.default_assignee_user_id = destino;
    db.channel_routing_responsibles = (db.channel_routing_responsibles ?? []).filter((r) => r.policy_id !== politica!.id);
    for (const u of [...new Set(usuarios)]) {
      db.channel_routing_responsibles.push({ id: randomUUID(), organization_id: org, policy_id: politica.id, user_id: u });
    }
    return {
      data: { channel_session_id: canal, policy_id: politica.id, mode: usuarios.length === 0 ? "restricted_empty" : "restricted", user_ids: usuarios },
      error: null,
    };
  },

  // MIA-469 — as cópias do fork (9180) das portas do aviso de caso (9102) e do
  // aviso de agendamento (9060, 9326, 9434). O mesmo efeito, nas guardas que os
  // testes de unidade medem: E.164, modo fechado, conexão da empresa e não
  // arquivada, número de conexão da própria empresa, número de cliente só com
  // confirmação (menos o membro da equipe no modo responsável), chave `whatsapp`
  // ausente não mexe, o upsert, e no agendamento o número do aviso de caso, o
  // lembrete e o resumo. A prova no Postgres de verdade é
  // `tests/invariants/avisos-da-equipe-pela-plataforma.test.ts`.
  fn_mia_aviso_de_caso_pela_plataforma: (args, db) => {
    const org = args.p_org as string;
    const recusa = (message: string, code = "22023") => ({ data: null, error: { message, code } });
    const ator = (db.platform_api_tokens ?? []).find((t) => t.id === args.p_token)?.created_by as string | undefined;
    if (!ator) return recusa("aviso_de_caso_sem_token_de_plataforma", "42501");
    const telefone = args.p_telefone as string | null;
    if (!telefone || !/^\+[1-9][0-9]{7,14}$/.test(telefone)) return recusa("aviso_de_caso_telefone_invalido");
    const modo = (args.p_destino_modo as string | null) ?? "fixo";
    if (!["fixo", "responsavel"].includes(modo)) return recusa("aviso_de_caso_destino_invalido");
    const canal = args.p_channel as string | null;
    if (canal && !(db.channel_sessions ?? []).some((s) => s.id === canal && s.organization_id === org && !s.archived_at)) {
      return recusa("aviso_de_caso_canal_invalido");
    }
    const digitos = (x: unknown) => String(x ?? "").replace(/\D/g, "");
    const alvo = digitos(telefone);
    if ((db.channel_sessions ?? []).some((s) => s.organization_id === org && !s.archived_at && digitos(s.phone_number) === alvo)) {
      return recusa("aviso_de_caso_numero_da_propria_org");
    }
    const responsaveis = (args.p_responsaveis as Array<Record<string, unknown>> | null) ?? null;
    const ativos = (db.user_organizations ?? []).filter((m) => m.organization_id === org && !m.revoked_at);
    const deMembro =
      modo === "responsavel" &&
      (ativos.some((m) => m.whatsapp_e164 && digitos(m.whatsapp_e164) === alvo) ||
        (responsaveis ?? []).some((r) => r.whatsapp && digitos(r.whatsapp) === alvo && ativos.some((m) => m.user_id === r.user_id)));
    if (!deMembro && args.p_confirma_contato !== true && (db.contacts ?? []).some((c) => c.organization_id === org && digitos(c.phone_number) === alvo)) {
      return recusa("aviso_de_caso_numero_de_cliente");
    }
    for (const r of responsaveis ?? []) {
      if (!("whatsapp" in r)) continue;
      const numero = r.whatsapp === null || r.whatsapp === "" ? null : `+${digitos(r.whatsapp)}`;
      if (numero !== null && !/^\+[1-9][0-9]{7,14}$/.test(numero)) return recusa("aviso_de_caso_whatsapp_invalido");
      for (const m of ativos) if (m.user_id === r.user_id) m.whatsapp_e164 = numero;
    }
    const tabela = (db.config_aviso_de_caso ??= []);
    const antes = tabela.find((l) => l.organization_id === org);
    const linha = antes ?? { organization_id: org, criado_por: ator, destino_jid: null };
    if (!antes) tabela.push(linha);
    const trocou = antes?.telefone_destino !== telefone;
    const antesLigado = antes?.ligado === true;
    Object.assign(linha, {
      channel_session_id: canal,
      telefone_destino: telefone,
      rotulo: (args.p_rotulo as string | null) ?? null,
      ligado: args.p_ligado === true,
      resposta_whatsapp_habilitada: args.p_resposta_whatsapp_habilitada === true,
      destino_modo: modo,
      modelo_id: (args.p_modelo as string | null) ?? null,
      atualizado_por: ator,
      updated_at: new Date().toISOString(),
      ...(trocou ? { destino_jid: null } : {}),
    });
    return { data: { trocou_numero: trocou, antes_ligado: antesLigado, destino_modo: modo, destino_e_de_membro: deMembro }, error: null };
  },

  fn_mia_aviso_de_agendamento_pela_plataforma: (args, db) => {
    const org = args.p_org as string;
    const recusa = (message: string, code = "22023") => ({ data: null, error: { message, code } });
    const ator = (db.platform_api_tokens ?? []).find((t) => t.id === args.p_token)?.created_by as string | undefined;
    if (!ator) return recusa("aviso_de_agendamento_sem_token_de_plataforma", "42501");
    const usa = args.p_usa_numero_do_aviso_de_caso !== false;
    let canal = (args.p_channel as string | null) ?? null;
    let telefone = (args.p_telefone as string | null) ?? null;
    const digitos = (x: unknown) => String(x ?? "").replace(/\D/g, "");
    if (usa) {
      if (!(db.config_aviso_de_caso ?? []).some((l) => l.organization_id === org && l.channel_session_id)) {
        return recusa("aviso_de_agendamento_sem_aviso_de_caso");
      }
      canal = null;
      telefone = null;
    } else {
      if (!telefone || !/^\+[1-9][0-9]{7,14}$/.test(telefone)) return recusa("aviso_de_agendamento_telefone_invalido");
      if (!canal || !(db.channel_sessions ?? []).some((s) => s.id === canal && s.organization_id === org && !s.archived_at)) {
        return recusa("aviso_de_agendamento_canal_invalido");
      }
      const alvo = digitos(telefone);
      if ((db.channel_sessions ?? []).some((s) => s.organization_id === org && !s.archived_at && digitos(s.phone_number) === alvo)) {
        return recusa("aviso_de_agendamento_numero_da_propria_org");
      }
      if (args.p_confirma_contato !== true && (db.contacts ?? []).some((c) => c.organization_id === org && digitos(c.phone_number) === alvo)) {
        return recusa("aviso_de_agendamento_numero_de_cliente");
      }
    }
    const grupo = (args.p_grupo as string | null) ?? null;
    if (grupo !== null && !/^[0-9-]+@g\.us$/.test(grupo)) return recusa("aviso_de_agendamento_grupo_invalido");
    const tabela = (db.config_aviso_de_agendamento ??= []);
    const antes = tabela.find((l) => l.organization_id === org);
    const linha = antes ?? { organization_id: org, criado_por: ator, lembrar_antes: false, resumo_so_com_agendamento: false };
    if (!antes) tabela.push(linha);
    const resposta = {
      trocou_numero: antes?.telefone_destino !== telefone || antes?.usa_numero_do_aviso_de_caso !== usa,
      antes_ligado: antes?.ligado === true,
      antes_lembrava: linha.lembrar_antes === true,
      antes_resumo_so_com_agendamento: linha.resumo_so_com_agendamento === true,
    };
    Object.assign(linha, {
      usa_numero_do_aviso_de_caso: usa,
      channel_session_id: canal,
      telefone_destino: telefone,
      grupo_destino: grupo,
      ligado: args.p_ligado === true,
      atualizado_por: ator,
      updated_at: new Date().toISOString(),
    });
    if (args.p_lembrar_antes !== null && args.p_lembrar_antes !== undefined) linha.lembrar_antes = args.p_lembrar_antes === true;
    if (args.p_resumo_so_com_agendamento !== null && args.p_resumo_so_com_agendamento !== undefined) {
      linha.resumo_so_com_agendamento = args.p_resumo_so_com_agendamento === true;
    }
    return { data: resposta, error: null };
  },

  fn_mia_e_demonstracao: (args, db) => ({
    data: (db.organizations ?? []).find((o) => o.id === args.p_org)?.demonstracao === true,
    error: null,
  }),
};

export interface OpcoesDoCenario {
  /** A organização é a empresa de demonstração. */
  demonstracao?: boolean;
  /** A organização já tem um número de WhatsApp conectado. */
  comNumero?: boolean;
  /** O número é o OFICIAL (tem conta de WhatsApp Business). */
  numeroOficial?: boolean;
  /** O teto de linhas por resposta do PostgREST (1000 em produção). Ausente = sem corte. */
  maxRows?: number;
}

/** Uma organização fictícia como `plataforma_criar_cliente` a deixa: com o funil semeado e o criador como admin. */
export function cenarioDaImplantacao(opcoes: OpcoesDoCenario = {}) {
  const semeado = funilSemeado(ORG);
  const banco = bancoEmMemoria(
    {
      organizations: [
        {
          id: ORG,
          display_name: "Clínica Exemplo",
          legal_name: "Clínica Exemplo LTDA",
          slug: "clinica-exemplo",
          cnpj: null,
          status: "active",
          timezone: "America/Sao_Paulo",
          locale: "pt-BR",
          currency: "BRL",
          country: null,
          media_retention_days: 365,
          dpo_email: null,
          privacy_policy_url: null,
          settings: {},
          onboarded_at: null,
          updated_at: "2026-01-01T00:00:00.000000+00:00",
          demonstracao: opcoes.demonstracao === true,
        },
      ],
      platform_api_tokens: [{ id: TOKEN, created_by: AUTOR }],
      user_organizations: [
        { id: randomUUID(), organization_id: ORG, user_id: AUTOR, role: "admin", accepted_at: "2026-01-01T00:00:00Z", revoked_at: null, created_at: "2026-01-01T00:00:00Z" },
      ],
      crm_pipelines: semeado.funis,
      crm_stages: semeado.etapas,
      // O par de IA que a plataforma definiu, e o catálogo que o confirma.
      platform_ia: [{ id: 1, provider: "openai", model_id: "modelo-da-plataforma" }],
      ai_models: [{ provider: "openai", model_id: "modelo-da-plataforma", supports_tools: true, deprecated_at: null }],
      channel_sessions: opcoes.comNumero
        ? [
            {
              id: NUMERO,
              organization_id: ORG,
              display_name: "Recepção",
              phone_number: "+5500900000001",
              status: "WORKING",
              // Um provedor de mensagem qualquer: o teste não depende de qual.
              provider: PROVIDERS_DE_MENSAGEM[0],
              archived_at: null,
              waha_session_name: null,
              e_numero_de_avisos: false,
              meta_waba_id: opcoes.numeroOficial ? "conta-oficial-ficticia" : null,
              created_at: "2026-01-01T00:00:00Z",
            },
          ]
        : [],
    },
    {
      ...RPCS,
      // Upstream 1.107 (#4326): o nome da equipe sai de UMA consulta a
      // `fn_nomes_dos_membros`, só para quem tem (ou teve) vínculo com a
      // organização. O nome vem do mesmo mapa que o GoTrue de mentira usa.
      fn_nomes_dos_membros: (args, db) => {
        const ids = new Set((args.p_ids as string[] | null) ?? []);
        const membros = (db.user_organizations ?? []).filter((v) => v.organization_id === args.p_org && ids.has(v.user_id as string));
        const data = [...new Set(membros.map((v) => v.user_id as string))].map((id) => ({
          user_id: id,
          full_name: usuarios.get(id)?.nome ?? null,
          email: usuarios.get(id)?.email ?? null,
        }));
        return { data, error: null };
      },
    },
    { maxRows: opcoes.maxRows },
  );

  // O que o PostgREST não alcança e o código pede ao GoTrue e ao Storage.
  const usuarios = new Map<string, { email: string; nome: string }>([
    [AUTOR, { email: "implantador@exemplo.invalid", nome: "Pessoa Implantadora" }],
  ]);
  const cliente = Object.assign(banco.cliente, {
    auth: {
      admin: {
        getUserById: async (id: string) => {
          const u = usuarios.get(id);
          return { data: { user: u ? { id, email: u.email, user_metadata: { full_name: u.nome } } : null }, error: null };
        },
      },
    },
    storage: {
      from: () => ({ upload: async () => ({ data: { path: "guardado" }, error: null }) }),
    },
  });

  return { banco, cliente, usuarios };
}

export interface RespostaDaFerramenta {
  erro: boolean;
  texto: string;
  /** O JSON da resposta, quando a ferramenta devolveu um. */
  dados: Record<string, unknown>;
}

/**
 * Um cliente MCP ligado ao servidor de plataforma, em memória. É o caminho
 * inteiro: `tools/list`, a guarda da operação, a conferência dos argumentos, o
 * handler e a resposta em texto, como o Claude Code veria.
 */
export async function clienteMcp(
  criarServidor: (token: { tokenId: string; operacoes: string[] }, requestId: string) => { connect: (t: never) => Promise<void> },
  operacoes: string[],
) {
  const servidor = criarServidor({ tokenId: TOKEN, operacoes }, "req-teste");
  const [ladoDoCliente, ladoDoServidor] = InMemoryTransport.createLinkedPair();
  await servidor.connect(ladoDoServidor as never);
  const cliente = new Client({ name: "teste-de-implantacao", version: "0.0.0" });
  await cliente.connect(ladoDoCliente);

  return {
    listar: async () => (await cliente.listTools()).tools,
    chamar: async (nome: string, args: Record<string, unknown> = {}): Promise<RespostaDaFerramenta> => {
      const r = (await cliente.callTool({ name: nome, arguments: args })) as {
        isError?: boolean;
        content: Array<{ type: string; text: string }>;
      };
      const texto = r.content.map((c) => c.text).join("\n");
      let dados: Record<string, unknown> = {};
      try {
        dados = JSON.parse(texto) as Record<string, unknown>;
      } catch {
        // Recusa em texto corrido: `dados` fica vazio, `texto` carrega a frase.
      }
      return { erro: r.isError === true, texto, dados };
    },
    fechar: () => cliente.close(),
  };
}

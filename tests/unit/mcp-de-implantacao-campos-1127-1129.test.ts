/**
 * FORK MIA (MIA-419) — TRÊS ESCOLHAS DO UPSTREAM 1.127 E 1.129 QUE SÓ A TELA GRAVAVA,
 * cada uma como campo novo numa ferramenta que já existia:
 *
 *   - o lembrete sem o link da reunião, por degrau (1.127, #5154, 9479,
 *     `calendar_event_types.reminder_sem_link_offsets_minutes`):
 *     `sem_link_minutos` em plataforma_ligar_lembrete, e a leitura na seção
 *     `agenda` de plataforma_ver_configuracao;
 *   - o prazo do link de autorização do servidor MCP do agente (1.127, #5126,
 *     `oauth_metadados.prazo_do_link_minutos`, 10 a 1440):
 *     `prazo_do_link_minutos` em cada item de `servidores_mcp` de
 *     plataforma_garantir_agente, e a leitura em plataforma_ver_agentes;
 *   - o destino Google por regra (1.129, #5286, 9509, `google_customer_id` e
 *     `google_login_customer_id` por regra): `conta_de_destino` e
 *     `conta_gerente` em plataforma_garantir_conversoes_do_google (e
 *     `conta_de_destino` em plataforma_ligar_conversoes), e a leitura
 *     `google_por_conta_de_destino` em plataforma_ver_conversoes.
 *
 * O que se mede é o BANCO: o que foi gravado, a reexecução que não escreve, a
 * recusa que ensina e que quem não manda o campo fica como antes. E a cerca de
 * empresa: a Academia Alfa não enxerga nem grava o que é da Academia Beta.
 *
 * Nenhum dado daqui é de cliente real: empresas fictícias, endereços em
 * `example.com`, ids de conta inventados.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { cenarioDaImplantacao, clienteMcp, ORG, OUTRA_ORG, TODAS_AS_OPERACOES } from "@/tests/helpers/implantacao-em-memoria";
import type { Linha } from "@/tests/helpers/banco-em-memoria";

const estado = vi.hoisted(() => {
  // Antes de qualquer import: `lib/env.ts` lê a chave que cifra o segredo do servidor.
  process.env.AI_CRED_AES_KEY = "iBc1Z2gYaAH4rEHs1dHQ2dvNQ6t4OfrdE1/Y6OSvtZY=";
  return { cliente: null as unknown };
});

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => estado.cliente }));
vi.mock("@/lib/audit", () => ({
  audit: vi.fn(async () => undefined),
  auditForOrganizations: vi.fn(async () => undefined),
  isServiceRoleConfigured: () => true,
  hashEmail: (e: string) => e,
}));
vi.mock("@/lib/ai/embeddings/chave", () => ({ temChaveDeEmbedding: vi.fn(async () => true) }));
vi.mock("@/lib/branding/saida", () => ({ marcaDaSaida: vi.fn(async () => ({ nome: "Marca Exemplo" })) }));
vi.mock("@/lib/plataformas-de-anuncio/credenciais", () => ({ lerCredencial: async () => ({ ok: false, motivo: "sem_conexao" }) }));
// A rede do OAuth: descoberta e registro automático de mentira. Nenhuma chamada sai.
vi.mock("@/lib/mcp/servidor-externo/do-agente/oauth", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  descobrir: vi.fn(async (endpoint: string) => ({
    recurso: endpoint,
    emissor: "https://login.example.com",
    authorization_endpoint: "https://login.example.com/authorize",
    token_endpoint: "https://login.example.com/token",
    registration_endpoint: "https://login.example.com/register",
    revocation_endpoint: "https://login.example.com/revoke",
    escopos_suportados: ["pedidos:ler"],
    metodosDeAutenticacaoNoToken: ["none"],
  })),
  registrarCliente: vi.fn(async () => "cliente-dinamico-ficticio"),
}));
vi.mock("@/lib/mcp/servidor-externo/do-agente/revogacao", () => ({ revogarAcessosDoServidor: vi.fn(async () => 0) }));

const { criarServidorDePlataforma } = await import("@/lib/mcp-plataforma/servidor");

async function preparar() {
  const cenario = cenarioDaImplantacao({});
  estado.cliente = cenario.cliente;
  const tabela = (nome: string) => cenario.banco.tabela(nome) as Linha[];
  // A Academia Alfa é a empresa do cenário; a Academia Beta é a vizinha da mesma instalação.
  tabela("organizations").find((o) => o.id === ORG)!.display_name = "Academia Alfa";
  tabela("organizations").push({
    ...tabela("organizations").find((o) => o.id === ORG)!,
    id: OUTRA_ORG,
    display_name: "Academia Beta",
    legal_name: "Academia Beta LTDA",
    slug: "academia-beta",
  });
  const mcp = await clienteMcp(criarServidorDePlataforma as never, TODAS_AS_OPERACOES);
  return { ...cenario, mcp, tabela };
}
type Cenario = Awaited<ReturnType<typeof preparar>>;

async function ok(c: Cenario, nome: string, args: Record<string, unknown>) {
  const r = await c.mcp.chamar(nome, { organization_id: ORG, ...args });
  expect(r.erro, `${nome}: ${r.texto}`).toBe(false);
  return r;
}

async function recusa(c: Cenario, nome: string, args: Record<string, unknown>) {
  const r = await c.mcp.chamar(nome, { organization_id: ORG, ...args });
  expect(r.erro, `${nome} deveria recusar: ${r.texto}`).toBe(true);
  return r.texto;
}

beforeEach(() => vi.clearAllMocks());

// ---------------------------------------------------------------------------
// 1. O lembrete sem o link da reunião, por degrau (1.127, 9479)
// ---------------------------------------------------------------------------

describe("plataforma_ligar_lembrete · CAMPO NOVO `sem_link_minutos` (upstream 1.127, 9479)", () => {
  const TIPO_ALFA = "0b000000-0000-4000-8000-0000000000a1";
  const TIPO_BETA = "0b000000-0000-4000-8000-0000000000b1";
  const tipo = (id: string, organization_id: string, name: string): Linha => ({
    id,
    organization_id,
    name,
    slug: name.toLowerCase().replace(/\s+/g, "-"),
    category: "consulta",
    duration_minutes: 60,
    location_kind: "google_meet",
    is_active: true,
    reminder_enabled: false,
    reminder_minutes_before: 1440,
    reminder_extra_offsets_minutes: [],
    reminder_body: null,
    reminder_sem_link_offsets_minutes: [],
  });

  async function comTipos() {
    const c = await preparar();
    c.tabela("calendar_event_types").push(tipo(TIPO_ALFA, ORG, "Aula experimental"), {
      ...tipo(TIPO_BETA, OUTRA_ORG, "Aula experimental"),
      reminder_enabled: true,
      reminder_extra_offsets_minutes: [180],
      reminder_sem_link_offsets_minutes: [180],
    });
    return c;
  }
  const doTipo = (c: Cenario, id: string) => c.tabela("calendar_event_types").find((t) => t.id === id)!;
  const tipoLido = async (c: Cenario) => {
    const r = await ok(c, "plataforma_ver_configuracao", { secoes: ["agenda"] });
    return ((r.dados.agenda as Linha).tipos as Linha[]).find((t) => t.nome === "Aula experimental")!;
  };

  it("grava quais degraus saem sem o link, a leitura devolve, repetir responde ja_estava e [] volta a todos levarem", async () => {
    const c = await comTipos();
    const r = await ok(c, "plataforma_ligar_lembrete", {
      tipo: "Aula experimental",
      ligado: true,
      minutos_antes: 1440,
      extras_minutos: [180],
      sem_link_minutos: [1440],
    });
    expect(r.dados).toMatchObject({ desfecho: "atualizou" });
    expect(doTipo(c, TIPO_ALFA)).toMatchObject({
      reminder_enabled: true,
      reminder_extra_offsets_minutes: [180],
      reminder_sem_link_offsets_minutes: [1440],
    });
    expect(JSON.stringify(r.dados.mudancas)).toContain("lembretes sem o link da reunião");
    expect(await tipoLido(c)).toMatchObject({ lembrete_minutos_antes: 1440, lembrete_extras_minutos: [180], lembrete_sem_link_minutos: [1440] });

    // O mesmo pedido, até com a lista em outra ordem e repetida: nada escrito.
    const escritas = c.banco.escritas.length;
    const deNovo = await ok(c, "plataforma_ligar_lembrete", { tipo: "Aula experimental", ligado: true, sem_link_minutos: [1440, 1440] });
    expect(deNovo.dados).toMatchObject({ desfecho: "ja_estava", mudancas: [] });
    expect(c.banco.escritas.length).toBe(escritas);

    await ok(c, "plataforma_ligar_lembrete", { tipo: "Aula experimental", ligado: true, sem_link_minutos: [] });
    expect(doTipo(c, TIPO_ALFA).reminder_sem_link_offsets_minutes).toEqual([]);
    expect((await tipoLido(c)).lembrete_sem_link_minutos).toEqual([]);
  });

  it("degrau que não existe no tipo é recusado com a lista dos que existem, e nada é gravado", async () => {
    const c = await comTipos();
    const antes = JSON.stringify(doTipo(c, TIPO_ALFA));
    const texto = await recusa(c, "plataforma_ligar_lembrete", { tipo: "Aula experimental", ligado: true, sem_link_minutos: [60] });
    expect(texto).toContain("60 não é degrau");
    expect(texto).toContain("Os degraus são 1440");
    expect(JSON.stringify(doTipo(c, TIPO_ALFA))).toBe(antes);

    // O degrau pedido no MESMO pedido vale.
    await ok(c, "plataforma_ligar_lembrete", { tipo: "Aula experimental", ligado: true, extras_minutos: [60], sem_link_minutos: [60] });
    expect(doTipo(c, TIPO_ALFA)).toMatchObject({ reminder_extra_offsets_minutes: [60], reminder_sem_link_offsets_minutes: [60] });
  });

  it("sem o campo, nada muda na escolha; o degrau que some não deixa entrada velha", async () => {
    const c = await comTipos();
    await ok(c, "plataforma_ligar_lembrete", { tipo: "Aula experimental", ligado: true, extras_minutos: [180, 60], sem_link_minutos: [180, 60] });
    // Só o texto: a escolha fica.
    await ok(c, "plataforma_ligar_lembrete", { tipo: "Aula experimental", ligado: true, mensagem: "Até amanhã!" });
    expect(doTipo(c, TIPO_ALFA).reminder_sem_link_offsets_minutes).toEqual([180, 60]);
    // O degrau de 60 sai: a entrada dele sai junto, a de 180 fica.
    await ok(c, "plataforma_ligar_lembrete", { tipo: "Aula experimental", ligado: true, extras_minutos: [180] });
    expect(doTipo(c, TIPO_ALFA).reminder_sem_link_offsets_minutes).toEqual([180]);
  });

  it("⭐ a Academia Alfa não grava no tipo da Academia Beta, nem enxerga a escolha dela", async () => {
    const c = await comTipos();
    const daBeta = JSON.stringify(doTipo(c, TIPO_BETA));
    // O degrau de 180 é da Beta: no tipo da Alfa ele não existe.
    expect(await recusa(c, "plataforma_ligar_lembrete", { tipo: "Aula experimental", ligado: true, sem_link_minutos: [180] })).toContain(
      "180 não é degrau",
    );
    await ok(c, "plataforma_ligar_lembrete", { tipo: TIPO_ALFA, ligado: true, sem_link_minutos: [1440] });
    expect(JSON.stringify(doTipo(c, TIPO_BETA))).toBe(daBeta);
    // Pelo id, o tipo da Beta não é achado para a Alfa.
    expect(await recusa(c, "plataforma_ligar_lembrete", { tipo: TIPO_BETA, ligado: true, sem_link_minutos: [] })).toContain("Não achei o tipo");
    expect(JSON.stringify(doTipo(c, TIPO_BETA))).toBe(daBeta);
    const lido = await tipoLido(c);
    expect(lido).toMatchObject({ id: TIPO_ALFA, lembrete_sem_link_minutos: [1440] });
  });
});

// ---------------------------------------------------------------------------
// 2. O prazo do link de autorização do servidor MCP do agente (1.127, #5126)
// ---------------------------------------------------------------------------

describe("plataforma_garantir_agente · CAMPO NOVO `prazo_do_link_minutos` em `servidores_mcp` (upstream 1.127)", () => {
  const PROMPT = "Você é a Bia, atendente da Academia Alfa. Entenda o que a pessoa procura antes de oferecer um plano.";
  const OAUTH = { nome: "Conta do aluno", endereco: "https://conta.example.com/mcp", autenticacao: "oauth_por_contato", escopos: ["pedidos:ler"] };

  async function comModulo() {
    const c = await preparar();
    c.tabela("platform_config").push({ chave: "MODULO_MCP_POR_AGENTE", valor: "ligado" });
    return c;
  }
  const servidoresDa = (c: Cenario, org: string) => c.tabela("ai_agent_mcp_servers").filter((s) => s.organization_id === org);
  const prazoGravado = (l: Linha) => (l.oauth_metadados as { prazo_do_link_minutos?: number }).prazo_do_link_minutos;
  const lidoNaAlfa = async (c: Cenario) => {
    const r = await ok(c, "plataforma_ver_agentes", { agente: "Bia" });
    return JSON.stringify(r.dados);
  };

  it("grava o prazo, a leitura devolve, repetir responde ja_estava, e sem o campo fica o gravado", async () => {
    const c = await comModulo();
    const r = await ok(c, "plataforma_garantir_agente", { nome: "Bia", prompt: PROMPT, servidores_mcp: [{ ...OAUTH, prazo_do_link_minutos: 120 }] });
    expect(prazoGravado(servidoresDa(c, ORG)[0]!)).toBe(120);
    expect(r.dados.servidores_mcp).toMatchObject([{ desfecho: "criou", servidor: { oauth: { prazo_do_link_minutos: 120 } } }]);
    expect(JSON.stringify(r.dados.com_o_humano)).toContain("aberto por 120 minutos");
    expect(await lidoNaAlfa(c)).toContain('"prazo_do_link_minutos":120');

    const escritas = c.banco.escritas.filter((e) => e.tabela === "ai_agent_mcp_servers").length;
    const deNovo = await ok(c, "plataforma_garantir_agente", { nome: "Bia", servidores_mcp: [{ ...OAUTH, prazo_do_link_minutos: 120 }] });
    expect(deNovo.dados).toMatchObject({ servidores_mcp: [{ desfecho: "ja_estava" }] });
    // Sem o campo: o gravado fica (o que a tela ou o MCP gravou), e nada é escrito.
    const semCampo = await ok(c, "plataforma_garantir_agente", { nome: "Bia", servidores_mcp: [OAUTH] });
    expect(semCampo.dados).toMatchObject({ servidores_mcp: [{ desfecho: "ja_estava" }] });
    expect(c.banco.escritas.filter((e) => e.tabela === "ai_agent_mcp_servers").length).toBe(escritas);
    expect(prazoGravado(servidoresDa(c, ORG)[0]!)).toBe(120);

    // Trocar o prazo atualiza.
    const trocar = await ok(c, "plataforma_garantir_agente", { nome: "Bia", servidores_mcp: [{ ...OAUTH, prazo_do_link_minutos: 1440 }] });
    expect(trocar.dados).toMatchObject({ servidores_mcp: [{ desfecho: "atualizou" }] });
    expect(prazoGravado(servidoresDa(c, ORG)[0]!)).toBe(1440);
  });

  it("sem o campo no cadastro novo, vale o padrão (10), como antes", async () => {
    const c = await comModulo();
    await ok(c, "plataforma_garantir_agente", { nome: "Bia", prompt: PROMPT, servidores_mcp: [OAUTH] });
    expect(prazoGravado(servidoresDa(c, ORG)[0]!)).toBe(10);
  });

  it("fora da faixa (10 a 1440), ou num servidor sem OAuth, é recusado e nada é gravado", async () => {
    const c = await comModulo();
    for (const prazo of [5, 1441]) {
      await recusa(c, "plataforma_garantir_agente", { nome: "Bia", prompt: PROMPT, servidores_mcp: [{ ...OAUTH, prazo_do_link_minutos: prazo }] });
    }
    expect(servidoresDa(c, ORG)).toEqual([]);
    const texto = await recusa(c, "plataforma_garantir_agente", {
      nome: "Bia",
      prompt: PROMPT,
      servidores_mcp: [{ nome: "Pedidos", endereco: "https://pedidos.example.com/mcp", autenticacao: "nenhuma", prazo_do_link_minutos: 60 }],
    });
    expect(texto).toContain('só existe com `autenticacao: "oauth_por_contato"`');
    expect(servidoresDa(c, ORG)).toEqual([]);
  });

  it("⭐ a Academia Alfa não muda nem enxerga o prazo do servidor da Academia Beta", async () => {
    const c = await comModulo();
    await ok(c, "plataforma_garantir_agente", { nome: "Bia", prompt: PROMPT, servidores_mcp: [{ ...OAUTH, prazo_do_link_minutos: 120 }] });
    const daAlfa = servidoresDa(c, ORG)[0]!;
    // A Beta tem o seu agente e o seu servidor, com o mesmo nome e outro prazo.
    const daBeta: Linha = {
      ...daAlfa,
      id: "0c000000-0000-4000-8000-0000000000b1",
      organization_id: OUTRA_ORG,
      agent_id: "0c000000-0000-4000-8000-0000000000b2",
      oauth_metadados: { ...(daAlfa.oauth_metadados as Linha), prazo_do_link_minutos: 777 },
    };
    c.tabela("ai_agent_mcp_servers").push(daBeta);
    const antesDaBeta = JSON.stringify(daBeta);

    await ok(c, "plataforma_garantir_agente", { nome: "Bia", servidores_mcp: [{ ...OAUTH, prazo_do_link_minutos: 240 }] });
    expect(prazoGravado(servidoresDa(c, ORG)[0]!)).toBe(240);
    expect(JSON.stringify(servidoresDa(c, OUTRA_ORG)[0])).toBe(antesDaBeta);
    const lido = await lidoNaAlfa(c);
    expect(lido).toContain('"prazo_do_link_minutos":240');
    expect(lido).not.toContain("777");
    expect(lido).not.toContain(daBeta.id as string);
  });
});

// ---------------------------------------------------------------------------
// 3. O destino Google por regra (1.129, #5286, 9509)
// ---------------------------------------------------------------------------

describe("plataforma_garantir_conversoes_do_google · CAMPOS NOVOS `conta_de_destino` e `conta_gerente` (upstream 1.129, 9509)", () => {
  const FUNIL = "0d000000-0000-4000-8000-0000000000c1";
  const ETAPA = "0d000000-0000-4000-8000-0000000000e2";
  const FUNIL_BETA = "0d000000-0000-4000-8000-0000000000d1";
  const ETAPA_BETA = "0d000000-0000-4000-8000-0000000000d2";
  const REGRA = { etapa: "Qualificação", nome: "Lead qualificado", acao_de_conversao_id: "7123456789", categoria: "QUALIFIED_LEAD" };
  const DA_FILIAL = { ...REGRA, nome: "Lead qualificado (filial)", acao_de_conversao_id: "5550001111", conta_de_destino: "123-456-7890", conta_gerente: "9876543210" };

  async function comFunil() {
    const c = await preparar();
    const funil = (id: string, organization_id: string): Linha => ({
      id,
      organization_id,
      name: "Matrículas",
      slug: "matriculas",
      position: 1,
      is_default: false,
      is_archived: false,
    });
    const etapa = (id: string, organization_id: string, pipeline_id: string): Linha => ({
      id,
      organization_id,
      pipeline_id,
      name: "Qualificação",
      slug: "qualificacao",
      position: 1,
      is_won: false,
      is_lost: false,
      is_archived: false,
    });
    c.tabela("crm_pipelines").push(funil(FUNIL, ORG), funil(FUNIL_BETA, OUTRA_ORG));
    c.tabela("crm_stages").push(etapa(ETAPA, ORG, FUNIL), etapa(ETAPA_BETA, OUTRA_ORG, FUNIL_BETA));
    // A Beta já tem a regra dela, ligada, para a mesma conta de destino.
    c.tabela("google_ads_conversion_rules").push({
      id: "0d000000-0000-4000-8000-0000000000f9",
      organization_id: OUTRA_ORG,
      stage_id: ETAPA_BETA,
      event_name: `Etapa:${ETAPA_BETA}`,
      label: "Regra da Beta",
      google_action_id: "4440002222",
      google_customer_id: "1234567890",
      google_login_customer_id: null,
      category: "DEFAULT",
      included_in_conversions: true,
      channel: "todos",
      enabled: true,
      configured_at: "2026-11-27T00:00:00Z",
    });
    return c;
  }
  const regras = (c: Cenario, org: string) => c.tabela("google_ads_conversion_rules").filter((l) => l.organization_id === org);
  const daConta = (c: Cenario, conta: string | null) => regras(c, ORG).find((l) => (l.google_customer_id ?? null) === conta);

  it("a regra da conta de destino nasce DESLIGADA ao lado da padrão, com o mesmo evento; a leitura devolve as duas; repetir não escreve", async () => {
    const c = await comFunil();
    const r = await ok(c, "plataforma_garantir_conversoes_do_google", { funil: "Matrículas", regras: [REGRA, DA_FILIAL] });
    expect(r.dados.etapas).toEqual([
      { etapa: "Qualificação", desfecho: "criou", ligada: false },
      { etapa: "Qualificação", conta_de_destino: "1234567890", desfecho: "criou", ligada: false },
    ]);
    expect(regras(c, ORG)).toHaveLength(2);
    expect(daConta(c, null)).toMatchObject({ google_action_id: "7123456789", google_login_customer_id: null, event_name: `Etapa:${ETAPA}`, enabled: false });
    expect(daConta(c, "1234567890")).toMatchObject({
      google_action_id: "5550001111",
      google_login_customer_id: "9876543210",
      event_name: `Etapa:${ETAPA}`,
      enabled: false,
    });

    const lido = await ok(c, "plataforma_ver_conversoes", {});
    const etapa = ((lido.dados.funis as Linha[])[0]!.etapas as Linha[])[0]!;
    expect(etapa.google).toMatchObject({ nome: "Lead qualificado", acao_de_conversao_id: "7123456789" });
    expect(etapa.google_por_conta_de_destino).toEqual([
      {
        conta_de_destino: "1234567890",
        conta_gerente: "9876543210",
        ligada: false,
        nome: "Lead qualificado (filial)",
        acao_de_conversao_id: "5550001111",
        categoria: "QUALIFIED_LEAD",
        canal: "todos",
        incluir_em_conversoes: true,
      },
    ]);

    const escritas = c.banco.escritas.length;
    const deNovo = await ok(c, "plataforma_garantir_conversoes_do_google", {
      funil: "Matrículas",
      regras: [REGRA, { ...DA_FILIAL, conta_de_destino: "1234567890" }],
    });
    expect((deNovo.dados.etapas as Linha[]).map((e) => e.desfecho)).toEqual(["ja_estava", "ja_estava"]);
    expect(c.banco.escritas.length).toBe(escritas);
  });

  it("ligar com `conta_de_destino` mexe só na regra daquela conta; sem o campo, só na da conta padrão, como antes", async () => {
    const c = await comFunil();
    await ok(c, "plataforma_garantir_conversoes_do_google", { funil: "Matrículas", regras: [REGRA, DA_FILIAL] });

    const filial = await ok(c, "plataforma_ligar_conversoes", { plataforma: "google", funil: "Matrículas", ligada: true, conta_de_destino: "1234567890" });
    expect(filial.dados.etapas).toMatchObject([{ etapa: "Qualificação", conta_de_destino: "1234567890", desfecho: "atualizou", ligada: true }]);
    expect(daConta(c, "1234567890")!.enabled).toBe(true);
    expect(daConta(c, null)!.enabled).toBe(false);

    await ok(c, "plataforma_ligar_conversoes", { plataforma: "google", funil: "Matrículas", ligada: true });
    expect(daConta(c, null)!.enabled).toBe(true);
    await ok(c, "plataforma_ligar_conversoes", { plataforma: "google", funil: "Matrículas", ligada: false });
    expect(daConta(c, null)!.enabled).toBe(false);
    expect(daConta(c, "1234567890")!.enabled).toBe(true);

    // Ligada, a regra da conta de destino não é editada por aqui (nem a conta gerente).
    const texto = await recusa(c, "plataforma_garantir_conversoes_do_google", {
      funil: "Matrículas",
      regras: [{ ...DA_FILIAL, conta_gerente: null }],
    });
    expect(texto).toContain("está LIGADA em «Qualificação» (conta 1234567890)");
    expect(daConta(c, "1234567890")!.google_login_customer_id).toBe("9876543210");

    // Conta sem regra no funil: recusa que manda criar.
    expect(
      await recusa(c, "plataforma_ligar_conversoes", { plataforma: "google", funil: "Matrículas", ligada: true, conta_de_destino: "1112223333" }),
    ).toContain("para a conta 1112223333");
  });

  it("recusa o id de conta fora do formato, a conta gerente sem destino, o destino repetido e o destino fora do Google", async () => {
    const c = await comFunil();
    const pedir = (regras: unknown[]) => recusa(c, "plataforma_garantir_conversoes_do_google", { funil: "Matrículas", regras });
    expect(await pedir([{ ...REGRA, conta_de_destino: "12345" }])).toContain("não é um id de conta do Google Ads");
    expect(await pedir([{ ...REGRA, conta_de_destino: "1234567890", conta_gerente: "AW-1" }])).toContain("`conta_gerente` «AW-1»");
    expect(await pedir([{ ...REGRA, conta_gerente: "9876543210" }])).toContain("só acompanha uma `conta_de_destino`");
    expect(await pedir([DA_FILIAL, { ...DA_FILIAL, conta_de_destino: "1234567890" }])).toContain("duas vezes em `regras` para a conta 1234567890");
    expect(regras(c, ORG)).toEqual([]);
    expect(
      await recusa(c, "plataforma_ligar_conversoes", { plataforma: "meta", funil: "Matrículas", ligada: true, conta_de_destino: "1234567890" }),
    ).toContain("só do Google Ads");
  });

  it("a conta padrão e um destino que são a mesma conta não ficam ligados juntos na etapa (régua da tela)", async () => {
    const c = await comFunil();
    c.tabela("ad_platform_connections").push({ organization_id: ORG, platform: "google_ads", google_customer_id: "123-456-7890", enabled: false });
    await ok(c, "plataforma_garantir_conversoes_do_google", { funil: "Matrículas", regras: [REGRA, DA_FILIAL] });
    await ok(c, "plataforma_ligar_conversoes", { plataforma: "google", funil: "Matrículas", ligada: true });
    const texto = await recusa(c, "plataforma_ligar_conversoes", { plataforma: "google", funil: "Matrículas", ligada: true, conta_de_destino: "1234567890" });
    expect(texto).toContain("apontam para a MESMA conta");
    expect(daConta(c, "1234567890")!.enabled).toBe(false);
  });

  it("⭐ a Academia Alfa não enxerga nem liga a regra da Academia Beta, mesmo com a mesma conta de destino", async () => {
    const c = await comFunil();
    const daBeta = JSON.stringify(regras(c, OUTRA_ORG));
    await ok(c, "plataforma_garantir_conversoes_do_google", { funil: "Matrículas", regras: [DA_FILIAL] });
    await ok(c, "plataforma_ligar_conversoes", { plataforma: "google", funil: "Matrículas", ligada: true, conta_de_destino: "1234567890" });
    await ok(c, "plataforma_ligar_conversoes", { plataforma: "google", funil: "Matrículas", ligada: false, conta_de_destino: "1234567890" });
    expect(JSON.stringify(regras(c, OUTRA_ORG))).toBe(daBeta);

    const lido = JSON.stringify((await ok(c, "plataforma_ver_conversoes", {})).dados);
    expect(lido).not.toContain("Regra da Beta");
    expect(lido).not.toContain("4440002222");
    expect(lido).not.toContain(ETAPA_BETA);
  });
});

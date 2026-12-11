/**
 * FORK MIA (MIA-414) — AS SEIS ESCOLHAS DO UPSTREAM 1.122 A 1.125 QUE O MCP DE
 * PLATAFORMA SÓ LÊ.
 *
 * Estavam no "Falta no MCP" de `docs/fork/mcp-de-implantacao.md` porque gravar
 * pede decisão. Ler não pede, e a implantação precisa ver o estado sem abrir a
 * tela. Um bloco por leitura, cada um com as mesmas três provas:
 *
 *   - a empresa que ninguém mexeu lê o PADRÃO (tudo nasce desligado);
 *   - o valor gravado aparece como o motor o lê;
 *   - a Academia Alfa não vê a escolha da Academia Beta.
 *
 * E a régua da tarefa: nenhuma leitura grava (`escritas` não muda).
 *
 * Nenhum dado daqui é de cliente real: empresas fictícias e nomes inventados.
 */
import { randomUUID } from "node:crypto";

import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  cenarioDaImplantacao,
  clienteMcp,
  NUMERO,
  ORG,
  OUTRA_ORG,
  TODAS_AS_OPERACOES,
} from "@/tests/helpers/implantacao-em-memoria";
import type { Linha } from "@/tests/helpers/banco-em-memoria";

const estado = vi.hoisted(() => ({ cliente: null as unknown }));

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => estado.cliente }));
vi.mock("@/lib/audit", () => ({
  audit: vi.fn(async () => undefined),
  auditForOrganizations: vi.fn(async () => undefined),
  isServiceRoleConfigured: () => true,
  hashEmail: (e: string) => e,
}));
vi.mock("@/lib/ai/embeddings/chave", () => ({ temChaveDeEmbedding: vi.fn(async () => true) }));

const { criarServidorDePlataforma } = await import("@/lib/mcp-plataforma/servidor");
const { PACING_DEFAULTS } = await import("@/lib/agent-engine/pacing/defaults");

const NUMERO_DA_BETA = "0e000000-0000-4000-8000-0000000000b1";
const RECEPCIONISTA = "0b000000-0000-4000-8000-0000000000a1";
const QUEM_SAIU = "0b000000-0000-4000-8000-0000000000a2";
const DA_BETA = "0b000000-0000-4000-8000-0000000000b1";

/** Tudo LIGADO: o que a Academia Beta escolheu e a Academia Alfa não pode ver. */
const SETTINGS_TUDO_LIGADO = {
  calls: { block_incoming: true },
  menu_de_atendimento: { ativa: true, boas_vindas: "Olá! Escolha uma opção.", opcoes: [{ tipo: "fila", rotulo: "Falar com a recepção" }] },
  aviso_de_caso_nao_avisar: { user_ids: [DA_BETA] },
};

async function preparar() {
  const cenario = cenarioDaImplantacao({ comNumero: true });
  estado.cliente = cenario.cliente;
  const tabela = (nome: string) => cenario.banco.tabela(nome) as Linha[];
  tabela("organizations")[0]!.display_name = "Academia Alfa";
  tabela("organizations").push({
    ...tabela("organizations")[0]!,
    id: OUTRA_ORG,
    display_name: "Academia Beta",
    slug: "academia-beta",
    settings: SETTINGS_TUDO_LIGADO,
  });
  tabela("channel_sessions").push({ ...tabela("channel_sessions")[0]!, id: NUMERO_DA_BETA, organization_id: OUTRA_ORG, display_name: "Beta" });
  const vinculo = (org: string, user: string, revogado = false) => ({
    id: randomUUID(),
    organization_id: org,
    user_id: user,
    role: "agent",
    accepted_at: "2026-01-02T00:00:00Z",
    revoked_at: revogado ? "2026-02-01T00:00:00Z" : null,
    created_at: "2026-01-02T00:00:00Z",
  });
  tabela("user_organizations").push(vinculo(ORG, RECEPCIONISTA), vinculo(ORG, QUEM_SAIU, true), vinculo(OUTRA_ORG, DA_BETA));
  cenario.usuarios.set(RECEPCIONISTA, { email: "recepcao@exemplo.invalid", nome: "Pessoa da Recepção" });
  cenario.usuarios.set(QUEM_SAIU, { email: "saiu@exemplo.invalid", nome: "Pessoa que Saiu" });
  cenario.usuarios.set(DA_BETA, { email: "beta@exemplo.invalid", nome: "Pessoa da Beta" });
  const mcp = await clienteMcp(criarServidorDePlataforma as never, TODAS_AS_OPERACOES);
  return { ...cenario, mcp, tabela };
}
type Cenario = Awaited<ReturnType<typeof preparar>>;

async function ok(c: Cenario, nome: string, args: Record<string, unknown>) {
  const r = await c.mcp.chamar(nome, { organization_id: ORG, ...args });
  expect(r.erro, `${nome}: ${r.texto}`).toBe(false);
  return r;
}

/** Lê e confere que a leitura não escreveu nada. */
async function ler(c: Cenario, nome: string, args: Record<string, unknown>) {
  const antes = c.banco.escritas.length;
  const r = await ok(c, nome, args);
  expect(c.banco.escritas.length, `${nome} escreveu no banco`).toBe(antes);
  return r.dados;
}

const settingsDaAlfa = (c: Cenario) => c.tabela("organizations").find((o) => o.id === ORG)! as { settings: Record<string, unknown> };

beforeEach(() => {
  vi.clearAllMocks();
  process.env.OPENAI_API_KEY = "chave-ficticia-de-teste";
});

// ---------------------------------------------------------------------------

describe("1.124 (9455, 9456) · `teto_so_abordagem` de cada número, na seção canais", () => {
  const numeroDa = (dados: Record<string, unknown>, id: string) => (dados.canais as Linha[]).find((n) => n.id === id);

  it("sem linha em channel_knobs: desligado, com o teto do follow-up padrão do motor", async () => {
    const c = await preparar();
    const dados = await ler(c, "plataforma_ver_configuracao", { secoes: ["canais"] });
    expect(numeroDa(dados, NUMERO)!.teto_so_abordagem).toEqual({
      ligado: false,
      followup_por_dia: PACING_DEFAULTS.followupDailyCap,
      followup_por_dia_proprio: false,
    });
  });

  it("ligado com teto próprio: lê como o motor; teto torto vale o padrão; a Alfa não vê o número da Beta", async () => {
    const c = await preparar();
    c.tabela("channel_knobs").push(
      { organization_id: ORG, channel_session_id: NUMERO, teto_so_abordagem: true, followup_daily_cap: 80 },
      { organization_id: OUTRA_ORG, channel_session_id: NUMERO_DA_BETA, teto_so_abordagem: true, followup_daily_cap: 999 },
    );
    const dados = await ler(c, "plataforma_ver_configuracao", { secoes: ["canais"] });
    expect(numeroDa(dados, NUMERO)!.teto_so_abordagem).toEqual({ ligado: true, followup_por_dia: 80, followup_por_dia_proprio: true });
    expect(numeroDa(dados, NUMERO_DA_BETA)).toBeUndefined();
    expect(JSON.stringify(dados)).not.toContain("999");

    // Um 0 gravado por engano barraria todo follow-up: o motor troca pelo padrão, e a leitura diz o mesmo.
    c.tabela("channel_knobs")[0]!.followup_daily_cap = 0;
    const torto = await ler(c, "plataforma_ver_configuracao", { secoes: ["canais"] });
    expect(numeroDa(torto, NUMERO)!.teto_so_abordagem).toEqual({
      ligado: true,
      followup_por_dia: PACING_DEFAULTS.followupDailyCap,
      followup_por_dia_proprio: false,
    });
  });

  it("o teto do número da Beta gravado com o id da Alfa no número não vaza: a leitura filtra pela empresa", async () => {
    const c = await preparar();
    // Linha da Beta apontando, por engano, para o número da Alfa: não é da Alfa, não sai.
    c.tabela("channel_knobs").push({ organization_id: OUTRA_ORG, channel_session_id: NUMERO, teto_so_abordagem: true, followup_daily_cap: 50 });
    const dados = await ler(c, "plataforma_ver_configuracao", { secoes: ["canais"] });
    expect(numeroDa(dados, NUMERO)!.teto_so_abordagem).toMatchObject({ ligado: false, followup_por_dia_proprio: false });
  });
});

describe("1.125 · `continuar_quando_a_equipe_devolver` de cada agente, em plataforma_ver_agentes", () => {
  const AGENTE = { nome: "Assistente", prompt: "Você é a assistente da Academia Alfa. Entenda o objetivo da pessoa antes de oferecer um plano.", pacotes: ["vender"] };

  async function publicado() {
    const c = await preparar();
    await ok(c, "plataforma_garantir_agente", AGENTE);
    await ok(c, "plataforma_publicar_agente", { agente: "Assistente" });
    return c;
  }
  const versaoPublicada = (c: Cenario) => c.tabela("ai_agent_versions").find((v) => v.status === "published")!;

  it("nasce desligado, na leitura de todos e na versão vigente", async () => {
    const c = await publicado();
    const todos = await ler(c, "plataforma_ver_agentes", {});
    expect((todos.agentes as Linha[])[0]!.continuar_quando_a_equipe_devolver).toBe(false);
    const um = await ler(c, "plataforma_ver_agentes", { agente: "Assistente" });
    expect(((um.agentes as Linha[])[0]!.versao_vigente as Linha).continuar_quando_a_equipe_devolver).toBe(false);
  });

  it("ligado na versão publicada: a leitura diz ligado; o agente da Beta, ligado, não aparece para a Alfa", async () => {
    const c = await publicado();
    const publicada = versaoPublicada(c);
    publicada.trigger_config = { ...((publicada.trigger_config as Linha | null) ?? {}), resume_on_handback: true };
    // O mesmo agente, copiado para a Beta (outra linha, outra empresa).
    const agenteDaAlfa = c.tabela("ai_agents")[0]!;
    const AGENTE_DA_BETA = randomUUID();
    const VERSAO_DA_BETA = randomUUID();
    c.tabela("ai_agents").push({ ...agenteDaAlfa, id: AGENTE_DA_BETA, organization_id: OUTRA_ORG, name: "Agente da Beta", published_version_id: VERSAO_DA_BETA });
    c.tabela("ai_agent_versions").push({ ...publicada, id: VERSAO_DA_BETA, agent_id: AGENTE_DA_BETA, organization_id: OUTRA_ORG });

    const dados = await ler(c, "plataforma_ver_agentes", {});
    const agentes = dados.agentes as Linha[];
    expect(agentes.map((a) => a.nome)).toEqual(["Assistente"]);
    expect(agentes[0]!.continuar_quando_a_equipe_devolver).toBe(true);
  });

  it("valor que não é o booleano `true` vale desligado, como o worker lê", async () => {
    const c = await publicado();
    const publicada = versaoPublicada(c);
    publicada.trigger_config = { ...((publicada.trigger_config as Linha | null) ?? {}), resume_on_handback: "true" };
    const dados = await ler(c, "plataforma_ver_agentes", {});
    expect((dados.agentes as Linha[])[0]!.continuar_quando_a_equipe_devolver).toBe(false);
  });
});

describe("1.122 · `bloquear_chamadas_recebidas` da empresa, na seção atendimento", () => {
  it("nasce desligado, e a Alfa não lê o bloqueio da Beta", async () => {
    const c = await preparar();
    const dados = await ler(c, "plataforma_ver_configuracao", { secoes: ["atendimento"] });
    expect((dados.atendimento as Linha).bloquear_chamadas_recebidas).toBe(false);
  });

  it("ligado na Alfa: a leitura diz ligado; valor torto vale desligado", async () => {
    const c = await preparar();
    settingsDaAlfa(c).settings = { calls: { block_incoming: true } };
    expect(((await ler(c, "plataforma_ver_configuracao", { secoes: ["atendimento"] })).atendimento as Linha).bloquear_chamadas_recebidas).toBe(true);
    settingsDaAlfa(c).settings = { calls: { block_incoming: "sim" } };
    expect(((await ler(c, "plataforma_ver_configuracao", { secoes: ["atendimento"] })).atendimento as Linha).bloquear_chamadas_recebidas).toBe(false);
  });
});

describe("1.124 · `menu_de_atendimento` da empresa, na seção atendimento", () => {
  const menuLido = async (c: Cenario) => ((await ler(c, "plataforma_ver_configuracao", { secoes: ["atendimento"] })).atendimento as Linha).menu_de_atendimento;

  it("nasce desligado nas duas portas, e a Alfa não lê o menu da Beta (ligado e com o módulo da instalação)", async () => {
    const c = await preparar();
    expect(await menuLido(c)).toEqual({ ligado_na_empresa: false, modulo_da_instalacao: false, responde_a_primeira_mensagem: false, opcoes: null });
    c.tabela("platform_config").push({ chave: "MODULO_MENU_DE_ATENDIMENTO", valor: "ligado" });
    expect(await menuLido(c)).toEqual({ ligado_na_empresa: false, modulo_da_instalacao: true, responde_a_primeira_mensagem: false, opcoes: null });
  });

  it("ligado na Alfa: só responde a primeira mensagem com o módulo da instalação; menu inválido é desligado; o texto não sai", async () => {
    const c = await preparar();
    settingsDaAlfa(c).settings = { menu_de_atendimento: { ativa: true, boas_vindas: "Bem-vindo à Academia Alfa.", opcoes: [{ tipo: "fila", rotulo: "Matrícula" }, { tipo: "fila", rotulo: "Horários" }] } };
    expect(await menuLido(c)).toEqual({ ligado_na_empresa: true, modulo_da_instalacao: false, responde_a_primeira_mensagem: false, opcoes: 2 });
    c.tabela("platform_config").push({ chave: "MODULO_MENU_DE_ATENDIMENTO", valor: "ligado" });
    const lido = await menuLido(c);
    expect(lido).toEqual({ ligado_na_empresa: true, modulo_da_instalacao: true, responde_a_primeira_mensagem: true, opcoes: 2 });
    expect(JSON.stringify(lido)).not.toContain("Bem-vindo");

    settingsDaAlfa(c).settings = { menu_de_atendimento: { ativa: true, boas_vindas: "", opcoes: [] } };
    expect(await menuLido(c)).toMatchObject({ ligado_na_empresa: false, responde_a_primeira_mensagem: false, opcoes: null });
  });
});

describe("1.123 (#4989) · `sem_aviso_de_caso` da equipe, na seção equipe", () => {
  const semAviso = async (c: Cenario) => ((await ler(c, "plataforma_ver_configuracao", { secoes: ["equipe"] })).equipe as Linha).sem_aviso_de_caso;

  it("ninguém marcado é lista vazia, e a marca da Beta não aparece para a Alfa", async () => {
    const c = await preparar();
    expect(await semAviso(c)).toEqual([]);
  });

  it("só id e nome de quem marcou e está ativo na Alfa; quem saiu e a pessoa da Beta não saem", async () => {
    const c = await preparar();
    settingsDaAlfa(c).settings = { aviso_de_caso_nao_avisar: { user_ids: [RECEPCIONISTA, QUEM_SAIU, DA_BETA] } };
    const lido = await semAviso(c);
    expect(lido).toEqual([{ user_id: RECEPCIONISTA, nome: "Pessoa da Recepção" }]);
    expect(JSON.stringify(lido)).not.toContain("@");
  });

  it("jsonb torto vale ninguém marcado e não derruba a leitura", async () => {
    const c = await preparar();
    settingsDaAlfa(c).settings = { aviso_de_caso_nao_avisar: "todos" };
    expect(await semAviso(c)).toEqual([]);
  });
});

describe("nenhuma das seis leituras abre gravação nova", () => {
  it("nenhuma ferramenta de configurar ou garantir aceita os campos novos", async () => {
    const { FERRAMENTAS } = await import("@/lib/mcp-plataforma/ferramentas");
    const escritas = FERRAMENTAS.filter((f) => /^plataforma_(configurar|garantir)_/.test(f.name));
    for (const f of escritas) {
      const campos = Object.keys(f.inputSchema ?? {});
      for (const novo of ["teto_so_abordagem", "followup_daily_cap", "resume_on_handback", "continuar_quando_a_equipe_devolver", "bloquear_chamadas_recebidas", "menu_de_atendimento", "sem_aviso_de_caso"]) {
        expect(campos, `${f.name} aceita ${novo}`).not.toContain(novo);
      }
    }
  });
});

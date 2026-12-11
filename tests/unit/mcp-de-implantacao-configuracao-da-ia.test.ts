/**
 * FORK MIA (MIA-602, dívida 25) · A FATIA IA DA CATRACA DO MCP: as quatro
 * ferramentas de `lib/mcp-plataforma/ferramentas/configuracao-da-ia.ts`, pelo
 * servidor inteiro (tools/list, a guarda da operação, a conferência dos
 * argumentos, o handler e a resposta), sobre o banco em memória.
 *
 * Para cada uma: grava pelo caminho da rota (a mesma chave, a mesma auditoria),
 * o pedido repetido responde `ja_estava` sem escrever, a recusa ensina, e o
 * token sem `implantar_configuracao` não grava nada.
 *
 * O motor do Testar (`testarVersaoDoAgente`) e a cópia da skill
 * (`installPlatformSkill`, SQL cru pelo pool) são trocados por dublês que
 * registram o pedido e gravam nas tabelas em memória: o que se mede aqui é o
 * que o MCP manda para eles, não o motor.
 *
 * Empresa fictícia (a Clínica Exemplo do cenário), nada de cliente real.
 */
import { randomUUID } from "node:crypto";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { cenarioDaImplantacao, clienteMcp, ORG, AUTOR, TODAS_AS_OPERACOES } from "@/tests/helpers/implantacao-em-memoria";
import type { Linha } from "@/tests/helpers/banco-em-memoria";

const estado = vi.hoisted(() => ({
  cliente: null as unknown,
  tabela: null as null | ((nome: string) => Array<Record<string, unknown>>),
  auditados: [] as Array<{ action: string; metadata?: Record<string, unknown> }>,
  testes: [] as Array<Record<string, unknown>>,
  resultadoDoTeste: null as null | Record<string, unknown>,
}));

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => estado.cliente }));
vi.mock("@/lib/audit", () => ({
  audit: vi.fn(async (e: { action: string; metadata?: Record<string, unknown> }) => {
    estado.auditados.push(e);
  }),
  auditForOrganizations: vi.fn(async () => undefined),
  isServiceRoleConfigured: () => true,
  hashEmail: (e: string) => e,
}));
vi.mock("@/lib/ai/agents/teste-da-versao", () => ({
  testarVersaoDoAgente: vi.fn(async (_admin: unknown, a: Record<string, unknown>) => {
    estado.testes.push(a);
    return (
      estado.resultadoDoTeste ?? {
        ok: true,
        data: { status: "completed", final_text: "A limpeza custa a partir de R$ 150.", tool_calls: [], ferramentas: [], guardrails: null, latency_ms: 900, run_id: "run-ficticio" },
      }
    );
  }),
}));
vi.mock("@/lib/ai/skills/db", () => ({ getSkillsPool: () => ({ query: vi.fn() }) }));
vi.mock("@/lib/ai/skills/install", () => ({
  installPlatformSkill: vi.fn(async (_deps: unknown, i: { organizationId: string; name: string; createdBy: string | null }) => {
    const t = estado.tabela!;
    const ponteiro = t("skill_pointers").find((p) => p.organization_id === null && p.name === i.name)!;
    const origem = t("skill_versions").find((v) => v.id === ponteiro.version_id)!;
    const id = randomUUID();
    t("skill_versions").push({ ...origem, id, organization_id: i.organizationId, forked_from_version_id: origem.id });
    t("skill_pointers").push({ organization_id: i.organizationId, name: i.name, version_id: id });
    return { versionId: id };
  }),
}));

const { criarServidorDePlataforma } = await import("@/lib/mcp-plataforma/servidor");
const { FERRAMENTA_POR_NOME } = await import("@/lib/mcp-plataforma/ferramentas");
const { installPlatformSkill } = await import("@/lib/ai/skills/install");

const NOMES = [
  "plataforma_ver_respostas_da_ia",
  "plataforma_configurar_respostas_da_ia",
  "plataforma_testar_agente",
  "plataforma_instalar_skill",
] as const;

const AGENTE = "0f000000-0000-4000-8000-000000000602";
const PUBLICADA = "0f000000-0000-4000-8000-000000000001";
const RASCUNHO = "0f000000-0000-4000-8000-000000000002";

let cenario: ReturnType<typeof cenarioDaImplantacao>;
const tabela = (nome: string) => cenario.banco.tabela(nome) as Linha[];
const org = () => tabela("organizations")[0]!;

function montar() {
  cenario = cenarioDaImplantacao();
  estado.cliente = cenario.cliente;
  estado.tabela = tabela;
  tabela("org_guardrail_layers");
  tabela("mia_trava_de_robo_config");
  tabela("ai_agents").push({
    id: AGENTE,
    organization_id: ORG,
    name: "Bia",
    description: null,
    kind: "mcp_agent",
    priority: 0,
    is_active: true,
    is_default: false,
    published_version_id: PUBLICADA,
    paused_at: null,
    archived_at: null,
    config: {},
    created_at: "2026-12-01T00:00:00Z",
  });
  for (const [id, numero, status] of [
    [PUBLICADA, 1, "published"],
    [RASCUNHO, 2, "draft"],
  ] as const) {
    tabela("ai_agent_versions").push({ id, organization_id: ORG, agent_id: AGENTE, version_number: numero, status, created_at: "2026-12-01T00:00:00Z" });
  }
  // Uma skill do catálogo da plataforma e uma que a empresa já editou.
  const skill = (organizacao: string | null, nome: string, forkedFrom: string | null = null) => {
    const id = randomUUID();
    tabela("skill_versions").push({
      id,
      organization_id: organizacao,
      name: nome,
      description: `Quando a conversa é sobre ${nome}.`,
      body: `Conduza a conversa de ${nome} com calma.`,
      matcher: { any_keywords: [nome] },
      manifest: [],
      forked_from_version_id: forkedFrom,
    });
    tabela("skill_pointers").push({ organization_id: organizacao, name: nome, version_id: id });
    return id;
  };
  skill(null, "objecoes-de-preco");
  const daPlataforma = skill(null, "clareamento");
  skill(ORG, "clareamento", daPlataforma);
}

async function chamar(nome: string, args: Record<string, unknown>, operacoes: string[] = TODAS_AS_OPERACOES) {
  const mcp = await clienteMcp(criarServidorDePlataforma as never, operacoes);
  const r = await mcp.chamar(nome, { organization_id: ORG, ...args });
  await mcp.fechar();
  return r;
}
async function ok(nome: string, args: Record<string, unknown>) {
  const r = await chamar(nome, args);
  expect(r.erro, `${nome}: ${r.texto}`).toBe(false);
  return r.dados;
}
async function recusa(nome: string, args: Record<string, unknown>) {
  const r = await chamar(nome, args);
  expect(r.erro, `${nome} deveria recusar: ${r.texto}`).toBe(true);
  return r.texto;
}
const escritasEm = (t: string) => cenario.banco.escritas.filter((e) => e.tabela === t);
const auditorias = (prefixo: string) => estado.auditados.filter((a) => a.action.startsWith(prefixo));

beforeEach(() => {
  estado.auditados = [];
  estado.testes = [];
  estado.resultadoDoTeste = null;
  vi.mocked(installPlatformSkill).mockClear();
  montar();
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("as quatro ferramentas", () => {
  it("estão na lista; a leitura é livre e as outras três pedem implantar_configuracao", () => {
    for (const n of NOMES) expect(FERRAMENTA_POR_NOME.has(n), n).toBe(true);
    expect(FERRAMENTA_POR_NOME.get("plataforma_ver_respostas_da_ia")!.operacao).toBeNull();
    for (const n of NOMES.slice(1)) expect(FERRAMENTA_POR_NOME.get(n)!.operacao, n).toBe("implantar_configuracao");
  });

  it("token sem a operação: recusa antes de olhar o pedido, e nada é gravado nem testado", async () => {
    for (const [nome, args] of [
      ["plataforma_configurar_respostas_da_ia", { voz: "21m00Tcm4TlvDq8ikWAM" }],
      ["plataforma_testar_agente", { agente: "Bia", mensagem: "Oi" }],
      ["plataforma_instalar_skill", { skill: "objecoes-de-preco" }],
    ] as const) {
      const r = await chamar(nome, args, ["colocar_no_ar"]);
      expect(r.erro, nome).toBe(true);
      expect(r.texto, nome).toContain("implantar_configuracao");
    }
    expect(cenario.banco.escritas).toEqual([]);
    expect(estado.testes).toEqual([]);
  });
});

describe("plataforma_configurar_respostas_da_ia: o teto de respostas por conversa", () => {
  it("grava em settings.anti_ban.teto_de_respostas sem pisar no resto, audita como a rota, e repetir responde ja_estava", async () => {
    org().settings = { anti_ban: { outra_chave: true }, voz: { voice_id: "vozAntigaExemplo1" } };
    const teto = { por_conversa: 12, janela_minutos: 30, silenciar_minutos: 0 };
    const r = await ok("plataforma_configurar_respostas_da_ia", { teto_de_respostas: teto });
    expect(r.gravadas).toEqual({ teto_de_respostas: "atualizou" });
    expect(org().settings).toEqual({ anti_ban: { outra_chave: true, teto_de_respostas: teto }, voz: { voice_id: "vozAntigaExemplo1" } });
    expect((r.agora as { teto_de_respostas: Record<string, unknown> }).teto_de_respostas).toMatchObject({ efetivo: teto, configurado: true });
    expect(auditorias("ai.teto_de_respostas_updated")).toEqual([
      expect.objectContaining({ metadata: { ...teto, via: "mcp_plataforma" } }),
    ]);

    const antes = cenario.banco.escritas.length;
    const de_novo = await ok("plataforma_configurar_respostas_da_ia", { teto_de_respostas: teto });
    expect(de_novo).toMatchObject({ gravadas: { teto_de_respostas: "ja_estava" }, ja_estava: true });
    expect(cenario.banco.escritas.length).toBe(antes);
  });

  it("recusa o teto parcial (os três campos, como a tela) e fora da faixa, sem gravar", async () => {
    expect(await recusa("plataforma_configurar_respostas_da_ia", { teto_de_respostas: { por_conversa: 12 } })).toMatch(/janela_minutos/);
    expect(
      await recusa("plataforma_configurar_respostas_da_ia", { teto_de_respostas: { por_conversa: 0, janela_minutos: 60, silenciar_minutos: 60 } }),
    ).toMatch(/por_conversa/);
    expect(escritasEm("organizations")).toEqual([]);
  });

  it("a leitura mostra o padrão da instalação (do env, como o worker) e o teto da trava de robô ao lado", async () => {
    vi.stubEnv("TETO_DE_RESPOSTAS_POR_CONVERSA", "25");
    const r = await ok("plataforma_ver_respostas_da_ia", {});
    const teto = r.teto_de_respostas as Record<string, unknown>;
    expect(teto.configurado).toBe(false);
    expect(teto.padrao).toEqual({ por_conversa: 25, janela_minutos: 60, silenciar_minutos: 60 });
    expect(teto.efetivo).toEqual(teto.padrao);
    expect(teto.teto_da_trava_de_robo).toMatchObject({ ligada: true, respostas: 30, janela_minutos: 60, ajusta_em: "plataforma_configurar_trava_de_robo" });
  });
});

describe("plataforma_configurar_respostas_da_ia: os ajustes de estilo", () => {
  it("liga pelo upsert da rota (estilo:<ajuste>), repetir é ja_estava, desligar grava false", async () => {
    const r = await ok("plataforma_configurar_respostas_da_ia", { ajustes_de_estilo: { sem_travessao_longo: true } });
    expect(r.gravadas).toEqual({ ajustes_de_estilo: { sem_travessao_longo: "atualizou" } });
    expect(tabela("org_guardrail_layers")).toEqual([expect.objectContaining({ organization_id: ORG, layer: "estilo:sem_travessao_longo", enabled: true })]);
    expect(auditorias("ai.style_adjustment_changed")).toEqual([
      expect.objectContaining({ metadata: { ajuste: "sem_travessao_longo", enabled: true, via: "mcp_plataforma" } }),
    ]);

    const de_novo = await ok("plataforma_configurar_respostas_da_ia", { ajustes_de_estilo: { sem_travessao_longo: true } });
    expect(de_novo.ja_estava).toBe(true);
    expect(escritasEm("org_guardrail_layers")).toHaveLength(1);

    await ok("plataforma_configurar_respostas_da_ia", { ajustes_de_estilo: { sem_travessao_longo: false } });
    expect(tabela("org_guardrail_layers")).toEqual([expect.objectContaining({ enabled: false })]);
    expect((await ok("plataforma_ver_respostas_da_ia", {})).ajustes_de_estilo).toEqual({ sem_travessao_longo: false });
  });

  it("ajuste fora da lista fechada é recusado pelo nome", async () => {
    const texto = await recusa("plataforma_configurar_respostas_da_ia", { ajustes_de_estilo: { sem_emoji: true } });
    expect(texto).toMatch(/sem_emoji/);
    expect(escritasEm("org_guardrail_layers")).toEqual([]);
  });
});

describe("plataforma_configurar_respostas_da_ia: a voz", () => {
  it("grava só o voice_id; o modelo de voz gravado (da plataforma) fica, e repetir é ja_estava", async () => {
    org().settings = { voz: { voice_id: "vozAntigaExemplo1", model_id: "modelo-de-voz-da-plataforma" }, branding: { cor: "#00655a" } };
    const r = await ok("plataforma_configurar_respostas_da_ia", { voz: " 21m00Tcm4TlvDq8ikWAM " });
    expect(r.gravadas).toEqual({ voz: "atualizou" });
    expect(org().settings).toEqual({
      voz: { voice_id: "21m00Tcm4TlvDq8ikWAM", model_id: "modelo-de-voz-da-plataforma" },
      branding: { cor: "#00655a" },
    });
    expect(auditorias("ai.voz_settings_updated")).toEqual([
      expect.objectContaining({ metadata: { voice_id: "21m00Tcm4TlvDq8ikWAM", model_id: null, via: "mcp_plataforma" } }),
    ]);
    expect((await ok("plataforma_configurar_respostas_da_ia", { voz: "21m00Tcm4TlvDq8ikWAM" })).ja_estava).toBe(true);
  });

  it("o MCP não aceita o modelo de voz, e id com espaço no meio é recusado ensinando o formato", async () => {
    expect((await chamar("plataforma_configurar_respostas_da_ia", { voz: "21m00Tcm4TlvDq8ikWAM", model_id: "eleven_v3" })).erro).toBe(true);
    expect(await recusa("plataforma_configurar_respostas_da_ia", { voz: "minha voz" })).toMatch(/voice_id/);
    expect(escritasEm("organizations")).toEqual([]);
  });

  it("sem voz, a leitura avisa que o agente com áudio responde em texto; pedido vazio recusa apontando a leitura", async () => {
    const r = await ok("plataforma_ver_respostas_da_ia", {});
    expect(r.voz).toMatchObject({ voice_id: null, vale: expect.stringMatching(/TEXTO/) });
    expect(await recusa("plataforma_configurar_respostas_da_ia", {})).toMatch(/plataforma_ver_respostas_da_ia/);
  });
});

describe("plataforma_testar_agente", () => {
  it("testa o RASCUNHO por padrão, pela mesma testarVersaoDoAgente, com o autor do token e sem token de empresa", async () => {
    const r = await ok("plataforma_testar_agente", {
      agente: "bia",
      mensagem: "Quanto custa a limpeza?",
      historico: [
        { direcao: "cliente", texto: "Oi" },
        { direcao: "agente", texto: "Olá! Como posso ajudar?" },
      ],
      etiquetas: ["Odonto"],
    });
    expect(estado.testes).toEqual([
      expect.objectContaining({
        orgId: ORG,
        agentId: AGENTE,
        versionId: RASCUNHO,
        pedido: {
          sample_message: "Quanto custa a limpeza?",
          history: [
            { direction: "inbound", body: "Oi" },
            { direction: "outbound", body: "Olá! Como posso ajudar?" },
          ],
          sample_tags: ["odonto"],
        },
        ator: expect.objectContaining({ userId: AUTOR, apiTokenId: null }),
      }),
    ]);
    expect(r).toMatchObject({ versao: { numero: 2, estado: "rascunho" }, resposta: "A limpeza custa a partir de R$ 150.", teste_id: "run-ficticio" });
    expect(r.aviso).toMatch(/nada foi enviado/);
  });

  it("a publicada e o número também; versão que não existe recusa dizendo quais existem, sem gastar IA", async () => {
    await ok("plataforma_testar_agente", { agente: AGENTE, versao: "publicada", mensagem: "Oi" });
    expect(estado.testes.at(-1)!.versionId).toBe(PUBLICADA);
    await ok("plataforma_testar_agente", { agente: "Bia", versao: 1, mensagem: "Oi" });
    expect(estado.testes.at(-1)!.versionId).toBe(PUBLICADA);
    const n = estado.testes.length;
    expect(await recusa("plataforma_testar_agente", { agente: "Bia", versao: 9, mensagem: "Oi" })).toMatch(/1 \(publicada\), 2 \(rascunho\)/);
    expect(await recusa("plataforma_testar_agente", { agente: "Ninguém", mensagem: "Oi" })).toMatch(/plataforma_ver_agentes/);
    expect(estado.testes.length).toBe(n);
  });

  it("histórico acima de 20.000 caracteres recusa antes de gastar IA; falha do motor volta como recusa com o código", async () => {
    const longo = Array.from({ length: 6 }, () => ({ direcao: "cliente", texto: "x".repeat(3_900) }));
    expect(await recusa("plataforma_testar_agente", { agente: "Bia", mensagem: "Oi", historico: longo })).toMatch(/20\.000 caracteres/);
    expect(estado.testes).toEqual([]);

    estado.resultadoDoTeste = { ok: false, codigo: "preview_banco_indisponivel", mensagem: "o banco não respondeu", traduzivel: true, status: 503 };
    expect(await recusa("plataforma_testar_agente", { agente: "Bia", mensagem: "Oi" })).toMatch(/preview_banco_indisponivel/);
  });
});

describe("plataforma_instalar_skill", () => {
  it("copia a skill da plataforma para a empresa, audita como a rota, e a segunda chamada é ja_estava sem copiar por cima", async () => {
    const r = await ok("plataforma_instalar_skill", { skill: "objecoes-de-preco" });
    expect(r).toMatchObject({ skill: "objecoes-de-preco", desfecho: "instalou" });
    expect(installPlatformSkill).toHaveBeenCalledWith(expect.anything(), { organizationId: ORG, name: "objecoes-de-preco", createdBy: AUTOR });
    expect(tabela("skill_pointers").filter((p) => p.organization_id === ORG).map((p) => p.name).sort()).toEqual(["clareamento", "objecoes-de-preco"]);
    expect(auditorias("ai.skill_installed")).toEqual([
      expect.objectContaining({ resourceId: r.versao_id, metadata: { name: "objecoes-de-preco", via: "mcp_plataforma" } }),
    ]);

    const de_novo = await ok("plataforma_instalar_skill", { skill: "objecoes-de-preco" });
    expect(de_novo.desfecho).toBe("ja_estava");
    // A que a empresa já tinha (e talvez editou) também não é copiada por cima.
    expect((await ok("plataforma_instalar_skill", { skill: "clareamento" })).desfecho).toBe("ja_estava");
    expect(installPlatformSkill).toHaveBeenCalledTimes(1);
  });

  it("nome fora do catálogo recusa com as que faltam instalar; nome mal formado recusa pelo formato", async () => {
    expect(await recusa("plataforma_instalar_skill", { skill: "nao-existe" })).toMatch(/«objecoes-de-preco»/);
    expect(await recusa("plataforma_instalar_skill", { skill: "Objeções de Preço" })).toMatch(/letras minúsculas/);
    expect(installPlatformSkill).not.toHaveBeenCalled();
  });

  it("a recusa de skills_por_etiqueta para skill da plataforma agora aponta esta ferramenta", async () => {
    const { prepararSkillsPorEtiqueta, lerSkillsDaEmpresa } = await import("@/lib/implantacao/skills-do-agente");
    const skills = await lerSkillsDaEmpresa({ admin: cenario.cliente as never, orgId: ORG });
    expect(() => prepararSkillsPorEtiqueta([{ skill: "objecoes-de-preco", etiquetas: [] }], skills, {})).toThrow(/plataforma_instalar_skill/);
  });
});

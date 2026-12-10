/**
 * FORK MIA (MIA-546) · AS QUATRO ROTAS "LACUNA" DA CATRACA, NO MCP DE PLATAFORMA.
 *
 *   ai/agents/[id]/duplicate      `copiar_de` em plataforma_garantir_agente
 *   ai/memory/entries/[id]        `ajustar_anotacoes` em plataforma_gravar_memoria
 *   admin/raio-x/[id] (PATCH)     plataforma_ajustar_raio_x
 *   admin/incidents/[id]/resolve  plataforma_resolver_incidente (+ `incidentes_abertos` na saúde)
 *
 * Para cada uma: o que foi GRAVADO (o banco, não a resposta), a REEXECUÇÃO (a
 * segunda chamada não escreve), a recusa que ensina (sem gravar nada), o filtro
 * pela empresa e a empresa de demonstração onde ela se aplica. Dados fictícios.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  AUTOR,
  cenarioDaImplantacao,
  clienteMcp,
  FUNIL_SEMEADO,
  ORG,
  OUTRA_ORG,
  TODAS_AS_OPERACOES,
  type OpcoesDoCenario,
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

const { criarServidorDePlataforma } = await import("@/lib/mcp-plataforma/servidor");
const { audit } = await import("@/lib/audit");

async function preparar(opcoes: OpcoesDoCenario = {}, operacoes: string[] = TODAS_AS_OPERACOES) {
  const cenario = cenarioDaImplantacao(opcoes);
  estado.cliente = cenario.cliente;
  const mcp = await clienteMcp(criarServidorDePlataforma as never, operacoes);
  return { ...cenario, mcp, tabela: (nome: string) => cenario.banco.tabela(nome) as Linha[] };
}

const auditadas = (acao: string) => vi.mocked(audit).mock.calls.map(([e]) => e).filter((e) => e.action === acao);

beforeEach(() => {
  process.env.OPENAI_API_KEY = "chave-ficticia-de-teste";
  vi.mocked(audit).mockClear();
});

// ---------------------------------------------------------------------------
// Duplicar agente: `copiar_de`
// ---------------------------------------------------------------------------

describe("plataforma_garantir_agente com copiar_de (o Duplicar da tela, pelo nome de destino)", () => {
  const PROMPT = "Você é a Bia, atendente da Academia Alfa. Entenda o que a pessoa procura antes de oferecer um plano.";
  const ETAPAS = [
    { nome: "Novo contato", passo: "new" },
    { nome: "Matriculou", passo: "won" },
    { nome: "Desistiu", passo: "lost" },
  ];

  async function comBia(opcoes: OpcoesDoCenario = {}) {
    const c = await preparar(opcoes);
    await c.mcp.chamar("plataforma_garantir_funil", { organization_id: ORG, nome: "Matrículas", adotar_funil_padrao: true, etapas: ETAPAS });
    const bia = await c.mcp.chamar("plataforma_garantir_agente", { organization_id: ORG, nome: "Bia", prompt: PROMPT, pacotes: ["vender"], funis: ["Matrículas"] });
    expect(bia.erro, bia.texto).toBe(false);
    return c;
  }

  it("a cópia nasce com o nome de destino, a versão 1 em RASCUNHO e o conteúdo da origem; a auditoria é a da rota", async () => {
    const { mcp, tabela } = await comBia();
    const r = await mcp.chamar("plataforma_garantir_agente", { organization_id: ORG, nome: "Bia Unidade Sul", copiar_de: "Bia" });
    expect(r.erro, r.texto).toBe(false);
    expect(r.dados.agente).toMatchObject({ nome: "Bia Unidade Sul", desfecho: "criou" });
    expect(r.dados.copia).toMatchObject({ desfecho: "copiou", origem: { nome: "Bia" } });
    expect(r.dados.no_ar).toBe(false);

    const agentes = tabela("ai_agents");
    expect(agentes.map((a) => a.name)).toEqual(["Bia", "Bia Unidade Sul"]);
    const copia = agentes[1]!;
    expect(copia).toMatchObject({ organization_id: ORG, kind: "mcp_agent", is_default: false, created_by: AUTOR });
    expect(copia.published_version_id ?? null).toBeNull();
    const versaoDaCopia = tabela("ai_agent_versions").find((v) => v.agent_id === copia.id)!;
    expect(versaoDaCopia).toMatchObject({ version_number: 1, status: "draft", system_prompt: PROMPT, pipeline_ids: [FUNIL_SEMEADO], provider: "openai", model: "modelo-da-plataforma" });

    const [evento] = auditadas("ai_agent.duplicated");
    expect(evento).toMatchObject({ organizationId: ORG, resourceId: copia.id, actorUserId: AUTOR });
    expect(evento!.metadata).toMatchObject({ source_agent_id: agentes[0]!.id, via: "mcp_plataforma" });
  });

  it("REEXECUÇÃO: a mesma chamada de novo acha a cópia pelo nome e não escreve nada", async () => {
    const { mcp, tabela, banco } = await comBia();
    const pedido = { organization_id: ORG, nome: "Bia Unidade Sul", copiar_de: "Bia" };
    await mcp.chamar("plataforma_garantir_agente", pedido);
    const antes = banco.escritas.length;
    const r = await mcp.chamar("plataforma_garantir_agente", pedido);
    expect(r.erro, r.texto).toBe(false);
    expect(r.dados.copia).toMatchObject({ desfecho: "ja_existia" });
    expect(r.dados.agente).toMatchObject({ nome: "Bia Unidade Sul", desfecho: "ja_estava" });
    expect(tabela("ai_agents")).toHaveLength(2);
    expect(banco.escritas.length, "a reexecução escreveu no banco").toBe(antes);
  });

  it("os outros campos do pedido valem por cima da cópia, e a origem não muda", async () => {
    const { mcp, tabela } = await comBia();
    const novo = `${PROMPT} Esta é a unidade Sul.`;
    const r = await mcp.chamar("plataforma_garantir_agente", { organization_id: ORG, nome: "Bia Unidade Sul", copiar_de: "Bia", prompt: novo });
    expect(r.erro, r.texto).toBe(false);
    expect(r.dados.agente).toMatchObject({ desfecho: "criou" });
    const [origem, copia] = tabela("ai_agents");
    const versao = (id: unknown) => tabela("ai_agent_versions").filter((v) => v.agent_id === id);
    expect(versao(copia!.id)).toHaveLength(1);
    expect(versao(copia!.id)[0]).toMatchObject({ system_prompt: novo, pipeline_ids: [FUNIL_SEMEADO] });
    expect(versao(origem!.id)[0]).toMatchObject({ system_prompt: PROMPT });
  });

  it("recusa que ensina: a origem que não existe lista as que existem, e nada é gravado", async () => {
    const { mcp, banco } = await comBia();
    const antes = banco.escritas.length;
    const r = await mcp.chamar("plataforma_garantir_agente", { organization_id: ORG, nome: "Bia Unidade Sul", copiar_de: "Bea" });
    expect(r.erro).toBe(true);
    expect(r.texto).toContain("Não achei o agente de origem «Bea»");
    expect(r.texto).toContain("«Bia»");
    expect(banco.escritas.length).toBe(antes);
  });

  it("recusa: copiar_de não vai junto com agente_id (renomear), e nada é gravado", async () => {
    const { mcp, banco, tabela } = await comBia();
    const antes = banco.escritas.length;
    const r = await mcp.chamar("plataforma_garantir_agente", { organization_id: ORG, nome: "Bia Unidade Sul", agente_id: tabela("ai_agents")[0]!.id, copiar_de: "Bia" });
    expect(r.erro).toBe(true);
    expect(r.texto).toContain("Mande um ou outro");
    expect(banco.escritas.length).toBe(antes);
  });

  it("filtro por organização: o agente de outra empresa não serve de origem", async () => {
    const { mcp, banco, tabela } = await preparar();
    tabela("ai_agents").push({ id: "0f000000-0000-4000-8000-000000000001", organization_id: OUTRA_ORG, name: "Bia", kind: "mcp_agent", priority: 0, is_active: true, is_default: false, published_version_id: null, paused_at: null, archived_at: null, config: {}, created_at: "2026-01-01T00:00:00Z" });
    const antes = banco.escritas.length;
    const r = await mcp.chamar("plataforma_garantir_agente", { organization_id: ORG, nome: "Bia Unidade Sul", copiar_de: "Bia" });
    expect(r.erro).toBe(true);
    expect(r.texto).toContain("Ainda não há nenhum");
    expect(banco.escritas.length).toBe(antes);
    expect(tabela("ai_agents")).toHaveLength(1);
  });

  it("na empresa de demonstração a cópia também nasce (é rascunho: nada sai dela)", async () => {
    const { mcp, tabela } = await comBia({ demonstracao: true });
    const r = await mcp.chamar("plataforma_garantir_agente", { organization_id: ORG, nome: "Bia Unidade Sul", copiar_de: "Bia" });
    expect(r.erro, r.texto).toBe(false);
    expect(tabela("ai_agents")).toHaveLength(2);
  });

  it("token só com colocar_no_ar não copia: copiar é montagem (implantar_configuracao)", async () => {
    const { mcp, banco } = await preparar({}, ["colocar_no_ar"]);
    const r = await mcp.chamar("plataforma_garantir_agente", { organization_id: ORG, nome: "Bia Unidade Sul", copiar_de: "Bia" });
    expect(r.erro).toBe(true);
    expect(r.texto).toContain('"implantar_configuracao"');
    expect(banco.escritas).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Corrigir a memória: `ajustar_anotacoes`
// ---------------------------------------------------------------------------

describe("plataforma_gravar_memoria com ajustar_anotacoes (o PATCH da anotação)", () => {
  const ID_ATIVA = "0f000000-0000-4000-8000-0000000000a1";
  const ID_ARQUIVADA = "0f000000-0000-4000-8000-0000000000a2";
  const ID_PROPOSTA = "0f000000-0000-4000-8000-0000000000a3";
  const ID_DE_OUTRA = "0f000000-0000-4000-8000-0000000000a4";

  async function comAnotacoes(opcoes: OpcoesDoCenario = {}) {
    const c = await preparar(opcoes);
    const base = { body: "Texto fictício.", created_by: AUTOR, created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z", valid_until: null };
    c.tabela("org_memory_entries").push(
      { ...base, id: ID_ATIVA, organization_id: ORG, title: "Horário de sábado", body: "Aberto até as 18h.", source: "agent", status: "active" },
      { ...base, id: ID_ARQUIVADA, organization_id: ORG, title: "Estacionamento", source: "manual", status: "archived" },
      { ...base, id: ID_PROPOSTA, organization_id: ORG, title: "Desconto à vista", source: "flywheel", status: "proposed" },
      { ...base, id: ID_DE_OUTRA, organization_id: OUTRA_ORG, title: "Horário de sábado", source: "manual", status: "active" },
    );
    return c;
  }
  const linha = (c: { tabela: (n: string) => Linha[] }, id: string) => c.tabela("org_memory_entries").find((l) => l.id === id)!;

  it("arquiva pelo título a anotação que o agente aprendeu errado; repetir responde ja_estava sem gravar", async () => {
    const c = await comAnotacoes();
    const pedido = { organization_id: ORG, ajustar_anotacoes: [{ anotacao: "horario de sabado", arquivar: true }] };
    const r = await c.mcp.chamar("plataforma_gravar_memoria", pedido);
    expect(r.erro, r.texto).toBe(false);
    expect(r.dados.anotacoes_ajustadas).toEqual([{ id: ID_ATIVA, titulo: "Horário de sábado", desfecho: "atualizou", situacao: "arquivada", valido_ate: null }]);
    expect(linha(c, ID_ATIVA).status).toBe("archived");
    // A de mesmo título na outra empresa não foi tocada.
    expect(linha(c, ID_DE_OUTRA).status).toBe("active");
    expect(auditadas("ai.org_memory_entry_updated")[0]).toMatchObject({ organizationId: ORG, resourceId: ID_ATIVA, metadata: { status: "archived", via: "mcp_plataforma" } });

    const antes = c.banco.escritas.length;
    const de_novo = await c.mcp.chamar("plataforma_gravar_memoria", { organization_id: ORG, ajustar_anotacoes: [{ anotacao: ID_ATIVA, arquivar: true }] });
    expect((de_novo.dados.anotacoes_ajustadas as Linha[])[0]!.desfecho).toBe("ja_estava");
    expect(c.banco.escritas.length, "a reexecução escreveu no banco").toBe(antes);
  });

  it("a validade: põe o prazo pelo id e tira com null, sem mexer na situação", async () => {
    const c = await comAnotacoes();
    await c.mcp.chamar("plataforma_gravar_memoria", { organization_id: ORG, ajustar_anotacoes: [{ anotacao: ID_ATIVA, valido_ate: "2026-12-31" }] });
    expect(linha(c, ID_ATIVA)).toMatchObject({ valid_until: "2026-12-31", status: "active" });
    await c.mcp.chamar("plataforma_gravar_memoria", { organization_id: ORG, ajustar_anotacoes: [{ anotacao: ID_ATIVA, valido_ate: null }] });
    expect(linha(c, ID_ATIVA)).toMatchObject({ valid_until: null, status: "active" });
  });

  it("reativa a arquivada pelo id; com o título já ativo em outra, recusa sem gravar", async () => {
    const c = await comAnotacoes();
    const r = await c.mcp.chamar("plataforma_gravar_memoria", { organization_id: ORG, ajustar_anotacoes: [{ anotacao: ID_ARQUIVADA, arquivar: false }] });
    expect(r.erro, r.texto).toBe(false);
    expect(linha(c, ID_ARQUIVADA).status).toBe("active");

    // Arquiva a do sábado, grava outra ativa com o mesmo título e tenta reativar a antiga.
    await c.mcp.chamar("plataforma_gravar_memoria", { organization_id: ORG, ajustar_anotacoes: [{ anotacao: ID_ATIVA, arquivar: true }], anotacoes: [{ titulo: "Horário de sábado", corpo: "Aberto até as 14h." }] });
    const antes = c.banco.escritas.length;
    const recusa = await c.mcp.chamar("plataforma_gravar_memoria", { organization_id: ORG, ajustar_anotacoes: [{ anotacao: ID_ATIVA, arquivar: false }] });
    expect(recusa.erro).toBe(true);
    expect(recusa.texto).toContain("Já há uma anotação ATIVA com o título «Horário de sábado»");
    expect(c.banco.escritas.length).toBe(antes);
  });

  it("duas arquivadas de mesmo título no mesmo pedido: recusa sem gravar nenhuma", async () => {
    const c = await comAnotacoes();
    const ID_ARQUIVADA_2 = "0f000000-0000-4000-8000-0000000000a9";
    const modelo = linha(c, ID_ARQUIVADA);
    c.tabela("org_memory_entries").push({ ...modelo, id: ID_ARQUIVADA_2, body: "Duas vagas na frente." });
    const antes = c.banco.escritas.length;
    const r = await c.mcp.chamar("plataforma_gravar_memoria", {
      organization_id: ORG,
      ajustar_anotacoes: [{ anotacao: ID_ARQUIVADA, arquivar: false }, { anotacao: ID_ARQUIVADA_2, arquivar: false }],
    });
    expect(r.erro).toBe(true);
    expect(r.texto).toContain("reativa duas anotações com o título «Estacionamento»");
    expect(linha(c, ID_ARQUIVADA).status).toBe("archived");
    expect(linha(c, ID_ARQUIVADA_2).status).toBe("archived");
    expect(c.banco.escritas.length).toBe(antes);
  });

  it("arquivar a errada e gravar a certa cabem numa chamada", async () => {
    const c = await comAnotacoes();
    const r = await c.mcp.chamar("plataforma_gravar_memoria", {
      organization_id: ORG,
      ajustar_anotacoes: [{ anotacao: "Horário de sábado", arquivar: true }],
      anotacoes: [{ titulo: "Horário de sábado", corpo: "Aberto até as 14h." }],
    });
    expect(r.erro, r.texto).toBe(false);
    expect((r.dados.anotacoes as Linha[])[0]).toMatchObject({ desfecho: "criou" });
    const doSabado = c.tabela("org_memory_entries").filter((l) => l.organization_id === ORG && l.title === "Horário de sábado");
    expect(doSabado.map((l) => [l.body, l.status])).toEqual([["Aberto até as 18h.", "archived"], ["Aberto até as 14h.", "active"]]);
  });

  it("recusas que ensinam, sem gravar: a proposta, a de outra empresa, o título que não existe e o ajuste vazio", async () => {
    const c = await comAnotacoes();
    const antes = c.banco.escritas.length;
    const proposta = await c.mcp.chamar("plataforma_gravar_memoria", { organization_id: ORG, ajustar_anotacoes: [{ anotacao: ID_PROPOSTA, arquivar: false }] });
    expect(proposta.erro).toBe(true);
    expect(proposta.texto).toContain("IA › Evolução");
    const deOutra = await c.mcp.chamar("plataforma_gravar_memoria", { organization_id: ORG, ajustar_anotacoes: [{ anotacao: ID_DE_OUTRA, arquivar: true }] });
    expect(deOutra.erro).toBe(true);
    expect(deOutra.texto).toContain("Não achei a anotação");
    const semTitulo = await c.mcp.chamar("plataforma_gravar_memoria", { organization_id: ORG, ajustar_anotacoes: [{ anotacao: "Feriados", arquivar: true }] });
    expect(semTitulo.texto).toContain("«Horário de sábado»");
    const vazio = await c.mcp.chamar("plataforma_gravar_memoria", { organization_id: ORG, ajustar_anotacoes: [{ anotacao: ID_ATIVA }] });
    expect(vazio.erro).toBe(true);
    expect(vazio.texto).toContain("mande `arquivar`");
    // Uma recusa no 2º ajuste não deixa o 1º gravado.
    const meio = await c.mcp.chamar("plataforma_gravar_memoria", { organization_id: ORG, ajustar_anotacoes: [{ anotacao: ID_ATIVA, arquivar: true }, { anotacao: ID_PROPOSTA, arquivar: true }] });
    expect(meio.erro).toBe(true);
    expect(linha(c, ID_ATIVA).status).toBe("active");
    expect(c.banco.escritas.length).toBe(antes);
  });

  it("a leitura traz o id e a validade das ativas, e as arquivadas para reativar", async () => {
    const c = await comAnotacoes();
    const r = await c.mcp.chamar("plataforma_ver_configuracao", { organization_id: ORG, secoes: ["memoria"] });
    expect(r.erro, r.texto).toBe(false);
    const memoria = r.dados.memoria as { anotacoes: Linha[]; anotacoes_arquivadas: Linha[] };
    expect(memoria.anotacoes).toEqual([{ id: ID_ATIVA, titulo: "Horário de sábado", corpo: "Aberto até as 18h.", origem: "agent", valido_ate: null }]);
    expect(memoria.anotacoes_arquivadas.map((a) => a.id)).toEqual([ID_ARQUIVADA]);
  });

  it("na empresa de demonstração o ajuste também grava (é configuração)", async () => {
    const c = await comAnotacoes({ demonstracao: true });
    const r = await c.mcp.chamar("plataforma_gravar_memoria", { organization_id: ORG, ajustar_anotacoes: [{ anotacao: ID_ATIVA, arquivar: true }] });
    expect(r.erro, r.texto).toBe(false);
    expect(linha(c, ID_ATIVA).status).toBe("archived");
  });
});

// ---------------------------------------------------------------------------
// Ajustar o raio-X
// ---------------------------------------------------------------------------

describe("plataforma_ajustar_raio_x (o PATCH do detalhe)", () => {
  const RAIO_X = "0f000000-0000-4000-8000-0000000000b1";
  const DA_CONTA = "0f000000-0000-4000-8000-0000000000b2";

  async function comRaioX() {
    const c = await preparar();
    const base = { empresa: "Academia Beta", segmento: "academia", situacao: "pronto", teto_centavos: 4000, created_at: "2026-11-01T00:00:00Z" };
    c.tabela("mia_raio_x").push(
      { ...base, id: RAIO_X, fonte: "conexao", organization_id: null },
      { ...base, id: DA_CONTA, fonte: "conversas_da_mia", organization_id: ORG },
    );
    return c;
  }
  const raioX = (c: { tabela: (n: string) => Linha[] }, id: string) => c.tabela("mia_raio_x").find((l) => l.id === id)!;

  it("liga a empresa da MIA e muda o teto; repetir responde ja_estava sem gravar nem auditar", async () => {
    const c = await comRaioX();
    const pedido = { raio_x_id: RAIO_X, organization_id: ORG, teto_centavos: 6000 };
    const r = await c.mcp.chamar("plataforma_ajustar_raio_x", pedido);
    expect(r.erro, r.texto).toBe(false);
    expect(r.dados).toMatchObject({ desfecho: "atualizou", mudou: ["organization_id", "teto_centavos"], organization_id: ORG, teto_centavos: 6000 });
    expect(raioX(c, RAIO_X)).toMatchObject({ organization_id: ORG, teto_centavos: 6000 });
    expect(auditadas("raio_x.alterado")[0]).toMatchObject({ resourceId: RAIO_X, metadata: { campos: ["organization_id", "teto_centavos"], via: "mcp" } });

    vi.mocked(audit).mockClear();
    const antes = c.banco.escritas.length;
    const de_novo = await c.mcp.chamar("plataforma_ajustar_raio_x", pedido);
    expect(de_novo.dados).toMatchObject({ desfecho: "ja_estava", mudou: [] });
    expect(c.banco.escritas.length, "a reexecução escreveu no banco").toBe(antes);
    expect(auditadas("raio_x.alterado")).toEqual([]);
  });

  it("null desliga a empresa", async () => {
    const c = await comRaioX();
    await c.mcp.chamar("plataforma_ajustar_raio_x", { raio_x_id: RAIO_X, organization_id: ORG });
    const r = await c.mcp.chamar("plataforma_ajustar_raio_x", { raio_x_id: RAIO_X, organization_id: null });
    expect(r.dados).toMatchObject({ desfecho: "atualizou", organization_id: null });
    expect(raioX(c, RAIO_X).organization_id).toBeNull();
  });

  it("recusas que ensinam, sem gravar: empresa que não existe, a conta do cliente ativo, nada a ajustar e o raio-X que não existe", async () => {
    const c = await comRaioX();
    const antes = c.banco.escritas.length;
    const semEmpresa = await c.mcp.chamar("plataforma_ajustar_raio_x", { raio_x_id: RAIO_X, organization_id: OUTRA_ORG });
    expect(semEmpresa.erro).toBe(true);
    expect(semEmpresa.texto).toContain("plataforma_listar_clientes");
    const daConta = await c.mcp.chamar("plataforma_ajustar_raio_x", { raio_x_id: DA_CONTA, organization_id: null });
    expect(daConta.erro).toBe(true);
    expect(daConta.texto).toContain("encerre este");
    const nada = await c.mcp.chamar("plataforma_ajustar_raio_x", { raio_x_id: RAIO_X });
    expect(nada.texto).toContain("Nada a ajustar");
    const outro = await c.mcp.chamar("plataforma_ajustar_raio_x", { raio_x_id: "0f000000-0000-4000-8000-0000000000bf", teto_centavos: 6000 });
    expect(outro.texto).toContain("plataforma_ver_raio_x");
    expect(c.banco.escritas.length).toBe(antes);
    expect(raioX(c, DA_CONTA).organization_id).toBe(ORG);
  });

  it("o teto do cliente ativo muda (só a empresa fica)", async () => {
    const c = await comRaioX();
    const r = await c.mcp.chamar("plataforma_ajustar_raio_x", { raio_x_id: DA_CONTA, organization_id: ORG, teto_centavos: 1000 });
    expect(r.erro, r.texto).toBe(false);
    expect(r.dados).toMatchObject({ mudou: ["teto_centavos"] });
    expect(raioX(c, DA_CONTA)).toMatchObject({ organization_id: ORG, teto_centavos: 1000 });
  });

  it("exige gerir_raio_x", async () => {
    const { mcp, banco } = await preparar({}, ["implantar_configuracao"]);
    const r = await mcp.chamar("plataforma_ajustar_raio_x", { raio_x_id: RAIO_X, teto_centavos: 6000 });
    expect(r.erro).toBe(true);
    expect(r.texto).toContain('"gerir_raio_x"');
    expect(banco.escritas).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Dar baixa em incidente
// ---------------------------------------------------------------------------

describe("plataforma_resolver_incidente e os incidentes abertos na saúde", () => {
  const DA_INSTALACAO = "0f000000-0000-4000-8000-0000000000c1";
  const DO_CLIENTE = "0f000000-0000-4000-8000-0000000000c2";
  const JA_RESOLVIDO = "0f000000-0000-4000-8000-0000000000c3";
  const NOTA = "O backup voltou a rodar depois da troca da credencial.";

  async function comIncidentes(operacoes: string[] = TODAS_AS_OPERACOES) {
    const c = await preparar({}, operacoes);
    // A outra empresa existe: o filtro é pelo incidente, não pela conferência da empresa.
    c.tabela("organizations").push({ ...c.tabela("organizations")[0]!, id: OUTRA_ORG, display_name: "Academia Beta", slug: "academia-beta" });
    const base = { payload: { detalhe: "fictício" }, acknowledged_at: null, acknowledged_by: null, resolved_at: null, resolved_by: null, resolution_note: null };
    c.tabela("incidents").push(
      { ...base, id: DA_INSTALACAO, organization_id: null, type: "backup_atrasado", severity: "critical", status: "open", created_at: "2026-12-01T10:00:00Z" },
      { ...base, id: DO_CLIENTE, organization_id: ORG, type: "canal_caido", severity: "warning", status: "acknowledged", created_at: "2026-12-01T11:00:00Z" },
      { ...base, id: JA_RESOLVIDO, organization_id: ORG, type: "canal_caido", severity: "info", status: "resolved", created_at: "2026-11-01T11:00:00Z", resolved_at: "2026-11-02T00:00:00Z", resolution_note: "Resolvido antes, de exemplo." },
    );
    return c;
  }
  const incidente = (c: { tabela: (n: string) => Linha[] }, id: string) => c.tabela("incidents").find((l) => l.id === id)!;

  it("a saúde lista os sem baixa, dos mais novos, sem o payload", async () => {
    const c = await comIncidentes([]);
    const r = await c.mcp.chamar("plataforma_ver_saude", {});
    expect(r.erro, r.texto).toBe(false);
    expect(r.dados.incidentes_abertos).toEqual([
      { id: DO_CLIENTE, organization_id: ORG, tipo: "canal_caido", gravidade: "warning", situacao: "acknowledged", aberto_em: "2026-12-01T11:00:00Z" },
      { id: DA_INSTALACAO, organization_id: null, tipo: "backup_atrasado", gravidade: "critical", situacao: "open", aberto_em: "2026-12-01T10:00:00Z" },
    ]);
    expect(r.texto).not.toContain("fictício");
  });

  it("dá baixa com a nota, quem e quando, a auditoria e o evento da rota; repetir responde ja_estava sem gravar", async () => {
    const c = await comIncidentes();
    const r = await c.mcp.chamar("plataforma_resolver_incidente", { incidente_id: DA_INSTALACAO, organization_id: null, nota: NOTA });
    expect(r.erro, r.texto).toBe(false);
    expect(r.dados).toMatchObject({ desfecho: "resolveu", situacao: "resolved", nota: NOTA });
    expect(incidente(c, DA_INSTALACAO)).toMatchObject({ status: "resolved", resolved_by: AUTOR, resolution_note: NOTA });
    expect(incidente(c, DA_INSTALACAO).resolved_at).toBeTruthy();
    expect(auditadas("incident.resolved")[0]).toMatchObject({ resourceId: DA_INSTALACAO, actorUserId: AUTOR, actingAsPlatformAdmin: true, metadata: { resolution_note: NOTA, via: "mcp" } });
    await vi.waitFor(() => expect(c.tabela("event_log").some((e) => e.entity_id === DA_INSTALACAO && e.event_type === "incident.resolved")).toBe(true));

    const antes = c.banco.escritas.length;
    const de_novo = await c.mcp.chamar("plataforma_resolver_incidente", { incidente_id: DA_INSTALACAO, organization_id: null, nota: "Outra nota, de exemplo." });
    expect(de_novo.dados).toMatchObject({ desfecho: "ja_estava", nota: NOTA });
    expect(c.banco.escritas.length, "a reexecução escreveu no banco").toBe(antes);
    expect(incidente(c, JA_RESOLVIDO).resolution_note).toBe("Resolvido antes, de exemplo.");
  });

  it("filtro pela empresa: o id com a empresa errada é recusado e nada é gravado", async () => {
    const c = await comIncidentes();
    const antes = c.banco.escritas.length;
    const errada = await c.mcp.chamar("plataforma_resolver_incidente", { incidente_id: DO_CLIENTE, organization_id: OUTRA_ORG, nota: NOTA });
    expect(errada.erro).toBe(true);
    expect(errada.texto).toContain("incidentes_abertos");
    const daInstalacao = await c.mcp.chamar("plataforma_resolver_incidente", { incidente_id: DO_CLIENTE, organization_id: null, nota: NOTA });
    expect(daInstalacao.erro).toBe(true);
    expect(c.banco.escritas.length).toBe(antes);
    expect(incidente(c, DO_CLIENTE).status).toBe("acknowledged");

    const certa = await c.mcp.chamar("plataforma_resolver_incidente", { incidente_id: DO_CLIENTE, organization_id: ORG, nota: NOTA });
    expect(certa.erro, certa.texto).toBe(false);
    expect(incidente(c, DO_CLIENTE).status).toBe("resolved");
  });

  it("a nota curta é recusada antes do banco", async () => {
    const c = await comIncidentes();
    const r = await c.mcp.chamar("plataforma_resolver_incidente", { incidente_id: DA_INSTALACAO, organization_id: null, nota: "ok" });
    expect(r.erro).toBe(true);
    expect(r.texto).toContain("`nota` precisa de pelo menos 10 caractere");
    expect(c.banco.escritas).toEqual([]);
  });

  it("exige a operação própria resolver_incidentes", async () => {
    const c = await comIncidentes(["implantar_configuracao", "gerir_raio_x"]);
    const r = await c.mcp.chamar("plataforma_resolver_incidente", { incidente_id: DA_INSTALACAO, organization_id: null, nota: NOTA });
    expect(r.erro).toBe(true);
    expect(r.texto).toContain('"resolver_incidentes"');
    expect(c.banco.escritas).toEqual([]);
  });
});

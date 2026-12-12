/**
 * FORK MIA (MIA-898) · A TAG DE CONTATO NOVO PELO MCP DE PLATAFORMA.
 *
 * Upstream 1.131/1.132 (9611, #5441): `organizations.settings.crm.tag_de_contato_novo`,
 * a etiqueta que a ficha recebe ao NASCER (quem aplica é `fn_upsert_wa_contact`,
 * só no ramo de INSERT). A tela é Configurações › Tags, ação `definirTagDeContatoNovo`.
 *
 * O MCP grava pelo campo `tag_de_contato_novo` de plataforma_configurar_atendimento
 * e lê na seção `atendimento` de plataforma_ver_configuracao. A entrada e a mescla
 * saem da MESMA função que a ação da tela chama (`mesclarTagDeContatoNovo`), e o
 * último teste prova a paridade chamando a ação de verdade sobre o mesmo banco.
 *
 * O que se mede é o BANCO e a trilha, não só a resposta. Nenhum dado daqui é de
 * cliente real: a Academia Alfa é fictícia.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { cenarioDaImplantacao, clienteMcp, AUTOR, ORG, TODAS_AS_OPERACOES } from "@/tests/helpers/implantacao-em-memoria";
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
// Só a ação da tela usa estes três (o último teste).
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/auth/server", () => ({
  loadAuthUser: vi.fn(async () => ({ id: AUTOR, support: null })),
  resolveActiveOrg: vi.fn(async () => ({ orgId: ORG, role: "admin" })),
  mfaEmDivida: vi.fn(async () => false),
}));

const { criarServidorDePlataforma } = await import("@/lib/mcp-plataforma/servidor");
const { tagDeContatoNovoDaOrg } = await import("@/lib/schemas/settings");
const { definirTagDeContatoNovo } = await import("@/app/actions/settings/definirTagDeContatoNovo");
const { audit } = await import("@/lib/audit");

async function preparar(opcoes: { operacoes?: string[] } = {}) {
  const cenario = cenarioDaImplantacao();
  estado.cliente = cenario.cliente;
  const tabela = (nome: string) => cenario.banco.tabela(nome) as Linha[];
  const org = tabela("organizations").find((o) => o.id === ORG)!;
  org.display_name = "Academia Alfa";
  org.legal_name = "Academia Alfa LTDA";
  const mcp = await clienteMcp(criarServidorDePlataforma as never, opcoes.operacoes ?? TODAS_AS_OPERACOES);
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

const auditadas = (acao: string) =>
  vi
    .mocked(audit)
    .mock.calls.map(([e]) => e as { action: string; resourceType?: string; resourceId?: string | null; metadata?: Record<string, unknown> })
    .filter((e) => e.action === acao);

/** A trilha de negócio, sem a linha que o MCP grava a cada chamada (`plataforma.mcp_executado`). */
const trilhaDeNegocio = () =>
  vi
    .mocked(audit)
    .mock.calls.map(([e]) => (e as { action: string }).action)
    .filter((acao) => acao !== "plataforma.mcp_executado");

const orgDa = (c: Cenario) => c.tabela("organizations").find((o) => o.id === ORG)!;
const settingsDa = (c: Cenario) => (orgDa(c).settings ?? {}) as Record<string, unknown>;
const crmDa = (c: Cenario) => (settingsDa(c).crm ?? {}) as Record<string, unknown>;
const tagLida = async (c: Cenario) =>
  ((await ok(c, "plataforma_ver_configuracao", { secoes: ["atendimento"] })).dados.atendimento as Record<string, unknown>).tag_de_contato_novo;

beforeEach(() => {
  vi.clearAllMocks();
  process.env.OPENAI_API_KEY = "chave-ficticia-de-teste";
});

afterEach(() => {
  delete process.env.OPENAI_API_KEY;
});

describe("a tag de contato novo (9611) · plataforma_configurar_atendimento, `tag_de_contato_novo`", () => {
  it("empresa que ninguém mexeu lê null (desligada, o padrão da tela)", async () => {
    const c = await preparar();
    expect(await tagLida(c)).toBeNull();
  });

  it("⭐ liga pela mescla da tela: grava aparada e em minúsculas, o resto de `settings.crm` fica, a trilha é a da tela e a leitura mostra", async () => {
    const c = await preparar();
    orgDa(c).settings = { crm: { telefone_de_ficha_vazia: true, internal_contact_tags: ["equipe"] } };
    const r = await ok(c, "plataforma_configurar_atendimento", { tag_de_contato_novo: "  Novo Contato " });
    expect(r.dados).toMatchObject({ desfecho: "atualizou", mudancas: ["tag de contato novo"] });
    expect((r.dados.atendimento as Record<string, unknown>).tag_de_contato_novo).toBe("novo contato");
    expect(r.dados.avisos).toBeUndefined();
    expect(crmDa(c)).toEqual({ telefone_de_ficha_vazia: true, internal_contact_tags: ["equipe"], tag_de_contato_novo: "novo contato" });
    // O banco lê com a mesma régua (`fn_upsert_wa_contact`): a tag gravada é a tag aplicada.
    expect(tagDeContatoNovoDaOrg(settingsDa(c))).toBe("novo contato");
    expect(auditadas("crm.tag_de_contato_novo_alterada")).toEqual([
      expect.objectContaining({
        actorUserId: AUTOR,
        organizationId: ORG,
        resourceType: "organization",
        resourceId: ORG,
        metadata: { tag: "novo contato", anterior: null, via: "mcp_plataforma" },
      }),
    ]);
    expect(await tagLida(c)).toBe("novo contato");
  });

  it("REEXECUÇÃO: o mesmo pedido (até em outra caixa) responde ja_estava, e nada é escrito nem auditado", async () => {
    const c = await preparar();
    await ok(c, "plataforma_configurar_atendimento", { tag_de_contato_novo: "novocontato" });
    const antes = structuredClone(settingsDa(c));
    vi.mocked(audit).mockClear();
    for (const pedido of ["novocontato", " NovoContato "]) {
      const r = await ok(c, "plataforma_configurar_atendimento", { tag_de_contato_novo: pedido });
      expect(r.dados).toMatchObject({ desfecho: "ja_estava", mudancas: [] });
    }
    expect(settingsDa(c)).toEqual(antes);
    expect(trilhaDeNegocio()).toEqual([]);
  });

  it("trocar a tag grava a nova, com a anterior na trilha", async () => {
    const c = await preparar();
    await ok(c, "plataforma_configurar_atendimento", { tag_de_contato_novo: "novocontato" });
    vi.mocked(audit).mockClear();
    const r = await ok(c, "plataforma_configurar_atendimento", { tag_de_contato_novo: "lead-site" });
    expect(r.dados.desfecho).toBe("atualizou");
    expect(crmDa(c).tag_de_contato_novo).toBe("lead-site");
    expect(auditadas("crm.tag_de_contato_novo_alterada")).toEqual([
      expect.objectContaining({ metadata: { tag: "lead-site", anterior: "novocontato", via: "mcp_plataforma" } }),
    ]);
  });

  it("VAZIO DESLIGA, como na tela: a chave sai, o resto do bloco fica, e desligar de novo é ja_estava", async () => {
    const c = await preparar();
    orgDa(c).settings = { crm: { telefone_de_ficha_vazia: true } };
    await ok(c, "plataforma_configurar_atendimento", { tag_de_contato_novo: "novocontato" });
    vi.mocked(audit).mockClear();

    const r = await ok(c, "plataforma_configurar_atendimento", { tag_de_contato_novo: "" });
    expect(r.dados).toMatchObject({ desfecho: "atualizou", mudancas: ["tag de contato novo"] });
    expect(crmDa(c)).toEqual({ telefone_de_ficha_vazia: true });
    expect("tag_de_contato_novo" in crmDa(c)).toBe(false);
    expect(auditadas("crm.tag_de_contato_novo_alterada")).toEqual([
      expect.objectContaining({ metadata: { tag: null, anterior: "novocontato", via: "mcp_plataforma" } }),
    ]);
    expect(await tagLida(c)).toBeNull();

    vi.mocked(audit).mockClear();
    for (const pedido of ["", "   "]) {
      const de_novo = await ok(c, "plataforma_configurar_atendimento", { tag_de_contato_novo: pedido });
      expect(de_novo.dados.desfecho).toBe("ja_estava");
    }
    expect(trilhaDeNegocio()).toEqual([]);
  });

  it("desligar numa empresa que nunca ligou não cria o bloco `crm`", async () => {
    const c = await preparar();
    const r = await ok(c, "plataforma_configurar_atendimento", { tag_de_contato_novo: "" });
    expect(r.dados.desfecho).toBe("ja_estava");
    expect(settingsDa(c).crm).toBeUndefined();
    expect(trilhaDeNegocio()).toEqual([]);
  });

  it("RECUSA: mais de 40 caracteres (a régua da tela), e nada é gravado", async () => {
    const c = await preparar();
    const antes = structuredClone(settingsDa(c));
    const texto = await recusa(c, "plataforma_configurar_atendimento", { tag_de_contato_novo: "x".repeat(41) });
    expect(texto).toMatch(/40/);
    expect(settingsDa(c)).toEqual(antes);
    expect(auditadas("crm.tag_de_contato_novo_alterada")).toEqual([]);
  });

  it("AVISA (sem recusar, como a tela) quando a tag é também etiqueta de contato interno", async () => {
    const c = await preparar();
    orgDa(c).settings = { crm: { internal_contact_tags: ["Equipe"] } };
    const r = await ok(c, "plataforma_configurar_atendimento", { tag_de_contato_novo: "EQUIPE" });
    expect(r.dados.desfecho).toBe("atualizou");
    expect(crmDa(c).tag_de_contato_novo).toBe("equipe");
    expect(r.dados.avisos).toEqual([expect.stringContaining("CONTATO INTERNO")]);
  });

  it("AVISA também pelo outro caminho: mudar só as etiquetas internas com a tag de contato novo já gravada", async () => {
    const c = await preparar();
    orgDa(c).settings = { crm: { tag_de_contato_novo: "equipe" } };
    const r = await ok(c, "plataforma_configurar_atendimento", { etiquetas_de_contato_interno: ["Equipe"] });
    expect(r.dados.desfecho).toBe("atualizou");
    expect(crmDa(c).tag_de_contato_novo).toBe("equipe");
    expect(r.dados.avisos).toEqual([expect.stringContaining("CONTATO INTERNO")]);
  });

  it("os pedidos que não trazem o campo não tocam a chave", async () => {
    const c = await preparar();
    orgDa(c).settings = { crm: { tag_de_contato_novo: "novocontato" } };
    await ok(c, "plataforma_configurar_atendimento", { modo: "round_robin" });
    expect(crmDa(c).tag_de_contato_novo).toBe("novocontato");
    expect(auditadas("crm.tag_de_contato_novo_alterada")).toEqual([]);
  });

  it("escrever pede a operação `implantar_configuracao`; ler não pede nenhuma", async () => {
    const c = await preparar({ operacoes: [] });
    const r = await c.mcp.chamar("plataforma_configurar_atendimento", { organization_id: ORG, tag_de_contato_novo: "novocontato" });
    expect(r.erro).toBe(true);
    expect(r.texto).toContain("implantar_configuracao");
    expect(settingsDa(c).crm).toBeUndefined();
    expect(await tagLida(c)).toBeNull();
  });

  it("⭐ PARIDADE COM A TELA: a ação `definirTagDeContatoNovo` e o MCP gravam o mesmo `settings` e a mesma trilha", async () => {
    const base = { crm: { telefone_de_ficha_vazia: true, internal_contact_tags: ["equipe"] }, visibility_mode: "own" };
    for (const [antes, pedido] of [
      [undefined, "  Novo Contato "],
      ["lead-antigo", "lead-site"],
      ["lead-antigo", ""],
    ] as const) {
      const pelaTela = await preparar();
      orgDa(pelaTela).settings = structuredClone({ ...base, crm: { ...base.crm, ...(antes ? { tag_de_contato_novo: antes } : {}) } });
      vi.mocked(audit).mockClear();
      const r = await definirTagDeContatoNovo({ tag: pedido });
      expect(r.ok, `a tela recusou "${pedido}"`).toBe(true);
      const trilhaDaTela = auditadas("crm.tag_de_contato_novo_alterada").map((e) => e.metadata);

      const peloMcp = await preparar();
      orgDa(peloMcp).settings = structuredClone({ ...base, crm: { ...base.crm, ...(antes ? { tag_de_contato_novo: antes } : {}) } });
      vi.mocked(audit).mockClear();
      await ok(peloMcp, "plataforma_configurar_atendimento", { tag_de_contato_novo: pedido });
      const trilhaDoMcp = auditadas("crm.tag_de_contato_novo_alterada").map((e) => e.metadata);

      // A mescla de configurarAtendimento grava também o `routing` lido (o padrão): é a régua de todos os campos dela.
      const { routing: _routing, ...semRouting } = settingsDa(peloMcp);
      expect(semRouting, `pedido "${pedido}"`).toEqual(settingsDa(pelaTela));
      expect(trilhaDoMcp).toEqual(trilhaDaTela.map((m) => ({ ...m, via: "mcp_plataforma" })));
    }
  });
});

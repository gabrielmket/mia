/**
 * FORK MIA (MIA-410) — DUAS ESCOLHAS DO UPSTREAM QUE SÓ A TELA ALCANÇAVA:
 *
 *   - "Conversas novas criam negócio no funil" por número (1.124, 9459, #4670):
 *     `conversa_nova_cria_negocio` em plataforma_configurar_canal, e a leitura
 *     na seção `canais` de plataforma_ver_configuracao;
 *   - os tipos de link do contato da empresa (1.125, #5128):
 *     `links_de_contato` em plataforma_configurar_empresa, e a leitura na área
 *     `empresa` de plataforma_ver_implantacao.
 *
 * O molde é o de `mcp-de-implantacao-novidades-do-upstream-1119.test.ts`: o que
 * se mede é o BANCO, não a resposta. E a cerca de empresa: a Academia Alfa não
 * grava no número nem na configuração da Academia Beta.
 *
 * O espelho das duas rotas (a impressão do código delas) está em
 * `mcp-de-implantacao-espelhos.test.ts`.
 *
 * Nenhum dado daqui é de cliente real: empresas fictícias e número fictício.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { cenarioDaImplantacao, clienteMcp, NUMERO, ORG, OUTRA_ORG, TODAS_AS_OPERACOES } from "@/tests/helpers/implantacao-em-memoria";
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
const { TODOS_OS_TIPOS_DE_LINK } = await import("@/lib/leads/tipos-por-organizacao");
const { audit } = await import("@/lib/audit");

/** O número da Academia Beta: a outra empresa da instalação. */
const NUMERO_DA_BETA = "0e000000-0000-4000-8000-0000000000b2";
const TELEFONE_DA_BETA = "+55 31 900000002";

async function preparar() {
  const cenario = cenarioDaImplantacao({ comNumero: true });
  estado.cliente = cenario.cliente;
  const tabela = (nome: string) => cenario.banco.tabela(nome) as Linha[];
  // A Academia Alfa é a empresa do cenário; a Academia Beta é a vizinha, com número e configuração próprios.
  tabela("organizations").find((o) => o.id === ORG)!.display_name = "Academia Alfa";
  tabela("organizations").push({
    ...tabela("organizations").find((o) => o.id === ORG)!,
    id: OUTRA_ORG,
    display_name: "Academia Beta",
    legal_name: "Academia Beta LTDA",
    slug: "academia-beta",
    settings: { links_de_contato: { tipos: ["site"] } },
  });
  tabela("channel_sessions").push({
    ...tabela("channel_sessions").find((s) => s.id === NUMERO)!,
    id: NUMERO_DA_BETA,
    organization_id: OUTRA_ORG,
    display_name: "Recepção Beta",
    phone_number: "+5531900000002",
    conversa_nova_cria_negocio: true,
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

const auditadas = (acao: string) =>
  vi.mocked(audit).mock.calls.map(([e]) => e as { action: string; organizationId?: string; resourceId?: string; metadata?: Record<string, unknown> }).filter((e) => e.action === acao);

const numero = (c: Cenario, id = NUMERO) => c.tabela("channel_sessions").find((s) => s.id === id)!;
const settingsDa = (c: Cenario, org = ORG) => (c.tabela("organizations").find((o) => o.id === org)!.settings ?? {}) as Record<string, unknown>;

beforeEach(() => {
  vi.clearAllMocks();
  process.env.OPENAI_API_KEY = "chave-ficticia-de-teste";
});

// ---------------------------------------------------------------------------

describe("conversa nova cria negócio, por número (9459) · plataforma_configurar_canal, `conversa_nova_cria_negocio`", () => {
  it("NENHUM PADRÃO MUDA: o número que ninguém mexeu lê true, e pedido sem o campo não grava a coluna", async () => {
    const c = await preparar();
    const v = await ok(c, "plataforma_ver_configuracao", { secoes: ["canais"] });
    expect((v.dados.canais as Array<Record<string, unknown>>)[0]!.conversa_nova_cria_negocio).toBe(true);
    await ok(c, "plataforma_configurar_canal", { canal: "Recepção", nome_interno: "WA | Recepção" });
    expect(numero(c)).not.toHaveProperty("conversa_nova_cria_negocio");
    expect(auditadas("channel.negocio_da_conversa_updated")).toEqual([]);
  });

  it("⭐ desligar: grava false na coluna do número, com a trilha da tela, e a leitura mostra", async () => {
    const c = await preparar();
    const r = await ok(c, "plataforma_configurar_canal", { canal: "Recepção", conversa_nova_cria_negocio: false });
    expect(r.dados).toMatchObject({
      desfecho: "atualizou",
      mudancas: ["conversa nova cria negócio"],
      conversa_nova_cria_negocio: { cria: false, desfecho: "atualizou" },
    });
    expect((r.dados.avisos as string[]).join(" ")).toMatch(/deixam de criar negócio no funil.*só o card não nasce/);
    expect(numero(c).conversa_nova_cria_negocio).toBe(false);
    expect(auditadas("channel.negocio_da_conversa_updated")).toEqual([
      expect.objectContaining({
        organizationId: ORG,
        resourceType: "channel_session",
        resourceId: NUMERO,
        metadata: { conversa_nova_cria_negocio: false, via: "mcp_plataforma" },
      }),
    ]);

    const v = await ok(c, "plataforma_ver_configuracao", { secoes: ["canais"] });
    expect((v.dados.canais as Array<Record<string, unknown>>)[0]!.conversa_nova_cria_negocio).toBe(false);
  });

  it("REEXECUÇÃO: o mesmo valor responde ja_estava, e nada é escrito nem auditado", async () => {
    const c = await preparar();
    await ok(c, "plataforma_configurar_canal", { canal: "Recepção", conversa_nova_cria_negocio: false });
    vi.mocked(audit).mockClear();
    const antes = c.banco.escritas.length;
    const r = await ok(c, "plataforma_configurar_canal", { canal: "Recepção", conversa_nova_cria_negocio: false });
    expect(r.dados).toMatchObject({ desfecho: "ja_estava", conversa_nova_cria_negocio: { cria: false, desfecho: "ja_estava" } });
    expect(c.banco.escritas.length).toBe(antes);
    expect(auditadas("channel.negocio_da_conversa_updated")).toEqual([]);
  });

  it("religar volta ao padrão (true), com a trilha", async () => {
    const c = await preparar();
    await ok(c, "plataforma_configurar_canal", { canal: NUMERO, conversa_nova_cria_negocio: false });
    const r = await ok(c, "plataforma_configurar_canal", { canal: NUMERO, conversa_nova_cria_negocio: true });
    expect(r.dados.conversa_nova_cria_negocio).toEqual({ cria: true, desfecho: "atualizou" });
    expect(numero(c).conversa_nova_cria_negocio).toBe(true);
    expect(auditadas("channel.negocio_da_conversa_updated").map((e) => e.metadata?.conversa_nova_cria_negocio)).toEqual([false, true]);
  });

  it("sem `canal`, a recusa ensina e lista as conexões da empresa", async () => {
    const c = await preparar();
    expect(await recusa(c, "plataforma_configurar_canal", { conversa_nova_cria_negocio: false })).toMatch(/Informe `canal`.*«Recepção»/);
  });

  it("⭐ CERCA DE EMPRESA: a Academia Alfa não grava no número da Academia Beta (nem pelo id, nem pelo telefone)", async () => {
    const c = await preparar();
    expect(await recusa(c, "plataforma_configurar_canal", { canal: NUMERO_DA_BETA, conversa_nova_cria_negocio: false })).toMatch(/Não achei a conexão/);
    expect(await recusa(c, "plataforma_configurar_canal", { canal: TELEFONE_DA_BETA, conversa_nova_cria_negocio: false })).toMatch(/Não achei a conexão/);
    expect(numero(c, NUMERO_DA_BETA).conversa_nova_cria_negocio).toBe(true);
    expect(auditadas("channel.negocio_da_conversa_updated")).toEqual([]);
    // E a leitura da Alfa não mostra o número da Beta.
    const v = await ok(c, "plataforma_ver_configuracao", { secoes: ["canais"] });
    expect((v.dados.canais as Array<Record<string, unknown>>).map((s) => s.id)).toEqual([NUMERO]);
  });
});

// ---------------------------------------------------------------------------

describe("os tipos de link do contato (#5128) · plataforma_configurar_empresa, `links_de_contato`", () => {
  const areaDaEmpresa = async (c: Cenario) => {
    const imp = await ok(c, "plataforma_ver_implantacao", {});
    return (imp.dados.areas as Array<Record<string, unknown>>).find((a) => a.area === "empresa")!.dados as Record<string, unknown>;
  };

  it("NENHUM PADRÃO MUDA: a empresa que ninguém mexeu lê o catálogo inteiro, e pedido sem o campo não grava a chave", async () => {
    const c = await preparar();
    expect((await areaDaEmpresa(c)).links_de_contato).toEqual({ tipos: [...TODOS_OS_TIPOS_DE_LINK], padrao: true });
    await ok(c, "plataforma_configurar_empresa", { modo_de_venda: "b2b" });
    expect(settingsDa(c)).not.toHaveProperty("links_de_contato");
    expect(auditadas("settings.links_de_contato_updated")).toEqual([]);
  });

  it("⭐ grava a lista na ORDEM DO CATÁLOGO, sem tocar nas outras chaves, com a trilha da tela, e a leitura mostra", async () => {
    const c = await preparar();
    c.tabela("organizations").find((o) => o.id === ORG)!.settings = { crm: { entrada_automatica_no_funil: true }, outra_chave: 1 };
    const r = await ok(c, "plataforma_configurar_empresa", { links_de_contato: ["linkedin", "instagram"] });
    expect(r.dados).toMatchObject({
      desfecho: "atualizou",
      mudancas: ["tipos de link do contato"],
      empresa: { links_de_contato: { tipos: ["instagram", "linkedin"], padrao: false } },
    });
    expect(settingsDa(c)).toEqual({
      crm: { entrada_automatica_no_funil: true },
      outra_chave: 1,
      links_de_contato: { tipos: ["instagram", "linkedin"] },
    });
    expect(auditadas("settings.links_de_contato_updated")).toEqual([
      expect.objectContaining({
        organizationId: ORG,
        resourceId: ORG,
        metadata: { tipos: ["instagram", "linkedin"], via: "mcp_plataforma" },
      }),
    ]);
    expect((await areaDaEmpresa(c)).links_de_contato).toEqual({ tipos: ["instagram", "linkedin"], padrao: false });
  });

  it("REEXECUÇÃO: a mesma escolha (em outra ordem) responde ja_estava, e nada é escrito nem auditado", async () => {
    const c = await preparar();
    await ok(c, "plataforma_configurar_empresa", { links_de_contato: ["instagram", "linkedin"] });
    vi.mocked(audit).mockClear();
    const antes = c.banco.escritas.length;
    const r = await ok(c, "plataforma_configurar_empresa", { links_de_contato: ["linkedin", "instagram"] });
    expect(r.dados.desfecho).toBe("ja_estava");
    expect(c.banco.escritas.length).toBe(antes);
    expect(auditadas("settings.links_de_contato_updated")).toEqual([]);
  });

  it("RECUSA QUE ENSINA: tipo fora do catálogo (diz qual e lista o catálogo), repetido e lista vazia; nada é gravado", async () => {
    const c = await preparar();
    const fora = await recusa(c, "plataforma_configurar_empresa", { links_de_contato: ["instagram", "orkut"] });
    expect(fora).toMatch(/"orkut" não é um tipo do catálogo/);
    expect(fora).toMatch(/"instagram" \(Instagram\).*"outro" \(Outro\)/);
    expect(await recusa(c, "plataforma_configurar_empresa", { links_de_contato: ["site", "site"] })).toMatch(/tipo repetido \("site"\)/);
    expect(await recusa(c, "plataforma_configurar_empresa", { links_de_contato: [] })).toMatch(/ao menos um tipo.*mande null/);
    expect(settingsDa(c)).not.toHaveProperty("links_de_contato");
    expect(auditadas("settings.links_de_contato_updated")).toEqual([]);
  });

  it("`null` volta ao catálogo inteiro: tira a escolha e deixa o resto; sem escolha gravada, responde ja_estava", async () => {
    const c = await preparar();
    expect((await ok(c, "plataforma_configurar_empresa", { links_de_contato: null })).dados.desfecho).toBe("ja_estava");
    c.tabela("organizations").find((o) => o.id === ORG)!.settings = { outra_chave: 1, links_de_contato: { tipos: ["site"] } };
    const r = await ok(c, "plataforma_configurar_empresa", { links_de_contato: null });
    expect(r.dados).toMatchObject({ desfecho: "atualizou", empresa: { links_de_contato: { tipos: [...TODOS_OS_TIPOS_DE_LINK], padrao: true } } });
    expect(settingsDa(c)).toEqual({ outra_chave: 1 });
    expect(auditadas("settings.links_de_contato_updated").map((e) => e.metadata)).toEqual([{ tipos: null, via: "mcp_plataforma" }]);
  });

  it("⭐ CERCA DE EMPRESA: a escolha da Academia Alfa não toca a da Academia Beta, e a leitura de cada uma é a dela", async () => {
    const c = await preparar();
    await ok(c, "plataforma_configurar_empresa", { links_de_contato: ["instagram"] });
    expect(settingsDa(c, OUTRA_ORG)).toEqual({ links_de_contato: { tipos: ["site"] } });
    expect(auditadas("settings.links_de_contato_updated").map((e) => e.organizationId)).toEqual([ORG]);
    expect((await areaDaEmpresa(c)).links_de_contato).toEqual({ tipos: ["instagram"], padrao: false });
  });
});

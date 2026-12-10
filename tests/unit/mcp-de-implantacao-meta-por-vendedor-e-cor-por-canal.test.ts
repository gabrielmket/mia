/**
 * FORK MIA (MIA-442) — DUAS LACUNAS DO "FALTA NO MCP" QUE NÃO ESPERAVAM DECISÃO:
 *
 *   - a meta de vendas por vendedor (upstream 1.119, 9410: `crm_metas.vendedor_id`),
 *     campo `metas_por_vendedor` de plataforma_configurar_empresa, espelho de
 *     `definirMetaMensal` (Configurações › Metas), e a leitura na seção `metas`
 *     de plataforma_ver_configuracao;
 *   - a cor por canal no aviso de mensagem nova (upstream 1.117, #4094:
 *     `settings.notificacoes.cor_por_canal`), campo `cor_por_canal_no_aviso` de
 *     plataforma_configurar_atendimento, espelho de `definirCorPorCanal`, e a
 *     leitura `aviso_de_mensagem` na seção `atendimento`.
 *
 * O molde é o de `mcp-de-implantacao-novidades-do-upstream-1119.test.ts`: o que
 * se mede é o BANCO e a trilha, não só a resposta. A régua da tela: a mesma
 * validação, a mesma auditoria, e pedido igual ao gravado não escreve.
 *
 * Nenhum dado daqui é de cliente real: Academia Alfa, Ana Exemplo e Bruno Teste
 * são fictícios.
 */
import { randomUUID } from "node:crypto";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { cenarioDaImplantacao, clienteMcp, AUTOR, ORG, OUTRA_ORG, TODAS_AS_OPERACOES } from "@/tests/helpers/implantacao-em-memoria";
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
const { mesCorrenteNoFuso } = await import("@/lib/implantacao/empresa");
const { corPorCanalLigada, conteudoNaTelaBloqueada } = await import("@/lib/schemas/settings");
const { audit } = await import("@/lib/audit");

const ANA = "0f000000-0000-4000-8000-0000000000a1";
const BRUNO = "0f000000-0000-4000-8000-0000000000b1";
const ANA_HOMONIMA = "0f000000-0000-4000-8000-0000000000a2";
const QUE_SAIU = "0f000000-0000-4000-8000-0000000000c1";

async function preparar(opcoes: { operacoes?: string[] } = {}) {
  const cenario = cenarioDaImplantacao();
  estado.cliente = cenario.cliente;
  const tabela = (nome: string) => cenario.banco.tabela(nome) as Linha[];
  const org = tabela("organizations").find((o) => o.id === ORG)!;
  org.display_name = "Academia Alfa";
  org.legal_name = "Academia Alfa LTDA";
  const membro = (id: string, email: string, nome: string, revogado = false) => {
    cenario.usuarios.set(id, { email, nome });
    tabela("user_organizations").push({
      id: randomUUID(),
      organization_id: ORG,
      user_id: id,
      role: "agent",
      accepted_at: "2026-01-02T00:00:00Z",
      revoked_at: revogado ? "2026-06-01T00:00:00Z" : null,
      created_at: "2026-01-02T00:00:00Z",
    });
  };
  membro(ANA, "ana@exemplo.invalid", "Ana Exemplo");
  membro(BRUNO, "bruno@exemplo.invalid", "Bruno Teste");
  membro(QUE_SAIU, "carla@exemplo.invalid", "Carla Saiu", true);
  const mcp = await clienteMcp(criarServidorDePlataforma as never, opcoes.operacoes ?? TODAS_AS_OPERACOES);
  return { ...cenario, mcp, tabela, membro };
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

const metas = (c: Cenario) => c.tabela("crm_metas").filter((m) => m.organization_id === ORG);
const settingsDa = (c: Cenario) => (c.tabela("organizations").find((o) => o.id === ORG)!.settings ?? {}) as Record<string, unknown>;

beforeEach(() => {
  vi.clearAllMocks();
  process.env.OPENAI_API_KEY = "chave-ficticia-de-teste";
});

// ---------------------------------------------------------------------------

describe("a meta de vendas por vendedor (9410) · plataforma_configurar_empresa, `metas_por_vendedor`", () => {
  it("⭐ vendedor pelo NOME e pelo E-MAIL: grava a linha de cada um como a tela, com a trilha da tela, e a leitura mostra", async () => {
    const c = await preparar();
    const r = await ok(c, "plataforma_configurar_empresa", {
      metas_por_vendedor: [
        { vendedor: "ana exemplo", indicador: "valor_vendido", alvo: 5_000_000, mes: "2026-12" },
        { vendedor: "BRUNO@exemplo.invalid", indicador: "vendas_ganhas", alvo: 12, mes: "2026-12" },
      ],
    });
    expect(r.dados.desfecho).toBe("atualizou");
    expect(r.dados.mudancas).toEqual(["metas por vendedor"]);
    expect((r.dados.empresa as Record<string, unknown>).metas_por_vendedor).toEqual([
      expect.objectContaining({ vendedor: { user_id: ANA, email: "ana@exemplo.invalid", nome: "Ana Exemplo" }, indicador: "valor_vendido", alvo: 5_000_000, alvo_anterior: null, desfecho: "criou" }),
      expect.objectContaining({ vendedor: expect.objectContaining({ user_id: BRUNO }), indicador: "vendas_ganhas", alvo: 12, desfecho: "criou" }),
    ]);

    expect(metas(c)).toEqual([
      expect.objectContaining({ periodo: "2026-12-01", indicador: "valor_vendido", pipeline_id: null, vendedor_id: ANA, alvo: 5_000_000, created_by: AUTOR }),
      expect.objectContaining({ periodo: "2026-12-01", indicador: "vendas_ganhas", pipeline_id: null, vendedor_id: BRUNO, alvo: 12, created_by: AUTOR }),
    ]);
    const trilha = auditadas("crm_meta.created");
    expect(trilha).toHaveLength(2);
    expect(trilha[0]).toMatchObject({
      resourceType: "crm_meta",
      resourceId: metas(c)[0]!.id,
      metadata: { periodo: "2026-12-01", indicador: "valor_vendido", alvo: 5_000_000, vendedor_id: ANA, alvo_anterior: null, via: "mcp_plataforma" },
    });

    const v = await ok(c, "plataforma_ver_configuracao", { secoes: ["metas"], mes: "2026-12" });
    expect(v.dados.metas).toEqual({
      mes: "2026-12",
      da_empresa: [],
      por_vendedor: [
        { vendedor: { user_id: ANA, email: "ana@exemplo.invalid", nome: "Ana Exemplo", na_equipe: true }, indicador: "valor_vendido", alvo: 5_000_000 },
        { vendedor: { user_id: BRUNO, email: "bruno@exemplo.invalid", nome: "Bruno Teste", na_equipe: true }, indicador: "vendas_ganhas", alvo: 12 },
      ],
      meta_do_mes_do_painel_cents: null,
    });
  });

  it("REEXECUÇÃO: o mesmo pedido responde ja_estava, e nada é escrito nem auditado", async () => {
    const c = await preparar();
    const pedido = { metas_por_vendedor: [{ vendedor: "Ana Exemplo", indicador: "vendas_ganhas", alvo: 8, mes: "2026-12" }] };
    await ok(c, "plataforma_configurar_empresa", pedido);
    const antes = structuredClone(metas(c));
    vi.mocked(audit).mockClear();

    const r = await ok(c, "plataforma_configurar_empresa", pedido);
    expect(r.dados).toMatchObject({ desfecho: "ja_estava", mudancas: [] });
    expect((r.dados.empresa as { metas_por_vendedor: Array<{ desfecho: string }> }).metas_por_vendedor[0]!.desfecho).toBe("ja_estava");
    expect(metas(c)).toEqual(antes);
    expect(trilhaDeNegocio()).toEqual([]);
  });

  it("gravar de novo CORRIGE o alvo na mesma linha, com `crm_meta.updated` e o alvo anterior", async () => {
    const c = await preparar();
    await ok(c, "plataforma_configurar_empresa", { metas_por_vendedor: [{ vendedor: "Bruno Teste", indicador: "valor_vendido", alvo: 3_000_000, mes: "2026-12" }] });
    vi.mocked(audit).mockClear();
    await ok(c, "plataforma_configurar_empresa", { metas_por_vendedor: [{ vendedor: "Bruno Teste", indicador: "valor_vendido", alvo: 4_500_000, mes: "2026-12" }] });

    expect(metas(c)).toHaveLength(1);
    expect(metas(c)[0]).toMatchObject({ vendedor_id: BRUNO, alvo: 4_500_000 });
    expect(auditadas("crm_meta.updated")).toEqual([
      expect.objectContaining({ resourceId: metas(c)[0]!.id, metadata: expect.objectContaining({ alvo: 4_500_000, alvo_anterior: 3_000_000, vendedor_id: BRUNO }) }),
    ]);
    expect(auditadas("crm_meta.created")).toEqual([]);
  });

  it("a meta da EMPRESA na tela Metas (sem vendedor) fica como está, e a leitura mostra as duas", async () => {
    const c = await preparar();
    c.tabela("crm_metas").push({ id: randomUUID(), organization_id: ORG, periodo: "2026-12-01", indicador: "vendas_ganhas", pipeline_id: null, vendedor_id: null, alvo: 40 });
    c.tabela("crm_metas").push({ id: randomUUID(), organization_id: OUTRA_ORG, periodo: "2026-12-01", indicador: "vendas_ganhas", pipeline_id: null, vendedor_id: ANA, alvo: 99 });
    await ok(c, "plataforma_configurar_empresa", { metas_por_vendedor: [{ vendedor: "Ana Exemplo", indicador: "vendas_ganhas", alvo: 15, mes: "2026-12" }] });

    expect(metas(c).find((m) => m.vendedor_id === null)).toMatchObject({ alvo: 40 });
    const v = await ok(c, "plataforma_ver_configuracao", { secoes: ["metas"], mes: "2026-12" });
    const lidas = v.dados.metas as { da_empresa: unknown[]; por_vendedor: Array<{ alvo: number }> };
    expect(lidas.da_empresa).toEqual([{ indicador: "vendas_ganhas", alvo: 40 }]);
    // A meta de outra empresa não aparece.
    expect(lidas.por_vendedor.map((m) => m.alvo)).toEqual([15]);
  });

  it("sem `mes`, a meta é do mês corrente no fuso da empresa, e a leitura sem `mes` lê o mesmo mês", async () => {
    const c = await preparar();
    await ok(c, "plataforma_configurar_empresa", { metas_por_vendedor: [{ vendedor: "ana@exemplo.invalid", indicador: "vendas_ganhas", alvo: 5 }] });
    const mes = mesCorrenteNoFuso("America/Sao_Paulo");
    expect(metas(c)[0]).toMatchObject({ periodo: `${mes}-01` });
    const v = await ok(c, "plataforma_ver_configuracao", { secoes: ["metas"] });
    expect(v.dados.metas).toMatchObject({ mes, por_vendedor: [expect.objectContaining({ alvo: 5 })] });
  });

  describe("MIA-650: o fuso gravado torto (de antes da régua) não derruba o mês corrente", () => {
    // 31/10 às 23h30 em Brasília, já 01/11 em UTC.
    const VIRADA = new Date("2026-11-01T02:30:00Z");

    async function comFusoTorto() {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(VIRADA);
      const c = await preparar();
      c.tabela("organizations").find((o) => o.id === ORG)!.timezone = "America/Sao Paolo";
      return c;
    }

    afterEach(() => vi.useRealTimers());

    it("⭐ a leitura das metas sem `mes` lê o mês de Brasília", async () => {
      const c = await comFusoTorto();
      const v = await ok(c, "plataforma_ver_configuracao", { secoes: ["metas"] });
      expect(v.dados.metas).toMatchObject({ mes: "2026-10" });
    });

    it("⭐ `metas_por_vendedor` sem `fuso` recebe a recusa que pede o fuso, e nada é gravado", async () => {
      const c = await comFusoTorto();
      const texto = await recusa(c, "plataforma_configurar_empresa", {
        metas_por_vendedor: [{ vendedor: "ana@exemplo.invalid", indicador: "vendas_ganhas", alvo: 5 }],
      });
      expect(texto).toMatch(/fuso gravado na empresa não é um fuso horário válido/);
      expect(texto).not.toMatch(/Invalid time zone/i);
      expect(metas(c)).toEqual([]);
    });

    it("com `fuso` junto, grava no mês do fuso pedido", async () => {
      const c = await comFusoTorto();
      await ok(c, "plataforma_configurar_empresa", {
        fuso: "America/Sao_Paulo",
        metas_por_vendedor: [{ vendedor: "ana@exemplo.invalid", indicador: "vendas_ganhas", alvo: 5 }],
      });
      expect(metas(c)[0]).toMatchObject({ periodo: "2026-10-01" });
    });
  });

  it("RECUSA QUE ENSINA: nome de duas pessoas é ambíguo (o e-mail resolve), e nada é gravado", async () => {
    const c = await preparar();
    c.membro(ANA_HOMONIMA, "ana.outra@exemplo.invalid", "Ana Exemplo");
    const texto = await recusa(c, "plataforma_configurar_empresa", {
      metas_por_vendedor: [{ vendedor: "Ana Exemplo", indicador: "vendas_ganhas", alvo: 5, mes: "2026-12" }],
    });
    expect(texto).toMatch(/é o nome de 2 pessoas/);
    expect(texto).toMatch(/ana@exemplo\.invalid/);
    expect(texto).toMatch(/ana\.outra@exemplo\.invalid/);
    expect(texto).toMatch(/E-MAIL/);
    expect(metas(c)).toEqual([]);

    await ok(c, "plataforma_configurar_empresa", {
      metas_por_vendedor: [{ vendedor: "ana.outra@exemplo.invalid", indicador: "vendas_ganhas", alvo: 5, mes: "2026-12" }],
    });
    expect(metas(c)).toEqual([expect.objectContaining({ vendedor_id: ANA_HOMONIMA })]);
  });

  it("RECUSA QUE ENSINA: quem não está na equipe e quem saiu dela, com a lista de quem existe", async () => {
    const c = await preparar();
    const ninguem = await recusa(c, "plataforma_configurar_empresa", {
      metas_por_vendedor: [{ vendedor: "Bruno", indicador: "vendas_ganhas", alvo: 5, mes: "2026-12" }],
    });
    expect(ninguem).toMatch(/não é ninguém da equipe/);
    expect(ninguem).toMatch(/Quis dizer Bruno Teste <bruno@exemplo\.invalid>\?/);
    expect(ninguem).toMatch(/Ana Exemplo <ana@exemplo\.invalid>/);
    expect(ninguem).not.toMatch(/carla@exemplo\.invalid/);

    const saiu = await recusa(c, "plataforma_configurar_empresa", {
      metas_por_vendedor: [{ vendedor: "carla@exemplo.invalid", indicador: "vendas_ganhas", alvo: 5, mes: "2026-12" }],
    });
    expect(saiu).toMatch(/não faz mais parte da equipe/);
    expect(metas(c)).toEqual([]);
  });

  it("o LOTE é conferido antes: um item recusado não deixa os outros nem os dados da empresa gravados", async () => {
    const c = await preparar();
    const texto = await recusa(c, "plataforma_configurar_empresa", {
      nome: "Academia Alfa Centro",
      metas_por_vendedor: [
        { vendedor: "Ana Exemplo", indicador: "vendas_ganhas", alvo: 5, mes: "2026-12" },
        { vendedor: "Pessoa Inventada", indicador: "vendas_ganhas", alvo: 5, mes: "2026-12" },
      ],
    });
    expect(texto).toMatch(/Pessoa Inventada/);
    expect(metas(c)).toEqual([]);
    expect(c.tabela("organizations").find((o) => o.id === ORG)!.display_name).toBe("Academia Alfa");
  });

  it("RECUSA: o teto do indicador da tela (quantidade até 1 milhão) e a mesma meta duas vezes no pedido", async () => {
    const c = await preparar();
    expect(
      await recusa(c, "plataforma_configurar_empresa", {
        metas_por_vendedor: [{ vendedor: "Ana Exemplo", indicador: "vendas_ganhas", alvo: 1_000_001, mes: "2026-12" }],
      }),
    ).toMatch(/QUANTIDADE de vendas ganhas.*1000000/);
    expect(
      await recusa(c, "plataforma_configurar_empresa", {
        metas_por_vendedor: [
          { vendedor: "Ana Exemplo", indicador: "vendas_ganhas", alvo: 5, mes: "2026-12" },
          { vendedor: "ana@exemplo.invalid", indicador: "vendas_ganhas", alvo: 6, mes: "2026-12" },
        ],
      }),
    ).toMatch(/veio mais de uma vez/);
    // Indicador ausente nem passa pelo schema: a unidade do alvo não se adivinha.
    await recusa(c, "plataforma_configurar_empresa", { metas_por_vendedor: [{ vendedor: "Ana Exemplo", alvo: 5 }] });
    expect(metas(c)).toEqual([]);
  });

  it("escrever pede a operação `implantar_configuracao`; ler não pede nenhuma", async () => {
    const c = await preparar({ operacoes: [] });
    await recusa(c, "plataforma_configurar_empresa", { metas_por_vendedor: [{ vendedor: "Ana Exemplo", indicador: "vendas_ganhas", alvo: 5 }] });
    expect(metas(c)).toEqual([]);
    await ok(c, "plataforma_ver_configuracao", { secoes: ["metas"] });
  });
});

// ---------------------------------------------------------------------------

describe("a cor por canal no aviso de mensagem (#4094) · plataforma_configurar_atendimento, `cor_por_canal_no_aviso`", () => {
  it("empresa que ninguém mexeu lê LIGADA (o padrão da tela), com a cor de cada canal", async () => {
    const c = await preparar();
    const v = await ok(c, "plataforma_ver_configuracao", { secoes: ["atendimento"] });
    expect((v.dados.atendimento as Record<string, unknown>).aviso_de_mensagem).toEqual({
      cor_por_canal: true,
      cores: [
        { canal: "whatsapp", rotulo: "WhatsApp", cor: "var(--color-canal-whatsapp)" },
        { canal: "telegram", rotulo: "Telegram", cor: "var(--color-canal-telegram)" },
        { canal: "instagram", rotulo: "Instagram", cor: "var(--color-canal-instagram)" },
        { canal: "messenger", rotulo: "Messenger", cor: "var(--color-canal-messenger)" },
      ],
      demais_canais: "var(--color-text-muted)",
    });
  });

  it("⭐ desliga pela mescla da ação da tela: a opção vizinha de `notificacoes` fica, a trilha é a da tela, e o envio passa a ler desligado", async () => {
    const c = await preparar();
    c.tabela("organizations").find((o) => o.id === ORG)!.settings = { notificacoes: { conteudo_na_tela_bloqueada: "nome_e_previa" }, crm: { telefone_de_ficha_vazia: true } };
    const r = await ok(c, "plataforma_configurar_atendimento", { cor_por_canal_no_aviso: false });
    expect(r.dados).toMatchObject({ desfecho: "atualizou", mudancas: ["cor por canal no aviso de mensagem"] });
    // A mescla de configurarAtendimento grava também o `routing` lido (o padrão): é a régua de todos os campos dela.
    expect(settingsDa(c)).toMatchObject({
      notificacoes: { conteudo_na_tela_bloqueada: "nome_e_previa", cor_por_canal: false },
      crm: { telefone_de_ficha_vazia: true },
    });
    expect(settingsDa(c).notificacoes).toEqual({ conteudo_na_tela_bloqueada: "nome_e_previa", cor_por_canal: false });
    expect(corPorCanalLigada(settingsDa(c))).toBe(false);
    expect(conteudoNaTelaBloqueada(settingsDa(c))).toBe("nome_e_previa");
    expect(auditadas("notificacoes.cor_por_canal_alterada")).toEqual([
      expect.objectContaining({ resourceType: "organization", resourceId: ORG, metadata: { anterior: true, novo: false, via: "mcp_plataforma" } }),
    ]);
    const retrato = (r.dados.atendimento as { aviso_de_mensagem: { cor_por_canal: boolean; cores: Array<{ cor: string }> } }).aviso_de_mensagem;
    expect(retrato.cor_por_canal).toBe(false);
    expect(new Set(retrato.cores.map((x) => x.cor))).toEqual(new Set(["var(--color-text-muted)"]));
  });

  it("REEXECUÇÃO: o mesmo pedido responde ja_estava, e nada é escrito nem auditado; `true` liga de novo", async () => {
    const c = await preparar();
    await ok(c, "plataforma_configurar_atendimento", { cor_por_canal_no_aviso: false });
    const antes = structuredClone(settingsDa(c));
    vi.mocked(audit).mockClear();
    const r = await ok(c, "plataforma_configurar_atendimento", { cor_por_canal_no_aviso: false });
    expect(r.dados).toMatchObject({ desfecho: "ja_estava", mudancas: [] });
    expect(settingsDa(c)).toEqual(antes);
    expect(trilhaDeNegocio()).toEqual([]);

    await ok(c, "plataforma_configurar_atendimento", { cor_por_canal_no_aviso: true });
    expect(corPorCanalLigada(settingsDa(c))).toBe(true);
    expect(auditadas("notificacoes.cor_por_canal_alterada")).toEqual([expect.objectContaining({ metadata: { anterior: false, novo: true, via: "mcp_plataforma" } })]);
  });

  it("pedir `true` numa empresa que nunca mexeu não grava a chave (o ausente já é ligado)", async () => {
    const c = await preparar();
    const r = await ok(c, "plataforma_configurar_atendimento", { cor_por_canal_no_aviso: true });
    expect(r.dados.desfecho).toBe("ja_estava");
    expect(settingsDa(c).notificacoes).toBeUndefined();
    expect(auditadas("notificacoes.cor_por_canal_alterada")).toEqual([]);
  });

  it("os pedidos que não trazem o campo não gravam a chave", async () => {
    const c = await preparar();
    await ok(c, "plataforma_configurar_atendimento", { modo: "round_robin" });
    expect(settingsDa(c).notificacoes).toBeUndefined();
  });
});

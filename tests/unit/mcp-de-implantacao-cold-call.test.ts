/**
 * FORK MIA (MIA-562) · O FUNIL DE COLD CALL PELO MCP DE PLATAFORMA
 * (lib/mcp-plataforma/ferramentas/funil.ts; lib/implantacao/cold-call.ts;
 * docs/fork/mcp-de-implantacao.md, "O funil de cold call e o grupo interno de avisos").
 *
 * `plataforma_garantir_cold_call` espelha o POST e o PATCH de
 * `app/api/v1/cold-call/route.ts`: cria o funil uma vez só e troca o roteiro.
 * A leitura é `cold_call` em plataforma_ver_funis. A lista vai de 139 para 140.
 *
 * Banco em memória, dado fictício (Academia Alfa, Academia Beta).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

const h = vi.hoisted(() => ({ auditados: [] as Array<{ action: string; organizationId?: string; metadata?: Record<string, unknown> }> }));
vi.mock("@/lib/audit", () => ({
  audit: vi.fn(async (e: { action: string; organizationId?: string; metadata?: Record<string, unknown> }) => {
    h.auditados.push(e);
  }),
  auditForOrganizations: vi.fn(async () => undefined),
  isServiceRoleConfigured: () => true,
  hashEmail: (e: string) => e,
}));

const { FERRAMENTA_POR_NOME } = await import("@/lib/mcp-plataforma/ferramentas");
const { bancoEmMemoria } = await import("@/tests/helpers/banco-em-memoria");
const { ETAPAS_DO_COLD_CALL, MOTIVOS_DE_PERDA_DO_COLD_CALL, roteiroPadrao } = await import("@/lib/cold-call/regras");

const ALFA = "0c0d0e0f-1111-4111-8111-000000000562";
const BETA = "0c0d0e0f-1111-4111-8111-000000000563";
const COMERCIAL = "0c0d0e0f-2222-4222-8222-000000000001";
const ANTIGO = "0c0d0e0f-2222-4222-8222-000000000002";
const DA_BETA = "0c0d0e0f-2222-4222-8222-000000000003";
const AUTOR = "0c0d0e0f-6666-4666-8666-000000000562";

const NOME = "plataforma_garantir_cold_call";
const ROTEIRO_DA_EQUIPE = "# Abertura\n- Olá, falo com alguém da [nome do lead]?\n- [Sem tempo] Qual o melhor horário para eu ligar de novo?";

type Opcoes = { instalacao?: "ligado" | "desligado"; daEmpresa?: "ligado" | "desligado"; demonstracao?: boolean; funis?: Array<Record<string, unknown>> };

function banco(o: Opcoes = {}) {
  return bancoEmMemoria({
    organizations: [
      { id: ALFA, display_name: "Academia Alfa", status: "active", settings: {}, locale: "pt-BR", demonstracao: o.demonstracao === true },
      { id: BETA, display_name: "Academia Beta", status: "active", settings: {}, locale: "pt-BR", demonstracao: false },
    ],
    platform_config: [{ chave: "MODULO_COLD_CALL", valor: o.instalacao ?? "ligado" }],
    organization_modules: o.daEmpresa ? [{ organization_id: ALFA, modulo: "cold_call", estado: o.daEmpresa }] : [],
    modulos_instalados: [],
    crm_pipelines: o.funis ?? [
      { id: COMERCIAL, organization_id: ALFA, name: "Comercial", slug: "comercial", position: "a0", is_default: true, is_client_pipeline: false, is_archived: false, settings: {} },
      // O funil da OUTRA empresa, já com a marca: não conta para a Alfa.
      { id: DA_BETA, organization_id: BETA, name: "Cold Call", slug: "cold-call", position: "a0", is_default: false, is_client_pipeline: false, is_archived: false, settings: { cold_call: { ativo: true, roteiro: "da Beta" } } },
    ],
    crm_stages: [],
  });
}

type Banco = ReturnType<typeof banco>;
const ctx = (b: Banco) => ({ admin: b.cliente as never, autorUserId: AUTOR, tokenId: "t", requestId: "r" });
const chamar = (b: Banco, args: Record<string, unknown>, nome = NOME) =>
  FERRAMENTA_POR_NOME.get(nome)!.handler(ctx(b), args) as Promise<Record<string, unknown>>;
const funisDa = (b: Banco, org: string) => (b.db.crm_pipelines as Array<Record<string, unknown>>).filter((f) => f.organization_id === org);
const coldCallDa = (b: Banco, org: string) =>
  funisDa(b, org).find((f) => f.is_archived !== true && (f.settings as { cold_call?: unknown } | null)?.cold_call !== undefined);

beforeEach(() => {
  h.auditados = [];
});

describe("a ferramenta", () => {
  it("está na lista, é montagem (implantar_configuracao) e o exemplo vale no próprio schema", () => {
    const f = FERRAMENTA_POR_NOME.get(NOME)!;
    expect(f).toBeDefined();
    expect(f.operacao).toBe("implantar_configuracao");
    expect(z.object(f.inputSchema).strict().safeParse(f.exemplo).success).toBe(true);
    // A régua do roteiro é a da rota: vazio e acima de 10.000 caracteres não passam.
    expect(z.object(f.inputSchema).safeParse({ organization_id: ALFA, roteiro: "   " }).success).toBe(false);
    expect(z.object(f.inputSchema).safeParse({ organization_id: ALFA, roteiro: "x".repeat(10_001) }).success).toBe(false);
  });
});

describe("criar o funil", () => {
  it("cria o funil com as etapas e os motivos da régua, o roteiro padrão e a trilha; pedir de novo responde ja_estava e não escreve", async () => {
    const b = banco();
    const r = await chamar(b, { organization_id: ALFA });
    expect(r).toMatchObject({ empresa: "Academia Alfa", funil: { nome: "Cold Call", desfecho: "criou" }, roteiro: { desfecho: "criou" }, onde: "/app/cold-call" });

    const criado = coldCallDa(b, ALFA)!;
    expect(criado).toMatchObject({ name: "Cold Call", slug: "cold-call", is_default: false, description: "Leads para ligar, um por um." });
    expect(criado.settings).toEqual({
      cold_call: { ativo: true, roteiro: roteiroPadrao("pt-BR") },
      lost_reasons: [...MOTIVOS_DE_PERDA_DO_COLD_CALL],
    });
    const etapas = (b.db.crm_stages as Array<Record<string, unknown>>).filter((e) => e.pipeline_id === criado.id);
    expect(etapas.map((e) => e.slug)).toEqual(ETAPAS_DO_COLD_CALL.map((e) => e.slug));
    expect(etapas.every((e) => e.organization_id === ALFA)).toBe(true);
    expect(h.auditados).toEqual([expect.objectContaining({ action: "pipeline.created", organizationId: ALFA, metadata: expect.objectContaining({ cold_call: true, origem: "mcp_de_plataforma" }) })]);

    const escritasAntes = b.escritas.length;
    const de_novo = await chamar(b, { organization_id: ALFA });
    expect(de_novo).toMatchObject({ funil: { id: criado.id, desfecho: "ja_estava" }, roteiro: { desfecho: "ja_estava" } });
    expect(b.escritas).toHaveLength(escritasAntes);
    expect(funisDa(b, ALFA)).toHaveLength(2);
    expect(h.auditados).toHaveLength(1);
  });

  it("com `roteiro`, grava exatamente o texto do pedido", async () => {
    const b = banco();
    const r = await chamar(b, { organization_id: ALFA, roteiro: ROTEIRO_DA_EQUIPE });
    expect(r.roteiro).toEqual({ desfecho: "criou", texto: ROTEIRO_DA_EQUIPE });
    expect((coldCallDa(b, ALFA)!.settings as { cold_call: unknown }).cold_call).toEqual({ ativo: true, roteiro: ROTEIRO_DA_EQUIPE });
  });

  it("o funil de cold call ARQUIVADO não conta (como na rota), e o nome dele em uso vira «Cold Call (ligações)», com slug próprio", async () => {
    const marcaAntiga = { cold_call: { ativo: true, roteiro: "antigo" } };
    const b = banco({
      funis: [
        { id: ANTIGO, organization_id: ALFA, name: "Cold Call", slug: "cold-call", position: "a0", is_default: true, is_client_pipeline: false, is_archived: true, settings: marcaAntiga },
      ],
    });
    const r = await chamar(b, { organization_id: ALFA });
    expect(r.funil).toMatchObject({ nome: "Cold Call (ligações)", desfecho: "criou" });
    const criado = coldCallDa(b, ALFA)!;
    expect(criado.slug).not.toBe("cold-call");
    expect(funisDa(b, ALFA).find((f) => f.id === ANTIGO)).toMatchObject({ name: "Cold Call", is_archived: true, settings: marcaAntiga });
  });

  it("filtra pela empresa: o funil de cold call da Beta não conta para a Alfa, e não é tocado", async () => {
    const b = banco();
    await chamar(b, { organization_id: ALFA, roteiro: ROTEIRO_DA_EQUIPE });
    expect(coldCallDa(b, ALFA)).toBeDefined();
    expect(funisDa(b, BETA)).toEqual([expect.objectContaining({ id: DA_BETA, settings: { cold_call: { ativo: true, roteiro: "da Beta" } } })]);
  });
});

describe("trocar o roteiro", () => {
  it("roteiro diferente atualiza e o resto do settings fica; igual responde ja_estava sem escrever", async () => {
    const b = banco();
    await chamar(b, { organization_id: ALFA });
    const funil = coldCallDa(b, ALFA)!;
    (funil.settings as Record<string, unknown>).won_reasons = ["Fechou na ligação"];
    h.auditados = [];

    const r = await chamar(b, { organization_id: ALFA, roteiro: ROTEIRO_DA_EQUIPE });
    expect(r).toMatchObject({ funil: { id: funil.id, desfecho: "ja_estava" }, roteiro: { desfecho: "atualizou", texto: ROTEIRO_DA_EQUIPE } });
    expect(coldCallDa(b, ALFA)!.settings).toEqual({
      cold_call: { ativo: true, roteiro: ROTEIRO_DA_EQUIPE },
      lost_reasons: [...MOTIVOS_DE_PERDA_DO_COLD_CALL],
      won_reasons: ["Fechou na ligação"],
    });
    expect(h.auditados.map((a) => a.action)).toEqual(["cold_call.script_updated"]);

    const escritasAntes = b.escritas.length;
    const igual = await chamar(b, { organization_id: ALFA, roteiro: ROTEIRO_DA_EQUIPE });
    expect(igual.roteiro).toEqual({ desfecho: "ja_estava", texto: ROTEIRO_DA_EQUIPE });
    expect(b.escritas).toHaveLength(escritasAntes);
    expect(h.auditados).toHaveLength(1);
  });

  it("sem `roteiro`, o funil que já existe fica com o que tem", async () => {
    const b = banco();
    await chamar(b, { organization_id: ALFA, roteiro: ROTEIRO_DA_EQUIPE });
    const r = await chamar(b, { organization_id: ALFA });
    expect(r.roteiro).toEqual({ desfecho: "ja_estava", texto: ROTEIRO_DA_EQUIPE });
  });
});

describe("recusas que ensinam", () => {
  it("módulo desligado na instalação: recusa apontando /admin/sistema, e nada é gravado", async () => {
    const b = banco({ instalacao: "desligado" });
    await expect(chamar(b, { organization_id: ALFA })).rejects.toThrow(/DESLIGADO nesta instalação[\s\S]*\/admin\/sistema/);
    expect(b.escritas).toHaveLength(0);
  });

  it("módulo desligado só para a empresa: recusa apontando plataforma_definir_modulo_da_empresa, e nada é gravado", async () => {
    const b = banco({ daEmpresa: "desligado" });
    await expect(chamar(b, { organization_id: ALFA, roteiro: ROTEIRO_DA_EQUIPE })).rejects.toThrow(/DESLIGADO para esta empresa[\s\S]*plataforma_definir_modulo_da_empresa/);
    expect(b.escritas).toHaveLength(0);
  });

  it("roteiro em branco que escapou do schema: recusa e diz o formato, sem gravar", async () => {
    const b = banco();
    await expect(chamar(b, { organization_id: ALFA, roteiro: "   " })).rejects.toThrow(/`roteiro` vazio[\s\S]*# Abertura/);
    expect(b.escritas).toHaveLength(0);
  });

  it("organização que não existe: a recusa de sempre", async () => {
    const b = banco();
    await expect(chamar(b, { organization_id: "0c0d0e0f-9999-4999-8999-000000000000" })).rejects.toThrow(/plataforma_listar_clientes/);
  });
});

describe("a empresa de demonstração", () => {
  it("vale como em qualquer outra: nada é enviado, só o funil e as etapas são gravados", async () => {
    const b = banco({ demonstracao: true });
    const r = await chamar(b, { organization_id: ALFA, roteiro: ROTEIRO_DA_EQUIPE });
    expect(r.funil).toMatchObject({ desfecho: "criou" });
    expect(new Set(b.escritas.map((e) => e.tabela))).toEqual(new Set(["crm_pipelines", "crm_stages"]));
  });
});

describe("plataforma_ver_funis traz o roteiro", () => {
  it("`cold_call` com o roteiro no funil de cold call, null nos outros", async () => {
    const b = banco();
    await chamar(b, { organization_id: ALFA, roteiro: ROTEIRO_DA_EQUIPE });
    const r = (await chamar(b, { organization_id: ALFA }, "plataforma_ver_funis")) as unknown as { funis: Array<Record<string, unknown>> };
    const porNome = new Map(r.funis.map((f) => [f.nome, f.cold_call]));
    expect(porNome.get("Cold Call")).toEqual({ roteiro: ROTEIRO_DA_EQUIPE });
    expect(porNome.get("Comercial")).toBeNull();
  });
});

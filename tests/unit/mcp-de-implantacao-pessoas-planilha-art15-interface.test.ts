/**
 * FORK MIA (MIA-553) — PESSOAS, A PLANILHA, O ART. 15 E A INTERFACE DO MEMBRO
 * PELO MCP DE PLATAFORMA.
 *
 * As quatro rotas de escrita que a catraca marcava como "lacuna":
 *
 *   POST  /api/v1/imports                   plataforma_importar_planilha (nova)
 *   POST  /api/v1/people                    plataforma_importar_contatos (a pessoa
 *                                           nasce do contato com empresa) e a planilha
 *   PATCH /api/v1/settings/art15            plataforma_configurar_empresa, `art15`
 *   PATCH /api/v1/team/[user_id]/interface  plataforma_definir_tela_inicial, `menu`
 *
 * O molde é o de `mcp-de-implantacao-novidades-do-upstream-1118.test.ts`: o que
 * se mede é o BANCO, não a resposta. Cada bloco cobre a seção 3, regra 1, da
 * skill de desenvolvimento: reexecução segura, recusa que ensina, trava da
 * demonstração, operação do token e o filtro por `organization_id`.
 *
 * Dado fictício da casa: Academia Alfa, Academia Beta, Ana Exemplo, Bruno Teste
 * e os telefones +55 31 900000001 a 900000003.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  AUTOR,
  cenarioDaImplantacao,
  clienteMcp,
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
// A consulta à Receita: pelo MCP ela nunca roda.
vi.mock("@/lib/crm-b2b/enrich", () => ({ enrichCompanyFromBrasilApi: vi.fn(async () => undefined) }));

const { criarServidorDePlataforma } = await import("@/lib/mcp-plataforma/servidor");
const { FERRAMENTA_POR_NOME } = await import("@/lib/mcp-plataforma/ferramentas");
const { AINDA_SEM_CLASSE, CLASSE_DA_ROTA } = await import("@/lib/mcp-plataforma/cobertura-das-rotas");
const { TETO_DO_CSV_EM_BYTES } = await import("@/lib/mcp-plataforma/importacao/planilha");
const { argumentosParaAuditoria } = await import("@/lib/mcp-plataforma/importacao");
const { audit } = await import("@/lib/audit");
const { enrichCompanyFromBrasilApi } = await import("@/lib/crm-b2b/enrich");

/** As de implantação e a de importar a base (as de importação não estão em `TODAS_AS_OPERACOES`). */
const OPERACOES = [...TODAS_AS_OPERACOES, "importar_base"];

async function preparar(opcoes: OpcoesDoCenario = {}, operacoes: string[] = OPERACOES) {
  const cenario = cenarioDaImplantacao(opcoes);
  estado.cliente = cenario.cliente;
  const mcp = await clienteMcp(criarServidorDePlataforma as never, operacoes);
  return { ...cenario, mcp, tabela: (nome: string) => cenario.banco.tabela(nome) as Linha[] };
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
    .mock.calls.map(([e]) => e as { action: string; actorUserId?: string; organizationId?: string; metadata?: Record<string, unknown> })
    .filter((e) => e.action === acao);

const escritasEm = (c: Cenario, tabela: string) => c.banco.escritas.filter((e) => e.tabela === tabela);

beforeEach(() => {
  vi.clearAllMocks();
  process.env.OPENAI_API_KEY = "chave-ficticia-de-teste";
});

// ---------------------------------------------------------------------------

describe("a planilha da tela Importações · plataforma_importar_planilha", () => {
  const CSV =
    "Empresa;CNPJ;Contato;Cargo;Telefone;E-mail\n" +
    "Academia Alfa;11.222.333/0001-81;Ana Exemplo;Gerente;(31) 90000-0002;ana@exemplo.invalid\n" +
    "Academia Beta;11.444.777/0001-61;Bruno Teste;Recepção;(31) 90000-0003;bruno@exemplo.invalid\n" +
    "Academia Beta;11.444.777/0001-61;Pessoa Sem Numero;Professor;;\n";

  /** Vendas B2B ligado na instalação (a rota responde 404 sem ele). */
  function comB2b(c: Cenario) {
    c.tabela("platform_config").push({ chave: "MODULO_CRM_B2B", valor: "ligado" });
  }

  it("existe, com a operação `importar_base`, e a trilha da plataforma leva só o TAMANHO do CSV", () => {
    const f = FERRAMENTA_POR_NOME.get("plataforma_importar_planilha");
    expect(f?.operacao).toBe("importar_base");
    expect(f?.description).toMatch(new RegExp(`${TETO_DO_CSV_EM_BYTES / 1024} KB`));
    expect(f?.description).toMatch(/XLSX não passa pelo MCP/);
    const redigido = argumentosParaAuditoria(f!, { organization_id: ORG, csv: CSV, previa: true });
    expect(JSON.stringify(redigido)).not.toMatch(/Ana Exemplo|90000-0002|exemplo\.invalid/);
    expect(redigido).toMatchObject({ organization_id: ORG, previa: true, csv: { bytes: new TextEncoder().encode(CSV).byteLength } });
  });

  it("⭐ a PRÉVIA conta e explica, e não grava nada", async () => {
    const c = await preparar();
    comB2b(c);
    const antes = c.banco.escritas.length;
    const r = await ok(c, "plataforma_importar_planilha", { csv: CSV, previa: true });
    expect(r.dados).toMatchObject({
      previa: true,
      gravou: false,
      totais: { total: 3, novas: 2, sem_telefone: 1 },
      colunas_usadas: { empresa: "Empresa", cnpj: "CNPJ", pessoa: "Contato", cargo: "Cargo", telefone: "Telefone", email: "E-mail" },
    });
    expect(r.dados.linhas_fora).toEqual([expect.objectContaining({ linha: 4, status: "sem_telefone" })]);
    // A linha de fora vem sem o conteúdo (nome, telefone).
    expect(JSON.stringify(r.dados.linhas_fora)).not.toMatch(/Pessoa Sem Numero/);
    expect(c.banco.escritas.length).toBe(antes);
  });

  it("⭐ grava empresas, PESSOAS ligadas à empresa e contatos, com o autor do token e a trilha da rota; nunca consulta a Receita", async () => {
    const c = await preparar();
    comB2b(c);
    const r = await ok(c, "plataforma_importar_planilha", { csv: CSV, nome_do_arquivo: "contatos-dezembro" });
    expect(r.dados).toMatchObject({ previa: false, gravou: true, gravadas: 2, de_fora: 1 });
    expect(String(r.dados.nada_foi_enviado)).toMatch(/Nenhuma mensagem foi enviada/);

    const contatos = c.tabela("contacts");
    expect(contatos.map((l) => l.phone_number).sort()).toEqual(["+5531900000002", "+5531900000003"]);
    expect(c.tabela("people").map((l) => l.full_name).sort()).toEqual(["Ana Exemplo", "Bruno Teste"]);
    expect(c.tabela("companies").map((l) => l.normalized_cnpj).sort()).toEqual(["11222333000181", "11444777000161"]);
    expect(c.tabela("company_people")).toHaveLength(2);
    for (const t of ["contacts", "people", "companies", "company_people", "import_batches", "import_rows"]) {
      expect(c.tabela(t).every((l) => l.organization_id === ORG), `${t} fora da organização`).toBe(true);
    }
    expect(c.tabela("import_batches")).toEqual([
      expect.objectContaining({ kind: "companies_people", filename: "contatos-dezembro.csv", created_by: AUTOR, status: "completed" }),
    ]);
    expect(contatos.every((l) => l.created_by_user_id === AUTOR)).toBe(true);
    expect(auditadas("imports.companies_people")).toEqual([
      expect.objectContaining({
        organizationId: ORG,
        actorUserId: AUTOR,
        metadata: expect.objectContaining({ successful_rows: 2, via: "mcp_plataforma", tipo: "planilha" }),
      }),
    ]);
    expect(vi.mocked(enrichCompanyFromBrasilApi)).not.toHaveBeenCalled();
  });

  it("REEXECUÇÃO: a mesma planilha de novo não duplica contato, pessoa nem empresa", async () => {
    const c = await preparar();
    comB2b(c);
    await ok(c, "plataforma_importar_planilha", { csv: CSV });
    const contar = () => ["contacts", "people", "companies", "company_people"].map((t) => c.tabela(t).length);
    const antes = contar();
    const r = await ok(c, "plataforma_importar_planilha", { csv: CSV });
    expect(r.dados).toMatchObject({ gravou: false, gravadas: 0, totais: { novas: 0, ja_existem: 2, sem_telefone: 1 } });
    expect(contar()).toEqual(antes);
    for (const t of ["contacts", "people", "companies", "company_people"]) {
      expect(escritasEm(c, t).filter((e) => e.op !== "update"), `${t} ganhou linha na segunda vez`).toHaveLength(2);
    }
  });

  it("FILTRO POR organization_id: o mesmo telefone em OUTRA empresa não é 'já existe' aqui, e lá nada muda", async () => {
    const c = await preparar();
    comB2b(c);
    const daOutraAntes = {
      id: "0f000000-0000-4000-8000-0000000000aa",
      organization_id: OUTRA_ORG,
      name: "Ana Exemplo",
      phone_number: "+5531900000002",
      is_merged_into: null,
    };
    c.tabela("contacts").push({ ...daOutraAntes });
    const r = await ok(c, "plataforma_importar_planilha", { csv: CSV });
    expect(r.dados).toMatchObject({ gravadas: 2, totais: { novas: 2 } });
    const daOutra = c.tabela("contacts").filter((l) => l.organization_id === OUTRA_ORG);
    expect(daOutra).toEqual([daOutraAntes]);
  });

  it("TRAVA DA DEMONSTRAÇÃO: na empresa de demonstração a planilha entra como em qualquer outra, sem envio nem Receita", async () => {
    const c = await preparar({ demonstracao: true });
    comB2b(c);
    const r = await ok(c, "plataforma_importar_planilha", { csv: CSV });
    expect(r.dados).toMatchObject({ gravadas: 2, organizacao: { demonstracao: true } });
    expect(c.banco.chamadasRpc.filter((x) => /envi|send|dispatch/i.test(x.nome))).toEqual([]);
    expect(vi.mocked(enrichCompanyFromBrasilApi)).not.toHaveBeenCalled();
  });

  it("RECUSA QUE ENSINA: Vendas B2B desligado aponta o caminho, e nada é gravado", async () => {
    const c = await preparar();
    const texto = await recusa(c, "plataforma_importar_planilha", { csv: CSV });
    expect(texto).toMatch(/Vendas B2B/);
    expect(texto).toMatch(/plataforma_definir_modulo_da_empresa/);
    expect(texto).toMatch(/plataforma_importar_contatos/);
    expect(c.banco.escritas).toEqual([]);
  });

  it("RECUSA QUE ENSINA: CSV acima do teto diz o teto e como dividir; coluna que não existe lista o cabeçalho", async () => {
    const c = await preparar();
    comB2b(c);
    const grande = CSV + "x".repeat(TETO_DO_CSV_EM_BYTES);
    const acima = await recusa(c, "plataforma_importar_planilha", { csv: grande });
    expect(acima).toMatch(new RegExp(`teto por chamada é ${TETO_DO_CSV_EM_BYTES / 1024} KB`));
    expect(acima).toMatch(/REPETINDO A LINHA DO CABEÇALHO/);

    const coluna = await recusa(c, "plataforma_importar_planilha", { csv: CSV, colunas: { telefone: "Celular" } });
    expect(coluna).toMatch(/telefone: "Celular"/);
    expect(coluna).toMatch(/"Telefone"/);
    expect(c.banco.escritas).toEqual([]);
  });

  it("OPERAÇÃO DO TOKEN: sem `importar_base` a chamada é recusada antes do handler", async () => {
    const c = await preparar({}, OPERACOES.filter((o) => o !== "importar_base"));
    comB2b(c);
    const texto = await recusa(c, "plataforma_importar_planilha", { csv: CSV });
    expect(texto).toMatch(/não tem a operação "importar_base"/);
    expect(c.banco.escritas).toEqual([]);
  });
});

// ---------------------------------------------------------------------------

describe("a pessoa (POST /api/v1/people) · já coberta pela importação de contatos", () => {
  it("a rota é das ferramentas que criam a pessoa, e a descrição de importar contatos diz isso", () => {
    expect(CLASSE_DA_ROTA.people).toEqual({
      classe: "ferramenta",
      ferramentas: ["plataforma_importar_contatos", "plataforma_importar_planilha"],
    });
    expect(FERRAMENTA_POR_NOME.get("plataforma_importar_contatos")?.description).toMatch(/A PESSOA \(módulo Vendas B2B\)/);
  });
});

// ---------------------------------------------------------------------------

describe("as alíneas do art. 15 · plataforma_configurar_empresa, `art15`", () => {
  const FINALIDADES = "Texto das finalidades escrito pelo cliente.";
  const PRAZO = "Texto do prazo escrito pelo cliente.";

  it("a descrição diz que o texto vem do cliente e que a ferramenta não redige", () => {
    const f = FERRAMENTA_POR_NOME.get("plataforma_configurar_empresa");
    expect(f?.description).toMatch(/O TEXTO VEM DO CLIENTE/);
    const art15 = (f?.inputSchema.art15 as { description?: string } | undefined)?.description ?? "";
    expect(art15).toMatch(/NUNCA redija, complete, resuma ou sugira texto/);
  });

  it("⭐ grava SÓ a alínea que veio, preserva as outras e o resto de settings, com a trilha da rota", async () => {
    const c = await preparar();
    const org = c.tabela("organizations")[0]!;
    org.settings = { modo_de_venda: "b2b", art15: { finalidades: FINALIDADES, destinatarios: null, prazo_conservacao: null } };
    const r = await ok(c, "plataforma_configurar_empresa", { art15: { prazo_conservacao: `  ${PRAZO}  ` } });
    expect(r.dados).toMatchObject({ desfecho: "atualizou", mudancas: ["alíneas do art. 15"] });
    expect(org.settings).toEqual({
      modo_de_venda: "b2b",
      art15: { finalidades: FINALIDADES, destinatarios: null, prazo_conservacao: PRAZO },
    });
    expect((r.dados.empresa as Record<string, unknown>).art15).toEqual({ finalidades: FINALIDADES, destinatarios: null, prazo_conservacao: PRAZO });
    expect(auditadas("org.art15_updated")).toEqual([
      expect.objectContaining({ organizationId: ORG, metadata: expect.objectContaining({ prazo_conservacao: PRAZO, via: "mcp_plataforma" }) }),
    ]);
  });

  it("null ou vazio apaga a alínea (o relatório volta a 'não informado'); outra chamada sem `art15` não toca nelas", async () => {
    const c = await preparar();
    const org = c.tabela("organizations")[0]!;
    await ok(c, "plataforma_configurar_empresa", { art15: { finalidades: FINALIDADES, prazo_conservacao: PRAZO } });
    await ok(c, "plataforma_configurar_empresa", { art15: { finalidades: "   ", prazo_conservacao: null } });
    expect((org.settings as Record<string, unknown>).art15).toEqual({ finalidades: null, destinatarios: null, prazo_conservacao: null });
    await ok(c, "plataforma_configurar_empresa", { art15: { finalidades: FINALIDADES } });
    await ok(c, "plataforma_configurar_empresa", { nome: "Academia Alfa" });
    expect((org.settings as Record<string, unknown>).art15).toEqual({ finalidades: FINALIDADES, destinatarios: null, prazo_conservacao: null });
  });

  it("REEXECUÇÃO: o mesmo texto responde ja_estava, e nada é escrito nem auditado", async () => {
    const c = await preparar();
    await ok(c, "plataforma_configurar_empresa", { art15: { finalidades: FINALIDADES } });
    vi.mocked(audit).mockClear();
    const antes = c.banco.escritas.length;
    const r = await ok(c, "plataforma_configurar_empresa", { art15: { finalidades: FINALIDADES } });
    expect(r.dados.desfecho).toBe("ja_estava");
    expect(c.banco.escritas.length).toBe(antes);
    expect(auditadas("org.art15_updated")).toEqual([]);
  });

  it("RECUSA QUE ENSINA: `art15` vazio e texto acima do teto, sem gravar", async () => {
    const c = await preparar();
    const vazio = await recusa(c, "plataforma_configurar_empresa", { art15: {} });
    expect(vazio).toMatch(/ao menos uma alínea/);
    const longo = await recusa(c, "plataforma_configurar_empresa", { art15: { prazo_conservacao: "x".repeat(501) } });
    expect(longo).toMatch(/prazo_conservacao/);
    expect(escritasEm(c, "organizations")).toEqual([]);
  });

  it("FILTRO POR organization_id e TRAVA DA DEMONSTRAÇÃO: grava só na empresa do pedido, e vale na demonstração", async () => {
    const c = await preparar({ demonstracao: true });
    c.tabela("organizations").push({ id: OUTRA_ORG, display_name: "Academia Beta", settings: { art15: { finalidades: "da outra" } }, updated_at: "2026-01-01T00:00:00Z" });
    await ok(c, "plataforma_configurar_empresa", { art15: { finalidades: FINALIDADES } });
    const [daOrg, daOutra] = [ORG, OUTRA_ORG].map((id) => c.tabela("organizations").find((o) => o.id === id)!);
    expect((daOrg!.settings as Record<string, unknown>).art15).toMatchObject({ finalidades: FINALIDADES });
    expect(daOutra!.settings).toEqual({ art15: { finalidades: "da outra" } });
  });
});

// ---------------------------------------------------------------------------

describe("a interface do membro · plataforma_definir_tela_inicial, `menu`", () => {
  const VENDEDORA = "0b000000-0000-4000-8000-000000000002";
  const DE_FORA = "0b000000-0000-4000-8000-000000000003";

  function comEquipe(c: Cenario, interface_settings: unknown = null) {
    c.tabela("user_organizations").push(
      {
        id: "0f000000-0000-4000-8000-000000000002",
        organization_id: ORG,
        user_id: VENDEDORA,
        role: "agent",
        accepted_at: "2026-01-02T00:00:00Z",
        revoked_at: null,
        created_at: "2026-01-02T00:00:00Z",
        interface_settings,
      },
      {
        id: "0f000000-0000-4000-8000-000000000003",
        organization_id: OUTRA_ORG,
        user_id: DE_FORA,
        role: "agent",
        accepted_at: "2026-01-02T00:00:00Z",
        revoked_at: null,
        created_at: "2026-01-02T00:00:00Z",
        interface_settings: null,
      },
    );
    c.usuarios.set(VENDEDORA, { email: "ana@exemplo.invalid", nome: "Ana Exemplo" });
    c.usuarios.set(DE_FORA, { email: "bruno@exemplo.invalid", nome: "Bruno Teste" });
  }
  const vinculo = (c: Cenario, user: string) => c.tabela("user_organizations").find((v) => v.user_id === user)!;

  it("⭐ o menu simplificado grava no vínculo, preserva a tela inicial, audita e aparece na leitura da equipe", async () => {
    const c = await preparar();
    comEquipe(c, { preset: "completa", inicio: "/app/kanban" });
    const r = await ok(c, "plataforma_definir_tela_inicial", { pessoa: "ana@exemplo.invalid", menu: "simplificada" });
    expect(r.dados).toMatchObject({ desfecho: "atualizou", de: "pessoa", tela_inicial: "/app/kanban", menu: { preset: "simplificada", areas: null } });
    expect(vinculo(c, VENDEDORA).interface_settings).toEqual({ preset: "simplificada", inicio: "/app/kanban" });
    expect(auditadas("team.interface_changed")).toEqual([
      expect.objectContaining({ organizationId: ORG, metadata: expect.objectContaining({ user_id: VENDEDORA, via: "mcp_plataforma" }) }),
    ]);

    const v = await ok(c, "plataforma_ver_configuracao", { secoes: ["equipe"] });
    const membros = (v.dados.equipe as { membros: Array<Record<string, unknown>> }).membros;
    expect(membros.find((m) => m.user_id === VENDEDORA)?.menu).toEqual({ preset: "simplificada", areas: null });
  });

  it("⭐ as áreas uma a uma e a tela inicial juntas: a tela é conferida contra o menu NOVO", async () => {
    const c = await preparar();
    comEquipe(c);
    const fora = await recusa(c, "plataforma_definir_tela_inicial", {
      pessoa: "ana@exemplo.invalid",
      menu: ["/app/inbox", "/app/agenda"],
      tela: "/app/kanban",
    });
    expect(fora).toMatch(/não está no menu/);
    expect(vinculo(c, VENDEDORA).interface_settings).toBeNull();

    await ok(c, "plataforma_definir_tela_inicial", { pessoa: "ana@exemplo.invalid", menu: ["/app/agenda", "/app/inbox"], tela: "/app/agenda" });
    expect(vinculo(c, VENDEDORA).interface_settings).toEqual({ preset: "completa", destinos: ["/app/inbox", "/app/agenda"], inicio: "/app/agenda" });
  });

  it("REEXECUÇÃO: o mesmo menu responde ja_estava, e nada é escrito nem auditado", async () => {
    const c = await preparar();
    comEquipe(c);
    await ok(c, "plataforma_definir_tela_inicial", { pessoa: "ana@exemplo.invalid", menu: "simplificada" });
    vi.mocked(audit).mockClear();
    const antes = c.banco.escritas.length;
    const r = await ok(c, "plataforma_definir_tela_inicial", { pessoa: "ana@exemplo.invalid", menu: "simplificada" });
    expect(r.dados.desfecho).toBe("ja_estava");
    expect(c.banco.escritas.length).toBe(antes);
    expect(auditadas("team.interface_changed")).toEqual([]);
  });

  it("RECUSA QUE ENSINA: menu só com as essenciais lista as áreas do papel; menu sem pessoa aponta a tela; pedido vazio pede o campo", async () => {
    const c = await preparar();
    comEquipe(c);
    const essenciais = await recusa(c, "plataforma_definir_tela_inicial", { pessoa: "ana@exemplo.invalid", menu: ["/app/settings/profile"] });
    expect(essenciais).toMatch(/só com as áreas essenciais/);
    expect(essenciais).toMatch(/\/app\/inbox/);
    const semPessoa = await recusa(c, "plataforma_definir_tela_inicial", { menu: "simplificada" });
    expect(semPessoa).toMatch(/vale só com `pessoa`/);
    const vazio = await recusa(c, "plataforma_definir_tela_inicial", { pessoa: "ana@exemplo.invalid" });
    expect(vazio).toMatch(/informe `tela`, `menu` ou os dois/);
    expect(escritasEm(c, "user_organizations")).toEqual([]);
  });

  it("FILTRO POR organization_id e TRAVA DA DEMONSTRAÇÃO: quem é só de outra empresa não é achado, e na demonstração vale", async () => {
    const c = await preparar({ demonstracao: true });
    comEquipe(c);
    const texto = await recusa(c, "plataforma_definir_tela_inicial", { pessoa: "bruno@exemplo.invalid", menu: "simplificada" });
    expect(texto).toMatch(/não faz parte da equipe/);
    expect(vinculo(c, DE_FORA).interface_settings).toBeNull();
    await ok(c, "plataforma_definir_tela_inicial", { pessoa: "ana@exemplo.invalid", menu: "simplificada" });
    expect(vinculo(c, VENDEDORA).interface_settings).toEqual({ preset: "simplificada" });
  });

  it("OPERAÇÃO DO TOKEN: sem `implantar_configuracao` a chamada é recusada antes do handler", async () => {
    const c = await preparar({}, OPERACOES.filter((o) => o !== "implantar_configuracao"));
    comEquipe(c);
    const texto = await recusa(c, "plataforma_definir_tela_inicial", { pessoa: "ana@exemplo.invalid", menu: "simplificada" });
    expect(texto).toMatch(/não tem a operação "implantar_configuracao"/);
    expect(c.banco.escritas).toEqual([]);
  });
});

// ---------------------------------------------------------------------------

describe("a catraca: as quatro rotas saíram de AINDA_SEM_CLASSE com a ferramenta que as cobre", () => {
  it.each([
    ["imports", ["plataforma_importar_planilha"]],
    ["people", ["plataforma_importar_contatos", "plataforma_importar_planilha"]],
    ["settings/art15", ["plataforma_configurar_empresa"]],
    ["team/[user_id]/interface", ["plataforma_definir_tela_inicial"]],
  ])("%s", (rota, ferramentas) => {
    expect(AINDA_SEM_CLASSE).not.toContain(rota);
    expect(CLASSE_DA_ROTA[rota]).toEqual({ classe: "ferramenta", ferramentas });
    for (const nome of ferramentas) expect(FERRAMENTA_POR_NOME.has(nome)).toBe(true);
  });
});

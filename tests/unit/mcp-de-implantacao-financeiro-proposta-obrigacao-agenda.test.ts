/**
 * FORK MIA (MIA-539) — CATÁLOGO FINANCEIRO, MODELO DE PROPOSTA, TIPO DE
 * OBRIGAÇÃO E TÍTULO DA AGENDA PELO MCP DE PLATAFORMA.
 *
 * Quatro rotas que a catraca (`lib/mcp-plataforma/cobertura-das-rotas.ts`)
 * marcava como lacuna:
 *
 *  - `financeiro/catalogo/[tipo]`: plataforma_garantir_catalogo_financeiro e
 *    plataforma_ver_catalogo_financeiro (contas, formas, plano de contas);
 *  - `settings/proposal-templates/[slug]`: plataforma_ajustar_modelo_de_proposta
 *    e plataforma_ver_modelos_de_proposta;
 *  - `obrigacoes/tipos/[id]`: `tirar` na plataforma_garantir_tipos_de_obrigacao;
 *  - `settings/agenda-apresentacao`: `titulo_da_agenda` na
 *    plataforma_garantir_tipos_de_agendamento.
 *
 * O que se mede é o BANCO: o que foi gravado em qual linha, que a reexecução
 * não escreve, a recusa que ensina, o filtro por organização, a empresa de
 * demonstração e a trilha da tela. E o que NÃO se expõe: inativar item do
 * catálogo e desativar modelo (a rota não confere se está em uso).
 *
 * Nenhum dado daqui é de cliente real: a Clínica Exemplo, o Banco Exemplo e os
 * modelos são inventados.
 */
import { randomUUID } from "node:crypto";

import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  cenarioDaImplantacao,
  clienteMcp,
  ORG,
  OUTRA_ORG,
  TODAS_AS_OPERACOES,
  type OpcoesDoCenario,
} from "@/tests/helpers/implantacao-em-memoria";
import type { Linha } from "@/tests/helpers/banco-em-memoria";

const estado = vi.hoisted(() => ({ cliente: null as unknown, capacidades: ["propostas"] as string[] }));

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => estado.cliente }));
vi.mock("@/lib/audit", () => ({
  audit: vi.fn(async () => undefined),
  auditForOrganizations: vi.fn(async () => undefined),
  isServiceRoleConfigured: () => true,
  hashEmail: (e: string) => e,
}));
vi.mock("@/lib/organizacao/capacidades", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  capacidadesDaOrganizacao: async () => estado.capacidades,
}));

const { criarServidorDePlataforma } = await import("@/lib/mcp-plataforma/servidor");
const { FERRAMENTA_POR_NOME } = await import("@/lib/mcp-plataforma/ferramentas");
const { audit } = await import("@/lib/audit");

const FINANCEIRO = "plataforma_garantir_catalogo_financeiro";
const VER_FINANCEIRO = "plataforma_ver_catalogo_financeiro";
const AJUSTAR = "plataforma_ajustar_modelo_de_proposta";
const VER_MODELOS = "plataforma_ver_modelos_de_proposta";
const TIPOS_DE_OBRIGACAO = "plataforma_garantir_tipos_de_obrigacao";
const TIPOS_DE_AGENDAMENTO = "plataforma_garantir_tipos_de_agendamento";

async function preparar(opcoes: OpcoesDoCenario = {}, operacoes: string[] = TODAS_AS_OPERACOES) {
  const cenario = cenarioDaImplantacao(opcoes);
  cenario.banco.tabela("organizations")[0]!.currency = "EUR";
  // O `is_active default true` das três tabelas do catálogo, que o banco em
  // memória não conhece: a rota (e o espelho) não mandam a coluna no insert.
  const cliente = cenario.cliente as unknown as { from: (t: string) => Record<string, unknown> };
  const fromOriginal = cliente.from.bind(cliente);
  cliente.from = (t: string) => {
    const q = fromOriginal(t);
    if (!["financial_accounts", "payment_methods", "account_plans"].includes(t)) return q;
    const insert = q.insert as (l: Linha) => unknown;
    return { ...q, insert: (l: Linha) => insert.call(q, { is_active: true, ...l }) };
  };
  estado.cliente = cliente;
  const mcp = await clienteMcp(criarServidorDePlataforma as never, operacoes);
  const tabela = (nome: string) => cenario.banco.tabela(nome) as Linha[];
  return { ...cenario, mcp, tabela };
}
type Cenario = Awaited<ReturnType<typeof preparar>>;

async function ok(c: Cenario, nome: string, args: Record<string, unknown>) {
  const r = await c.mcp.chamar(nome, { organization_id: ORG, ...args });
  expect(r.erro, `${nome}: ${r.texto}`).toBe(false);
  return r.dados;
}

async function recusa(c: Cenario, nome: string, args: Record<string, unknown>) {
  const r = await c.mcp.chamar(nome, { organization_id: ORG, ...args });
  expect(r.erro, r.texto).toBe(true);
  return r.texto;
}

/** A trilha da TELA; a do próprio servidor (`plataforma.mcp_executado`, toda escrita) fica de fora. */
const acoes = () =>
  vi
    .mocked(audit)
    .mock.calls.map((x) => x[0] as { action: string; resourceId?: string | null; metadata?: Record<string, unknown> })
    .filter((a) => a.action !== "plataforma.mcp_executado");
const retrato = (c: Cenario, ...tabelas: string[]) => JSON.stringify(tabelas.map((t) => c.tabela(t)));

beforeEach(() => {
  vi.mocked(audit).mockClear();
  estado.capacidades = ["propostas"];
});

describe("as ferramentas", () => {
  it("as de escrita pedem `implantar_configuracao`; as de ver só leem", () => {
    expect(FERRAMENTA_POR_NOME.get(FINANCEIRO)?.operacao).toBe("implantar_configuracao");
    expect(FERRAMENTA_POR_NOME.get(AJUSTAR)?.operacao).toBe("implantar_configuracao");
    expect(FERRAMENTA_POR_NOME.get(VER_FINANCEIRO)?.operacao).toBeNull();
    expect(FERRAMENTA_POR_NOME.get(VER_MODELOS)?.operacao).toBeNull();
  });

  it("as descrições dizem o que NÃO fazem: inativar item e desativar modelo ficam na tela, com o motivo", () => {
    expect(FERRAMENTA_POR_NOME.get(FINANCEIRO)!.description).toMatch(/não inativa nem apaga item.*em uso/);
    expect(FERRAMENTA_POR_NOME.get(AJUSTAR)!.description).toMatch(/não desativa modelo.*rascunho/);
    expect(FERRAMENTA_POR_NOME.get(TIPOS_DE_OBRIGACAO)!.description).toMatch(/`tirar`.*ARQUIVADO/);
  });

  it("token sem `implantar_configuracao` é recusado antes de tocar no banco", async () => {
    const c = await preparar({}, ["colocar_no_ar"]);
    expect(await recusa(c, FINANCEIRO, { contas: [{ nome: "Caixa" }] })).toMatch(/implantar_configuracao/);
    expect(await recusa(c, AJUSTAR, { modelo: "Landing page", descricao: "x" })).toMatch(/implantar_configuracao/);
    expect(await recusa(c, TIPOS_DE_AGENDAMENTO, { titulo_da_agenda: "Consultas" })).toMatch(/implantar_configuracao/);
    expect(c.tabela("financial_accounts")).toHaveLength(0);
    expect(c.tabela("proposal_templates")).toHaveLength(0);
    expect(c.tabela("organizations")[0]!.settings).toEqual({});
  });
});

// ---------------------------------------------------------------------------

const CATALOGO = {
  contas: [
    { nome: "Caixa da recepção", tipo: "caixa" },
    { nome: "Banco Exemplo", tipo: "banco", saldo_inicial_cents: 150000 },
  ],
  formas_de_pagamento: [
    { nome: "Pix", conta: "Banco Exemplo" },
    { nome: "Dinheiro", conta: "caixa da recepcao" },
    { nome: "Boleto" },
  ],
  planos_de_conta: [
    { nome: "Serviços", direcao: "entrada" },
    { nome: "Aluguel", direcao: "saida" },
  ],
};

describe("plataforma_garantir_catalogo_financeiro (POST e PATCH de financeiro/catalogo/[tipo])", () => {
  it("cria contas, formas (apontando para a conta criada na mesma chamada) e plano, com a moeda da empresa, e audita como a tela", async () => {
    const c = await preparar();
    const r = await ok(c, FINANCEIRO, CATALOGO);
    expect(r).toMatchObject({ criados: 7, atualizados: 0, ja_estavam: 0, recusados: 0 });
    const contas = c.tabela("financial_accounts");
    expect(contas.map((x) => [x.name, x.kind, x.opening_balance_cents, x.currency, x.organization_id])).toEqual([
      ["Caixa da recepção", "cash", 0, "EUR", ORG],
      ["Banco Exemplo", "bank", 150000, "EUR", ORG],
    ]);
    const banco = contas.find((x) => x.name === "Banco Exemplo")!;
    const caixa = contas.find((x) => x.name === "Caixa da recepção")!;
    expect(c.tabela("payment_methods").map((x) => [x.name, x.account_id ?? null])).toEqual([
      ["Pix", banco.id],
      ["Dinheiro", caixa.id],
      ["Boleto", null],
    ]);
    expect(c.tabela("account_plans").map((x) => [x.name, x.direction])).toEqual([
      ["Serviços", "in"],
      ["Aluguel", "out"],
    ]);
    const criados = acoes().filter((a) => a.action === "financeiro.catalogo_criado");
    expect(criados).toHaveLength(7);
    expect(criados[0]!.metadata).toEqual({ tipo: "contas", nome: "Caixa da recepção", via: "mcp_plataforma" });
  });

  it("⭐ REEXECUÇÃO igual: tudo `ja_estava`, nenhuma escrita, nenhuma trilha", async () => {
    const c = await preparar();
    await ok(c, FINANCEIRO, CATALOGO);
    const antes = retrato(c, "financial_accounts", "payment_methods", "account_plans");
    vi.mocked(audit).mockClear();
    expect(await ok(c, FINANCEIRO, CATALOGO)).toMatchObject({ criados: 0, atualizados: 0, ja_estavam: 7, recusados: 0 });
    expect(retrato(c, "financial_accounts", "payment_methods", "account_plans")).toBe(antes);
    expect(acoes()).toHaveLength(0);
  });

  it("⭐ o nome é a chave: «pix» acha o «Pix» gravado e não troca o nome", async () => {
    const c = await preparar();
    await ok(c, FINANCEIRO, CATALOGO);
    const antes = retrato(c, "payment_methods");
    vi.mocked(audit).mockClear();
    const r = await ok(c, FINANCEIRO, { formas_de_pagamento: [{ nome: "pix", conta: "Banco Exemplo" }] });
    expect(r).toMatchObject({ criados: 0, atualizados: 0, ja_estavam: 1, recusados: 0 });
    expect(retrato(c, "payment_methods")).toBe(antes);
    expect(c.tabela("payment_methods").some((x) => x.name === "Pix")).toBe(true);
    expect(acoes()).toHaveLength(0);
  });

  it("atualiza SÓ o que veio e mudou; o saldo de quem não mandou saldo fica", async () => {
    const c = await preparar();
    await ok(c, FINANCEIRO, CATALOGO);
    vi.mocked(audit).mockClear();
    const r = await ok(c, FINANCEIRO, {
      contas: [{ nome: "Banco Exemplo", tipo: "banco" }, { nome: "Caixa da recepção", saldo_inicial_cents: 2000 }],
      formas_de_pagamento: [{ nome: "Boleto", conta: "Banco Exemplo" }],
    });
    expect(r).toMatchObject({ criados: 0, atualizados: 2, ja_estavam: 1 });
    expect((r.contas as Array<{ desfecho: string; mudancas?: string[] }>)[1]).toMatchObject({ desfecho: "atualizou", mudancas: ["saldo_inicial_cents"] });
    const banco = c.tabela("financial_accounts").find((x) => x.name === "Banco Exemplo")!;
    expect(banco.opening_balance_cents).toBe(150000);
    expect(c.tabela("payment_methods").find((x) => x.name === "Boleto")!.account_id).toBe(banco.id);
    expect(acoes().map((a) => [a.action, a.metadata?.campos])).toEqual([
      ["financeiro.catalogo_alterado", ["opening_balance_cents"]],
      ["financeiro.catalogo_alterado", ["account_id"]],
    ]);
  });

  it("recusa que ensina, item a item, sem derrubar os outros", async () => {
    const c = await preparar();
    const r = await ok(c, FINANCEIRO, {
      contas: [{ nome: "Caixa" }, { nome: "C" }],
      formas_de_pagamento: [{ nome: "Cartão", conta: "Conta que não existe" }, { nome: "Pix", conta: "Caixa" }, { nome: "pix" }],
      planos_de_conta: [{ nome: "Comissão" }],
    });
    expect(r).toMatchObject({ criados: 2, recusados: 4 });
    const motivos = (Object.values(r).filter(Array.isArray).flat() as Array<{ desfecho: string; motivo?: string }>)
      .filter((x) => x.desfecho === "recusado")
      .map((x) => x.motivo);
    expect(motivos[0]).toMatch(/^Conta 2: O nome precisa de pelo menos 2 caracteres/);
    expect(motivos[1]).toMatch(/^Forma de pagamento 1: a conta «Conta que não existe» não existe.*«Caixa».*`contas`/);
    expect(motivos[2]).toMatch(/^Forma de pagamento 3: o nome «pix» aparece duas vezes/);
    expect(motivos[3]).toMatch(/^Plano de contas 1:/);
    expect(c.tabela("account_plans")).toHaveLength(0);
  });

  it("pedido vazio é recusado com o caminho", async () => {
    const c = await preparar();
    expect(await recusa(c, FINANCEIRO, {})).toMatch(/contas.*formas_de_pagamento.*planos_de_conta.*plataforma_ver_catalogo_financeiro/s);
  });

  it("o filtro é por organização, e o item INATIVO com o mesmo nome não conta (o banco só recusa nome repetido entre os ativos)", async () => {
    const c = await preparar();
    const daOutra = { id: randomUUID(), organization_id: OUTRA_ORG, name: "Banco Exemplo", kind: "bank", opening_balance_cents: 9, currency: "BRL", is_active: true };
    const inativa = { id: randomUUID(), organization_id: ORG, name: "Pix", account_id: null, is_active: false };
    c.tabela("financial_accounts").push(daOutra);
    c.tabela("payment_methods").push(inativa);
    const r = await ok(c, FINANCEIRO, { formas_de_pagamento: [{ nome: "Pix", conta: "Banco Exemplo" }] });
    expect(r).toMatchObject({ recusados: 1 });
    const r2 = await ok(c, FINANCEIRO, { formas_de_pagamento: [{ nome: "Pix" }] });
    expect(r2).toMatchObject({ criados: 1 });
    expect(daOutra.opening_balance_cents).toBe(9);
    expect(inativa.is_active).toBe(false);
    expect(c.tabela("payment_methods").filter((x) => x.organization_id === ORG)).toHaveLength(2);
  });
});

describe("plataforma_ver_catalogo_financeiro", () => {
  it("devolve os ativos em português, com o nome da conta de cada forma; `inativos` traz os outros", async () => {
    const c = await preparar();
    await ok(c, FINANCEIRO, CATALOGO);
    c.tabela("account_plans").push({ id: randomUUID(), organization_id: ORG, name: "Antigo", direction: "out", is_active: false });
    c.tabela("account_plans").push({ id: randomUUID(), organization_id: OUTRA_ORG, name: "De outra", direction: "in", is_active: true });
    const r = await ok(c, VER_FINANCEIRO, {});
    expect((r.contas as Linha[]).map((x) => [x.nome, x.tipo, x.moeda])).toEqual([
      ["Banco Exemplo", "banco", "EUR"],
      ["Caixa da recepção", "caixa", "EUR"],
    ]);
    expect((r.formas_de_pagamento as Linha[]).find((x) => x.nome === "Pix")).toMatchObject({ conta: "Banco Exemplo" });
    expect((r.planos_de_conta as Linha[]).map((x) => [x.nome, x.direcao])).toEqual([
      ["Aluguel", "saida"],
      ["Serviços", "entrada"],
    ]);
    expect(r.aviso).toMatch(/não fecha comanda/);
    const todos = await ok(c, VER_FINANCEIRO, { inativos: true });
    expect((todos.planos_de_conta as Linha[]).map((x) => x.nome)).toEqual(["Aluguel", "Antigo", "Serviços"]);
  });
});

// ---------------------------------------------------------------------------

const DA_EMPRESA = () => ({
  id: randomUUID(),
  organization_id: ORG,
  slug: "empresa_consultoria_mensal",
  version: 1,
  base_slug: null,
  base_version: null,
  nome: "Consultoria mensal",
  descricao: null,
  sections: [
    { id: "summary", title: "Resumo", title_es: null, body: "Consultoria para {{client.company_or_name}}.", body_es: null, required: true, conditional: false },
    { id: "valor", title: "Valor", title_es: null, body: "Investimento: {{investment.total_formatted}}.", body_es: null, required: true, conditional: false },
  ],
  section_order: ["summary", "valor"],
  is_active: true,
});

describe("plataforma_ver_modelos_de_proposta", () => {
  it("lista os modelos prontos e os da empresa; com `modelo`, as seções na ordem", async () => {
    const c = await preparar();
    c.tabela("proposal_templates").push(DA_EMPRESA());
    const r = await ok(c, VER_MODELOS, {});
    const modelos = r.modelos as Array<{ slug: string; origem: string }>;
    expect(modelos.find((m) => m.slug === "landing_page")).toMatchObject({ origem: "plataforma" });
    expect(modelos.find((m) => m.slug === "empresa_consultoria_mensal")).toMatchObject({ origem: "empresa", secoes: 2 });
    const um = await ok(c, VER_MODELOS, { modelo: "consultoria MENSAL" });
    expect(um).toMatchObject({ slug: "empresa_consultoria_mensal", origem: "empresa", versao: 1 });
    expect((um.secoes as Linha[]).map((s) => s.id)).toEqual(["summary", "valor"]);
    const pronto = await ok(c, VER_MODELOS, { modelo: "landing_page" });
    expect(pronto).toMatchObject({ origem: "plataforma" });
    expect((pronto.secoes as Linha[]).length).toBeGreaterThan(0);
  });
});

describe("plataforma_ajustar_modelo_de_proposta (PATCH de settings/proposal-templates/[slug])", () => {
  it("modelo PRONTO sem ajuste: o primeiro ajuste cria a cópia da empresa já com a mudança, e audita como a tela", async () => {
    const c = await preparar();
    const r = await ok(c, AJUSTAR, { modelo: "Landing page", descricao: "Para campanhas de um produto só." });
    expect(r).toMatchObject({ desfecho: "criou", modelo: { slug: "landing_page", origem: "personalizado" }, versao: 1 });
    const [copia] = c.tabela("proposal_templates");
    expect(copia).toMatchObject({ organization_id: ORG, slug: "landing_page", base_slug: "landing_page", descricao: "Para campanhas de um produto só.", is_active: true });
    expect((copia!.sections as Linha[]).length).toBeGreaterThan(0);
    expect(acoes()).toEqual([
      expect.objectContaining({ action: "proposal_template.saved", metadata: { slug: "landing_page", version: 1, acao: "personalizar", via: "mcp_plataforma" } }),
    ]);
    // Reexecução: já estava, sem versão nova.
    vi.mocked(audit).mockClear();
    expect(await ok(c, AJUSTAR, { modelo: "Landing page", descricao: "Para campanhas de um produto só." })).toMatchObject({ desfecho: "ja_estava", versao: 1 });
    expect(c.tabela("proposal_templates")).toHaveLength(1);
    expect(acoes()).toHaveLength(0);
  });

  it("o modelo da empresa: muda só o que veio, sobe a versão, e a seção existente guarda o que não veio", async () => {
    const c = await preparar();
    const linha = DA_EMPRESA();
    c.tabela("proposal_templates").push(linha);
    const r = await ok(c, AJUSTAR, {
      modelo: "empresa_consultoria_mensal",
      secoes: [
        { id: "valor", texto: "Investimento mensal: {{investment.total_formatted}}." },
        { id: "summary" },
        { id: "prazo", titulo: "Prazo", texto: "Contrato de 12 meses.", condicional: true },
      ],
    });
    expect(r).toMatchObject({ desfecho: "atualizou", versao: 2, mudancas: ["secoes", "ordem"] });
    expect(linha.section_order).toEqual(["valor", "summary", "prazo"]);
    const secoes = linha.sections as Linha[];
    expect(secoes.find((s) => s.id === "valor")).toMatchObject({ title: "Valor", body: "Investimento mensal: {{investment.total_formatted}}.", required: true });
    expect(secoes.find((s) => s.id === "summary")).toMatchObject({ title: "Resumo", body: "Consultoria para {{client.company_or_name}}." });
    expect(secoes.find((s) => s.id === "prazo")).toMatchObject({ required: false, conditional: true });
    expect(linha.nome).toBe("Consultoria mensal");
    expect(acoes()[0]).toMatchObject({ action: "proposal_template.saved", resourceId: linha.id, metadata: { slug: "empresa_consultoria_mensal", version: 2, via: "mcp_plataforma" } });
  });

  it("recusas que ensinam, e nada é gravado: seção inválida, modelo que não existe, pedido vazio, Propostas desligadas", async () => {
    const c = await preparar();
    const linha = DA_EMPRESA();
    c.tabela("proposal_templates").push(linha);
    const antes = retrato(c, "proposal_templates");
    expect(await recusa(c, AJUSTAR, { modelo: "Consultoria mensal", secoes: [{ id: "Valor Total", titulo: "V", texto: "{{x" }] })).toMatch(
      /secoes\.0\.id.*\n.*secoes\.0\.body.*plataforma_ver_modelos_de_proposta/s,
    );
    expect(await recusa(c, AJUSTAR, { modelo: "Não existe", nome: "Outro" })).toMatch(/Não achei o modelo «Não existe».*«Consultoria mensal».*plataforma_importar_modelo_de_proposta/s);
    expect(await recusa(c, AJUSTAR, { modelo: "Consultoria mensal" })).toMatch(/`nome`, `descricao`, `secoes`/);
    estado.capacidades = [];
    expect(await recusa(c, AJUSTAR, { modelo: "Consultoria mensal", nome: "Consultoria" })).toMatch(/Propostas estão desligadas/);
    expect(await recusa(c, VER_MODELOS, {})).toMatch(/Propostas estão desligadas/);
    expect(retrato(c, "proposal_templates")).toBe(antes);
    expect(acoes()).toHaveLength(0);
  });

  it("a cópia de OUTRA empresa com o mesmo slug não é lida nem tocada", async () => {
    const c = await preparar();
    const daOutra = { ...DA_EMPRESA(), organization_id: OUTRA_ORG, slug: "landing_page", base_slug: "landing_page", descricao: "da outra" };
    c.tabela("proposal_templates").push(daOutra);
    expect(await ok(c, AJUSTAR, { modelo: "landing_page", nome: "Página de campanha" })).toMatchObject({ desfecho: "criou" });
    expect(daOutra).toMatchObject({ descricao: "da outra", version: 1 });
    expect(c.tabela("proposal_templates").filter((x) => x.organization_id === ORG)).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------

describe("`tirar` na plataforma_garantir_tipos_de_obrigacao (DELETE de obrigacoes/tipos/[id])", () => {
  async function comCatalogo() {
    const c = await preparar();
    await ok(c, TIPOS_DE_OBRIGACAO, {
      tipos: [
        { nome: "Alvará de funcionamento", categoria: "documento", validade_meses: 12 },
        { nome: "Relatório mensal", categoria: "atividade", recorrencia: "mensal" },
      ],
    });
    const alvara = c.tabela("mia_obrigacoes_tipos").find((t) => t.nome === "Alvará de funcionamento")!;
    const item = { id: randomUUID(), organization_id: ORG, tipo_id: alvara.id, nome: "Alvará de funcionamento", validade_meses: 12 };
    c.tabela("mia_obrigacoes").push(item);
    vi.mocked(audit).mockClear();
    return { c, alvara, item };
  }

  it("ARQUIVA o tipo pelo nome (sem acento nem caixa), audita como a rota, e o item que nasceu dele fica como está", async () => {
    const { c, alvara, item } = await comCatalogo();
    const r = await ok(c, TIPOS_DE_OBRIGACAO, { tirar: ["alvara de FUNCIONAMENTO"] });
    expect(r).toMatchObject({ criados: 0, tirados: [{ nome: "Alvará de funcionamento", desfecho: "tirou" }] });
    expect(alvara.arquivado_em).toEqual(expect.any(String));
    expect(item).toMatchObject({ tipo_id: alvara.id, validade_meses: 12 });
    expect(acoes()).toEqual([
      expect.objectContaining({ action: "obrigacao.tipo_arquivado", resourceId: alvara.id, metadata: { nome: "Alvará de funcionamento", via: "mcp_plataforma" } }),
    ]);
    expect(c.tabela("mia_obrigacoes_tipos").find((t) => t.nome === "Relatório mensal")!.arquivado_em ?? null).toBeNull();
  });

  it("⭐ tirar de novo é `ja_estava`, sem escrita; e o mesmo nome pode voltar com `tipos`", async () => {
    const { c, alvara } = await comCatalogo();
    await ok(c, TIPOS_DE_OBRIGACAO, { tirar: ["Alvará de funcionamento"] });
    const quando = alvara.arquivado_em;
    vi.mocked(audit).mockClear();
    expect(await ok(c, TIPOS_DE_OBRIGACAO, { tirar: ["Alvará de funcionamento"] })).toMatchObject({ tirados: [{ desfecho: "ja_estava" }] });
    expect(alvara.arquivado_em).toBe(quando);
    expect(acoes()).toHaveLength(0);
    expect(await ok(c, TIPOS_DE_OBRIGACAO, { tipos: [{ nome: "Alvará de funcionamento", categoria: "documento" }] })).toMatchObject({ criados: 1 });
  });

  it("recusas que ensinam, ANTES de qualquer escrita", async () => {
    const { c } = await comCatalogo();
    const antes = retrato(c, "mia_obrigacoes_tipos");
    expect(
      await recusa(c, TIPOS_DE_OBRIGACAO, { tipos: [{ nome: "CNH", categoria: "documento" }], tirar: ["Licença que não existe"] }),
    ).toMatch(/Não achei o tipo «Licença que não existe».*«Alvará de funcionamento».*plataforma_ver_obrigacoes/s);
    expect(await recusa(c, TIPOS_DE_OBRIGACAO, { tipos: [{ nome: "Relatório mensal", categoria: "atividade" }], tirar: ["Relatório mensal"] })).toMatch(
      /em `tipos` e em `tirar`/,
    );
    expect(await recusa(c, TIPOS_DE_OBRIGACAO, { modelo_do_segmento: "servicos_b2b", tirar: ["Alvará de funcionamento"] })).toMatch(
      /modelo do segmento pedido nesta chamada/,
    );
    expect(retrato(c, "mia_obrigacoes_tipos")).toBe(antes);
    expect(acoes()).toHaveLength(0);
  });

  it("o tipo de um FUNIL só sai com o mesmo `funil`, e o de outra empresa com o mesmo nome não é tocado", async () => {
    const { c } = await comCatalogo();
    const daOutra = { id: randomUUID(), organization_id: OUTRA_ORG, pipeline_id: null, nome: "Relatório mensal", arquivado_em: null, posicao: 0 };
    c.tabela("mia_obrigacoes_tipos").push(daOutra);
    expect(await ok(c, TIPOS_DE_OBRIGACAO, { tirar: ["Relatório mensal"] })).toMatchObject({ tirados: [{ desfecho: "tirou" }] });
    expect(daOutra.arquivado_em).toBeNull();
    const funil = c.tabela("crm_pipelines")[0]!;
    expect(await recusa(c, TIPOS_DE_OBRIGACAO, { funil: String(funil.id), tirar: ["Alvará de funcionamento"] })).toMatch(/neste funil/);
  });
});

// ---------------------------------------------------------------------------

describe("`titulo_da_agenda` na plataforma_garantir_tipos_de_agendamento (PATCH de settings/agenda-apresentacao)", () => {
  it("grava só o título, mantém o resto de `settings` e de `agenda_presentation`, e audita como a rota", async () => {
    const c = await preparar();
    const org = c.tabela("organizations")[0]!;
    org.settings = { proposals: { enabled: true }, agenda_presentation: { outra: 1 } };
    const r = await ok(c, TIPOS_DE_AGENDAMENTO, { titulo_da_agenda: "  Consultas  " });
    expect(r).toMatchObject({ tipos: [], titulo_da_agenda: { desfecho: "atualizou", titulo: "Consultas", na_tela: "Consultas" } });
    expect(org.settings).toEqual({ proposals: { enabled: true }, agenda_presentation: { outra: 1, title: "Consultas" } });
    expect(acoes()).toEqual([
      expect.objectContaining({ action: "settings.agenda_presentation_updated", resourceId: ORG, metadata: { custom_title: true, via: "mcp_plataforma" } }),
    ]);
    const lido = await ok(c, "plataforma_ver_configuracao", { secoes: ["agenda"] });
    expect((lido.agenda as Linha).titulo_da_agenda).toBe("Consultas");
  });

  it("⭐ o mesmo título de novo é `ja_estava` sem escrita; null volta a «Agendamentos»", async () => {
    const c = await preparar();
    await ok(c, TIPOS_DE_AGENDAMENTO, { titulo_da_agenda: "Aulas" });
    const antes = retrato(c, "organizations");
    vi.mocked(audit).mockClear();
    expect(await ok(c, TIPOS_DE_AGENDAMENTO, { titulo_da_agenda: "Aulas" })).toMatchObject({ titulo_da_agenda: { desfecho: "ja_estava" } });
    expect(retrato(c, "organizations")).toBe(antes);
    expect(acoes()).toHaveLength(0);
    expect(await ok(c, TIPOS_DE_AGENDAMENTO, { titulo_da_agenda: null })).toMatchObject({ titulo_da_agenda: { titulo: null, na_tela: "Agendamentos" } });
    expect(acoes()[0]!.metadata).toEqual({ custom_title: false, via: "mcp_plataforma" });
  });

  it("recusas: sem `tipos` nem título, título longo e a apresentação gravada em outro formato; a resposta sem título é a de sempre", async () => {
    const c = await preparar();
    expect(await recusa(c, TIPOS_DE_AGENDAMENTO, {})).toMatch(/`tipos`.*`titulo_da_agenda`/);
    expect(await recusa(c, TIPOS_DE_AGENDAMENTO, { titulo_da_agenda: "x".repeat(81) })).toMatch(/até 80 caracteres/);
    const org = c.tabela("organizations")[0]!;
    org.settings = { agenda_presentation: "quebrado" };
    expect(await recusa(c, TIPOS_DE_AGENDAMENTO, { titulo_da_agenda: "Consultas" })).toMatch(/Configurações › Agenda/);
    expect(org.settings).toEqual({ agenda_presentation: "quebrado" });
    const semTitulo = await ok(c, TIPOS_DE_AGENDAMENTO, { tipos: [{ nome: "Avaliação", categoria: "consulta", duracao_minutos: 30, local: "in_person" }] });
    expect(semTitulo).not.toHaveProperty("titulo_da_agenda");
  });
});

// ---------------------------------------------------------------------------

describe("a empresa de demonstração", () => {
  it("monta tudo normalmente: nada aqui sai para fora da empresa", async () => {
    const c = await preparar({ demonstracao: true });
    expect(await ok(c, FINANCEIRO, { contas: [{ nome: "Caixa" }] })).toMatchObject({ criados: 1 });
    expect(await ok(c, AJUSTAR, { modelo: "Landing page", nome: "Página de campanha" })).toMatchObject({ desfecho: "criou" });
    expect(await ok(c, TIPOS_DE_AGENDAMENTO, { titulo_da_agenda: "Consultas" })).toMatchObject({ titulo_da_agenda: { desfecho: "atualizou" } });
    await ok(c, TIPOS_DE_OBRIGACAO, { tipos: [{ nome: "CNH", categoria: "documento" }] });
    expect(await ok(c, TIPOS_DE_OBRIGACAO, { tirar: ["CNH"] })).toMatchObject({ tirados: [{ desfecho: "tirou" }] });
  });
});

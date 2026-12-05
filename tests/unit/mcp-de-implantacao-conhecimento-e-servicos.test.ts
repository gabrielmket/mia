/**
 * FORK MIA (MIA-536) — CONHECIMENTO E SERVIÇOS PELO MCP DE PLATAFORMA.
 *
 * Três ferramentas novas e uma que cresceu, cobrindo cinco rotas que a catraca
 * (`lib/mcp-plataforma/cobertura-das-rotas.ts`) marcava como lacuna:
 *
 *  - `plataforma_garantir_conhecimento` troca o texto de um documento colado no
 *    MESMO material (`PUT /api/v1/ai/knowledge/sources/[id]/texto`);
 *  - `plataforma_reindexar_conhecimento`: um material ou todos
 *    (`POST .../sources/[id]/reindex` e `POST .../reindex-all`);
 *  - `plataforma_garantir_servicos` e `plataforma_ver_servicos`: o catálogo de
 *    serviços (`POST /api/v1/servicos` e `PATCH /api/v1/servicos/[id]`).
 *
 * O que se mede é o BANCO (e o armazenamento): o que foi gravado em qual linha,
 * que a reexecução não escreve, a recusa que ensina, o filtro por organização,
 * a empresa de demonstração e a trilha da tela. A função do banco
 * `fn_catalogo_servicos_salvar` é a de mentira daqui, com o efeito que a de
 * verdade tem (código único, família, revisão).
 *
 * Nenhum dado daqui é de cliente real: a Clínica Exemplo e os serviços são
 * inventados.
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
import type { Linha, RpcDeMentira } from "@/tests/helpers/banco-em-memoria";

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
const { FERRAMENTA_POR_NOME } = await import("@/lib/mcp-plataforma/ferramentas");
const { audit } = await import("@/lib/audit");
const { temChaveDeEmbedding } = await import("@/lib/ai/embeddings/chave");

const CONHECIMENTO = "plataforma_garantir_conhecimento";
const REINDEXAR = "plataforma_reindexar_conhecimento";
const SERVICOS = "plataforma_garantir_servicos";
const VER_SERVICOS = "plataforma_ver_servicos";

/** `fn_catalogo_servicos_salvar` com o efeito da de verdade: código único, família, revisão. */
let relogio = 0;
const salvarServicoDeMentira: RpcDeMentira = (args, db) => {
  const org = args.p_org as string;
  const item = (args.p_item ?? {}) as Linha;
  const det = (args.p_detalhe ?? {}) as Linha;
  const produtos = (db.catalog_products ??= []);
  const detalhes = (db.catalog_service_details ??= []);
  if (args.p_id === null) {
    const repetido = produtos.some(
      (p) => p.organization_id === org && String(p.codigo).toLowerCase() === String(item.codigo).toLowerCase(),
    );
    if (repetido) return { data: null, error: { code: "23505", message: "duplicate key catalog_products_codigo" } };
    const pai = (det.pai_product_id as string | undefined) ?? null;
    if (pai) {
      const doPai = detalhes.find((d) => d.product_id === pai && d.organization_id === org);
      if (!doPai || doPai.pai_product_id !== null) return { data: null, error: { code: "P0002", message: "principal" } };
    }
    const id = randomUUID();
    produtos.push({ id, organization_id: org, codigo: item.codigo, nome: item.nome, descricao: item.descricao ?? null, preco_cents: item.preco_cents, moeda: item.moeda, ativo: true, fotos: null });
    detalhes.push({
      product_id: id,
      organization_id: org,
      pai_product_id: pai,
      tipo: det.tipo ?? null,
      unidade: det.unidade ?? null,
      prazo_dias_uteis: det.prazo_dias_uteis ?? null,
      sinal_tipo: det.sinal_tipo ?? null,
      sinal_percentual: det.sinal_percentual ?? null,
      sinal_cents: det.sinal_cents ?? null,
      instrucoes_ia: det.instrucoes_ia ?? null,
      ia_oferece: det.ia_oferece ?? true,
      revision: 1,
      created_at: new Date(Date.UTC(2026, 0, 1) + (relogio += 1000)).toISOString(),
    });
    return { data: { product_id: id, principal_id: pai ?? id, revision: 1 }, error: null };
  }
  const d = detalhes.find((x) => x.product_id === args.p_id && x.organization_id === org);
  if (!d) return { data: null, error: { code: "P0002", message: "nao encontrado" } };
  if (args.p_expected_revision !== null && args.p_expected_revision !== d.revision) {
    return { data: null, error: { code: "PT409", message: "revisao", details: String(d.revision) } as never };
  }
  const p = produtos.find((x) => x.id === args.p_id && x.organization_id === org)!;
  Object.assign(p, item);
  Object.assign(d, det);
  d.revision = (d.revision as number) + 1;
  return { data: { product_id: d.product_id, principal_id: d.pai_product_id ?? d.product_id, revision: d.revision }, error: null };
};

interface Preparo extends OpcoesDoCenario {
  moduloDeServicos?: boolean;
}

async function preparar(opcoes: Preparo = {}, operacoes: string[] = TODAS_AS_OPERACOES) {
  const cenario = cenarioDaImplantacao(opcoes);
  const org = cenario.banco.tabela("organizations")[0]!;
  org.currency = "EUR";
  if (opcoes.moduloDeServicos !== false) {
    cenario.banco.tabela("modulos_instalados").push({ modulo: "catalogo_servicos", estado: "ativo" });
  }
  // O armazenamento grava o que recebe, para o teste ler o arquivo regravado.
  const arquivos = new Map<string, { texto: string; upsert: boolean }>();
  const envios: string[] = [];
  const cliente = cenario.cliente as unknown as Record<string, unknown> & { rpc: (n: string, a: unknown) => Promise<unknown> };
  cliente.storage = {
    from: () => ({
      upload: async (caminho: string, corpo: Buffer, o?: { upsert?: boolean }) => {
        envios.push(caminho);
        arquivos.set(caminho, { texto: corpo.toString("utf8"), upsert: o?.upsert === true });
        return { data: { path: caminho }, error: null };
      },
    }),
  };
  const rpcOriginal = cliente.rpc;
  cliente.rpc = async (nome: string, args: unknown) => {
    if (nome !== "fn_catalogo_servicos_salvar") return rpcOriginal(nome, args);
    cenario.banco.chamadasRpc.push({ nome, args });
    return salvarServicoDeMentira((args ?? {}) as Record<string, unknown>, cenario.banco.db);
  };
  estado.cliente = cliente;
  const mcp = await clienteMcp(criarServidorDePlataforma as never, operacoes);
  const tabela = (nome: string) => cenario.banco.tabela(nome) as Linha[];
  const rpcs = (nome: string) => cenario.banco.chamadasRpc.filter((c) => c.nome === nome).map((c) => c.args as Record<string, unknown>);
  return { ...cenario, mcp, tabela, rpcs, arquivos, envios };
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

const acoes = () => vi.mocked(audit).mock.calls.map((x) => x[0] as { action: string; resourceId?: string; metadata?: Record<string, unknown> });
const eventos = (c: Cenario) => c.rpcs("emit_event").filter((a) => a.p_event_type === "knowledge_source.updated");

/** Um material como a tela o grava (sem a impressão digital do MCP). */
function material(c: Cenario, campos: Partial<Linha> & { name: string }): Linha {
  const linha: Linha = {
    id: randomUUID(),
    organization_id: ORG,
    agent_id: null,
    source_type: "documento",
    status: "ready",
    is_active: true,
    last_index_status: "success",
    last_index_error: null,
    source_metadata: null,
    ...campos,
  };
  c.tabela("ai_knowledge_sources").push(linha);
  return linha;
}

beforeEach(() => {
  vi.mocked(audit).mockClear();
  vi.mocked(temChaveDeEmbedding).mockClear();
});

describe("as ferramentas", () => {
  it("as duas de escrita pedem `implantar_configuracao`; a de ver só lê", () => {
    expect(FERRAMENTA_POR_NOME.get(REINDEXAR)?.operacao).toBe("implantar_configuracao");
    expect(FERRAMENTA_POR_NOME.get(SERVICOS)?.operacao).toBe("implantar_configuracao");
    expect(FERRAMENTA_POR_NOME.get(VER_SERVICOS)?.operacao).toBeNull();
  });

  it("a de reindexar diz que gasta IA da empresa e que não há teto por chamada", () => {
    const d = FERRAMENTA_POR_NOME.get(REINDEXAR)!.description;
    expect(d).toMatch(/GASTA IA DA EMPRESA/);
    expect(d).toMatch(/Não há teto nem trava/);
  });

  it("token sem `implantar_configuracao` é recusado antes de tocar no banco", async () => {
    const c = await preparar({}, ["colocar_no_ar"]);
    const doc = material(c, { name: "Política de troca" });
    expect(await recusa(c, REINDEXAR, { material: "Política de troca" })).toMatch(/implantar_configuracao/);
    expect(await recusa(c, SERVICOS, { servicos: [{ codigo: "X", nome: "Xis", preco_cents: 100, tipo: "projeto", unidade: "hora" }] })).toMatch(/implantar_configuracao/);
    expect(eventos(c)).toHaveLength(0);
    expect(doc.last_index_error).toBeNull();
    expect(c.tabela("catalog_products")).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------

describe("trocar o texto de um documento (PUT .../sources/[id]/texto)", () => {
  const DOC = { nome: "Política de cancelamento", tipo: "documento", texto: "Cancelamentos com 24 horas de antecedência." };

  it("outro texto REGRAVA o mesmo arquivo, guarda a impressão, pede a indexação e audita como a tela", async () => {
    const c = await preparar();
    const criado = (await ok(c, CONHECIMENTO, DOC)).material as Linha;
    const fonte = c.tabela("ai_knowledge_sources")[0]!;
    const caminho = (fonte.source_metadata as Linha).blob_path as string;
    vi.mocked(audit).mockClear();

    const r = await ok(c, CONHECIMENTO, { ...DOC, texto: "Cancelamentos com 48 horas de antecedência." });
    expect(r.material).toMatchObject({ id: criado.id, desfecho: "atualizou" });
    expect(c.tabela("ai_knowledge_sources")).toHaveLength(1);
    // O MESMO arquivo, por cima.
    expect(c.arquivos.get(caminho)).toEqual({ texto: "Cancelamentos com 48 horas de antecedência.", upsert: true });
    // O resto do metadado fica (é o que o indexador lê).
    expect(fonte.source_metadata).toMatchObject({ blob_path: caminho, origem: "texto_colado", ext: "md" });
    expect(eventos(c).at(-1)).toMatchObject({ p_entity_id: criado.id, p_organization_id: ORG });
    const trilha = acoes().find((a) => a.action === "ai.knowledge_source_updated");
    expect(trilha).toMatchObject({ resourceId: criado.id, metadata: { campos: ["texto"] } });
    // Nunca o texto na trilha.
    expect(JSON.stringify(trilha)).not.toContain("48 horas");
  });

  it("REEXECUÇÃO com o texto novo é `ja_estava`: não regrava nem reindexa", async () => {
    const c = await preparar();
    await ok(c, CONHECIMENTO, DOC);
    await ok(c, CONHECIMENTO, { ...DOC, texto: "Texto novo." });
    const envios = c.envios.length;
    const pedidos = eventos(c).length;
    expect((await ok(c, CONHECIMENTO, { ...DOC, texto: "Texto novo." })).material).toMatchObject({ desfecho: "ja_estava" });
    expect(c.envios).toHaveLength(envios);
    expect(eventos(c)).toHaveLength(pedidos);
  });

  it("documento colado PELA TELA (sem impressão do MCP) também tem o texto trocado; depois, igual é `ja_estava`", async () => {
    const c = await preparar();
    const caminho = `${ORG}/${randomUUID()}.md`;
    const doc = material(c, { name: "Regulamento", source_metadata: { origem: "texto_colado", ext: "md", blob_path: caminho } });
    const r = await ok(c, CONHECIMENTO, { nome: "regulamento", tipo: "documento", texto: "Regulamento revisado." });
    expect(r.material).toMatchObject({ id: doc.id, desfecho: "atualizou" });
    expect(c.arquivos.get(caminho)?.texto).toBe("Regulamento revisado.");
    expect((await ok(c, CONHECIMENTO, { nome: "Regulamento", tipo: "documento", texto: "Regulamento revisado." })).material).toMatchObject({ desfecho: "ja_estava" });
  });

  it("ARQUIVO enviado (PDF) é recusado com a saída, e nada é gravado", async () => {
    const c = await preparar();
    material(c, { name: "Tabela de preços", source_metadata: { origem: "upload", ext: "pdf", blob_path: `${ORG}/${randomUUID()}.pdf` } });
    const texto = await recusa(c, CONHECIMENTO, { nome: "Tabela de preços", tipo: "documento", texto: "Outra coisa." });
    expect(texto).toMatch(/ARQUIVO enviado/);
    expect(texto).toMatch(/IA › Conhecimento/);
    expect(c.envios).toHaveLength(0);
    expect(eventos(c)).toHaveLength(0);
  });

  it("arquivo fora da pasta da organização é recusado (a regra da rota)", async () => {
    const c = await preparar();
    material(c, { name: "Política", source_metadata: { origem: "texto_colado", ext: "md", blob_path: `${OUTRA_ORG}/${randomUUID()}.md` } });
    expect(await recusa(c, CONHECIMENTO, { nome: "Política", tipo: "documento", texto: "Outra." })).toMatch(/ARQUIVO enviado/);
    expect(c.envios).toHaveLength(0);
  });

  it("material arquivado é recusado: o indexador não o leria", async () => {
    const c = await preparar();
    material(c, { name: "Antigo", status: "archived", source_metadata: { origem: "texto_colado", ext: "md", blob_path: `${ORG}/${randomUUID()}.md` } });
    expect(await recusa(c, CONHECIMENTO, { nome: "Antigo", tipo: "documento", texto: "Novo." })).toMatch(/arquivado/);
    expect(c.envios).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------

describe("plataforma_reindexar_conhecimento", () => {
  it("UM material, pelo nome sem maiúscula nem acento: limpa o erro, pede a indexação e audita", async () => {
    const c = await preparar();
    const doc = material(c, { name: "Política de Troca", last_index_status: "failed", last_index_error: "falhou" });
    const r = await ok(c, REINDEXAR, { material: "politica de troca" });
    expect(r).toMatchObject({ pedido: "material", material: { id: doc.id, nome: "Política de Troca" }, na_fila: 1, indexacao_habilitada: true });
    expect(doc.last_index_error).toBeNull();
    expect(eventos(c)).toEqual([
      expect.objectContaining({ p_entity_id: doc.id, p_organization_id: ORG, p_payload: expect.objectContaining({ triggered_by: "manual_reindex" }) }),
    ]);
    expect(acoes().map((a) => a.action)).toContain("ai.knowledge_source_reindexed");
  });

  it("pelo id também; e REEXECUTAR só põe na fila de novo (nada é apagado nem duplicado)", async () => {
    const c = await preparar();
    const doc = material(c, { name: "FAQ", source_type: "faq" });
    await ok(c, REINDEXAR, { material: doc.id });
    await ok(c, REINDEXAR, { material: doc.id });
    expect(eventos(c)).toHaveLength(2);
    expect(c.tabela("ai_knowledge_sources")).toHaveLength(1);
  });

  it("TODOS: os que não estão prontos primeiro, sem os arquivados e sem os de outra empresa", async () => {
    const c = await preparar();
    const pronto = material(c, { name: "Pronto", last_index_status: "success" });
    const falhou = material(c, { name: "Falhou", last_index_status: "failed", last_index_error: "x" });
    material(c, { name: "Arquivado", status: "archived" });
    const deFora = material(c, { name: "De fora", organization_id: OUTRA_ORG, last_index_error: "fica" });
    const r = await ok(c, REINDEXAR, { todos: true });
    expect(r).toMatchObject({ pedido: "todos", total: 2, na_fila: 2, ainda_nao_prontos: 1, ja_prontos: 1 });
    expect(eventos(c).map((e) => e.p_entity_id)).toEqual([falhou.id, pronto.id]);
    expect(eventos(c).every((e) => e.p_organization_id === ORG)).toBe(true);
    expect(falhou.last_index_error).toBeNull();
    expect(deFora.last_index_error).toBe("fica");
    expect(acoes().find((a) => a.action === "ai.knowledge_reindex_all")?.metadata).toMatchObject({ total: 2, emitidos: 2 });
  });

  it("TODOS numa empresa sem material: nada na fila, o aviso diz o caminho, e não audita", async () => {
    const c = await preparar();
    const r = await ok(c, REINDEXAR, { todos: true });
    expect(r).toMatchObject({ na_fila: 0, total: 0 });
    expect((r.avisos as string[]).join(" ")).toMatch(/plataforma_garantir_conhecimento/);
    expect(acoes().map((a) => a.action)).not.toContain("ai.knowledge_reindex_all");
  });

  it("sem chave para indexar: o pedido entra, e a resposta avisa", async () => {
    const c = await preparar();
    material(c, { name: "FAQ" });
    vi.mocked(temChaveDeEmbedding).mockResolvedValueOnce(false);
    const r = await ok(c, REINDEXAR, { material: "FAQ" });
    expect(r.indexacao_habilitada).toBe(false);
    expect((r.avisos as string[]).join(" ")).toMatch(/sem chave/);
  });

  it("recusas que ensinam: nem um nem outro, os dois, nome que não existe (lista os que existem) e arquivado", async () => {
    const c = await preparar();
    material(c, { name: "Perguntas frequentes" });
    material(c, { name: "Velho", status: "archived" });
    expect(await recusa(c, REINDEXAR, {})).toMatch(/`material`.*`todos: true`/);
    expect(await recusa(c, REINDEXAR, { material: "Perguntas frequentes", todos: true })).toMatch(/não os dois/);
    const naoAchou = await recusa(c, REINDEXAR, { material: "Catálogo" });
    expect(naoAchou).toMatch(/«Perguntas frequentes»/);
    expect(naoAchou).not.toMatch(/«Velho»/);
    expect(await recusa(c, REINDEXAR, { material: "Velho" })).toMatch(/arquivado/);
    expect(eventos(c)).toHaveLength(0);
  });

  it("o checklist aponta a ferramenta quando há material com erro de indexação", async () => {
    const c = await preparar();
    material(c, { name: "Tabela", last_index_status: "failed", chunks_count: 0 });
    const r = await ok(c, "plataforma_ver_implantacao", {});
    const areas = Object.fromEntries((r.areas as Array<{ area: string }>).map((a) => [a.area, a as Linha]));
    expect(JSON.stringify(areas.conhecimento!.falta)).toContain("plataforma_reindexar_conhecimento");
  });

  it("material de OUTRA empresa com o mesmo nome não é achado", async () => {
    const c = await preparar();
    material(c, { name: "Só lá", organization_id: OUTRA_ORG });
    expect(await recusa(c, REINDEXAR, { material: "Só lá" })).toMatch(/não tem material/);
    expect(eventos(c)).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------

const PRINCIPAL = {
  codigo: "SITE-INST",
  nome: "Site institucional",
  descricao: "Site de até 5 páginas.",
  preco_cents: 450000,
  tipo: "projeto",
  unidade: "valor_fechado",
  prazo_dias_uteis: 20,
  sinal: { tipo: "percentual", valor: 30 },
};
const VARIACAO = { codigo: "SITE-INST-10", nome: "Site institucional (até 10 páginas)", preco: "R$ 6.500,00", variacao_de: "SITE-INST" };

describe("plataforma_garantir_servicos", () => {
  it("cria o principal e a variação na mesma lista, com a moeda da empresa, e audita como a tela", async () => {
    const c = await preparar();
    const r = await ok(c, SERVICOS, { servicos: [PRINCIPAL, VARIACAO] });
    expect(r).toMatchObject({ total: 2, criados: 2, recusados: 0 });
    const produtos = c.tabela("catalog_products");
    const principal = produtos.find((p) => p.codigo === "SITE-INST")!;
    const variacao = produtos.find((p) => p.codigo === "SITE-INST-10")!;
    expect(principal).toMatchObject({ organization_id: ORG, preco_cents: 450000, moeda: "EUR" });
    expect(variacao).toMatchObject({ organization_id: ORG, preco_cents: 650000, moeda: "EUR" });
    const detalhes = c.tabela("catalog_service_details");
    expect(detalhes.find((d) => d.product_id === principal.id)).toMatchObject({
      pai_product_id: null,
      tipo: "projeto",
      unidade: "valor_fechado",
      prazo_dias_uteis: 20,
      sinal_tipo: "percentual",
      sinal_percentual: 30,
    });
    expect(detalhes.find((d) => d.product_id === variacao.id)).toMatchObject({ pai_product_id: principal.id, tipo: null });
    expect(acoes().map((a) => a.action)).toEqual(expect.arrayContaining(["catalog_service.created", "catalog_service.variation_created"]));
  });

  it("REEXECUÇÃO igual: tudo `ja_estava`, nenhuma escrita", async () => {
    const c = await preparar();
    await ok(c, SERVICOS, { servicos: [PRINCIPAL, VARIACAO] });
    const escritas = c.rpcs("fn_catalogo_servicos_salvar").length;
    const r = await ok(c, SERVICOS, { servicos: [PRINCIPAL, VARIACAO] });
    expect(r).toMatchObject({ ja_estavam: 2, criados: 0, atualizados: 0 });
    expect(c.rpcs("fn_catalogo_servicos_salvar")).toHaveLength(escritas);
    expect(c.tabela("catalog_products")).toHaveLength(2);
  });

  it("ATUALIZA só o que veio e mudou, com a revisão lida na hora; o resto fica", async () => {
    const c = await preparar();
    await ok(c, SERVICOS, { servicos: [PRINCIPAL] });
    const r = await ok(c, SERVICOS, { servicos: [{ codigo: "SITE-INST", nome: "Site institucional", preco_cents: 480000, sinal: { tipo: "fixo", valor: 100000 } }] });
    expect((r.itens as Linha[])[0]).toMatchObject({ desfecho: "atualizou", mudancas: ["preço", "sinal"] });
    const produto = c.tabela("catalog_products")[0]!;
    expect(produto).toMatchObject({ preco_cents: 480000, descricao: "Site de até 5 páginas." });
    expect(c.tabela("catalog_service_details")[0]).toMatchObject({ sinal_tipo: "fixo", sinal_cents: 100000, sinal_percentual: null, prazo_dias_uteis: 20, revision: 2 });
    expect(c.rpcs("fn_catalogo_servicos_salvar").at(-1)).toMatchObject({ p_expected_revision: 1 });
    expect(acoes().map((a) => a.action)).toContain("catalog_service.updated");
  });

  it("recusa que ensina, item a item, sem derrubar os outros", async () => {
    const c = await preparar();
    const r = await ok(c, SERVICOS, {
      servicos: [
        { codigo: "CONSULTA", nome: "Consulta", preco_cents: 20000, tipo: "hora_marcada", unidade: "mes" },
        { codigo: "SEM-PRECO", nome: "Sem preço", tipo: "projeto", unidade: "hora" },
        PRINCIPAL,
        { ...VARIACAO, tipo: "projeto" },
        { codigo: "ORFA", nome: "Variação órfã", preco_cents: 100, variacao_de: "NAO-EXISTE" },
        { codigo: "PLANO", nome: "Plano mensal", preco_cents: 30000, tipo: "recorrente", unidade: "mes", prazo_dias_uteis: 10 },
      ],
    });
    const itens = r.itens as Array<{ desfecho: string; motivo?: string }>;
    expect(itens.map((i) => i.desfecho)).toEqual(["recusado", "recusado", "criou", "recusado", "recusado", "recusado"]);
    expect(itens[0]!.motivo).toMatch(/hora_marcada se cobra por sessao ou hora/);
    expect(itens[1]!.motivo).toMatch(/falta o preço/);
    expect(itens[3]!.motivo).toMatch(/herda o `tipo`/);
    expect(itens[4]!.motivo).toMatch(/não é um serviço principal/);
    expect(itens[5]!.motivo).toMatch(/só vale para serviço do tipo projeto/);
    expect(c.tabela("catalog_products").map((p) => p.codigo)).toEqual(["SITE-INST"]);
  });

  it("código de PRODUTO de prateleira é recusado (não vira serviço), e a caixa diferente também", async () => {
    const c = await preparar();
    c.tabela("catalog_products").push({ id: randomUUID(), organization_id: ORG, codigo: "AVALIACAO", nome: "Avaliação", descricao: null, preco_cents: 8000, moeda: "EUR", ativo: true });
    await ok(c, SERVICOS, { servicos: [PRINCIPAL] });
    const r = await ok(c, SERVICOS, {
      servicos: [
        { codigo: "AVALIACAO", nome: "Avaliação", preco_cents: 8000, tipo: "hora_marcada", unidade: "sessao" },
        { codigo: "site-inst", nome: "Site", preco_cents: 1 },
      ],
    });
    const itens = r.itens as Array<{ desfecho: string; motivo?: string }>;
    expect(itens[0]).toMatchObject({ desfecho: "recusado" });
    expect(itens[0]!.motivo).toMatch(/é um PRODUTO do catálogo/);
    expect(itens[1]!.motivo).toMatch(/Maiúsculas e minúsculas não mudam o código/);
    expect(c.tabela("catalog_service_details")).toHaveLength(1);
  });

  it("o mesmo código em OUTRA empresa não atrapalha: o filtro é por organização", async () => {
    const c = await preparar();
    c.tabela("catalog_products").push({ id: randomUUID(), organization_id: OUTRA_ORG, codigo: "SITE-INST", nome: "De outra", descricao: null, preco_cents: 1, moeda: "BRL", ativo: true });
    expect(await ok(c, SERVICOS, { servicos: [PRINCIPAL] })).toMatchObject({ criados: 1 });
    expect(c.tabela("catalog_products").find((p) => p.organization_id === OUTRA_ORG)).toMatchObject({ nome: "De outra", preco_cents: 1 });
  });

  it("com o módulo da instalação desligado: recusa com o caminho, e nada é gravado (a ver também recusa)", async () => {
    const c = await preparar({ moduloDeServicos: false });
    const texto = await recusa(c, SERVICOS, { servicos: [PRINCIPAL] });
    expect(texto).toMatch(/catalogo_servicos/);
    expect(texto).toMatch(/plataforma_garantir_produtos/);
    expect(await recusa(c, VER_SERVICOS, {})).toMatch(/catalogo_servicos/);
    expect(c.tabela("catalog_products")).toHaveLength(0);
  });
});

describe("plataforma_ver_servicos", () => {
  it("devolve cada principal com as variações, o «a partir de» e o sinal calculado", async () => {
    const c = await preparar();
    await ok(c, SERVICOS, { servicos: [PRINCIPAL, VARIACAO] });
    const r = await ok(c, VER_SERVICOS, {});
    expect(r).toMatchObject({ pagina: 1, tem_mais: false });
    const [servico] = r.servicos as Linha[];
    expect(servico).toMatchObject({
      codigo: "SITE-INST",
      tipo: "projeto",
      unidade: "valor_fechado",
      preco_a_partir_cents: 450000,
      sinal: { tipo: "percentual", valor: 30, cents: 135000 },
      revision: 1,
    });
    expect((servico!.variacoes as Linha[]).map((v) => v.codigo)).toEqual(["SITE-INST-10"]);
  });
});

// ---------------------------------------------------------------------------

describe("a empresa de demonstração", () => {
  it("monta conhecimento e serviços normalmente: nada aqui sai para fora da empresa", async () => {
    const c = await preparar({ demonstracao: true });
    material(c, { name: "FAQ" });
    expect(await ok(c, REINDEXAR, { todos: true })).toMatchObject({ na_fila: 1 });
    expect(await ok(c, SERVICOS, { servicos: [PRINCIPAL] })).toMatchObject({ criados: 1 });
    expect(await ok(c, CONHECIMENTO, { nome: "Política", tipo: "documento", texto: "Texto." })).toMatchObject({ material: { desfecho: "criou" } });
  });
});

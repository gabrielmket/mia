/**
 * FORK MIA (MIA-552) — O BROADCAST OFICIAL EM RASCUNHO E A APRESENTAÇÃO DO
 * PRODUTO PELA IA, PELO MCP DE PLATAFORMA.
 *
 * Três rotas que a catraca (`lib/mcp-plataforma/cobertura-das-rotas.ts`)
 * marcava como lacuna:
 *
 *  - `broadcasts` (POST) e `broadcasts/[id]` (PATCH, DELETE): o rascunho, pela
 *    plataforma_garantir_broadcasts_oficiais; a leitura (o GET) é a seção
 *    `broadcasts` de plataforma_ver_configuracao;
 *  - `products/[id]/ai-presentation` (PATCH): o campo `apresentacao` do item de
 *    plataforma_garantir_produtos; a leitura é `com_apresentacao` de
 *    plataforma_ver_catalogo.
 *
 * O que se mede é o BANCO: o que foi gravado em qual linha, que a reexecução
 * não escreve, a recusa que ensina, o filtro por organização, a porta do
 * módulo `disparador`, a capacidade da apresentação, a empresa de
 * demonstração e a trilha da tela. E o que NÃO existe: disparar, agendar, a
 * mídia do disparo e o áudio da apresentação.
 *
 * Nenhum dado daqui é de cliente real: a Academia Alfa, Ana Exemplo, Bruno
 * Teste, a Lista de Outubro e os telefones +55 31 90000000x são os fictícios
 * do time.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { beforeEach, describe, expect, it, vi } from "vitest";

import { FRASE_DA_DEMONSTRACAO } from "@/lib/demonstracao/trava";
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

const estado = vi.hoisted(() => ({
  cliente: null as unknown,
  filtros: [] as Array<{ org: string; filtro: Record<string, unknown> }>,
  acimaDoTeto: false,
}));

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => estado.cliente }));
vi.mock("@/lib/audit", () => ({
  audit: vi.fn(async () => undefined),
  auditForOrganizations: vi.fn(async () => undefined),
  isServiceRoleConfigured: () => true,
  hashEmail: (e: string) => e,
}));
// A conta de QUEM ENTRA (etiqueta sem caixa, etapa, funil, paginação, teto) é de
// `quemEntraNaLista`, coberta em `lib/broadcast/quem-entra-na-lista.test.ts`. Aqui
// se mede o que a ferramenta PEDE (a organização e o filtro em ids) e o que ela
// faz com a lista: o dublê devolve os contatos da organização pedida com a etiqueta.
vi.mock("@/lib/broadcast/quem-entra-na-lista", () => ({
  quemEntraNaLista: vi.fn(async (db: { from: (t: string) => PromiseLike<{ data: Linha[] }> & Record<string, unknown> }, org: string, filtro: { tags: string[] }) => {
    estado.filtros.push({ org, filtro: filtro as unknown as Record<string, unknown> });
    if (estado.acimaDoTeto) {
      return { ok: false, erro: "A lista passa de 50.000 contatos, o máximo de um disparo.", acimaDoTeto: true };
    }
    const { data } = await (db.from("contacts") as unknown as { eq: (c: string, v: string) => PromiseLike<{ data: Linha[] }> }).eq("organization_id", org);
    const tags = filtro.tags.map((t) => t.toLowerCase());
    const contatos = (data ?? []).filter(
      (c) => tags.length === 0 || ((c.tags as string[] | undefined) ?? []).some((t) => tags.includes(t.toLowerCase())),
    );
    return { ok: true, contatos };
  }),
}));

const { criarServidorDePlataforma } = await import("@/lib/mcp-plataforma/servidor");
const { FERRAMENTA_POR_NOME, FERRAMENTAS } = await import("@/lib/mcp-plataforma/ferramentas");
const { audit } = await import("@/lib/audit");

const GARANTIR = "plataforma_garantir_broadcasts_oficiais";
const VER_CONFIG = "plataforma_ver_configuracao";
const PRODUTOS = "plataforma_garantir_produtos";
const CATALOGO = "plataforma_ver_catalogo";

const LISTA = "Lista de Outubro";

interface Opcoes extends OpcoesDoCenario {
  semModulo?: boolean;
  apresentacaoLigada?: boolean;
}

async function preparar(opcoes: Opcoes = {}, operacoes: string[] = TODAS_AS_OPERACOES) {
  const cenario = cenarioDaImplantacao(opcoes);
  const tabela = (nome: string) => cenario.banco.tabela(nome) as Linha[];
  if (!opcoes.semModulo) {
    tabela("mia_modulos_contratados").push({ id: "m1", organization_id: ORG, modulo: "disparador", revoked_at: null });
  }
  if (opcoes.apresentacaoLigada) {
    tabela("organizations")[0]!.settings = { catalogo: { apresentacao: true } };
  }
  tabela("contacts").push(
    { id: "c-ana", organization_id: ORG, phone_number: "+5531900000001", name: "Ana Exemplo", tags: ["lista de outubro"] },
    { id: "c-bruno", organization_id: ORG, phone_number: "+5531900000002", display_name: "Bruno Teste", tags: ["lista de outubro", "vip"] },
    { id: "c-sem-fone", organization_id: ORG, phone_number: null, name: "Sem Telefone", tags: ["lista de outubro"] },
    { id: "c-pessoal", organization_id: ORG, phone_number: "+5531900000003", name: "Pessoal", is_personal: true, tags: ["lista de outubro"] },
    {
      id: "c-saiu",
      organization_id: ORG,
      phone_number: "+5531900000004",
      name: "Pediu para sair",
      consent: { marketing: { declined_at: "2026-11-01T00:00:00Z" } },
      tags: ["lista de outubro"],
    },
    // Outra empresa, mesma etiqueta: nunca entra.
    { id: "c-outra", organization_id: OUTRA_ORG, phone_number: "+5531900000005", name: "De Fora", tags: ["lista de outubro"] },
  );
  tabela("meta_templates").push(
    { id: "t1", organization_id: ORG, name: "turmas_novas", language: "pt_BR", status: "APPROVED" },
    { id: "t2", organization_id: ORG, name: "promo_reprovada", language: "pt_BR", status: "REJECTED" },
    { id: "t3", organization_id: ORG, name: "lembrete", language: "pt_BR", status: "APPROVED" },
  );
  estado.cliente = cenario.cliente;
  const mcp = await clienteMcp(criarServidorDePlataforma as never, operacoes);
  return { ...cenario, mcp, tabela };
}
type Cenario = Awaited<ReturnType<typeof preparar>>;

type Item = Record<string, unknown>;
/** As listas item a item ficam ditas (o resto da resposta é lido campo a campo). */
type Resposta = Record<string, unknown> & { broadcasts: Item[]; tirar: Item[]; itens: Item[]; produtos: Item[] };

async function ok(c: Cenario, nome: string, args: Record<string, unknown>): Promise<Resposta> {
  const r = await c.mcp.chamar(nome, { organization_id: ORG, ...args });
  expect(r.erro, `${nome}: ${r.texto}`).toBe(false);
  return r.dados as Resposta;
}

async function recusa(c: Cenario, nome: string, args: Record<string, unknown>) {
  const r = await c.mcp.chamar(nome, { organization_id: ORG, ...args });
  expect(r.erro, r.texto).toBe(true);
  return r.texto;
}

/** A trilha da TELA; a do próprio servidor (`plataforma.mcp_executado`) fica de fora. */
const acoes = () =>
  vi
    .mocked(audit)
    .mock.calls.map((x) => x[0] as { action: string; resourceId?: string | null; metadata?: Record<string, unknown> })
    .filter((a) => a.action !== "plataforma.mcp_executado");
const retrato = (c: Cenario, ...tabelas: string[]) => JSON.stringify(tabelas.map((t) => c.tabela(t)));

const RASCUNHO = {
  nome: "Turmas de dezembro",
  modelo: { nome: "turmas_novas", idioma: "pt_BR" },
  valores_fixos: { "2": "Academia Alfa" },
  etiquetas: [LISTA],
};

beforeEach(() => {
  vi.mocked(audit).mockClear();
  estado.filtros = [];
  estado.acimaDoTeto = false;
});

// ---------------------------------------------------------------------------

describe("a ferramenta do Broadcast oficial", () => {
  it("pede `implantar_configuracao`, e a descrição diz o que NÃO faz", () => {
    const f = FERRAMENTA_POR_NOME.get(GARANTIR)!;
    expect(f.operacao).toBe("implantar_configuracao");
    expect(f.description).toMatch(/NÃO DISPARA e não agenda/);
    expect(f.description).toMatch(/não sobe a mídia do disparo/);
    expect(f.description).toMatch(/não muda preço, saldo nem franquia/);
    expect(
      FERRAMENTAS.map((x) => x.name).filter((n) => /broadcast/.test(n) && /disparar|agendar|midia|preco|saldo/.test(n)),
    ).toEqual([]);
  });

  it("⭐ o MCP NUNCA dispara: nem o espelho nem arquivo do MCP chama o motor ou põe o disparo em andamento", () => {
    const raiz = join(__dirname, "..", "..");
    const fontes = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
        e.isDirectory() ? fontes(join(dir, e.name)) : e.name.endsWith(".ts") ? [join(dir, e.name)] : [],
      );
    const arquivos = [...fontes(join(raiz, "lib", "mcp-plataforma")), join(raiz, "lib", "implantacao", "broadcasts-oficiais.ts")];
    const proibidos = /@\/lib\/broadcast\/motor|rodarCampanha|subirMidiaParaEnvio|status:\s*"(agendada|enviando)"|broadcasts\/\[id\]\/disparar\/route/;
    const achados = arquivos.filter((f) => proibidos.test(readFileSync(f, "utf8").replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "")));
    expect(achados).toEqual([]);
  });

  it("token sem `implantar_configuracao` é recusado antes de tocar no banco", async () => {
    const c = await preparar({}, ["colocar_no_ar"]);
    expect(await recusa(c, GARANTIR, { broadcasts: [RASCUNHO] })).toMatch(/implantar_configuracao/);
    expect(c.tabela("broadcasts")).toHaveLength(0);
  });

  it("⭐ sem o Broadcast contratado (módulo `disparador`), recusa como a rota e ensina a liberar; a leitura diz por quê", async () => {
    const c = await preparar({ semModulo: true });
    expect(await recusa(c, GARANTIR, { broadcasts: [RASCUNHO] })).toMatch(/disparador.*plataforma_liberar_modulo/s);
    expect(c.tabela("broadcasts")).toHaveLength(0);
    const r = await ok(c, VER_CONFIG, { secoes: ["broadcasts"] });
    expect(r.broadcasts).toMatchObject({ broadcast_contratado: false, disparos: [] });
  });

  it("pedido vazio e acima do teto são recusados ensinando", async () => {
    const c = await preparar();
    expect(await recusa(c, GARANTIR, {})).toMatch(/`broadcasts`.*`tirar`/s);
    const muitos = Array.from({ length: 11 }, (_, i) => ({ ...RASCUNHO, nome: `Disparo ${i}` }));
    expect(await recusa(c, GARANTIR, { broadcasts: muitos })).toMatch(/no máximo 10 itens/);
    expect(c.tabela("broadcasts")).toHaveLength(0);
  });
});

describe("o rascunho (POST de broadcasts)", () => {
  it("cria o rascunho com a lista peneirada, o nome do contato na variável e a autoria; avisa por que não pode disparar; audita como a tela", async () => {
    const c = await preparar();
    const r = await ok(c, GARANTIR, { broadcasts: [RASCUNHO] });
    expect(r).toMatchObject({ criados: 1, recusados: 0 });
    expect(r.lembrete).toMatch(/Nada foi enviado nem cobrado/);
    const [linha] = c.tabela("broadcasts");
    expect(linha).toMatchObject({
      organization_id: ORG,
      nome: "Turmas de dezembro",
      template_name: "turmas_novas",
      template_language: "pt_BR",
      valores_padrao: { "2": "Academia Alfa" },
      status: "rascunho",
      created_by: AUTOR,
    });
    // A lista: só os dois que podem receber, com o nome escolhido pelo operador.
    const lista = c.tabela("broadcast_recipients");
    expect(lista.map((l) => [l.organization_id, l.broadcast_id, l.contact_id, l.phone_e164, l.valores])).toEqual([
      [ORG, linha!.id, "c-ana", "5531900000001", { "1": "Ana Exemplo" }],
      [ORG, linha!.id, "c-bruno", "5531900000002", { "1": "Bruno Teste" }],
    ]);
    expect(r.broadcasts[0]).toMatchObject({
      desfecho: "criou",
      destinatarios: 2,
      fora: { sem_telefone: 1, repetidos: 0, pediram_para_sair: 1, pessoais: 1, sem_negocio_na_etapa: 0 },
      pode_disparar: false,
    });
    expect(r.broadcasts[0]!.por_que_nao_pode).toMatch(/preço por mensagem.*Time/);
    // A pergunta foi feita à organização certa, com o filtro da tela.
    expect(estado.filtros).toEqual([{ org: ORG, filtro: { tags: [LISTA], etapas: [], funil: undefined } }]);
    const criado = acoes().filter((a) => a.action === "broadcast.criado");
    expect(criado).toHaveLength(1);
    expect(criado[0]!.metadata).toMatchObject({ broadcast_id: linha!.id, destinatarios: 2, via: "mcp_plataforma" });
  });

  it("com preço, saldo e modelo aprovado, responde que pode disparar e o custo estimado; nada é lançado na carteira", async () => {
    const c = await preparar();
    c.tabela("tenant_broadcast_pricing").push({ organization_id: ORG, preco_por_mensagem_cents: 12 });
    c.tabela("tenant_wallet_ledger").push({ id: "l1", organization_id: ORG, tipo: "credito", amount_cents: 1000, occurred_at: "2026-12-01T00:00:00Z" });
    const r = await ok(c, GARANTIR, { broadcasts: [RASCUNHO] });
    expect(r.broadcasts[0]).toMatchObject({ pode_disparar: true, custo_estimado_cents: 24, falta_cents: 0 });
    expect(c.tabela("broadcasts")[0]).toMatchObject({ preco_cents: 12, status: "rascunho" });
    expect(c.tabela("tenant_wallet_ledger")).toHaveLength(1);
  });

  it("modelo não aprovado: o rascunho nasce (como na rota) e a resposta diz que não pode disparar", async () => {
    const c = await preparar();
    const r = await ok(c, GARANTIR, { broadcasts: [{ ...RASCUNHO, modelo: { nome: "promo_reprovada", idioma: "pt_BR" } }] });
    expect(r.broadcasts[0]).toMatchObject({ desfecho: "criou", pode_disparar: false });
    expect(r.broadcasts[0]!.por_que_nao_pode).toMatch(/não está APROVADO/);
  });

  it("⭐ REEXECUÇÃO igual: `ja_estava`, nenhuma escrita, nenhuma trilha; só a grafia do nome mudada é `atualizou` no nome", async () => {
    const c = await preparar();
    await ok(c, GARANTIR, { broadcasts: [RASCUNHO] });
    const antes = retrato(c, "broadcasts", "broadcast_recipients");
    vi.mocked(audit).mockClear();
    const r = await ok(c, GARANTIR, { broadcasts: [RASCUNHO] });
    expect(r).toMatchObject({ criados: 0, atualizados: 0, ja_estavam: 1, recusados: 0 });
    expect(retrato(c, "broadcasts", "broadcast_recipients")).toBe(antes);
    expect(acoes()).toHaveLength(0);

    const grafia = await ok(c, GARANTIR, { broadcasts: [{ ...RASCUNHO, nome: "Turmas de Dezembro" }] });
    expect(grafia.broadcasts[0]).toMatchObject({ desfecho: "atualizou", mudancas: ["nome"] });
    expect(c.tabela("broadcasts")).toHaveLength(1);
    expect(c.tabela("broadcasts")[0]).toMatchObject({ nome: "Turmas de Dezembro" });
  });

  it("a recusa ensina: sem modelo, nome vazio, nome repetido na chamada, valor que a tela recusa; um recusado não derruba o outro", async () => {
    const c = await preparar();
    const r = await ok(c, GARANTIR, {
      broadcasts: [
        { nome: "Sem modelo", etiquetas: [LISTA] },
        { nome: "  ", modelo: RASCUNHO.modelo },
        { ...RASCUNHO, nome: "Variável errada", variavel_do_nome: "nome" },
        RASCUNHO,
        { ...RASCUNHO, nome: "TURMAS de dezembro" },
      ],
    });
    const [semModelo, vazio, variavel, certo, repetido] = r.broadcasts;
    expect(semModelo!.motivo).toMatch(/`modelo`.*modelos_aprovados/s);
    expect(vazio!.motivo).toMatch(/`nome`/);
    expect(variavel!.motivo).toMatch(/`variavel_do_nome`/);
    expect(certo).toMatchObject({ desfecho: "criou" });
    expect(repetido!.motivo).toMatch(/aparece duas vezes/);
    expect(c.tabela("broadcasts").map((x) => x.nome)).toEqual(["Turmas de dezembro"]);
  });

  it("a lista acima do teto é recusada com a frase da tela, e nada é gravado", async () => {
    const c = await preparar();
    estado.acimaDoTeto = true;
    const r = await ok(c, GARANTIR, { broadcasts: [RASCUNHO] });
    expect(r.broadcasts[0]).toMatchObject({ desfecho: "recusado" });
    expect(r.broadcasts[0]!.motivo).toMatch(/50\.000.*Nada foi gravado/s);
    expect(c.tabela("broadcasts")).toHaveLength(0);
  });

  it("o funil e as etapas vão pelo NOME e chegam à lista em ids, como a rota recebe", async () => {
    const c = await preparar();
    const etapa = c.tabela("crm_stages").find((e) => e.pipeline_id === FUNIL_SEMEADO)!;
    await ok(c, GARANTIR, { broadcasts: [{ ...RASCUNHO, etiquetas: undefined, funil: "pedidos", etapas: [etapa.name] }] });
    expect(estado.filtros[0]).toEqual({ org: ORG, filtro: { tags: [], etapas: [etapa.id], funil: FUNIL_SEMEADO } });
    const r = await ok(c, GARANTIR, { broadcasts: [{ ...RASCUNHO, nome: "Outro", funil: "Funil que não existe" }] });
    expect(r.broadcasts[0]!.motivo).toMatch(/Não achei funil «Funil que não existe».*plataforma_ver_funis/s);
  });

  it("⭐ empresa de demonstração: o rascunho é recusado com a frase da trava", async () => {
    const c = await preparar({ demonstracao: true });
    const r = await ok(c, GARANTIR, { broadcasts: [RASCUNHO] });
    expect(r.broadcasts[0]!.motivo).toContain(FRASE_DA_DEMONSTRACAO);
    expect(c.tabela("broadcasts")).toHaveLength(0);
  });
});

describe("a edição e o apagar (PATCH e DELETE de broadcasts/[id])", () => {
  it("troca o modelo por outro APROVADO; reprovado é recusado sem gravar nada", async () => {
    const c = await preparar();
    await ok(c, GARANTIR, { broadcasts: [RASCUNHO] });
    const r = await ok(c, GARANTIR, { broadcasts: [{ nome: RASCUNHO.nome, modelo: { nome: "lembrete", idioma: "pt_BR" } }] });
    expect(r.broadcasts[0]).toMatchObject({ desfecho: "atualizou", mudancas: ["modelo"] });
    expect(c.tabela("broadcasts")[0]).toMatchObject({ template_name: "lembrete" });
    expect(acoes().filter((a) => a.action === "broadcast.editado")).toHaveLength(1);

    const antes = retrato(c, "broadcasts", "broadcast_recipients");
    const recusado = await ok(c, GARANTIR, { broadcasts: [{ nome: RASCUNHO.nome, modelo: { nome: "promo_reprovada", idioma: "pt_BR" } }] });
    expect(recusado.broadcasts[0]!.motivo).toMatch(/está REJECTED, e só aprovado/);
    expect(retrato(c, "broadcasts", "broadcast_recipients")).toBe(antes);
  });

  it("o filtro novo REMONTA a lista (a velha sai); o filtro que dá a mesma gente é `ja_estava`", async () => {
    const c = await preparar();
    await ok(c, GARANTIR, { broadcasts: [RASCUNHO] });
    const r = await ok(c, GARANTIR, { broadcasts: [{ nome: RASCUNHO.nome, etiquetas: ["vip"] }] });
    expect(r.broadcasts[0]).toMatchObject({ desfecho: "atualizou", mudancas: ["lista"], destinatarios: 1 });
    expect(c.tabela("broadcast_recipients").map((l) => l.contact_id)).toEqual(["c-bruno"]);

    const antes = retrato(c, "broadcasts", "broadcast_recipients");
    vi.mocked(audit).mockClear();
    const igual = await ok(c, GARANTIR, { broadcasts: [{ nome: RASCUNHO.nome, etiquetas: ["VIP"] }] });
    expect(igual.broadcasts[0]).toMatchObject({ desfecho: "ja_estava" });
    expect(retrato(c, "broadcasts", "broadcast_recipients")).toBe(antes);
    expect(acoes()).toHaveLength(0);
  });

  it("a variável do nome remonta com o filtro; sem o filtro, a recusa ensina; os valores fixos não se editam", async () => {
    const c = await preparar();
    await ok(c, GARANTIR, { broadcasts: [RASCUNHO] });
    const r = await ok(c, GARANTIR, {
      broadcasts: [{ nome: RASCUNHO.nome, variavel_do_nome: "3" }],
    });
    expect(r.broadcasts[0]!.motivo).toMatch(/mande também o filtro/);
    const fixos = await ok(c, GARANTIR, { broadcasts: [{ ...RASCUNHO, valores_fixos: { "2": "Academia Beta" } }] });
    expect(fixos.broadcasts[0]!.motivo).toMatch(/valores fixos.*não se editam.*`tirar`/s);
    const remonta = await ok(c, GARANTIR, { broadcasts: [{ nome: RASCUNHO.nome, etiquetas: [LISTA], variavel_do_nome: null }] });
    expect(remonta.broadcasts[0]).toMatchObject({ desfecho: "atualizou", mudancas: ["lista"] });
    expect(c.tabela("broadcast_recipients").map((l) => l.valores)).toEqual([{}, {}]);
  });

  it("⭐ disparo que já saiu do rascunho não muda nem sai pelo MCP", async () => {
    const c = await preparar();
    await ok(c, GARANTIR, { broadcasts: [RASCUNHO] });
    c.tabela("broadcasts")[0]!.status = "enviando";
    const antes = retrato(c, "broadcasts", "broadcast_recipients");
    const r = await ok(c, GARANTIR, { broadcasts: [{ nome: RASCUNHO.nome, etiquetas: ["vip"] }], tirar: [RASCUNHO.nome] });
    expect(r.broadcasts[0]!.motivo).toMatch(/está enviando.*explicação do extrato.*outro nome/s);
    expect(r.tirar[0]).toMatchObject({ desfecho: "recusado" });
    expect(retrato(c, "broadcasts", "broadcast_recipients")).toBe(antes);
  });

  it("tira o rascunho com a lista dele e audita; de novo é `ja_nao_estava`", async () => {
    const c = await preparar();
    await ok(c, GARANTIR, { broadcasts: [RASCUNHO] });
    const id = c.tabela("broadcasts")[0]!.id;
    const r = await ok(c, GARANTIR, { tirar: ["turmas de dezembro"] });
    expect(r).toMatchObject({ tirados: 1 });
    expect(c.tabela("broadcasts")).toHaveLength(0);
    expect(c.tabela("broadcast_recipients")).toHaveLength(0);
    expect(acoes().find((a) => a.action === "broadcast.excluido")?.metadata).toMatchObject({ broadcast_id: id, via: "mcp_plataforma" });
    const de_novo = await ok(c, GARANTIR, { tirar: ["turmas de dezembro", id] });
    expect(de_novo.tirar.map((x) => x.desfecho)).toEqual(["ja_nao_estava", "ja_nao_estava"]);
  });

  it("dois rascunhos com o mesmo nome: a recusa pede o `id`, e com ele edita o certo", async () => {
    const c = await preparar();
    c.tabela("broadcasts").push(
      { id: "0f000000-0000-4000-8000-000000000001", organization_id: ORG, nome: "Repetido", template_name: "turmas_novas", template_language: "pt_BR", valores_padrao: {}, status: "rascunho", created_at: "2026-12-01T00:00:00Z" },
      { id: "0f000000-0000-4000-8000-000000000002", organization_id: ORG, nome: "Repetido", template_name: "turmas_novas", template_language: "pt_BR", valores_padrao: {}, status: "rascunho", created_at: "2026-12-02T00:00:00Z" },
    );
    const r = await ok(c, GARANTIR, { broadcasts: [{ nome: "Repetido", modelo: { nome: "lembrete", idioma: "pt_BR" } }] });
    expect(r.broadcasts[0]!.motivo).toMatch(/há 2 rascunhos chamados «Repetido».*`id`/s);
    const comId = await ok(c, GARANTIR, {
      broadcasts: [{ nome: "Repetido", id: "0f000000-0000-4000-8000-000000000002", modelo: { nome: "lembrete", idioma: "pt_BR" } }],
    });
    expect(comId.broadcasts[0]).toMatchObject({ desfecho: "atualizou" });
    expect(c.tabela("broadcasts").map((x) => x.template_name)).toEqual(["turmas_novas", "lembrete"]);
  });

  it("⭐ filtro por organização: o disparo de OUTRA empresa com o mesmo nome não é achado nem tocado", async () => {
    const c = await preparar();
    const deFora = { id: "0f000000-0000-4000-8000-000000000009", organization_id: OUTRA_ORG, nome: RASCUNHO.nome, template_name: "x", template_language: "pt_BR", valores_padrao: {}, status: "rascunho", created_at: "2026-12-01T00:00:00Z" };
    c.tabela("broadcasts").push({ ...deFora });
    c.tabela("broadcast_recipients").push({ id: "r-fora", organization_id: OUTRA_ORG, broadcast_id: deFora.id, contact_id: "c-outra", phone_e164: "5531900000005", valores: {} });
    const r = await ok(c, GARANTIR, { broadcasts: [RASCUNHO] });
    expect(r.broadcasts[0]).toMatchObject({ desfecho: "criou" });
    const tirar = await ok(c, GARANTIR, { tirar: [deFora.id] });
    expect(tirar.tirar[0]).toMatchObject({ desfecho: "ja_nao_estava" });
    expect(c.tabela("broadcasts").find((x) => x.id === deFora.id)).toEqual(deFora);
    expect(c.tabela("broadcast_recipients").filter((x) => x.organization_id === OUTRA_ORG)).toHaveLength(1);
  });
});

describe("a leitura (GET de broadcasts, na seção `broadcasts`)", () => {
  it("lista os disparos desta organização com o andamento contado das linhas e o que se edita pelo MCP", async () => {
    const c = await preparar();
    await ok(c, GARANTIR, { broadcasts: [RASCUNHO] });
    // O `status default 'pendente'` de `broadcast_recipients`, que o banco em memória não conhece.
    for (const l of c.tabela("broadcast_recipients")) l.status ??= "pendente";
    c.tabela("broadcasts").push({ id: "b-velho", organization_id: ORG, nome: "Black Friday", template_name: "promo", template_language: "pt_BR", valores_padrao: {}, status: "concluida", preco_cents: 12, created_at: "2026-11-20T00:00:00Z" });
    c.tabela("broadcast_recipients").push(
      { id: "r1", organization_id: ORG, broadcast_id: "b-velho", status: "entregue" },
      { id: "r2", organization_id: ORG, broadcast_id: "b-velho", status: "falhou" },
    );
    c.tabela("broadcasts").push({ id: "b-fora", organization_id: OUTRA_ORG, nome: "De fora", status: "rascunho", created_at: "2026-12-02T00:00:00Z" });
    const r = await ok(c, VER_CONFIG, { secoes: ["broadcasts"] });
    const leitura = r.broadcasts as unknown as { broadcast_contratado: boolean; disparos: Array<Record<string, unknown>> };
    expect(leitura.broadcast_contratado).toBe(true);
    expect(leitura.disparos.map((d) => d.nome).sort()).toEqual(["Black Friday", "Turmas de dezembro"]);
    const velho = leitura.disparos.find((d) => d.id === "b-velho")!;
    expect(velho).toMatchObject({ situacao: "concluida", editavel_pelo_mcp: false, andamento: { total: 2, entregue: 1, falhou: 1 } });
    const novo = leitura.disparos.find((d) => d.nome === "Turmas de dezembro")!;
    expect(novo).toMatchObject({ situacao: "rascunho", editavel_pelo_mcp: true, andamento: { total: 2, pendente: 2 } });
  });
});

// ---------------------------------------------------------------------------

const PRODUTO = { codigo: "AVALIACAO", nome: "Avaliação inicial", preco_cents: 8000 };
const APRESENTACAO = { ligada: true, texto: "  Na avaliação a gente mede e monta o primeiro treino.  ", usar_fotos: false };

describe("a apresentação do produto pela IA (PATCH de products/[id]/ai-presentation)", () => {
  it("o campo é da ferramenta que já existe, com a mesma operação; a leitura é `com_apresentacao`", () => {
    expect(FERRAMENTA_POR_NOME.get(PRODUTOS)?.operacao).toBe("implantar_configuracao");
    expect(FERRAMENTA_POR_NOME.get(PRODUTOS)!.description).toMatch(/APRESENTAÇÃO PELA IA/);
    expect(FERRAMENTA_POR_NOME.get(PRODUTOS)!.description).toMatch(/não sobe foto nem o áudio da apresentação/);
    expect(FERRAMENTA_POR_NOME.get(CATALOGO)?.operacao).toBeNull();
    expect(FERRAMENTAS.map((f) => f.name).filter((n) => /apresentacao/.test(n))).toEqual([]);
  });

  // FORK MIA (MIA-605): ligar ganhou ferramenta (plataforma_configurar_catalogo), e a recusa passou a apontá-la.
  it("⭐ com a apresentação de produtos DESLIGADA na empresa, o produto entra e a apresentação é recusada apontando plataforma_configurar_catalogo", async () => {
    const c = await preparar();
    const r = await ok(c, PRODUTOS, { produtos: [{ ...PRODUTO, apresentacao: APRESENTACAO }] });
    expect(r.itens[0]).toMatchObject({ desfecho: "criou" });
    expect((r.itens[0]!.apresentacao as Record<string, string>).motivo).toMatch(/desligada.*decisão da empresa.*plataforma_configurar_catalogo.*O produto foi gravado/s);
    expect(r.apresentacoes).toMatchObject({ recusadas: 1 });
    expect(c.tabela("catalog_product_presentations")).toHaveLength(0);
  });

  it("cria a apresentação como a rota grava (texto aparado), audita no produto, e a reexecução não escreve", async () => {
    const c = await preparar({ apresentacaoLigada: true });
    const r = await ok(c, PRODUTOS, { produtos: [{ ...PRODUTO, apresentacao: APRESENTACAO }] });
    expect(r.itens[0]!.apresentacao).toEqual({ desfecho: "criou" });
    const produto = c.tabela("catalog_products")[0]!;
    expect(c.tabela("catalog_product_presentations")).toEqual([
      expect.objectContaining({
        organization_id: ORG,
        catalog_product_id: produto.id,
        enabled: true,
        kind: "text",
        title: null,
        text_content: "Na avaliação a gente mede e monta o primeiro treino.",
        use_catalog_photos: false,
        show_price: false,
      }),
    ]);
    const trilha = acoes().filter((a) => a.action === "catalog_product.ai_presentation_updated");
    expect(trilha).toHaveLength(1);
    expect(trilha[0]).toMatchObject({ resourceId: produto.id, metadata: { enabled: true, kind: "text", via: "mcp_plataforma" } });

    const antes = retrato(c, "catalog_products", "catalog_product_presentations");
    vi.mocked(audit).mockClear();
    const de_novo = await ok(c, PRODUTOS, { produtos: [{ ...PRODUTO, apresentacao: APRESENTACAO }] });
    expect(de_novo.itens[0]).toMatchObject({ desfecho: "ja_estava", apresentacao: { desfecho: "ja_estava" } });
    expect(retrato(c, "catalog_products", "catalog_product_presentations")).toBe(antes);
    expect(acoes().filter((a) => a.action === "catalog_product.ai_presentation_updated")).toHaveLength(0);
  });

  it("muda só o que veio; o resto fica como estava", async () => {
    const c = await preparar({ apresentacaoLigada: true });
    await ok(c, PRODUTOS, { produtos: [{ ...PRODUTO, apresentacao: APRESENTACAO }] });
    const r = await ok(c, PRODUTOS, { produtos: [{ ...PRODUTO, apresentacao: { mostrar_preco: true, titulo: "Avaliação" } }] });
    expect(r.itens[0]!.apresentacao).toMatchObject({ desfecho: "atualizou" });
    expect(((r.itens[0]!.apresentacao as Record<string, string[]>).mudancas ?? []).sort()).toEqual(["mostrar_preco", "titulo"]);
    expect(c.tabela("catalog_product_presentations")[0]).toMatchObject({
      enabled: true,
      title: "Avaliação",
      show_price: true,
      text_content: "Na avaliação a gente mede e monta o primeiro treino.",
    });
  });

  it("as recusas da rota chegam com o motivo: ligar sem texto, ligar com áudio que não subiu, ligar com fotos sem foto; produto recusado não ganha apresentação", async () => {
    const c = await preparar({ apresentacaoLigada: true });
    const r = await ok(c, PRODUTOS, {
      produtos: [
        { ...PRODUTO, codigo: "SEM-TEXTO", apresentacao: { ligada: true, usar_fotos: false } },
        { ...PRODUTO, codigo: "AUDIO", apresentacao: { ligada: true, tipo: "audio", usar_fotos: false } },
        { ...PRODUTO, codigo: "SEM-FOTO", apresentacao: { ligada: true, texto: "Oi" } },
        { codigo: "SEM-PRECO", nome: "Sem preço", apresentacao: APRESENTACAO },
      ],
    });
    const motivo = (i: number) => (r.itens[i]!.apresentacao as Record<string, string>).motivo;
    expect(motivo(0)).toMatch(/Escreva o texto antes de ativar/);
    expect(motivo(1)).toMatch(/áudio sobe pela tela/);
    expect(motivo(2)).toMatch(/não tem foto.*`usar_fotos: false`/s);
    expect(r.itens[3]).toMatchObject({ desfecho: "recusado" });
    expect(motivo(3)).toMatch(/o produto não foi gravado/);
    expect(c.tabela("catalog_product_presentations")).toHaveLength(0);
    expect(r.apresentacoes).toMatchObject({ criadas: 0, recusadas: 4 });
  });

  it("⭐ filtro por organização: a apresentação de outra empresa não é lida nem tocada", async () => {
    const c = await preparar({ apresentacaoLigada: true });
    c.tabela("catalog_products").push({ id: "p-fora", organization_id: OUTRA_ORG, codigo: PRODUTO.codigo, nome: "De fora", preco_cents: 1, fotos: [] });
    const deFora = { id: "ap-fora", organization_id: OUTRA_ORG, catalog_product_id: "p-fora", enabled: false, kind: "text", title: null, text_content: "outra", use_catalog_photos: true, show_price: false };
    c.tabela("catalog_product_presentations").push({ ...deFora });
    const r = await ok(c, PRODUTOS, { produtos: [{ ...PRODUTO, apresentacao: APRESENTACAO }] });
    expect(r.itens[0]).toMatchObject({ desfecho: "criou", apresentacao: { desfecho: "criou" } });
    expect(c.tabela("catalog_product_presentations").find((x) => x.id === "ap-fora")).toEqual(deFora);
    expect(c.tabela("catalog_product_presentations").filter((x) => x.organization_id === ORG)).toHaveLength(1);
  });

  it("na empresa de demonstração a apresentação é gravada: é configuração, não manda nada", async () => {
    const c = await preparar({ demonstracao: true, apresentacaoLigada: true });
    const r = await ok(c, PRODUTOS, { produtos: [{ ...PRODUTO, apresentacao: APRESENTACAO }] });
    expect(r.itens[0]!.apresentacao).toEqual({ desfecho: "criou" });
  });

  it("plataforma_ver_catalogo traz a apresentação só com `com_apresentacao`, e diz se a empresa ligou", async () => {
    const c = await preparar({ apresentacaoLigada: true });
    await ok(c, PRODUTOS, { produtos: [{ ...PRODUTO, apresentacao: APRESENTACAO }, { codigo: "PLANO", nome: "Plano mensal", preco_cents: 14990 }] });
    const sem = await ok(c, CATALOGO, {});
    expect(sem.produtos[0]).not.toHaveProperty("apresentacao");
    expect(sem).not.toHaveProperty("apresentacao_de_produtos_ligada");
    const com = await ok(c, CATALOGO, { com_apresentacao: true });
    expect(com.apresentacao_de_produtos_ligada).toBe(true);
    const porCodigo = Object.fromEntries(com.produtos.map((p) => [p.codigo, p.apresentacao]));
    expect(porCodigo.AVALIACAO).toEqual({
      ligada: true,
      tipo: "texto",
      titulo: null,
      texto: "Na avaliação a gente mede e monta o primeiro treino.",
      usar_fotos: false,
      mostrar_preco: false,
      tem_audio: false,
    });
    expect(porCodigo.PLANO).toBeNull();
  });
});

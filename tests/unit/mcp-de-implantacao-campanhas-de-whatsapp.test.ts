/**
 * FORK MIA (MIA-547) — AS CAMPANHAS DE WHATSAPP PELO MCP DE PLATAFORMA.
 *
 * Seis rotas que a catraca (`lib/mcp-plataforma/cobertura-das-rotas.ts`)
 * marcava como lacuna:
 *
 *  - `campaigns` (POST) e `campaigns/[id]` (PATCH): o rascunho, pela
 *    plataforma_garantir_campanhas_de_whatsapp;
 *  - `campaign-templates` (POST) e `campaign-templates/[id]` (PATCH, DELETE):
 *    os textos salvos, na mesma ferramenta;
 *  - `campaign-suppressions` (POST): plataforma_excluir_das_campanhas;
 *  - `campaigns/preview` (POST, não grava): `previa` da
 *    plataforma_ver_campanhas_de_whatsapp.
 *
 * O que se mede é o BANCO: o que foi gravado em qual linha, que a reexecução
 * não escreve, a recusa que ensina (inclusive as de conteúdo e de velocidade
 * do POST), o filtro por organização, a porta do módulo `disparador`, a empresa
 * de demonstração e a trilha da tela. E o que NÃO existe: disparar, editar
 * campanha fora do rascunho e tirar número da lista de exclusão.
 *
 * Nenhum dado daqui é de cliente real: a Academia Alfa, a Lista de Outubro e o
 * telefone +55 31 900000002 são os fictícios do time.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { beforeEach, describe, expect, it, vi } from "vitest";

import { modoDeCampanhaDoCanal, PROVIDERS_DE_MENSAGEM } from "@/lib/channels/capabilities";
import { hashDoEndereco } from "@/lib/campanhas/exclusoes";
import { FRASE_DA_DEMONSTRACAO } from "@/lib/demonstracao/trava";
import {
  AUTOR,
  cenarioDaImplantacao,
  clienteMcp,
  NUMERO,
  ORG,
  OUTRA_ORG,
  TODAS_AS_OPERACOES,
  type OpcoesDoCenario,
} from "@/tests/helpers/implantacao-em-memoria";
import type { Linha } from "@/tests/helpers/banco-em-memoria";

const estado = vi.hoisted(() => ({
  cliente: null as unknown,
  previas: [] as Array<Record<string, unknown>>,
}));

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => estado.cliente }));
vi.mock("@/lib/audit", () => ({
  audit: vi.fn(async () => undefined),
  auditForOrganizations: vi.fn(async () => undefined),
  isServiceRoleConfigured: () => true,
  hashEmail: (e: string) => e,
}));
// A conta da prévia é a da preparação (`preverAudiencia`), coberta nos testes do
// upstream. Aqui se mede O QUE a ferramenta pede e o que ela devolve.
vi.mock("@/lib/campanhas/preparacao", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  preverAudiencia: vi.fn(async (_db: unknown, entrada: Record<string, unknown>) => {
    estado.previas.push(entrada);
    return {
      total: 12,
      elegiveis: 9,
      excluidos: 3,
      motivos: { suprimido: 1, opt_out: 2 },
      truncado: false,
      amostra: [{ nome: "Ana Exemplo", motivo: null }],
    };
  }),
}));

const { criarServidorDePlataforma } = await import("@/lib/mcp-plataforma/servidor");
const { FERRAMENTA_POR_NOME, FERRAMENTAS } = await import("@/lib/mcp-plataforma/ferramentas");
const { audit } = await import("@/lib/audit");

const GARANTIR = "plataforma_garantir_campanhas_de_whatsapp";
const EXCLUIR = "plataforma_excluir_das_campanhas";
const VER = "plataforma_ver_campanhas_de_whatsapp";

const PROVEDOR_QR = PROVIDERS_DE_MENSAGEM.find((p) => modoDeCampanhaDoCanal(p) === "text")!;
const PROVEDOR_OFICIAL = PROVIDERS_DE_MENSAGEM.find((p) => modoDeCampanhaDoCanal(p) === "template")!;
const OFICIAL = "0e000000-0000-4000-8000-000000000002";

interface Opcoes extends OpcoesDoCenario {
  semModulo?: boolean;
}

async function preparar(opcoes: Opcoes = {}, operacoes: string[] = TODAS_AS_OPERACOES) {
  const cenario = cenarioDaImplantacao({ comNumero: !opcoes.demonstracao, ...opcoes });
  const tabela = (nome: string) => cenario.banco.tabela(nome) as Linha[];
  const numero = tabela("channel_sessions")[0];
  if (numero) {
    numero.provider = PROVEDOR_QR;
    tabela("channel_sessions").push({
      ...numero,
      id: OFICIAL,
      display_name: "Oficial",
      phone_number: "+5531900000003",
      provider: PROVEDOR_OFICIAL,
    });
  }
  if (!opcoes.semModulo) {
    tabela("mia_modulos_contratados").push({ id: "m1", organization_id: ORG, modulo: "disparador", revoked_at: null });
  }
  // O `content_version default 1` de `campaigns`, que o banco em memória não conhece: a rota
  // (e o espelho) não mandam a coluna no insert.
  const cliente = cenario.cliente as unknown as { from: (t: string) => Record<string, unknown> };
  const fromOriginal = cliente.from.bind(cliente);
  cliente.from = (t: string) => {
    const q = fromOriginal(t);
    if (t !== "campaigns") return q;
    const insert = q.insert as (l: Linha) => unknown;
    return { ...q, insert: (l: Linha) => insert.call(q, { content_version: 1, ...l }) };
  };
  estado.cliente = cliente;
  const mcp = await clienteMcp(criarServidorDePlataforma as never, operacoes);
  return { ...cenario, mcp, tabela };
}
type Cenario = Awaited<ReturnType<typeof preparar>>;

type Item = Record<string, unknown>;
/** As duas listas item a item ficam ditas (o resto da resposta é lido campo a campo). */
type Resposta = Record<string, unknown> & { campanhas: Item[]; textos_salvos: Item[]; tirados?: Item[] };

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
  nome: "Volta às aulas",
  numero: "Recepção",
  texto: "Oi, {{nome}}! As turmas de dezembro da Academia Alfa abriram.",
  base_legal: "consentimento",
  publico: { com_alguma_tag: ["Lista de Outubro"] },
};

beforeEach(() => {
  vi.mocked(audit).mockClear();
  estado.previas = [];
});

describe("as ferramentas", () => {
  it("as duas de escrita pedem `implantar_configuracao`; a de ver só lê", () => {
    expect(FERRAMENTA_POR_NOME.get(GARANTIR)?.operacao).toBe("implantar_configuracao");
    expect(FERRAMENTA_POR_NOME.get(EXCLUIR)?.operacao).toBe("implantar_configuracao");
    expect(FERRAMENTA_POR_NOME.get(VER)?.operacao).toBeNull();
  });

  it("as descrições dizem o que NÃO fazem, e não há ferramenta que dispare ou tire da lista", () => {
    expect(FERRAMENTA_POR_NOME.get(GARANTIR)!.description).toMatch(/NÃO DISPARA/);
    expect(FERRAMENTA_POR_NOME.get(GARANTIR)!.description).toMatch(/não edita campanha que já saiu do rascunho, nem o ritmo dela/);
    expect(FERRAMENTA_POR_NOME.get(EXCLUIR)!.description).toMatch(/não TIRA ninguém da lista/);
    expect(FERRAMENTA_POR_NOME.get(VER)!.description).toMatch(/NÃO GRAVA/);
    const nomes = FERRAMENTAS.map((f) => f.name).filter((n) => /campanha/.test(n) && !/email/.test(n));
    expect(nomes.sort()).toEqual([EXCLUIR, GARANTIR, VER].sort());
    expect(
      FERRAMENTAS.map((f) => f.name).filter(
        (n) => /campanha|exclus/.test(n) && /disparar|iniciar|agendar|pausar|retomar|cancelar|tirar|incluir_de_volta/.test(n),
      ),
    ).toEqual([]);
  });

  it("⭐ o MCP NUNCA dispara: nem o espelho nem arquivo do MCP importa as ações de envio da campanha", () => {
    const raiz = join(__dirname, "..", "..");
    const fontes = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
        e.isDirectory() ? fontes(join(dir, e.name)) : e.name.endsWith(".ts") ? [join(dir, e.name)] : [],
      );
    const arquivos = [...fontes(join(raiz, "lib", "mcp-plataforma")), join(raiz, "lib", "implantacao", "campanhas-de-whatsapp.ts")];
    const proibidos = /\b(prepararAcao|iniciarAcao|agendarAcao|pausarAcao|cancelarAcao|duplicarAcao|testarAcao|prepararCampanha)\b/;
    const achados = arquivos.filter((f) => proibidos.test(readFileSync(f, "utf8").replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "")));
    expect(achados).toEqual([]);
  });

  it("token sem `implantar_configuracao` é recusado antes de tocar no banco", async () => {
    const c = await preparar({}, ["colocar_no_ar"]);
    expect(await recusa(c, GARANTIR, { campanhas: [RASCUNHO] })).toMatch(/implantar_configuracao/);
    expect(await recusa(c, EXCLUIR, { numeros: [{ telefone: "+55 31 900000002" }] })).toMatch(/implantar_configuracao/);
    expect(c.tabela("campaigns")).toHaveLength(0);
    expect(c.tabela("campaign_suppressions")).toHaveLength(0);
  });

  it("⭐ sem o Broadcast contratado (módulo `disparador`), recusa como a rota e ensina a liberar; a leitura diz por quê", async () => {
    const c = await preparar({ semModulo: true });
    expect(await recusa(c, GARANTIR, { campanhas: [RASCUNHO] })).toMatch(/disparador.*plataforma_liberar_modulo/s);
    expect(await recusa(c, GARANTIR, { textos_salvos: [{ nome: "Convite", texto: "Oi" }] })).toMatch(/disparador/);
    expect(await recusa(c, EXCLUIR, { numeros: [{ telefone: "+55 31 900000002" }] })).toMatch(/disparador/);
    expect(await recusa(c, VER, { previa: { publico: { com_alguma_tag: ["vip"] } } })).toMatch(/disparador/);
    expect(c.tabela("campaigns")).toHaveLength(0);
    expect(c.tabela("campaign_templates")).toHaveLength(0);
    expect(c.tabela("campaign_suppressions")).toHaveLength(0);
    expect(await ok(c, VER, {})).toMatchObject({ broadcast_contratado: false, campanhas: [] });
    expect(estado.previas).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------

describe("o rascunho (POST de campaigns e PATCH de campaigns/[id])", () => {
  it("cria o rascunho no número por QR, com o público da tela, a base legal e a autoria, e audita como a tela", async () => {
    const c = await preparar();
    const r = await ok(c, GARANTIR, { campanhas: [RASCUNHO] });
    expect(r).toMatchObject({ criados: 1, recusados: 0 });
    expect(r.lembrete).toMatch(/Nada foi enviado/);
    const [linha] = c.tabela("campaigns");
    expect(linha).toMatchObject({
      organization_id: ORG,
      name: "Volta às aulas",
      status: "draft",
      channel_session_id: NUMERO,
      message_mode: "text",
      message_body: RASCUNHO.texto,
      base_legal: "consent",
      velocidade: "gradual",
      created_by: AUTOR,
    });
    // O público passou pelo schema da tela: a etiqueta normalizada e os padrões preenchidos.
    expect(linha!.audience_filter).toMatchObject({ com_alguma_tag: ["lista de outubro"], limite: 500 });
    const criada = acoes().filter((a) => a.action === "campaign.created");
    expect(criada).toHaveLength(1);
    expect(criada[0]!.metadata).toMatchObject({ base_legal: "consent", modo: "text", via: "mcp_plataforma" });
  });

  it("⭐ REEXECUÇÃO igual: `ja_estava`, nenhuma escrita, nenhuma trilha", async () => {
    const c = await preparar();
    await ok(c, GARANTIR, { campanhas: [RASCUNHO] });
    const antes = retrato(c, "campaigns", "campaign_channel_sessions");
    vi.mocked(audit).mockClear();
    const r = await ok(c, GARANTIR, { campanhas: [{ ...RASCUNHO, nome: "volta as aulas" }] });
    expect(r).toMatchObject({ criados: 0, atualizados: 0, ja_estavam: 1, recusados: 0 });
    expect(retrato(c, "campaigns", "campaign_channel_sessions")).toBe(antes);
    expect(acoes()).toHaveLength(0);
  });

  it("edita só o que mudou no rascunho; trocar o texto sobe a versão do conteúdo", async () => {
    const c = await preparar();
    await ok(c, GARANTIR, { campanhas: [RASCUNHO] });
    expect(c.tabela("campaigns")[0]!.content_version).toBe(1);
    const r = await ok(c, GARANTIR, {
      campanhas: [{ nome: "Volta às aulas", texto: "Oi, {{nome}}! Turmas novas na Academia Alfa.", teto_diario: 200 }],
    });
    expect(r.campanhas[0]).toMatchObject({ desfecho: "atualizou" });
    expect((r.campanhas[0]!.mudancas as string[]).sort()).toEqual(["teto_diario", "texto"]);
    const linha = c.tabela("campaigns")[0]!;
    expect(linha).toMatchObject({ message_body: "Oi, {{nome}}! Turmas novas na Academia Alfa.", teto_diario: 200, updated_by: AUTOR });
    expect(linha.content_version).toBe(2);
    expect(c.tabela("campaigns")).toHaveLength(1);
  });

  it("⭐ a edição tem o mesmo teto de texto do criar: 4097 caracteres recusa sem gravar, 4096 grava", async () => {
    const c = await preparar();
    await ok(c, GARANTIR, { campanhas: [RASCUNHO] });
    const antes = retrato(c, "campaigns");
    const longo = await ok(c, GARANTIR, { campanhas: [{ nome: "Volta às aulas", texto: "a".repeat(4097) }] });
    expect(longo.campanhas[0]).toMatchObject({ desfecho: "recusado" });
    expect(longo.campanhas[0]!.motivo).toMatch(/`texto`: O texto do WhatsApp passa de 4096 caracteres/);
    expect(retrato(c, "campaigns")).toBe(antes);
    const noLimite = await ok(c, GARANTIR, { campanhas: [{ nome: "Volta às aulas", texto: "a".repeat(4096) }] });
    expect(noLimite.campanhas[0]).toMatchObject({ desfecho: "atualizou", mudancas: ["texto"] });
    expect((c.tabela("campaigns")[0]!.message_body as string).length).toBe(4096);
  });

  it("⭐ janela que o banco não aceita é recusa do item: o lote segue e a chamada responde", async () => {
    const c = await preparar();
    await ok(c, GARANTIR, {
      campanhas: [RASCUNHO, { ...RASCUNHO, nome: "Reativação", janela_inicio_hora: 8, janela_fim_hora: 18 }],
    });
    const antes = c.tabela("campaigns").find((x) => x.name === "Reativação")!;
    const r = await ok(c, GARANTIR, {
      campanhas: [
        { nome: "Volta às aulas", teto_diario: 300 },
        { nome: "Reativação", janela_fim_hora: 6 },
      ],
    });
    expect(r.campanhas[0]).toMatchObject({ desfecho: "atualizou", mudancas: ["teto_diario"] });
    expect(r.campanhas[1]).toMatchObject({ desfecho: "recusado" });
    expect(r.campanhas[1]!.motivo).toMatch(/janela precisa terminar depois de começar.*8h.*6h/);
    expect(antes).toMatchObject({ janela_inicio_hora: 8, janela_fim_hora: 18 });
    expect(c.tabela("campaigns").find((x) => x.name === "Volta às aulas")!.teto_diario).toBe(300);

    // Só um lado da janela também não passa (o banco pede as duas juntas), no criar e no editar.
    const metade = await ok(c, GARANTIR, {
      campanhas: [
        { nome: "Volta às aulas", janela_inicio_hora: 9 },
        { ...RASCUNHO, nome: "Só começo", janela_inicio_hora: 9 },
      ],
    });
    expect(metade.campanhas.map((x) => x.desfecho)).toEqual(["recusado", "recusado"]);
    expect(metade.campanhas[0]!.motivo).toMatch(/`janela_inicio_hora` e `janela_fim_hora` juntas/);
    expect(c.tabela("campaigns").map((x) => x.name).sort()).toEqual(["Reativação", "Volta às aulas"]);
  });

  it("⭐ campanha que já saiu do rascunho não muda pelo MCP, nem o ritmo (a rota aceita; o MCP não)", async () => {
    const c = await preparar();
    await ok(c, GARANTIR, { campanhas: [RASCUNHO] });
    c.tabela("campaigns")[0]!.status = "running";
    const antes = retrato(c, "campaigns");
    const r = await ok(c, GARANTIR, { campanhas: [{ nome: "Volta às aulas", intervalo_segundos: 600 }] });
    expect(r.campanhas[0]).toMatchObject({ desfecho: "recusado" });
    expect(r.campanhas[0]!.motivo).toMatch(/já saiu do rascunho \(enviando\).*pela tela.*outro nome/s);
    expect(retrato(c, "campaigns")).toBe(antes);
  });

  it("⭐ as recusas de VELOCIDADE e de CONTEÚDO da rota chegam com a frase da tela, e um item recusado não derruba o outro", async () => {
    const c = await preparar();
    const r = await ok(c, GARANTIR, {
      campanhas: [
        { ...RASCUNHO, nome: "Rápida no QR", velocidade: "rapida" },
        { ...RASCUNHO, nome: "Modelo no QR", texto: undefined, modelo: { nome: "boas_vindas", idioma: "pt_BR" } },
        { ...RASCUNHO, nome: "Texto no oficial", numero: "Oficial" },
        RASCUNHO,
      ],
    });
    const [rapida, modelo, oficial, certa] = r.campanhas;
    expect(rapida!.motivo).toMatch(/Envio rápido é só do número oficial/);
    expect(modelo!.motivo).toMatch(/Número por QR envia texto livre/);
    expect(oficial!.motivo).toMatch(/Número oficial só envia campanha com modelo aprovado/);
    expect(certa).toMatchObject({ desfecho: "criou" });
    expect(c.tabela("campaigns").map((x) => x.name)).toEqual(["Volta às aulas"]);
  });

  it("a recusa ensina: sem número, sem base legal, interesse legítimo sem LIA, número que não existe", async () => {
    const c = await preparar();
    const r = await ok(c, GARANTIR, {
      campanhas: [
        { nome: "Sem número", texto: "Oi", base_legal: "consentimento" },
        { nome: "Sem base", numero: "Recepção", texto: "Oi" },
        { nome: "Sem LIA", numero: "Recepção", texto: "Oi", base_legal: "interesse_legitimo" },
        { nome: "Número errado", numero: "Filial", texto: "Oi", base_legal: "consentimento" },
      ],
    });
    const motivos = r.campanhas.map((x) => x.motivo);
    expect(motivos[0]).toMatch(/`numero`/);
    expect(motivos[1]).toMatch(/`base_legal`.*consentimento.*interesse_legitimo/);
    expect(motivos[2]).toMatch(/referencia_lia.*LIA/s);
    expect(motivos[3]).toMatch(/não achei o número «Filial».*«Recepção»/);
    expect(c.tabela("campaigns")).toHaveLength(0);
    expect(acoes()).toHaveLength(0);
  });

  it("dois rascunhos com o mesmo nome: a recusa pede o `id`, e com ele edita o certo", async () => {
    const c = await preparar();
    await ok(c, GARANTIR, { campanhas: [RASCUNHO] });
    const primeira = c.tabela("campaigns")[0]!;
    c.tabela("campaigns").push({ ...primeira, id: "0f000000-0000-4000-8000-000000000009" });
    const r = await ok(c, GARANTIR, { campanhas: [{ nome: "Volta às aulas", descricao: "dezembro" }] });
    expect(r.campanhas[0]!.motivo).toMatch(/2 rascunhos.*`id`/s);
    const r2 = await ok(c, GARANTIR, { campanhas: [{ nome: "Volta às aulas", id: primeira.id, descricao: "dezembro" }] });
    expect(r2.campanhas[0]).toMatchObject({ desfecho: "atualizou", id: primeira.id });
    expect(c.tabela("campaigns").map((x) => x.description ?? null)).toEqual(["dezembro", null]);
  });

  it("⭐ filtro por organização: a campanha de OUTRA empresa com o mesmo nome não é achada nem tocada", async () => {
    const c = await preparar();
    c.tabela("campaigns").push({
      id: "0f000000-0000-4000-8000-000000000001",
      organization_id: OUTRA_ORG,
      name: "Volta às aulas",
      status: "draft",
      message_body: "da outra",
      content_version: 1,
      created_at: "2026-01-01T00:00:00Z",
    });
    const antes = JSON.stringify(c.tabela("campaigns")[0]);
    expect(await ok(c, GARANTIR, { campanhas: [RASCUNHO] })).toMatchObject({ criados: 1 });
    expect(JSON.stringify(c.tabela("campaigns")[0])).toBe(antes);
    expect(c.tabela("campaigns").filter((x) => x.organization_id === ORG)).toHaveLength(1);
    const visto = await ok(c, VER, {});
    expect((visto.campanhas as Array<Record<string, unknown>>).map((x) => x.texto)).toEqual([RASCUNHO.texto]);
  });

  it("⭐ empresa de demonstração: o rascunho é recusado com a frase da trava; os textos salvos valem", async () => {
    const c = await preparar({ demonstracao: true });
    const r = await ok(c, GARANTIR, {
      campanhas: [RASCUNHO],
      textos_salvos: [{ nome: "Convite de turma nova", texto: "Oi, {{nome}}! Abrimos uma turma nova." }],
    });
    expect(r.campanhas[0]!.motivo).toContain(FRASE_DA_DEMONSTRACAO);
    expect(r.textos_salvos[0]).toMatchObject({ desfecho: "criou" });
    expect(c.tabela("campaigns")).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------

describe("os textos salvos (POST, PATCH e DELETE de campaign-templates)", () => {
  it("cria, reexecuta sem escrever, reescreve o texto pelo nome e tira da lista", async () => {
    const c = await preparar();
    const TEXTO = { nome: "Convite de turma nova", texto: "Oi, {{nome}}! Abrimos uma turma nova." };
    expect(await ok(c, GARANTIR, { textos_salvos: [TEXTO] })).toMatchObject({ criados: 1 });
    expect(c.tabela("campaign_templates")[0]).toMatchObject({ organization_id: ORG, name: TEXTO.nome, body: TEXTO.texto, created_by: AUTOR });

    const antes = retrato(c, "campaign_templates");
    expect(await ok(c, GARANTIR, { textos_salvos: [{ ...TEXTO, nome: "convite de turma NOVA" }] })).toMatchObject({ ja_estavam: 1 });
    expect(retrato(c, "campaign_templates")).toBe(antes);

    const r = await ok(c, GARANTIR, { textos_salvos: [{ nome: TEXTO.nome, texto: "Oi! Turma nova aberta." }] });
    expect(r.textos_salvos[0]).toMatchObject({ desfecho: "atualizou", mudancas: ["texto"] });
    expect(c.tabela("campaign_templates")).toHaveLength(1);
    expect(c.tabela("campaign_templates")[0]).toMatchObject({ name: TEXTO.nome, body: "Oi! Turma nova aberta." });

    expect((await ok(c, GARANTIR, { tirar_textos_salvos: [TEXTO.nome] })).tirados).toEqual([
      expect.objectContaining({ desfecho: "tirou" }),
    ]);
    expect(c.tabela("campaign_templates")).toHaveLength(0);
    expect((await ok(c, GARANTIR, { tirar_textos_salvos: [TEXTO.nome] })).tirados).toEqual([
      expect.objectContaining({ desfecho: "ja_nao_estava" }),
    ]);
  });

  it("não tira o texto salvo de outra empresa, e recusa o mesmo nome em garantir e tirar", async () => {
    const c = await preparar();
    c.tabela("campaign_templates").push({ id: "t-outra", organization_id: OUTRA_ORG, name: "Convite", body: "da outra" });
    expect((await ok(c, GARANTIR, { tirar_textos_salvos: ["Convite"] })).tirados![0]).toMatchObject({ desfecho: "ja_nao_estava" });
    expect(c.tabela("campaign_templates")).toHaveLength(1);
    const r = await ok(c, GARANTIR, { textos_salvos: [{ nome: "Convite", texto: "Oi" }], tirar_textos_salvos: ["convite"] });
    expect(r.textos_salvos[0]!.motivo).toMatch(/Escolha um dos dois/);
  });

  it("pedido vazio é recusado ensinando as listas", async () => {
    const c = await preparar();
    expect(await recusa(c, GARANTIR, {})).toMatch(/`campanhas`.*`textos_salvos`.*plataforma_ver_campanhas_de_whatsapp/s);
  });
});

// ---------------------------------------------------------------------------

describe("a lista de exclusão (POST de campaign-suppressions)", () => {
  it("guarda o telefone em HASH com o final, audita sem o telefone, e a resposta não traz o número inteiro", async () => {
    const c = await preparar();
    const r = await ok(c, EXCLUIR, { numeros: [{ telefone: "+55 31 900000002", motivo: "pediu para não receber" }] });
    expect(r).toMatchObject({ criados: 1, ja_estavam: 0, recusados: 0 });
    expect(JSON.stringify(r)).not.toMatch(/900000002/);
    expect(c.tabela("campaign_suppressions")[0]).toMatchObject({
      organization_id: ORG,
      recipient_address_hash: hashDoEndereco("+5531900000002"),
      address_tail: "0002",
      reason: "pediu para não receber",
      source: "manual",
      created_by: AUTOR,
    });
    const trilha = acoes().filter((a) => a.action === "campaign.suppression_added");
    expect(trilha).toHaveLength(1);
    expect(trilha[0]!.metadata).toEqual({ final: "0002", via: "mcp_plataforma" });
  });

  it("⭐ REEXECUÇÃO: o mesmo telefone, escrito de outro jeito, é `ja_estava` sem escrever", async () => {
    const c = await preparar();
    await ok(c, EXCLUIR, { numeros: [{ telefone: "+55 31 900000002" }] });
    const antes = retrato(c, "campaign_suppressions");
    vi.mocked(audit).mockClear();
    expect(await ok(c, EXCLUIR, { numeros: [{ telefone: "+55 (31) 90000-0002" }] })).toMatchObject({ criados: 0, ja_estavam: 1 });
    expect(retrato(c, "campaign_suppressions")).toBe(antes);
    expect(acoes()).toHaveLength(0);
  });

  it("a recusa ensina: telefone fora do formato e contato de outra empresa; os outros números entram", async () => {
    const c = await preparar();
    c.tabela("contacts").push({ id: "0c100000-0000-4000-8000-000000000001", organization_id: OUTRA_ORG });
    const r = await ok(c, EXCLUIR, {
      numeros: [
        { telefone: "sem-numero-aqui" },
        { telefone: "+55 31 900000001", contato_id: "0c100000-0000-4000-8000-000000000001" },
        { telefone: "+55 31 900000003" },
      ],
    });
    const numeros = r.numeros as Array<Record<string, unknown>>;
    expect(numeros[0]!.motivo).toMatch(/DDI e DDD/);
    expect(numeros[1]!.motivo).toMatch(/não é um contato deste cliente/);
    expect(numeros[2]).toMatchObject({ desfecho: "criou", final: "0003" });
    expect(c.tabela("campaign_suppressions")).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------

describe("ver e a prévia (GETs e POST de campaigns/preview)", () => {
  it("lista as campanhas, os textos salvos e a lista de exclusão só com o final do telefone", async () => {
    const c = await preparar();
    await ok(c, GARANTIR, { campanhas: [RASCUNHO], textos_salvos: [{ nome: "Convite", texto: "Oi" }] });
    await ok(c, EXCLUIR, { numeros: [{ telefone: "+55 31 900000002" }] });
    const r = await ok(c, VER, {});
    expect(r.broadcast_contratado).toBe(true);
    expect(r.campanhas[0]).toMatchObject({ nome: "Volta às aulas", estado: "rascunho", editavel_pelo_mcp: true, base_legal: "consentimento", tem_publico: true });
    expect(r.textos_salvos).toEqual([expect.objectContaining({ nome: "Convite", texto: "Oi" })]);
    expect(r.lista_de_exclusao).toMatchObject({ total: 1, ultimos: [expect.objectContaining({ final: "0002" })] });
    expect(JSON.stringify(r)).not.toMatch(/900000002/);
    expect(estado.previas).toHaveLength(0);
  });

  it("⭐ a prévia pelo público: a conta da preparação, nesta organização, sem gravar e sem nome de contato", async () => {
    const c = await preparar();
    const antes = retrato(c, "campaigns", "campaign_recipients");
    const r = await ok(c, VER, { previa: { publico: { com_alguma_tag: ["Lista de Outubro"] }, texto: "Oi, {{nome}}" } });
    expect(r.previa).toMatchObject({ total: 12, elegiveis: 9, excluidos: 3, nada_foi_gravado: true });
    expect((r.previa as unknown as { motivos: unknown[] }).motivos).toEqual(
      expect.arrayContaining([expect.objectContaining({ motivo: "suprimido", quantos: 1, texto: "Está na lista de exclusão de campanhas" })]),
    );
    expect(JSON.stringify(r)).not.toMatch(/Ana Exemplo|amostra/);
    expect(estado.previas[0]).toMatchObject({ organizationId: ORG, corpo: "Oi, {{nome}}", filtro: expect.objectContaining({ com_alguma_tag: ["lista de outubro"] }) });
    expect(retrato(c, "campaigns", "campaign_recipients")).toBe(antes);
  });

  it("a prévia de um rascunho usa o público gravado nele e se ignora na conta de \"já em campanha\"", async () => {
    const c = await preparar();
    await ok(c, GARANTIR, { campanhas: [RASCUNHO] });
    const id = c.tabela("campaigns")[0]!.id;
    await ok(c, VER, { previa: { campanha: "volta as aulas" } });
    expect(estado.previas[0]).toMatchObject({ organizationId: ORG, campanhaId: id, corpo: RASCUNHO.texto });
  });

  it("a prévia sem recorte é recusada com a frase da tela", async () => {
    const c = await preparar();
    expect(await recusa(c, VER, { previa: {} })).toMatch(/previa.campanha.*previa.publico/s);
    expect(await recusa(c, VER, { previa: { publico: {} } })).toMatch(/pelo menos um critério/);
    expect(estado.previas).toHaveLength(0);
  });
});

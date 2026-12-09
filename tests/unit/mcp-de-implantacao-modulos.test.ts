/**
 * FORK MIA (MIA-759, dívida M4) — O PASSO 2 DE TODA IMPLANTAÇÃO PELO MCP:
 * `plataforma_listar_modulos` e `plataforma_liberar_modulo`
 * (docs/fork/mcp-de-implantacao.md, seção 2).
 *
 * Até aqui a lista era a única ferramenta do MCP sem teste, e a de liberar só
 * tinha o do aviso do plano (`mcp-de-implantacao-cobranca.test.ts`). Os dois
 * defeitos que este arquivo prende:
 *
 * - a lista não trazia `crm_b2b`, que `liberar_modulo` aceita, e a recusa da
 *   chave desconhecida manda justamente olhar a lista;
 * - `liberar: false` respondia igual tirando ou não tirando nada: quem repete a
 *   implantação não sabia se o módulo saiu ou se nunca esteve lá pela Time.
 *
 * O dublê imita o PostgREST num ponto que importa aqui: o UPDATE só devolve as
 * linhas quando a cadeia pede `.select(...)`; sem ele, `data` vem nulo.
 *
 * Nenhum dado daqui é de cliente real: "Academia Alfa" e ids fixos.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));

import { FERRAMENTA_POR_NOME } from "@/lib/mcp-plataforma/ferramentas";
import { MODULO_DOS_LEADS_DA_META } from "@/lib/leads-da-meta/modulo";
import { MODULOS } from "@/lib/modulos/vendaveis";
import { MODULOS_DO_PLANO, ROTULO_DO_MODULO_DO_PLANO } from "@/lib/planos-mia/catalogo";
import { argumentosLivres, bancoLivre, filtroLivre, operacaoLivre, type CadeiaLivre, type RespostaLivre } from "@/tests/helpers/banco-livre";

/** A "Academia Alfa", empresa fictícia. */
const ORG = "00000000-0000-4000-8000-0000000007a1";
const AUTOR = "00000000-0000-4000-8000-0000000007a2";
const LIBERACAO = "00000000-0000-4000-8000-0000000007a3";

interface Estado {
  /** As liberações vivas pela Time que o UPDATE alcança. */
  vivas: Array<{ id: string }>;
  modulosDoPlano: string[];
  erroNoInsert: RespostaLivre["error"];
  erroNoUpdate: RespostaLivre["error"];
}
let e: Estado;

beforeEach(() => {
  e = { vivas: [], modulosDoPlano: [], erroNoInsert: null, erroNoUpdate: null };
});

function responder(c: CadeiaLivre): RespostaLivre {
  if (c.tabela !== "mia_modulos_contratados") return { data: [] };
  const op = operacaoLivre(c);
  if (op === "insert") return { data: null, error: e.erroNoInsert };
  if (op === "update") {
    if (e.erroNoUpdate) return { data: null, error: e.erroNoUpdate };
    const pediuDeVolta = c.passos.some((p) => p.metodo === "select");
    return { data: pediuDeVolta ? e.vivas : null, error: null };
  }
  return { data: [] };
}

const banco = () =>
  bancoLivre(responder, (nome) => {
    if (nome === "fn_mia_modulos_do_plano") return { data: e.modulosDoPlano };
    return {};
  });

type Banco = ReturnType<typeof banco>;

const chamar = (nome: string, b: Banco, args: Record<string, unknown>) =>
  FERRAMENTA_POR_NOME.get(nome)!.handler(
    { admin: b.cliente as never, autorUserId: AUTOR, tokenId: "tok", requestId: "req" },
    args,
  ) as Promise<Record<string, unknown>>;

interface Entrada {
  chave: string;
  rotulo: string;
  descricao: string;
  telas: string[];
  exige_o_modulo_da_instalacao?: boolean;
}
const listar = async (b: Banco = banco()) => ((await chamar("plataforma_listar_modulos", b, {})) as { modulos: Entrada[] }).modulos;

const liberar = (b: Banco, modulo: string, liberarOuTirar: boolean, motivo?: string) =>
  chamar("plataforma_liberar_modulo", b, {
    organization_id: ORG,
    modulo,
    liberar: liberarOuTirar,
    ...(motivo ? { motivo } : {}),
  });

const updateDe = (b: Banco) => b.cadeias.find((c) => c.tabela === "mia_modulos_contratados" && operacaoLivre(c) === "update");
const insertDe = (b: Banco) => b.cadeias.find((c) => c.tabela === "mia_modulos_contratados" && operacaoLivre(c) === "insert");

describe("plataforma_listar_modulos: o catálogo do passo 2", () => {
  it("traz toda chave de MODULOS, na ordem, com rótulo, descrição e telas, sem a marca da instalação", async () => {
    const lista = await listar();
    expect(lista.slice(0, MODULOS.length)).toEqual(
      MODULOS.map((m) => ({ chave: m.chave, rotulo: m.rotulo, descricao: m.descricao, telas: m.telas })),
    );
  });

  it("⭐ traz crm_b2b depois deles, com exige_o_modulo_da_instalacao e nenhuma tela", async () => {
    const lista = await listar();
    expect(lista).toHaveLength(MODULOS.length + 1);
    expect(lista[MODULOS.length]).toEqual({
      chave: "crm_b2b",
      rotulo: ROTULO_DO_MODULO_DO_PLANO.crm_b2b.rotulo,
      descricao: ROTULO_DO_MODULO_DO_PLANO.crm_b2b.descricao,
      telas: [],
      exige_o_modulo_da_instalacao: true,
    });
  });

  it("⭐ toda chave que liberar_modulo aceita está na lista, e só ela", async () => {
    const chaves = (await listar()).map((m) => m.chave);
    const candidatas = new Set([...MODULOS.map((m) => m.chave), ...MODULOS_DO_PLANO, MODULO_DOS_LEADS_DA_META, "prospeccao", "crm"]);
    for (const chave of candidatas) {
      const aceita = await liberar(banco(), chave, true).then(
        () => true,
        (erro: Error) => {
          expect(erro.message, chave).toMatch(/módulo desconhecido/);
          return false;
        },
      );
      expect(aceita, chave).toBe(chaves.includes(chave));
    }
  });

  it("a descrição diz quando o crm_b2b vale", () => {
    const f = FERRAMENTA_POR_NOME.get("plataforma_listar_modulos")!;
    expect(f.description).toMatch(/crm_b2b/);
    expect(f.description).toMatch(/módulo da instalação ligado/);
    expect(f.operacao).toBeNull();
  });

  it("não toca o banco", async () => {
    const b = banco();
    await listar(b);
    expect(b.cadeias).toHaveLength(0);
    expect(b.rpcs).toHaveLength(0);
  });
});

describe("plataforma_liberar_modulo com liberar: true (Academia Alfa)", () => {
  it("insere com a empresa, o módulo, a nota e granted_by o autor", async () => {
    const b = banco();
    const r = await liberar(b, "disparador", true, "comprou o Broadcast");
    expect(r).toEqual({ modulo: "disparador", liberado: true, origem: "pela Time" });
    expect(argumentosLivres(insertDe(b)!, "insert")?.[0]).toEqual({
      organization_id: ORG,
      modulo: "disparador",
      granted_by: AUTOR,
      note: "comprou o Broadcast",
    });
    expect(updateDe(b)).toBeUndefined();
  });

  it("o 23505 (já liberado) responde ja_estava: true", async () => {
    e.erroNoInsert = { code: "23505", message: "duplicate key value" };
    const r = await liberar(banco(), "email_marketing", true);
    expect(r).toMatchObject({ modulo: "email_marketing", liberado: true, ja_estava: true, origem: "pela Time" });
  });

  it("outro erro do banco recusa", async () => {
    e.erroNoInsert = { code: "42501", message: "permission denied" };
    await expect(liberar(banco(), "disparador", true)).rejects.toThrow(/não consegui liberar o módulo/);
  });
});

describe("plataforma_liberar_modulo com liberar: false (Academia Alfa)", () => {
  it("o update grava revoked_at e revoked_by, filtrando a empresa, o módulo e a liberação viva", async () => {
    e.vivas = [{ id: LIBERACAO }];
    const b = banco();
    await liberar(b, "disparador", false);
    const u = updateDe(b)!;
    const gravado = argumentosLivres(u, "update")?.[0] as { revoked_at: string; revoked_by: string };
    expect(gravado.revoked_by).toBe(AUTOR);
    expect(Number.isNaN(Date.parse(gravado.revoked_at))).toBe(false);
    expect(filtroLivre(u, "eq", "organization_id")).toBe(ORG);
    expect(filtroLivre(u, "eq", "modulo")).toBe("disparador");
    expect(filtroLivre(u, "is", "revoked_at")).toBeNull();
    expect(insertDe(b)).toBeUndefined();
  });

  it("⭐ nenhuma linha mudou: ja_estava: true", async () => {
    e.vivas = [];
    const r = await liberar(banco(), "disparador", false);
    expect(r).toEqual({ modulo: "disparador", liberado: false, ja_estava: true, origem: "pela Time" });
  });

  it("uma linha mudou: sem ja_estava", async () => {
    e.vivas = [{ id: LIBERACAO }];
    const r = await liberar(banco(), "disparador", false);
    expect(r).toEqual({ modulo: "disparador", liberado: false, origem: "pela Time" });
  });

  it("o aviso do plano continua nos dois casos", async () => {
    e.modulosDoPlano = ["email_marketing"];
    e.vivas = [];
    const semNada = await liberar(banco(), "email_marketing", false);
    expect(semNada).toMatchObject({ ja_estava: true, aviso: expect.stringMatching(/continua ligado pelo plano/) });
    expect(semNada.aviso).toMatch(/^Não havia liberação pela Time/);
    expect(semNada.aviso).not.toMatch(/saiu/);
    e.vivas = [{ id: LIBERACAO }];
    const tirou = await liberar(banco(), "email_marketing", false);
    expect(tirou).not.toHaveProperty("ja_estava");
    expect(tirou.aviso).toMatch(/continua ligado pelo plano/);
    expect(tirou.aviso).toMatch(/^A liberação pela Time saiu/);
  });

  it("erro do banco recusa", async () => {
    e.erroNoUpdate = { code: "42501", message: "permission denied" };
    await expect(liberar(banco(), "disparador", false)).rejects.toThrow(/não consegui tirar o módulo/);
  });

  it("a descrição diz que tirar sem efeito responde ja_estava", () => {
    expect(FERRAMENTA_POR_NOME.get("plataforma_liberar_modulo")!.description).toContain(
      "Tirar o que não estava liberado pela Time responde `ja_estava: true` e não grava nada.",
    );
  });
});

describe("chave desconhecida", () => {
  it("recusada antes de tocar o banco, nas duas direções", async () => {
    for (const direcao of [true, false]) {
      const b = banco();
      await expect(liberar(b, "prospeccao", direcao)).rejects.toThrow(/módulo desconhecido: prospeccao\. Use plataforma_listar_modulos/);
      expect(b.cadeias, String(direcao)).toHaveLength(0);
      expect(b.rpcs, String(direcao)).toHaveLength(0);
    }
  });
});

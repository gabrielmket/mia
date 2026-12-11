/**
 * O CNPJ ALFANUMÉRICO ACHA A EMPRESA NA BUSCA E NAS IMPORTAÇÕES DO MCP (MIA-715).
 *
 * A Receita emite CNPJ com letras desde julho de 2026, e a gravação já o guarda
 * desde a 9184 (MIA-710): 14 posições, maiúsculas, sem pontuação. Mas quem
 * PROCURAVA a empresa pelo CNPJ ainda tirava tudo o que não era dígito
 * (`apenasDigitos`, `replace(/\D/g, "")`): `12.ABC.345/01DE-35` virava
 * `1234501 35` e não achava nada. Eram cinco lugares:
 *
 *   - a busca `q` da lista de empresas (`casaComABusca`, `lib/empresas/lista.ts`)
 *     e a do seletor (`GET /api/v1/empresas?simples=1`);
 *   - a empresa achada pelo CNPJ nas importações de contatos, negócios,
 *     obrigações e vínculos do MCP.
 *
 * Todos passam a usar a forma da 9184 (`formaDoCnpj`, `lib/empresas/formato.ts`),
 * sem conferir o dígito verificador. E o CNPJ só de dígitos continua achando
 * como antes.
 *
 * A busca da rota do upstream (`listCompaniesHandler`, `GET /api/v1/companies`)
 * já casava: ela procura com `ilike` (sem diferença de caixa) na coluna com
 * máscara e na normalizada. O teste fixa isso, para ninguém "consertar" o que
 * funciona.
 *
 * Só CNPJ fictício: o exemplo da Nota Técnica da Receita (`12.ABC.345/01DE-35`)
 * e o numérico dos testes de `normalizeCnpj` (`11.222.333/0001-81`). Empresas
 * fictícias, telefone +55 31 900000002, e-mails `@exemplo.invalid`.
 *
 *     npx vitest run tests/unit/cnpj-alfanumerico-na-busca-e-nas-importacoes.test.ts
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { AUTOR, ORG, TOKEN, organizacaoDeTeste, type BancoDaMigracao } from "../helpers/banco-da-migracao";

let banco: BancoDaMigracao;

vi.mock("@/lib/audit", async (original) => ({
  ...(await original<typeof import("@/lib/audit")>()),
  audit: async () => undefined,
}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => banco.cliente }));

const { importarContatos } = await import("@/lib/mcp-plataforma/importacao/contatos");
const { importarNegocios } = await import("@/lib/mcp-plataforma/importacao/negocios");
const { vincularPessoasAEmpresas } = await import("@/lib/mcp-plataforma/importacao/vinculos");
const { garantirObrigacoesEmLote } = await import("@/lib/implantacao/obrigacoes");
const { casaComABusca } = await import("@/lib/empresas/lista");
const { trechoDeCnpjNaBusca } = await import("@/lib/empresas/formato");
const { listCompaniesHandler } = await import("@/lib/crm-b2b/companies-handler");

const ALFA = "12ABC34501DE35";
const NUMERICO = "11222333000181";
const ACADEMIA = "00000000-0000-4000-8000-00000000f715";
const CONSTRUTORA = "00000000-0000-4000-8000-00000000f716";

/** As formas em que alguém escreve o mesmo alfanumérico. */
const FORMAS_DO_ALFA = ["12.ABC.345/01DE-35", "12.abc.345/01de-35", "12ABC34501DE35", "12abc34501de35", " 12 ABC 345 01DE 35 "];

const ctx = () => ({ admin: banco.cliente as never, autorUserId: AUTOR, tokenId: TOKEN, requestId: "req-715" });

beforeEach(() => {
  banco = organizacaoDeTeste();
  banco.tabela("companies").push(
    { id: ACADEMIA, organization_id: ORG, trade_name: "Academia Alfa", legal_name: null, cnpj: null, normalized_cnpj: ALFA, extra: null },
    { id: CONSTRUTORA, organization_id: ORG, trade_name: "Construtora Delta", legal_name: null, cnpj: null, normalized_cnpj: NUMERICO, extra: null },
  );
});

describe("a busca da lista de empresas (casaComABusca)", () => {
  const academia = { nome: "Academia Alfa", razao_social: null, cnpj: ALFA };
  const construtora = { nome: "Construtora Delta", razao_social: null, cnpj: NUMERICO };

  it.each(FORMAS_DO_ALFA)("acha o alfanumérico escrito como %j", (busca) => {
    expect(casaComABusca(academia, busca)).toBe(true);
    expect(casaComABusca(construtora, busca)).toBe(false);
  });

  it("acha por um trecho do alfanumérico, com ou sem máscara", () => {
    expect(casaComABusca(academia, "12.abc")).toBe(true);
    expect(casaComABusca(academia, "01de-35")).toBe(true);
    expect(casaComABusca(academia, "345/01DE")).toBe(true);
  });

  it("o só de dígitos acha como antes: inteiro, com máscara e por trecho", () => {
    expect(casaComABusca(construtora, "11.222.333/0001-81")).toBe(true);
    expect(casaComABusca(construtora, NUMERICO)).toBe(true);
    expect(casaComABusca(construtora, "333/0001")).toBe(true);
    expect(casaComABusca(academia, "11.222.333/0001-81")).toBe(false);
  });

  it("nome continua achando pelo nome, e nome sem dígito não procura no CNPJ", () => {
    expect(casaComABusca(academia, "academia")).toBe(true);
    expect(trechoDeCnpjNaBusca("abc")).toBe("");
    expect(casaComABusca(academia, "abc"), "`abc` é trecho do CNPJ, mas não é busca de CNPJ").toBe(false);
    expect(trechoDeCnpjNaBusca("12")).toBe("");
  });
});

describe("a busca da rota do upstream (listCompaniesHandler) já casa o alfanumérico", () => {
  /** `ilike` como o Postgres: `%` é qualquer coisa, sem diferença de caixa. */
  function casaIlike(valor: unknown, padrao: string): boolean {
    if (typeof valor !== "string") return false;
    const re = padrao
      .split("%")
      .map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
      .join(".*");
    return new RegExp(`^${re}$`, "i").test(valor);
  }

  /** Banco falso só do SELECT da lista: aplica o `or(...ilike...)` às linhas. */
  function bancoDaLista() {
    const linhas = [
      { id: ACADEMIA, organization_id: ORG, trade_name: "Academia Alfa", legal_name: null, cnpj: "12.ABC.345/01DE-35", normalized_cnpj: ALFA },
      { id: CONSTRUTORA, organization_id: ORG, trade_name: "Construtora Delta", legal_name: null, cnpj: "11.222.333/0001-81", normalized_cnpj: NUMERICO },
    ];
    let filtro: (l: Record<string, unknown>) => boolean = () => true;
    const consulta = {
      select: () => consulta,
      eq: () => consulta,
      order: () => consulta,
      limit: () => consulta,
      or: (expr: string) => {
        const termos = expr.split(",").map((t) => {
          const [coluna, operador, ...resto] = t.split(".");
          if (operador !== "ilike") throw new Error(`operador inesperado: ${operador}`);
          return { coluna: coluna!, padrao: resto.join(".") };
        });
        filtro = (l) => termos.some((t) => casaIlike(l[t.coluna], t.padrao));
        return consulta;
      },
      then: (ok: (r: { data: unknown[]; error: null }) => unknown) => ok({ data: linhas.filter(filtro), error: null }),
    };
    return { from: () => consulta } as unknown as SupabaseClient;
  }

  const CTX = {
    organization_id: ORG,
    actor: { type: "user" as const, id: AUTOR, role: "manager" as const },
    requestId: "req-715",
    idioma: "pt-BR" as const,
  };

  it.each(["12.ABC.345/01DE-35", "12.abc.345/01de-35", "12ABC34501DE35", "12abc34501de35"])("acha %j", async (busca) => {
    const r = await listCompaniesHandler(bancoDaLista(), CTX as never, { search: busca });
    expect(r.companies.map((c) => (c as { id: string }).id)).toEqual([ACADEMIA]);
  });

  it("o só de dígitos acha como antes", async () => {
    for (const busca of ["11.222.333/0001-81", NUMERICO]) {
      const r = await listCompaniesHandler(bancoDaLista(), CTX as never, { search: busca });
      expect(r.companies.map((c) => (c as { id: string }).id)).toEqual([CONSTRUTORA]);
    }
  });
});

describe("importar contatos: a empresa achada pelo CNPJ", () => {
  it.each(["12.abc.345/01de-35", "12ABC34501DE35"])("o alfanumérico %j liga o contato à empresa", async (cnpj) => {
    const r = await importarContatos(ctx(), {
      organization_id: ORG,
      origem: "crm-antigo",
      contatos: [{ nome: "Ana Exemplo", telefone: "+55 31 900000002", empresa: { cnpj, cargo: "Compradora" } }],
    });
    expect(r, JSON.stringify(r.itens)).toMatchObject({ criou: 1, recusou: 0 });
    const ana = banco.tabela("contacts").find((c) => c.organization_id === ORG && c.phone_number === "+5531900000002");
    expect(ana?.empresa_id, "só dígitos virava 9 posições e o CNPJ era ignorado").toBe(ACADEMIA);
  });

  it("o só de dígitos liga como antes", async () => {
    const r = await importarContatos(ctx(), {
      organization_id: ORG,
      origem: "crm-antigo",
      contatos: [{ nome: "Bruno Teste", email: "bruno.teste@exemplo.invalid", empresa: { cnpj: "11.222.333/0001-81" } }],
    });
    expect(r, JSON.stringify(r.itens)).toMatchObject({ criou: 1, recusou: 0 });
    expect(banco.tabela("contacts").find((c) => c.email === "bruno.teste@exemplo.invalid")?.empresa_id).toBe(CONSTRUTORA);
  });
});

describe("importar negócios: a empresa achada pelo CNPJ", () => {
  const negocio = (id: string, empresa_cnpj: string) => ({
    id_de_origem: id,
    titulo: `Pedido ${id}`,
    funil: "Comercial",
    etapa: "Proposta enviada",
    empresa_cnpj,
  });

  it("o alfanumérico (com máscara e em caixa baixa) liga o negócio à empresa", async () => {
    const r = await importarNegocios(ctx(), { organization_id: ORG, origem: "crm-antigo", negocios: [negocio("n-715", "12.abc.345/01de-35")] });
    expect(r, JSON.stringify(r.itens)).toMatchObject({ criou: 1, recusou: 0 });
    expect(banco.tabela("crm_leads").find((l) => l.external_id === "n-715")?.empresa_id).toBe(ACADEMIA);
  });

  it("o só de dígitos liga como antes", async () => {
    const r = await importarNegocios(ctx(), { organization_id: ORG, origem: "crm-antigo", negocios: [negocio("n-716", "11.222.333/0001-81")] });
    expect(r, JSON.stringify(r.itens)).toMatchObject({ criou: 1, recusou: 0 });
    expect(banco.tabela("crm_leads").find((l) => l.external_id === "n-716")?.empresa_id).toBe(CONSTRUTORA);
  });
});

describe("garantir obrigações: a empresa achada pelo CNPJ", () => {
  const obrigacao = (empresa_cnpj: string) => ({ tipo: "Alvará de funcionamento", categoria: "documento", empresa_cnpj });

  it("o alfanumérico (com máscara e em caixa baixa) liga a obrigação à empresa", async () => {
    const r = await garantirObrigacoesEmLote(ctx() as never, { organization_id: ORG, origem: "crm-antigo", obrigacoes: [obrigacao("12.abc.345/01de-35")] });
    expect(r, JSON.stringify(r)).toMatchObject({ recusou: 0 });
    expect(banco.tabela("mia_obrigacoes").map((o) => o.empresa_id)).toEqual([ACADEMIA]);
  });

  it("o só de dígitos liga como antes", async () => {
    const r = await garantirObrigacoesEmLote(ctx() as never, { organization_id: ORG, origem: "crm-antigo", obrigacoes: [obrigacao("11.222.333/0001-81")] });
    expect(r, JSON.stringify(r)).toMatchObject({ recusou: 0 });
    expect(banco.tabela("mia_obrigacoes").map((o) => o.empresa_id)).toEqual([CONSTRUTORA]);
  });
});

describe("vincular pessoas a empresas: a empresa achada pelo CNPJ", () => {
  beforeEach(() => {
    banco.tabela("contacts").push({
      id: "00000000-0000-4000-8000-00000000c715",
      organization_id: ORG,
      name: "Pessoa de Teste",
      phone_number: "+5531900000002",
      email: null,
      email_normalized: null,
      person_id: null,
      empresa_id: null,
      is_anonymized: false,
      is_merged_into: null,
    });
  });

  it("o alfanumérico (com máscara e em caixa baixa) liga a pessoa à empresa", async () => {
    const r = await vincularPessoasAEmpresas(ctx(), {
      organization_id: ORG,
      origem: "crm-antigo",
      vinculos: [{ contato_telefone: "+55 31 900000002", empresa_cnpj: "12.abc.345/01de-35", papel: "Decisor" }],
    });
    expect(r, JSON.stringify(r.itens)).toMatchObject({ criou: 1, recusou: 0 });
    expect(banco.tabela("company_people").map((v) => v.company_id)).toEqual([ACADEMIA]);
  });

  it("o só de dígitos liga como antes", async () => {
    const r = await vincularPessoasAEmpresas(ctx(), {
      organization_id: ORG,
      origem: "crm-antigo",
      vinculos: [{ contato_telefone: "+55 31 900000002", empresa_cnpj: "11.222.333/0001-81" }],
    });
    expect(r, JSON.stringify(r.itens)).toMatchObject({ criou: 1, recusou: 0 });
    expect(banco.tabela("company_people").map((v) => v.company_id)).toEqual([CONSTRUTORA]);
  });
});

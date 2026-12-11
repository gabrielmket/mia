/**
 * FORK MIA (MIA-613) · O MCP DE PLATAFORMA NÃO MEXE NO DINHEIRO DO CLIENTE.
 *
 * As 13 rotas da comanda, dos lançamentos, da fidelidade e dos honorários saíram de
 * `AINDA_SEM_CLASSE` como `dia_a_dia` (`lib/mcp-plataforma/cobertura-das-rotas.ts`): abrir,
 * finalizar, estornar e faturar comanda, lançar, pagar parcela e dar ponto são do caixa do
 * cliente, de uma pessoa da empresa. A classe sozinha não impede uma ferramenta futura de
 * chamar a mesma função do banco. Esta cerca impede: nenhum arquivo de `lib/mcp-plataforma`
 * chama as funções que movem dinheiro nem escreve nas tabelas do caixa, e nenhuma ferramenta
 * tem nome de comanda, estorno, faturamento, parcela paga, fidelidade ou honorário.
 *
 * O que a implantação monta no financeiro (contas, formas de pagamento, plano de contas) é
 * `plataforma_garantir_catalogo_financeiro` (MIA-539), e escreve em outras tabelas.
 *
 * Banco nenhum: lê arquivo e a lista de ferramentas.
 */
import { readFileSync } from "node:fs";

import { describe, expect, it, vi } from "vitest";

import { arquivosDeCodigo, caminhoRelativo } from "./helpers/varrer-codigo";

vi.mock("@/lib/audit", () => ({
  audit: vi.fn(async () => undefined),
  auditForOrganizations: vi.fn(async () => undefined),
  isServiceRoleConfigured: () => true,
  hashEmail: (e: string) => e,
}));

const { FERRAMENTA_POR_NOME } = await import("@/lib/mcp-plataforma/ferramentas");

/** As funções do banco que movem dinheiro ou ponto (as rotas as chamam pela sessão). */
const FUNCOES_DO_DINHEIRO =
  /\b(fn_finalizar_comanda|fn_estornar_comanda|fn_honorarios_parcela_pagar)\b/;

/** As tabelas do caixa: `.from("x")` seguido de escrita na mesma corrente. */
const ESCRITA_NO_CAIXA =
  /\.from\(\s*["'](financial_entries|loyalty_ledger|sales|sale_items|honorarios_contratos|honorarios_parcelas)["']\s*\)[^;]{0,400}?\.(insert|update|upsert|delete)\(/;

const semComentario = (texto: string): string => texto.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");

const achados = (arquivos: readonly string[], padrao: RegExp): string[] =>
  arquivos.filter((f) => padrao.test(semComentario(readFileSync(f, "utf8")))).map(caminhoRelativo);

describe("⭐ o MCP de plataforma não mexe no dinheiro do cliente (MIA-613)", () => {
  const doMcp = arquivosDeCodigo(["lib/mcp-plataforma"]);

  it("controle: a varredura acha os arquivos do MCP e os padrões casam onde o dinheiro mora", () => {
    expect(doMcp.length).toBeGreaterThan(20);
    const rotas = arquivosDeCodigo(["app/api/v1/financeiro", "app/api/v1/honorarios"]);
    expect(achados(rotas, FUNCOES_DO_DINHEIRO)).toEqual(
      expect.arrayContaining([
        "app/api/v1/financeiro/comandas/[id]/finalizar/route.ts",
        "app/api/v1/financeiro/comandas/[id]/estornar/route.ts",
        "app/api/v1/honorarios/parcelas/[id]/pagar/route.ts",
      ]),
    );
    expect(achados(rotas, ESCRITA_NO_CAIXA)).toEqual(
      expect.arrayContaining([
        "app/api/v1/financeiro/fidelidade/route.ts",
        "app/api/v1/financeiro/lancamentos/route.ts",
      ]),
    );
  });

  it("nenhum arquivo do MCP chama finalizar, estornar ou pagar parcela", () => {
    expect(achados(doMcp, FUNCOES_DO_DINHEIRO)).toEqual([]);
  });

  it("nenhum arquivo do MCP escreve em lançamento, ponto, comanda ou honorário", () => {
    expect(achados(doMcp, ESCRITA_NO_CAIXA)).toEqual([]);
  });

  it("nenhuma ferramenta tem nome de comanda, estorno, faturamento, parcela, fidelidade ou honorário", () => {
    expect(
      [...FERRAMENTA_POR_NOME.keys()].filter((n) =>
        /comanda|estorn|fatur|parcela|fidelidade|honorario/.test(n),
      ),
    ).toEqual([]);
  });
});

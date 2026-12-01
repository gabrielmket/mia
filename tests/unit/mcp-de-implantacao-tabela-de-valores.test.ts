/**
 * FORK MIA (MIA-424) — a tabela de valores de negociação (9386) pelo MCP de
 * plataforma: a parte que não precisa de banco.
 *
 *   1. as três ferramentas estão na lista, com a operação certa;
 *   2. a linha que chega pelo MCP vira a linha de planilha que o leitor do
 *      upstream lê, sem coluna perdida: centavos e texto dão o mesmo valor;
 *   3. a recusa por linha é a do leitor (limite menor que a partida, faixa pela
 *      metade, sem valor, valor negativo), com a posição na lista, e não derruba
 *      as outras;
 *   4. a chave tirada das linhas é estável, e a auditoria do servidor não leva
 *      a tabela de preços inteira.
 *
 * A gravação, a repetição e o isolamento entre empresas são do banco:
 * `tests/invariants/mcp-tabela-de-valores.test.ts`. Dados fictícios.
 */
import { describe, expect, it } from "vitest";
import { z } from "zod";

import {
  CABECALHO,
  chaveDasLinhas,
  itemParaOMcp,
  matrizDasLinhas,
  type LinhaPedida,
} from "@/lib/implantacao/tabela-de-valores";
import { FERRAMENTAS } from "@/lib/mcp-plataforma/ferramentas";
import { FERRAMENTAS_DA_TABELA_DE_VALORES } from "@/lib/mcp-plataforma/ferramentas/tabela-de-valores";
import { Recusa } from "@/lib/mcp-plataforma/recusa";
import { campoDoCabecalho, lerPlanilhaDaTabelaDeValores } from "@/lib/tabela-de-valores/planilha";

function ler(linhas: LinhaPedida[]) {
  const lida = lerPlanilhaDaTabelaDeValores(matrizDasLinhas(linhas));
  if ("erro" in lida) throw new Error(lida.erro);
  return lida;
}

const POR_NOME = new Map(FERRAMENTAS.map((f) => [f.name, f]));

describe("as três da tabela de valores", () => {
  it("estão na lista: ver só lê, garantir e importar pedem implantar_configuracao", () => {
    expect(FERRAMENTAS_DA_TABELA_DE_VALORES.map((f) => f.name)).toEqual([
      "plataforma_ver_tabela_de_valores",
      "plataforma_garantir_tabela_de_valores",
      "plataforma_importar_tabela_de_valores",
    ]);
    expect(POR_NOME.get("plataforma_ver_tabela_de_valores")?.operacao).toBeNull();
    expect(POR_NOME.get("plataforma_garantir_tabela_de_valores")?.operacao).toBe("implantar_configuracao");
    expect(POR_NOME.get("plataforma_importar_tabela_de_valores")?.operacao).toBe("implantar_configuracao");
  });

  it("o exemplo de cada uma vale contra o próprio schema", () => {
    for (const f of FERRAMENTAS_DA_TABELA_DE_VALORES) {
      expect(z.object(f.inputSchema).safeParse(f.exemplo).success, f.name).toBe(true);
    }
  });

  it("a auditoria do servidor leva só contagens da importação, nunca as linhas com preço", () => {
    const importar = POR_NOME.get("plataforma_importar_tabela_de_valores")!;
    const redigido = importar.redigirParaAuditoria!({
      organization_id: "00000000-0000-4000-8000-000000000001",
      tabela: "Credenciamento 2026",
      linhas: [{ codigo: "1010", descricao: "Consulta clínica", valor_brl_partida_cents: 12000, valor_brl_limite_cents: 18000 }],
      chave_do_arquivo: "chave-ficticia-1",
    });
    expect(redigido).toEqual({
      organization_id: "00000000-0000-4000-8000-000000000001",
      tabela: "Credenciamento 2026",
      linhas: 1,
      chave_do_arquivo: "chave-ficticia-1",
      somente_previa: false,
    });
    expect(JSON.stringify(redigido)).not.toContain("12000");
  });
});

describe("a linha do MCP vira a linha da planilha do upstream", () => {
  it("CONTROLE: cada título do cabeçalho fixo vira um campo, e nenhum dois", () => {
    const campos = CABECALHO.map((t) => campoDoCabecalho(t));
    expect(campos).toEqual([
      "codigo",
      "descricao",
      "unidade",
      "observacao",
      "brl_partida",
      "brl_limite",
      "us_partida",
      "us_limite",
    ]);
    expect(ler([{ codigo: "1010", descricao: "Consulta clínica", valor_brl_partida_cents: 100, valor_brl_limite_cents: 100 }]).colunasIgnoradas).toEqual([]);
  });

  it("centavos e texto dão o mesmo valor, nas duas moedas", () => {
    const lida = ler([
      {
        codigo: "1010",
        descricao: "Consulta clínica",
        valor_brl_partida_cents: 12000,
        valor_brl_limite_cents: 123456,
        valor_us_partida_cents: 5,
        valor_us_limite_cents: 3000,
        unidade: "sessão",
      },
      {
        codigo: "2020",
        descricao: "Radiografia periapical",
        valor_brl_partida: "R$ 120,00",
        valor_brl_limite: "1.234,56",
        valor_us_partida: "0,05",
        valor_us_limite: "US$ 30.00",
      },
    ]);
    expect(lida.fora).toEqual([]);
    const [a, b] = lida.itens.map((l) => l.item);
    expect(a).toMatchObject({
      valor_brl_partida_cents: 12000,
      valor_brl_limite_cents: 123456,
      valor_us_partida_cents: 5,
      valor_us_limite_cents: 3000,
      unidade: "sessão",
    });
    expect({ ...b, codigo: "1010", descricao: "Consulta clínica", unidade: "sessão" }).toEqual(a);
  });

  it("⭐ o limite menor que a partida é recusado com o motivo e a posição na lista, e as outras entram", () => {
    const lida = ler([
      { codigo: "1010", descricao: "Consulta clínica", valor_brl_partida_cents: 12000, valor_brl_limite_cents: 18000 },
      { codigo: "3030", descricao: "Urgência 24h", valor_brl_partida_cents: 30000, valor_brl_limite_cents: 25000 },
      { codigo: "4040", descricao: "Limpeza", valor_us_partida_cents: 2000, valor_us_limite_cents: 1999 },
    ]);
    expect(lida.itens.map((l) => l.item.codigo)).toEqual(["1010"]);
    expect(lida.fora).toEqual([
      expect.objectContaining({ linha: 2, codigo: "limite_menor_que_partida", codigo_do_procedimento: "3030", detalhe: "R$" }),
      expect.objectContaining({ linha: 3, codigo: "limite_menor_que_partida", codigo_do_procedimento: "4040", detalhe: "US" }),
    ]);
    expect(lida.fora[0]!.motivo).toBe("O valor limite é menor que o valor de partida.");
  });

  it("as outras cercas do banco também voltam como recusa da linha: par, algum valor, não negativo, código", () => {
    const lida = ler([
      { codigo: "1010", descricao: "Só a partida", valor_brl_partida_cents: 12000 },
      { codigo: "2020", descricao: "Sem valor nenhum" },
      { codigo: "3030", descricao: "Negativo", valor_brl_partida_cents: -100, valor_brl_limite_cents: 100 },
      { descricao: "Sem código", valor_brl_partida_cents: 100, valor_brl_limite_cents: 100 },
      { codigo: "5050", descricao: "Texto que não é número", valor_brl_partida: "a combinar", valor_brl_limite: "100" },
    ]);
    expect(lida.itens).toEqual([]);
    expect(lida.fora.map((f) => [f.linha, f.codigo])).toEqual([
      [1, "faixa_incompleta"],
      [2, "sem_valor"],
      [3, "valor_invalido"],
      [4, "sem_codigo"],
      [5, "valor_invalido"],
    ]);
  });

  it("a mesma ponta em centavos E em texto é recusada, com a posição: escolher uma em silêncio gravaria preço que ninguém mandou", () => {
    expect(() =>
      matrizDasLinhas([
        { codigo: "1010", descricao: "Consulta", valor_brl_partida_cents: 100, valor_brl_limite_cents: 100 },
        { codigo: "2020", descricao: "Raio X", valor_brl_partida_cents: 100, valor_brl_partida: "R$ 2,00", valor_brl_limite_cents: 300 },
      ]),
    ).toThrow(Recusa);
    expect(() =>
      matrizDasLinhas([{ codigo: "2020", descricao: "Raio X", valor_brl_partida_cents: 100, valor_brl_partida: "R$ 2,00" }]),
    ).toThrow(/Linha 1: mande `valor_brl_partida_cents`/);
  });

  it("a chave tirada das linhas é a mesma para as mesmas linhas, e outra quando uma muda", () => {
    const linhas: LinhaPedida[] = [{ codigo: "1010", descricao: "Consulta clínica", valor_brl_partida_cents: 12000, valor_brl_limite_cents: 18000 }];
    expect(chaveDasLinhas(linhas)).toBe(chaveDasLinhas(structuredClone(linhas)));
    expect(chaveDasLinhas(linhas)).toMatch(/^[0-9a-f]{64}$/);
    expect(chaveDasLinhas([{ ...linhas[0]!, valor_brl_limite_cents: 18001 }])).not.toBe(chaveDasLinhas(linhas));
  });

  it("o item lido traz os centavos e a faixa escrita, só na moeda cotada", () => {
    expect(
      itemParaOMcp({
        codigo: "1010",
        descricao: "Consulta clínica",
        valor_brl_partida_cents: 123456,
        valor_brl_limite_cents: 200000,
        valor_us_partida_cents: null,
        valor_us_limite_cents: null,
        unidade: null,
        observacao: null,
      }),
    ).toMatchObject({ valor_brl_partida_cents: 123456, faixa_brl: "R$ 1.234,56 a R$ 2.000,00", faixa_us: null });
  });
});

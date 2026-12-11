import { describe, expect, it } from "vitest";

import { cnpjNormalizado, formaDoCnpj, formatarCnpj } from "./formato";

/**
 * A FORMA DO CNPJ NA TELA E NO SERVIDOR É A DO BANCO (MIA-710).
 *
 * `cnpjNormalizado` diz ser a mesma régua de `fn_mia_cnpj_normalizado`; com a
 * 9184 a função passou a guardar o alfanumérico da Receita, e as duas pontas
 * têm de andar juntas. O par de casos abaixo é o mesmo do invariante da função
 * (tests/invariants/cnpj-alfanumerico-na-gravacao.test.ts). Só CNPJ fictício.
 *
 *     npx vitest run lib/empresas/formato.test.ts
 */

/** Entrada → o que `fn_mia_cnpj_normalizado` (9184) devolve. */
const CASOS: Array<[string | null, string | null]> = [
  ["11222333000181", "11222333000181"], // só dígitos
  ["12ABC34501DE35", "12ABC34501DE35"], // alfanumérico
  ["12abc34501de35", "12ABC34501DE35"], // a letra sobe para MAIÚSCULA
  ["11.222.333/0001-81", "11222333000181"], // com pontuação
  ["12.abc.345/01de-35", "12ABC34501DE35"],
  [" 12.ABC.345/01DE-35 ", "12ABC34501DE35"],
  ["CNPJ: 11.222.333/0001-81", null], // texto em volta: as letras ficam e passam de 14
  ["11.222.333/0001-81 (matriz)", null],
  ["123", null],
  ["12ABC34501DE355", null],
  ["", null],
  [null, null],
];

describe("a forma do CNPJ (a régua de fn_mia_cnpj_normalizado, 9184)", () => {
  it.each(CASOS)("%j → %j", (entrada, esperado) => {
    expect(cnpjNormalizado(entrada)).toBe(esperado);
  });

  it("não confere o dígito verificador: isso é de normalizeCnpj", () => {
    expect(cnpjNormalizado("12ABC34501DE36")).toBe("12ABC34501DE36");
    expect(cnpjNormalizado("11222333000100")).toBe("11222333000100");
  });

  it("formaDoCnpj só tira o que não é letra nem dígito e sobe a caixa", () => {
    expect(formaDoCnpj("12.abc.345/01de-35")).toBe("12ABC34501DE35");
    expect(formaDoCnpj(null)).toBe("");
  });

  it("formatarCnpj mascara o numérico e o alfanumérico; o resto volta como veio", () => {
    expect(formatarCnpj("11222333000181")).toBe("11.222.333/0001-81");
    expect(formatarCnpj("12abc34501de35")).toBe("12.ABC.345/01DE-35");
    expect(formatarCnpj("123")).toBe("123");
    expect(formatarCnpj(null)).toBeNull();
  });
});

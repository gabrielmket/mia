/**
 * FORK MIA · EMPRESA ÚNICA — o CNPJ na tela e no banco. Puro, sem dependência:
 * a tela (cliente) e o servidor usam o mesmo.
 *
 * O CNPJ tem 14 posições: 12 de dígito ou letra e 2 dígitos verificadores (o
 * alfanumérico que a Receita emite desde julho de 2026). Aqui só a FORMA: quem
 * confere o dígito verificador é `normalizeCnpj` (lib/crm-b2b/normalize.ts).
 */

/**
 * Maiúsculas, sem o que não é letra nem dígito (ASCII). A mesma forma de
 * `fn_mia_cnpj_normalizado` (9184), sem cortar no tamanho.
 */
export function formaDoCnpj(v: string | null | undefined): string {
  return (v ?? "").replace(/[^0-9A-Za-z]/g, "").toUpperCase();
}

/**
 * O trecho de CNPJ que uma BUSCA traz, na mesma forma: `12.abc.345` vira
 * `12ABC345`, `11.222.333/0001` vira `112223330001`. Vazio quando a busca não
 * parece CNPJ (menos de 3 posições, ou nenhum dígito: `Acme` não procura no
 * CNPJ). Serve à lista de empresas, que casa o trecho dentro do CNPJ guardado
 * (MIA-715).
 */
export function trechoDeCnpjNaBusca(busca: string | null | undefined): string {
  const forma = formaDoCnpj(busca);
  return forma.length >= 3 && /[0-9]/.test(forma) ? forma : "";
}

/** As 14 posições, quando são 14. A mesma régua de `fn_mia_cnpj_normalizado` (9184). */
export function cnpjNormalizado(v: string | null | undefined): string | null {
  const d = formaDoCnpj(v);
  return d.length === 14 ? d : null;
}

/** `00.000.000/0000-00` (ou `12.ABC.345/01DE-35`) a partir de qualquer coisa com 14 posições. */
export function formatarCnpj(v: string | null | undefined): string | null {
  if (!v) return null;
  const d = cnpjNormalizado(v);
  if (!d) return v;
  return `${d.slice(0, 2)}.${d.slice(2, 5)}.${d.slice(5, 8)}/${d.slice(8, 12)}-${d.slice(12)}`;
}

/**
 * O DESENHO da marca do produto — símbolo e logotipo — como geometria pura.
 *
 * FORK MIA (MIA-437): o desenho é o da MIA, copiado do site
 * (`https://iamia.com.br/favicon.svg` para o símbolo e o logotipo do cabeçalho
 * de lá). O do upstream era o "D" do Deskcomm, e o fork tinha trocado só o
 * NOME (`DEFAULT_APP_NAME`, em `lib/branding.ts`): a aba de uma instalação sem
 * marca configurada, ou com a leitura da marca falhando, mostrava "MIA" no
 * título e o "D" no ícone. Fusão do upstream que traga o "D" de volta reprova
 * em `tests/unit/marca-padrao-e-a-da-mia.test.ts`. Ao resolver conflito aqui,
 * fique com o lado da MIA.
 *
 * Mora aqui, e não num `.svg` em `public/`, por duas razões que a doutrina de
 * marca própria já paga:
 *
 *  1. `public/` é servido a todo mundo, sempre. Um arquivo fixo ali seria a
 *     marca do PRODUTO na instalação de um revendedor que configurou a dele —
 *     é exatamente o vazamento que `tests/unit/branding.test.ts` vigia. Como
 *     geometria, o desenho só aparece onde um componente decide que a marca em
 *     vigor é a padrão (`marcaEhADoProduto`, em `lib/branding.ts`).
 *  2. O favicon (`app/icon.tsx`) é gerado em runtime pelo `ImageResponse`, que
 *     aceita SVG inline mas não lê arquivo do disco. Um único desenho alimenta
 *     a tela e o ícone — dois arquivos divergiriam na primeira revisão da marca.
 *
 * A fonte deste arquivo são os SVGs `mia-*.svg` em `docs/brand/`; ao trocar a
 * arte, regenere os dois lados a partir deles.
 */

/** Glifo com a transformação que o posiciona no `viewBox` do logotipo. */
export type Glifo = { readonly transform: string; readonly d: string };

/** O "M" da MIA: o mesmo traço no símbolo e na primeira letra do logotipo. */
const M_DA_MIA: Glifo = {
  transform: "translate(0.426657 198.783049)",
  d: "M 187.0625 -16.453125 L 154.578125 -16.453125 L 272.796875 -138.5625 L 326.921875 -138.5625 L 326.921875 0 L 272.796875 0 L 272.796875 -94.390625 L 289.03125 -87.6875 L 203.515625 0 L 138.5625 0 L 52.828125 -87.46875 L 69.28125 -94.171875 L 69.28125 0 L 15.15625 0 L 15.15625 -138.5625 L 69.28125 -138.5625 Z M 187.0625 -16.453125",
};

/**
 * O símbolo: o "M" sobre um ladrilho arredondado. Quadrado de 390.
 *
 * O ladrilho faz parte do desenho (é assim no favicon do site): o símbolo leva
 * as próprias cores e fica legível em fundo claro, escuro ou no menu pintado
 * por um template de aparência.
 */
export const SIMBOLO = {
  viewBox: "-23.5 -65.5 390 390",
  fundo: { x: -23.5, y: -65.5, width: 390, height: 390, rx: 86 },
  transform: M_DA_MIA.transform,
  d: M_DA_MIA.d,
} as const;

/**
 * O logotipo: a palavra "MIa", com o texto já convertido em caminhos — não
 * depende de fonte instalada nem de `@font-face`. Sem o ladrilho, como no
 * cabeçalho do site.
 */
export const LOGOTIPO = {
  viewBox: "13.58 35.06 623.14 168.75",
  /** Proporção largura/altura do `viewBox`, para dimensionar por altura. */
  proporcao: 623.14 / 168.75,
  nome: [
    M_DA_MIA,
    {
      transform: "translate(338.99726 198.783049)",
      d: "M 66.90625 -161.71875 L 66.90625 -129.25 L 11.90625 -129.25 L 11.90625 -161.71875 Z M 13.421875 -106.078125 L 65.390625 -106.078125 L 65.390625 0 L 13.421875 0 Z M 13.421875 -106.078125",
    },
    {
      transform: "translate(414.331158 198.783049)",
      d: "M 88.328125 3.03125 C 72.742188 3.03125 58.890625 0.832031 46.765625 -3.5625 C 34.640625 -7.96875 25.078125 -14.359375 18.078125 -22.734375 C 11.078125 -31.109375 7.578125 -41.210938 7.578125 -53.046875 C 7.578125 -65.453125 11.078125 -75.84375 18.078125 -84.21875 C 25.078125 -92.59375 34.640625 -98.867188 46.765625 -103.046875 C 58.890625 -107.234375 72.742188 -109.328125 88.328125 -109.328125 C 105.648438 -109.328125 120.625 -106.984375 133.25 -102.296875 C 145.882812 -97.609375 155.628906 -91.039062 162.484375 -82.59375 C 169.335938 -74.144531 172.765625 -64.296875 172.765625 -53.046875 C 172.765625 -44.671875 170.816406 -37.054688 166.921875 -30.203125 C 163.023438 -23.347656 157.394531 -17.429688 150.03125 -12.453125 C 142.675781 -7.472656 133.800781 -3.644531 123.40625 -0.96875 C 113.007812 1.695312 101.316406 3.03125 88.328125 3.03125 Z M 107.8125 -29.875 C 118.78125 -29.875 128.847656 -30.554688 138.015625 -31.921875 C 147.179688 -33.296875 154.539062 -35.644531 160.09375 -38.96875 C 165.65625 -42.289062 168.4375 -46.984375 168.4375 -53.046875 C 168.4375 -59.253906 165.65625 -64.015625 160.09375 -67.328125 C 154.539062 -70.648438 147.179688 -72.957031 138.015625 -74.25 C 128.847656 -75.550781 118.78125 -76.203125 107.8125 -76.203125 C 93.09375 -76.203125 81.691406 -74.289062 73.609375 -70.46875 C 65.523438 -66.644531 61.484375 -60.835938 61.484375 -53.046875 C 61.484375 -47.992188 63.285156 -43.734375 66.890625 -40.265625 C 70.503906 -36.804688 75.773438 -34.207031 82.703125 -32.46875 C 89.628906 -30.738281 98 -29.875 107.8125 -29.875 Z M 168.4375 -106.078125 L 220.390625 -106.078125 L 220.390625 0 L 171.46875 0 C 171.46875 0 171.210938 -1.65625 170.703125 -4.96875 C 170.203125 -8.289062 169.695312 -13.054688 169.1875 -19.265625 C 168.6875 -25.472656 168.4375 -32.765625 168.4375 -41.140625 Z M 168.4375 -106.078125",
    },
  ] as readonly Glifo[],
} as const;

/**
 * As cores da marca do produto, as mesmas do site.
 *
 * O símbolo tem cor única nos dois temas (grafite `#141519` e menta `#5ecba8`):
 * o ladrilho já é o fundo dele. O logotipo é só a palavra e muda com o tema:
 * menta no escuro, como no site, e menta escura no claro, porque o menta claro
 * sobre o creme da tela não tem contraste para ser lido.
 */
export const CORES_DA_MARCA = {
  simbolo: { fundo: "#141519", desenho: "#5ecba8" },
  claro: { nome: "#1d7559" },
  escuro: { nome: "#5ecba8" },
} as const;

/**
 * Uma impressão curta do símbolo desenhado (FNV-1a de 32 bits, em base 36).
 *
 * Vai no `?v=` do ícone da aba (`ICONE_DESENHADO`, em `lib/branding/icone.ts`):
 * o navegador guarda o favicon por URL e por muito tempo, então, sem a versão,
 * quem viu o desenho antigo continuaria com ele. Sai da própria geometria para
 * mudar sozinha na próxima troca de arte, sem ninguém lembrar de subir número.
 */
export function versaoDoSimbolo(): string {
  const fonte = JSON.stringify([SIMBOLO, CORES_DA_MARCA.simbolo]);
  let hash = 0x811c9dc5;
  for (let i = 0; i < fonte.length; i++) {
    hash ^= fonte.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(36);
}

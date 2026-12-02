# A marca padrão desenha a MIA (MIA-435, MIA-437)

## O defeito

O fork trocou o nome padrão do produto para "MIA" (`DEFAULT_APP_NAME`, em `lib/branding.ts`) e deixou
o desenho do upstream em `lib/branding/desenho.ts`: o símbolo era o "D" aberto do Deskcomm e o
logotipo escrevia "Deskcomm CRM". Quando a marca em vigor é a do produto (nome "MIA" e nenhum logo,
`marcaEhADoProduto`), a aba, os ícones do app instalado, a barra lateral, a fachada de entrada e o
onboarding desenham esse símbolo. Isso acontece sem marca configurada e também quando a leitura da
marca falha, porque `marcaDaSaida` (`lib/branding/saida.ts`) cai no padrão do produto. O título dizia
"MIA" e o ícone mostrava o "D" (relato do Gabriel, 01/12/2026).

## O que mudou

- **O desenho.** `SIMBOLO` é o "M" do favicon do site sobre o ladrilho grafite (`fundo`, cantos
  arredondados). O campo `modulo` (o quadradinho do "D") saiu. `LOGOTIPO` é a palavra "MIa" do
  cabeçalho do site, sem ladrilho e sem o sufixo "CRM". As cores ficam em `CORES_DA_MARCA`: o símbolo
  tem cor única nos dois temas (grafite `#141519` e menta `#5ecba8`); o logotipo é menta escura
  `#1d7559` no tema claro (o menta do site não tem contraste sobre o creme) e menta no escuro.
- **A aba (`/icon`).** Com a marca padrão, o PNG de 64 é o ladrilho inteiro, com os cantos
  transparentes, como o favicon do site. Quem tem nome ou logo próprio segue com cor e inicial.
- **Os ícones do app (180, 192, 512, maskable).** Com a marca padrão, fundo grafite de ponta a ponta e
  o "M" dentro da zona segura de cada tamanho.
- **A versão na URL.** `ICONE_DESENHADO` (`lib/branding/icone.ts`) passou de `/icon` para
  `/icon?v=<versão>`, e a versão é uma impressão da geometria (`versaoDoSimbolo`, em `desenho.ts`).
  O navegador guarda o favicon por URL; sem isso, quem viu o "D" continuaria com ele. A próxima troca
  de arte muda a versão sozinha. A rota e o caminho público continuam `/icon`.
- **O ícone das notificações (MIA-445).** Sem foto do contato, o aviso do navegador
  (`lib/notifications/emit.ts`) usa o mesmo `ICONE_DESENHADO`, e não um `/icon` escrito à mão. Sem
  isso, o aviso mostraria o "D" que ficou no cache depois de a aba já ter trocado.
- **Os SVGs.** `docs/brand/mia-icon.svg`, `docs/brand/mia-logo.svg` e `docs/brand/mia-logo-dark.svg`
  são a fonte do `desenho.ts`. Os `deskcomm-*.svg` ficam porque os READMEs do upstream os usam.

## O que não mudou

- A regra de quando o desenho aparece (`marcaEhADoProduto`) e tudo que é configuração em
  `/admin/marca` (nome, cor, logo, arquivo do ícone da aba). Com um logo configurado, a aba mostra a
  inicial "M" sobre a cor de destaque, como antes.

## Pontos de encaixe no upstream (`FORK MIA (MIA-437)`)

`lib/branding/desenho.ts` (o arquivo inteiro), `components/branding/MarcaDoProduto.tsx`,
`app/icon.tsx`, `lib/branding/icone-do-app.tsx`, `lib/branding/icone.ts` (`ICONE_DESENHADO`),
`lib/notifications/emit.ts` (o ícone padrão do aviso) e os
testes do upstream `tests/unit/marca-do-produto.test.tsx` e `tests/unit/branding-icone-da-aba.test.ts`.
Numa fusão que mexa em qualquer um deles, fique com o lado da MIA no desenho.

## O que protege

`tests/unit/marca-padrao-e-a-da-mia.test.ts`, arquivo nosso: a geometria do "M" está escrita nele
por extenso (não importada do `desenho.ts`), nenhum dos arquivos que desenham a marca pode ter o "D",
o `modulo` ou a sálvia do upstream, e os PNGs de verdade (`/icon` e os quatro do app), com a leitura da
marca falhando, têm de sair grafite e menta. `lib/notifications/emit.test.ts` reprova se o aviso sem
foto voltar a pedir `/icon` sem versão.

```bash
npx vitest run tests/unit/marca-padrao-e-a-da-mia.test.ts tests/unit/marca-do-produto.test.tsx \
  tests/unit/branding-icone-da-aba.test.ts tests/unit/branding-icone-do-app.test.ts \
  lib/notifications/emit.test.ts
```

No contêiner do time, rode com `NODE_ENV=test`: o ambiente vem com `NODE_ENV=production`, e aí os
testes em jsdom não sobem.

# CI do fork

O que a CI do fork tem de diferente da do upstream e o que se roda antes do push para não perder
uma rodada.

## 1. Typecheck só dos arquivos tocados (MIA-576)

```bash
pnpm typecheck:tocados            # contra o merge-base com origin/main
pnpm typecheck:tocados <ref>      # contra outra base: a branch de que a sua depende (fusão, outro PR)
```

**Quando rodar:** antes de todo push de branch que mexe em `.ts`/`.tsx`, depois de `git fetch origin`.
Em 03/12/2026, 5 PRs perderam uma rodada inteira de CI (11 a 45 min cada) por erro de tipo real que
o autor não viu. O `pnpm typecheck` inteiro pede mais de 6 GB (a CI dá 12 GB ao passo) e não cabe
no contêiner de 3 GB do time; este cabe.

**O que confere:** os arquivos `.ts`/`.tsx` que a branch mudou desde o merge-base com a base: o que
está nos commits, o que mudou e não foi commitado e arquivo novo ainda não adicionado. Usa as regras
do `tsconfig.typecheck.json` (as mesmas do passo Typecheck da CI) e mostra só os erros desses arquivos.
Fica de fora o que o `tsconfig.typecheck.json` exclui (`scripts/`, `node_modules`, `.next`, `dist`).

**Saída:** 0 sem erro ou sem `.ts`/`.tsx` tocado; 1 com erro de tipo num arquivo tocado; 2 quando o
próprio comando falhou (dependências não instaladas, base que não existe, memória).

**Como funciona:** `scripts/typecheck-tocados.sh` escolhe os arquivos e chama
`scripts/typecheck-tocados.mjs`, que monta o programa do TypeScript com os tocados como raiz e passa
só eles pelo checker. Um `tsc --noEmit` com tsconfig de `files` não serve: ele confere todos os
arquivos do grafo de imports, e o grafo de um teste do MCP de plataforma é quase o projeto inteiro
(medido: estourou o heap de 2500 MB depois de 9 min no PR da MIA-547). Acima de 200 arquivos o
comando divide em lotes, um processo por lote, porque a memória cresce com o número de arquivos
conferidos.

Variáveis: `TYPECHECK_TOCADOS_HEAP_MB` (teto do heap do V8, padrão 2500) e `TYPECHECK_TOCADOS_LOTE`
(arquivos por processo, padrão 200).

### 1.1 Os três erros de 03/12

Rodado sobre o commit de antes de cada correção (e sobre a correção, que tem de passar). Em todos, as
linhas de erro são as mesmas que o passo Typecheck da CI acusou naquele commit (comparadas com o log do
job `verify-parte (10)`).

| PR | Antes da correção | Resultado | Depois da correção |
|---|---|---|---|
| MIA-547 (#244), 1ª rodada | `a062227b56` | sai 1: 12 TS18048 e 1 TS2488 em `tests/unit/mcp-de-implantacao-campanhas-de-whatsapp.test.ts` (13 de 13 da run 47036677452) | `30e40fb26a` não tem mais esses |
| MIA-547 (#244), 2ª rodada | `30e40fb26a` | sai 1: `tests/unit/mcp-de-implantacao-campanhas-de-whatsapp.test.ts(431,12): error TS7053` (run 47053298330) | `407ac31064` sai 0 |
| MIA-552 (#245) | `fd5ad29f50` | sai 1: `lib/implantacao/broadcasts-oficiais.ts(606,20)` e `(609,18): error TS2345`, mais 36 TS18048 e 1 TS2488 em `tests/unit/mcp-de-implantacao-broadcast-e-apresentacao.test.ts` (39 de 39 da run 47047557997) | `59f199cc0d` sai 0 |
| MIA-553 (#246) | `08a1031a8c` | sai 1: `lib/implantacao/empresa.ts(309,18): error TS2339` (1 de 1 da run 47051740792) | `fa3c484d22` sai 0 |

### 1.2 Limites medidos (04/12/2026)

No contêiner do time (4 núcleos dividindo com as outras sessões), pico de memória pelo
`ru_maxrss` do processo filho (o mesmo número do "Maximum resident set size" do `/usr/bin/time -v`,
que não está instalado no contêiner):

| Caso | Arquivos tocados | Arquivos lidos no grafo | Tempo | Pico de memória |
|---|---|---|---|---|
| PR de MCP típico (8 arquivos de `lib/mcp-plataforma` e testes do MCP) | 8 | 6.842 | 1 min 47 s | 1,18 GB |
| PR de tela (MIA-242, página de preços) | 7 | 896 | 53 s | 0,53 GB |
| PR de canal (MIA-440, WAHA) | 9 | 3.454 | 1 min 16 s | 0,98 GB |
| PR de MCP inteiro (MIA-547 / 552 / 553) | 19 a 26 | ~6.870 | 1 min 3 s a 1 min 56 s | 1,25 a 1,34 GB |
| PR grande de Dev (MIA-372) | 198 | 7.238 | 3 min 46 s | 1,91 GB |
| Pior caso: fusão v1.127 a v1.129, num processo só | 581 | 8.561 | 9 min 11 s | 2,50 GB (no teto do heap) |
| Pior caso: a mesma fusão em lotes de 200 (o padrão) | 581 | 6.754 a 7.990 por lote | 18 min 33 s | 1,89 GB |

O custo é o grafo de imports, não o número de arquivos: tocar um arquivo do MCP de plataforma traz
~6.900 arquivos para o programa. O tempo de relógio varia com a carga do contêiner (as outras sessões
dividem os 4 núcleos); o de CPU fica entre 30 e 50 s num PR de MCP. Os lotes trocam memória por tempo:
a fusão inteira cai de 2,5 GB (no teto) para 1,9 GB, mas cada lote relê o grafo. Nenhum PR de Dev
medido passou de 200 arquivos; quem passa disso é fusão e versão.

**O que ele não pega:** quem chama o que você mudou. Se você muda a assinatura de uma função em
`lib/a.ts` e `lib/b.ts`, que não foi tocado, a chama do jeito antigo, o erro é de `lib/b.ts` e só a
CI acusa. Quando mudar assinatura exportada, rode `git grep` de quem usa e toque (ou confira) esses
arquivos também. Também não pega o que só o `next build` acusa (arquivo `"use client"` importando
módulo de servidor).

## 2. Fluxos do upstream desligados

Fluxos do upstream desligados neste fork pela aba Actions: `release` e `acolhida` (este em 04/12,
MIA-574: `startup_failure` em todo PR; a guarda dele só roda no repositório do upstream).

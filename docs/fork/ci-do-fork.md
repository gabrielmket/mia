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

## 2. Testes afetados e cercas (MIA-581)

```bash
pnpm testes:afetados              # contra o merge-base com origin/main
pnpm testes:afetados <ref>        # contra outra base: a branch de que a sua depende
TESTES_AFETADOS_LISTAR=1 pnpm testes:afetados   # só mostra o que rodaria
```

**Quando rodar:** antes de todo push, junto com o `pnpm typecheck:tocados` (seção 1), depois de
`git fetch origin`. Desde a .123, 10 de 28 rodadas do `ci` ficaram vermelhas por código; tirando o
typecheck, foi teste de unidade ou cerca que o autor podia ter rodado. A suíte inteira passa de uma
hora e não cabe no contêiner de 3 GB; este cabe.

**Leva tempo** (tabela 2.2): num PR de MCP, uns 40 min neste contêiner com a máquina carregada
(eram 87 min antes da MIA-631), quase tudo relógio de CPU dividido com o time. Ainda é menos do que
uma rodada vermelha da CI mais a correção mais a rodada de novo. Com pressa, `TESTES_AFETADOS_LISTAR=1` mostra a lista e você roda à mão (`npx vitest run
<arquivos>`, com `NODE_ENV=test`) os que conversam com o que mudou.

**O que roda, nesta ordem:**

1. `pnpm cercas` inteiro (o projeto `cercas` do `vitest.config.ts`). A cerca lê o repositório por
   `fs` (docs, migrations, manifestos), não por import, então só a lista inteira pega o que ela pega.
2. Os testes do projeto `produto` que importam, direto ou por qualquer cadeia, um arquivo que a branch
   mudou, mais os testes que a própria branch mudou. Rodam em lotes de 40 arquivos, um processo do
   vitest por lote, com 2 processos de teste em paralelo.

**Sem isolamento, com repetição isolada do vermelho (MIA-631).** Os dois passos rodam com a
`scripts/vitest.testes-afetados.config.ts`: a `vitest.config.ts` com `isolate: false`, um teto de
1024 MB de heap por processo de teste e o `scripts/testes-afetados.setup.ts`, que antes de cada arquivo
desfaz os mocks e os módulos do anterior (no vitest 4.1, sem isolamento, o laço por arquivo não faz
isso, e o servidor do MCP de um arquivo ficava preso ao `audit` falso do anterior). Assim os pacotes de
`node_modules` carregam uma vez por processo, não uma vez por arquivo. O que sobra de diferença (estado
global, `process.env`) pode deixar um arquivo vermelho aqui e verde na CI, então **o vermelho daqui não
reprova sozinho**: cada arquivo que falhou roda de novo, sozinho e isolado, com a `vitest.config.ts` da
CI, e só reprova o que falhar também assim. Vermelho sem um arquivo que o explique (erro fora de teste)
reprova. `TESTES_AFETADOS_ISOLADO=1` volta ao modo antigo, tudo isolado. A `vitest.config.ts` e a CI
ficam como estão.

Os mudados são os mesmos da seção 1 (commits da branch, mudança não commitada e arquivo novo não
adicionado), de qualquer extensão.

**Saída:** 0 com tudo verde; 1 com cerca ou teste vermelho; 2 quando o próprio comando falhou (base
que não existe, sem `node_modules`, processo morto por memória) ou quando a seleção passou do teto e
os testes do produto não rodaram (as cercas rodam mesmo assim e, se uma ficar vermelha, a saída é 1).

Variáveis: `TESTES_AFETADOS_LOTE` (arquivos de teste por processo, padrão 40),
`TESTES_AFETADOS_WORKERS` (processos de teste em paralelo, padrão 2), `TESTES_AFETADOS_TETO` (acima
deste número de arquivos de teste o produto fica para a CI, padrão 150; 0 desliga),
`TESTES_AFETADOS_TEMPO_MS` (teto de cada teste e hook, padrão 180000), `TESTES_AFETADOS_ISOLADO=1`
(tudo isolado, como antes da MIA-631) e `TESTES_AFETADOS_LISTAR=1` (só escolhe e lista).

**O vitest roda com o ambiente limpo** (`env -i`, só `PATH`, `HOME`, `TMPDIR`, `LANG`, `TZ=UTC` e
`NODE_ENV=test`), como na CI, que não tem segredo nenhum. O contêiner do time exporta credenciais de
verdade (chaves de IA, um `SUPABASE_URL` com a chave de serviço) que teste nenhum pode enxergar, e mais
duas coisas que reprovaram sem defeito na medição de 04/12:

- `NODE_ENV=production`: o vitest só põe `test` quando a variável está vazia, e com `production` o
  `lib/env.ts` cobra todos os segredos na importação (15 arquivos de cerca vermelhos com "Variáveis
  de ambiente inválidas");
- `OPENAI_BASE_URL` e outras `*_BASE_URL` exportadas vazias: o SDK da OpenAI recusa base vazia
  (`drain-loop-carrega-deps-sob-tsx` vermelho com "baseURL must be a non-empty string").

**O teto de tempo de cada teste sobe para 180 s, só na linha de comando.** Os 30 s do
`vitest.config.ts` são os da CI, numa máquina só dela. Aqui os 4 núcleos são divididos com o servidor
e as outras sessões, e as cercas que abrem processo ou varrem o repositório inteiro levaram de 31 a
107 s por teste, sem defeito. O `vitest.config.ts` e a CI ficam como estão; travamento continua
reprovando.

**Por que não `vitest related --run`:** a regra é a mesma (o teste entra se o arquivo mudado está no
grafo de imports dele), mas o `related`, para escolher, transforma pelo Vite o grafo inteiro de cada
um dos ~4.500 arquivos de teste. Medido em 04/12/2026 com um arquivo só do MCP mudado: passou de
10 min e de 2,9 GB só na escolha, sem rodar teste, e foi interrompido. O script lê os imports com o
parser do TypeScript (`ts.preProcessFile`, como o `vitest.cercas.ts`), sem transformar nada, e passa a
lista ao `vitest run`. Conta também `import type` e o caminho de `vi.mock`/`vi.importActual`: escolhe
um pouco a mais que o `related`, nunca a menos.

### 2.1 O que ele reprovou dos PRs de 03/12

Rodado sobre o commit de antes da correção, contra o merge-base com a `main`, com os padrões do
comando. A CI reprovou cada um por teste de unidade ou cerca (não só pelo typecheck).

| PR | Antes da correção | O que a CI reprovou | Resultado |
|---|---|---|---|
| MIA-539 (#241) | `8913b8b5db` | `mcp-de-implantacao-novidades-do-upstream-188` (Unit tests parte 2/8, run 47013809704; o Typecheck também, que é da seção 1) | sai 1: o mesmo teste e só ele. Cercas 421 de 421 verdes, 91 de 92 arquivos do produto verdes |
| MIA-479 (#242) | `829b3d5880` | cerca `documentacao-aponta-para-o-que-existe` (Cercas estruturais, run 47014638554) | sai 1: a mesma cerca. Com 3.620 testes escolhidos (795 mudados, a branch é grande), passou do teto e os testes do produto ficaram para a CI. Mais 2 cercas vermelhas por tempo, que a CI não acusou (ver abaixo) |

Repetido em 06/12/2026 com o modo sem isolamento (MIA-631), nas mesmas duas cabeças: as duas
continuam reprovadas pelo mesmo motivo. No #241, `mcp-de-implantacao-novidades-do-upstream-188` ficou
vermelho sem isolamento (73 ferramentas, esperava 69) e de novo na repetição isolada, e foi o único;
no #242, `documentacao-aponta-para-o-que-existe` ficou vermelha sem isolamento e de novo isolada, e as
outras 420 cercas passaram.

### 2.2 Limites medidos (04/12/2026)

No contêiner do time (4 núcleos divididos com o servidor e as outras sessões, carga entre 5 e 10),
pico de memória pela soma do RSS de todos os processos da árvore, amostrada a cada 0,5 s (conta duas
vezes a memória compartilhada; o real fica abaixo). O pior pico é o lote de 40 testes do MCP: o lote
limita a memória, então PR com mais testes leva mais tempo, não mais memória.

| Caso | Mudados | Testes escolhidos | Tempo | Pico de memória |
|---|---|---|---|---|
| Só a escolha, qualquer PR | 7 a 31 | — | 13 a 40 s | 151 MB |
| `vitest related` só para escolher (1 arquivo do MCP), interrompido | 1 | — | mais de 10 min | mais de 2,9 GB |
| PR típico de MCP: MIA-539 (#241) | 26 | 92, em 3 lotes | 86 min 49 s: escolha 23 s, cercas 35 min 15 s, lotes de 23 min 57 s, 22 min 49 s e 4 min 24 s | 2,42 GB (o maior processo, 1,06 GB) |
| Maior seleção: MIA-479 (#242), acima do teto, só as cercas | 795 | 3.620 (não rodam) | 27 min 52 s: escolha 33 s, cercas 27 min 18 s | 1,24 GB |

Seleção estimada em outros PRs recentes (sobre a árvore da MIA-546): de 63 a 103 arquivos de teste nos PRs de MCP (MIA-535, 539,
547, 552, 553, 562), 143 nos de canal (MIA-440, MIA-458), 480 na MIA-546 (mexe em
`lib/implantacao/agente.ts`, que o motor do agente importa) e mais de 3.300 nos que mexem em arquivo
que o produto inteiro importa (MIA-242, MIA-372, MIA-424, MIA-479). Por isso o teto padrão é 150.

**Onde está o tempo** (o retrato de 04/12, antes da MIA-631). Na memória o comando cabe com folga; o caro é o relógio. As cercas inteiras
levam 2,5 min na CI e de 29 a 35 min aqui. Nos testes do produto, cada arquivo do MCP importa uns 6.900
módulos e o vitest isola arquivo por arquivo, então o import se repete em cada um: no primeiro lote da
MIA-539, 1.969 s de import contra 385 s de teste. Cada processo do vitest ainda gasta uns 50 s carregando
o `vitest.config.ts` (a seleção das cercas). Medido também: `--pool=threads` foi uns 30% mais rápido nas
cercas, mas a CI roda em `forks` e o comando fica igual à CI.

**Depois da MIA-631 (06/12/2026).** Mesma régua, com o modo sem isolamento e o teto de 1024 MB de
heap. O contêiner não tem `/usr/bin/time` (nem root para instalar): o tempo e o maior processo (o
"Maximum resident set size" do `time -v`) vêm do `getrusage` dos filhos, e a soma da árvore, da
amostra do `/proc` a cada 0,5 s. Cada comando rodou em blocos de até 10 min (as cercas em
`--shard=1/3` a `3/3`, o lote 1 do #241 em duas metades de 20), então cada bloco paga de novo uns 50 s
de carregamento da config; num processo só o tempo fica um pouco abaixo. A carga da máquina ficou entre
4,5 e 6,8, e o lote 3 do #241 rodado isolado, para calibrar, levou 6 min 41 s contra 4 min 24 s em
04/12: a máquina estava cerca de 1,5 vez mais lenta.

| Caso | Antes (04/12) | Depois (06/12) | Maior processo | Soma da árvore |
|---|---|---|---|---|
| #241, cercas (421) | 35 min 15 s | 19 min 8 s, todas verdes (medido antes do teto de heap) | 0,96 GB | 2,03 GB |
| #241, lote 1 (40) | 23 min 57 s | 10 min 53 s (3 min 27 s, com teto de 640 MB, e 7 min 26 s), 40 de 40 verdes | 0,84 GB | 2,09 GB |
| #241, lote 2 (40) | 22 min 49 s | 4 min 28 s, mais 2 min 19 s da repetição isolada do vermelho | 1,05 GB | 2,38 GB |
| #241, lote 3 (12) | 4 min 24 s | 4 min 7 s, 12 de 12 verdes (2 min 38 s numa hora menos carregada) | 0,73 GB | 2,01 GB |
| **#241, total** (com a escolha, 23 s) | **86 min 49 s** | **uns 41 min**; descontada a carga pela calibração, uns 27 min | 1,05 GB | **2,38 GB** |
| #242, cercas (421), acima do teto | 27 min 18 s | 19 min 9 s (5 min 56 s, 3 min 45 s e 9 min 28 s), mais 40 s da repetição isolada da cerca vermelha | 0,74 GB | 1,76 GB |

O ganho vem quase todo do import: sem isolamento, os ~6.900 módulos de um arquivo do MCP carregam uma
vez por processo. O preço é memória por processo: o processo que carrega o MCP fica com uns 350 MB de
heap depois do primeiro arquivo e retém uns 20 MB a mais por arquivo, e sem teto o V8 adia a coleta e a
soma passava de 2,8 GB. Com 640 MB de teto os arquivos do MCP estouravam o heap; com 1024 MB o lote de
40 cabe em 2,38 GB, no mesmo tempo que sem teto.

A meta da MIA-631 era até 30 min e até 2,5 GB num PR típico de MCP. A memória cabe. O tempo medido
com a máquina carregada foi uns 41 min, e cai para uns 27 min só pela calibração, que é uma estimativa,
não uma medição na mesma carga de 04/12. **A CI continua sendo o juiz:** este comando adianta o
vermelho, e verde aqui não dispensa o `ci`, o `e2e` e o `perf` verdes.

**Vermelho por lentidão.** Teste que declara o próprio teto ignora o `--testTimeout` do comando, e
com a máquina carregada ainda pode estourar: na prova da MIA-479, `sem-nome-de-cliente-no-repositorio`
("Test timed out in 60000ms") e `drain-loop-carrega-deps-sob-tsx` ("não resolveu sob tsx:" sem mais
nada, o processo filho morto aos 60 s). Na prova da MIA-539 os dois passaram. Quando o erro é de tempo,
rode o arquivo sozinho (`NODE_ENV=test npx vitest run <arquivo>`) antes de procurar defeito.

**O que ele não pega:** teste que lê o arquivo mudado por `fs` sem importá-lo e não é cerca (ex.: um
teste do produto que varre `lib/` atrás de um padrão), teste de banco (`test:invariants`), e2e e o
que só o `next build` acusa. Esses ficam com a CI.

## 3. Fluxos do upstream desligados

Fluxos do upstream desligados neste fork pela aba Actions: `release` e `acolhida` (este em 04/12,
MIA-574: `startup_failure` em todo PR; a guarda dele só roda no repositório do upstream).

## 4. A faixa das fusões e as réguas do fork (MIA-629)

```bash
bash scripts/faixa-das-fusoes.sh                    # a branch contra a faixa até upstream/main
bash scripts/faixa-das-fusoes.sh --ate v1.133.0     # até outro alvo (a pilha de fusões do dia)
bash scripts/faixa-das-fusoes.sh --regua [<ref>]    # as réguas das marcas; com <ref>, o que mudou desde ela
```

**Quando rodar:** antes de começar a tarefa (para saber se o arquivo que você vai mexer está na
faixa) e de novo antes do push, depois de `git fetch origin` e `git fetch upstream --tags`. O
comando não faz fetch: com o upstream velho, a faixa sai menor do que é.

**O que confere:** a faixa é o que o upstream mudou entre a última tag dele que já está na
`origin/main` (as `v1.21.0-mia.*` não contam) e o alvo. O comando lista os arquivos da branch
(`origin/main...HEAD`, o que está commitado) que caem nela, cada um com os commits do upstream na
faixa e as marcas `FORK MIA` que tem. Cada arquivo desses vira conflito na pilha da Fusão, e cada
marca é um encaixe nosso que pode sumir calado na resolução. Em 05/12, 6 dos 8 PRs abertos sobre a
`main` estavam na faixa.

**Quando acusa** (sai 1): avise o Diretor de Desenvolvimento na tarefa, com a saída do comando,
antes de seguir. Ele decide se a mudança espera a fusão, se sai de outro jeito (arquivo nosso,
ponto de ligação curto) ou se segue assim e entra no aviso para a Fusão. Sai 0 quando nada cai na
faixa e 2 quando o comando não pôde rodar (sem o remoto `upstream`, ref que não existe).

**As réguas** (`--regua`, sai sempre 0) são as do documento `divida` da MIA-137: as marcas em
arquivo que também existe no upstream (com tudo e sem `tests/`, `docs/`, `.github/` e `supabase/`),
os 10 arquivos com mais marcas, quanto disso cai na faixa e, com a ref anterior, a diferença
arquivo a arquivo contra o mesmo upstream. `--de <ref>` mede outra cabeça (a de um PR) sem trocar
de branch, e `--upstream <ref>` e `--base <ref>` repetem uma medição antiga. Medido na
`ab651fe569` (a .126) com o upstream em `ed002e822e`: 476 arquivos e 1.371 marcas, 148 e 552 na
faixa até o upstream, 95 e 409 até a `v1.133.0`. Leva uns 5 s, e uns 10 s com a ref anterior (medido em 06/12: 9 s).

**A catraca das marcas** (MIA-636, dívida 1): `bash scripts/catraca-das-marcas.sh` diz se a branch
põe marca `FORK MIA` nova em arquivo que existe no upstream, contando do merge-base com a
`origin/main` até o `HEAD` e com a mesma conta das réguas (linhas, sem as quatro pastas). Rode
antes do push, junto com o `faixa-das-fusoes.sh`. Sai 1 com a lista "antes → depois  arquivo"
quando algum arquivo ganhou marca, 0 quando nenhum ganhou e 2 quando não pôde rodar; `--base`,
`--de` e `--upstream` trocam as refs, como acima. O job `catraca-das-marcas`
(`.github/workflows/catraca-das-marcas.yml`) roda o mesmo comando em todo PR, contra a base dele,
e fica vermelho quando acusa. Quando acusa, leve o trecho para um arquivo nosso e deixe no do
upstream só um ponto de ligação curto, ou explique no PR por que não dá. A exceção é o rótulo
`marca-fork-aceita`: com ele, o job imprime a mesma lista e passa. **Quem põe o rótulo é o
Revisor**, com o motivo num comentário do PR, **nunca o autor**. O check não é obrigatório na
proteção da `main`; tornar obrigatório é decisão do Gabriel.

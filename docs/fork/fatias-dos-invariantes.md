# As fatias dos invariantes de banco na CI

Desde a MIA-346 (28/11/2026); paralelo dentro da fatia desde a MIA-399 (29/11/2026). Peça só do fork: o upstream roda `test:db` numa perna só por major.

## 1. O que é

O job `invariants-majors` do `ci.yml` roda a suíte de banco (`pnpm test:db`, ~780 arquivos de
`tests/invariants`, um banco novo por arquivo, 3 arquivos ao mesmo tempo, cada um no seu Postgres) numa matriz **major do Postgres × fatia**.
São **4 fatias** por major (`--shard=N/4`). O agregado `invariants`, que é o check obrigatório, só
fica verde se todas as fatias de todas as majors passarem.

## 2. Por que por peso, e não pelo hash do vitest

Medido em 28/11/2026 em 33 jobs de 7 rodadas verdes do `ci.yml` (tabela completa na MIA-346):

| parte da fatia | tempo |
|---|---|
| preparar o runner (checkout, Node, pnpm) | 0,4 a 0,8 min |
| subir o Postgres | ~0,2 min |
| aplicar o schema (os dois baselines, install + update) | 0,1 a 0,4 min |
| vitest | 12 a 27 min |

O peso é teste, não schema: guardar o banco com o baseline aplicado economizaria menos de meio
minuto por fatia. O problema era a divisão. O `--shard` do vitest ordena os arquivos pelo hash do
caminho e corta em pedaços com o mesmo número de arquivos, e 6 arquivos somam 24% do tempo (o mais
pesado leva ~165 s; a mediana é ~1 s). A fatia que recebia os pesados era sempre o caminho crítico:
com 3 fatias, a 1 levava 18 a 27 min e a mais leve 12 a 17.

Agora quem corta é o sequenciador da suíte (`vitest.fatias.ts`, ligado em `vitest.db.config.ts`): maior peso primeiro, cada arquivo vai para a fatia mais leve até ali. A
divisão é determinística, então cada fatia a calcula sozinha e as quatro somam a suíte inteira. A
ordem dentro da fatia continua sorteada (issue #207), com a semente no log como antes.

O sequenciador e a tabela moram na raiz, e não em `tests/`: `vitest.db.config.ts` os importa e entra
na imagem, onde `tests/` não entra (`.dockerignore`). Em `tests/` o `next build` quebraria (TS2307);
quem guarda é `tests/unit/pr-mexe-na-imagem.test.ts`.

## 3. Um Postgres por trabalhador dentro da fatia (MIA-399)

Medido em 29/11/2026, 36 jobs verdes de 5 rodadas (tabela completa na MIA-399), com as quatro
fatias por peso já no ar:

| parte da fatia | tempo |
|---|---|
| job inteiro | 701 a 1101 s (12 a 18 min) |
| subir o Postgres + prelude + sondas + os dois baselines (install e update) + conferência do kit | 17 a 36 s |
| vitest | 647 a 1032 s |

O equilíbrio entre as fatias já estava feito; o que sobrava era o vitest em série e o ruído do
executor hospedado (na mesma rodada, mesmos arquivos, a (17, 4) levou 1021 s e a (15, 4) 807 s).
Uma 5ª fatia daria ~13 min; para ficar abaixo de 10 só com fatias seriam 8 por major, e cada fatia é
um job a mais na fila do Actions.

Então o paralelo é dentro da fatia. Com `TEST_DB_TRABALHADORES=N` (o `ci.yml` pede 3 no hospedado e
1 no runner próprio), o `scripts/test-db.sh`:

1. sobe N containers iguais (`deskcomm-test-db-<pid>`, `…-2`, `…-3`);
2. prepara cada um do zero pela mesma função `preparar_banco` (molde, prelude, sondas de ACL,
   install, molde de aplicação única, update, conferência do kit, banco `postgres`);
3. roda o vitest com `maxWorkers=N` e passa as listas em `TEST_DB_CONTAINERS` e `TEST_DB_PORTS`.

O setupFile (`tests/db/banco-limpo-por-arquivo.ts`) troca `TEST_DB_CONTAINER` e `TEST_DB_PORT` pelo
par do trabalhador (`VITEST_POOL_ID`, de 1 a N, preso ao arquivo enquanto ele roda) antes de
recriar o banco. Cada container recebe um arquivo por vez, como antes: o que os invariantes supõem
com `fileParallelism: false` (o cluster é só dele: papéis, ACL, contagens globais) continua valendo.
Banco separado no mesmo cluster não serviria, porque papel é do cluster.

Sem a variável, `pnpm test:db` roda em série com um container, como sempre.

## 4. A tabela de pesos

`vitest.fatias.pesos.json`: segundos medidos por arquivo (mediana), só os de 5 s ou mais.
Arquivo fora da tabela (novo, ou leve) pesa 1,2 s. Mais 0,6 s fixos por arquivo (o banco copiado do
molde e o import).

Tabela velha **não deixa teste de fora**, só desequilibra. Refaça quando uma fatia passar a levar
bem mais que as outras ou quando entrar um invariante pesado:

```bash
for r in <id1> <id2> <id3>; do gh run view "$r" -R gabrielmket/mia --log > "/tmp/ci-$r.log"; done
node scripts/peso-dos-invariantes.mjs /tmp/ci-*.log
```

Use rodadas verdes. O script lê as linhas `✓ tests/invariants/... (N tests) 1234ms` do vitest.

## 5. O que protege

- `tests/unit/fatia-por-peso.test.ts`: com 1 a 6 fatias, todo arquivo roda exatamente uma vez;
  arquivo novo cai numa fatia só; a divisão não depende da ordem de entrada; as 4 fatias ficam
  equilibradas; a config usa o sequenciador; a ordem é sorteada pela semente.
- `tests/unit/invariants-majors-em-fatias.test.ts`: a lista `fatia:` da matriz e o N do `--shard`
  são o mesmo número, a fatia está no `concurrency:`, o `update.sh` roda na fatia 1.
- `tests/unit/test-db-um-banco-por-trabalhador.test.ts`: cada trabalhador fica com um container e a
  porta dele, nunca dois no mesmo; lista torta recusa; o script prepara todos os containers e
  derruba todos; a config tira o `maxWorkers` da mesma variável; o `ci.yml` pede os trabalhadores.

## 6. Conferir depois de uma fusão

1. `git grep -n "sequencer: SequenciadorDosInvariantes" vitest.db.config.ts` (se a fusão reescrever
   a config, o corte volta ao hash sem nenhum teste de banco reprovar).
2. `git grep -n "fatia: \[1, 2, 3, 4\]\|--shard=\${{ matrix.fatia }}/4" .github/workflows/ci.yml`.
3. `git grep -n "paralelismoDosInvariantes(process.env.TEST_DB_TRABALHADORES)" vitest.db.config.ts` e
   `git grep -n "bancoDoTrabalhador" tests/db/banco-limpo-por-arquivo.ts` (se a fusão trouxer o
   `fileParallelism: false` de volta, a suíte só fica lenta; se trouxer `fileParallelism: true` sem
   o setupFile, dois arquivos dividem o banco).
4. `npx vitest run tests/unit/fatia-por-peso.test.ts tests/unit/invariants-majors-em-fatias.test.ts tests/unit/test-db-um-banco-por-trabalhador.test.ts`.

## 7. Riscos

- A suíte depende de `BaseSequencer` de `vitest/node`. Numa major nova do vitest, conferir se o
  sequenciador próprio ainda é respeitado com `--sequence.shuffle.files=true` (no 4.1, a config só
  troca para o sorteador dele quando não há sequenciador declarado).
- Uma fatia a mais é um job a mais por major. Com o executor hospedado, a fila do Actions conta:
  numa rodada com muita coisa ao mesmo tempo, a espera por runner pode comer parte do ganho.
- Com 3 trabalhadores, invariante que mede tempo de parede (espera de trava, `pg_sleep`) disputa CPU
  com os outros dois. Se um passar a falhar só no paralelo, o conserto é no teste ou baixar o 3 do
  `ci.yml`, nunca marcar o teste como opcional.
- Teste novo que use recurso do HOST com nome fixo (porta, arquivo em `/tmp`, nome de container)
  colide entre trabalhadores. Os de hoje usam `listen(0)` e `mkdtemp`.

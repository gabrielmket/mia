#!/usr/bin/env bash
# Prova do `pnpm testes:afetados` (scripts/testes-afetados.sh, MIA-581) em
# repositórios git DESCARTÁVEIS. O typescript é o do próprio repositório (por
# link); o vitest é FALSO (um script em node_modules/.bin que anota os
# argumentos e sai com o código que o caso pede), então nenhum teste de verdade
# roda e nada aqui toca o clone de quem roda.
#
#   bash tests/shell/testes-afetados.test.sh
#
# O que está sob prova:
#   a. base que não existe: sai 2 (falha do comando).
#   b. sem mudança: escolhe 0 e sai 0.
#   c. arquivo mudado que um teste importa por cadeia (e por `@/`) entra; o que
#      não importa nada mudado fica de fora; teste fora do include (e2e) também.
#   d. `vi.mock("../lib/a")` conta como import.
#   e. LISTAR só lista: o vitest não é chamado.
#   f. acima do teto: as cercas rodam, o produto não; sai 2 com cercas verdes e
#      1 com cerca vermelha.
#   g. códigos: tudo verde sai 0 (um processo por lote); teste vermelho sai 1;
#      vitest que morre (137, memória) sai 2.
#   h. sem isolamento (MIA-631): lote e cercas rodam com a config rápida; o
#      arquivo vermelho assim roda de novo sozinho e isolado, e só reprova se
#      falhar também isolado; com TESTES_AFETADOS_ISOLADO=1 roda como antes.
set -uo pipefail

RAIZ="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"

falhas=0; casos=0
ok()   { casos=$((casos+1)); printf '  ✓ %s\n' "$1"; }
falha(){ casos=$((casos+1)); falhas=$((falhas+1)); printf '  ✗ %s\n     %s\n' "$1" "${2:-}"; }
assert_exit() { if [ "$1" = "$2" ]; then ok "$3"; else falha "$3" "exit esperado $2, veio $1; saída: $(head -c 800 <<<"${4:-}")"; fi; }
assert_contains() { if grep -qF -- "$2" <<<"$1"; then ok "$3"; else falha "$3" "esperava conter '$2'; saída: $(head -c 800 <<<"$1")"; fi; }
assert_not_contains() { if grep -qF -- "$2" <<<"$1"; then falha "$3" "não esperava '$2'; saída: $(head -c 800 <<<"$1")"; else ok "$3"; fi; }

if [ ! -f "$RAIZ/node_modules/typescript/package.json" ]; then
  echo "testes-afetados.test: sem node_modules/typescript em $RAIZ (rode pnpm install)." >&2
  exit 1
fi

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
# ── isolamento do git: nada aqui escreve fora de "$TMP" (molde de colisao-de-migration) ──
# Um GIT_DIR herdado (a suíte rodada de dentro de um hook ou de um `rebase --exec`)
# manda por cima do `git -C`, e um diretório que não é repositório sobe até o pai.
#   1. zera o ambiente local do git herdado — o idioma canônico do próprio git, na
#      forma que a cerca `testes-de-shell-nao-vazam-identidade` reconhece;
#   2. a descoberta de repositório nunca sobe para fora de "$TMP";
#   3. identidade de commit por ambiente, não por `git config`.
unset $(git rev-parse --local-env-vars)
export GIT_CEILING_DIRECTORIES="$TMP"
export GIT_AUTHOR_NAME="Teste" GIT_AUTHOR_EMAIL="teste@exemplo.invalid"
export GIT_COMMITTER_NAME="Teste" GIT_COMMITTER_EMAIL="teste@exemplo.invalid"

# Repositório descartável: a branch "principal" faz o papel da origin/main.
#   tests/a.test.ts     importa lib/b.ts, que importa lib/a.ts      (cadeia)
#   tests/alias.test.ts importa "@/lib/b"                            (alias)
#   tests/m.test.ts     só faz vi.mock("../lib/a")                   (mock)
#   tests/c.test.ts     importa lib/c.ts, que não importa nada mudado
#   tests/e2e/x.spec.ts importa lib/a.ts, mas o vitest exclui tests/e2e
novo_repo() {
  local r="$TMP/$1"
  mkdir -p "$r/scripts" "$r/lib" "$r/tests/e2e" "$r/node_modules/.bin" "$r/node_modules/vitest"
  cp "$RAIZ/scripts/testes-afetados.sh" "$r/scripts/"
  ln -s "$RAIZ/node_modules/typescript" "$r/node_modules/typescript"
  printf '{ "name": "vitest", "version": "0.0.0-falso" }\n' >"$r/node_modules/vitest/package.json"
  # O vitest falso roda com `env -i` (o script limpa o ambiente), então o que ele
  # precisa saber vem por arquivo, com o caminho gravado aqui.
  : >"$TMP/$1.chamadas"
  printf '0\n' >"$TMP/$1.codigo-cercas"
  printf '0\n' >"$TMP/$1.codigo-produto"
  # Sem isolamento (com --config), grava no relatório JSON os arquivos de
  # "$TMP/$1.vermelhos". Isolado (sem --config), quando o caso criou
  # "$TMP/$1.vermelhos-isolado", é a repetição: reprova só o arquivo listado lá.
  cat >"$r/node_modules/.bin/vitest" <<SH
#!/usr/bin/env bash
echo "\$*" >>"$TMP/$1.chamadas"
case " \$* " in
  *" --config "*)
    for a in "\$@"; do
      case "\$a" in --outputFile.json=*) rel="\${a#--outputFile.json=}" ;; esac
    done
    if [ -n "\${rel:-}" ] && [ -s "$TMP/$1.vermelhos" ]; then
      node -e 'const fs = require("fs"); const n = fs.readFileSync(process.argv[1], "utf8").split("\\n").filter(Boolean);
        fs.writeFileSync(process.argv[2], JSON.stringify({ success: false, testResults: n.map((name) => ({ name, status: "failed" })) }));' \\
        "$TMP/$1.vermelhos" "\$rel"
    fi ;;
  *)
    if [ -e "$TMP/$1.vermelhos-isolado" ]; then
      for a in "\$@"; do grep -qxF -- "\$a" "$TMP/$1.vermelhos-isolado" && exit 1; done
      exit 0
    fi ;;
esac
case " \$* " in
  *" --project cercas "*) exit "\$(cat "$TMP/$1.codigo-cercas")" ;;
  *) exit "\$(cat "$TMP/$1.codigo-produto")" ;;
esac
SH
  chmod +x "$r/node_modules/.bin/vitest"
  printf 'node_modules\n' >"$r/.gitignore"
  printf 'export const a = 1;\n' >"$r/lib/a.ts"
  printf 'import { a } from "./a";\nexport const b = a + 1;\n' >"$r/lib/b.ts"
  printf 'export const c = 3;\n' >"$r/lib/c.ts"
  printf 'import { b } from "../lib/b";\nconsole.log(b);\n' >"$r/tests/a.test.ts"
  printf 'import { b } from "@/lib/b";\nconsole.log(b);\n' >"$r/tests/alias.test.ts"
  printf 'import { vi } from "vitest";\nvi.mock("../lib/a");\n' >"$r/tests/m.test.ts"
  printf 'import { c } from "../lib/c";\nconsole.log(c);\n' >"$r/tests/c.test.ts"
  printf 'import { a } from "../../lib/a";\nconsole.log(a);\n' >"$r/tests/e2e/x.spec.ts"
  git -C "$r" init -q -b principal
  git -C "$r" add -A
  git -C "$r" commit -q -m base
  git -C "$r" checkout -q -b trabalho
  echo "$r"
}

# Muda lib/a.ts num commit da branch.
mexer_em_a() {
  printf 'export const a = 2;\n' >"$1/lib/a.ts"
  git -C "$1" commit -q -am "muda a"
}

rodar() { # rodar <repo> [args...] — ecoa a saída e devolve o código em $codigo
  local r="$1"; shift
  saida="$(cd "$r" && bash scripts/testes-afetados.sh "$@" 2>&1)"; codigo=$?
}

echo "testes-afetados"

# a. base inexistente
r="$(novo_repo a)"
TESTES_AFETADOS_LISTAR=1 rodar "$r" nao-existe
assert_exit "$codigo" 2 "a. base inexistente sai 2" "$saida"
assert_contains "$saida" "a base 'nao-existe' não existe" "a. e diz qual base faltou"

# b. sem mudança
r="$(novo_repo b)"
TESTES_AFETADOS_LISTAR=1 rodar "$r" principal
assert_exit "$codigo" 0 "b. sem mudança sai 0" "$saida"
assert_contains "$saida" "0 arquivo(s) mudado(s)" "b. nenhum mudado"
assert_contains "$saida" "0 arquivo(s) de teste os importam" "b. e escolhe 0"

# c, d, e. a escolha
r="$(novo_repo c)"; mexer_em_a "$r"
TESTES_AFETADOS_LISTAR=1 rodar "$r" principal
assert_exit "$codigo" 0 "c. LISTAR sai 0" "$saida"
assert_contains "$saida" "3 arquivo(s) de teste os importam" "c. escolhe 3"
assert_contains "$saida" "  tests/a.test.ts" "c. o teste que importa por cadeia entra"
assert_contains "$saida" "  tests/alias.test.ts" "c. o import por @/ entra"
assert_not_contains "$saida" "tests/c.test.ts" "c. o teste que não importa o mudado fica de fora"
assert_not_contains "$saida" "tests/e2e/x.spec.ts" "c. o e2e (fora do include do vitest) fica de fora"
assert_contains "$saida" "  tests/m.test.ts" "d. vi.mock conta como import"
assert_exit "$(wc -c <"$TMP/c.chamadas" | tr -d ' ')" 0 "e. LISTAR não chama o vitest"

# f. teto
r="$(novo_repo f1)"; mexer_em_a "$r"
TESTES_AFETADOS_TETO=2 rodar "$r" principal
assert_exit "$codigo" 2 "f. acima do teto, com cercas verdes, sai 2" "$saida"
assert_contains "$(cat "$TMP/f1.chamadas")" "--project cercas" "f. as cercas rodaram"
assert_not_contains "$(cat "$TMP/f1.chamadas")" "--project produto" "f. o produto não rodou"
assert_contains "$saida" "não foram conferidos" "f. e diz que não conferiu"

r="$(novo_repo f2)"; mexer_em_a "$r"; printf '1\n' >"$TMP/f2.codigo-cercas"
TESTES_AFETADOS_TETO=2 rodar "$r" principal
assert_exit "$codigo" 1 "f. acima do teto, com cerca vermelha, sai 1" "$saida"
assert_contains "$saida" "VERMELHO" "f. e diz vermelho"

# g. códigos
r="$(novo_repo g1)"; mexer_em_a "$r"
TESTES_AFETADOS_LOTE=1 rodar "$r" principal
assert_exit "$codigo" 0 "g. tudo verde sai 0" "$saida"
assert_exit "$(grep -c -- '--project produto' "$TMP/g1.chamadas")" 3 "g. um processo por lote (3 lotes de 1)"
assert_contains "$(cat "$TMP/g1.chamadas")" "$r/tests/a.test.ts" "g. o lote recebe caminho absoluto"

r="$(novo_repo g2)"; mexer_em_a "$r"; printf '1\n' >"$TMP/g2.codigo-produto"
rodar "$r" principal
assert_exit "$codigo" 1 "g. teste vermelho sai 1" "$saida"
assert_contains "$saida" "VERMELHO" "g. e diz vermelho"

r="$(novo_repo g3)"; mexer_em_a "$r"; printf '137\n' >"$TMP/g3.codigo-produto"
rodar "$r" principal
assert_exit "$codigo" 2 "g. vitest morto por memória (137) sai 2" "$saida"
assert_contains "$saida" "não é teste vermelho" "g. e não chama de teste vermelho"

# h. sem isolamento, e a repetição isolada do que falhou
r="$(novo_repo h1)"; mexer_em_a "$r"; printf '1\n' >"$TMP/h1.codigo-produto"
printf '%s\n' "$r/tests/a.test.ts" >"$TMP/h1.vermelhos"; : >"$TMP/h1.vermelhos-isolado"
rodar "$r" principal
assert_exit "$codigo" 0 "h. vermelho só sem isolamento, verde isolado: sai 0" "$saida"
assert_contains "$(grep -- '--project produto' "$TMP/h1.chamadas" | head -1)" "--config $r/scripts/vitest.testes-afetados.config.ts" "h. o lote roda com a config sem isolamento"
assert_contains "$(grep -v -- '--config' "$TMP/h1.chamadas" | grep -- '--project produto')" "$r/tests/a.test.ts" "h. o arquivo vermelho roda de novo sem a config rápida"
assert_exit "$(grep -v -- '--config' "$TMP/h1.chamadas" | grep -c -- '--project produto')" 1 "h. só o arquivo vermelho é repetido"
assert_contains "$saida" "sozinho e isolado" "h. e diz que repetiu isolado"

r="$(novo_repo h2)"; mexer_em_a "$r"; printf '1\n' >"$TMP/h2.codigo-produto"
printf '%s\n' "$r/tests/a.test.ts" >"$TMP/h2.vermelhos"; printf '%s\n' "$r/tests/a.test.ts" >"$TMP/h2.vermelhos-isolado"
rodar "$r" principal
assert_exit "$codigo" 1 "h. vermelho também isolado: sai 1" "$saida"
assert_contains "$saida" "VERMELHO em" "h. e diz vermelho"
assert_contains "$saida" "tests/a.test.ts (isolado)" "h. e diz qual arquivo"

r="$(novo_repo h3)"; mexer_em_a "$r"; printf '1\n' >"$TMP/h3.codigo-cercas"
printf '%s\n' "$r/tests/cerca.test.ts" >"$TMP/h3.vermelhos"; : >"$TMP/h3.vermelhos-isolado"
rodar "$r" principal
assert_exit "$codigo" 0 "h. cerca vermelha só sem isolamento, verde isolada: sai 0" "$saida"
assert_contains "$(grep -v -- '--config' "$TMP/h3.chamadas")" "--project cercas" "h. a cerca roda de novo isolada"

r="$(novo_repo h4)"; mexer_em_a "$r"
TESTES_AFETADOS_ISOLADO=1 rodar "$r" principal
assert_exit "$codigo" 0 "h. ISOLADO=1 verde sai 0" "$saida"
assert_not_contains "$(cat "$TMP/h4.chamadas")" "--config" "h. ISOLADO=1 não usa a config rápida"

echo
if [ "$falhas" -ne 0 ]; then
  echo "testes-afetados.test: $falhas de $casos casos falharam."
  exit 1
fi
echo "testes-afetados.test: $casos casos ok."

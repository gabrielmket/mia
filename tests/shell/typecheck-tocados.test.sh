#!/usr/bin/env bash
# Prova do `pnpm typecheck:tocados` (scripts/typecheck-tocados.sh + .mjs, MIA-576)
# em repositórios git DESCARTÁVEIS, com um tsconfig mínimo e o typescript do
# próprio repositório (node_modules por link). Nada aqui toca o clone de quem roda.
#
#   bash tests/shell/typecheck-tocados.test.sh
#
# O que está sob prova:
#   1. sem .ts/.tsx tocado: sai 0 e diz que não há nada a conferir.
#   2. base que não existe: sai 2 (falha do comando, não erro de tipo).
#   3. erro de tipo em arquivo commitado na branch: sai 1 e mostra arquivo, linha e código.
#   4. erro num arquivo NÃO tocado que o tocado importa: não conta (sai 0).
#   5. mudança não commitada e arquivo novo não adicionado entram no conjunto.
#   6. arquivo em scripts/ fica de fora, como no tsconfig.typecheck.json.
#   7. em lotes (um arquivo por processo), o erro do segundo lote ainda reprova.
#   8. o .d.ts global versionado entra no programa (sem ele, erro que a CI não acusa).
set -uo pipefail

RAIZ="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"

falhas=0; casos=0
ok()   { casos=$((casos+1)); printf '  ✓ %s\n' "$1"; }
falha(){ casos=$((casos+1)); falhas=$((falhas+1)); printf '  ✗ %s\n     %s\n' "$1" "${2:-}"; }
assert_exit() { if [ "$1" = "$2" ]; then ok "$3"; else falha "$3" "exit esperado $2, veio $1; saída: $(head -c 800 <<<"${4:-}")"; fi; }
assert_contains() { if grep -qF -- "$2" <<<"$1"; then ok "$3"; else falha "$3" "esperava conter '$2'; saída: $(head -c 800 <<<"$1")"; fi; }
assert_not_contains() { if grep -qF -- "$2" <<<"$1"; then falha "$3" "não esperava '$2'; saída: $(head -c 800 <<<"$1")"; else ok "$3"; fi; }

if [ ! -f "$RAIZ/node_modules/typescript/package.json" ]; then
  echo "typecheck-tocados.test: sem node_modules/typescript em $RAIZ (rode pnpm install)." >&2
  exit 1
fi

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
# ── isolamento do git: nada aqui escreve fora de "$TMP" (molde de colisao-de-migration) ──
# Um GIT_DIR herdado (a suíte rodada de dentro de um hook ou de um `rebase --exec`)
# manda por cima do `git -C`, e um diretório que não é repositório sobe até o pai.
#   1. zera o ambiente local do git herdado — o idioma canônico do próprio git, na
#      forma que a cerca `testes-de-shell-nao-vazam-identidade` reconhece;
#   2. a descoberta de repositório nunca sobe para fora de "$TMP".
unset $(git rev-parse --local-env-vars)
export GIT_CEILING_DIRECTORIES="$TMP"

# Repositório descartável: a branch "principal" faz o papel da origin/main.
novo_repo() {
  local r="$TMP/$1"
  mkdir -p "$r/scripts" "$r/lib" "$r/types"
  cp "$RAIZ/scripts/typecheck-tocados.sh" "$RAIZ/scripts/typecheck-tocados.mjs" "$r/scripts/"
  ln -s "$RAIZ/node_modules" "$r/node_modules"
  cat >"$r/tsconfig.json" <<'JSON'
{ "compilerOptions": { "strict": true, "noEmit": true, "skipLibCheck": true, "target": "ES2022",
  "module": "esnext", "moduleResolution": "bundler", "types": [] } }
JSON
  cat >"$r/tsconfig.typecheck.json" <<'JSON'
{ "extends": "./tsconfig.json", "include": ["**/*.ts", "**/*.tsx"], "exclude": ["node_modules", "scripts/**"] }
JSON
  printf 'node_modules\n' >"$r/.gitignore"
  printf 'export const um: number = 1;\n' >"$r/lib/a.ts"
  # Erro já existente na base, num arquivo que ninguém toca (caso 4).
  printf 'export const velho: number = "texto";\n' >"$r/lib/velho.ts"
  printf 'declare const GLOBAL_DO_TESTE: string;\n' >"$r/types/global.d.ts"
  printf '# leia-me\n' >"$r/LEIAME.md"
  git -C "$r" init -q -b principal
  git -C "$r" -c user.email=t@exemplo.invalid -c user.name=teste add -A
  git -C "$r" -c user.email=t@exemplo.invalid -c user.name=teste commit -q -m base
  git -C "$r" checkout -q -b trabalho
  echo "$r"
}
commitar() { git -C "$1" -c user.email=t@exemplo.invalid -c user.name=teste add -A && git -C "$1" -c user.email=t@exemplo.invalid -c user.name=teste commit -q -m "$2"; }
rodar() { local r="$1"; shift; (cd "$r" && "$@" bash scripts/typecheck-tocados.sh principal 2>&1); }

echo "typecheck-tocados"

# 1
r="$(novo_repo c1)"
printf '# mudou\n' >>"$r/LEIAME.md"; commitar "$r" md
out="$(rodar "$r")"; assert_exit $? 0 "1. sem .ts tocado sai 0" "$out"
assert_contains "$out" "Nada a conferir" "1. e diz que não há nada a conferir"

# 2
out="$(cd "$r" && bash scripts/typecheck-tocados.sh nao-existe 2>&1)"; assert_exit $? 2 "2. base inexistente sai 2" "$out"

# 3
r="$(novo_repo c3)"
printf 'export const b: number = "nao e numero";\n' >"$r/lib/b.ts"; commitar "$r" b
out="$(rodar "$r")"; assert_exit $? 1 "3. erro de tipo no tocado sai 1" "$out"
assert_contains "$out" "lib/b.ts(1,14): error TS2322" "3. e mostra arquivo, linha e código"

# 4
r="$(novo_repo c4)"
printf 'import { velho } from "./velho";\nexport const c = velho + 1;\n' >"$r/lib/c.ts"; commitar "$r" c
out="$(rodar "$r")"; assert_exit $? 0 "4. erro em arquivo não tocado do grafo não conta" "$out"
assert_not_contains "$out" "lib/velho.ts" "4. e não aparece na saída"

# 5
r="$(novo_repo c5)"
printf 'export const um: number = "mudou sem commit";\n' >"$r/lib/a.ts"
out="$(rodar "$r")"; assert_exit $? 1 "5. mudança não commitada entra" "$out"
git -C "$r" checkout -q -- lib/a.ts
printf 'export const novo: string = 2;\n' >"$r/lib/novo.ts"
out="$(rodar "$r")"; assert_exit $? 1 "5. arquivo novo não adicionado entra" "$out"
assert_contains "$out" "lib/novo.ts(1,14)" "5. e o erro é dele"

# 6
r="$(novo_repo c6)"
printf 'export const s: number = "fora";\n' >"$r/scripts/fora.ts"; commitar "$r" s
out="$(rodar "$r")"; assert_exit $? 0 "6. arquivo em scripts/ fica de fora" "$out"

# 7
r="$(novo_repo c7)"
printf 'export const x1: number = 1;\n' >"$r/lib/x1.ts"
printf 'export const x2: number = "dois";\n' >"$r/lib/x2.ts"; commitar "$r" x
out="$(rodar "$r" env TYPECHECK_TOCADOS_LOTE=1)"; assert_exit $? 1 "7. em lotes, o erro do segundo lote reprova" "$out"
assert_contains "$out" "2 lote(s) de até 1" "7. e foram dois lotes"

# 8
r="$(novo_repo c8)"
printf 'export const g: string = GLOBAL_DO_TESTE;\n' >"$r/lib/g.ts"; commitar "$r" g
out="$(rodar "$r")"; assert_exit $? 0 "8. o .d.ts global entra no programa" "$out"

echo
if [ "$falhas" -ne 0 ]; then
  echo "typecheck-tocados.test: $falhas de $casos falharam."
  exit 1
fi
echo "typecheck-tocados.test: $casos casos ok."

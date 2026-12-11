#!/usr/bin/env bash
# Typecheck só dos arquivos .ts/.tsx que a branch mudou (MIA-576).
#
# Por que existe: o `pnpm typecheck` do projeto inteiro pede mais de 6 GB (a CI
# roda com 12 GB) e o contêiner do time tem 3 GB, então ninguém rodava antes do
# push. Em 03/12/2026, 5 PRs perderam uma rodada inteira de CI por erro de tipo
# real. Medição e limites em docs/fork/ci-do-fork.md.
#
# Este script escolhe os arquivos; quem confere os tipos é
# scripts/typecheck-tocados.mjs (o porquê de ser a API do TypeScript e não um
# `tsc --noEmit` com tsconfig temporário está no cabeçalho dele).
#
# Uso:
#   pnpm typecheck:tocados              # contra o merge-base com origin/main
#   pnpm typecheck:tocados <ref>        # contra outra base (ex.: a branch de que a sua depende)
#   TYPECHECK_TOCADOS_HEAP_MB=2000 pnpm typecheck:tocados   # teto do heap do V8 (padrão 2500)
#   TYPECHECK_TOCADOS_LOTE=100 pnpm typecheck:tocados       # arquivos por processo (padrão 200)
#
# Entra no conjunto: o que mudou nos commits da branch, o que mudou e não foi
# commitado, e arquivo novo ainda não adicionado. Fica de fora o que o
# tsconfig.typecheck.json exclui (scripts/, node_modules, .next, dist) e
# arquivo apagado.
#
# Saída: 0 sem erro (ou sem .ts/.tsx tocado), 1 com erro de tipo em arquivo
# tocado, 2 se o próprio comando falhou (dependências, memória, base inválida).
set -euo pipefail

raiz="$(git rev-parse --show-toplevel)"
cd "$raiz"

[[ "${1:-}" == "--" ]] && shift
base_ref="${1:-origin/main}"
heap_mb="${TYPECHECK_TOCADOS_HEAP_MB:-2500}"

if ! git rev-parse --verify --quiet "$base_ref^{commit}" >/dev/null; then
  echo "typecheck-tocados: a base '$base_ref' não existe. Rode 'git fetch origin' ou passe outra base." >&2
  exit 2
fi
base="$(git merge-base HEAD "$base_ref")"
base_curta="$(git rev-parse --short "$base")"

tocados=()
while IFS= read -r arq; do
  [[ -z "$arq" ]] && continue
  case "$arq" in
    *.ts|*.tsx) ;;
    *) continue ;;
  esac
  case "$arq" in
    scripts/*|node_modules/*|*/node_modules/*|.next/*|dist/*) continue ;;
  esac
  [[ -f "$arq" ]] || continue
  tocados+=("$arq")
done < <(
  {
    git diff --name-only --diff-filter=ACMR "$base"
    git ls-files --others --exclude-standard
  } | sort -u
)

if [[ ${#tocados[@]} -eq 0 ]]; then
  echo "typecheck-tocados: nenhum .ts/.tsx tocado desde $base_curta ($base_ref). Nada a conferir."
  exit 0
fi

# Declarações globais que o projeto inteiro enxerga e o grafo dos tocados não:
# o next-env.d.ts e os .d.ts versionados fora de scripts/ (hoje
# types/public-env.d.ts). Sem eles, `process.env.NEXT_PUBLIC_*` acusaria erro
# que a CI não acusa.
globais=()
[[ -f next-env.d.ts ]] && globais+=("next-env.d.ts")
while IFS= read -r d; do
  [[ -n "$d" ]] && globais+=("$d")
done < <(git ls-files '*.d.ts' | grep -v -e '^scripts/' -e '^node_modules/' -e '/node_modules/' || true)

lote="${TYPECHECK_TOCADOS_LOTE:-200}"
total=${#tocados[@]}
lotes=$(( (total + lote - 1) / lote ))
echo "typecheck-tocados: $total arquivo(s) .ts/.tsx tocado(s) desde $base_curta ($base_ref), $lotes lote(s) de até $lote, heap até ${heap_mb} MB."

# Em lotes, cada um num processo: a memória cresce com o número de arquivos que
# passam pelo checker (8 arquivos de MCP: 1,2 GB; 198: 1,9 GB; 581 de uma vez:
# 2,5 GB, no teto). Um processo por lote devolve a memória entre um e outro.
inicio=$SECONDS
pior=0
for ((i = 0; i < total; i += lote)); do
  pedaco=("${tocados[@]:i:lote}")
  set +e
  node --max-old-space-size="$heap_mb" scripts/typecheck-tocados.mjs \
    --globais "${globais[@]}" --tocados "${pedaco[@]}"
  codigo=$?
  set -e
  if [[ $codigo -ne 0 && $codigo -ne 1 ]]; then
    # 2 do próprio checador, 134 do V8 sem heap, ou outro sinal.
    echo "typecheck-tocados: o comando falhou (código $codigo, $((SECONDS - inicio))s), não é erro de tipo. Limites em docs/fork/ci-do-fork.md." >&2
    exit 2
  fi
  [[ $codigo -gt $pior ]] && pior=$codigo
done
duracao=$((SECONDS - inicio))

if [[ $pior -eq 1 ]]; then
  echo "typecheck-tocados: há erro de tipo nos arquivos tocados (${duracao}s). Corrija antes do push."
  exit 1
fi
echo "typecheck-tocados: sem erro de tipo nos $total arquivo(s) tocado(s) (${duracao}s)."
exit 0

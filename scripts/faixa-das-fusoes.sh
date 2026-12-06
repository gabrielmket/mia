#!/usr/bin/env bash
# faixa-das-fusoes.sh — quais arquivos da branch caem na faixa das fusões pendentes do upstream,
# e as réguas das marcas `FORK MIA` (dívida 32, MIA-628/MIA-629).
#
# A faixa é o que o upstream mudou entre a última tag dele que já está na `origin/main` (as nossas
# `v1.21.0-mia.*` não contam) e o alvo (`upstream/main`, ou `--ate <ref>`). Arquivo da branch que
# está na faixa vira conflito na pilha da Fusão, e cada marca `FORK MIA` nele é um encaixe nosso que
# pode sumir calado na resolução. Quando rodar e o que fazer: `docs/fork/ci-do-fork.md`, seção 4.
#
# Uso:
#   bash scripts/faixa-das-fusoes.sh                      # a branch (HEAD) contra a faixa até upstream/main
#   bash scripts/faixa-das-fusoes.sh --ate v1.133.0       # outro alvo
#   bash scripts/faixa-das-fusoes.sh --regua [<ref-anterior>]
#
# Opções:
#   --ate <ref>        fim da faixa (padrão: o upstream, abaixo)
#   --regua [<ref>]    imprime as réguas das marcas; com <ref>, a diferença arquivo a arquivo
#   --de <ref>         o que é medido (padrão: HEAD). Serve para conferir a cabeça de um PR.
#   --base <ref>       onde procurar a última tag do upstream e de onde a branch sai (padrão: origin/main)
#   --upstream <ref>   o que conta como upstream para "arquivo que existe no upstream" e alvo padrão
#                      (padrão: upstream/main). Serve para repetir uma medição antiga.
#
# Saída: 0 quando nenhum arquivo da branch está na faixa (e sempre com --regua); 1 quando achou
# algum; 2 quando o próprio comando não pôde rodar (sem o remoto upstream, ref que não existe).
# Mede o que está commitado. Nunca faz fetch: quem atualiza é você (`git fetch origin` e
# `git fetch upstream --tags`).

set -euo pipefail

# Nome de rota do Next tem `[id]`: sem isto, o git leria o caminho como padrão de glob.
export GIT_LITERAL_PATHSPECS=1

MARCA='FORK MIA'
PASTAS_FORA='^(tests|docs|\.github|supabase)/'

uso() { sed -n '2,/^set -euo/{/^set -euo/d;s/^# \{0,1\}//;p}' "$0"; }
falha() { echo "faixa-das-fusoes: $*" >&2; exit 2; }
g() { git -c core.quotePath=false "$@"; }

ATE="" UPSTREAM="upstream/main" DE="HEAD" BASE="origin/main" REGUA=0 ANTERIOR=""
while [ $# -gt 0 ]; do
  case "$1" in
    --ate|--de|--base|--upstream)
      [ $# -ge 2 ] && [ -n "$2" ] || falha "$1 pede uma ref."
      case "$1" in
        --ate) ATE="$2" ;; --de) DE="$2" ;; --base) BASE="$2" ;; --upstream) UPSTREAM="$2" ;;
      esac
      shift 2 ;;
    --regua)
      REGUA=1; shift
      if [ $# -gt 0 ] && [ "${1#-}" = "$1" ]; then ANTERIOR="$1"; shift; fi ;;
    -h|--help) uso; exit 0 ;;
    *) falha "argumento desconhecido: $1 (veja --help)" ;;
  esac
done

g rev-parse --git-dir >/dev/null 2>&1 || falha "rode dentro do repositório da MIA."

if ! g remote get-url upstream >/dev/null 2>&1; then
  falha "não há o remoto 'upstream'. Crie e atualize uma vez:
    git remote add upstream https://github.com/melgarafael/DeskcommCRM
    git fetch upstream --tags
  e rode de novo. Este comando não faz fetch sozinho."
fi

resolver() { # <ref> <o que fazer se não existir>
  g rev-parse --verify --quiet "$1^{commit}" || falha "a ref '$1' não existe aqui. $2"
}
[ -n "$ATE" ] || ATE="$UPSTREAM"
UP_SHA=$(resolver "$UPSTREAM" "Rode: git fetch upstream --tags")
ALVO_SHA=$(resolver "$ATE" "Rode: git fetch upstream --tags")
BASE_SHA=$(resolver "$BASE" "Rode: git fetch origin")
DE_SHA=$(resolver "$DE" "")

TAG=$(g tag --merged "$BASE_SHA" --sort=-v:refname --list 'v*' \
  | awk '/^v[0-9]+\.[0-9]+\.[0-9]+$/ && !achou { print; achou = 1 }')
[ -n "$TAG" ] || falha "nenhuma tag do upstream (vX.Y.Z) dentro de $BASE. Rode: git fetch upstream --tags"
g merge-base --is-ancestor "$TAG" "$ALVO_SHA" \
  || falha "o alvo $ATE não contém a $TAG, que já está em $BASE: não há faixa pendente até ele."

plural() { if [ "$1" -eq 1 ]; then echo "1 $2"; else echo "$1 $3"; fi; }
curto() { g rev-parse --short "$1"; }
quando() { g log -1 --format=%cd --date=format:%d/%m/%Y "$1"; }
# A ref e o sha curto; quando a ref já é o próprio sha (`--de ab651fe569`), só o sha.
rotulo() { # <ref> <sha>
  case "$2" in "$1"*) curto "$2" ;; *) printf '%s (%s)' "$1" "$(curto "$2")" ;; esac
}
milhar() { awk -v n="$1" 'BEGIN { s = sprintf("%d", n); r = ""
  while (length(s) > 3) { r = "." substr(s, length(s) - 2) r; s = substr(s, 1, length(s) - 3) }
  print s r }'; }

TMP=$(mktemp -d "${TMPDIR:-/tmp}/faixa-das-fusoes.XXXXXX")
trap 'rm -rf "$TMP"' EXIT

# A faixa: tudo que o upstream mudou da tag ao alvo. Sem renome, entram o caminho velho e o novo.
g diff --no-renames --name-only "$TAG" "$ALVO_SHA" | sort -u >"$TMP/faixa"

marcas() { # <sha> -> "caminho<TAB>marcas", só arquivo com marca
  { g grep -c -F "$MARCA" "$1" || true; } | awk -v p="$1:" '
    { s = substr($0, length(p) + 1); match(s, /:[0-9]+$/)
      print substr(s, 1, RSTART - 1) "\t" substr(s, RSTART + 1) }' | sort -t "$(printf '\t')" -k1,1
}

FAIXA_TXT="$TAG → $ATE ($(curto "$ALVO_SHA"), $(quando "$ALVO_SHA"))"

if [ "$REGUA" -eq 0 ]; then
  MB=$(g merge-base "$BASE_SHA" "$DE_SHA") || falha "$DE e $BASE não têm ancestral comum."
  g diff --no-renames --name-only "$MB" "$DE_SHA" | sort -u >"$TMP/branch"
  marcas "$DE_SHA" >"$TMP/marcas"
  awk 'NR == FNR { f[$0] = 1; next } ($0 in f)' "$TMP/faixa" "$TMP/branch" >"$TMP/acusados"

  N_BRANCH=$(wc -l <"$TMP/branch" | tr -d ' ')
  N_ACUSA=$(wc -l <"$TMP/acusados" | tr -d ' ')
  echo "Faixa das fusões: $FAIXA_TXT"
  echo "Branch: $DE ($(curto "$DE_SHA")) desde $BASE ($(curto "$MB")): $(plural "$N_BRANCH" arquivo arquivos), $N_ACUSA na faixa"
  if [ "$N_ACUSA" -eq 0 ]; then
    echo "Nenhum arquivo da branch está na faixa."
    exit 0
  fi
  echo
  while IFS= read -r f; do
    m=$(awk -F '\t' -v f="$f" '$1 == f { print $2 }' "$TMP/marcas"); m=${m:-0}
    n=$(g rev-list --count --no-merges "$TAG..$ALVO_SHA" -- "$f")
    echo "  $f — $(plural "$n" commit commits) do upstream na faixa, $(plural "$m" marca marcas) $MARCA"
    g log --no-merges --format='      %h %s' -n 5 "$TAG..$ALVO_SHA" -- "$f"
    [ "$n" -le 5 ] || echo "      … e mais $((n - 5))"
  done <"$TMP/acusados"
  echo
  echo "Acusou: avise o Diretor de Desenvolvimento antes de seguir (docs/fork/ci-do-fork.md, seção 4)."
  exit 1
fi

# --regua: marcas em arquivo que existe no upstream, com tudo e sem as quatro pastas.
g ls-tree -r --name-only "$UP_SHA" | sort -u >"$TMP/upstream"
regua() { # <sha> <saída-tudo> <saída-sem-pastas>
  marcas "$1" | awk -F '\t' 'NR == FNR { u[$0] = 1; next } ($1 in u)' "$TMP/upstream" - >"$2"
  awk -F '\t' -v re="$PASTAS_FORA" '$1 !~ re' "$2" >"$3"
}
soma() { awk -F '\t' '{ n++; s += $2 } END { printf "%d %d\n", n, s }' "$@"; }
linha() { # <rótulo> <arquivo>
  set -- "$1" $(soma "$2")
  printf '  %-38s %s arquivos, %s marcas\n' "$1" "$(milhar "$2")" "$(milhar "$3")"
}
na_faixa() { awk -F '\t' 'NR == FNR { f[$0] = 1; next } ($1 in f)' "$TMP/faixa" "$1"; }

regua "$DE_SHA" "$TMP/tudo" "$TMP/nucleo"
na_faixa "$TMP/tudo" >"$TMP/tudo.faixa"
na_faixa "$TMP/nucleo" >"$TMP/nucleo.faixa"

echo "Réguas do fork em $(rotulo "$DE" "$DE_SHA"), upstream $(rotulo "$UPSTREAM" "$UP_SHA"), de $(quando "$UP_SHA")"
echo
echo "Marcas $MARCA em arquivo que existe no upstream:"
linha "sem tests/, docs/, .github/, supabase/:" "$TMP/nucleo"
linha "com tudo:" "$TMP/tudo"
echo
echo "Os 10 arquivos com mais marcas (sem as quatro pastas):"
sort -t "$(printf '\t')" -k2,2nr -k1,1 "$TMP/nucleo" | awk -F '\t' 'NR <= 10 { printf "  %4d  %s\n", $2, $1 }'
echo
echo "Na faixa $FAIXA_TXT:"
linha "sem tests/, docs/, .github/, supabase/:" "$TMP/nucleo.faixa"
linha "com tudo:" "$TMP/tudo.faixa"

if [ -n "$ANTERIOR" ]; then
  ANT_SHA=$(resolver "$ANTERIOR" "")
  regua "$ANT_SHA" "$TMP/ant.tudo" "$TMP/ant.nucleo"
  echo
  echo "Diferença desde $(rotulo "$ANTERIOR" "$ANT_SHA"), contra o mesmo upstream, sem as quatro pastas:"
  set -- $(soma "$TMP/ant.nucleo") $(soma "$TMP/nucleo")
  printf '  antes %s arquivos, %s marcas; agora %s arquivos, %s marcas (%+d marcas)\n' \
    "$(milhar "$1")" "$(milhar "$2")" "$(milhar "$3")" "$(milhar "$4")" "$(($4 - $2))"
  awk -F '\t' '
    NR == FNR { a[$1] = $2; next } { d[$1] = $2 }
    END {
      for (f in a) if (!(f in d)) d[f] = 0
      for (f in d) { x = (f in a) ? a[f] : 0; if (x != d[f]) printf "  %4d → %-4d (%+d)  %s\n", x, d[f], d[f] - x, f }
    }' "$TMP/ant.nucleo" "$TMP/nucleo" | sort -k5
fi
exit 0

#!/usr/bin/env bash
# catraca-das-marcas.sh — a branch põe marca `FORK MIA` nova em arquivo do upstream? (dívida 1,
# MIA-635/MIA-636).
#
# Cada marca `FORK MIA` num arquivo que também existe no upstream é um encaixe nosso que a Fusão
# tem de preservar à mão em toda sincronização. Da .107 (10/11) à .126 (05/12) elas foram de 853
# para 1.371, e nenhum PR mostrava isso: só aparecia medindo. Este comando mede a branch contra o
# ponto de onde ela saiu (o merge-base com a base) e acusa cada arquivo do upstream que ganhou
# marca. A conta é a mesma da régua do `faixa-das-fusoes.sh --regua`: linhas com `FORK MIA`, como
# `git grep -c`, só em arquivo que existe no upstream, sem `tests/`, `docs/`, `.github/` e
# `supabase/`.
#
# Quando rodar: antes do push, junto com o `bash scripts/faixa-das-fusoes.sh`. Todo PR também
# roda este comando na CI (`.github/workflows/catraca-das-marcas.yml`).
#
# Quando acusa: leve o trecho para um arquivo nosso e deixe no arquivo do upstream só um ponto de
# ligação curto (um import e uma chamada). Se não der, explique no PR por quê. Quem decide é o
# Revisor: aceitando, ele põe o rótulo `marca-fork-aceita` no PR, com o motivo num comentário, e a
# CI passa. O autor não põe o rótulo. Arquivo que perdeu marca também aparece, porque é ganho.
#
# Uso:
#   bash scripts/catraca-das-marcas.sh                    # HEAD contra origin/main
#   bash scripts/catraca-das-marcas.sh --de <cabeça-do-PR>
#   bash scripts/catraca-das-marcas.sh --base 7825e8cd2f --de ab651fe569 --upstream 60363b7648
#
# Opções:
#   --base <ref>       de onde a branch sai; a conta parte do merge-base com --de (padrão: origin/main)
#   --de <ref>         o que é medido (padrão: HEAD). Serve para conferir a cabeça de um PR.
#   --upstream <ref>   o que conta como "arquivo do upstream" (padrão: upstream/main). Serve para
#                      repetir uma medição antiga.
#
# Saída: 0 quando nenhum arquivo do upstream ganhou marca; 1 quando algum ganhou; 2 quando o
# próprio comando não pôde rodar (sem o upstream, ref que não existe). Mede o que está commitado.
# Nunca faz fetch: quem atualiza é você (`git fetch origin` e `git fetch upstream --tags`).

set -euo pipefail

# Nome de rota do Next tem `[id]`: sem isto, o git leria o caminho como padrão de glob.
export GIT_LITERAL_PATHSPECS=1

MARCA='FORK MIA'
PASTAS_FORA='^(tests|docs|\.github|supabase)/'

uso() { sed -n '2,/^set -euo/{/^set -euo/d;s/^# \{0,1\}//;p}' "$0"; }
falha() { echo "catraca-das-marcas: $*" >&2; exit 2; }
# quotePath=false: caminho com acento sai como está, não em octal entre aspas.
g() { git -c core.quotePath=false "$@"; }

BASE="origin/main" DE="HEAD" UPSTREAM="upstream/main"
while [ $# -gt 0 ]; do
  case "$1" in
    --base|--de|--upstream)
      [ $# -ge 2 ] && [ -n "$2" ] || falha "$1 pede uma ref."
      case "$1" in
        --base) BASE="$2" ;; --de) DE="$2" ;; --upstream) UPSTREAM="$2" ;;
      esac
      shift 2 ;;
    -h|--help) uso; exit 0 ;;
    *) falha "argumento desconhecido: $1 (veja --help)" ;;
  esac
done

g rev-parse --git-dir >/dev/null 2>&1 || falha "rode dentro do repositório da MIA."

resolver() { # <ref> <o que fazer se não existir>
  g rev-parse --verify --quiet "$1^{commit}" || falha "a ref '$1' não existe aqui. $2"
}

# A CI busca o upstream direto para refs/remotes/upstream/main, sem criar o remoto: por isso a
# conferência é da ref, e a falta do remoto só muda a mensagem.
if g remote get-url upstream >/dev/null 2>&1; then
  ENSINA_UP="Rode: git fetch upstream --tags"
else
  ENSINA_UP="Não há o remoto 'upstream'. Crie e atualize uma vez:
    git remote add upstream https://github.com/melgarafael/DeskcommCRM
    git fetch upstream --tags
  e rode de novo. Este comando não faz fetch sozinho."
fi
UP_SHA=$(resolver "$UPSTREAM" "$ENSINA_UP")
BASE_SHA=$(resolver "$BASE" "Rode: git fetch origin")
DE_SHA=$(resolver "$DE" "")
MB=$(g merge-base "$BASE_SHA" "$DE_SHA") || falha "$DE e $BASE não têm ancestral comum."

curto() { g rev-parse --short "$1"; }
# A ref e o sha curto; quando a ref já é o próprio sha (`--de ab651fe569`), só o sha.
rotulo() { # <ref> <sha>
  case "$2" in "$1"*) curto "$2" ;; *) printf '%s (%s)' "$1" "$(curto "$2")" ;; esac
}
plural() { if [ "$1" -eq 1 ]; then echo "1 $2"; else echo "$1 $3"; fi; }

TMP=$(mktemp -d "${TMPDIR:-/tmp}/catraca-das-marcas.XXXXXX")
trap 'rm -rf "$TMP"' EXIT
TAB=$(printf '\t')

# Os arquivos que mudaram do merge-base até --de, que existem no upstream, fora das quatro pastas.
# Sem renome: o caminho velho e o novo entram, cada um com a sua conta.
g ls-tree -r --name-only "$UP_SHA" | sort -u >"$TMP/upstream"
g diff --no-renames --name-only "$MB" "$DE_SHA" | sort -u >"$TMP/mudaram"
# A expressão vai pelo ambiente: com -v o awk trata a barra de \. como escape e o ponto vira coringa.
RE="$PASTAS_FORA" awk 'FILENAME == ARGV[1] { u[$0] = 1; next } ($0 in u) && $0 !~ ENVIRON["RE"]' \
  "$TMP/upstream" "$TMP/mudaram" >"$TMP/candidatos"

marcas() { # <sha> -> "caminho<TAB>linhas com a marca", só dos candidatos que têm marca
  tr '\n' '\0' <"$TMP/candidatos" \
    | { xargs -0 -r git -c core.quotePath=false grep -c -F "$MARCA" "$1" -- || true; } \
    | awk -v p="$1:" '
        { s = substr($0, length(p) + 1); match(s, /:[0-9]+$/)
          print substr(s, 1, RSTART - 1) "\t" substr(s, RSTART + 1) }' \
    | sort -t "$TAB" -k1,1
}
marcas "$MB" >"$TMP/antes"
marcas "$DE_SHA" >"$TMP/depois"

# "antes<TAB>depois<TAB>caminho" de cada arquivo cuja conta mudou. FILENAME e não NR == FNR:
# com "antes" vazio (nenhum candidato tinha marca), NR == FNR valeria também para "depois".
awk -F '\t' '
  FILENAME == ARGV[1] { a[$1] = $2; next } { d[$1] = $2 }
  END {
    for (f in a) if (!(f in d)) d[f] = 0
    for (f in d) { x = (f in a) ? a[f] : 0; if (x != d[f]) printf "%d\t%d\t%s\n", x, d[f], f }
  }' "$TMP/antes" "$TMP/depois" | sort -t "$TAB" -k3,3 >"$TMP/mudou"
awk -F '\t' '$2 > $1' "$TMP/mudou" >"$TMP/ganhou"
awk -F '\t' '$2 < $1' "$TMP/mudou" >"$TMP/perdeu"

N_CAND=$(wc -l <"$TMP/candidatos" | tr -d ' ')
N_GANHOU=$(wc -l <"$TMP/ganhou" | tr -d ' ')
N_PERDEU=$(wc -l <"$TMP/perdeu" | tr -d ' ')
lista() { awk -F '\t' '{ printf "  %4d → %-4d %s\n", $1, $2, $3 }' "$1"; }

echo "Catraca das marcas $MARCA: $(rotulo "$DE" "$DE_SHA") desde $(rotulo "$BASE" "$BASE_SHA") (merge-base $(curto "$MB")), upstream $(rotulo "$UPSTREAM" "$UP_SHA")"
echo "$(plural "$N_CAND" "arquivo do upstream mudou" "arquivos do upstream mudaram") na branch (sem tests/, docs/, .github/, supabase/)"

if [ "$N_PERDEU" -gt 0 ]; then
  echo
  echo "Perderam marca ($N_PERDEU), bom:"
  lista "$TMP/perdeu"
fi

if [ "$N_GANHOU" -eq 0 ]; then
  echo
  echo "Nenhum arquivo do upstream ganhou marca."
  exit 0
fi

echo
echo "Ganharam marca ($N_GANHOU):"
lista "$TMP/ganhou"
echo
echo "Acusou: leve o trecho para um arquivo nosso e deixe no do upstream só um ponto de ligação"
echo "curto, ou explique no PR por que não dá. Quem decide é o Revisor (rótulo marca-fork-aceita)."
exit 1

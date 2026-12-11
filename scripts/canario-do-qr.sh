#!/usr/bin/env bash
# O CANÁRIO DO QR: o WhatsApp ainda mostra QR para a imagem do WAHA que a CI e a
# produção usam? Quem chama é .github/workflows/canario-do-qr.yml (todo dia às
# 07h de Brasília); o cabeçalho de lá tem o porquê. Aqui moram as quatro partes,
# para que cada uma rode na máquina e tenha teste (tests/unit/canario-do-qr.test.ts):
#
#   canario-do-qr.sh imagens          lê as imagens, não copia: a do passo "Subir
#                                     WAHA e o par Redis da VPS fresca" do e2e.yml e
#                                     o padrão do serviço `waha` da compose. Imprime
#                                     [{"origem","imagem"}] (uma entrada se forem a
#                                     mesma). Não achou em algum dos dois: sai 1
#                                     dizendo onde procurou. Com CANARIO_IMAGEM, só
#                                     ela (o ensaio de uma tag nova).
#   canario-do-qr.sh testar <imagem>  sobe SÓ o WAHA (a receita do e2e.yml) e espera.
#   canario-do-qr.sh esperar          só a espera, contra CANARIO_BASE (o teste usa
#                                     um WAHA de mentira): cria a sessão e espera
#                                     SCAN_QR_CODE com o QR servido em
#                                     /api/<sessão>/auth/qr (verde); FAILED, ou o
#                                     prazo sem QR, é vermelho.
#   canario-do-qr.sh avisar           a issue rolante: vermelho abre ou atualiza,
#                                     verde depois de vermelho comenta e fecha.
#
# O QR nunca sai daqui: o corpo dele vai para /dev/null (só o código HTTP e o
# tamanho contam), o contêiner sobe com WAHA_PRINT_QR=False e o log do WAHA não
# vai para a issue. Nenhuma conta é conectada: a sessão nasce, mostra o QR e o
# contêiner é apagado.
set -euo pipefail

RAIZ="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
E2E="${CANARIO_E2E:-$RAIZ/.github/workflows/e2e.yml}"
COMPOSE="${CANARIO_COMPOSE:-$RAIZ/docker-compose.easypanel.yml}"
PASSO_DO_E2E="Subir WAHA e o par Redis da VPS fresca"
SESSAO="default" # o WAHA Core só aceita esta
CONTEINER="canario-do-qr-waha"
ROTULO="canario-do-qr"
TITULO="Canário do QR: o WhatsApp recusou a imagem"

# Referência de imagem aceita: nada de espaço, aspas, `$` ou `;` (vai para
# `docker` e para a issue).
imagem_valida() { [[ "$1" =~ ^[A-Za-z0-9][A-Za-z0-9._/:@-]*$ ]]; }

relativo() { local c="$1"; echo "${c#"$RAIZ"/}"; }

ler_e2e() {
  [ -f "$E2E" ] || return 0
  # Do `name:` do passo até o próximo passo (`      - `): a primeira linha
  # `WAHA_IMAGE:` que não é comentário.
  awk -v passo="$PASSO_DO_E2E" '
    index($0, "name: " passo) && $0 ~ ("name: " passo "[[:space:]]*$") { dentro = 1; next }
    dentro && /^      - / { exit }
    dentro && /^[[:space:]]+WAHA_IMAGE:[[:space:]]*/ {
      sub(/^[[:space:]]+WAHA_IMAGE:[[:space:]]*/, ""); sub(/[[:space:]]+#.*$/, ""); gsub(/["\047]/, "")
      print; exit
    }
  ' "$E2E"
}

ler_compose() {
  [ -f "$COMPOSE" ] || return 0
  local bruto
  # O `image:` do serviço `waha` (dois espaços), até o próximo serviço.
  bruto="$(awk '
    /^  waha:[[:space:]]*$/ { dentro = 1; next }
    dentro && /^  [^[:space:]#]/ { exit }
    dentro && /^    image:[[:space:]]*/ {
      sub(/^    image:[[:space:]]*/, ""); sub(/[[:space:]]+#.*$/, ""); gsub(/["\047]/, "")
      print; exit
    }
  ' "$COMPOSE")"
  if [[ "$bruto" =~ ^\$\{WAHA_IMAGE:-(.+)\}$ ]]; then
    echo "${BASH_REMATCH[1]}"
  elif [[ -n "$bruto" && "$bruto" != *'$'* ]]; then
    echo "$bruto"
  fi
}

cmd_imagens() {
  if [ -n "${CANARIO_IMAGEM:-}" ]; then
    if ! imagem_valida "$CANARIO_IMAGEM"; then
      echo "imagem de entrada inválida: use repositório:tag ou repositório@sha256:..." >&2
      return 1
    fi
    jq -cn --arg i "$CANARIO_IMAGEM" '[{origem: "entrada", imagem: $i}]'
    return 0
  fi

  local e2e compose erros=()
  e2e="$(ler_e2e)"
  compose="$(ler_compose)"
  if [ -z "$e2e" ] || ! imagem_valida "$e2e"; then
    erros+=("não achei a imagem do WAHA em $(relativo "$E2E"): procurei a linha \`WAHA_IMAGE:\` do passo \"$PASSO_DO_E2E\"")
  fi
  if [ -z "$compose" ] || ! imagem_valida "$compose"; then
    erros+=("não achei a imagem do WAHA em $(relativo "$COMPOSE"): procurei o \`image:\` do serviço \`waha\` (\`\${WAHA_IMAGE:-...}\` ou imagem fixa)")
  fi
  if [ "${#erros[@]}" -gt 0 ]; then
    printf '%s\n' "${erros[@]}" >&2
    return 1
  fi

  if [ "$e2e" = "$compose" ]; then
    jq -cn --arg i "$e2e" '[{origem: "e2e.yml e compose", imagem: $i}]'
  else
    jq -cn --arg a "$e2e" --arg b "$compose" '[{origem: "e2e.yml", imagem: $a}, {origem: "compose", imagem: $b}]'
  fi
}

# Grava o veredito (sem QR, sem log) e devolve 0 no verde, 1 no vermelho.
resultado() {
  local veredito="$1" estado="$2" detalhe="$3"
  if [ -n "${CANARIO_RESULTADO:-}" ]; then
    mkdir -p "$(dirname "$CANARIO_RESULTADO")"
    jq -n --arg o "${CANARIO_ORIGEM:-}" --arg i "${CANARIO_IMAGEM_TESTADA:-}" \
      --arg v "$veredito" --arg e "$estado" --arg d "$detalhe" \
      '{origem: $o, imagem: $i, veredito: $v, estado: $e, detalhe: $d}' > "$CANARIO_RESULTADO"
  fi
  echo "veredito=$veredito estado=$estado: $detalhe"
  [ "$veredito" = "verde" ]
}

cmd_esperar() {
  local base="${CANARIO_BASE:-http://127.0.0.1:3000}"
  local prazo_api="${CANARIO_PRAZO_API:-120}" prazo_qr="${CANARIO_PRAZO_QR:-180}" passo="${CANARIO_INTERVALO:-3}"
  local fim codigo estado="" ultimo="nenhum"

  fim=$(( SECONDS + prazo_api ))
  until curl -fsS -m 5 -o /dev/null "$base/api/sessions" 2>/dev/null; do
    if [ "$SECONDS" -ge "$fim" ]; then
      resultado vermelho "WAHA_NAO_RESPONDEU" "a API do WAHA não respondeu em ${prazo_api}s"
      return
    fi
    sleep "$passo"
  done

  codigo="$(curl -sS -m 15 -o /dev/null -w '%{http_code}' -X POST "$base/api/sessions" \
    -H 'Content-Type: application/json' -d "{\"name\":\"$SESSAO\",\"start\":true}" || echo 000)"
  if [ "$codigo" = "422" ]; then
    # Já existe (imagem que cria a `default` sozinha): só iniciar.
    codigo="$(curl -sS -m 15 -o /dev/null -w '%{http_code}' -X POST "$base/api/sessions/$SESSAO/start" \
      -H 'Content-Type: application/json' -d '{}' || echo 000)"
    [ "$codigo" = "422" ] && codigo=201 # já iniciada
  fi
  if [[ ! "$codigo" =~ ^2 ]]; then
    resultado vermelho "SESSAO_NAO_CRIADA" "o WAHA recusou criar a sessão (HTTP $codigo)"
    return
  fi

  fim=$(( SECONDS + prazo_qr ))
  while :; do
    estado="$(curl -sS -m 10 "$base/api/sessions/$SESSAO" 2>/dev/null | jq -r '.status // empty' 2>/dev/null || true)"
    if [ -n "$estado" ] && [ "$estado" != "$ultimo" ]; then
      echo "estado da sessão: $estado (${SECONDS}s)"
      ultimo="$estado"
    fi
    case "$estado" in
      SCAN_QR_CODE)
        local qr tamanho
        qr="$(curl -sS -m 10 -o /dev/null -w '%{http_code} %{size_download}' -H 'Accept: image/png' \
          "$base/api/$SESSAO/auth/qr" 2>/dev/null || echo "000 0")"
        tamanho="${qr#* }"
        if [ "${qr%% *}" = "200" ] && [ "${tamanho%.*}" -gt 0 ]; then
          resultado verde "SCAN_QR_CODE" "a sessão chegou a SCAN_QR_CODE e o QR foi servido (${SECONDS}s)"
          return
        fi
        ;;
      FAILED)
        resultado vermelho "FAILED" "a sessão foi a FAILED sem mostrar QR"
        return
        ;;
    esac
    if [ "$SECONDS" -ge "$fim" ]; then
      resultado vermelho "${ultimo}" "${prazo_qr}s sem QR (último estado: ${ultimo})"
      return
    fi
    sleep "$passo"
  done
}

cmd_testar() {
  local imagem="${1:-}"
  export CANARIO_IMAGEM_TESTADA="$imagem"
  if [ -z "$imagem" ] || ! imagem_valida "$imagem"; then
    resultado vermelho "IMAGEM_INVALIDA" "imagem inválida: '${imagem}'"
    return
  fi

  echo "::group::baixar $imagem"
  if ! timeout 300 docker pull "$imagem"; then
    echo "::endgroup::"
    resultado vermelho "IMAGEM_NAO_BAIXOU" "o docker pull de $imagem falhou"
    return
  fi
  echo "::endgroup::"

  docker rm -f "$CONTEINER" >/dev/null 2>&1 || true
  # A receita do passo "Subir WAHA e o par Redis da VPS fresca" do e2e.yml: motor
  # NOWEB, versão do WhatsApp Web automática, sem chave. A mais: WAHA_PRINT_QR,
  # para o QR não ir nem para o log do contêiner. O webhook fica de fora: aqui
  # ninguém escuta.
  docker run -d --name "$CONTEINER" -p 3000:3000 \
    -e WAHA_NO_API_KEY=True -e WHATSAPP_DEFAULT_ENGINE=NOWEB \
    -e WAHA_NOWEB_WA_VERSION=auto-web -e WAHA_PRINT_QR=False \
    "$imagem" >/dev/null

  local codigo=0
  cmd_esperar || codigo=$?
  if [ "$codigo" -ne 0 ]; then
    # Para quem abrir a rodada: só as linhas de erro de conexão, sem nada que fale
    # de QR. Nunca vai para a issue.
    echo "::group::linhas de erro do WAHA (filtradas)"
    docker logs "$CONTEINER" 2>&1 | grep -iE 'error|fail|40[0-9]|close' | grep -viE 'qr' | cut -c1-240 | tail -20 || true
    echo "::endgroup::"
  fi
  docker rm -f "$CONTEINER" >/dev/null 2>&1 || true
  return "$codigo"
}

cmd_avisar() {
  # Entradas (o workflow passa): IMAGENS_RESULT e CANARIO_RESULT (`success`,
  # `failure`, ...), ERRO_IMAGENS, RODADA e a pasta CANARIO_RESULTADOS com os
  # resultado.json de cada imagem. GH_REPO e GH_TOKEN para o `gh`.
  local pasta="${CANARIO_RESULTADOS:-canario}" hoje linhas existente
  hoje="$(date -u +%F)"
  linhas="$(find "$pasta" -name resultado.json -type f 2>/dev/null | sort | while read -r f; do
    jq -r '"| \(.origem) | `\(.imagem)` | \(.estado) | \(.veredito) |"' "$f"
  done || true)" # sem a pasta (o leitor falhou), a tabela fica vazia
  existente="$(gh issue list --state open --label "$ROTULO" --json number --jq '.[0].number // empty')"

  if [ "${IMAGENS_RESULT:-}" = "success" ] && [ "${CANARIO_RESULT:-}" = "success" ]; then
    if [ -z "$existente" ]; then
      echo "verde, sem issue aberta: nada a fazer"
      return 0
    fi
    {
      echo "Verde em ${hoje}: ${RODADA}"
      echo
      echo "| De onde | Imagem | Estado | Resultado |"
      echo "|---|---|---|---|"
      echo "$linhas"
    } > corpo-verde.md
    gh issue comment "$existente" --body-file corpo-verde.md
    gh issue close "$existente"
    return 0
  fi

  {
    echo "O canário do QR ficou vermelho em ${hoje}: ${RODADA}"
    echo
    if [ "${IMAGENS_RESULT:-}" != "success" ]; then
      echo "**O canário não conseguiu ler a imagem do WAHA**, então não testou nada:"
      echo
      if [ -n "${ERRO_IMAGENS:-}" ]; then
        printf '%s\n' "$ERRO_IMAGENS" | sed 's/^/- /'
      else
        echo "- ver o passo \"Ler as imagens\" da rodada"
      fi
      echo
      echo "Provável mudança de formato no \`e2e.yml\` ou na compose: o leitor está em \`scripts/canario-do-qr.sh\` (\`imagens\`)."
    else
      echo "| De onde | Imagem | Estado | Resultado |"
      echo "|---|---|---|---|"
      if [ -n "$linhas" ]; then echo "$linhas"; else echo "| (sem resultado) | ver a rodada | | vermelho |"; fi
      echo
      echo "Vermelho quer dizer que o WAHA dessa imagem não mostrou o QR em 3 min (ou a sessão foi a \`FAILED\`): número novo não conecta por QR com ela. Foi o que o WhatsApp fez com a 2026.7.2 em 01/12/2026 (MIA-448)."
      echo
      echo "- **e2e.yml**: a parte 4 do e2e fica vermelha em todo PR. A troca é no passo \"$PASSO_DO_E2E\" do \`e2e.yml\`."
      echo "- **compose**: é o padrão de \`WAHA_IMAGE\` no \`docker-compose.easypanel.yml\`, o que a produção usa se o EasyPanel não o sobrescrever. A troca é na compose (em 02/12/2026, a da 2026.7.2 para a 2026.10.1 está no PR #211)."
    fi
    echo
    echo "Ensaiar uma tag antes de trocar: Actions › canario-do-qr › Run workflow, com a imagem."
    echo
    echo "Esta issue é atualizada a cada rodada vermelha e fecha sozinha na primeira verde."
  } > corpo.md
  cat corpo.md

  if [ -n "$existente" ]; then
    gh issue edit "$existente" --title "$TITULO" --body-file corpo.md
    gh issue comment "$existente" --body "Ainda vermelho em ${RODADA}"
  else
    gh label create "$ROTULO" --color D93F0B --force \
      --description "Aviso do canário do QR: o WhatsApp recusou a imagem do WAHA" >/dev/null
    gh issue create --title "$TITULO" --label "$ROTULO" --body-file corpo.md
  fi
}

case "${1:-}" in
  imagens) cmd_imagens ;;
  esperar) cmd_esperar ;;
  testar) shift; cmd_testar "$@" ;;
  avisar) cmd_avisar ;;
  *)
    echo "uso: $0 imagens | testar <imagem> | esperar | avisar" >&2
    exit 2
    ;;
esac

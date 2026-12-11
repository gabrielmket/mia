#!/usr/bin/env bash
# Testes de unidade afetados pela branch e as cercas, antes do push (MIA-581,
# dívida 30).
#
# Por que existe: a suíte de unidade inteira leva mais de uma hora e o contêiner
# do time tem 3 GB, então ninguém rodava antes do push. Desde a .123, 10 de 28
# rodadas do `ci` ficaram vermelhas por código; fora o typecheck (que é do
# `pnpm typecheck:tocados`, MIA-576), o resto foi teste de unidade ou cerca.
# Medição e limites em docs/fork/ci-do-fork.md.
#
# O que roda, nesta ordem:
#   1. as cercas inteiras, o mesmo que `pnpm cercas` (o projeto `cercas` do
#      vitest.config.ts, 421 arquivos): a cerca lê o repositório por `fs`, não
#      por import, então escolher "as cercas afetadas" deixaria passar o que
#      mais reprova PR. É a parte cara: 2,5 min na CI, uns 30 min aqui.
#   2. os testes do projeto `produto` que importam, direto ou por qualquer
#      cadeia de imports, um arquivo que a branch mudou (e os testes que a
#      própria branch mudou), em lotes, um processo do vitest por lote.
#
# Os dois rodam sem isolamento (MIA-631), com a config
# scripts/vitest.testes-afetados.config.ts. O arquivo que fica vermelho assim
# roda de novo sozinho e isolado, com a vitest.config.ts da CI, e só reprova o
# que falhar também isolado. Explicação em `rodar_sem_isolamento`, abaixo.
#
# Por que não `vitest related --run`: para escolher, o `related` transforma pelo
# Vite o grafo inteiro de cada um dos ~4.500 arquivos de teste. Medido em
# 04/12/2026 com um arquivo só do MCP: passou de 10 min e de 2,9 GB só na
# escolha, sem rodar teste nenhum. Aqui a escolha é a mesma regra (o teste entra
# se o arquivo mudado está no grafo de imports dele), lida pelo parser do
# TypeScript sem transformar nada, como o vitest.cercas.ts já faz: de 13 a 40 s
# e 151 MB. Quem roda os testes continua sendo o vitest.
#
# Uso:
#   pnpm testes:afetados              # contra o merge-base com origin/main
#   pnpm testes:afetados <ref>        # contra outra base (a branch de que a sua depende)
#   TESTES_AFETADOS_LISTAR=1 pnpm testes:afetados   # só escolhe e lista, não roda nada
#   TESTES_AFETADOS_LOTE=20 ...       # arquivos de teste por processo (padrão 40)
#   TESTES_AFETADOS_WORKERS=1 ...     # processos de teste em paralelo (padrão 2)
#   TESTES_AFETADOS_TETO=0 ...        # roda mesmo acima do teto de arquivos (padrão 150)
#   TESTES_AFETADOS_TEMPO_MS=60000 ... # teto de cada teste e hook (padrão 180000)
#   TESTES_AFETADOS_ISOLADO=1 ...     # roda tudo isolado, como antes da MIA-631 (mais lento)
#
# Entra no conjunto de mudados: o que mudou nos commits da branch, o que mudou e
# não foi commitado, e arquivo novo ainda não adicionado. Arquivo apagado fica
# de fora (ninguém mais o importa; quem importava aparece pelo próprio diff).
#
# Saída: 0 com tudo verde, 1 com teste ou cerca vermelha, 2 se o próprio comando
# falhou (dependências, base inválida, memória) ou se a seleção passou do teto.
set -euo pipefail

raiz="$(git rev-parse --show-toplevel)"
cd "$raiz"

[[ "${1:-}" == "--" ]] && shift
base_ref="${1:-origin/main}"
lote="${TESTES_AFETADOS_LOTE:-40}"
workers="${TESTES_AFETADOS_WORKERS:-2}"
teto="${TESTES_AFETADOS_TETO:-150}"
tempo_ms="${TESTES_AFETADOS_TEMPO_MS:-180000}"
so_listar="${TESTES_AFETADOS_LISTAR:-}"
isolado="${TESTES_AFETADOS_ISOLADO:-}"

falhou_o_comando() {
  echo "testes-afetados: $1" >&2
  exit 2
}

if ! git rev-parse --verify --quiet "$base_ref^{commit}" >/dev/null; then
  falhou_o_comando "a base '$base_ref' não existe. Rode 'git fetch origin' ou passe outra base."
fi
[[ -f node_modules/vitest/package.json && -f node_modules/typescript/package.json ]] ||
  falhou_o_comando "sem node_modules (vitest e typescript). Rode 'pnpm install' ou ligue o node_modules de outra worktree."
[[ "$lote" =~ ^[1-9][0-9]*$ ]] || falhou_o_comando "TESTES_AFETADOS_LOTE tem de ser um número maior que zero."
[[ "$workers" =~ ^[1-9][0-9]*$ ]] || falhou_o_comando "TESTES_AFETADOS_WORKERS tem de ser um número maior que zero."
[[ "$teto" =~ ^[0-9]+$ ]] || falhou_o_comando "TESTES_AFETADOS_TETO tem de ser um número (0 desliga o teto)."
[[ "$tempo_ms" =~ ^[1-9][0-9]*$ ]] || falhou_o_comando "TESTES_AFETADOS_TEMPO_MS tem de ser um número maior que zero."

base="$(git merge-base HEAD "$base_ref")"
base_curta="$(git rev-parse --short "$base")"

mudados=()
while IFS= read -r arq; do
  [[ -n "$arq" && -f "$arq" ]] && mudados+=("$arq")
done < <(
  {
    git diff --name-only --diff-filter=ACMR "$base"
    git ls-files --others --exclude-standard
  } | sort -u
)

inicio=$SECONDS

# ── 1. A escolha: o grafo de imports ao contrário, a partir dos mudados ──────
#
# Lê todo arquivo de código versionado (e o novo não adicionado) com o
# `ts.preProcessFile`, resolve `@/` e caminho relativo como o Vite resolve
# (com e sem extensão, `index`, `.js` que aponta para `.ts`) e anota quem
# importa quem. Conta também o caminho de `vi.mock`, `vi.doMock`,
# `vi.importActual` e `vi.importMock`, que o vitest segue e o parser não vê
# como import. Na dúvida o teste entra: escolher a mais custa tempo, a menos
# deixa o vermelho para a CI.
#
# Teste é o que casa com o include padrão do vitest, fora do que o
# vitest.config.ts exclui. Quem é cerca o próprio vitest separa: a lista vai
# para `--project produto`, que ignora as cercas (já rodadas inteiras no passo 2).
selecionados=()
temporario="$(mktemp -d)"
trap 'rm -rf "$temporario"' EXIT
if [[ ${#mudados[@]} -gt 0 ]]; then
  lista_mudados="$temporario/mudados"
  printf '%s\n' "${mudados[@]}" >"$lista_mudados"
  saida_escolha="$(
    node - "$lista_mudados" <<'JS'
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const ts = require("typescript");

const raiz = process.cwd();
const mudados = fs.readFileSync(process.argv[2], "utf8").split("\n").filter(Boolean);

const CODIGO = /\.(?:c|m)?[jt]sx?$/;
const TESTE = /\.(?:test|spec)\.(?:c|m)?[jt]sx?$/;
// O exclude do vitest.config.ts (e diretório oculto, que o glob não visita).
const FORA_DOS_TESTES = /^(?:tests\/(?:e2e|invariants|mysql|journeys)\/|experiments\/extensoes\/|dist\/|\.next\/)|(?:^|\/)(?:node_modules|\.[^/]+)\//;
const EXTENSOES = ["", ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", "/index.ts", "/index.tsx", "/index.js"];
const MOCK = /\bvi\.(?:mock|doMock|unmock|doUnmock|importActual|importMock)\(\s*(["'`])([^"'`]+)\1/g;

const listar = (...args) =>
  execFileSync("git", ["ls-files", "-z", ...args], { encoding: "utf8", maxBuffer: 1 << 28 })
    .split("\0")
    .filter((f) => f && CODIGO.test(f));
const arquivos = [...new Set([...listar(), ...listar("--others", "--exclude-standard")])].filter((f) =>
  fs.existsSync(f),
);
const existe = new Set(arquivos);

function resolver(de, especificador) {
  let base;
  if (especificador.startsWith("@/")) base = especificador.slice(2);
  else if (especificador.startsWith(".")) base = path.posix.join(path.posix.dirname(de), especificador);
  else return null;
  base = base.replace(/\?.*$/, "");
  const candidatos = EXTENSOES.map((ext) => base + ext);
  // `./x.js` escrito no fonte TypeScript aponta para `./x.ts`.
  if (/\.(?:c|m)?js$/.test(base)) candidatos.push(base.replace(/js$/, "ts"), base.replace(/js$/, "tsx"));
  for (const c of candidatos) if (existe.has(c) || (c === base && fs.existsSync(c) && fs.statSync(c).isFile())) return c;
  return null;
}

// quemImporta: arquivo -> conjunto de arquivos que o importam.
const quemImporta = new Map();
for (const arq of arquivos) {
  let fonte;
  try {
    fonte = fs.readFileSync(arq, "utf8");
  } catch {
    continue;
  }
  const especificadores = ts.preProcessFile(fonte, true, true).importedFiles.map((i) => i.fileName);
  if (TESTE.test(arq)) for (const m of fonte.matchAll(MOCK)) especificadores.push(m[2]);
  for (const esp of especificadores) {
    const alvo = resolver(arq, esp);
    if (!alvo || alvo === arq) continue;
    if (!quemImporta.has(alvo)) quemImporta.set(alvo, new Set());
    quemImporta.get(alvo).add(arq);
  }
}

const visto = new Set(mudados);
const fila = [...mudados];
while (fila.length) {
  const atual = fila.pop();
  for (const quem of quemImporta.get(atual) ?? []) {
    if (!visto.has(quem)) {
      visto.add(quem);
      fila.push(quem);
    }
  }
}
const testes = [...visto].filter((f) => TESTE.test(f) && !FORA_DOS_TESTES.test(f) && fs.existsSync(f)).sort();
process.stderr.write(`testes-afetados: ${arquivos.length} arquivos de código lidos.\n`);
process.stdout.write(testes.join("\n"));
JS
  )" || falhou_o_comando "a escolha dos testes falhou (código $?)."
  while IFS= read -r t; do
    [[ -n "$t" ]] && selecionados+=("$t")
  done <<<"$saida_escolha"
fi

total=${#selecionados[@]}
echo "testes-afetados: ${#mudados[@]} arquivo(s) mudado(s) desde $base_curta ($base_ref); $total arquivo(s) de teste os importam ($((SECONDS - inicio))s para escolher)."
if [[ $total -gt 0 ]]; then
  mostrar=$((total < 30 ? total : 30))
  printf '  %s\n' "${selecionados[@]:0:mostrar}"
  [[ $total -gt $mostrar ]] && echo "  ... e mais $((total - mostrar))."
fi

if [[ -n "$so_listar" ]]; then
  exit 0
fi

# ── 2. As cercas, inteiras ──────────────────────────────────────────────────
pior=0
vermelhos=()

rodar() {
  local nome="$1"
  shift
  local t0=$SECONDS codigo
  set +e
  "$@"
  codigo=$?
  set -e
  echo "testes-afetados: $nome terminou com código $codigo em $((SECONDS - t0))s."
  if [[ $codigo -ne 0 ]]; then
    if [[ $codigo -gt 1 ]]; then
      # 134 é o V8 sem heap, 137 o contêiner matando por memória: não é teste vermelho.
      falhou_o_comando "$nome falhou com código $codigo, não é teste vermelho. Tente TESTES_AFETADOS_WORKERS=1 ou um lote menor."
    fi
    pior=1
    vermelhos+=("$nome")
  fi
}

# Sem isolamento, e o que falhar roda de novo sozinho e isolado (MIA-631).
#
# Isolado, o vitest abre um processo novo para cada arquivo de teste e importa
# tudo de novo: num lote de MCP medido em 04/12, 1.969 s importando contra 385 s
# testando. Aqui os arquivos de um processo compartilham o que o Node já
# carregou, e o scripts/testes-afetados.setup.ts desfaz, antes de cada arquivo,
# os mocks e os módulos do anterior (o mesmo que o vitest faz no modo isolado).
#
# O que sobra de diferença (estado global, process.env, pacote com estado) pode
# deixar um arquivo vermelho aqui e verde na CI. Por isso o vermelho daqui não
# reprova sozinho: cada arquivo que falhou roda de novo, sozinho, com a
# vitest.config.ts da CI (isolado), e só reprova o que falhar também assim. O
# contrário (verde aqui, vermelho isolado) não acontece pela limpeza: o arquivo
# começa com o registro de módulos e de mocks vazio, como no processo novo.
# Na dúvida (vermelho sem arquivo que o explique, como erro fora de teste),
# reprova.
config_rapida="$raiz/scripts/vitest.testes-afetados.config.ts"
rodar_sem_isolamento() {
  local nome="$1" projeto="$2"
  shift 2
  if [[ -n "$isolado" ]]; then
    rodar "$nome" "${ambiente_limpo[@]}" "$vitest_bin" run --project "$projeto" "${vitest_comum[@]}" "$@"
    return
  fi
  local relatorio t0=$SECONDS codigo
  relatorio="$(mktemp "$temporario/relatorio.XXXXXX")"
  set +e
  "${ambiente_limpo[@]}" "$vitest_bin" run --config "$config_rapida" --project "$projeto" "${vitest_comum[@]}" \
    --reporter=default --reporter=json --outputFile.json="$relatorio" "$@"
  codigo=$?
  set -e
  echo "testes-afetados: $nome (sem isolamento) terminou com código $codigo em $((SECONDS - t0))s."
  [[ $codigo -eq 0 ]] && return
  if [[ $codigo -gt 1 ]]; then
    falhou_o_comando "$nome falhou com código $codigo, não é teste vermelho. Tente TESTES_AFETADOS_WORKERS=1, um lote menor ou TESTES_AFETADOS_ISOLADO=1."
  fi
  local falhos=()
  while IFS= read -r f; do
    [[ -n "$f" ]] && falhos+=("$f")
  done < <(
    node -e '
      const r = JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8"));
      const falhos = (r.testResults ?? []).filter((t) => t.status !== "passed").map((t) => t.name);
      if (r.success === false && !falhos.length) process.exit(3);
      for (const f of falhos) process.stdout.write(f + "\n");
    ' "$relatorio" 2>/dev/null || echo "?"
  )
  if [[ ${#falhos[@]} -eq 0 || " ${falhos[*]} " == *" ? "* ]]; then
    echo "testes-afetados: $nome ficou vermelho sem um arquivo que o explique (erro fora de teste?). Conta como vermelho." >&2
    pior=1
    vermelhos+=("$nome")
    return
  fi
  echo "testes-afetados: ${#falhos[@]} arquivo(s) vermelho(s) sem isolamento em $nome; cada um roda de novo, sozinho e isolado."
  for f in "${falhos[@]}"; do
    rodar "${f#"$raiz"/} (isolado)" "${ambiente_limpo[@]}" "$vitest_bin" run --project "$projeto" "${vitest_comum[@]}" "$f"
  done
}

# O teto de 30 s por teste do vitest.config.ts é o da CI, numa máquina só dela.
# No contêiner do time os 4 núcleos são divididos com o servidor e as outras
# sessões, e as cercas que abrem processo (sabotagem com código real, varredura
# do repositório inteiro) passaram de 30 s sem defeito nenhum: medido em
# 04/12, de 31 s a 107 s por teste. Aqui o teto sobe pela linha de comando; o
# vitest.config.ts e a CI ficam como estão. Travamento continua reprovando.
vitest_comum=(--maxWorkers="$workers" --testTimeout="$tempo_ms" --hookTimeout="$tempo_ms")

# O vitest roda com o ambiente LIMPO, como na CI, que não tem segredo nenhum.
# O contêiner do time exporta credenciais de verdade (chaves de IA, um
# SUPABASE_URL com a chave de serviço) que teste nenhum pode enxergar, e mais
# duas coisas que reprovam sem defeito (medido em 04/12):
#   - NODE_ENV=production: o vitest só põe "test" quando a variável está vazia,
#     e com "production" o lib/env.ts cobra todos os segredos na importação
#     (uns 15 arquivos de cerca com "Variáveis de ambiente inválidas");
#   - OPENAI_BASE_URL e outras *_BASE_URL exportadas VAZIAS: o SDK da OpenAI
#     recusa base vazia ("baseURL must be a non-empty string").
# Passa só o que o node, o git e o vitest precisam. TZ=UTC é o fuso do runner.
ambiente_limpo=(env -i PATH="$PATH" HOME="$HOME" TMPDIR="${TMPDIR:-/tmp}" LANG="${LANG:-C.UTF-8}" TZ=UTC NODE_ENV=test)
vitest_bin="$raiz/node_modules/.bin/vitest"

rodar_sem_isolamento "as cercas (pnpm cercas)" cercas

# ── 3. Os testes do produto que importam o que mudou, em lotes ──────────────
#
# Acima do teto, as cercas já rodaram e os testes do produto ficam para a CI:
# a saída é 2 ("não conferi"), ou 1 se uma cerca já ficou vermelha.
if [[ "$teto" -gt 0 && $total -gt $teto ]]; then
  echo "testes-afetados: $total arquivos de teste passam do teto de $teto (uns 15 min por lote de 40 neste contêiner, medição em docs/fork/ci-do-fork.md). Mudança assim (fusão, arquivo que o produto inteiro importa) fica para a CI, ou rode com TESTES_AFETADOS_TETO=0 sabendo do tempo." >&2
  if [[ $pior -ne 0 ]]; then
    echo "testes-afetados: VERMELHO em $((SECONDS - inicio))s: ${vermelhos[*]}. Corrija antes do push."
    exit 1
  fi
  echo "testes-afetados: cercas verdes; os $total testes do produto não foram conferidos." >&2
  exit 2
fi

#
# Um processo por lote: o processo principal do vitest guarda o grafo de módulos
# e os resultados de cada arquivo que rodou, e o processo novo devolve essa
# memória. Caminho absoluto para o vitest não casar o filtro como pedaço do
# nome de outro arquivo.
if [[ $total -gt 0 ]]; then
  lotes=$(((total + lote - 1) / lote))
  for ((i = 0; i < total; i += lote)); do
    n=$((i / lote + 1))
    pedaco=()
    for t in "${selecionados[@]:i:lote}"; do pedaco+=("$raiz/$t"); done
    rodar_sem_isolamento "o lote $n de $lotes (${#pedaco[@]} arquivo(s))" produto --passWithNoTests "${pedaco[@]}"
  done
fi

duracao=$((SECONDS - inicio))
if [[ $pior -ne 0 ]]; then
  echo "testes-afetados: VERMELHO em ${duracao}s: ${vermelhos[*]}. Corrija antes do push."
  exit 1
fi
echo "testes-afetados: verde em ${duracao}s (cercas e $total arquivo(s) de teste afetado(s))."
exit 0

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
#   1. `pnpm cercas` inteiro (o projeto `cercas` do vitest.config.ts, em `node`,
#      cerca de 1 min): a cerca lê o repositório por `fs`, não por import, então
#      escolher "as cercas afetadas" deixaria passar o que mais reprova PR.
#   2. os testes do projeto `produto` que importam, direto ou por qualquer
#      cadeia de imports, um arquivo que a branch mudou (e os testes que a
#      própria branch mudou), em lotes, um processo do vitest por lote.
#
# Por que não `vitest related --run`: para escolher, o `related` transforma pelo
# Vite o grafo inteiro de cada um dos ~4.500 arquivos de teste. Medido em
# 04/12/2026 com um arquivo só do MCP: passou de 10 min e de 2,9 GB só na
# escolha, sem rodar teste nenhum. Aqui a escolha é a mesma regra (o teste entra
# se o arquivo mudado está no grafo de imports dele), lida pelo parser do
# TypeScript sem transformar nada, como o vitest.cercas.ts já faz: uns 30 s e
# menos de 300 MB. Quem roda os testes continua sendo o vitest.
#
# Uso:
#   pnpm testes:afetados              # contra o merge-base com origin/main
#   pnpm testes:afetados <ref>        # contra outra base (a branch de que a sua depende)
#   TESTES_AFETADOS_LISTAR=1 pnpm testes:afetados   # só escolhe e lista, não roda nada
#   TESTES_AFETADOS_LOTE=20 ...       # arquivos de teste por processo (padrão 40)
#   TESTES_AFETADOS_WORKERS=1 ...     # processos de teste em paralelo (padrão 2)
#   TESTES_AFETADOS_TETO=0 ...        # roda mesmo acima do teto de arquivos (padrão 400)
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
teto="${TESTES_AFETADOS_TETO:-400}"
so_listar="${TESTES_AFETADOS_LISTAR:-}"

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
if [[ ${#mudados[@]} -gt 0 ]]; then
  lista_mudados="$(mktemp)"
  trap 'rm -f "$lista_mudados"' EXIT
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

rodar "pnpm cercas" npx vitest run --project cercas --maxWorkers="$workers"

# ── 3. Os testes do produto que importam o que mudou, em lotes ──────────────
#
# Acima do teto, as cercas já rodaram e os testes do produto ficam para a CI:
# a saída é 2 ("não conferi"), ou 1 se uma cerca já ficou vermelha.
if [[ "$teto" -gt 0 && $total -gt $teto ]]; then
  echo "testes-afetados: $total arquivos de teste passam do teto de $teto (uns 2 a 3 s por arquivo, medição em docs/fork/ci-do-fork.md). Mudança assim (fusão, arquivo que o produto inteiro importa) fica para a CI, ou rode com TESTES_AFETADOS_TETO=0 sabendo do tempo." >&2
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
    rodar "o lote $n de $lotes (${#pedaco[@]} arquivo(s))" \
      npx vitest run --project produto --maxWorkers="$workers" --passWithNoTests "${pedaco[@]}"
  done
fi

duracao=$((SECONDS - inicio))
if [[ $pior -ne 0 ]]; then
  echo "testes-afetados: VERMELHO em ${duracao}s: ${vermelhos[*]}. Corrija antes do push."
  exit 1
fi
echo "testes-afetados: verde em ${duracao}s (cercas e $total arquivo(s) de teste afetado(s))."
exit 0

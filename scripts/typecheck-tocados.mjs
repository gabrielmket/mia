// O checador do `pnpm typecheck:tocados` (MIA-576). Quem escolhe os arquivos é
// scripts/typecheck-tocados.sh; este só confere os tipos.
//
// Por que a API e não `tsc --noEmit` com um tsconfig de `files`: o tsc confere
// TODOS os arquivos do programa, e o grafo de imports de um teste do MCP de
// plataforma é quase o projeto inteiro. Medido em 04/12/2026 no PR das
// campanhas (MIA-547, 19 arquivos): `tsc --noEmit` estourou o heap de 2500 MB
// depois de 9 min. Aqui o programa é o mesmo (as regras do
// tsconfig.typecheck.json, raízes = arquivos tocados), mas só os tocados passam
// pelo checker; o resto do grafo é lido e o checker só resolve dele os tipos que
// os tocados usam. Os erros de um arquivo são os mesmos que a CI acusaria nele.
//
// Uso: node scripts/typecheck-tocados.mjs --globais <d.ts...> --tocados <arquivos...>
// Saída: 0 sem erro, 1 com erro nos tocados, 2 se o próprio comando falhou.
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
let ts;
try {
  ts = require(path.resolve("node_modules/typescript"));
} catch {
  console.error("typecheck-tocados: o typescript não está em node_modules. Instale as dependências desta worktree (pnpm install).");
  process.exit(2);
}

const args = process.argv.slice(2);
const iGlobais = args.indexOf("--globais");
const iTocados = args.indexOf("--tocados");
if (iGlobais < 0 || iTocados < iGlobais) {
  console.error("uso: node scripts/typecheck-tocados.mjs --globais <d.ts...> --tocados <arquivos...>");
  process.exit(2);
}
const globais = args.slice(iGlobais + 1, iTocados);
const tocados = args.slice(iTocados + 1);

const raiz = process.cwd();
const host = {
  ...ts.sys,
  onUnRecoverableConfigFileDiagnostic: (d) => {
    console.error(ts.formatDiagnostic(d, formatHost));
    process.exit(2);
  },
};
const formatHost = {
  getCanonicalFileName: (f) => f,
  getCurrentDirectory: () => raiz,
  getNewLine: () => "\n",
};

const cfg = ts.getParsedCommandLineOfConfigFile(
  path.join(raiz, "tsconfig.typecheck.json"),
  { noEmit: true, incremental: false },
  host,
);
if (!cfg) process.exit(2);

const absTocados = tocados.map((f) => path.resolve(raiz, f));
const rootNames = [...new Set([...globais.map((f) => path.resolve(raiz, f)), ...absTocados])];

const program = ts.createProgram({ rootNames, options: cfg.options, projectReferences: cfg.projectReferences });

const diags = [...program.getOptionsDiagnostics(), ...program.getGlobalDiagnostics()];
for (const abs of absTocados) {
  const sf = program.getSourceFile(abs);
  if (!sf) {
    console.error(`typecheck-tocados: ${path.relative(raiz, abs)} não entrou no programa.`);
    process.exit(2);
  }
  diags.push(...program.getSyntacticDiagnostics(sf), ...program.getSemanticDiagnostics(sf));
}

const erros = diags.filter((d) => d.category === ts.DiagnosticCategory.Error);
if (erros.length) process.stdout.write(ts.formatDiagnostics(erros, formatHost));

const heapMb = Math.round(process.memoryUsage().rss / 1024 / 1024);
console.error(`typecheck-tocados: ${program.getSourceFiles().length} arquivos lidos no grafo, RSS no fim ${heapMb} MB.`);
process.exit(erros.length ? 1 : 0);

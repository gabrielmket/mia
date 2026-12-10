import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

/**
 * FORK MIA (MIA-724): O CATÁLOGO DO FORK APONTA TESTE QUE EXISTE.
 *
 * `docs/fork/CATALOGO.md` é o roteiro da Fusão e do Revisor depois de cada fusão do
 * upstream. Cada seção tem a linha **Protege** e o passo "como conferir", que é um
 * `npx vitest run <arquivos>`. A cerca irmã (`catalogo-do-fork-cobre-cada-funcao`)
 * confere que toda função está no catálogo; esta confere que os testes citados existem.
 *
 * O defeito que ela fecha é calado: o vitest lê cada argumento como filtro e, quando
 * outro argumento do mesmo comando acha arquivo, o filtro que não acha nada é ignorado
 * sem aviso. O "como conferir" sai verde e o teste daquela função não roda. Em 08/12
 * eram 11 caminhos `tests/unit/X.test.ts` de testes que moram em `tests/invariants/`
 * (foram movidos e o catálogo ficou), 7 deles dentro de um `npx vitest run`.
 *
 * O que é conferido:
 *   - caminho com pasta (`tests/`, `lib/`, `app/`, `components/`) terminado em
 *     `.test.ts`, `.test.tsx`, `.spec.ts` ou `.test.sh`: tem de existir;
 *   - só o nome, sozinho entre crases (`obrigacoes-situacao.test.ts`): tem de existir um
 *     arquivo com esse nome em `tests/`, `lib/`, `app/` ou `components/`;
 *   - padrão (`obrigacoes-*.test.ts*`) e marcador (`...-<versão>.test.ts`) ficam de fora.
 *
 * A catraca `CAMINHO_ERRADO_CONHECIDO` guarda os 11 de hoje com o caminho certo de
 * cada um. Ela só desce: o catálogo está em muitos PRs abertos, e o conserto das linhas
 * vira uma troca mecânica quando a pilha andar.
 *
 * Vermelho:
 *   - "não existe": corrija o caminho no catálogo, no mesmo PR (a mensagem diz o certo
 *     quando há um arquivo com o mesmo nome noutra pasta). Não aumente a lista;
 *   - "consertado: tire da lista": o catálogo já não cita o caminho errado (ou ele passou
 *     a existir). Tire o item de `CAMINHO_ERRADO_CONHECIDO`.
 *
 *     npx vitest run tests/unit/catalogo-do-fork-aponta-testes-que-existem.test.ts
 */
const RAIZ = process.cwd();
const ARQUIVO_DO_CATALOGO = "docs/fork/CATALOGO.md";
const PASTAS_DE_CODIGO = ["tests", "lib", "app", "components"];
const FORA_DA_BUSCA = new Set(["node_modules", ".next", "dist"]);

/**
 * Catraca: caminho errado citado no catálogo → caminho certo. SÓ DESCE.
 * Não acrescente item: corrija o caminho no catálogo.
 */
const CAMINHO_ERRADO_CONHECIDO: Record<string, string> = {
  "tests/unit/agenda-microsoft.test.ts": "tests/invariants/agenda-microsoft.test.ts",
  "tests/unit/conversoes-da-meta-por-etapa.test.ts":
    "tests/invariants/conversoes-da-meta-por-etapa.test.ts",
  "tests/unit/empresa-unica.test.ts": "tests/invariants/empresa-unica.test.ts",
  "tests/unit/jornada-de-assinatura.test.ts": "tests/invariants/jornada-de-assinatura.test.ts",
  "tests/unit/mcp-de-migracao-importa-em-silencio.test.ts":
    "tests/invariants/mcp-de-migracao-importa-em-silencio.test.ts",
  "tests/unit/obrigacoes.test.ts": "tests/invariants/obrigacoes.test.ts",
  "tests/unit/pagamento-no-inicio.test.ts": "tests/invariants/pagamento-no-inicio.test.ts",
  "tests/unit/paginas-da-meta-por-empresa.test.ts":
    "tests/invariants/paginas-da-meta-por-empresa.test.ts",
  "tests/unit/papel-do-contato-na-empresa.test.ts":
    "tests/invariants/papel-do-contato-na-empresa.test.ts",
  "tests/unit/produto-no-negocio.test.ts": "tests/invariants/produto-no-negocio.test.ts",
  "tests/unit/raio-x-do-atendimento.test.ts": "tests/invariants/raio-x-do-atendimento.test.ts",
};

// `.test.tsx` vem antes de `.test.ts`: na ordem inversa, `x.test.tsx` viraria
// `x.test.ts` e daria falso vermelho. O lookahead final segura o mesmo caso e deixa
// passar o ponto final da frase (`... tests/unit/x.test.ts.`).
const FINAL_DE_TESTE = String.raw`\.(?:test\.tsx|test\.ts|spec\.ts|test\.sh)`;

// O lookbehind impede que `supabase/tests/x.test.ts` ou `tests/unit/lib/x.test.ts`
// sejam lidos como `tests/x.test.ts` ou `lib/x.test.ts`. O token pode levar `*` e `<>`
// para que o padrão seja reconhecido e posto de fora inteiro, e não pela metade.
const CAMINHO_COM_PASTA = new RegExp(
  String.raw`(?<![\w./@-])(?:tests|lib|app|components)/[^\s\x60'"(),;|]*?` +
    FINAL_DE_TESTE +
    String.raw`(?![\w*-]|\.\w)`,
  "g",
);

// Só o nome, sozinho entre crases: `obrigacoes-situacao.test.ts`. Sem barra, sem espaço.
const NOME_SOLTO = new RegExp(String.raw`\x60([^\x60/\s]+?${FINAL_DE_TESTE})\x60`, "g");

const EH_PADRAO = /[*<>]/;

type Citacao = { caminho: string; linha: number };

function citacoes(texto: string, regex: RegExp, grupo: number): Citacao[] {
  const achadas: Citacao[] = [];
  texto.split("\n").forEach((conteudo, i) => {
    for (const casamento of conteudo.matchAll(regex)) {
      const caminho = casamento[grupo];
      if (caminho && !EH_PADRAO.test(caminho)) achadas.push({ caminho, linha: i + 1 });
    }
  });
  return achadas;
}

function caminhosComPasta(texto: string): Citacao[] {
  return citacoes(texto, CAMINHO_COM_PASTA, 0);
}

function nomesSoltos(texto: string): Citacao[] {
  return citacoes(texto, NOME_SOLTO, 1);
}

let indice: Map<string, string[]> | undefined;

// Nome do arquivo → caminhos onde ele mora, nas pastas de código.
function indiceDeArquivos(): Map<string, string[]> {
  if (indice) return indice;
  const mapa = new Map<string, string[]>();
  const visitar = (pasta: string) => {
    for (const entrada of readdirSync(join(RAIZ, pasta), { withFileTypes: true })) {
      if (FORA_DA_BUSCA.has(entrada.name)) continue;
      const caminho = `${pasta}/${entrada.name}`;
      if (entrada.isDirectory()) visitar(caminho);
      else mapa.set(entrada.name, [...(mapa.get(entrada.name) ?? []), caminho]);
    }
  };
  for (const pasta of PASTAS_DE_CODIGO) if (existsSync(join(RAIZ, pasta))) visitar(pasta);
  indice = mapa;
  return mapa;
}

function nomeDoArquivo(caminho: string): string {
  return caminho.slice(caminho.lastIndexOf("/") + 1);
}

function existe(caminho: string): boolean {
  return existsSync(join(RAIZ, caminho));
}

function lerCatalogo(): string {
  return readFileSync(join(RAIZ, ARQUIVO_DO_CATALOGO), "utf8");
}

describe("o catálogo do fork aponta teste que existe", () => {
  it("o catálogo existe e cita testes (controle positivo)", () => {
    expect(existe(ARQUIVO_DO_CATALOGO), `Falta ${ARQUIVO_DO_CATALOGO}.`).toBe(true);
    const catalogo = lerCatalogo();
    // Pisos: sem eles a cerca ficaria verde vigiando nada se o formato do catálogo mudasse.
    // Em 08/12 eram 230 citações com pasta e 266 de nome solto (193 nomes diferentes).
    expect(caminhosComPasta(catalogo).length).toBeGreaterThanOrEqual(200);
    expect(nomesSoltos(catalogo).length).toBeGreaterThanOrEqual(200);
  });

  it("todo caminho de teste com pasta existe (ou está na catraca)", () => {
    const naoExistem = caminhosComPasta(lerCatalogo())
      .filter(({ caminho }) => !existe(caminho) && !(caminho in CAMINHO_ERRADO_CONHECIDO))
      .map(({ caminho, linha }) => {
        const candidatos = indiceDeArquivos().get(nomeDoArquivo(caminho)) ?? [];
        const dica = candidatos.length
          ? ` O certo é ${candidatos.map((c) => `\`${c}\``).join(" ou ")}.`
          : "";
        return `${ARQUIVO_DO_CATALOGO}:${linha} cita \`${caminho}\`, que não existe.${dica}`;
      });
    expect(
      naoExistem,
      `${naoExistem.join("\n")}\n` +
        "Corrija o caminho no catálogo, no mesmo PR. Um caminho errado num `npx vitest run` " +
        "é ignorado sem aviso, e o teste daquela função deixa de rodar na conferência da fusão. " +
        "Não acrescente à CAMINHO_ERRADO_CONHECIDO: ela só desce.",
    ).toEqual([]);
  });

  it("todo nome de teste solto entre crases existe em tests/, lib/, app/ ou components/", () => {
    const naoExistem = nomesSoltos(lerCatalogo())
      .filter(({ caminho }) => !indiceDeArquivos().has(caminho))
      .map(
        ({ caminho, linha }) =>
          `${ARQUIVO_DO_CATALOGO}:${linha} cita \`${caminho}\`, e nenhum arquivo tem esse nome.`,
      );
    expect(
      naoExistem,
      `${naoExistem.join("\n")}\nCorrija o nome no catálogo, no mesmo PR.`,
    ).toEqual([]);
  });

  it("catraca: cada item da lista ainda é citado e ainda não existe", () => {
    const citados = new Set(caminhosComPasta(lerCatalogo()).map(({ caminho }) => caminho));
    const consertados = Object.keys(CAMINHO_ERRADO_CONHECIDO).filter(
      (errado) => !citados.has(errado) || existe(errado),
    );
    expect(
      consertados,
      `Consertado: tire da lista CAMINHO_ERRADO_CONHECIDO: ${consertados.join(", ")}.\n` +
        "O catálogo já não cita esse caminho (ou ele passou a existir). A catraca só desce.",
    ).toEqual([]);
  });

  it("catraca: o caminho certo de cada item existe", () => {
    const certosQueFaltam = Object.entries(CAMINHO_ERRADO_CONHECIDO)
      .filter(([, certo]) => !existe(certo))
      .map(([errado, certo]) => `${errado} → ${certo}`);
    expect(
      certosQueFaltam,
      `O caminho certo destes itens não existe: ${certosQueFaltam.join(", ")}.\n` +
        "Procure onde o teste mora agora e atualize o item (e o catálogo).",
    ).toEqual([]);
  });

  it("a leitura do catálogo separa caminho, nome solto e padrão (a cerca enxerga)", () => {
    const caminhos = (t: string) => caminhosComPasta(t).map(({ caminho }) => caminho);
    const nomes = (t: string) => nomesSoltos(t).map(({ caminho }) => caminho);

    // `.tsx` não vira `.ts`.
    expect(caminhos("veja tests/unit/x.test.tsx e lib/y.test.ts")).toEqual([
      "tests/unit/x.test.tsx",
      "lib/y.test.ts",
    ]);
    // Dentro de um comando, com crase e com link de markdown.
    expect(caminhos("`npx vitest run tests/unit/a.test.ts app/b/c.spec.ts`")).toEqual([
      "tests/unit/a.test.ts",
      "app/b/c.spec.ts",
    ]);
    expect(caminhos("[teste](components/z.test.tsx), `bash tests/shell/s.test.sh`")).toEqual([
      "components/z.test.tsx",
      "tests/shell/s.test.sh",
    ]);
    // Pasta que não é a raiz não é lida pela metade.
    expect(caminhos("supabase/tests/x.test.ts")).toEqual([]);
    expect(caminhos("tests/unit/lib/x.test.ts")).toEqual(["tests/unit/lib/x.test.ts"]);
    // Padrão fica de fora, inteiro.
    expect(caminhos("tests/unit/raio-x-*.test.ts e lib/a/*.test.tsx")).toEqual([]);
    expect(caminhos("tests/unit/nao-e-teste.ts")).toEqual([]);
    // Ponto final da frase não esconde o caminho.
    expect(caminhos("Protege: tests/unit/a.test.ts.")).toEqual(["tests/unit/a.test.ts"]);

    expect(nomes("`obrigacoes-situacao.test.ts` e `x.test.tsx`")).toEqual([
      "obrigacoes-situacao.test.ts",
      "x.test.tsx",
    ]);
    expect(nomes("`obrigacoes-*.test.ts*` e `novidades-<versão>.test.ts`")).toEqual([]);
    expect(nomes("`npx vitest run a.test.ts`")).toEqual([]);
    expect(nomes("`tests/unit/a.test.ts`")).toEqual([]);

    // Um caminho que não existe é visto como tal.
    expect(existe("tests/unit/caminho-que-nao-existe.test.ts")).toBe(false);
  });
});

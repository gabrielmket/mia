import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

/**
 * FORK MIA — O CRONTAB DO SCHEDULER É TEXTO, NUNCA COMANDO.
 *
 * Em `docker/scheduler/entrypoint.sh` a lista dos crons é uma string entre aspas
 * duplas (`CRONS="..."`), e os comentários que explicam cada linha moram DENTRO
 * dela. Dentro de aspas duplas o shell executa crase e `$(...)`: na fusão da
 * v1.129 um comentário que citava dois nomes de cron entre crases fez o
 * `sh` do contêiner tentar rodar `agenda-microsoft-sync` como programa, e o
 * scheduler morreu no boot ("agenda-microsoft-sync: not found"). O `bash -n`
 * não pega (a sintaxe é válida) e as cercas que leem o arquivo por regex também
 * não: só o boot da imagem pegava, minutos depois, na CI das imagens.
 *
 * A cerca lê o bloco e recusa crase e `$(` nele. Variável simples (`$NOME`) não
 * aparece hoje e também ficaria de fora: o bloco é lista, não modelo.
 */

const ENTRYPOINT = join(__dirname, "..", "..", "docker", "scheduler", "entrypoint.sh");

function blocoDosCrons(): { inicio: number; linhas: string[] } {
  const linhas = readFileSync(ENTRYPOINT, "utf8").split("\n");
  const inicio = linhas.findIndex((l) => /^CRONS="\s*$/.test(l));
  const fim = linhas.findIndex((l, i) => i > inicio && /^"\s*$/.test(l));
  return { inicio, linhas: inicio >= 0 && fim > inicio ? linhas.slice(inicio + 1, fim) : [] };
}

describe("o bloco CRONS do scheduler não executa nada", () => {
  it("CONTROLE: o bloco existe e traz as linhas de cron", () => {
    const { inicio, linhas } = blocoDosCrons();
    expect(inicio).toBeGreaterThan(0);
    expect(linhas.filter((l) => l.includes("api/v1/cron/")).length).toBeGreaterThan(20);
  });

  it("nenhuma linha do bloco (comentário incluído) tem crase, $( ou $", () => {
    const { inicio, linhas } = blocoDosCrons();
    const culpadas = linhas
      .map((l, i) => ({ linha: inicio + 2 + i, texto: l }))
      .filter(({ texto }) => /[`$]/.test(texto))
      .map(({ linha, texto }) => `${linha}: ${texto.trim()}`);
    expect(
      culpadas,
      "Dentro de CRONS=\"...\" o shell executa crase e $(...), comentário incluído, e o scheduler morre no boot. " +
        "Escreva o nome sem crase.",
    ).toEqual([]);
  });
});

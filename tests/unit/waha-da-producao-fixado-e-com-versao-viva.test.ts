/**
 * FORK MIA (MIA-440) — O WAHA DA PRODUÇÃO É FIXADO POR DIGEST E BUSCA A VERSÃO
 * DO WHATSAPP WEB A CADA INÍCIO.
 *
 * Em 01/12/2026 o WhatsApp passou a recusar a versão do WhatsApp Web que o WAHA
 * 2026.7.2 anunciava, e os números por QR caíram todos. O conserto definitivo:
 *
 *  - o WAHA da produção (`docker-compose.easypanel.yml`, serviços `waha` e
 *    `raio-x-leitor`) é fixado por tag E digest, os dois com a MESMA referência;
 *  - os dois declaram `WAHA_NOWEB_WA_VERSION: ${WAHA_NOWEB_WA_VERSION:-auto-web}`
 *    no `environment`, na forma do upstream #5549 (o WAHA busca a versão viva a
 *    cada início; existe desde a 2026.8.1). Uma linha no Environment fixa a
 *    versão; sem ela, vale o `auto-web`;
 *  - a versão é a 2026.11.1 ou mais nova: até a 2026.10.1 o NOWEB para de
 *    receber (devlikeapro/waha#2346, MIA-674);
 *  - o job de QR do e2e sobe a MESMA referência e repassa a variável. É ele que
 *    prova, na CI, que a imagem da produção mostra QR.
 *
 * Esta catraca é de texto: lê os dois arquivos e cobra que não divirjam.
 *
 *     npx vitest run tests/unit/waha-da-producao-fixado-e-com-versao-viva.test.ts
 */
import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

const raiz = path.resolve(__dirname, "../..");
const compose = readFileSync(path.join(raiz, "docker-compose.easypanel.yml"), "utf8");
const e2e = readFileSync(path.join(raiz, ".github/workflows/e2e.yml"), "utf8");

/** O bloco de um serviço da compose: da linha `  <nome>:` até o próximo serviço de mesmo recuo. */
function blocoDoServico(nome: string): string {
  const linhas = compose.split("\n");
  const i = linhas.findIndex((l) => l === `  ${nome}:`);
  expect(i, `o serviço ${nome} sumiu da compose`).toBeGreaterThanOrEqual(0);
  const fim = linhas.findIndex((l, j) => j > i && /^ {2}[a-z0-9-]+:\s*$/.test(l));
  return linhas.slice(i, fim === -1 ? undefined : fim).join("\n");
}

const REFERENCIA = /^\s*image:\s*\$\{WAHA_IMAGE:-(devlikeapro\/waha:latest-(\d{4})\.(\d+)\.(\d+)@sha256:[0-9a-f]{64})\}\s*$/m;

function referenciaDe(servico: string): { ref: string; versao: [number, number, number] } {
  const m = blocoDoServico(servico).match(REFERENCIA);
  expect(m, `${servico}: a imagem não é \${WAHA_IMAGE:-devlikeapro/waha:latest-<versão>@sha256:<digest>}`).toBeTruthy();
  return { ref: m![1]!, versao: [Number(m![2]), Number(m![3]), Number(m![4])] };
}

describe("o WAHA da produção (docker-compose.easypanel.yml)", () => {
  it("⭐ waha e raio-x-leitor: tag e digest, a mesma referência nos dois", () => {
    expect(referenciaDe("raio-x-leitor").ref).toBe(referenciaDe("waha").ref);
  });

  it("⭐ a versão fixada conhece o auto-web (2026.8.1 em diante)", () => {
    const [ano, mes, rev] = referenciaDe("waha").versao;
    expect(ano * 10_000 + mes * 100 + rev, "a 2026.7.2 não conhece o auto-web e leva 405 desde 01/12/2026").toBeGreaterThanOrEqual(
      2026_08_01,
    );
  });

  // MIA-674: até a 2026.10.1, o NOWEB não responde ao `<status>` que o WhatsApp
  // passou a mandar. A sessão fica `WORKING` sem receber nada e cai a cada
  // ~50 min com `Stream Errored (ack)` (devlikeapro/waha#2346, corrigido na
  // 2026.11.1).
  it("⭐ a versão fixada responde ao <status> do WhatsApp (2026.11.1 em diante)", () => {
    const [ano, mes, rev] = referenciaDe("waha").versao;
    expect(
      ano * 10_000 + mes * 100 + rev,
      "até a 2026.10.1 o NOWEB para de receber e cai a cada ~50 min (devlikeapro/waha#2346)",
    ).toBeGreaterThanOrEqual(2026_11_01);
  });

  it("⭐ os dois buscam a versão do WhatsApp Web a cada início, salvo versão fixada no Environment", () => {
    for (const servico of ["waha", "raio-x-leitor"]) {
      const bloco = blocoDoServico(servico);
      const ambiente = bloco.slice(bloco.indexOf("    environment:"));
      expect(ambiente, `${servico}: sem environment`).toContain("    environment:");
      expect(ambiente, `${servico}: sem WAHA_NOWEB_WA_VERSION: \${WAHA_NOWEB_WA_VERSION:-auto-web}`).toMatch(
        /^ {6}WAHA_NOWEB_WA_VERSION: \$\{WAHA_NOWEB_WA_VERSION:-auto-web\}\s*$/m,
      );
    }
  });
});

describe("o job de QR do e2e sobe a mesma imagem da produção", () => {
  it("⭐ WAHA_IMAGE do e2e é a referência da compose, e o docker run repassa a versão viva", () => {
    const doE2e = e2e.match(/^\s*WAHA_IMAGE:\s*(\S+)\s*$/m)?.[1];
    expect(doE2e, "o e2e deixou de declarar WAHA_IMAGE").toBeTruthy();
    expect(doE2e).toBe(referenciaDe("waha").ref);
    expect(e2e).toMatch(/^\s*WAHA_NOWEB_WA_VERSION: auto-web\s*$/m);
    expect(e2e, "o docker run do WAHA não repassa WAHA_NOWEB_WA_VERSION").toMatch(
      /docker run -d --name waha[^\n]*(\\\n[^\n]*)*-e WAHA_NOWEB_WA_VERSION/,
    );
  });
});

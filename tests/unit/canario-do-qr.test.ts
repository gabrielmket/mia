/**
 * O canário do QR (.github/workflows/canario-do-qr.yml + scripts/canario-do-qr.sh)
 * faz o que o cabeçalho do workflow promete (MIA-496).
 *
 * O workflow só roda na `main`, uma vez por dia. Sem este teste, uma mudança de
 * formato no e2e.yml ou na compose, ou um erro na espera, só apareceria às 07h
 * do dia seguinte, como issue falsa ou, pior, como verde calado. Aqui cada parte
 * do script roda na suíte normal, em todo PR:
 *
 * - `imagens` contra o e2e.yml e a compose de verdade (controle positivo) e
 *   contra arquivos de mentira (formato mudado tem de dar vermelho dizendo onde
 *   procurou);
 * - `esperar` contra um WAHA de mentira (http local): QR servido é verde;
 *   FAILED, prazo sem QR ou QR que não vem é vermelho; o QR não aparece em lugar
 *   nenhum;
 * - `avisar` com um `gh` de mentira no PATH: vermelho abre ou atualiza a issue,
 *   verde depois de vermelho comenta e fecha, verde sem issue não escreve nada.
 */
import { execFile, execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import { afterEach, describe, expect, it } from "vitest";

const RAIZ = process.cwd();
const SCRIPT = join(RAIZ, "scripts/canario-do-qr.sh");
const WORKFLOW = readFileSync(join(RAIZ, ".github/workflows/canario-do-qr.yml"), "utf8");
const execFileAsync = promisify(execFile);

function rodar(args: string[], env: Record<string, string> = {}, cwd = RAIZ) {
  const r = spawnSync("bash", [SCRIPT, ...args], {
    cwd,
    encoding: "utf8",
    env: { ...process.env, CANARIO_IMAGEM: "", ...env },
  });
  return { codigo: r.status, saida: r.stdout, erro: r.stderr };
}

const pasta = () => mkdtempSync(join(tmpdir(), "canario-do-qr-"));

describe("canario-do-qr.sh imagens: lê a imagem, não copia", () => {
  it("controle positivo: acha no e2e.yml e na compose de verdade o que um grep independente acha", () => {
    const e2e = readFileSync(join(RAIZ, ".github/workflows/e2e.yml"), "utf8");
    const passo = e2e.slice(e2e.indexOf("name: Subir WAHA e o par Redis da VPS fresca"));
    const daCi = passo.match(/^\s+WAHA_IMAGE:\s*(\S+)/m)?.[1];
    const compose = readFileSync(join(RAIZ, "docker-compose.easypanel.yml"), "utf8");
    const daCompose = compose.match(/^ {4}image: \$\{WAHA_IMAGE:-([^}]+)\}/m)?.[1];
    expect(daCi, "o grep do teste não achou a imagem no e2e.yml").toMatch(/^devlikeapro\/waha:/);
    expect(daCompose, "o grep do teste não achou a imagem na compose").toMatch(/^devlikeapro\/waha:/);

    const r = rodar(["imagens"]);
    expect(r.erro).toBe("");
    expect(r.codigo).toBe(0);
    const lista = JSON.parse(r.saida) as { origem: string; imagem: string }[];
    const esperado =
      daCi === daCompose
        ? [{ origem: "e2e.yml e compose", imagem: daCi }]
        : [
            { origem: "e2e.yml", imagem: daCi },
            { origem: "compose", imagem: daCompose },
          ];
    expect(lista).toEqual(esperado);
  });

  function arquivos(e2e: string, compose: string) {
    const d = pasta();
    writeFileSync(join(d, "e2e.yml"), e2e);
    writeFileSync(join(d, "compose.yml"), compose);
    return { CANARIO_E2E: join(d, "e2e.yml"), CANARIO_COMPOSE: join(d, "compose.yml") };
  }

  const E2E = (imagem: string) => `jobs:
  e2e-parte:
    steps:
      - name: Outro passo
        env:
          WAHA_IMAGE: devlikeapro/waha:de-outro-passo
      - if: matrix.parte == 4
        name: Subir WAHA e o par Redis da VPS fresca
        env:
          # WAHA_IMAGE: devlikeapro/waha:comentada
${imagem}
          REDIS_IMAGE: redis:7-alpine
      - name: Depois
        env:
          WAHA_IMAGE: devlikeapro/waha:do-passo-seguinte
`;
  const COMPOSE = (imagem: string) => `services:
  app:
    depends_on:
      waha:
        condition: service_started
    image: ghcr.io/exemplo/app:1
  waha:
    mem_limit: 1280m
${imagem}
  raio-x:
    image: devlikeapro/waha:do-raio-x
`;

  it("a mesma imagem nos dois arquivos é testada uma vez só", () => {
    const env = arquivos(
      E2E("          WAHA_IMAGE: devlikeapro/waha:latest-2026.10.1"),
      COMPOSE("    image: ${WAHA_IMAGE:-devlikeapro/waha:latest-2026.10.1}"),
    );
    const r = rodar(["imagens"], env);
    expect(r.codigo).toBe(0);
    expect(JSON.parse(r.saida)).toEqual([{ origem: "e2e.yml e compose", imagem: "devlikeapro/waha:latest-2026.10.1" }]);
  });

  it("aceita aspas, digest e imagem fixa na compose; ignora comentário e outros passos e serviços", () => {
    const env = arquivos(
      E2E('          WAHA_IMAGE: "devlikeapro/waha:latest-2026.10.1@sha256:abc123"  # fixada'),
      COMPOSE("    image: devlikeapro/waha:fixa"),
    );
    const r = rodar(["imagens"], env);
    expect(r.erro).toBe("");
    expect(JSON.parse(r.saida)).toEqual([
      { origem: "e2e.yml", imagem: "devlikeapro/waha:latest-2026.10.1@sha256:abc123" },
      { origem: "compose", imagem: "devlikeapro/waha:fixa" },
    ]);
  });

  it("formato mudado é vermelho dizendo onde procurou, nos dois arquivos de uma vez", () => {
    const env = arquivos(
      E2E("          IMAGEM_DO_WAHA: devlikeapro/waha:renomeada"),
      COMPOSE("    image: ${WAHA_IMAGE}"),
    );
    const r = rodar(["imagens"], env);
    expect(r.codigo).toBe(1);
    expect(r.saida).toBe("");
    expect(r.erro).toContain(`não achei a imagem do WAHA em ${env.CANARIO_E2E}`);
    expect(r.erro).toContain('o passo "Subir WAHA e o par Redis da VPS fresca"');
    expect(r.erro).toContain(`não achei a imagem do WAHA em ${env.CANARIO_COMPOSE}`);
    expect(r.erro).toContain("serviço `waha`");
  });

  it("um arquivo que sumiu também é vermelho, não verde calado", () => {
    const r = rodar(["imagens"], { CANARIO_E2E: "/caminho/que/nao/existe.yml" });
    expect(r.codigo).toBe(1);
    expect(r.erro).toContain("/caminho/que/nao/existe.yml");
  });

  it("imagem de entrada: só ela, e recusada se tiver o que não cabe numa referência", () => {
    const ok = rodar(["imagens"], { CANARIO_IMAGEM: "devlikeapro/waha:latest-2026.7.2" });
    expect(ok.codigo).toBe(0);
    expect(JSON.parse(ok.saida)).toEqual([{ origem: "entrada", imagem: "devlikeapro/waha:latest-2026.7.2" }]);
    for (const torta of ["a b", "x;rm -rf /", "$(id)", '"aspas"']) {
      expect(rodar(["imagens"], { CANARIO_IMAGEM: torta }).codigo, torta).toBe(1);
    }
  });
});

/** Um WAHA de mentira: a sessão anda pela lista de estados a cada consulta. */
const MARCA_DO_QR = "QR-DE-MENTIRA-QUE-NAO-PODE-VAZAR";
let servidor: Server | undefined;
afterEach(async () => {
  await new Promise<void>((ok) => (servidor ? servidor.close(() => ok()) : ok()));
  servidor = undefined;
});

async function wahaDeMentira(opcoes: { estados: string[]; qr?: number; criar?: number }) {
  let consulta = 0;
  const pedidos: string[] = [];
  servidor = createServer((req, res) => {
    pedidos.push(`${req.method} ${req.url}`);
    if (req.method === "GET" && req.url === "/api/sessions") return res.end("[]");
    if (req.method === "POST" && req.url === "/api/sessions") {
      res.statusCode = opcoes.criar ?? 201;
      return res.end("{}");
    }
    if (req.method === "GET" && req.url === "/api/sessions/default") {
      const estado = opcoes.estados[Math.min(consulta++, opcoes.estados.length - 1)];
      return res.end(JSON.stringify({ name: "default", status: estado }));
    }
    if (req.method === "GET" && req.url === "/api/default/auth/qr") {
      res.statusCode = opcoes.qr ?? 200;
      return res.end(res.statusCode === 200 ? MARCA_DO_QR : "{}");
    }
    res.statusCode = 404;
    res.end();
  });
  await new Promise<void>((ok) => servidor!.listen(0, "127.0.0.1", () => ok()));
  const { port } = servidor.address() as AddressInfo;
  return { base: `http://127.0.0.1:${port}`, pedidos };
}

async function esperar(base: string, prazoQr = 3) {
  const d = pasta();
  const arquivo = join(d, "resultado.json");
  const env = {
    ...process.env,
    CANARIO_BASE: base,
    CANARIO_PRAZO_API: "3",
    CANARIO_PRAZO_QR: String(prazoQr),
    CANARIO_INTERVALO: "0.1",
    CANARIO_RESULTADO: arquivo,
    CANARIO_ORIGEM: "compose",
    CANARIO_IMAGEM_TESTADA: "devlikeapro/waha:teste",
  };
  // Assíncrono: o WAHA de mentira mora neste processo e precisa do laço livre.
  const r = await execFileAsync("bash", [SCRIPT, "esperar"], { env, encoding: "utf8" }).then(
    (x) => ({ codigo: 0, saida: x.stdout }),
    (e: { code: number; stdout: string }) => ({ codigo: e.code, saida: e.stdout }),
  );
  const resultado = existsSync(arquivo) ? (JSON.parse(readFileSync(arquivo, "utf8")) as Record<string, string>) : null;
  return { ...r, resultado, bruto: existsSync(arquivo) ? readFileSync(arquivo, "utf8") : "" };
}

describe("canario-do-qr.sh esperar: QR servido é verde, o resto é vermelho", () => {
  it("STARTING e depois SCAN_QR_CODE com o QR servido: verde, e o QR não sai em lugar nenhum", async () => {
    const waha = await wahaDeMentira({ estados: ["STARTING", "STARTING", "SCAN_QR_CODE"] });
    const r = await esperar(waha.base);
    expect(r.codigo).toBe(0);
    expect(r.resultado).toMatchObject({
      origem: "compose",
      imagem: "devlikeapro/waha:teste",
      veredito: "verde",
      estado: "SCAN_QR_CODE",
    });
    expect(waha.pedidos).toContain("POST /api/sessions");
    expect(waha.pedidos).toContain("GET /api/default/auth/qr");
    expect(r.saida).not.toContain(MARCA_DO_QR);
    expect(r.bruto).not.toContain(MARCA_DO_QR);
  });

  it("FAILED: vermelho na hora, com o estado", async () => {
    const waha = await wahaDeMentira({ estados: ["STARTING", "FAILED"] });
    const r = await esperar(waha.base, 30);
    expect(r.codigo).toBe(1);
    expect(r.resultado).toMatchObject({ veredito: "vermelho", estado: "FAILED" });
  });

  it("STARTING até o prazo (o que a 2026.7.2 fazia com o 405): vermelho com o último estado", async () => {
    const waha = await wahaDeMentira({ estados: ["STARTING"] });
    const r = await esperar(waha.base, 1);
    expect(r.codigo).toBe(1);
    expect(r.resultado).toMatchObject({ veredito: "vermelho", estado: "STARTING" });
    expect(r.resultado?.detalhe).toContain("1s sem QR");
  });

  it("SCAN_QR_CODE sem o QR servido não conta: vermelho no prazo", async () => {
    const waha = await wahaDeMentira({ estados: ["SCAN_QR_CODE"], qr: 404 });
    const r = await esperar(waha.base, 1);
    expect(r.codigo).toBe(1);
    expect(r.resultado).toMatchObject({ veredito: "vermelho", estado: "SCAN_QR_CODE" });
  });

  it("sessão recusada: vermelho com o HTTP", async () => {
    const waha = await wahaDeMentira({ estados: ["STARTING"], criar: 500 });
    const r = await esperar(waha.base);
    expect(r.codigo).toBe(1);
    expect(r.resultado).toMatchObject({ veredito: "vermelho", estado: "SESSAO_NAO_CRIADA" });
    expect(r.resultado?.detalhe).toContain("HTTP 500");
  });

  it("WAHA que não responde: vermelho, sem esperar o prazo do QR", async () => {
    const r = await esperar("http://127.0.0.1:9", 60);
    expect(r.codigo).toBe(1);
    expect(r.resultado).toMatchObject({ veredito: "vermelho", estado: "WAHA_NAO_RESPONDEU" });
  });
});

describe("canario-do-qr.sh avisar: a issue rolante", () => {
  function cenario(opcoes: { existente?: string; imagens: string; canario: string; erro?: string; vereditos?: object[] }) {
    const d = pasta();
    const bin = join(d, "bin");
    mkdirSync(bin);
    const log = join(d, "gh.log");
    writeFileSync(
      join(bin, "gh"),
      `#!/usr/bin/env bash
echo "$*" >> "${log}"
if [ "$1 $2" = "issue list" ]; then echo "${opcoes.existente ?? ""}"; fi
`,
    );
    chmodSync(join(bin, "gh"), 0o755);
    (opcoes.vereditos ?? []).forEach((v, i) => {
      mkdirSync(join(d, "canario", `canario-do-qr-${i}`), { recursive: true });
      writeFileSync(join(d, "canario", `canario-do-qr-${i}`, "resultado.json"), JSON.stringify(v));
    });
    const r = rodar(
      ["avisar"],
      {
        PATH: `${bin}:${process.env.PATH}`,
        IMAGENS_RESULT: opcoes.imagens,
        CANARIO_RESULT: opcoes.canario,
        ERRO_IMAGENS: opcoes.erro ?? "",
        CANARIO_RESULTADOS: "canario",
        RODADA: "https://github.com/exemplo/mia/actions/runs/1",
      },
      d,
    );
    const chamadas = existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : [];
    const ler = (f: string) => (existsSync(join(d, f)) ? readFileSync(join(d, f), "utf8") : "");
    return { ...r, chamadas, corpo: ler("corpo.md"), corpoVerde: ler("corpo-verde.md") };
  }

  const VERMELHO = {
    origem: "compose",
    imagem: "devlikeapro/waha:latest-2026.7.2",
    veredito: "vermelho",
    estado: "STARTING",
    detalhe: "180s sem QR",
  };
  const VERDE = { origem: "e2e.yml", imagem: "devlikeapro/waha:latest-2026.10.1", veredito: "verde", estado: "SCAN_QR_CODE" };

  it("vermelho sem issue aberta: cria o rótulo e a issue, com a imagem, o estado e a rodada", () => {
    const r = cenario({ imagens: "success", canario: "failure", vereditos: [VERDE, VERMELHO] });
    expect(r.codigo).toBe(0);
    expect(r.chamadas.some((c) => c.startsWith("label create canario-do-qr"))).toBe(true);
    expect(r.chamadas).toContain(
      "issue create --title Canário do QR: o WhatsApp recusou a imagem --label canario-do-qr --body-file corpo.md",
    );
    expect(r.corpo).toContain("| compose | `devlikeapro/waha:latest-2026.7.2` | STARTING | vermelho |");
    expect(r.corpo).toContain("| e2e.yml | `devlikeapro/waha:latest-2026.10.1` | SCAN_QR_CODE | verde |");
    expect(r.corpo).toContain("https://github.com/exemplo/mia/actions/runs/1");
    // Só o estado: o detalhe e o log do WAHA ficam na rodada.
    expect(r.corpo).not.toContain("180s sem QR");
  });

  it("vermelho com issue aberta: edita o corpo e comenta, sem abrir outra", () => {
    const r = cenario({ existente: "42", imagens: "success", canario: "failure", vereditos: [VERMELHO] });
    expect(r.chamadas).toContain("issue edit 42 --title Canário do QR: o WhatsApp recusou a imagem --body-file corpo.md");
    expect(r.chamadas).toContain("issue comment 42 --body Ainda vermelho em https://github.com/exemplo/mia/actions/runs/1");
    expect(r.chamadas.some((c) => c.startsWith("issue create"))).toBe(false);
  });

  it("leitor que não achou a imagem: a issue diz onde ele procurou", () => {
    const erro = "não achei a imagem do WAHA em docker-compose.easypanel.yml: procurei o `image:` do serviço `waha`";
    const r = cenario({ imagens: "failure", canario: "skipped", erro });
    expect(r.chamadas.some((c) => c.startsWith("issue create"))).toBe(true);
    expect(r.corpo).toContain("não conseguiu ler a imagem");
    expect(r.corpo).toContain(`- ${erro}`);
  });

  it("verde depois de vermelho: comenta e fecha", () => {
    const r = cenario({ existente: "42", imagens: "success", canario: "success", vereditos: [VERDE] });
    expect(r.chamadas).toContain("issue comment 42 --body-file corpo-verde.md");
    expect(r.chamadas).toContain("issue close 42");
    expect(r.corpoVerde).toContain("SCAN_QR_CODE");
  });

  it("verde sem issue aberta: não escreve nada", () => {
    const r = cenario({ imagens: "success", canario: "success", vereditos: [VERDE] });
    expect(r.codigo).toBe(0);
    expect(r.chamadas.every((c) => c.startsWith("issue list"))).toBe(true);
  });
});

describe("o workflow do canário", () => {
  /** O corpo de cada job, pelo recorte de indentação das outras cercas de workflow. */
  function jobs(): Record<string, string> {
    const corpo = WORKFLOW.slice(WORKFLOW.indexOf("\njobs:\n") + 7);
    const partes = corpo.split(/^ {2}(?=[a-z-]+:\s*$)/m).filter(Boolean);
    return Object.fromEntries(partes.map((p) => [p.slice(0, p.indexOf(":")), p]));
  }

  it("roda todo dia às 07h de Brasília e por workflow_dispatch com imagem opcional", () => {
    expect(WORKFLOW).toMatch(/^ {4}- cron: "0 10 \* \* \*"$/m);
    expect(WORKFLOW).toMatch(/^ {2}workflow_dispatch:\n {4}inputs:\n {6}imagem:\n(?: {8}.*\n)*? {8}required: false$/m);
    expect(WORKFLOW).not.toMatch(/^ {2}(pull_request|push|workflow_call):/m);
  });

  it("issues: write só no job que avisa; o resto lê", () => {
    const j = jobs();
    expect(Object.keys(j).sort()).toEqual(["avisar", "canario", "imagens"]);
    expect(WORKFLOW).toMatch(/^permissions:\n {2}contents: read\n\n/m);
    expect(j.avisar).toMatch(/^ {4}permissions:\n {6}contents: read\n {6}issues: write$/m);
    expect(j.imagens).not.toContain("write");
    expect(j.canario).not.toContain("write");
  });

  it("nenhum valor de entrada é colado no shell: imagem e erro chegam por env", () => {
    const run = WORKFLOW.split("\n").filter((l) => /^\s+run: /.test(l));
    expect(run.length).toBeGreaterThan(0);
    for (const l of run) expect(l, l).not.toContain("${{");
    expect(execFileSync("bash", ["-n", SCRIPT]).toString()).toBe("");
  });
});

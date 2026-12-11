// @vitest-environment node
/**
 * META: EDITAR E EXCLUIR MODELO, E AS DUAS SUBIDAS DE ARQUIVO — dívida D7 (MIA-712).
 *
 * Três módulos da conexão oficial e as duas rotas que os chamam estavam em uso
 * sem nenhum teste. O cabeçalho de cada um descreve armadilhas da Meta que dão
 * erro genérico e custam uma tarde; este arquivo é o que deixa vermelha a
 * "limpeza" que trocar uma delas:
 *
 * - a SEGUNDA etapa da subida do exemplo leva `Authorization: OAuth`, não
 *   `Bearer` (com `Bearer` a Meta responde um 400 que culpa o arquivo);
 * - o endereço da sessão é o host mais o id, SEM a versão (repetir dá 404);
 * - `file_length` é o tamanho real em bytes (errado, o handle sai inválido);
 * - a subida do envio leva `messaging_product=whatsapp`;
 * - excluir é por NOME (apaga todos os idiomas); editar manda só `components`;
 * - nenhuma das cinco funções lança: o erro vira valor, com a frase da Meta.
 *
 * Sem rede: o `fetch` é de mentira e os endereços esperados são montados por
 * `graphBaseUrl`/`graphHost`, nunca com a versão escrita aqui. Credencial é
 * texto fictício.
 */
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { editarTemplate, excluirTemplate } from "@/lib/channels/meta/editar-template";
import { graphBaseUrl, graphHost } from "@/lib/channels/meta/graph-base";
import {
  formatoDoTipo,
  subirMidiaDoTemplate,
  TIPOS_ACEITOS,
} from "@/lib/channels/meta/subir-midia-do-template";
import { subirMidiaParaEnvio } from "@/lib/channels/meta/subir-midia-para-envio";
import { graphVersion } from "@/lib/graph-version";

const h = vi.hoisted(() => ({
  requireSupportWrite: vi.fn(),
  requireRole: vi.fn(),
  credenciaisDaOrg: vi.fn(),
  moduloLiberado: vi.fn(),
  clienteDaSessao: { cliente: "da-sessao" },
}));

vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: h.requireSupportWrite }));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: h.requireRole }));
vi.mock("@/lib/channels/meta/credenciais-da-org", () => ({
  credenciaisDaOrg: h.credenciaisDaOrg,
}));
vi.mock("@/lib/modulos/liberacao", () => ({ moduloLiberado: h.moduloLiberado }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => h.clienteDaSessao }));

const TOKEN = "token-ficticio-de-teste";
const VERSAO = graphVersion();
const ORG = "11111111-1111-4111-8111-111111111111";
const APP_ID = "app-ficticio-123";
const WABA = "waba-ficticia-456";
const PHONE = "numero-ficticio-789";
const SESSAO = "upload:SESSAO-FICTICIA";

const fetchFalso = vi.fn();

/** A chamada `n` do `fetch` de mentira: endereço e opções. */
function chamada(n: number): { url: string; init: RequestInit } {
  const [url, init] = fetchFalso.mock.calls[n] as [string, RequestInit];
  return { url, init: init ?? {} };
}

function cabecalhos(init: RequestInit): Record<string, string> {
  return (init.headers ?? {}) as Record<string, string>;
}

function json(status: number, corpo: unknown): Response {
  return new Response(JSON.stringify(corpo), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

/** Resposta sem corpo: o `res.json()` falha e sobra só o status. */
function semCorpo(status: number): Response {
  return new Response(null, { status });
}

beforeEach(() => {
  fetchFalso.mockReset();
  vi.stubGlobal("fetch", fetchFalso);
  // O host vem do ambiente; sem a variável, é o host real (que nunca é chamado).
  vi.stubEnv("META_GRAPH_BASE_URL", "");
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

// ─────────────────────────────────────────────────────────────────────────────
// lib/channels/meta/editar-template.ts
// ─────────────────────────────────────────────────────────────────────────────

describe("editarTemplate", () => {
  const COMPONENTES = [{ type: "BODY", text: "Olá {{1}}, seu pedido saiu." }];
  const entrada = {
    templateId: "1234/5",
    token: TOKEN,
    graphVersion: VERSAO,
    components: COMPONENTES,
  };

  it("POST no id codificado, com Bearer, e o corpo tem exatamente a chave `components`", async () => {
    fetchFalso.mockResolvedValueOnce(json(200, { success: true }));

    await expect(editarTemplate(entrada)).resolves.toEqual({ ok: true });

    expect(fetchFalso).toHaveBeenCalledTimes(1);
    const { url, init } = chamada(0);
    expect(url).toBe(`${graphBaseUrl(VERSAO)}/1234%2F5`);
    expect(init.method).toBe("POST");
    expect(cabecalhos(init).Authorization).toBe(`Bearer ${TOKEN}`);
    expect(cabecalhos(init)["Content-Type"]).toBe("application/json");
    const corpo = JSON.parse(init.body as string) as Record<string, unknown>;
    // Nome, idioma e categoria são identidade do lado da Meta: não viajam.
    expect(Object.keys(corpo)).toEqual(["components"]);
    expect(corpo.components).toEqual(COMPONENTES);
  });

  it("recusa com `error_user_msg` e `message`: sai a frase para humano", async () => {
    fetchFalso.mockResolvedValueOnce(
      json(400, {
        error: { message: "Invalid parameter", error_user_msg: "O texto do botão passou do limite." },
      }),
    );
    await expect(editarTemplate(entrada)).resolves.toEqual({
      ok: false,
      motivo: "api_error",
      detalhe: "O texto do botão passou do limite.",
    });
  });

  it("recusa só com `message`: sai ela", async () => {
    fetchFalso.mockResolvedValueOnce(json(400, { error: { message: "Invalid parameter" } }));
    await expect(editarTemplate(entrada)).resolves.toEqual({
      ok: false,
      motivo: "api_error",
      detalhe: "Invalid parameter",
    });
  });

  it("recusa sem corpo: `HTTP <status>`", async () => {
    fetchFalso.mockResolvedValueOnce(semCorpo(503));
    await expect(editarTemplate(entrada)).resolves.toEqual({
      ok: false,
      motivo: "api_error",
      detalhe: "HTTP 503",
    });
  });

  it("`fetch` que lança vira `api_error` com a mensagem, sem lançar", async () => {
    fetchFalso.mockRejectedValueOnce(new Error("rede caiu"));
    await expect(editarTemplate(entrada)).resolves.toEqual({
      ok: false,
      motivo: "api_error",
      detalhe: "rede caiu",
    });
  });
});

describe("excluirTemplate", () => {
  const entrada = {
    wabaId: WABA,
    token: TOKEN,
    graphVersion: VERSAO,
    name: "promoção de natal",
  };

  it("DELETE por NOME codificado na WABA, sem corpo e sem id de modelo", async () => {
    fetchFalso.mockResolvedValueOnce(json(200, { success: true }));

    await expect(excluirTemplate(entrada)).resolves.toEqual({ ok: true });

    expect(fetchFalso).toHaveBeenCalledTimes(1);
    const { url, init } = chamada(0);
    expect(url).toBe(
      `${graphBaseUrl(VERSAO)}/${WABA}/message_templates?name=promo%C3%A7%C3%A3o%20de%20natal`,
    );
    expect(init.method).toBe("DELETE");
    expect(cabecalhos(init).Authorization).toBe(`Bearer ${TOKEN}`);
    expect(init.body).toBeUndefined();
    // Por nome apaga todos os idiomas; não existe "apagar este id".
    expect([...new URL(url).searchParams.keys()]).toEqual(["name"]);
  });

  it("recusa: `error_user_msg` antes de `message`, e sem corpo `HTTP <status>`", async () => {
    fetchFalso.mockResolvedValueOnce(
      json(400, { error: { message: "técnica", error_user_msg: "Modelo não encontrado." } }),
    );
    await expect(excluirTemplate(entrada)).resolves.toEqual({
      ok: false,
      motivo: "api_error",
      detalhe: "Modelo não encontrado.",
    });

    fetchFalso.mockResolvedValueOnce(semCorpo(404));
    await expect(excluirTemplate(entrada)).resolves.toEqual({
      ok: false,
      motivo: "api_error",
      detalhe: "HTTP 404",
    });
  });

  it("`fetch` que lança não lança", async () => {
    fetchFalso.mockRejectedValueOnce(new Error("tempo esgotado"));
    await expect(excluirTemplate(entrada)).resolves.toEqual({
      ok: false,
      motivo: "api_error",
      detalhe: "tempo esgotado",
    });
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// lib/channels/meta/subir-midia-do-template.ts
// ─────────────────────────────────────────────────────────────────────────────

describe("subirMidiaDoTemplate", () => {
  const BYTES = new Uint8Array(1234).fill(7).buffer;
  const entrada = {
    appId: APP_ID,
    token: TOKEN,
    graphVersion: VERSAO,
    bytes: BYTES,
    tipo: "image/jpeg",
  };

  it("primeira etapa: POST em `/<app>/uploads` com `file_length` real, `file_type` e Bearer", async () => {
    fetchFalso
      .mockResolvedValueOnce(json(200, { id: SESSAO }))
      .mockResolvedValueOnce(json(200, { h: "handle-ficticio" }));

    await expect(subirMidiaDoTemplate(entrada)).resolves.toEqual({
      subiu: true,
      handle: "handle-ficticio",
    });

    const { url, init } = chamada(0);
    const [caminho] = url.split("?");
    expect(caminho).toBe(`${graphBaseUrl(VERSAO)}/${APP_ID}/uploads`);
    const qs = new URL(url).searchParams;
    expect(qs.get("file_length")).toBe("1234");
    expect(qs.get("file_length")).toBe(String(BYTES.byteLength));
    expect(qs.get("file_type")).toBe("image/jpeg");
    expect(init.method).toBe("POST");
    expect(cabecalhos(init).Authorization).toBe(`Bearer ${TOKEN}`);
  });

  it("segunda etapa: host + id da sessão, SEM a versão, com `OAuth`, `file_offset: 0` e os bytes", async () => {
    fetchFalso
      .mockResolvedValueOnce(json(200, { id: SESSAO }))
      .mockResolvedValueOnce(json(200, { h: "handle-ficticio" }));

    await subirMidiaDoTemplate(entrada);

    expect(fetchFalso).toHaveBeenCalledTimes(2);
    const { url, init } = chamada(1);
    // Repetir a versão aqui dá 404 na Meta: o id da sessão já é o caminho todo.
    expect(url).toBe(`${graphHost()}/${SESSAO}`);
    expect(url).not.toContain(`/${VERSAO}/`);
    expect(init.method).toBe("POST");
    // OAuth, e não Bearer: com Bearer a Meta responde um 400 que culpa o arquivo.
    expect(cabecalhos(init).Authorization).toBe(`OAuth ${TOKEN}`);
    expect(cabecalhos(init).file_offset).toBe("0");
    expect(init.body).toBe(BYTES);
  });

  it("sessão aberta sem `id`: motivo `sessao`, e a segunda etapa não sai", async () => {
    fetchFalso.mockResolvedValueOnce(json(200, {}));
    const r = await subirMidiaDoTemplate(entrada);
    expect(r).toMatchObject({ subiu: false, motivo: "sessao" });
    expect(fetchFalso).toHaveBeenCalledTimes(1);
  });

  it("sessão recusada: motivo `sessao`, com o status na frase", async () => {
    fetchFalso.mockResolvedValueOnce(json(400, { error: { message: "x" } }));
    const r = await subirMidiaDoTemplate(entrada);
    expect(r).toMatchObject({ subiu: false, motivo: "sessao" });
    if (!r.subiu) expect(r.detalhe).toContain("400");
    expect(fetchFalso).toHaveBeenCalledTimes(1);
  });

  it("`fetch` que lança na primeira: motivo `sessao`, sem lançar", async () => {
    fetchFalso.mockRejectedValueOnce(new Error("rede caiu"));
    await expect(subirMidiaDoTemplate(entrada)).resolves.toEqual({
      subiu: false,
      motivo: "sessao",
      detalhe: "rede caiu",
    });
  });

  it("upload recusado: motivo `upload`", async () => {
    fetchFalso
      .mockResolvedValueOnce(json(200, { id: SESSAO }))
      .mockResolvedValueOnce(json(400, { error: { message: "x" } }));
    const r = await subirMidiaDoTemplate(entrada);
    expect(r).toMatchObject({ subiu: false, motivo: "upload" });
    if (!r.subiu) expect(r.detalhe).toContain("400");
  });

  it("`fetch` que lança na segunda: motivo `upload`, sem lançar", async () => {
    fetchFalso
      .mockResolvedValueOnce(json(200, { id: SESSAO }))
      .mockRejectedValueOnce(new Error("conexão fechada"));
    await expect(subirMidiaDoTemplate(entrada)).resolves.toEqual({
      subiu: false,
      motivo: "upload",
      detalhe: "conexão fechada",
    });
  });

  it("upload ok sem `h`: motivo `sem_handle`", async () => {
    fetchFalso
      .mockResolvedValueOnce(json(200, { id: SESSAO }))
      .mockResolvedValueOnce(json(200, {}));
    const r = await subirMidiaDoTemplate(entrada);
    expect(r).toMatchObject({ subiu: false, motivo: "sem_handle" });
  });
});

describe("formatoDoTipo", () => {
  it("jpeg e png são IMAGE, mp4 é VIDEO, pdf é DOCUMENT, gif não tem formato", () => {
    expect(formatoDoTipo("image/jpeg")).toBe("IMAGE");
    expect(formatoDoTipo("image/png")).toBe("IMAGE");
    expect(formatoDoTipo("video/mp4")).toBe("VIDEO");
    expect(formatoDoTipo("application/pdf")).toBe("DOCUMENT");
    expect(formatoDoTipo("image/gif")).toBeNull();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// lib/channels/meta/subir-midia-para-envio.ts
// ─────────────────────────────────────────────────────────────────────────────

describe("subirMidiaParaEnvio", () => {
  const BYTES = new Uint8Array([37, 80, 68, 70]).buffer;
  const entrada = {
    phoneNumberId: PHONE,
    token: TOKEN,
    graphVersion: VERSAO,
    bytes: BYTES,
    mimeType: "application/pdf",
    filename: "proposta.pdf",
  };

  it("POST em `/<phone-number-id>/media` com Bearer e o multipart que a Meta exige", async () => {
    fetchFalso.mockResolvedValueOnce(json(200, { id: "midia-ficticia-1" }));

    await expect(subirMidiaParaEnvio(entrada)).resolves.toEqual({
      ok: true,
      mediaId: "midia-ficticia-1",
    });

    expect(fetchFalso).toHaveBeenCalledTimes(1);
    const { url, init } = chamada(0);
    expect(url).toBe(`${graphBaseUrl(VERSAO)}/${PHONE}/media`);
    expect(init.method).toBe("POST");
    // Bearer AQUI, ao contrário da segunda etapa do exemplo.
    expect(cabecalhos(init).Authorization).toBe(`Bearer ${TOKEN}`);
    expect(init.body).toBeInstanceOf(FormData);
    const form = init.body as FormData;
    // Sem ele a Meta recusa sem dizer qual campo falta.
    expect(form.get("messaging_product")).toBe("whatsapp");
    expect(form.get("type")).toBe("application/pdf");
    const arquivo = form.get("file");
    expect(arquivo).toBeInstanceOf(File);
    expect((arquivo as File).name).toBe("proposta.pdf");
    expect((arquivo as File).type).toBe("application/pdf");
    expect((arquivo as File).size).toBe(BYTES.byteLength);
  });

  it("resposta ok sem `id` é erro", async () => {
    fetchFalso.mockResolvedValueOnce(json(200, {}));
    const r = await subirMidiaParaEnvio(entrada);
    expect(r.ok).toBe(false);
  });

  it("a frase da Meta passa", async () => {
    fetchFalso.mockResolvedValueOnce(json(400, { error: { message: "file type not supported" } }));
    await expect(subirMidiaParaEnvio(entrada)).resolves.toEqual({
      ok: false,
      erro: "file type not supported",
    });
  });

  it("`fetch` que lança não lança", async () => {
    fetchFalso.mockRejectedValueOnce(new Error("rede caiu"));
    await expect(subirMidiaParaEnvio(entrada)).resolves.toEqual({ ok: false, erro: "rede caiu" });
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// As duas rotas de subida
// ─────────────────────────────────────────────────────────────────────────────

const CREDS = {
  wabaId: WABA,
  phoneNumberId: PHONE,
  token: TOKEN,
  graphVersion: VERSAO,
  origem: "session" as const,
};

const AUTORIZADO = {
  ok: true as const,
  user: { id: "22222222-2222-4222-8222-222222222222" },
  org: { orgId: ORG, role: "admin" },
};

function arquivo(tamanho: number, tipo: string, nome: string): File {
  return new File([new Uint8Array(tamanho)], nome, { type: tipo });
}

/** O pedido com o arquivo, e o espião que diz se a rota chegou a ler o corpo. */
function pedido(rota: string, file: File): { req: NextRequest; leu: ReturnType<typeof vi.fn> } {
  const form = new FormData();
  form.append("file", file);
  const req = new NextRequest(`http://localhost${rota}`, { method: "POST", body: form });
  const leu = vi.spyOn(req, "formData") as unknown as ReturnType<typeof vi.fn>;
  return { req, leu };
}

interface Corpo {
  data?: Record<string, unknown>;
  error?: { code: string; message: string };
}

function prepararGuardas(): void {
  h.requireSupportWrite.mockReset().mockResolvedValue(null);
  h.requireRole.mockReset().mockResolvedValue(AUTORIZADO);
  h.credenciaisDaOrg.mockReset().mockResolvedValue(CREDS);
  h.moduloLiberado.mockReset().mockResolvedValue(true);
}

describe("POST /api/v1/channels/templates/midia (o EXEMPLO do cabeçalho)", () => {
  const ROTA = "/api/v1/channels/templates/midia";

  beforeEach(() => {
    prepararGuardas();
    vi.stubEnv("META_APP_ID", APP_ID);
  });

  async function chamar(file: File) {
    const { POST } = await import("@/app/api/v1/channels/templates/midia/route");
    const { req, leu } = pedido(ROTA, file);
    const res = await POST(req);
    return { res, corpo: (await res.json()) as Corpo, leu };
  }

  it("o bloqueio do suporte vem primeiro: nem o papel é consultado", async () => {
    h.requireSupportWrite.mockResolvedValueOnce(
      Response.json({ error: { code: "forbidden", message: "suporte só lê" } }, { status: 403 }),
    );
    const { res, leu } = await chamar(arquivo(10, "image/jpeg", "a.jpg"));
    expect(res.status).toBe(403);
    expect(h.requireRole).not.toHaveBeenCalled();
    expect(leu).not.toHaveBeenCalled();
    expect(fetchFalso).not.toHaveBeenCalled();
  });

  it("pede o papel `admin`, e a recusa do papel é a resposta", async () => {
    h.requireRole.mockResolvedValueOnce({
      ok: false,
      response: Response.json({ error: { code: "forbidden", message: "papel" } }, { status: 403 }),
    });
    const { res, leu } = await chamar(arquivo(10, "image/jpeg", "a.jpg"));
    expect(h.requireRole).toHaveBeenCalledWith("admin", expect.anything());
    expect(res.status).toBe(403);
    expect(leu).not.toHaveBeenCalled();
    expect(h.credenciaisDaOrg).not.toHaveBeenCalled();
  });

  it("`META_APP_ID` vazio: 422 com o nome da variável, sem ler o arquivo e sem `fetch`", async () => {
    vi.stubEnv("META_APP_ID", "  ");
    const { res, corpo, leu } = await chamar(arquivo(10, "image/jpeg", "a.jpg"));
    expect(res.status).toBe(422);
    expect(corpo.error?.message).toContain("META_APP_ID");
    expect(leu).not.toHaveBeenCalled();
    expect(fetchFalso).not.toHaveBeenCalled();
  });

  it("mais de 5 MB: 422, sem `fetch`", async () => {
    const { res, corpo } = await chamar(arquivo(5 * 1024 * 1024 + 1, "image/jpeg", "grande.jpg"));
    expect(res.status).toBe(422);
    expect(corpo.error?.message).toContain("5 MB");
    expect(h.credenciaisDaOrg).not.toHaveBeenCalled();
    expect(fetchFalso).not.toHaveBeenCalled();
  });

  it("tipo fora: 422 com a lista do que a Meta aceita", async () => {
    const { res, corpo } = await chamar(arquivo(10, "image/gif", "a.gif"));
    expect(res.status).toBe(422);
    for (const tipo of Object.values(TIPOS_ACEITOS).flat()) {
      expect(corpo.error?.message).toContain(tipo);
    }
    expect(corpo.error?.message).toContain("image/gif");
    expect(fetchFalso).not.toHaveBeenCalled();
  });

  it("sem canal oficial: 400, sem `fetch`", async () => {
    h.credenciaisDaOrg.mockResolvedValueOnce(null);
    const { res } = await chamar(arquivo(10, "image/jpeg", "a.jpg"));
    expect(res.status).toBe(400);
    expect(h.credenciaisDaOrg).toHaveBeenCalledWith(ORG);
    expect(fetchFalso).not.toHaveBeenCalled();
  });

  // D22: o banco que não responde é erro de banco, e não "Nenhum canal oficial conectado.".
  it("a leitura do canal falha: 500 db_error, sem `fetch`", async () => {
    h.credenciaisDaOrg.mockRejectedValueOnce(new Error("não consegui ler o canal oficial da organização: caiu"));
    const { res, corpo } = await chamar(arquivo(10, "image/jpeg", "a.jpg"));
    expect(res.status).toBe(500);
    expect(corpo.error?.code).toBe("db_error");
    expect(fetchFalso).not.toHaveBeenCalled();
  });

  it("a Meta recusa: 502 com o detalhe", async () => {
    fetchFalso.mockResolvedValueOnce(json(400, { error: { message: "x" } }));
    const { res, corpo } = await chamar(arquivo(10, "image/jpeg", "a.jpg"));
    expect(res.status).toBe(502);
    expect(corpo.error?.code).toBe("upstream_error");
    expect(corpo.error?.message).toContain("sessão");
  });

  it("ok: devolve `{ handle, formato }`, com o app da instalação e o tamanho real", async () => {
    fetchFalso
      .mockResolvedValueOnce(json(200, { id: SESSAO }))
      .mockResolvedValueOnce(json(200, { h: "handle-ficticio" }));
    const { res, corpo } = await chamar(arquivo(1234, "video/mp4", "amostra.mp4"));
    expect(res.status).toBe(200);
    expect(corpo.data).toEqual({ handle: "handle-ficticio", formato: "VIDEO" });
    const { url } = chamada(0);
    expect(url.split("?")[0]).toBe(`${graphBaseUrl(VERSAO)}/${APP_ID}/uploads`);
    expect(new URL(url).searchParams.get("file_length")).toBe("1234");
    expect(cabecalhos(chamada(1).init).Authorization).toBe(`OAuth ${TOKEN}`);
  });
});

describe("POST /api/v1/broadcasts/midia (o arquivo que vai NO DISPARO)", () => {
  const ROTA = "/api/v1/broadcasts/midia";

  beforeEach(() => {
    prepararGuardas();
  });

  async function chamar(file: File) {
    const { POST } = await import("@/app/api/v1/broadcasts/midia/route");
    const { req, leu } = pedido(ROTA, file);
    const res = await POST(req);
    return { res, corpo: (await res.json()) as Corpo, leu };
  }

  it("o bloqueio do suporte vem primeiro, e o papel pedido é `admin`", async () => {
    h.requireSupportWrite.mockResolvedValueOnce(
      Response.json({ error: { code: "forbidden", message: "suporte só lê" } }, { status: 403 }),
    );
    const bloqueado = await chamar(arquivo(10, "image/png", "a.png"));
    expect(bloqueado.res.status).toBe(403);
    expect(h.requireRole).not.toHaveBeenCalled();

    await chamar(arquivo(10, "image/png", "a.png"));
    expect(h.requireRole).toHaveBeenCalledWith("admin", expect.anything());
  });

  it("módulo `disparador` desligado: 403 antes de ler o arquivo", async () => {
    h.moduloLiberado.mockResolvedValueOnce(false);
    const { res, leu } = await chamar(arquivo(10, "image/png", "a.png"));
    expect(res.status).toBe(403);
    expect(h.moduloLiberado).toHaveBeenCalledWith(h.clienteDaSessao, ORG, "disparador");
    expect(leu).not.toHaveBeenCalled();
    expect(fetchFalso).not.toHaveBeenCalled();
  });

  it("mais de 16 MB: 422, sem `fetch`", async () => {
    const { res, corpo } = await chamar(
      arquivo(16 * 1024 * 1024 + 1, "application/pdf", "grande.pdf"),
    );
    expect(res.status).toBe(422);
    expect(corpo.error?.message).toContain("16 MB");
    expect(fetchFalso).not.toHaveBeenCalled();
  });

  // D22: o banco que não responde é erro de banco, e não "Nenhum canal oficial conectado.".
  it("a leitura do canal falha: 500 db_error, sem `fetch`", async () => {
    h.credenciaisDaOrg.mockRejectedValueOnce(new Error("não consegui ler o canal oficial da organização: caiu"));
    const { res, corpo } = await chamar(arquivo(10, "application/pdf", "a.pdf"));
    expect(res.status).toBe(500);
    expect(corpo.error?.code).toBe("db_error");
    expect(fetchFalso).not.toHaveBeenCalled();
  });

  it("tipo fora: 422 com a lista", async () => {
    const { res, corpo } = await chamar(arquivo(10, "audio/ogg", "a.ogg"));
    expect(res.status).toBe(422);
    expect(corpo.error?.message).toContain("image/jpeg");
    expect(corpo.error?.message).toContain("application/pdf");
    expect(corpo.error?.message).toContain("audio/ogg");
    expect(fetchFalso).not.toHaveBeenCalled();
  });

  it("a Meta recusa: 502 com a frase dela", async () => {
    fetchFalso.mockResolvedValueOnce(json(400, { error: { message: "file too large" } }));
    const { res, corpo } = await chamar(arquivo(10, "image/png", "a.png"));
    expect(res.status).toBe(502);
    expect(corpo.error).toMatchObject({ code: "upstream_error", message: "file too large" });
  });

  it("PDF volta com o nome do arquivo no valor", async () => {
    fetchFalso.mockResolvedValueOnce(json(200, { id: "midia-ficticia-2" }));
    const { res, corpo } = await chamar(arquivo(10, "application/pdf", "proposta.pdf"));
    expect(res.status).toBe(200);
    expect(corpo.data).toEqual({
      valor: "meta-media:midia-ficticia-2|proposta.pdf",
      media_id: "midia-ficticia-2",
      tipo: "application/pdf",
    });
    expect(chamada(0).url).toBe(`${graphBaseUrl(VERSAO)}/${PHONE}/media`);
  });

  it("imagem volta sem o nome", async () => {
    fetchFalso.mockResolvedValueOnce(json(200, { id: "midia-ficticia-3" }));
    const { res, corpo } = await chamar(arquivo(10, "image/jpeg", "foto.jpg"));
    expect(res.status).toBe(200);
    expect(corpo.data?.valor).toBe("meta-media:midia-ficticia-3");
  });
});

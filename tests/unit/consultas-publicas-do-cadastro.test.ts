// @vitest-environment node
/**
 * FORK MIA (D4, MIA-697) · "PREENCHER PELO CNPJ" E "BUSCAR CEP": as duas rotas
 * sem login do cadastro e do passo do pagamento (`app/api/v1/publico/cnpj` e
 * `app/api/v1/publico/cep`) e as duas funções que elas chamam
 * (`lib/dados-fiscais/consultas.ts`).
 *
 * O que fica travado:
 *  - o TETO por IP (30 em 10 min, o mesmo para as duas), que existe para a rota
 *    não virar consulta de graça: 429 com `Retry-After: 600`, sem ir à BrasilAPI;
 *  - a régua do CNPJ é a do resto do sistema (`normalizeCnpj`): o CNPJ
 *    ALFANUMÉRICO da Receita passa, em MAIÚSCULA e sem máscara; dígito errado e
 *    texto em volta do número são recusados sem chamar ninguém;
 *  - o que SAI é só o que a nota precisa (razão social, nome fantasia e
 *    endereço). A BrasilAPI devolve também o quadro de sócios, o capital, o
 *    e-mail e o telefone: as chaves da resposta são comparadas por inteiro;
 *  - as duas NUNCA lançam: falha de fora vira 502 com "Preencha à mão", nunca 500;
 *  - as respostas 200 levam `Cache-Control: no-store`.
 *
 * Sem rede: o `BrasilApiClient` entra injetado em `consultarCnpjParaANota`, o
 * `fetch` em `consultarCep`, e nas rotas o `fetch` global é dublado. CNPJs de
 * teste são os exemplos de `lib/crm-b2b/normalize.ts`; o resto é fictício.
 */
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { BrasilApiClient, BrasilApiResult } from "@/lib/brasil-api/client";

const h = vi.hoisted(() => ({ limitado: false }));
const authRateLimited = vi.hoisted(() => vi.fn(async (..._args: unknown[]) => h.limitado));
vi.mock("@/lib/auth/rate-limit", () => ({ authRateLimited }));

const { consultarCnpjParaANota, consultarCep } = await import("@/lib/dados-fiscais/consultas");
const rotaCnpj = await import("@/app/api/v1/publico/cnpj/route");
const rotaCep = await import("@/app/api/v1/publico/cep/route");

const CNPJ_NUMERICO = "11.222.333/0001-81";
const CNPJ_ALFANUMERICO = "12.ABC.345/01DE-35";

/** O que a BrasilAPI devolve de verdade para um CNPJ: bem mais do que a nota precisa. */
const RESPOSTA_DA_RECEITA = {
  cnpj: "11222333000181",
  razao_social: "OFICINA MODELO LTDA",
  nome_fantasia: "Oficina Modelo",
  descricao_situacao_cadastral: "ATIVA",
  natureza_juridica: "Sociedade Empresária Limitada",
  porte: "MICRO EMPRESA",
  capital_social: 50000,
  data_inicio_atividade: "2015-03-02",
  cnae_fiscal: 4520001,
  cnae_fiscal_descricao: "Serviços de manutenção e reparação mecânica de veículos automotores",
  cnaes_secundarios: [],
  logradouro: "RUA DAS OFICINAS",
  numero: "100",
  complemento: "SALA 2",
  bairro: "CENTRO",
  municipio: "CIDADE EXEMPLO",
  uf: "mg",
  cep: "30140-071",
  email: "contato@oficinamodelo.example",
  ddd_telefone_1: "3190000000",
  qsa: [{ nome_socio: "SOCIO EXEMPLO", qualificacao_socio: "Sócio-Administrador" }],
};

const RESPOSTA_DO_CEP = {
  cep: "30140071",
  state: "mg",
  city: "Cidade Exemplo",
  neighborhood: "Centro",
  street: "Rua das Oficinas",
  service: "open-cep",
  location: { type: "Point", coordinates: {} },
};

function json(corpo: unknown, status = 200): Response {
  return new Response(JSON.stringify(corpo), { status, headers: { "Content-Type": "application/json" } });
}

function clienteQueResponde(resultado: BrasilApiResult) {
  const lookupCnpj = vi.fn(async (_cnpj: string) => resultado);
  return { cliente: { lookupCnpj } satisfies BrasilApiClient, lookupCnpj };
}

const achou = (dados: Record<string, unknown> = RESPOSTA_DA_RECEITA): BrasilApiResult => ({
  ok: true,
  data: dados as Extract<BrasilApiResult, { ok: true }>["data"],
  raw: dados,
});

const pedido = (caminho: string) => new NextRequest(`http://localhost${caminho}`);
const getCnpj = (cnpj: string) => rotaCnpj.GET(pedido(`/api/v1/publico/cnpj?cnpj=${encodeURIComponent(cnpj)}`));
const getCep = (cep: string) => rotaCep.GET(pedido(`/api/v1/publico/cep?cep=${encodeURIComponent(cep)}`));

let fetchDublado: ReturnType<typeof vi.fn>;

beforeEach(() => {
  h.limitado = false;
  authRateLimited.mockClear();
  fetchDublado = vi.fn(async () => json(RESPOSTA_DA_RECEITA));
  vi.stubGlobal("fetch", fetchDublado);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("o teto por IP, o mesmo nas duas rotas", () => {
  it.each([
    ["cnpj", () => getCnpj(CNPJ_NUMERICO)],
    ["cep", () => getCep("30140-071")],
  ])("%s: com o teto estourado responde 429 com Retry-After: 600 e não vai à BrasilAPI", async (_nome, chamar) => {
    h.limitado = true;
    const res = await chamar();
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("600");
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("rate_limited");
    expect(fetchDublado).not.toHaveBeenCalled();
    expect(authRateLimited).toHaveBeenCalledWith("consulta_fiscal", null, { ip: 30, windowSec: 600 });
  });
});

describe("o CNPJ segue a régua do resto do sistema (normalizeCnpj)", () => {
  it.each([
    ["vazio", ""],
    ["13 dígitos", "11.222.333/0001-8"],
    ["dígito verificador errado", "11.222.333/0001-00"],
    ["texto em volta do número", `CNPJ: ${CNPJ_NUMERICO}`],
  ])("%s: cnpj_invalido sem chamar o cliente", async (_caso, cnpj) => {
    const { cliente, lookupCnpj } = clienteQueResponde(achou());
    expect(await consultarCnpjParaANota(cnpj, cliente)).toEqual({ ok: false, motivo: "cnpj_invalido" });
    expect(lookupCnpj).not.toHaveBeenCalled();
  });

  it.each([
    ["vazio", ""],
    ["13 dígitos", "11.222.333/0001-8"],
    ["dígito verificador errado", "11.222.333/0001-00"],
    ["texto em volta do número", `CNPJ: ${CNPJ_NUMERICO}`],
  ])("rota, %s: 422 cnpj_invalido sem ir à BrasilAPI", async (_caso, cnpj) => {
    const res = await getCnpj(cnpj);
    expect(res.status).toBe(422);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("cnpj_invalido");
    expect(fetchDublado).not.toHaveBeenCalled();
  });

  it("com máscara, passa e chega ao cliente só com as 14 posições", async () => {
    const { cliente, lookupCnpj } = clienteQueResponde(achou());
    const r = await consultarCnpjParaANota(CNPJ_NUMERICO, cliente);
    expect(r.ok).toBe(true);
    expect(lookupCnpj).toHaveBeenCalledWith("11222333000181");
  });

  it("o ALFANUMÉRICO em minúscula passa e chega ao cliente em MAIÚSCULA, sem máscara", async () => {
    const { cliente, lookupCnpj } = clienteQueResponde(achou());
    const r = await consultarCnpjParaANota(CNPJ_ALFANUMERICO.toLowerCase(), cliente);
    expect(r.ok).toBe(true);
    expect(lookupCnpj).toHaveBeenCalledTimes(1);
    expect(lookupCnpj).toHaveBeenCalledWith("12ABC34501DE35");
  });

  it("rota: o alfanumérico vai à BrasilAPI em MAIÚSCULA e responde 200", async () => {
    const res = await getCnpj(CNPJ_ALFANUMERICO.toLowerCase());
    expect(res.status).toBe(200);
    expect(fetchDublado).toHaveBeenCalledTimes(1);
    expect(String(fetchDublado.mock.calls[0]?.[0])).toBe("https://brasilapi.com.br/api/cnpj/v1/12ABC34501DE35");
  });

  it.each([
    ["not_found", "nao_encontrado"],
    ["invalid_cnpj", "cnpj_invalido"],
    ["timeout", "falhou"],
    ["upstream_error", "falhou"],
    ["incomplete", "falhou"],
  ] as const)("o cliente responde %s: motivo %s", async (code, motivo) => {
    const { cliente } = clienteQueResponde({ ok: false, code, message: "dublê" });
    expect(await consultarCnpjParaANota(CNPJ_NUMERICO, cliente)).toEqual({ ok: false, motivo });
  });

  it("rota: a Receita não acha o CNPJ, 404", async () => {
    fetchDublado.mockResolvedValueOnce(json({ message: "não encontrado" }, 404));
    const res = await getCnpj(CNPJ_NUMERICO);
    expect(res.status).toBe(404);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("nao_encontrado");
  });

  it.each([
    ["timeout", () => Promise.reject(Object.assign(new Error("abortado"), { name: "AbortError" }))],
    ["upstream_error", () => Promise.resolve(json({ message: "fora do ar" }, 500))],
    ["falha de rede", () => Promise.reject(new TypeError("fetch failed"))],
  ])("rota, %s: 502 com 'Preencha à mão', nunca 500", async (_caso, responder) => {
    fetchDublado.mockImplementationOnce(responder);
    const res = await getCnpj(CNPJ_NUMERICO);
    expect(res.status).toBe(502);
    const corpo = (await res.json()) as { error: { code: string; message: string } };
    expect(corpo.error.code).toBe("falhou");
    expect(corpo.error.message).toContain("Preencha à mão");
  });
});

describe("o que sai: só o que a nota precisa", () => {
  it("a resposta da rota tem EXATAMENTE as chaves da nota, e o endereço as 7 dele", async () => {
    const res = await getCnpj(CNPJ_NUMERICO);
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    const { data } = (await res.json()) as { data: Record<string, unknown> };
    expect(Object.keys(data).sort()).toEqual(["endereco", "nome_fantasia", "ok", "razao_social"]);
    expect(Object.keys(data.endereco as Record<string, unknown>).sort()).toEqual(
      ["bairro", "cep", "cidade", "complemento", "logradouro", "numero", "uf"],
    );
    expect(data).toEqual({
      ok: true,
      razao_social: "OFICINA MODELO LTDA",
      nome_fantasia: "Oficina Modelo",
      endereco: {
        cep: "30140071",
        logradouro: "RUA DAS OFICINAS",
        numero: "100",
        complemento: "SALA 2",
        bairro: "CENTRO",
        cidade: "CIDADE EXEMPLO",
        uf: "MG",
      },
    });
  });
});

describe("o endereço do CNPJ", () => {
  it("CEP de 7 dígitos vira null, a UF sai maiúscula e campo em branco vira null", async () => {
    const { cliente } = clienteQueResponde(
      achou({ ...RESPOSTA_DA_RECEITA, cep: "3014007", uf: "sp", complemento: "   ", nome_fantasia: "" }),
    );
    const r = await consultarCnpjParaANota(CNPJ_NUMERICO, cliente);
    expect(r).toEqual({
      ok: true,
      razao_social: "OFICINA MODELO LTDA",
      nome_fantasia: null,
      endereco: {
        cep: null,
        logradouro: "RUA DAS OFICINAS",
        numero: "100",
        complemento: null,
        bairro: "CENTRO",
        cidade: "CIDADE EXEMPLO",
        uf: "SP",
      },
    });
  });
});

describe("o CEP", () => {
  it.each([
    ["7 dígitos", "3014007"],
    ["9 dígitos", "301400710"],
  ])("%s: cep_invalido sem fetch", async (_caso, cep) => {
    const buscar = vi.fn(async () => json(RESPOSTA_DO_CEP));
    expect(await consultarCep(cep, buscar)).toEqual({ ok: false, motivo: "cep_invalido" });
    expect(buscar).not.toHaveBeenCalled();
  });

  it.each([
    ["7 dígitos", "3014007"],
    ["9 dígitos", "301400710"],
  ])("rota, %s: 422 sem fetch", async (_caso, cep) => {
    const res = await getCep(cep);
    expect(res.status).toBe(422);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("cep_invalido");
    expect(fetchDublado).not.toHaveBeenCalled();
  });

  it("com máscara, vai a /cep/v2/<8 dígitos> com o User-Agent neutro; número e complemento saem null", async () => {
    const buscar = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => json(RESPOSTA_DO_CEP));
    const r = await consultarCep("30140-071", buscar as unknown as typeof fetch);
    expect(buscar).toHaveBeenCalledTimes(1);
    const [url, init] = buscar.mock.calls[0]!;
    expect(String(url)).toBe("https://brasilapi.com.br/api/cep/v2/30140071");
    expect(new Headers(init?.headers).get("User-Agent")).toBe("self-hosted-crm/1.0");
    expect(r).toEqual({
      ok: true,
      endereco: {
        cep: "30140071",
        logradouro: "Rua das Oficinas",
        numero: null,
        complemento: null,
        bairro: "Centro",
        cidade: "Cidade Exemplo",
        uf: "MG",
      },
    });
  });

  it("rota: 200 com Cache-Control: no-store e só o endereço", async () => {
    fetchDublado.mockResolvedValueOnce(json(RESPOSTA_DO_CEP));
    const res = await getCep("30140-071");
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    const { data } = (await res.json()) as { data: Record<string, unknown> };
    expect(Object.keys(data).sort()).toEqual(["endereco", "ok"]);
  });

  it.each([
    ["404 de fora", () => Promise.resolve(json({ message: "não encontrado" }, 404)), 404, "nao_encontrado"],
    ["500 de fora", () => Promise.resolve(json({ message: "fora do ar" }, 500)), 502, "falhou"],
    ["JSON fora do formato", () => Promise.resolve(json({ street: 42, city: ["x"] })), 502, "falhou"],
    ["fetch que lança (o AbortSignal.timeout)", () => Promise.reject(new DOMException("tempo esgotado", "TimeoutError")), 502, "falhou"],
  ])("rota, %s", async (_caso, responder, status, code) => {
    fetchDublado.mockImplementationOnce(responder);
    const res = await getCep("30140071");
    expect(res.status).toBe(status);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe(code);
  });
});

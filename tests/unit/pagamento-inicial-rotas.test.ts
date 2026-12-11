// @vitest-environment node
/**
 * FORK MIA (.128) · AS ROTAS DO PASSO "PAGAMENTO" (`app/api/v1/cobranca/pagamento-inicial/`)
 * e o "Corrigir" dos dados fiscais (`corrigirDadosFiscais`). Item D2 da dívida técnica.
 *
 * O que a rota decide sozinha e o serviço não vê:
 *   - a guarda de verdade (`acessoDeEscrita`, de `lib/pagamento-inicial/rota.ts`):
 *     só o administrador, a empresa parada passa, e com a cobrança desligada dá 404;
 *   - o corpo (`strictObject`), antes de qualquer escrita;
 *   - no modo teste, o boleto é recusado antes do serviço (422 `sem_boleto`);
 *   - quem não administra lê o passo com `podePagar: false`.
 * E a decisão 10: depois do primeiro pagamento, o CPF ou CNPJ não muda pelo cliente.
 *
 * `requireRole` é de mentira (a sessão); `acessoDeEscrita` é a de verdade. O banco
 * é o `bancoDoPagamento` e o Asaas é o `asaasFalso`: nada sai daqui. Dado fictício.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ctx = vi.hoisted(() => ({
  banco: null as unknown,
  papel: "admin" as string,
  ligada: true,
  auditoria: [] as Array<Record<string, unknown>>,
  papeisPedidos: [] as Array<{ min: string; opts: Record<string, unknown> }>,
}));

vi.mock("@/lib/auth/require-role", async () => {
  const { roleAtLeast } = await import("@/lib/auth/types");
  const { fail } = await import("@/lib/api/wrappers");
  return {
    requireRole: vi.fn(async (min: string, opts: Record<string, unknown> = {}) => {
      ctx.papeisPedidos.push({ min, opts });
      if (!roleAtLeast(ctx.papel, min as never)) {
        return { ok: false, response: fail("forbidden", "Papel insuficiente (requireRole de mentira).", 403, { requestId: String(opts.requestId) }) };
      }
      return {
        ok: true,
        user: { id: "00000000-0000-4000-8000-00000000a664" },
        org: { orgId: "00000000-0000-4000-8000-00000000c664", name: "Academia Alfa", role: ctx.papel, org_status: "suspended" },
      };
    }),
  };
});
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => (ctx.banco as { cliente: unknown }).cliente }));
vi.mock("@/lib/instalacao/modulos", () => ({ moduloLigado: vi.fn(async () => ctx.ligada) }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: async () => null }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async (e: Record<string, unknown>) => void ctx.auditoria.push(e)) }));
vi.mock("@/lib/cobranca/provedores/base-de-teste", () => ({ baseDeTesteDaCobranca: () => null }));
vi.mock("@/lib/cobranca/configuracao", () => ({ chaveDoProvedor: async () => ["$aact", "hmlg", "000000000000000000000000000000"].join("_") }));
vi.mock("@/lib/planos-mia/seguir-o-plano", () => ({ seguirOPlano: vi.fn(async () => []) }));
vi.mock("@/lib/cobranca/emails", () => ({ emailDoAdminDaEmpresa: async () => "financeiro@academia-alfa.exemplo.com.br" }));
vi.mock("@/lib/cobranca/sincronizar", () => ({ sincronizar: vi.fn(async () => ({ tipo: "descartada" })) }));
// O serviço é o de verdade; só ganha espiões para provar quem a rota chamou (e com o quê).
vi.mock("@/lib/pagamento-inicial/servico", async () => {
  const real = await vi.importActual<typeof import("@/lib/pagamento-inicial/servico")>("@/lib/pagamento-inicial/servico");
  return {
    ...real,
    gerarCobranca: vi.fn(real.gerarCobranca),
    escolherPixNoTeste: vi.fn(real.escolherPixNoTeste),
    trocarPlanoAntesDePagar: vi.fn(real.trocarPlanoAntesDePagar),
    corrigirDadosFiscais: vi.fn(real.corrigirDadosFiscais),
    conferirPagamento: vi.fn(real.conferirPagamento),
    lerPassoDoPagamento: vi.fn(real.lerPassoDoPagamento),
  };
});
// O cupom e o setup têm teste próprio (`cupons-no-passo-e-setup.test.ts`): aqui, só se a rota chega a eles.
vi.mock("@/lib/cupons/no-passo", () => ({
  aplicarCupomNoPasso: vi.fn(async () => ({ ok: true, passo: { de_mentira: "cupom" } })),
  tirarCupomNoPasso: vi.fn(async () => ({ ok: true, passo: { de_mentira: "sem_cupom" } })),
  escolherSetupNoPasso: vi.fn(async () => ({ ok: true, passo: { de_mentira: "setup" } })),
}));
vi.mock("@/lib/setup-de-implantacao/servico", async () => {
  const real = await vi.importActual<typeof import("@/lib/setup-de-implantacao/servico")>("@/lib/setup-de-implantacao/servico");
  return { ...real, conferirSetup: vi.fn(async () => undefined) };
});

import { GET as lerPasso } from "@/app/api/v1/cobranca/pagamento-inicial/route";
import { POST as conferir } from "@/app/api/v1/cobranca/pagamento-inicial/conferir/route";
import { DELETE as tirarCupom, POST as aplicarCupom } from "@/app/api/v1/cobranca/pagamento-inicial/cupom/route";
import { POST as dadosFiscais } from "@/app/api/v1/cobranca/pagamento-inicial/dados-fiscais/route";
import { POST as gerar } from "@/app/api/v1/cobranca/pagamento-inicial/gerar/route";
import { POST as plano } from "@/app/api/v1/cobranca/pagamento-inicial/plano/route";
import { POST as setup } from "@/app/api/v1/cobranca/pagamento-inicial/setup/route";
import { aplicarCupomNoPasso, escolherSetupNoPasso, tirarCupomNoPasso } from "@/lib/cupons/no-passo";
import {
  conferirPagamento,
  corrigirDadosFiscais,
  escolherPixNoTeste,
  gerarCobranca,
  trocarPlanoAntesDePagar,
} from "@/lib/pagamento-inicial/servico";
import { conferirSetup } from "@/lib/setup-de-implantacao/servico";
import { asaasFalso } from "@/tests/helpers/asaas-falso";
import { bancoDoPagamento, type EstadoDoPagamento } from "@/tests/helpers/banco-do-pagamento";

const ORG = "00000000-0000-4000-8000-00000000c664";
const USUARIO = "00000000-0000-4000-8000-00000000a664";
const PLANO = "00000000-0000-4000-8000-0000000b0664";
/** CNPJs de teste (dígitos válidos, de nenhuma empresa nossa). */
const CNPJ = "11222333000181";
const OUTRO_CNPJ = "11444777000161";

const espioes = {
  gerarCobranca: vi.mocked(gerarCobranca),
  escolherPixNoTeste: vi.mocked(escolherPixNoTeste),
  trocarPlanoAntesDePagar: vi.mocked(trocarPlanoAntesDePagar),
  corrigirDadosFiscais: vi.mocked(corrigirDadosFiscais),
  conferirPagamento: vi.mocked(conferirPagamento),
  aplicarCupomNoPasso: vi.mocked(aplicarCupomNoPasso),
  tirarCupomNoPasso: vi.mocked(tirarCupomNoPasso),
  escolherSetupNoPasso: vi.mocked(escolherSetupNoPasso),
  conferirSetup: vi.mocked(conferirSetup),
};

type Modo = "entrada_paga" | "teste" | "pago";

function estado(modo: Modo): EstadoDoPagamento {
  return {
    assinatura: {
      organization_id: ORG,
      plano_id: PLANO,
      estado: modo === "pago" ? "ativa" : "trial",
      trial_ate: modo === "teste" ? "2099-11-12T15:00:00Z" : "2026-12-07T14:00:00Z",
      pagamento_inicial_pendente: modo === "entrada_paga",
      provedor: null,
      provedor_cliente_id: null,
      provedor_assinatura_id: null,
      checkout_sessao_id: null,
      proximo_vencimento: modo === "pago" ? "2027-01-07" : null,
    },
    linha:
      modo === "pago"
        ? { organization_id: ORG, modo: "entrada_paga", plano_id: PLANO, situacao: "pago", pagamento_ref: "pay_664", pago_em: "2026-12-06T13:00:00Z", forma_paga: "pix" }
        : null,
    fiscais: {
      organization_id: ORG,
      tipo: "pj",
      documento: CNPJ,
      razao_social: "Academia Alfa Ltda",
      cep: "30130010",
      logradouro: "Rua das Flores",
      numero: "100",
      complemento: null,
      bairro: "Centro",
      cidade: "Belo Horizonte",
      uf: "MG",
      inscricao_municipal: null,
      inscricao_estadual: null,
      telefone: "5531988880000",
      asaas_sincronizado_em: "2026-12-06T12:00:00Z",
      updated_at: "2026-12-06T12:00:00Z",
    },
    planos: [{ id: PLANO, nome: "Profissional", preco_cents: 59700, intervalo: "mes", trial_dias: modo === "teste" ? 14 : 0, max_assentos: 8, max_canais: 2 }],
    org: { id: ORG, onboarded_at: null, status: modo === "teste" ? "active" : "suspended" },
    nota: null,
    config: [],
  };
}

const fetchOriginal = globalThis.fetch;

function montar(modo: Modo, rotas: Parameters<typeof asaasFalso>[0] = {}, ajuste?: (e: EstadoDoPagamento) => void) {
  const e = estado(modo);
  ajuste?.(e);
  const banco = bancoDoPagamento(e);
  ctx.banco = banco;
  const asaas = asaasFalso(rotas);
  globalThis.fetch = asaas.fetch;
  return { banco, asaas, e };
}

function pedido(caminho: string, corpo?: unknown, metodo = "POST"): Request {
  return new Request(`http://localhost/api/v1/cobranca/pagamento-inicial${caminho}`, {
    method: metodo,
    headers: { "content-type": "application/json" },
    ...(corpo === undefined ? {} : { body: typeof corpo === "string" ? corpo : JSON.stringify(corpo) }),
  });
}

/** O que os testes leem da resposta (o envelope `ok`/`fail` de `lib/api/wrappers`). */
interface CorpoDaResposta {
  data: { passo: { modo: string | null; pode_pagar: boolean; fiscais: { razao_social: string; documento: string } | null } };
  error: { code: string; details: { campos: Record<string, string> } };
}

async function json(r: Response): Promise<{ status: number; corpo: CorpoDaResposta }> {
  return { status: r.status, corpo: (await r.json()) as CorpoDaResposta };
}

/** Os dados fiscais como a tela manda (a Academia Alfa, fictícia). */
function fiscaisDaTela(mudar: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    tipo: "pj",
    documento: "11.222.333/0001-81",
    razao_social: "Academia Alfa Ltda",
    cep: "30130-010",
    logradouro: "Rua das Flores",
    numero: "100",
    complemento: "",
    bairro: "Centro",
    cidade: "Belo Horizonte",
    uf: "MG",
    inscricao_municipal: "",
    inscricao_estadual: "",
    telefone: "(31) 98888-0000",
    ...mudar,
  };
}

beforeEach(() => {
  ctx.papel = "admin";
  ctx.ligada = true;
  ctx.auditoria = [];
  ctx.papeisPedidos = [];
  for (const e of Object.values(espioes)) e.mockClear();
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  vi.spyOn(console, "info").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
  globalThis.fetch = fetchOriginal;
});

/** As rotas que ESCREVEM, com um corpo válido e os serviços que cada uma pode chamar. */
const ROTAS_DE_ESCRITA: Array<{ nome: string; chamar: () => Promise<Response>; servicos: Array<keyof typeof espioes> }> = [
  { nome: "gerar", chamar: () => gerar(pedido("/gerar", { forma: "pix" })), servicos: ["gerarCobranca", "escolherPixNoTeste"] },
  { nome: "plano", chamar: () => plano(pedido("/plano", { plano_id: PLANO })), servicos: ["trocarPlanoAntesDePagar"] },
  { nome: "cupom (POST)", chamar: () => aplicarCupom(pedido("/cupom", { codigo: "ALFA10" })), servicos: ["aplicarCupomNoPasso"] },
  { nome: "cupom (DELETE)", chamar: () => tirarCupom(), servicos: ["tirarCupomNoPasso"] },
  { nome: "setup", chamar: () => setup(pedido("/setup", { acao: "pedir" })), servicos: ["escolherSetupNoPasso", "conferirSetup"] },
  { nome: "dados-fiscais", chamar: () => dadosFiscais(pedido("/dados-fiscais", fiscaisDaTela())), servicos: ["corrigirDadosFiscais"] },
];

describe("a guarda das rotas que escrevem (acessoDeEscrita de verdade)", () => {
  for (const rota of ROTAS_DE_ESCRITA) {
    it(`${rota.nome}: pede admin com a empresa parada liberada, e o administrador passa`, async () => {
      montar("entrada_paga");
      await rota.chamar();
      expect(ctx.papeisPedidos).toHaveLength(1);
      expect(ctx.papeisPedidos[0]).toMatchObject({ min: "admin", opts: { permiteOrgSuspensa: true, resource: "mia_pagamento_inicial" } });
      expect(rota.servicos.some((s) => espioes[s].mock.calls.length > 0)).toBe(true);
    });

    it(`${rota.nome}: papel abaixo de admin leva a recusa do requireRole, e o serviço não é chamado`, async () => {
      for (const papel of ["manager", "agent", "viewer"]) {
        ctx.papel = papel;
        const { banco, asaas } = montar("entrada_paga");
        const r = await json(await rota.chamar());
        expect(r.status, papel).toBe(403);
        expect(r.corpo.error.code).toBe("forbidden");
        for (const s of rota.servicos) expect(espioes[s], `${s} com ${papel}`).not.toHaveBeenCalled();
        expect(banco.escritas).toEqual([]);
        expect(asaas.chamadas).toEqual([]);
      }
    });

    it(`${rota.nome}: cobrança desligada dá 404, e o serviço não é chamado`, async () => {
      ctx.ligada = false;
      const { banco, asaas } = montar("entrada_paga");
      const r = await json(await rota.chamar());
      expect(r.status).toBe(404);
      expect(r.corpo.error.code).toBe("not_found");
      for (const s of rota.servicos) expect(espioes[s]).not.toHaveBeenCalled();
      expect(banco.escritas).toEqual([]);
      expect(asaas.chamadas).toEqual([]);
    });
  }
});

describe("o corpo, antes de qualquer escrita", () => {
  const CAMPO_A_MAIS: Array<{ nome: string; chamar: () => Promise<Response>; servicos: Array<keyof typeof espioes> }> = [
    { nome: "gerar", chamar: () => gerar(pedido("/gerar", { forma: "pix", organization_id: ORG })), servicos: ["gerarCobranca", "escolherPixNoTeste"] },
    { nome: "plano", chamar: () => plano(pedido("/plano", { plano_id: PLANO, organization_id: ORG })), servicos: ["trocarPlanoAntesDePagar"] },
    { nome: "cupom", chamar: () => aplicarCupom(pedido("/cupom", { codigo: "ALFA10", organization_id: ORG })), servicos: ["aplicarCupomNoPasso"] },
    { nome: "setup", chamar: () => setup(pedido("/setup", { acao: "pedir", organization_id: ORG })), servicos: ["escolherSetupNoPasso", "conferirSetup"] },
  ];
  for (const rota of CAMPO_A_MAIS) {
    it(`${rota.nome}: campo a mais (strictObject) dá 400, e o serviço não é chamado`, async () => {
      const { banco } = montar("entrada_paga");
      const r = await json(await rota.chamar());
      expect(r.status).toBe(400);
      expect(r.corpo.error.code).toBe("validation_failed");
      for (const s of rota.servicos) expect(espioes[s]).not.toHaveBeenCalled();
      expect(banco.escritas).toEqual([]);
    });
  }

  it("dados-fiscais: corpo que não é objeto (número, null, texto que não é JSON) dá 400, e o serviço não é chamado", async () => {
    for (const corpo of ["123", "null", "{tipo: pj"]) {
      const { banco } = montar("entrada_paga");
      const r = await json(await dadosFiscais(pedido("/dados-fiscais", corpo)));
      expect(r.status, corpo).toBe(400);
      expect(r.corpo.error.code).toBe("validation_failed");
      expect(espioes.corrigirDadosFiscais).not.toHaveBeenCalled();
      expect(banco.escritas).toEqual([]);
    }
  });
});

describe("gerar: a rota decide pelo modo do passo", () => {
  it("modo teste: boleto dá 422 `sem_boleto`, e nada vai ao serviço nem ao Asaas", async () => {
    const { banco, asaas } = montar("teste");
    const r = await json(await gerar(pedido("/gerar", { forma: "boleto" })));
    expect(r.status).toBe(422);
    expect(r.corpo.error.code).toBe("sem_boleto");
    expect(espioes.gerarCobranca).not.toHaveBeenCalled();
    expect(espioes.escolherPixNoTeste).not.toHaveBeenCalled();
    expect(asaas.chamadas).toEqual([]);
    expect(banco.escritas).toEqual([]);
  });

  it("modo teste: Pix chama `escolherPixNoTeste` (nada cobrado hoje, nada ao Asaas)", async () => {
    const { asaas, e } = montar("teste");
    const r = await json(await gerar(pedido("/gerar", { forma: "pix" })));
    expect(r.status).toBe(200);
    expect(espioes.escolherPixNoTeste).toHaveBeenCalledTimes(1);
    expect(espioes.escolherPixNoTeste.mock.calls[0]![1]).toMatchObject({ orgId: ORG, userId: USUARIO });
    expect(espioes.gerarCobranca).not.toHaveBeenCalled();
    expect(asaas.chamadas).toEqual([]);
    expect(e.linha).toMatchObject({ modo: "teste", situacao: "escolhida", forma: "pix" });
    expect(r.corpo.data.passo.modo).toBe("teste");
  });

  for (const forma of ["pix", "boleto"] as const) {
    it(`entrada paga: a forma (${forma}) chega a \`gerarCobranca\`, com a empresa da sessão`, async () => {
      montar("entrada_paga");
      espioes.gerarCobranca.mockResolvedValueOnce({ ok: false, status: 502, code: "provedor_indisponivel", message: "de mentira" });
      const r = await json(await gerar(pedido("/gerar", { forma })));
      expect(espioes.gerarCobranca).toHaveBeenCalledTimes(1);
      expect(espioes.gerarCobranca.mock.calls[0]![1]).toMatchObject({ orgId: ORG, userId: USUARIO, forma });
      expect(espioes.escolherPixNoTeste).not.toHaveBeenCalled();
      // A recusa do serviço sai como está (`responder`).
      expect(r.status).toBe(502);
      expect(r.corpo.error.code).toBe("provedor_indisponivel");
    });
  }
});

describe("conferir e ler: quem não administra só lê", () => {
  it("conferir: `viewer` passa com `podePagar: false`", async () => {
    ctx.papel = "viewer";
    montar("entrada_paga");
    const r = await json(await conferir());
    expect(r.status).toBe(200);
    expect(ctx.papeisPedidos[0]).toMatchObject({ min: "viewer", opts: { permiteOrgSuspensa: true } });
    expect(espioes.conferirPagamento).toHaveBeenCalledWith(expect.anything(), ORG, { podePagar: false });
    expect(r.corpo.data.passo.pode_pagar).toBe(false);
    expect(r.corpo.data.passo.fiscais).toBeNull();
  });

  it("conferir: `admin` passa com `podePagar: true`", async () => {
    montar("entrada_paga");
    const r = await json(await conferir());
    expect(r.status).toBe(200);
    expect(espioes.conferirPagamento).toHaveBeenCalledWith(expect.anything(), ORG, { podePagar: true });
    expect(r.corpo.data.passo.pode_pagar).toBe(true);
    expect(r.corpo.data.passo.fiscais?.razao_social).toBe("Academia Alfa Ltda");
  });

  it("conferir: com a cobrança desligada dá 404, e nada é conferido", async () => {
    ctx.ligada = false;
    const { asaas } = montar("entrada_paga");
    const r = await json(await conferir());
    expect(r.status).toBe(404);
    expect(espioes.conferirPagamento).not.toHaveBeenCalled();
    expect(asaas.chamadas).toEqual([]);
  });

  it("ler (GET): `viewer` lê sem os dados fiscais, `admin` com eles; desligada dá 404", async () => {
    ctx.papel = "viewer";
    montar("entrada_paga");
    const v = await json(await lerPasso());
    expect(v.status).toBe(200);
    expect(v.corpo.data.passo).toMatchObject({ pode_pagar: false, fiscais: null, modo: "entrada_paga" });

    ctx.papel = "admin";
    montar("entrada_paga");
    const a = await json(await lerPasso());
    expect(a.corpo.data.passo.pode_pagar).toBe(true);
    expect(a.corpo.data.passo.fiscais?.razao_social).toBe("Academia Alfa Ltda");

    ctx.ligada = false;
    montar("entrada_paga");
    expect((await lerPasso()).status).toBe(404);
  });
});

describe("setup: a ação certa chega ao serviço", () => {
  it("`conferir` relê no Asaas e devolve o passo, sem pedir nem desistir", async () => {
    montar("entrada_paga");
    const r = await json(await setup(pedido("/setup", { acao: "conferir" })));
    expect(r.status).toBe(200);
    expect(espioes.conferirSetup).toHaveBeenCalledWith(expect.anything(), ORG);
    expect(espioes.escolherSetupNoPasso).not.toHaveBeenCalled();
    expect(r.corpo.data.passo).toMatchObject({ modo: "entrada_paga", pode_pagar: true });
  });

  it("`pedir` chega com `quero: true` e `desistir` com `quero: false`", async () => {
    montar("entrada_paga");
    expect((await setup(pedido("/setup", { acao: "pedir" }))).status).toBe(200);
    expect((await setup(pedido("/setup", { acao: "desistir" }))).status).toBe(200);
    expect(espioes.escolherSetupNoPasso.mock.calls.map((c) => c[1])).toEqual([
      expect.objectContaining({ orgId: ORG, userId: USUARIO, quero: true }),
      expect.objectContaining({ orgId: ORG, userId: USUARIO, quero: false }),
    ]);
    expect(espioes.conferirSetup).not.toHaveBeenCalled();
  });
});

describe("dados fiscais (corrigirDadosFiscais, pela rota)", () => {
  const escritasFiscais = (b: ReturnType<typeof bancoDoPagamento>) => b.escritas.filter((w) => w.tabela === "mia_dados_fiscais");

  it("documento inválido dá 422 com `campos`, e nada é gravado", async () => {
    const { banco } = montar("entrada_paga");
    const r = await json(await dadosFiscais(pedido("/dados-fiscais", fiscaisDaTela({ documento: "11.222.333/0001-82" }))));
    expect(r.status).toBe(422);
    expect(r.corpo.error.code).toBe("validation_failed");
    expect(r.corpo.error.details.campos).toMatchObject({ documento: "invalido" });
    expect(escritasFiscais(banco)).toEqual([]);
    expect(ctx.auditoria).toEqual([]);
  });

  it("sem o WhatsApp dá 422 com `campos.telefone`, e nada é gravado", async () => {
    const { banco } = montar("entrada_paga");
    const r = await json(await dadosFiscais(pedido("/dados-fiscais", fiscaisDaTela({ telefone: "" }))));
    expect(r.status).toBe(422);
    expect(r.corpo.error.details.campos).toMatchObject({ telefone: "obrigatorio" });
    expect(escritasFiscais(banco)).toEqual([]);
  });

  it("antes do primeiro pagamento, trocar o CNPJ grava", async () => {
    const { e } = montar("entrada_paga");
    const r = await json(await dadosFiscais(pedido("/dados-fiscais", fiscaisDaTela({ documento: "11.444.777/0001-61" }))));
    expect(r.status).toBe(200);
    expect(e.fiscais).toMatchObject({ documento: OUTRO_CNPJ, asaas_sincronizado_em: null, updated_by: USUARIO });
    expect(r.corpo.data.passo.fiscais?.documento).toBe("11.444.777/0001-61");
    expect(ctx.auditoria.map((a) => a.metadata)).toEqual([{ onde: "passo_do_pagamento", tipo: "pj", mudou_documento: true }]);
  });

  it("⭐ depois do primeiro pagamento, trocar o CNPJ dá 409 `documento_nao_muda`, e nada é gravado (decisão 10)", async () => {
    const { banco, asaas, e } = montar("pago", {}, (s) => {
      s.assinatura = { ...s.assinatura!, provedor_cliente_id: "cus_664" };
    });
    const antes = structuredClone(e.fiscais);
    const r = await json(await dadosFiscais(pedido("/dados-fiscais", fiscaisDaTela({ documento: "11.444.777/0001-61" }))));
    expect(r.status).toBe(409);
    expect(r.corpo.error.code).toBe("documento_nao_muda");
    expect(escritasFiscais(banco)).toEqual([]);
    expect(e.fiscais).toEqual(antes);
    expect(ctx.auditoria).toEqual([]);
    expect(asaas.chamadas).toEqual([]);
  });

  it("depois do primeiro pagamento, corrigir o resto com o mesmo CNPJ grava", async () => {
    const { e } = montar("pago");
    const r = await json(await dadosFiscais(pedido("/dados-fiscais", fiscaisDaTela({ razao_social: "Academia Alfa Esportes Ltda", numero: "200" }))));
    expect(r.status).toBe(200);
    expect(e.fiscais).toMatchObject({ documento: CNPJ, razao_social: "Academia Alfa Esportes Ltda", numero: "200" });
    expect(ctx.auditoria.map((a) => a.metadata)).toEqual([{ onde: "passo_do_pagamento", tipo: "pj", mudou_documento: false }]);
  });

  it("empresa sem o passo dá 409 `sem_passo`, e nada é gravado", async () => {
    const { banco } = montar("entrada_paga", {}, (s) => {
      s.assinatura = null;
    });
    const r = await json(await dadosFiscais(pedido("/dados-fiscais", fiscaisDaTela())));
    expect(r.status).toBe(409);
    expect(r.corpo.error.code).toBe("sem_passo");
    expect(escritasFiscais(banco)).toEqual([]);
  });

  it("com cliente no Asaas, os dados vão a `garantirClienteFiscal` e a versão fica marcada", async () => {
    const { asaas, e } = montar("entrada_paga", { "PUT /customers/cus_664": { corpo: { id: "cus_664" } } }, (s) => {
      s.assinatura = { ...s.assinatura!, provedor_cliente_id: "cus_664" };
    });
    const r = await json(await dadosFiscais(pedido("/dados-fiscais", fiscaisDaTela({ documento: "11.444.777/0001-61" }))));
    expect(r.status).toBe(200);
    expect(asaas.chamadas.map((c) => `${c.metodo} ${c.caminho}`)).toEqual(["PUT /customers/cus_664"]);
    expect(JSON.parse(asaas.chamadas[0]!.corpo)).toMatchObject({ cpfCnpj: OUTRO_CNPJ, name: "Academia Alfa Ltda", notificationDisabled: true });
    expect(e.fiscais?.asaas_sincronizado_em).not.toBeNull();
  });

  it("com o Asaas fora, a resposta é 200 e `asaas_sincronizado_em` continua nulo (a rodada leva depois)", async () => {
    const { asaas, e } = montar("entrada_paga", { "PUT /customers/cus_664": { status: 503, corpo: { errors: [{ code: "indisponivel" }] } } }, (s) => {
      s.assinatura = { ...s.assinatura!, provedor_cliente_id: "cus_664" };
    });
    const r = await json(await dadosFiscais(pedido("/dados-fiscais", fiscaisDaTela({ razao_social: "Academia Alfa Esportes Ltda" }))));
    expect(r.status).toBe(200);
    expect(asaas.chamadas.length).toBeGreaterThan(0);
    expect(e.fiscais).toMatchObject({ razao_social: "Academia Alfa Esportes Ltda", asaas_sincronizado_em: null });
  });

  it("a auditoria `dados_fiscais.gravados` nunca leva o documento, só o tipo e se ele mudou", async () => {
    montar("entrada_paga");
    await dadosFiscais(pedido("/dados-fiscais", fiscaisDaTela({ documento: "11.444.777/0001-61" })));
    expect(ctx.auditoria).toHaveLength(1);
    const a = ctx.auditoria[0]!;
    expect(a).toMatchObject({ action: "dados_fiscais.gravados", organizationId: ORG, actorUserId: USUARIO, resourceId: ORG });
    expect(Object.keys(a.metadata as object).sort()).toEqual(["mudou_documento", "onde", "tipo"]);
    const texto = JSON.stringify(a);
    for (const doc of [CNPJ, OUTRO_CNPJ, "11.444.777/0001-61", "11.222.333/0001-81"]) expect(texto).not.toContain(doc);
  });
});

/**
 * FORK MIA (MIA-733) — a CARTEIRA DO CLIENTE pela rota.
 *
 *   GET  /api/v1/carteira                         saldo, extrato, preço por mensagem e por
 *                                                 e-mail, crédito acabando (gestor+)
 *   GET  /api/v1/carteira/compras                 pacotes, se pode comprar e as compras (gestor+)
 *   POST /api/v1/carteira/compras                 gera o Pix de um pacote (admin)
 *   POST /api/v1/carteira/compras/[id]/conferir   o "Já paguei" (gestor+)
 *
 * A conta do saldo (`lib/carteira/saldo.ts`, `ler-saldo.ts`) e a compra pelo
 * Asaas (`lib/carteira/compra-pelo-asaas.ts`) já têm teste na lib. Aqui elas são
 * dublês, e o teste prova só o que a PORTA segura:
 *
 *  - papel e módulo: sem papel, recusa como veio; sem Broadcast e sem e-mail
 *    marketing, 403, e nenhuma leitura da carteira acontece;
 *  - modo suporte não escreve: as duas escritas chamam `requireSupportWrite`
 *    ANTES de tudo, e a recusa dele volta sem tocar no Asaas;
 *  - corpo inválido no POST da compra volta 400 pelo zod;
 *  - sem preço combinado, vale o do plano (aqui `precoPorMensagemDaEmpresa` e
 *    `precoPorEmailDaEmpresa` rodam de verdade sobre um banco dublê);
 *  - o "Já paguei" filtra a compra pela empresa da SESSÃO: a compra de outra
 *    empresa dá 404 e nunca chega a `conferirCompra`.
 *
 * Sem rede e sem banco. Ids e valores inventados.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { bancoLivre, filtroLivre, type CadeiaLivre, type RespostaLivre } from "@/tests/helpers/banco-livre";

const mocks = vi.hoisted(() => ({
  requireRole: vi.fn(),
  requireSupportWrite: vi.fn(),
  createClient: vi.fn(),
  createAdminClient: vi.fn(),
  moduloLiberado: vi.fn(),
  moduloLigado: vi.fn(),
  lerSaldoDaCarteira: vi.fn(),
  lerPacotesAtivos: vi.fn(),
  podeComprarCreditos: vi.fn(),
  lerComprasDaEmpresa: vi.fn(),
  iniciarCompraDeCreditos: vi.fn(),
  conferirCompra: vi.fn(),
}));

vi.mock("@/lib/auth/require-role", () => ({ requireRole: mocks.requireRole }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: mocks.requireSupportWrite }));
vi.mock("@/lib/supabase/server", () => ({ createClient: mocks.createClient }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: mocks.createAdminClient }));
vi.mock("@/lib/modulos/liberacao", () => ({ moduloLiberado: mocks.moduloLiberado }));
vi.mock("@/lib/instalacao/modulos", () => ({ moduloLigado: mocks.moduloLigado }));
vi.mock("@/lib/carteira/ler-saldo", () => ({ lerSaldoDaCarteira: mocks.lerSaldoDaCarteira }));
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() } }));
vi.mock("@/lib/carteira/compra-pelo-asaas", async () => {
  const { FRASE_SEM_COMPRA } = await import("@/lib/carteira/frases-da-compra");
  return {
    FRASE_SEM_COMPRA,
    lerPacotesAtivos: mocks.lerPacotesAtivos,
    podeComprarCreditos: mocks.podeComprarCreditos,
    lerComprasDaEmpresa: mocks.lerComprasDaEmpresa,
    iniciarCompraDeCreditos: mocks.iniciarCompraDeCreditos,
    conferirCompra: mocks.conferirCompra,
  };
});

import { GET as lerCarteira } from "@/app/api/v1/carteira/route";
import { GET as lerCompras, POST as comprar } from "@/app/api/v1/carteira/compras/route";
import { POST as conferir } from "@/app/api/v1/carteira/compras/[id]/conferir/route";
import { FRASE_SEM_COMPRA } from "@/lib/carteira/frases-da-compra";
import { PRECO_PADRAO_POR_EMAIL_CENTS } from "@/lib/email-marketing/regras";

// ── dados fictícios ──────────────────────────────────────────────────────────

const ORG = "a1a1a1a1-0000-4000-8000-000000000001";
const OUTRA_ORG = "b2b2b2b2-0000-4000-8000-000000000002";
const USUARIO = "c3c3c3c3-0000-4000-8000-000000000003";
const COMPRA = "d4d4d4d4-0000-4000-8000-000000000004";
const PLANO = "e5e5e5e5-0000-4000-8000-000000000005";

const SALDO = {
  saldo_cents: 5_000,
  creditado_cents: 8_000,
  debitado_cents: 3_500,
  estornado_cents: 500,
  truncado: false,
  erro: null as string | null,
};

const LANCAMENTO = {
  id: "f6f6f6f6-0000-4000-8000-000000000006",
  tipo: "credito",
  amount_cents: "8000",
  currency: "BRL",
  occurred_at: "2026-12-01T10:00:00.000Z",
  ref_kind: null,
  ref_id: null,
  note: "Recarga de teste",
};

const COMPRA_FICTICIA = {
  id: COMPRA,
  valor_cents: 5_000,
  status: "aguardando" as const,
  link: "https://pagamento.exemplo.test/pix/1",
  pix_copia_e_cola: "00020126-exemplo",
  modo: "teste" as const,
  criada_em: "2026-12-01T10:00:00.000Z",
  paga_em: null,
};

// ── sessão, módulo e bancos dublês ───────────────────────────────────────────

function entrar(orgId = ORG, role = "admin") {
  mocks.requireRole.mockResolvedValue({ ok: true, user: { id: USUARIO }, org: { orgId, role } });
}

function recusarPapel(): Response {
  const recusa = new Response(JSON.stringify({ error: { code: "forbidden_tenant" } }), { status: 403 });
  mocks.requireRole.mockResolvedValue({ ok: false, response: recusa });
  return recusa;
}

function recusarSuporte(): Response {
  const recusa = new Response(
    JSON.stringify({ error: { code: "forbidden", message: "Este acompanhamento permite somente leitura." } }),
    { status: 403 },
  );
  mocks.requireSupportWrite.mockResolvedValue(recusa);
  return recusa;
}

/** Quais módulos a empresa contratou. */
function modulos(m: { disparador?: boolean; email_marketing?: boolean }) {
  mocks.moduloLiberado.mockImplementation(async (_db: unknown, _org: string, chave: string) =>
    chave === "disparador" ? Boolean(m.disparador) : chave === "email_marketing" ? Boolean(m.email_marketing) : false,
  );
}

/** O preço combinado com a empresa (`tenant_broadcast_pricing`); `null` = ninguém combinou. */
let precoCombinado: Record<string, number | null> | null = null;
/** O preço do plano da assinatura (`mia_plano_modulos`); `null` = sem assinatura. */
let precoDoPlano: Record<string, number | null> | null = null;
/** As compras que o banco tem, cada uma com a sua empresa. */
let comprasNoBanco: Array<{ id: string; organization_id: string }> = [];

function sessao() {
  return bancoLivre((c: CadeiaLivre): RespostaLivre => {
    if (c.tabela === "tenant_wallet_ledger") return { data: [LANCAMENTO] };
    if (c.tabela === "tenant_broadcast_pricing") return { data: precoCombinado };
    return {};
  });
}

function admin() {
  return bancoLivre((c: CadeiaLivre): RespostaLivre => {
    if (c.tabela === "cobranca_assinaturas") return { data: precoDoPlano ? { plano_id: PLANO } : null };
    if (c.tabela === "mia_plano_modulos") return { data: precoDoPlano };
    if (c.tabela === "mia_compras_de_creditos") {
      const id = filtroLivre(c, "eq", "id");
      const org = filtroLivre(c, "eq", "organization_id");
      // O dublê só filtra pelo que a rota pediu: sem o filtro da empresa, devolve a de qualquer uma.
      const achada = comprasNoBanco.find((x) => x.id === id && (org === undefined || x.organization_id === org));
      return { data: achada ? { id: achada.id } : null };
    }
    return {};
  });
}

let bancoDaSessao = sessao();
let bancoAdmin = admin();

interface Corpo {
  data?: Record<string, unknown>;
  error?: { code: string; message: string };
}

async function corpoDe(r: Response): Promise<Corpo> {
  return (await r.json()) as Corpo;
}

const pedido = (caminho: string, corpo?: unknown) =>
  new NextRequest(`http://localhost${caminho}`, {
    method: corpo === undefined ? "GET" : "POST",
    ...(corpo === undefined ? {} : { body: typeof corpo === "string" ? corpo : JSON.stringify(corpo) }),
  });

const comId = (id: string) => ({ params: Promise.resolve({ id }) });

beforeEach(() => {
  vi.clearAllMocks();
  precoCombinado = null;
  precoDoPlano = null;
  comprasNoBanco = [{ id: COMPRA, organization_id: ORG }];
  bancoDaSessao = sessao();
  bancoAdmin = admin();
  mocks.createClient.mockImplementation(async () => bancoDaSessao.cliente);
  mocks.createAdminClient.mockImplementation(() => bancoAdmin.cliente);
  mocks.requireSupportWrite.mockResolvedValue(null);
  mocks.moduloLigado.mockResolvedValue(true);
  mocks.lerSaldoDaCarteira.mockResolvedValue(SALDO);
  modulos({ disparador: true });
  entrar();
});

// ── GET /carteira ────────────────────────────────────────────────────────────

describe("GET /api/v1/carteira", () => {
  it("pede `manager` em carteira, e a recusa volta como está sem ler nada", async () => {
    const recusa = recusarPapel();
    const r = await lerCarteira(pedido("/api/v1/carteira"));
    expect(r).toBe(recusa);
    expect(mocks.requireRole).toHaveBeenCalledWith("manager", expect.objectContaining({ resource: "carteira" }));
    expect(mocks.moduloLiberado).not.toHaveBeenCalled();
    expect(mocks.lerSaldoDaCarteira).not.toHaveBeenCalled();
  });

  it("sem Broadcast e sem e-mail marketing: 403 e o saldo nem é lido", async () => {
    modulos({});
    const r = await lerCarteira(pedido("/api/v1/carteira"));
    expect(r.status).toBe(403);
    expect((await corpoDe(r)).error?.code).toBe("forbidden");
    expect(mocks.lerSaldoDaCarteira).not.toHaveBeenCalled();
    expect(bancoDaSessao.cadeias).toHaveLength(0);
  });

  it("só com e-mail marketing a carteira abre", async () => {
    modulos({ email_marketing: true });
    const r = await lerCarteira(pedido("/api/v1/carteira"));
    expect(r.status).toBe(200);
    expect((await corpoDe(r)).data).toMatchObject({ email_marketing: true, disparador: false });
  });

  it("ok: saldo da lib, extrato da empresa da sessão e o preço combinado", async () => {
    precoCombinado = { preco_por_mensagem_cents: 10, alerta_saldo_cents: 1_000, preco_por_email_cents: 3 };
    const r = await lerCarteira(pedido("/api/v1/carteira"));
    expect(r.status).toBe(200);
    const d = (await corpoDe(r)).data!;
    expect(d).toMatchObject({
      saldo_cents: 5_000,
      creditado_cents: 8_000,
      debitado_cents: 3_500,
      estornado_cents: 500,
      preco_por_mensagem_cents: 10,
      mensagens_que_cabem: 500,
      preco_por_email_cents: 3,
      credito_acabando: false,
      alerta_saldo_cents: 1_000,
      extrato_truncado: false,
      saldo_truncado: false,
    });
    expect(d.extrato).toEqual([{ ...LANCAMENTO, amount_cents: 8_000 }]);
    // A empresa vem da sessão, em cada leitura.
    expect(mocks.lerSaldoDaCarteira).toHaveBeenCalledWith(bancoDaSessao.cliente, ORG);
    for (const c of bancoDaSessao.cadeias) expect(filtroLivre(c, "eq", "organization_id")).toBe(ORG);
  });

  it("sem preço combinado, vale o preço do PLANO (mensagem e e-mail)", async () => {
    precoCombinado = null;
    precoDoPlano = { preco_por_mensagem_cents: 25, preco_por_email_cents: 4 };
    const r = await lerCarteira(pedido("/api/v1/carteira"));
    expect(r.status).toBe(200);
    expect((await corpoDe(r)).data).toMatchObject({
      preco_por_mensagem_cents: 25,
      mensagens_que_cabem: 200,
      preco_por_email_cents: 4,
    });
    const assinatura = bancoAdmin.cadeias.find((c) => c.tabela === "cobranca_assinaturas");
    expect(assinatura && filtroLivre(assinatura, "eq", "organization_id")).toBe(ORG);
  });

  it("linha combinada com os preços nulos também cai no plano", async () => {
    precoCombinado = { preco_por_mensagem_cents: null, alerta_saldo_cents: null, preco_por_email_cents: null };
    precoDoPlano = { preco_por_mensagem_cents: 25, preco_por_email_cents: 4 };
    const d = (await corpoDe(await lerCarteira(pedido("/api/v1/carteira")))).data!;
    expect(d).toMatchObject({ preco_por_mensagem_cents: 25, preco_por_email_cents: 4, alerta_saldo_cents: null });
  });

  it("o combinado vence o plano", async () => {
    precoCombinado = { preco_por_mensagem_cents: 10, alerta_saldo_cents: null, preco_por_email_cents: 3 };
    precoDoPlano = { preco_por_mensagem_cents: 25, preco_por_email_cents: 4 };
    const d = (await corpoDe(await lerCarteira(pedido("/api/v1/carteira")))).data!;
    expect(d).toMatchObject({ preco_por_mensagem_cents: 10, preco_por_email_cents: 3 });
  });

  it("sem combinado e sem plano: mensagem sem preço (null) e e-mail no padrão", async () => {
    const d = (await corpoDe(await lerCarteira(pedido("/api/v1/carteira")))).data!;
    expect(d.preco_por_mensagem_cents).toBeNull();
    expect(d.preco_por_email_cents).toBe(PRECO_PADRAO_POR_EMAIL_CENTS);
  });

  it("saldo abaixo do alerta: crédito acabando", async () => {
    precoCombinado = { preco_por_mensagem_cents: 10, alerta_saldo_cents: 6_000, preco_por_email_cents: 3 };
    const d = (await corpoDe(await lerCarteira(pedido("/api/v1/carteira")))).data!;
    expect(d.credito_acabando).toBe(true);
  });

  it("saldo que não se leu é 500, nunca saldo zero", async () => {
    mocks.lerSaldoDaCarteira.mockResolvedValue({ ...SALDO, saldo_cents: 0, erro: "conexão caiu" });
    const r = await lerCarteira(pedido("/api/v1/carteira"));
    expect(r.status).toBe(500);
    expect((await corpoDe(r)).error?.code).toBe("query_failed");
  });
});

// ── GET /carteira/compras ────────────────────────────────────────────────────

describe("GET /api/v1/carteira/compras", () => {
  beforeEach(() => {
    mocks.lerPacotesAtivos.mockResolvedValue([
      { id: "p1", valor_cents: 5_000, ordem: 1 },
      { id: "p2", valor_cents: 10_000, ordem: 2 },
    ]);
    mocks.podeComprarCreditos.mockResolvedValue({ pode: true, clienteRef: "cus_ficticio" });
    mocks.lerComprasDaEmpresa.mockResolvedValue([COMPRA_FICTICIA]);
  });

  it("pede `manager` em carteira, e a recusa volta como está", async () => {
    const recusa = recusarPapel();
    const r = await lerCompras(pedido("/api/v1/carteira/compras"));
    expect(r).toBe(recusa);
    expect(mocks.requireRole).toHaveBeenCalledWith("manager", expect.objectContaining({ resource: "carteira" }));
    expect(mocks.lerComprasDaEmpresa).not.toHaveBeenCalled();
  });

  it("sem o módulo da carteira: 403 e nada é lido", async () => {
    modulos({});
    const r = await lerCompras(pedido("/api/v1/carteira/compras"));
    expect(r.status).toBe(403);
    expect(mocks.lerPacotesAtivos).not.toHaveBeenCalled();
    expect(mocks.podeComprarCreditos).not.toHaveBeenCalled();
    expect(mocks.lerComprasDaEmpresa).not.toHaveBeenCalled();
  });

  it("ok: os pacotes (só o valor), pode comprar e as compras da empresa da sessão", async () => {
    const r = await lerCompras(pedido("/api/v1/carteira/compras"));
    expect(r.status).toBe(200);
    expect((await corpoDe(r)).data).toEqual({
      pacotes: [{ valor_cents: 5_000 }, { valor_cents: 10_000 }],
      pode_comprar: true,
      motivo: null,
      frase: null,
      quem_compra: "admin",
      compras: [COMPRA_FICTICIA],
    });
    expect(mocks.podeComprarCreditos).toHaveBeenCalledWith(bancoAdmin.cliente, ORG);
    expect(mocks.lerComprasDaEmpresa).toHaveBeenCalledWith(bancoAdmin.cliente, ORG);
  });

  it("não pode comprar: o motivo e a frase", async () => {
    mocks.podeComprarCreditos.mockResolvedValue({ pode: false, motivo: "sem_cliente_no_asaas" });
    const d = (await corpoDe(await lerCompras(pedido("/api/v1/carteira/compras")))).data!;
    expect(d).toMatchObject({
      pode_comprar: false,
      motivo: "sem_cliente_no_asaas",
      frase: FRASE_SEM_COMPRA.sem_cliente_no_asaas,
    });
  });

  it("sem pacote à venda: não pode comprar, motivo `sem_pacotes`", async () => {
    mocks.lerPacotesAtivos.mockResolvedValue([]);
    const d = (await corpoDe(await lerCompras(pedido("/api/v1/carteira/compras")))).data!;
    expect(d).toMatchObject({ pode_comprar: false, motivo: "sem_pacotes", pacotes: [] });
  });

  it("leitura que lança: 500 internal_error", async () => {
    mocks.lerComprasDaEmpresa.mockRejectedValue(new Error("compras: conexão caiu"));
    const r = await lerCompras(pedido("/api/v1/carteira/compras"));
    expect(r.status).toBe(500);
    expect((await corpoDe(r)).error?.code).toBe("internal_error");
  });
});

// ── POST /carteira/compras ───────────────────────────────────────────────────

describe("POST /api/v1/carteira/compras", () => {
  beforeEach(() => {
    mocks.iniciarCompraDeCreditos.mockResolvedValue({ ok: true, compra: COMPRA_FICTICIA, reaproveitada: false });
  });

  it("modo suporte só leitura: a recusa volta antes do papel, e o Asaas não é chamado", async () => {
    const recusa = recusarSuporte();
    const r = await comprar(pedido("/api/v1/carteira/compras", { valor_cents: 5_000 }));
    expect(r).toBe(recusa);
    expect(mocks.requireSupportWrite).toHaveBeenCalledTimes(1);
    expect(mocks.requireRole).not.toHaveBeenCalled();
    expect(mocks.iniciarCompraDeCreditos).not.toHaveBeenCalled();
  });

  it("pede `admin` em carteira (é pagamento), e a recusa volta como está", async () => {
    const recusa = recusarPapel();
    const r = await comprar(pedido("/api/v1/carteira/compras", { valor_cents: 5_000 }));
    expect(r).toBe(recusa);
    expect(mocks.requireRole).toHaveBeenCalledWith("admin", expect.objectContaining({ resource: "carteira" }));
    expect(mocks.iniciarCompraDeCreditos).not.toHaveBeenCalled();
  });

  it("sem o módulo da carteira: 403 e nada é cobrado", async () => {
    modulos({});
    const r = await comprar(pedido("/api/v1/carteira/compras", { valor_cents: 5_000 }));
    expect(r.status).toBe(403);
    expect(mocks.iniciarCompraDeCreditos).not.toHaveBeenCalled();
  });

  it.each([
    ["sem corpo", "não é json"],
    ["valor ausente", {}],
    ["valor em texto", { valor_cents: "5000" }],
    ["valor quebrado", { valor_cents: 5_000.5 }],
    ["abaixo do mínimo", { valor_cents: 499 }],
    ["acima do máximo", { valor_cents: 10_000_001 }],
    ["campo a mais (organization_id)", { valor_cents: 5_000, organization_id: OUTRA_ORG }],
  ])("corpo inválido (%s): 400 e o Asaas não é chamado", async (_caso, corpo) => {
    const r = await comprar(pedido("/api/v1/carteira/compras", corpo));
    expect(r.status).toBe(400);
    expect((await corpoDe(r)).error?.code).toBe("validation_failed");
    expect(mocks.iniciarCompraDeCreditos).not.toHaveBeenCalled();
  });

  it("ok: 201, com a empresa e o usuário da sessão", async () => {
    const r = await comprar(pedido("/api/v1/carteira/compras", { valor_cents: 5_000 }));
    expect(r.status).toBe(201);
    expect((await corpoDe(r)).data).toEqual({ compra: COMPRA_FICTICIA, reaproveitada: false });
    expect(mocks.iniciarCompraDeCreditos).toHaveBeenCalledWith(
      bancoAdmin.cliente,
      expect.objectContaining({ orgId: ORG, valorCents: 5_000, userId: USUARIO }),
    );
  });

  it("compra em aberto reaproveitada: 200", async () => {
    mocks.iniciarCompraDeCreditos.mockResolvedValue({ ok: true, compra: COMPRA_FICTICIA, reaproveitada: true });
    const r = await comprar(pedido("/api/v1/carteira/compras", { valor_cents: 5_000 }));
    expect(r.status).toBe(200);
    expect((await corpoDe(r)).data?.reaproveitada).toBe(true);
  });

  it("a recusa da lib sai com o status e o código dela", async () => {
    mocks.iniciarCompraDeCreditos.mockResolvedValue({
      ok: false,
      status: 422,
      code: "pacote_invalido",
      message: "Escolha um dos pacotes de crédito disponíveis.",
    });
    const r = await comprar(pedido("/api/v1/carteira/compras", { valor_cents: 7_000 }));
    expect(r.status).toBe(422);
    expect((await corpoDe(r)).error?.code).toBe("pacote_invalido");
  });
});

// ── POST /carteira/compras/[id]/conferir ─────────────────────────────────────

describe("POST /api/v1/carteira/compras/[id]/conferir", () => {
  const caminho = `/api/v1/carteira/compras/${COMPRA}/conferir`;

  beforeEach(() => {
    mocks.conferirCompra.mockResolvedValue({ status: "paga", lancou: true });
  });

  it("modo suporte só leitura: a recusa volta antes do papel, e nada é conferido", async () => {
    const recusa = recusarSuporte();
    const r = await conferir(pedido(caminho, {}), comId(COMPRA));
    expect(r).toBe(recusa);
    expect(mocks.requireRole).not.toHaveBeenCalled();
    expect(mocks.conferirCompra).not.toHaveBeenCalled();
  });

  it("pede `manager` em carteira, e a recusa volta como está", async () => {
    const recusa = recusarPapel();
    const r = await conferir(pedido(caminho, {}), comId(COMPRA));
    expect(r).toBe(recusa);
    expect(mocks.requireRole).toHaveBeenCalledWith("manager", expect.objectContaining({ resource: "carteira" }));
    expect(mocks.conferirCompra).not.toHaveBeenCalled();
  });

  it("sem o módulo da carteira: 403 e nada é conferido", async () => {
    modulos({});
    const r = await conferir(pedido(caminho, {}), comId(COMPRA));
    expect(r.status).toBe(403);
    expect(bancoAdmin.cadeias).toHaveLength(0);
    expect(mocks.conferirCompra).not.toHaveBeenCalled();
  });

  it("id que não é uuid: 404 sem ler o banco", async () => {
    const r = await conferir(pedido("/api/v1/carteira/compras/nao-e-uuid/conferir", {}), comId("nao-e-uuid"));
    expect(r.status).toBe(404);
    expect(bancoAdmin.cadeias).toHaveLength(0);
    expect(mocks.conferirCompra).not.toHaveBeenCalled();
  });

  it("ok: a compra da empresa da sessão é conferida", async () => {
    const r = await conferir(pedido(caminho, {}), comId(COMPRA));
    expect(r.status).toBe(200);
    expect((await corpoDe(r)).data).toEqual({ status: "paga", lancou: true });
    expect(mocks.conferirCompra).toHaveBeenCalledWith(bancoAdmin.cliente, COMPRA);
    const leitura = bancoAdmin.cadeias.find((c) => c.tabela === "mia_compras_de_creditos")!;
    expect(filtroLivre(leitura, "eq", "id")).toBe(COMPRA);
    expect(filtroLivre(leitura, "eq", "organization_id")).toBe(ORG);
  });

  it("a compra de OUTRA empresa: 404 e nunca chega a `conferirCompra`", async () => {
    entrar(OUTRA_ORG, "manager");
    const r = await conferir(pedido(caminho, {}), comId(COMPRA));
    expect(r.status).toBe(404);
    expect((await corpoDe(r)).error?.code).toBe("not_found");
    expect(mocks.conferirCompra).not.toHaveBeenCalled();
    const leitura = bancoAdmin.cadeias.find((c) => c.tabela === "mia_compras_de_creditos")!;
    expect(filtroLivre(leitura, "eq", "organization_id")).toBe(OUTRA_ORG);
  });

  it("conferência que lança: 500 internal_error", async () => {
    mocks.conferirCompra.mockRejectedValue(new Error("asaas: fora do ar"));
    const r = await conferir(pedido(caminho, {}), comId(COMPRA));
    expect(r.status).toBe(500);
    expect((await corpoDe(r)).error?.code).toBe("internal_error");
  });
});

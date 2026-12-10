// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { lerSaldoDaCarteira } from "@/lib/carteira/ler-saldo";
import { moduloLigado } from "@/lib/instalacao/modulos";
import { logger } from "@/lib/logger";
import { moduloLiberado } from "@/lib/modulos/liberacao";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

import { POST } from "@/app/api/v1/broadcasts/[id]/disparar/route";

/**
 * POST /api/v1/broadcasts/[id]/disparar — o ato que gasta o crédito (dívida D1, MIA-663).
 *
 * `podeComecar` e `lerSaldoDaCarteira` têm teste próprio; o que não tinha era a ROTA, que é
 * quem junta as peças: a hora no passado, o estado da campanha, o preço congelado, o
 * `agendado_para` e o `iniciado_em`. E o defeito que a dívida achou: a escrita não lia o
 * `error`, então com o banco recusando a rota gravava a auditoria e respondia 200
 * "enviando" com a campanha ainda em rascunho.
 *
 * `podeComecar` e `precoPorMensagemDaEmpresa` rodam de verdade; o saldo e a liberação do
 * módulo são de mentira (têm teste próprio e leem coisa que não é desta rota).
 */

vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn(async () => null) }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/lib/modulos/liberacao", () => ({ moduloLiberado: vi.fn() }));
vi.mock("@/lib/carteira/ler-saldo", () => ({ lerSaldoDaCarteira: vi.fn() }));
vi.mock("@/lib/instalacao/modulos", () => ({ moduloLigado: vi.fn() }));
vi.mock("@/lib/logger", () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }));

/** Academia Alfa, a empresa fictícia dos testes. */
const ORG = "22222222-2222-4222-8222-222222222222";
const OUTRA_ORG = "33333333-3333-4333-8333-333333333333";
const CAMPANHA = "44444444-4444-4444-8444-444444444444";
const AGORA = new Date("2026-12-07T15:00:00.000Z");

type Linha = Record<string, unknown>;
type Erro = { message: string; code?: string };

/**
 * Um PostgREST de mentira que filtra de verdade (padrão do `bancoFalso` de
 * `app/api/v1/cold-call/route.test.ts`, copiado e estendido com `update`, `maybeSingle` e
 * contagem). A escrita altera as linhas guardadas, então a mudança fica visível depois.
 */
function bancoFalso(
  tabelas: Record<string, Linha[]>,
  opcoes: {
    falhaNoUpdate?: Erro;
    antesDoUpdate?: (tabelas: Record<string, Linha[]>) => void;
    /** FORK MIA (D25, MIA-845): a LEITURA dessa tabela falha (a contagem da fila é `broadcast_recipients`). */
    falhaNaLeitura?: Record<string, Erro>;
  } = {},
) {
  const lidas: string[] = [];
  const escritas: Array<{ tabela: string; patch: Linha; linhas: number }> = [];
  const from = (tabela: string) => {
    let patch: Linha | null = null;
    let filtros: Array<(l: Linha) => boolean> = [];
    let contar = false;
    let unica = false;
    const filtrar = () => (tabelas[tabela] ?? []).filter((l) => filtros.every((f) => f(l)));
    const resolver = () => {
      if (patch) {
        opcoes.antesDoUpdate?.(tabelas);
        if (opcoes.falhaNoUpdate) {
          escritas.push({ tabela, patch, linhas: 0 });
          return { data: null, error: opcoes.falhaNoUpdate };
        }
        const alvo = filtrar();
        for (const l of alvo) Object.assign(l, patch);
        escritas.push({ tabela, patch, linhas: alvo.length });
        return { data: alvo.map((l) => ({ id: l.id })), error: null };
      }
      lidas.push(tabela);
      const falha = opcoes.falhaNaLeitura?.[tabela];
      if (falha) return { data: null, count: null, error: falha };
      const linhas = filtrar();
      if (contar) return { data: null, count: linhas.length, error: null };
      if (unica) return { data: linhas[0] ?? null, error: null };
      return { data: linhas, error: null };
    };
    const consulta = {
      select: (_colunas?: string, opts?: { count?: string; head?: boolean }) => {
        if (opts?.count) contar = true;
        return consulta;
      },
      update: (p: Linha) => {
        patch = p;
        return consulta;
      },
      eq: (coluna: string, valor: unknown) => {
        filtros = [...filtros, (l) => l[coluna] === valor];
        return consulta;
      },
      in: (coluna: string, valores: readonly unknown[]) => {
        filtros = [...filtros, (l) => valores.includes(l[coluna])];
        return consulta;
      },
      maybeSingle: () => {
        unica = true;
        return Promise.resolve(resolver());
      },
      then: <R>(cb: (r: ReturnType<typeof resolver>) => R) => Promise.resolve(resolver()).then(cb),
    };
    return consulta;
  };
  return { from, lidas, escritas, tabelas };
}

function campanha(extra: Linha = {}): Linha {
  return {
    id: CAMPANHA,
    organization_id: ORG,
    status: "rascunho",
    template_name: "aviso_academia_alfa",
    template_language: "pt_BR",
    preco_cents: null,
    agendado_para: null,
    iniciado_em: null,
    motivo_da_parada: null,
    ...extra,
  };
}

/** A Academia Alfa com 3 destinatários pendentes, modelo aprovado e preço combinado de 10 centavos. */
function cenario(sobre: Partial<Record<string, Linha[]>> = {}): Record<string, Linha[]> {
  return {
    broadcasts: [campanha()],
    broadcast_recipients: [
      { id: "r1", broadcast_id: CAMPANHA, status: "pendente" },
      { id: "r2", broadcast_id: CAMPANHA, status: "pendente" },
      { id: "r3", broadcast_id: CAMPANHA, status: "pendente" },
      { id: "r4", broadcast_id: CAMPANHA, status: "enviado" },
    ],
    tenant_broadcast_pricing: [{ organization_id: ORG, preco_por_mensagem_cents: 10 }],
    meta_templates: [
      { organization_id: ORG, name: "aviso_academia_alfa", language: "pt_BR", status: "APPROVED" },
    ],
    cobranca_assinaturas: [{ organization_id: ORG, plano_id: "plano-alfa" }],
    mia_plano_modulos: [{ plano_id: "plano-alfa", preco_por_mensagem_cents: 7 }],
    ...sobre,
  };
}

function usar(banco: ReturnType<typeof bancoFalso>) {
  vi.mocked(createClient).mockResolvedValue(banco as never);
  vi.mocked(createAdminClient).mockReturnValue(banco as never);
  return banco;
}

async function disparar(corpo?: unknown, id = CAMPANHA) {
  const req = new Request(`http://localhost/api/v1/broadcasts/${id}/disparar`, {
    method: "POST",
    ...(corpo === undefined ? {} : { body: JSON.stringify(corpo), headers: { "content-type": "application/json" } }),
  });
  const resposta = await POST(req as never, { params: Promise.resolve({ id }) });
  return {
    status: resposta.status,
    corpo: (await resposta.json()) as {
      data?: { id: string; status: string; agendado_para: string | null; na_fila: number };
      error?: { code: string; message: string; details?: { falta_cents: number | null } };
    },
  };
}

const daCampanha = (banco: ReturnType<typeof bancoFalso>) => banco.tabelas.broadcasts!.find((l) => l.id === CAMPANHA)!;

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(AGORA);
  vi.mocked(requireRole).mockResolvedValue({ ok: true, org: { orgId: ORG }, user: { id: "usuario-alfa" } } as never);
  vi.mocked(moduloLiberado).mockResolvedValue(true);
  vi.mocked(moduloLigado).mockResolvedValue(true);
  vi.mocked(lerSaldoDaCarteira).mockResolvedValue({ saldo_cents: 10_000, truncado: false, erro: null } as never);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("o módulo", () => {
  it("sem o disparador contratado: 403, e `broadcasts` nem é lido", async () => {
    vi.mocked(moduloLiberado).mockResolvedValue(false);
    const banco = usar(bancoFalso(cenario()));
    const { status, corpo } = await disparar();
    expect(status).toBe(403);
    expect(corpo.error?.code).toBe("forbidden");
    expect(vi.mocked(moduloLiberado).mock.calls[0]![2]).toBe("disparador");
    expect(banco.lidas).not.toContain("broadcasts");
    expect(banco.escritas).toEqual([]);
  });
});

describe("a hora do agendamento", () => {
  it("`agendado_para` que não é ISO: 422", async () => {
    const banco = usar(bancoFalso(cenario()));
    const { status, corpo } = await disparar({ agendado_para: "amanhã às 9h" });
    expect(status).toBe(422);
    expect(corpo.error?.code).toBe("validation_failed");
    expect(banco.escritas).toEqual([]);
  });

  it("2 minutos no passado: 422, e nada é escrito", async () => {
    const banco = usar(bancoFalso(cenario()));
    const { status, corpo } = await disparar({ agendado_para: new Date(AGORA.getTime() - 120_000).toISOString() });
    expect(status).toBe(422);
    expect(corpo.error?.message).toBe("A hora escolhida já passou.");
    expect(banco.escritas).toEqual([]);
  });

  it("30 segundos no passado passa, pela tolerância de 1 minuto do relógio do navegador", async () => {
    const banco = usar(bancoFalso(cenario()));
    const quando = new Date(AGORA.getTime() - 30_000).toISOString();
    const { status, corpo } = await disparar({ agendado_para: quando });
    expect(status).toBe(200);
    expect(corpo.data?.status).toBe("agendada");
    expect(daCampanha(banco).agendado_para).toBe(quando);
  });
});

describe("a campanha", () => {
  it("que não existe: 404", async () => {
    usar(bancoFalso(cenario()));
    const { status, corpo } = await disparar(undefined, "55555555-5555-4555-8555-555555555555");
    expect(status).toBe(404);
    expect(corpo.error?.code).toBe("not_found");
  });

  it("de outra empresa: 404, e não é tocada", async () => {
    const banco = usar(bancoFalso(cenario({ broadcasts: [campanha({ organization_id: OUTRA_ORG })] })));
    const { status } = await disparar();
    expect(status).toBe(404);
    expect(banco.escritas).toEqual([]);
    expect(daCampanha(banco).status).toBe("rascunho");
  });

  it.each(["concluida", "enviando", "agendada", "cancelada"])("%s: 409, sem escrita nem auditoria", async (estado) => {
    const banco = usar(bancoFalso(cenario({ broadcasts: [campanha({ status: estado })] })));
    const { status, corpo } = await disparar();
    expect(status).toBe(409);
    expect(corpo.error?.code).toBe("state_conflict");
    expect(corpo.error?.message).toBe(`A campanha está ${estado}.`);
    expect(banco.escritas).toEqual([]);
    expect(audit).not.toHaveBeenCalled();
  });

  it.each(["rascunho", "pausada"])("%s passa", async (estado) => {
    const banco = usar(bancoFalso(cenario({ broadcasts: [campanha({ status: estado })] })));
    const { status } = await disparar();
    expect(status).toBe(200);
    expect(daCampanha(banco).status).toBe("enviando");
  });
});

describe("a trava", () => {
  it("saldo menor que destinatários × preço: 422 com `falta_cents`, sem escrita", async () => {
    // 3 pendentes × 10 centavos = 30; com 25 na carteira faltam 5.
    vi.mocked(lerSaldoDaCarteira).mockResolvedValue({ saldo_cents: 25, truncado: false, erro: null } as never);
    const banco = usar(bancoFalso(cenario()));
    const { status, corpo } = await disparar();
    expect(status).toBe(422);
    expect(corpo.error?.code).toBe("invalid_request");
    expect(corpo.error?.message).toBe("saldo_insuficiente");
    expect(corpo.error?.details?.falta_cents).toBe(5);
    expect(banco.escritas).toEqual([]);
    expect(audit).not.toHaveBeenCalled();
  });

  it("modelo que não está APPROVED: 422, sem escrita", async () => {
    const banco = usar(
      bancoFalso(
        cenario({
          meta_templates: [
            { organization_id: ORG, name: "aviso_academia_alfa", language: "pt_BR", status: "PENDING" },
          ],
        }),
      ),
    );
    const { status, corpo } = await disparar();
    expect(status).toBe(422);
    expect(corpo.error?.message).toBe("template_nao_aprovado");
    expect(banco.escritas).toEqual([]);
  });
});

describe("o preço congelado", () => {
  it("sem preço combinado, vale o do plano, e fica gravado na campanha", async () => {
    const banco = usar(bancoFalso(cenario({ tenant_broadcast_pricing: [] })));
    const { status } = await disparar();
    expect(status).toBe(200);
    expect(daCampanha(banco).preco_cents).toBe(7);
  });

  it("com preço combinado, vale ele, e fica gravado na campanha", async () => {
    const banco = usar(bancoFalso(cenario()));
    const { status } = await disparar();
    expect(status).toBe(200);
    expect(daCampanha(banco).preco_cents).toBe(10);
  });
});

describe("o que a escrita grava", () => {
  it("disparo agora: `enviando`, `iniciado_em` agora, sem agendamento, e a pausada perde o motivo", async () => {
    const banco = usar(
      bancoFalso(cenario({ broadcasts: [campanha({ status: "pausada", motivo_da_parada: "saldo_insuficiente" })] })),
    );
    const { status, corpo } = await disparar();
    expect(status).toBe(200);
    expect(corpo.data).toEqual({ id: CAMPANHA, status: "enviando", agendado_para: null, na_fila: 3 });
    const c = daCampanha(banco);
    expect(c.status).toBe("enviando");
    expect(c.iniciado_em).toBe(AGORA.toISOString());
    expect(c.agendado_para).toBeNull();
    expect(c.motivo_da_parada).toBeNull();
  });

  it("agendado: `agendada`, `iniciado_em` nulo e `agendado_para` igual ao pedido", async () => {
    const banco = usar(bancoFalso(cenario()));
    const quando = "2026-12-11T12:00:00.000Z";
    const { status, corpo } = await disparar({ agendado_para: quando });
    expect(status).toBe(200);
    expect(corpo.data?.status).toBe("agendada");
    const c = daCampanha(banco);
    expect(c.status).toBe("agendada");
    expect(c.iniciado_em).toBeNull();
    expect(c.agendado_para).toBe(quando);
  });

  it("a auditoria leva destinatários, preço e agendamento", async () => {
    usar(bancoFalso(cenario()));
    const quando = "2026-12-11T12:00:00.000Z";
    await disparar({ agendado_para: quando });
    expect(audit).toHaveBeenCalledTimes(1);
    expect(vi.mocked(audit).mock.calls[0]![0]).toMatchObject({
      action: "broadcast.disparado",
      organizationId: ORG,
      metadata: { broadcast_id: CAMPANHA, destinatarios: 3, preco_cents: 10, agendado_para: quando },
    });
  });
});

describe("a escrita que não gravou (o defeito da D1)", () => {
  it("o banco recusa o `update`: 500 `db_error`, nenhuma auditoria, e a resposta não diz `enviando`", async () => {
    const banco = usar(bancoFalso(cenario(), { falhaNoUpdate: { message: "connection reset", code: "08006" } }));
    const { status, corpo } = await disparar();
    expect(status).toBe(500);
    expect(corpo.error?.code).toBe("db_error");
    expect(corpo.data).toBeUndefined();
    expect(audit).not.toHaveBeenCalled();
    expect(daCampanha(banco).status).toBe("rascunho");
  });

  it("a campanha mudou de estado entre a leitura e a escrita: 409, sem auditoria, e não é sobrescrita", async () => {
    // Outro clique (ou o cron) já a pôs para enviar depois que a rota leu `rascunho`.
    const banco = usar(
      bancoFalso(cenario(), {
        antesDoUpdate: (t) => {
          t.broadcasts!.find((l) => l.id === CAMPANHA)!.status = "enviando";
        },
      }),
    );
    const { status, corpo } = await disparar({ agendado_para: "2026-12-11T12:00:00.000Z" });
    expect(status).toBe(409);
    expect(corpo.error?.code).toBe("state_conflict");
    expect(audit).not.toHaveBeenCalled();
    const c = daCampanha(banco);
    expect(c.status).toBe("enviando");
    expect(c.agendado_para).toBeNull();
  });
});

describe("a leitura que falha (D25, MIA-845)", () => {
  const ERRO: Erro = { message: "canceling statement due to statement timeout", code: "57014" };

  /** A resposta da leitura que falhou: o 500 de hoje, sem veredicto, sem escrita, sem auditoria. */
  function semVeredicto(
    banco: ReturnType<typeof bancoFalso>,
    { status, corpo }: Awaited<ReturnType<typeof disparar>>,
    leitura: string,
  ) {
    expect(status).toBe(500);
    expect(corpo.error?.code).toBe("db_error");
    expect(corpo.error?.message).toBe("Falha ao disparar a campanha.");
    expect(corpo.error?.message).not.toBe("saldo_insuficiente");
    expect(corpo.error?.details).toBeUndefined();
    expect(corpo.data).toBeUndefined();
    expect(banco.escritas).toEqual([]);
    expect(audit).not.toHaveBeenCalled();
    expect(daCampanha(banco)).toMatchObject({ status: "rascunho", preco_cents: null });
    expect(logger.error).toHaveBeenCalledWith(
      "[broadcast] leitura falhou ao disparar",
      expect.objectContaining({ broadcast_id: CAMPANHA, leitura }),
    );
  }

  it("a campanha não lida: 500, e não 404 \"Campanha não encontrada.\"", async () => {
    const banco = usar(bancoFalso(cenario(), { falhaNaLeitura: { broadcasts: ERRO } }));
    semVeredicto(banco, await disparar(), "campanha");
  });

  it("a fila não contada: 500, e não `lista_vazia`", async () => {
    const banco = usar(bancoFalso(cenario(), { falhaNaLeitura: { broadcast_recipients: ERRO } }));
    semVeredicto(banco, await disparar(), "fila");
  });

  it("o saldo não lido (vem zero com `erro`): 500, nunca 422 `saldo_insuficiente` com `falta_cents`", async () => {
    vi.mocked(lerSaldoDaCarteira).mockResolvedValue({
      saldo_cents: 0,
      truncado: false,
      erro: "canceling statement due to statement timeout",
    } as never);
    const banco = usar(bancoFalso(cenario()));
    semVeredicto(banco, await disparar(), "saldo");
  });

  it("o preço combinado não lido, com um plano que tem preço: 500, e o preço do plano NÃO é congelado", async () => {
    // O plano da Academia Alfa diz 7 centavos e a cobrança está ligada: sem a conferência, o
    // combinado (10) não lido caía no do plano e a campanha saía congelada a 7.
    const banco = usar(bancoFalso(cenario(), { falhaNaLeitura: { tenant_broadcast_pricing: ERRO } }));
    semVeredicto(banco, await disparar({ agendado_para: "2026-12-11T12:00:00.000Z" }), "preco");
    expect(daCampanha(banco).agendado_para).toBeNull();
  });

  it("o modelo não lido: 500, e não `template_nao_aprovado`", async () => {
    const banco = usar(bancoFalso(cenario(), { falhaNaLeitura: { meta_templates: ERRO } }));
    semVeredicto(banco, await disparar(), "modelo");
  });

  it("controle: com tudo lido, o mesmo disparo de hoje (sem log de leitura)", async () => {
    const banco = usar(bancoFalso(cenario()));
    const { status, corpo } = await disparar();
    expect(status).toBe(200);
    expect(corpo.data).toEqual({ id: CAMPANHA, status: "enviando", agendado_para: null, na_fila: 3 });
    expect(daCampanha(banco).preco_cents).toBe(10);
    expect(logger.error).not.toHaveBeenCalled();
  });
});

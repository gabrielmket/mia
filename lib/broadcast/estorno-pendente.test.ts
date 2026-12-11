import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * FORK MIA (D24) — QUEM REFAZ O ESTORNO QUE FICOU PARA TRÁS.
 *
 * O desfecho do webhook deixa em `falhou` com preço todo caso em que o banco
 * falhou no meio da devolução, e ninguém voltava a eles: o cliente ficava sem o
 * crédito de uma mensagem que a Meta admitiu não ter entregue. A varredura passa
 * cada uma dessas linhas pela mesma `estornarSeCobrada` do desfecho.
 *
 * Banco falso no molde do `desfecho-da-campanha.test.ts`: com estado (as linhas
 * e a carteira), e a carteira com o mesmo índice único da de verdade
 * (`organization_id, ref_kind, ref_id`). Nenhum dado daqui é de cliente real.
 *
 *     npx vitest run lib/broadcast/estorno-pendente.test.ts
 */

// O `estornarSeCobrada` de verdade, espiado: o caso "uma linha que falha não
// para as outras" troca a implementação numa linha só.
const estornarSeCobrada = vi.hoisted(() => vi.fn());
vi.mock("@/lib/broadcast/desfecho-da-campanha", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/broadcast/desfecho-da-campanha")>();
  return { ...real, estornarSeCobrada };
});
const logger = vi.hoisted(() => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn() }));
vi.mock("@/lib/logger", () => ({ logger }));

const { estornarSeCobrada: estornarDeVerdade } = await vi.importActual<
  typeof import("@/lib/broadcast/desfecho-da-campanha")
>("@/lib/broadcast/desfecho-da-campanha");

import { refazerEstornosPendentes } from "@/lib/broadcast/estorno-pendente";

beforeEach(() => {
  estornarSeCobrada.mockReset().mockImplementation(estornarDeVerdade);
  logger.error.mockReset();
  logger.warn.mockReset();
});

const ORG_A = "org-ficticia-a";
const ORG_B = "org-ficticia-b";

type Linha = Record<string, unknown>;

const AGORA = () => new Date().toISOString();
const HA_20_MIN = () => new Date(Date.now() - 20 * 60 * 1000).toISOString();

function destinatario(id: string, extra: Linha = {}): Linha {
  return {
    id,
    organization_id: ORG_A,
    status: "falhou",
    preco_cents: 12,
    enviado_em: HA_20_MIN(),
    atualizado_em: "2026-12-01T10:00:00.000Z",
    ...extra,
  };
}

function debito(recipientId: string, amount = 12, org = ORG_A): Linha {
  return {
    id: `deb-${recipientId}`,
    organization_id: org,
    tipo: "debito",
    amount_cents: amount,
    ref_kind: "broadcast_message",
    ref_id: recipientId,
  };
}

function estornoJaLancado(recipientId: string, amount = 12, org = ORG_A): Linha {
  return { ...debito(recipientId, amount, org), id: `est-${recipientId}`, tipo: "estorno", ref_id: `${recipientId}:estorno` };
}

/**
 * Supabase de mentira com o que a varredura e a `estornarSeCobrada` usam:
 * `select` com `eq`/`gt`/`order`/`limit` (e `maybeSingle`), `update` com
 * `eq`/`or`/`select`, e `insert` na carteira, que recusa o repetido com 23505.
 */
function bancoFalso(linhas: Linha[], carteira: Linha[], opcoes: { falharLeitura?: boolean } = {}) {
  const leituras: Array<{ tabela: string; filtros: [string, string, unknown][]; ordem?: string; limite?: number }> = [];
  const tabela = (nome: string) => (nome === "tenant_wallet_ledger" ? carteira : linhas);

  const admin = {
    from: (nome: string) => {
      const filtros: [string, string, unknown][] = [];
      const ous: string[] = [];
      const casaOu = (l: Linha, expr: string) =>
        expr.split(",").some((termo) => {
          const m = /^(\w+)\.(is|lt)\.(.+)$/.exec(termo);
          if (!m) throw new Error(`filtro .or() que o banco falso não conhece: ${termo}`);
          const [, col = "", op, bruto = ""] = m;
          const valor = bruto.replace(/^"(.*)"$/, "$1");
          if (op === "is") return valor === "null" && (l[col] ?? null) === null;
          return typeof l[col] === "string" && (l[col] as string) < valor;
        });
      const casa = (l: Linha) =>
        filtros.every(([c, op, v]) => (op === "eq" ? l[c] === v : typeof l[c] === "number" && (l[c] as number) > (v as number))) &&
        ous.every((expr) => casaOu(l, expr));

      return {
        select: () => {
          let ordem: string | undefined;
          let limite: number | undefined;
          const ler = () => {
            leituras.push({ tabela: nome, filtros: [...filtros], ordem, limite });
            if (opcoes.falharLeitura && nome === "broadcast_recipients") {
              return { data: null, error: { message: "falha simulada do banco" } };
            }
            let achadas = tabela(nome).filter(casa);
            if (ordem) achadas = [...achadas].sort((a, b) => String(a[ordem!]).localeCompare(String(b[ordem!])));
            if (limite !== undefined) achadas = achadas.slice(0, limite);
            return { data: achadas.map((l) => ({ ...l })), error: null };
          };
          const q = {
            eq: (c: string, v: unknown) => (filtros.push([c, "eq", v]), q),
            gt: (c: string, v: unknown) => (filtros.push([c, "gt", v]), q),
            order: (c: string) => ((ordem = c), q),
            limit: (n: number) => ((limite = n), q),
            maybeSingle: async () => {
              const r = ler();
              return { data: r.data?.[0] ?? null, error: r.error };
            },
            then: (ok: (r: unknown) => unknown, nok: (e: unknown) => unknown) => Promise.resolve(ler()).then(ok, nok),
          };
          return q;
        },
        update: (patch: Linha) => {
          const executar = async () => {
            const alvo = tabela(nome).filter(casa);
            for (const l of alvo) Object.assign(l, patch);
            return { data: alvo.map((l) => ({ id: l.id })), error: null };
          };
          const q = {
            eq: (c: string, v: unknown) => (filtros.push([c, "eq", v]), q),
            or: (expr: string) => (ous.push(expr), q),
            select: () => q,
            then: (ok: (r: unknown) => unknown, nok: (e: unknown) => unknown) => executar().then(ok, nok),
          };
          return q;
        },
        insert: async (nova: Linha) => {
          const repetida = carteira.some(
            (l) => l.organization_id === nova.organization_id && l.ref_kind === nova.ref_kind && l.ref_id === nova.ref_id,
          );
          if (repetida) return { data: null, error: { code: "23505", message: "duplicate key" } };
          carteira.push({ id: `lanc-${carteira.length + 1}`, ...nova });
          return { data: null, error: null };
        },
      };
    },
  } as never;

  const estornos = () => carteira.filter((l) => l.tipo === "estorno");
  const linha = (id: string) => linhas.find((l) => l.id === id)!;
  return { admin, linhas, carteira, estornos, linha, leituras };
}

describe("a varredura dos estornos que ficaram para trás", () => {
  it("falhou com preço e com débito: vira estornada, com um estorno do valor do débito", async () => {
    const b = bancoFalso([destinatario("d1")], [debito("d1")]);

    const r = await refazerEstornosPendentes(b.admin);

    expect(r).toEqual({ examinadas: 1, estornadas: 1, sem_debito: 0, falhas: 0 });
    expect(b.linha("d1").status).toBe("estornada");
    expect(b.estornos()).toEqual([
      expect.objectContaining({ organization_id: ORG_A, amount_cents: 12, ref_id: "d1:estorno" }),
    ]);
  });

  it("sem débito e enviada há mais de 15 minutos: o preço vira nulo e nenhum estorno", async () => {
    const b = bancoFalso([destinatario("d1", { enviado_em: HA_20_MIN() })], []);

    const r = await refazerEstornosPendentes(b.admin);

    expect(r).toEqual({ examinadas: 1, estornadas: 0, sem_debito: 1, falhas: 0 });
    expect(b.linha("d1")).toMatchObject({ status: "falhou", preco_cents: null });
    expect(b.estornos(), "devolveu um crédito que o cliente nunca pagou").toHaveLength(0);
  });

  it("sem débito e enviada agora: o preço fica para a volta seguinte", async () => {
    const b = bancoFalso([destinatario("d1", { enviado_em: AGORA() })], []);

    const r = await refazerEstornosPendentes(b.admin);

    expect(r).toEqual({ examinadas: 1, estornadas: 0, sem_debito: 1, falhas: 0 });
    expect(
      b.linha("d1"),
      "anular agora deixaria a linha 'não cobrada' com o débito do motor ainda a caminho",
    ).toMatchObject({ status: "falhou", preco_cents: 12 });
    expect(b.estornos()).toHaveLength(0);

    // O débito do motor chega; a volta seguinte devolve.
    b.carteira.push(debito("d1"));
    expect(await refazerEstornosPendentes(b.admin)).toMatchObject({ estornadas: 1 });
    expect(b.linha("d1").status).toBe("estornada");
    expect(b.estornos()).toHaveLength(1);
  });

  it("com o estorno já lançado (a marca estornada tinha falhado): só marca estornada, sem lançamento novo", async () => {
    const b = bancoFalso([destinatario("d1")], [debito("d1"), estornoJaLancado("d1")]);

    const r = await refazerEstornosPendentes(b.admin);

    expect(r).toEqual({ examinadas: 1, estornadas: 1, sem_debito: 0, falhas: 0 });
    expect(b.linha("d1").status).toBe("estornada");
    expect(b.estornos(), "o estorno repetido entrou de novo na carteira").toHaveLength(1);
  });

  it("a leitura falha: lança, e nada é escrito", async () => {
    const b = bancoFalso([destinatario("d1")], [debito("d1")], { falharLeitura: true });

    await expect(refazerEstornosPendentes(b.admin)).rejects.toThrow(/estornos pendentes/);
    expect(estornarSeCobrada).not.toHaveBeenCalled();
    expect(b.linha("d1").status).toBe("falhou");
    expect(b.estornos()).toHaveLength(0);
  });

  it("uma linha que falha não para as outras", async () => {
    const b = bancoFalso(
      [
        destinatario("d1", { atualizado_em: "2026-12-01T10:00:00.000Z" }),
        destinatario("d2", { atualizado_em: "2026-12-01T10:01:00.000Z", organization_id: ORG_B }),
        destinatario("d3", { atualizado_em: "2026-12-01T10:02:00.000Z" }),
      ],
      [debito("d1"), debito("d2", 12, ORG_B), debito("d3")],
    );
    estornarSeCobrada.mockImplementation(async (db, input: { recipientId: string }) => {
      if (input.recipientId === "d1") return "erro";
      if (input.recipientId === "d2") throw new Error("explodiu");
      return estornarDeVerdade(db, input as never);
    });

    const r = await refazerEstornosPendentes(b.admin);

    expect(r).toEqual({ examinadas: 3, estornadas: 1, sem_debito: 0, falhas: 2 });
    expect(b.linha("d1").status).toBe("falhou");
    expect(b.linha("d2").status).toBe("falhou");
    expect(b.linha("d3").status).toBe("estornada");
    expect(estornarSeCobrada).toHaveBeenCalledWith(b.admin, { organizationId: ORG_B, recipientId: "d2", precoCents: 12 });
  });

  it("falhou sem preço (a recusa da Meta no envio) e as outras situações não entram na leitura", async () => {
    const b = bancoFalso(
      [
        destinatario("recusada-no-envio", { preco_cents: null, enviado_em: null }),
        destinatario("cortesia", { preco_cents: 0 }),
        destinatario("entregue", { status: "entregue" }),
        destinatario("ja-estornada", { status: "estornada" }),
      ],
      [],
    );

    const r = await refazerEstornosPendentes(b.admin);

    expect(r).toEqual({ examinadas: 0, estornadas: 0, sem_debito: 0, falhas: 0 });
    expect(estornarSeCobrada).not.toHaveBeenCalled();
    expect(b.leituras[0]).toMatchObject({
      tabela: "broadcast_recipients",
      filtros: [
        ["status", "eq", "falhou"],
        ["preco_cents", "gt", 0],
      ],
      ordem: "atualizado_em",
      limite: 50,
    });
  });
});

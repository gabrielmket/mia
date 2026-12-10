import { beforeEach, describe, expect, it, vi } from "vitest";

import { aplicarDesfechoNaCampanha, estornarSeCobrada } from "@/lib/broadcast/desfecho-da-campanha";

/**
 * O WEBHOOK DA META CHEGANDO NA CAMPANHA — e o dinheiro voltando.
 *
 * O motor cobra quando a Meta ACEITA a mensagem, porque é isso que ela fatura.
 * A recusa definitiva vem depois, por webhook, às vezes minutos depois. Sem este
 * caminho, `broadcast_recipients` parava em `enviada` para sempre: a tela
 * mostrava a campanha inteira como enviada e nunca como entregue, e o cliente
 * pagava por mensagem que a própria Meta admitiu não ter entregue — erro que ele
 * só descobre conferindo o extrato, que é o pior lugar para se descobrir
 * qualquer coisa.
 *
 * E o outro lado da mesma conta: só se devolve o que foi COBRADO. O motor grava
 * o preço antes de cobrar; se o débito falhou, estornar pelo preço daria ao
 * cliente um crédito que ele nunca pagou.
 *
 *     npx vitest run lib/broadcast/desfecho-da-campanha.test.ts
 */

// O `estornar` de verdade, espiado: é ele que bate no índice único da carteira
// falsa, e é isso que prova "um lançamento só". Os testes que precisam do
// estorno falhando trocam a implementação.
const estornar = vi.hoisted(() => vi.fn());
vi.mock("@/lib/broadcast/motor", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/broadcast/motor")>();
  return { ...real, estornar };
});
const logger = vi.hoisted(() => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn() }));
vi.mock("@/lib/logger", () => ({ logger }));

const { estornar: estornarDeVerdade } =
  await vi.importActual<typeof import("@/lib/broadcast/motor")>("@/lib/broadcast/motor");

beforeEach(() => {
  estornar.mockReset().mockImplementation(estornarDeVerdade);
  logger.error.mockReset();
  logger.warn.mockReset();
});

const ORG = "org-1";
const WAMID = "wamid.TESTE";

/** A operação que o banco falso faz falhar, uma por teste. */
type Falha = "ler_destinatario" | "gravar_falhou" | "ler_debito" | "limpar_preco" | "gravar_estornada";

type Linha = Record<string, unknown>;

/**
 * Supabase de mentira, com estado: a linha do destinatário e a carteira.
 *
 * Guarda as escritas que valeram, na ORDEM — é ela que prova que `estornada`
 * foi escrita DEPOIS de `falhou`, e não no lugar dela. A carteira tem o mesmo
 * índice único da de verdade (`organization_id, ref_kind, ref_id`): o lançamento
 * repetido volta com o código 23505.
 */
function bancoFalso(
  destinatario: { id: string; status: string; preco_cents: number | null } | null,
  opcoes: { debitado?: boolean; falhar?: Falha } = {},
) {
  const { debitado = true, falhar } = opcoes;
  const linhas: Linha[] = destinatario
    ? [{ organization_id: ORG, external_id: WAMID, ...destinatario }]
    : [];
  const carteira: Linha[] =
    destinatario && debitado && Number(destinatario.preco_cents ?? 0) > 0
      ? [
          {
            id: "lanc-debito",
            organization_id: ORG,
            tipo: "debito",
            amount_cents: destinatario.preco_cents,
            ref_kind: "broadcast_message",
            ref_id: destinatario.id,
          },
        ]
      : [];
  const updates: Linha[] = [];
  const erro = { message: "falha simulada do banco" };

  const tabela = (nome: string) => (nome === "tenant_wallet_ledger" ? carteira : linhas);

  const admin = {
    from: (nome: string) => {
      const filtros: [string, unknown][] = [];
      const casa = (l: Linha) => filtros.every(([c, v]) => l[c] === v);
      return {
        select: () => {
          const q = {
            eq: (c: string, v: unknown) => (filtros.push([c, v]), q),
            maybeSingle: async () => {
              const falhou =
                (nome === "broadcast_recipients" && falhar === "ler_destinatario") ||
                (nome === "tenant_wallet_ledger" && falhar === "ler_debito");
              if (falhou) return { data: null, error: erro };
              return { data: tabela(nome).find(casa) ?? null, error: null };
            },
          };
          return q;
        },
        update: (patch: Linha) => {
          const executar = async () => {
            const falhou =
              (falhar === "gravar_falhou" && patch.status === "falhou") ||
              (falhar === "gravar_estornada" && patch.status === "estornada") ||
              (falhar === "limpar_preco" && "preco_cents" in patch);
            if (falhou) return { data: null, error: erro };
            const alvo = tabela(nome).filter(casa);
            for (const l of alvo) Object.assign(l, patch);
            if (alvo.length > 0) updates.push(patch);
            return { data: null, error: null };
          };
          const q = {
            eq: (c: string, v: unknown) => (filtros.push([c, v]), q),
            then: (ok: (r: unknown) => unknown, nok: (e: unknown) => unknown) => executar().then(ok, nok),
          };
          return q;
        },
        insert: async (nova: Linha) => {
          const repetida = carteira.some(
            (l) =>
              l.organization_id === nova.organization_id &&
              l.ref_kind === nova.ref_kind &&
              l.ref_id === nova.ref_id,
          );
          if (repetida) return { data: null, error: { code: "23505", message: "duplicate key" } };
          carteira.push({ id: `lanc-${carteira.length + 1}`, ...nova });
          return { data: null, error: null };
        },
      };
    },
  } as never;

  const estornos = () => carteira.filter((l) => l.tipo === "estorno");
  return { admin, updates, linha: linhas[0] as Linha, carteira, estornos };
}

const ENTRADA = {
  organizationId: ORG,
  externalId: WAMID,
  statusDaMeta: "delivered",
};

describe("o que não é disparo passa reto", () => {
  it("status que não nos interessa nem consulta o banco", async () => {
    const { admin, updates } = bancoFalso(null);
    const r = await aplicarDesfechoNaCampanha(admin, { ...ENTRADA, statusDaMeta: "deleted" });
    expect(r).toBe("nao_e_disparo");
    expect(updates).toHaveLength(0);
  });

  it("conversa normal do inbox não vira linha de campanha", async () => {
    const { admin, updates } = bancoFalso(null);
    expect(
      await aplicarDesfechoNaCampanha(admin, ENTRADA),
      "a maior parte do tráfego NÃO é disparo — este caminho é um a mais, não o único",
    ).toBe("nao_e_disparo");
    expect(updates).toHaveLength(0);
  });
});

describe("a escada sobe no banco", () => {
  it("enviada → entregue grava", async () => {
    const { admin, updates } = bancoFalso({ id: "d1", status: "enviada", preco_cents: 12 });
    expect(await aplicarDesfechoNaCampanha(admin, ENTRADA)).toBe("atualizado");
    expect(updates[0]).toMatchObject({ status: "entregue" });
  });

  it("entrega atrasada depois da leitura NÃO grava nada", async () => {
    const { admin, updates } = bancoFalso({ id: "d1", status: "lida", preco_cents: 12 });
    expect(
      await aplicarDesfechoNaCampanha(admin, ENTRADA),
      "a Meta não garante a ordem; aceitar o atrasado mostraria 'entregue' a quem já leu",
    ).toBe("sem_mudanca");
    expect(updates).toHaveLength(0);
  });
});

describe("falhou depois de cobrada devolve o dinheiro", () => {
  const FALHA = { ...ENTRADA, statusDaMeta: "failed" };

  it("grava falhou, estorna e SÓ ENTÃO marca estornada", async () => {
    estornar.mockReset().mockResolvedValue(true);
    const { admin, updates } = bancoFalso({ id: "d1", status: "enviada", preco_cents: 12 });

    expect(await aplicarDesfechoNaCampanha(admin, FALHA)).toBe("estornado");

    expect(estornar).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ recipientId: "d1", precoCents: 12 }),
    );
    expect(
      updates.map((u) => u.status),
      "`estornada` é o estado FINAL: parar em `falhou` deixaria indistinguível 'falhou e devolvemos' de 'falhou e o cliente pagou'",
    ).toEqual(["falhou", "estornada"]);
  });

  it("estorno que NÃO deu certo não mente dizendo que devolveu", async () => {
    estornar.mockReset().mockResolvedValue(false);
    const { admin, updates } = bancoFalso({ id: "d1", status: "enviada", preco_cents: 12 });

    expect(
      await aplicarDesfechoNaCampanha(admin, FALHA),
      "marcar `estornada` sem o crédito ter entrado é a plataforma mentindo sobre o extrato",
    ).toBe("atualizado");
    expect(updates.map((u) => u.status)).toEqual(["falhou"]);
  });

  it("mensagem grátis (preço zero) falha sem estorno — não há o que devolver", async () => {
    estornar.mockReset();
    const { admin, updates } = bancoFalso({ id: "d1", status: "enviada", preco_cents: 0 });

    expect(await aplicarDesfechoNaCampanha(admin, FALHA)).toBe("atualizado");
    expect(estornar, "estorno de zero seria lançamento de nada no extrato").not.toHaveBeenCalled();
    expect(updates.map((u) => u.status)).toEqual(["falhou"]);
  });

  it("a MESMA falha chegando duas vezes não estorna duas vezes", async () => {
    estornar.mockReset().mockResolvedValue(true);
    const { admin, updates } = bancoFalso({ id: "d1", status: "estornada", preco_cents: 12 });

    expect(
      await aplicarDesfechoNaCampanha(admin, FALHA),
      "a Meta reentrega em backoff: sem esta trava, o cliente receberia crédito a cada reentrega",
    ).toBe("sem_mudanca");
    expect(estornar).not.toHaveBeenCalled();
    expect(updates).toHaveLength(0);
  });

  it("o estorno de verdade entra na carteira uma vez, com o preço da linha", async () => {
    const { admin, linha, estornos } = bancoFalso({ id: "d1", status: "enviada", preco_cents: 12 });

    expect(await aplicarDesfechoNaCampanha(admin, FALHA)).toBe("estornado");
    expect(estornos()).toEqual([
      expect.objectContaining({ organization_id: ORG, amount_cents: 12, ref_id: "d1:estorno" }),
    ]);
    expect(linha.status).toBe("estornada");
  });
});

describe("só se devolve o que foi cobrado", () => {
  const FALHA = { ...ENTRADA, statusDaMeta: "failed" };

  it("linha com preço e sem débito: nenhum estorno, o preço vira nulo, a linha fica falhou", async () => {
    const { admin, linha, estornos } = bancoFalso(
      { id: "d1", status: "enviada", preco_cents: 12 },
      { debitado: false },
    );

    expect(await aplicarDesfechoNaCampanha(admin, FALHA)).toBe("atualizado");
    expect(
      estornos(),
      "o motor grava o preço ANTES de cobrar: com o débito falhando, estornar pelo preço dá ao cliente um crédito que ele nunca pagou",
    ).toHaveLength(0);
    expect(estornar).not.toHaveBeenCalled();
    expect(linha.preco_cents, "a coluna diz: nulo enquanto não foi cobrada").toBeNull();
    expect(linha.status).toBe("falhou");
    expect(logger.warn).toHaveBeenCalledWith(
      "[broadcast] falhou sem débito: nada a devolver",
      expect.objectContaining({ recipient_id: "d1" }),
    );
  });

  it("estornarSeCobrada duas vezes na mesma linha: um lançamento só", async () => {
    const { admin, linha, estornos } = bancoFalso({ id: "d1", status: "falhou", preco_cents: 12 });
    const pedido = { organizationId: ORG, recipientId: "d1", precoCents: 12 };

    expect(await estornarSeCobrada(admin, pedido)).toBe("estornado");
    expect(
      await estornarSeCobrada(admin, pedido),
      "o repetido bate no índice único da carteira, e o dinheiro já voltou",
    ).toBe("estornado");
    expect(estornos()).toHaveLength(1);
    expect(linha.status).toBe("estornada");
  });

  it("preço zero não confere nem limpa nada", async () => {
    const { admin, updates } = bancoFalso({ id: "d1", status: "falhou", preco_cents: 0 });
    expect(
      await estornarSeCobrada(admin, { organizationId: ORG, recipientId: "d1", precoCents: 0 }),
    ).toBe("sem_debito");
    expect(updates).toHaveLength(0);
  });
});

describe("o banco que falha no meio vira erro, nunca outra coisa", () => {
  const FALHA = { ...ENTRADA, statusDaMeta: "failed" };

  it("a leitura do destinatário falha: erro, nenhuma escrita, nenhum estorno", async () => {
    const { admin, updates, carteira } = bancoFalso(
      { id: "d1", status: "enviada", preco_cents: 12 },
      { falhar: "ler_destinatario" },
    );

    expect(
      await aplicarDesfechoNaCampanha(admin, FALHA),
      "responder 'não é disparo' faria o webhook dar 200, a Meta não mandaria de novo, e o desfecho sumiria sem rastro",
    ).toBe("erro");
    expect(updates).toHaveLength(0);
    expect(estornar).not.toHaveBeenCalled();
    expect(carteira).toHaveLength(1);
    expect(logger.error).toHaveBeenCalledWith(
      "[broadcast] não consegui ler o destinatário do desfecho",
      expect.objectContaining({ organization_id: ORG, external_id: WAMID, status_da_meta: "failed" }),
    );
  });

  it("a escrita do falhou falha: erro, nenhum estorno", async () => {
    const { admin, linha, estornos } = bancoFalso(
      { id: "d1", status: "enviada", preco_cents: 12 },
      { falhar: "gravar_falhou" },
    );

    expect(
      await aplicarDesfechoNaCampanha(admin, FALHA),
      "estorno só com a linha dizendo `falhou`: é por esse estado que se acha o que ficou para trás",
    ).toBe("erro");
    expect(estornar).not.toHaveBeenCalled();
    expect(estornos()).toHaveLength(0);
    expect(linha.status).toBe("enviada");
  });

  it("a leitura do débito falha: nenhum estorno, a linha fica falhou com o preço", async () => {
    const { admin, linha, estornos } = bancoFalso(
      { id: "d1", status: "enviada", preco_cents: 12 },
      { falhar: "ler_debito" },
    );

    expect(await aplicarDesfechoNaCampanha(admin, FALHA)).toBe("atualizado");
    expect(estornar).not.toHaveBeenCalled();
    expect(estornos()).toHaveLength(0);
    expect(linha.status).toBe("falhou");
    expect(linha.preco_cents, "o preço fica: é por ele que a varredura refaz o estorno").toBe(12);
    expect(logger.error).toHaveBeenCalled();
  });

  it("a limpeza do preço sem débito falha: erro, a linha fica falhou com o preço", async () => {
    const { admin, linha, estornos } = bancoFalso(
      { id: "d1", status: "falhou", preco_cents: 12 },
      { debitado: false, falhar: "limpar_preco" },
    );

    expect(
      await estornarSeCobrada(admin, { organizationId: ORG, recipientId: "d1", precoCents: 12 }),
    ).toBe("erro");
    expect(estornos()).toHaveLength(0);
    expect(linha.preco_cents).toBe(12);
  });

  it("a escrita do estornada falha: um estorno só, a linha fica falhou, e a resposta é estornado", async () => {
    const { admin, linha, estornos } = bancoFalso(
      { id: "d1", status: "falhou", preco_cents: 12 },
      { falhar: "gravar_estornada" },
    );

    expect(
      await estornarSeCobrada(admin, { organizationId: ORG, recipientId: "d1", precoCents: 12 }),
      "o dinheiro voltou; a linha se acerta depois",
    ).toBe("estornado");
    expect(estornos()).toHaveLength(1);
    expect(linha.status).toBe("falhou");
    expect(logger.error).toHaveBeenCalled();
  });
});

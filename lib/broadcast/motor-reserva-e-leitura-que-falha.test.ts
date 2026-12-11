/**
 * FORK MIA (D21) — CADA DESTINATÁRIO RECEBE NO MÁXIMO UMA VEZ, E NENHUMA
 * LEITURA QUE FALHA CONCLUI, PAUSA OU REENVIA.
 *
 * O motor lia o próximo `pendente`, enviava e só depois marcava `enviada`, sem
 * olhar o erro da marca. Com a marca falhando, a linha continuava `pendente` e
 * a volta seguinte mandava de novo (até 50 vezes na rodada). Duas rodadas ao
 * mesmo tempo liam o mesmo `pendente` e mandavam as duas. E as leituras que
 * falhavam viravam "fila vazia" (concluía a campanha com gente na fila) ou
 * "saldo zero" (pausava dizendo ao cliente que o saldo acabou).
 *
 * O banco aqui é o `postgrestComTeto` (filtra de verdade por `status` e grava
 * de verdade), embrulhado para falhar na operação que o caso escolhe. Dado
 * fictício: telefones `+55 31 90000000x`.
 *
 *     npx vitest run lib/broadcast/motor-reserva-e-leitura-que-falha.test.ts
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/logger", () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }));

import { rodarCampanha, type CampanhaEmCurso } from "@/lib/broadcast/motor";
import { logger } from "@/lib/logger";
import { postgrestComTeto, type Linha } from "@/tests/helpers/postgrest-com-teto";

const ORG = "33333333-3333-4333-8333-333333333333";
const CAMPANHA: CampanhaEmCurso = {
  id: "disparo-d21",
  organization_id: ORG,
  template_name: "modelo_de_teste",
  template_language: "pt_BR",
  valores_padrao: {},
  preco_cents: 20,
};

type Operacao =
  | "ler_extrato"
  | "debitar"
  | "conferir_debito"
  | "ler_proximo"
  | "contar"
  | "reservar"
  | "completar"
  | "marcar_falhou"
  | "anular_preco";

interface Passos {
  tabela: string;
  select: boolean;
  head: boolean;
  insert: boolean;
  update: Linha | null;
  eqs: Record<string, unknown>;
}

function classificar(p: Passos): Operacao {
  if (p.tabela === "tenant_wallet_ledger") {
    if (p.insert) return "debitar";
    return "ref_id" in p.eqs ? "conferir_debito" : "ler_extrato";
  }
  if (p.update) {
    if ("external_id" in p.update) return "completar";
    if (p.update.status === "falhou") return "marcar_falhou";
    if ("preco_cents" in p.update) return "anular_preco";
    return "reservar";
  }
  return p.head ? "contar" : "ler_proximo";
}

/**
 * O `postgrestComTeto` com uma porta: antes de cada pedido chegar ao banco,
 * `falhar` decide se ele volta com erro (e nada é gravado), e `antes` pode
 * mexer nas tabelas (para simular outra rodada que chegou primeiro).
 */
function bancoQueFalha(
  fila: Linha[],
  opcoes: {
    falhar?: (op: Operacao, p: Passos) => boolean;
    /** Grava de verdade e devolve erro mesmo assim (a resposta que se perde). */
    gravarEFalhar?: (op: Operacao, p: Passos) => boolean;
    antes?: (op: Operacao, p: Passos, tabelas: Record<string, Linha[]>) => void;
  } = {},
) {
  const banco = postgrestComTeto({
    tenant_wallet_ledger: [
      { id: "credito", organization_id: ORG, tipo: "credito", amount_cents: 10_000, occurred_at: "2026-09-01T12:00:00.000Z" },
    ],
    broadcast_recipients: fila,
  });
  const operacoes: Operacao[] = [];

  const cliente = {
    from(tabela: string) {
      const passos: Passos = { tabela, select: false, head: false, insert: false, update: null, eqs: {} };
      let real: Record<string, unknown> = banco.cliente.from(tabela) as never;

      const terminar = (nome: "then" | "maybeSingle" | "single") => {
        const op = classificar(passos);
        operacoes.push(op);
        opcoes.antes?.(op, passos, banco.tabelas);
        if (opcoes.falhar?.(op, passos)) {
          const r = { data: null, error: { message: `falha simulada: ${op}` }, count: null };
          return nome === "then"
            ? (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => Promise.resolve(r).then(res, rej)
            : async () => r;
        }
        const f = real[nome] as (...a: unknown[]) => unknown;
        if (opcoes.gravarEFalhar?.(op, passos)) {
          const r = { data: null, error: { message: `resposta perdida: ${op}` }, count: null };
          const gravado =
            nome === "then" ? new Promise((ok) => f.call(real, ok)) : (f.call(real) as Promise<unknown>);
          return nome === "then"
            ? (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => gravado.then(() => r).then(res, rej)
            : async () => gravado.then(() => r);
        }
        return f.bind(real);
      };

      const proxy: Record<string, unknown> = new Proxy(
        {},
        {
          get(_alvo, nome) {
            if (nome === "then" || nome === "maybeSingle" || nome === "single") return terminar(nome);
            if (typeof nome === "symbol") return undefined;
            return (...args: unknown[]) => {
              if (nome === "select") {
                passos.select = true;
                passos.head = (args[1] as { head?: boolean } | undefined)?.head === true;
              }
              if (nome === "insert") passos.insert = true;
              if (nome === "update") passos.update = args[0] as Linha;
              if (nome === "eq") passos.eqs[args[0] as string] = args[1];
              real = (real[nome] as (...a: unknown[]) => Record<string, unknown>)(...args);
              return proxy;
            };
          },
        },
      );
      return proxy;
    },
  };

  return { cliente: cliente as never, banco, operacoes };
}

function naFila(quantos: number): Linha[] {
  return Array.from({ length: quantos }, (_, i) => ({
    id: `destinatario-${i}`,
    organization_id: ORG,
    broadcast_id: CAMPANHA.id,
    contact_id: null,
    phone_e164: `+553190000000${i}`,
    valores: {},
    status: "pendente",
  }));
}

function enviarQueConta() {
  return vi.fn(async (_input: { to: string }) => "wamid.teste");
}

function chamadasPorTelefone(enviar: ReturnType<typeof enviarQueConta>): Record<string, number> {
  const contagem: Record<string, number> = {};
  for (const [input] of enviar.mock.calls) contagem[input.to] = (contagem[input.to] ?? 0) + 1;
  return contagem;
}

const debitos = (banco: ReturnType<typeof postgrestComTeto>) =>
  banco.tabelas.tenant_wallet_ledger!.filter((l) => l.tipo === "debito");

describe("cada destinatário recebe no máximo uma vez", () => {
  it("completar falha em todos: 3 na fila, 3 envios (um por telefone) e 3 débitos", async () => {
    const { cliente, banco } = bancoQueFalha(naFila(3), { falhar: (op) => op === "completar" });
    const enviar = enviarQueConta();

    const r = await rodarCampanha(cliente, CAMPANHA, { enviar, qualidade: async () => "GREEN" }, 50);

    expect(
      chamadasPorTelefone(enviar),
      "a marca que falhou deixou a linha pendente e o laço mandou de novo ao mesmo telefone",
    ).toEqual({ "+5531900000000": 1, "+5531900000001": 1, "+5531900000002": 1 });
    expect(r).toMatchObject({ enviadas: 3, falhas: 0, cobradoCents: 60, parou: null, restam: 0 });
    expect(debitos(banco)).toHaveLength(3);
    // A linha ficou reservada (`enviada`), só sem o id da Meta.
    for (const l of banco.tabelas.broadcast_recipients!) {
      expect(l.status).toBe("enviada");
      expect(l.external_id ?? null).toBeNull();
    }
  });

  it("duas rodadas ao mesmo tempo sobre a mesma fila: cada telefone recebe uma vez", async () => {
    const { cliente, banco } = bancoQueFalha(naFila(4));
    const enviar = enviarQueConta();
    // Cede a vez entre um envio e outro, para as duas rodadas se intercalarem.
    const espacar = () => new Promise<void>((r) => setTimeout(r, 0));

    const [a, b] = await Promise.all([
      rodarCampanha(cliente, CAMPANHA, { enviar, qualidade: async () => "GREEN", espacar }, 50),
      rodarCampanha(cliente, CAMPANHA, { enviar, qualidade: async () => "GREEN", espacar }, 50),
    ]);

    expect(
      chamadasPorTelefone(enviar),
      "as duas rodadas leram o mesmo pendente e mandaram as duas",
    ).toEqual({ "+5531900000000": 1, "+5531900000001": 1, "+5531900000002": 1, "+5531900000003": 1 });
    expect(a.enviadas + b.enviadas).toBe(4);
    expect(debitos(banco)).toHaveLength(4);
  });

  it("a reserva falha: não envia, a rodada para e a linha continua pendente", async () => {
    const { cliente, banco } = bancoQueFalha(naFila(2), { falhar: (op) => op === "reservar" });
    const enviar = enviarQueConta();

    const r = await rodarCampanha(cliente, CAMPANHA, { enviar, qualidade: async () => "GREEN" }, 50);

    expect(enviar).not.toHaveBeenCalled();
    expect(r).toMatchObject({ enviadas: 0, falhas: 0, parou: null, restam: 2 });
    expect(banco.tabelas.broadcast_recipients!.map((l) => l.status)).toEqual(["pendente", "pendente"]);
    expect(debitos(banco)).toHaveLength(0);
  });

  it("a reserva não acha a linha (outra rodada reservou antes): não envia para ela e segue para a próxima", async () => {
    const { cliente } = bancoQueFalha(naFila(2), {
      antes: (op, p, tabelas) => {
        if (op !== "reservar" || p.eqs.id !== "destinatario-0") return;
        // A outra rodada chegou primeiro entre a leitura e a reserva.
        const linha = tabelas.broadcast_recipients!.find((l) => l.id === "destinatario-0")!;
        linha.status = "enviada";
      },
    });
    const enviar = enviarQueConta();

    const r = await rodarCampanha(cliente, CAMPANHA, { enviar, qualidade: async () => "GREEN" }, 50);

    expect(chamadasPorTelefone(enviar)).toEqual({ "+5531900000001": 1 });
    expect(r).toMatchObject({ enviadas: 1, restam: 0 });
  });
});

describe("nenhuma leitura que falha conclui, pausa ou reenvia", () => {
  it("a leitura do próximo falha: nada enviado, e restam vem da contagem", async () => {
    const { cliente } = bancoQueFalha(naFila(3), { falhar: (op) => op === "ler_proximo" });
    const enviar = enviarQueConta();

    const r = await rodarCampanha(cliente, CAMPANHA, { enviar, qualidade: async () => "GREEN" }, 50);

    expect(enviar).not.toHaveBeenCalled();
    expect(r, "a leitura que falhou virou 'fila vazia'").toMatchObject({ enviadas: 0, parou: null, restam: 3 });
    expect(logger.error, "a leitura que falhou passou calada, como se a fila estivesse vazia").toHaveBeenCalledWith(
      "[broadcast] não consegui ler o próximo destinatário",
      expect.objectContaining({ broadcast_id: CAMPANHA.id }),
    );
  });

  it("a contagem falha: restam null, e a rota não conclui", async () => {
    const { cliente } = bancoQueFalha(naFila(2), { falhar: (op) => op === "contar" });

    const r = await rodarCampanha(cliente, CAMPANHA, { enviar: enviarQueConta(), qualidade: async () => "GREEN" }, 50);

    expect(r.enviadas).toBe(2);
    expect(r.restam, "contagem que falhou virou 'restam: 0' e concluiria a campanha").toBeNull();
  });

  it("o extrato não foi lido: nada enviado, sem pausar e sem escrever na fila", async () => {
    const { cliente, banco } = bancoQueFalha(naFila(2), { falhar: (op) => op === "ler_extrato" });
    const enviar = enviarQueConta();

    const r = await rodarCampanha(cliente, CAMPANHA, { enviar, qualidade: async () => "GREEN" }, 50);

    expect(enviar).not.toHaveBeenCalled();
    expect(r, "saldo que não foi lido pausou com 'saldo acabou'").toEqual({
      enviadas: 0,
      falhas: 0,
      cobradoCents: 0,
      parou: null,
      restam: null,
    });
    expect(banco.escritas.filter((e) => e.tabela === "broadcast_recipients")).toHaveLength(0);
  });

  it("a Meta recusa: falhou com o motivo, e nenhum débito", async () => {
    const { cliente, banco } = bancoQueFalha(naFila(1));

    const r = await rodarCampanha(
      cliente,
      CAMPANHA,
      {
        enviar: async () => {
          throw new Error("meta_131047: fora da janela");
        },
        qualidade: async () => "GREEN",
      },
      50,
    );

    expect(r).toMatchObject({ enviadas: 0, falhas: 1, cobradoCents: 0, restam: 0 });
    const linha = banco.tabelas.broadcast_recipients![0]!;
    expect(linha.status).toBe("falhou");
    expect(String(linha.erro)).toContain("131047");
    expect(linha.enviado_em ?? null, "a recusa ficou com a hora de envio que a reserva gravou").toBeNull();
    expect(debitos(banco)).toHaveLength(0);
  });

  it("a Meta recusa e a escrita do falhou falha: a linha fica enviada, sem id e sem débito", async () => {
    const { cliente, banco } = bancoQueFalha(naFila(1), { falhar: (op) => op === "marcar_falhou" });
    const enviar = vi.fn(async (_input: { to: string }): Promise<string> => {
      throw new Error("meta_131047: fora da janela");
    });

    const r = await rodarCampanha(cliente, CAMPANHA, { enviar, qualidade: async () => "GREEN" }, 50);

    expect(enviar, "a linha voltou à fila e foi tentada de novo").toHaveBeenCalledTimes(1);
    expect(r).toMatchObject({ enviadas: 0, falhas: 1, cobradoCents: 0, restam: 0 });
    const linha = banco.tabelas.broadcast_recipients![0]!;
    expect(linha.status).toBe("enviada");
    expect(linha.external_id ?? null).toBeNull();
    expect(debitos(banco)).toHaveLength(0);
    expect(logger.error).toHaveBeenCalledWith(
      "[broadcast] não consegui marcar a recusa da Meta",
      expect.objectContaining({ broadcast_id: CAMPANHA.id, recipient_id: "destinatario-0" }),
    );
  });
});

describe("o débito que falha para a rodada (D24)", () => {
  it("o débito falha: 3 na fila, 1 envio, a linha não cobrada, parou null e restam 2", async () => {
    const { cliente, banco } = bancoQueFalha(naFila(3), { falhar: (op) => op === "debitar" });
    const enviar = enviarQueConta();

    const r = await rodarCampanha(cliente, CAMPANHA, { enviar, qualidade: async () => "GREEN" }, 50);

    expect(enviar, "o motor seguiu mandando sem cobrar: a plataforma paga a Meta e o cliente não paga").toHaveBeenCalledTimes(1);
    expect(r).toEqual({ enviadas: 1, falhas: 0, cobradoCents: 0, parou: null, restam: 2 });
    const [primeira, ...resto] = banco.tabelas.broadcast_recipients!;
    expect(primeira!.status, "a mensagem saiu: a linha continua enviada").toBe("enviada");
    expect(primeira!.external_id).toBe("wamid.teste");
    expect(primeira!.preco_cents ?? null, "o preço do 'completa' dizia 'cobrada' sem débito").toBeNull();
    expect(resto.map((l) => l.status)).toEqual(["pendente", "pendente"]);
    expect(debitos(banco)).toHaveLength(0);
    expect(logger.error).toHaveBeenCalledWith(
      "[broadcast] o débito falhou: a rodada para",
      expect.objectContaining({ broadcast_id: CAMPANHA.id, recipient_id: "destinatario-0" }),
    );
  });

  it("o débito falha e a anulação do preço também: a rodada para do mesmo jeito, e o caso vai ao log", async () => {
    const { cliente, banco } = bancoQueFalha(naFila(2), {
      falhar: (op) => op === "debitar" || op === "anular_preco",
    });
    const enviar = enviarQueConta();

    const r = await rodarCampanha(cliente, CAMPANHA, { enviar, qualidade: async () => "GREEN" }, 50);

    expect(enviar).toHaveBeenCalledTimes(1);
    expect(r).toMatchObject({ enviadas: 1, parou: null, restam: 1 });
    expect(banco.tabelas.broadcast_recipients![0]!.preco_cents).toBe(20);
    expect(logger.error).toHaveBeenCalledWith(
      "[broadcast] o débito falhou e não consegui anular o preço da linha",
      expect.objectContaining({ recipient_id: "destinatario-0" }),
    );
  });

  it("o débito grava, mas a resposta volta com erro: a carteira manda, a linha fica cobrada e a rodada segue", async () => {
    const { cliente, banco } = bancoQueFalha(naFila(3), {
      gravarEFalhar: (op) => op === "debitar",
    });
    const enviar = enviarQueConta();

    const r = await rodarCampanha(cliente, CAMPANHA, { enviar, qualidade: async () => "GREEN" }, 50);

    expect(enviar, "o erro da resposta parou a rodada com o débito na carteira").toHaveBeenCalledTimes(3);
    expect(r).toEqual({ enviadas: 3, falhas: 0, cobradoCents: 60, parou: null, restam: 0 });
    expect(debitos(banco)).toHaveLength(3);
    for (const l of banco.tabelas.broadcast_recipients!) {
      expect(l.preco_cents, "a linha ficou 'não cobrada' com o débito na carteira").toBe(20);
    }
    expect(logger.warn).toHaveBeenCalledWith(
      "[broadcast] o débito voltou com erro, mas está na carteira: conta como cobrada",
      expect.objectContaining({ recipient_id: "destinatario-0" }),
    );
  });

  it("o débito falha e a conferência na carteira também: anula o preço e para, e as duas falhas vão ao log", async () => {
    const { cliente, banco } = bancoQueFalha(naFila(2), {
      falhar: (op) => op === "debitar" || op === "conferir_debito",
    });
    const enviar = enviarQueConta();

    const r = await rodarCampanha(cliente, CAMPANHA, { enviar, qualidade: async () => "GREEN" }, 50);

    expect(enviar).toHaveBeenCalledTimes(1);
    expect(r).toEqual({ enviadas: 1, falhas: 0, cobradoCents: 0, parou: null, restam: 1 });
    expect(banco.tabelas.broadcast_recipients![0]!.preco_cents ?? null).toBeNull();
    expect(logger.error).toHaveBeenCalledWith(
      "[broadcast] débito falhou",
      expect.objectContaining({ recipient_id: "destinatario-0", erro_ao_conferir: "falha simulada: conferir_debito" }),
    );
  });
});

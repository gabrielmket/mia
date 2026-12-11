import { beforeEach, describe, expect, it, vi } from "vitest";

import { GET } from "@/app/api/v1/cron/varredura-de-avisos/route";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";

/**
 * O cron das horas cheias que fecha na Central o aviso que deixou de valer
 * (`app/api/v1/cron/varredura-de-avisos/route.ts`, MIA-655).
 *
 * O registro `como-cada-aviso-fecha.ts` tem teste próprio; este prende o que a
 * ROTA faz com ele: fecha o que deixou de valer, não fecha o que ainda vale,
 * nunca toca o aviso de decisão, e não trava quando um tipo passa do muro do
 * Kong. O id viaja na URL do `.in()`, e o Kong 2.8.1 responde 414 a partir de
 * 187 ids (`app/api/v1/cold-call/route.test.ts`). Antes dos lotes, 187 avisos de
 * um tipo para fechar na mesma rodada davam erro no `update`, a rodada seguinte
 * pegava os mesmos e caía de novo: o tipo parava de fechar para sempre, calado.
 */

vi.mock("@/lib/env", () => ({ env: { INTERNAL_CRON_SECRET: "segredo-de-teste", INTERNAL_SECRET: "" } }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() } }));

/** O muro medido do Kong 2.8.1: a partir daqui a URL passa de 8.192 B e volta 414. */
const MURO_DO_KONG = 187;
const DIA = 24 * 60 * 60 * 1000;

type Linha = Record<string, unknown>;
type Resposta = { data: Linha[] | null; error: { message: string } | null };
type Operacao = "select" | "update";

/**
 * Um PostgREST de mentira que filtra de verdade, aplica o `update` nas linhas
 * que passam no filtro e recusa `.in()` grande como o Kong. Cópia adaptada do
 * `bancoFalso` de `app/api/v1/cold-call/route.test.ts` (com `update`, `neq`,
 * `lt` e `limit`), sem importar de lá.
 */
function bancoFalso(
  tabelas: Record<string, Linha[]>,
  opcoes: {
    /** Chamado no momento em que a consulta chega ao banco, antes de responder. */
    aoExecutar?: (tabela: string, op: Operacao) => void;
    /** Devolve true para a consulta responder com erro, como uma queda. */
    falha?: (tabela: string, op: Operacao) => boolean;
  } = {},
) {
  const tamanhosDoIn: Record<string, number[]> = {};
  const executadas: Array<{ tabela: string; op: Operacao }> = [];
  const from = (tabela: string) => {
    const filtros: Array<(l: Linha) => boolean> = [];
    let recusada = false;
    let patch: Linha | null = null;
    let teto = Number.POSITIVE_INFINITY;
    const executar = (): Resposta => {
      const op: Operacao = patch ? "update" : "select";
      executadas.push({ tabela, op });
      opcoes.aoExecutar?.(tabela, op);
      if (recusada) return { data: null, error: { message: "414 Request-URI Too Large" } };
      if (opcoes.falha?.(tabela, op)) return { data: null, error: { message: "fetch failed" } };
      const alvo = (tabelas[tabela] ?? []).filter((l) => filtros.every((f) => f(l)));
      if (patch) {
        for (const l of alvo) Object.assign(l, patch);
        return { data: alvo.map((l) => ({ ...l })), error: null };
      }
      return { data: alvo.slice(0, teto).map((l) => ({ ...l })), error: null };
    };
    const consulta = {
      select: () => consulta,
      update: (valores: Linha) => {
        patch = valores;
        return consulta;
      },
      order: () => consulta,
      limit: (n: number) => {
        teto = n;
        return consulta;
      },
      eq: (coluna: string, valor: unknown) => {
        filtros.push((l) => l[coluna] === valor);
        return consulta;
      },
      neq: (coluna: string, valor: unknown) => {
        filtros.push((l) => l[coluna] !== null && l[coluna] !== valor);
        return consulta;
      },
      lt: (coluna: string, valor: string) => {
        filtros.push((l) => String(l[coluna]) < valor);
        return consulta;
      },
      in: (coluna: string, valores: readonly unknown[]) => {
        (tamanhosDoIn[tabela] ??= []).push(valores.length);
        if (valores.length >= MURO_DO_KONG) recusada = true;
        filtros.push((l) => valores.includes(l[coluna]));
        return consulta;
      },
      then: <R>(resolver: (r: Resposta) => R, rejeitar?: (e: unknown) => R) =>
        Promise.resolve()
          .then(executar)
          .then(resolver, rejeitar),
    };
    return consulta;
  };
  return { from, tamanhosDoIn, executadas };
}

const uuid = (prefixo: number, i: number) =>
  `${String(prefixo).padStart(8, "0")}-0000-4000-8000-${String(i).padStart(12, "0")}`;

const ORG = uuid(9, 1);
let sequencia = 0;

/** Um aviso aberto, criado `idadeEmDias` atrás. */
function aviso(kind: string, campos: Linha = {}, idadeEmDias = 1): Linha {
  sequencia += 1;
  return {
    id: uuid(1, sequencia),
    organization_id: ORG,
    kind,
    ref_kind: null,
    ref_id: null,
    status: "open",
    resolved_at: null,
    created_at: new Date(Date.now() - idadeEmDias * DIA).toISOString(),
    ...campos,
  };
}

function pedido(segredo: string | null = "segredo-de-teste") {
  const headers = new Headers(segredo ? { authorization: `Bearer ${segredo}` } : {});
  return { headers } as never;
}

async function rodar(banco: ReturnType<typeof bancoFalso>) {
  vi.mocked(createAdminClient).mockReturnValue(banco as never);
  const resposta = await GET(pedido());
  const corpo = (await resposta.json()) as { data?: { fechados: Record<string, number> } };
  return { status: resposta.status, fechados: corpo.data?.fechados ?? {} };
}

const statusDe = (tabelas: Record<string, Linha[]>, id: unknown) =>
  tabelas.agent_inbox_items!.find((a) => a.id === id)!.status;

beforeEach(() => {
  vi.clearAllMocks();
  sequencia = 0;
});

describe("sem o segredo do cron", () => {
  it("responde 403 e nada é lido", async () => {
    const banco = bancoFalso({ agent_inbox_items: [aviso("job_dead")] });
    vi.mocked(createAdminClient).mockReturnValue(banco as never);

    const semSegredo = await GET(pedido(null));
    const segredoErrado = await GET(pedido("outro"));

    expect(semSegredo.status).toBe(403);
    expect(segredoErrado.status).toBe(403);
    expect(createAdminClient).not.toHaveBeenCalled();
    expect(banco.executadas).toEqual([]);
  });
});

describe("por condição", () => {
  it("handoff: fecha o da conversa assumida ou fora de pending; fica o da pendente sem dono e o da sumida", async () => {
    const conversa = (i: number, status: string, dono: string | null) => ({
      id: uuid(2, i),
      organization_id: ORG,
      status,
      assigned_to_user_id: dono,
    });
    const assumida = aviso("handoff", { ref_kind: "conversation", ref_id: uuid(2, 1) });
    const fechada = aviso("routing_unassigned", { ref_kind: "conversation", ref_id: uuid(2, 2) });
    const pendente = aviso("handoff", { ref_kind: "conversation", ref_id: uuid(2, 3) });
    const sumida = aviso("handoff", { ref_kind: "conversation", ref_id: uuid(2, 99) });
    const tabelas = {
      agent_inbox_items: [assumida, fechada, pendente, sumida],
      conversations: [conversa(1, "pending", uuid(3, 1)), conversa(2, "closed", null), conversa(3, "pending", null)],
    };

    const { status, fechados } = await rodar(bancoFalso(tabelas));

    expect(status).toBe(200);
    expect(fechados.conversa_assumida).toBe(2);
    expect(statusDe(tabelas, assumida.id)).toBe("resolved");
    expect(statusDe(tabelas, fechada.id)).toBe("resolved");
    expect(statusDe(tabelas, pendente.id)).toBe("open");
    expect(statusDe(tabelas, sumida.id)).toBe("open");
  });

  it("job_dead: fecha quando o job saiu de dead, fica quando continua dead", async () => {
    const voltou = aviso("job_dead", { ref_kind: "job_queue", ref_id: uuid(4, 1) });
    const morto = aviso("job_dead", { ref_kind: "job_queue", ref_id: uuid(4, 2) });
    const tabelas = {
      agent_inbox_items: [voltou, morto],
      job_queue: [
        { id: uuid(4, 1), status: "queued" },
        { id: uuid(4, 2), status: "dead" },
      ],
    };

    const { fechados } = await rodar(bancoFalso(tabelas));

    expect(fechados.job_de_volta).toBe(1);
    expect(statusDe(tabelas, voltou.id)).toBe("resolved");
    expect(statusDe(tabelas, morto.id)).toBe("open");
  });

  it("task_due: fecha com a tarefa done ou cancelled, fica com pending", async () => {
    const feita = aviso("task_due", { ref_kind: "task", ref_id: uuid(5, 1) });
    const cancelada = aviso("task_due", { ref_kind: "task", ref_id: uuid(5, 2) });
    const aberta = aviso("task_due", { ref_kind: "task", ref_id: uuid(5, 3) });
    const tabelas = {
      agent_inbox_items: [feita, cancelada, aberta],
      crm_tasks: [
        { id: uuid(5, 1), status: "done" },
        { id: uuid(5, 2), status: "cancelled" },
        { id: uuid(5, 3), status: "pending" },
      ],
    };

    const { fechados } = await rodar(bancoFalso(tabelas));

    expect(fechados.tarefa_encerrada).toBe(2);
    expect(statusDe(tabelas, feita.id)).toBe("resolved");
    expect(statusDe(tabelas, cancelada.id)).toBe("resolved");
    expect(statusDe(tabelas, aberta.id)).toBe("open");
  });

  it("erro na leitura da condição registra o warn com a regra e não derruba os outros tipos", async () => {
    const job = aviso("job_dead", { ref_kind: "job_queue", ref_id: uuid(4, 1) });
    const tarefa = aviso("task_due", { ref_kind: "task", ref_id: uuid(5, 1) });
    const tabelas = {
      agent_inbox_items: [job, tarefa],
      job_queue: [{ id: uuid(4, 1), status: "queued" }],
      crm_tasks: [{ id: uuid(5, 1), status: "done" }],
    };

    const { status, fechados } = await rodar(bancoFalso(tabelas, { falha: (tabela) => tabela === "job_queue" }));

    expect(status).toBe(200);
    expect(statusDe(tabelas, job.id)).toBe("open");
    expect(fechados.job_de_volta).toBeUndefined();
    expect(fechados.tarefa_encerrada).toBe(1);
    expect(vi.mocked(logger.warn)).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ regra: "job_de_volta" }),
    );
  });
});

describe("por idade e pelo teto", () => {
  it("um tipo de idade fecha depois do prazo e fica antes dele", async () => {
    // voice_call_missed vence em 7 dias no registro.
    const velho = aviso("voice_call_missed", {}, 8);
    const novo = aviso("voice_call_missed", {}, 6);
    const tabelas = { agent_inbox_items: [velho, novo] };

    const { fechados } = await rodar(bancoFalso(tabelas));

    expect(fechados["venceu:voice_call_missed"]).toBe(1);
    expect(statusDe(tabelas, velho.id)).toBe("resolved");
    expect(statusDe(tabelas, novo.id)).toBe("open");
  });

  it("um tipo com teto fecha depois do teto mesmo com a condição inavaliável", async () => {
    // handoff tem teto de 30 dias; a conversa sumiu, então a condição não fecha.
    const passou = aviso("handoff", { ref_kind: "conversation", ref_id: uuid(2, 98) }, 31);
    const dentro = aviso("handoff", { ref_kind: "conversation", ref_id: uuid(2, 99) }, 29);
    const tabelas = { agent_inbox_items: [passou, dentro], conversations: [] };

    const { fechados } = await rodar(bancoFalso(tabelas));

    expect(fechados.conversa_assumida).toBeUndefined();
    expect(fechados["teto:handoff"]).toBe(1);
    expect(statusDe(tabelas, passou.id)).toBe("resolved");
    expect(statusDe(tabelas, dentro.id)).toBe("open");
  });

  it("nenhum aviso de decisão é tocado, por mais velho que seja", async () => {
    const decisoes = ["promotion_review", "judge_unaligned", "risk_backlog_seeded", "org_reativada"].map((kind) =>
      aviso(kind, {}, 900),
    );
    const tabelas = { agent_inbox_items: [...decisoes] };

    const { fechados } = await rodar(bancoFalso(tabelas));

    expect(fechados).toEqual({});
    for (const d of decisoes) expect(statusDe(tabelas, d.id)).toBe("open");
  });
});

describe("corrida com quem fecha à mão", () => {
  it("o aviso fechado entre a leitura e a escrita não entra na contagem", async () => {
    const a = aviso("handoff", { ref_kind: "conversation", ref_id: uuid(2, 1) });
    const b = aviso("handoff", { ref_kind: "conversation", ref_id: uuid(2, 2) });
    const tabelas = {
      agent_inbox_items: [a, b],
      conversations: [
        { id: uuid(2, 1), status: "open", assigned_to_user_id: uuid(3, 1) },
        { id: uuid(2, 2), status: "open", assigned_to_user_id: uuid(3, 1) },
      ],
    };
    // Alguém fecha `b` na Central enquanto a varredura confere as conversas.
    const aoExecutar = (tabela: string) => {
      if (tabela === "conversations") Object.assign(b, { status: "dismissed" });
    };

    const { fechados } = await rodar(bancoFalso(tabelas, { aoExecutar }));

    expect(fechados.conversa_assumida).toBe(1);
    expect(statusDe(tabelas, a.id)).toBe("resolved");
    expect(statusDe(tabelas, b.id)).toBe("dismissed");
  });
});

describe("o muro do Kong", () => {
  it("300 job_dead com o job de volta à fila fecham os 300, sem `.in()` acima do muro", async () => {
    const avisos = Array.from({ length: 300 }, (_, i) => aviso("job_dead", { ref_kind: "job_queue", ref_id: uuid(4, i) }));
    const tabelas = {
      agent_inbox_items: avisos,
      job_queue: avisos.map((a) => ({ id: a.ref_id, status: "queued" })),
    };
    const banco = bancoFalso(tabelas);

    const { fechados } = await rodar(banco);

    expect(fechados.job_de_volta).toBe(300);
    expect(avisos.every((a) => a.status === "resolved")).toBe(true);
    const tamanhos = Object.values(banco.tamanhosDoIn).flat();
    expect(Math.max(...tamanhos)).toBeLessThan(MURO_DO_KONG);
  });

  it("300 avisos vencidos de um tipo de idade fecham os 300", async () => {
    const avisos = Array.from({ length: 300 }, () => aviso("voice_call_missed", {}, 10));
    const tabelas = { agent_inbox_items: avisos };
    const banco = bancoFalso(tabelas);

    const { fechados } = await rodar(banco);

    expect(fechados["venceu:voice_call_missed"]).toBe(300);
    expect(avisos.every((a) => a.status === "resolved")).toBe(true);
    expect(Math.max(...banco.tamanhosDoIn.agent_inbox_items!)).toBeLessThan(MURO_DO_KONG);
  });

  it("um lote que falha ao fechar registra o warn com a regra e conta só o que fechou", async () => {
    const avisos = Array.from({ length: 300 }, () => aviso("voice_call_missed", {}, 10));
    const tabelas = { agent_inbox_items: avisos };
    let updates = 0;
    const falha = (tabela: string, op: Operacao) => tabela === "agent_inbox_items" && op === "update" && ++updates === 2;

    const { status, fechados } = await rodar(bancoFalso(tabelas, { falha }));

    expect(status).toBe(200);
    expect(fechados["venceu:voice_call_missed"]).toBe(200);
    expect(avisos.filter((a) => a.status === "resolved")).toHaveLength(200);
    expect(vi.mocked(logger.warn)).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ regra: "venceu:voice_call_missed" }),
    );
  });
});

/**
 * FORK MIA (MIA-725) — `GET /api/v1/relatorios/exportacoes`, o registro das
 * exportações do montador, pela rota: quem vê e o nome de quem exportou.
 *
 * Era a única rota de `app/api/v1/relatorios/` sem teste. Só lê, mas decide
 * duas coisas que uma limpeza pode trocar sem vermelho nenhum:
 *  - quem vê o registro: só gestor e administrador (`contextoDaRota(…,
 *    "manager")`; a RLS da 9040 confere de novo no banco, provada em
 *    `tests/invariants/montador-de-relatorios.test.ts`);
 *  - o nome de quem exportou: vem de `nomesDaEquipe`, com o cliente de serviço,
 *    só quando ele existe e só para os ids da empresa da SESSÃO.
 *
 * Sem rede e sem banco: `contextoDaRota`, `listarExportacoes` e `nomesDaEquipe`
 * são de mentira; `respostaDaRecusa`, `idsDePessoa` e `RelatorioRecusado` são
 * os de verdade (a rota é a de verdade). Os casos seguem a ordem das guardas.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { ContextoDaRota } from "@/lib/relatorios/rota";
import type { Exportacao } from "@/lib/relatorios/servidor";

const mocks = vi.hoisted(() => ({
  contextoDaRota: vi.fn(),
  listarExportacoes: vi.fn(),
  nomesDaEquipe: vi.fn(),
  respostaDaRecusa: vi.fn(),
}));

vi.mock("@/lib/relatorios/rota", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/relatorios/rota")>();
  mocks.respostaDaRecusa.mockImplementation(real.respostaDaRecusa);
  return { ...real, contextoDaRota: mocks.contextoDaRota, respostaDaRecusa: mocks.respostaDaRecusa };
});
vi.mock("@/lib/relatorios/servidor", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/relatorios/servidor")>();
  return { ...real, listarExportacoes: mocks.listarExportacoes };
});
vi.mock("@/lib/relatorios/equipe", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/relatorios/equipe")>();
  return { ...real, nomesDaEquipe: mocks.nomesDaEquipe };
});

import { GET } from "@/app/api/v1/relatorios/exportacoes/route";
import { fail } from "@/lib/api/wrappers";
import { RelatorioRecusado } from "@/lib/relatorios/servidor";

// Academia Alfa (a empresa da sessão) e Academia Beta (a outra).
const ALFA = "00000000-0000-4000-8000-00000000a1fa";
const BETA = "00000000-0000-4000-8000-00000000be7a";
// Ana Exemplo (gestora que pede o registro) e Bruno Teste (atendente que exportou).
const ANA = "00000000-0000-4000-8000-0000000000a1";
const BRUNO = "00000000-0000-4000-8000-0000000000b1";
// Alguém que exportou e não tem nome no Auth (ou saiu da equipe).
const SEM_NOME = "00000000-0000-4000-8000-0000000000c1";

const db = { cliente: "da sessão" } as unknown as SupabaseClient;
const admin = { cliente: "de serviço" } as unknown as SupabaseClient;
const t = (s: string) => `[t] ${s}`;

function contexto(over: Partial<ContextoDaRota> = {}): ContextoDaRota {
  return {
    db,
    admin,
    quem: { organizationId: ALFA, userId: ANA, requestId: "ignorado", via: "tela" },
    role: "manager",
    idioma: "pt-BR",
    t,
    valores: true,
    funilPadrao: null,
    ...over,
  };
}

function exportacao(id: string, userId: string | null): Exportacao {
  return {
    id,
    userId,
    tipo: "relatorio",
    relatorioNome: "Matrículas do mês",
    grupo: null,
    linhas: 42,
    criadoEm: "2026-12-01T12:00:00.000Z",
  };
}

const DA_ANA = exportacao("e-1", ANA);
const DO_BRUNO = exportacao("e-2", BRUNO);
const SEM_QUEM = exportacao("e-3", null);
const DE_QUEM_NAO_TEM_NOME = exportacao("e-4", SEM_NOME);

async function corpoDe(r: Response): Promise<{ data?: { exportacoes: Array<Exportacao & { quem: string | null }> }; error?: { code: string; message: string } }> {
  return (await r.json()) as never;
}

/** O `requestId` que a rota gerou e passou a `contextoDaRota`. */
function requestIdDaRota(): string {
  return mocks.contextoDaRota.mock.calls[0]![0] as string;
}

beforeEach(() => {
  mocks.contextoDaRota.mockReset();
  mocks.listarExportacoes.mockReset();
  mocks.nomesDaEquipe.mockReset();
  mocks.respostaDaRecusa.mockClear();
  mocks.contextoDaRota.mockResolvedValue({ ok: true, ctx: contexto() });
  mocks.listarExportacoes.mockResolvedValue([]);
  mocks.nomesDaEquipe.mockResolvedValue({});
});

describe("GET /api/v1/relatorios/exportacoes — quem vê o registro", () => {
  it.each([
    ["sem sessão", 401, "unauthorized"],
    ["papel abaixo de gestor (atendente, leitor)", 403, "forbidden"],
  ])("%s: a recusa de contextoDaRota volta como está, e o registro não é lido", async (_caso, status, codigo) => {
    const recusa = fail(codigo, "recusado", status);
    mocks.contextoDaRota.mockResolvedValue({ ok: false, response: recusa });

    const r = await GET();

    expect(r).toBe(recusa);
    expect(mocks.listarExportacoes).not.toHaveBeenCalled();
    expect(mocks.nomesDaEquipe).not.toHaveBeenCalled();
  });

  it('a guarda é de gestor: contextoDaRota é chamado com "manager"', async () => {
    await GET();

    expect(mocks.contextoDaRota).toHaveBeenCalledTimes(1);
    expect(mocks.contextoDaRota).toHaveBeenCalledWith(expect.any(String), "manager");
  });

  it("gestor: o registro é lido com o cliente da sessão e a empresa da SESSÃO, nunca outra", async () => {
    mocks.listarExportacoes.mockResolvedValue([DA_ANA]);

    const r = await GET();

    expect(r.status).toBe(200);
    expect(mocks.listarExportacoes).toHaveBeenCalledTimes(1);
    expect(mocks.listarExportacoes).toHaveBeenCalledWith(db, ALFA);
    expect(mocks.listarExportacoes.mock.calls.flat()).not.toContain(BETA);
    expect(r.headers.get("X-Request-Id")).toBe(requestIdDaRota());
  });

  it("a empresa segue a sessão: na Beta, lê a Beta", async () => {
    mocks.contextoDaRota.mockResolvedValue({
      ok: true,
      ctx: contexto({ quem: { organizationId: BETA, userId: ANA, requestId: "ignorado", via: "tela" } }),
    });

    await GET();

    expect(mocks.listarExportacoes).toHaveBeenCalledWith(db, BETA);
  });
});

describe("GET /api/v1/relatorios/exportacoes — o nome de quem exportou", () => {
  it("com o cliente de serviço: quem vem do nome da equipe; sem userId ou sem nome, quem é null", async () => {
    mocks.listarExportacoes.mockResolvedValue([DA_ANA, DO_BRUNO, SEM_QUEM, DE_QUEM_NAO_TEM_NOME]);
    mocks.nomesDaEquipe.mockResolvedValue({ [ANA]: "Ana Exemplo", [BRUNO]: "Bruno Teste" });

    const r = await GET();
    const corpo = await corpoDe(r);

    expect(r.status).toBe(200);
    expect(corpo.data?.exportacoes).toEqual([
      { ...DA_ANA, quem: "Ana Exemplo" },
      { ...DO_BRUNO, quem: "Bruno Teste" },
      { ...SEM_QUEM, quem: null },
      { ...DE_QUEM_NAO_TEM_NOME, quem: null },
    ]);
  });

  it("nomesDaEquipe recebe o cliente de serviço, a empresa da sessão e só os ids do registro dela (sem nulo, sem repetir)", async () => {
    mocks.listarExportacoes.mockResolvedValue([DA_ANA, DO_BRUNO, SEM_QUEM, exportacao("e-5", BRUNO)]);

    await GET();

    expect(mocks.nomesDaEquipe).toHaveBeenCalledTimes(1);
    expect(mocks.nomesDaEquipe).toHaveBeenCalledWith(admin, ALFA, [ANA, BRUNO]);
    expect(mocks.nomesDaEquipe.mock.calls.flat()).not.toContain(BETA);
  });

  it("um nome que não é de quem exportou não vaza para outra linha", async () => {
    mocks.listarExportacoes.mockResolvedValue([DO_BRUNO]);
    mocks.nomesDaEquipe.mockResolvedValue({ [ANA]: "Ana Exemplo" });

    const corpo = await corpoDe(await GET());

    expect(corpo.data?.exportacoes).toEqual([{ ...DO_BRUNO, quem: null }]);
  });

  it("sem o cliente de serviço: todos com quem null, e nomesDaEquipe não é chamada", async () => {
    mocks.contextoDaRota.mockResolvedValue({ ok: true, ctx: contexto({ admin: null }) });
    mocks.listarExportacoes.mockResolvedValue([DA_ANA, DO_BRUNO, SEM_QUEM]);

    const r = await GET();
    const corpo = await corpoDe(r);

    expect(r.status).toBe(200);
    expect(mocks.nomesDaEquipe).not.toHaveBeenCalled();
    expect(corpo.data?.exportacoes).toEqual([
      { ...DA_ANA, quem: null },
      { ...DO_BRUNO, quem: null },
      { ...SEM_QUEM, quem: null },
    ]);
  });
});

describe("GET /api/v1/relatorios/exportacoes — erro ao ler o registro", () => {
  it("a recusa do banco vira a resposta de respostaDaRecusa, com o requestId da rota", async () => {
    const erro = new RelatorioRecusado("sem_permissao", "Você não pode mexer neste item.");
    mocks.listarExportacoes.mockRejectedValue(erro);

    const r = await GET();
    const corpo = await corpoDe(r);

    const requestId = requestIdDaRota();
    expect(mocks.respostaDaRecusa).toHaveBeenCalledTimes(1);
    expect(mocks.respostaDaRecusa).toHaveBeenCalledWith(erro, t, requestId);
    expect(r).toBe(mocks.respostaDaRecusa.mock.results[0]!.value);
    expect(r.status).toBe(403);
    expect(corpo.error).toEqual({ code: "forbidden", message: "[t] Você não pode mexer neste item." });
    expect(r.headers.get("X-Request-Id")).toBe(requestId);
    expect(mocks.nomesDaEquipe).not.toHaveBeenCalled();
  });

  it("erro que não é recusa sobe (respostaDaRecusa relança), sem virar 200 vazio", async () => {
    mocks.listarExportacoes.mockRejectedValue(new Error("conexão caiu"));

    await expect(GET()).rejects.toThrow("conexão caiu");
    expect(mocks.respostaDaRecusa).toHaveBeenCalledTimes(1);
  });
});

/**
 * FORK MIA (D22) — A ROTA DO `broadcast-worker`: o que ela faz com a campanha
 * depois da rodada, e com a leitura do canal que falha.
 *
 * O motor (`rodarCampanha`) é dublê: o que se prova aqui é a ROTA. O motor tem
 * os testes dele em `lib/broadcast/`. Antes daqui, só o módulo fora do plano
 * tinha teste nesta rota (`rotina-pula-modulo-fora-do-plano.test.ts`).
 *
 * Nenhum dado daqui é de cliente real.
 *
 *     npx vitest run tests/unit/broadcast-worker-rota.test.ts
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { argumentosLivres, bancoLivre, operacaoLivre, type CadeiaLivre } from "@/tests/helpers/banco-livre";

const ORG = "00000000-0000-4000-8000-0000000000d3";
const CREDS = {
  wabaId: "waba-ficticia",
  phoneNumberId: "numero-ficticio",
  token: "token-ficticio",
  graphVersion: "v0.0",
  origem: "session" as const,
};

const h = vi.hoisted(() => ({
  autorizado: true,
  banco: null as unknown,
  credenciais: vi.fn(),
  rodarCampanha: vi.fn(),
  refazerEstornosPendentes: vi.fn(),
  semCampanha: false,
}));

vi.mock("@/lib/auth/cron-auth", () => ({ autorizaCron: () => h.autorizado }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => h.banco }));
vi.mock("@/lib/channels/meta/credenciais-da-org", () => ({ credenciaisDaOrg: h.credenciais }));
vi.mock("@/lib/broadcast/motor", () => ({ rodarCampanha: h.rodarCampanha }));
vi.mock("@/lib/broadcast/estorno-pendente", () => ({ refazerEstornosPendentes: h.refazerEstornosPendentes }));
vi.mock("@/lib/planos-mia/modulos", () => ({
  moduloSaiuPeloPlano: vi.fn(async () => false),
  MOTIVO_MODULO_FORA_DO_PLANO: "modulo_nao_contratado",
}));

import { GET } from "@/app/api/v1/cron/broadcast-worker/route";

let statusDaCampanha: "enviando" | "agendada";
let b: ReturnType<typeof bancoLivre>;

function responder(c: CadeiaLivre) {
  if (c.tabela === "broadcasts" && operacaoLivre(c) === "select") {
    if (h.semCampanha) return { data: [] };
    return {
      data: [
        {
          id: "bc-d22",
          organization_id: ORG,
          template_name: "oferta",
          template_language: "pt_BR",
          valores_padrao: {},
          preco_cents: 12,
          status: statusDaCampanha,
          agendado_para: null,
          organizations: { status: "active" },
        },
      ],
    };
  }
  return {};
}

const escritasNaCampanha = () =>
  b.cadeias
    .filter((c) => c.tabela === "broadcasts" && operacaoLivre(c) === "update")
    .map((c) => argumentosLivres(c, "update")?.[0] as Record<string, unknown>);

const chamar = () => GET(new NextRequest("http://local.test/api/v1/cron/broadcast-worker"));

const rodada = (r: Partial<{ enviadas: number; falhas: number; cobradoCents: number; parou: string | null; restam: number | null }>) =>
  h.rodarCampanha.mockResolvedValueOnce({ enviadas: 0, falhas: 0, cobradoCents: 0, parou: null, restam: 0, ...r });

beforeEach(() => {
  vi.clearAllMocks();
  h.autorizado = true;
  statusDaCampanha = "enviando";
  b = bancoLivre(responder);
  h.banco = b.cliente;
  h.credenciais.mockReset().mockResolvedValue(CREDS);
  h.rodarCampanha.mockReset();
  h.semCampanha = false;
  h.refazerEstornosPendentes
    .mockReset()
    .mockResolvedValue({ examinadas: 0, estornadas: 0, sem_debito: 0, falhas: 0 });
});

describe("a rota do broadcast-worker", () => {
  it("sem o segredo do cron: 401, sem tocar no banco", async () => {
    h.autorizado = false;
    const resp = await chamar();
    expect(resp.status).toBe(401);
    expect(b.cadeias).toEqual([]);
  });

  it("restam 0: conclui a campanha", async () => {
    rodada({ enviadas: 3, restam: 0 });
    const resp = await chamar();
    expect(resp.status).toBe(200);
    expect(escritasNaCampanha().at(-1)).toMatchObject({ status: "concluida", motivo_da_parada: null });
    expect(escritasNaCampanha().at(-1)?.concluido_em).toEqual(expect.any(String));
  });

  it("a rodada parou: pausa com o motivo dela", async () => {
    rodada({ parou: "saldo_acabou", restam: 7 });
    await chamar();
    expect(escritasNaCampanha().at(-1)).toMatchObject({ status: "pausada", motivo_da_parada: "saldo_acabou" });
  });

  it("restam acima de 0: só carimba o updated_at", async () => {
    rodada({ enviadas: 50, restam: 120 });
    await chamar();
    const ultima = escritasNaCampanha().at(-1);
    expect(Object.keys(ultima ?? {})).toEqual(["updated_at"]);
  });

  it("agendada: vira enviando ANTES da rodada", async () => {
    statusDaCampanha = "agendada";
    let escritasQuandoRodou: Array<Record<string, unknown>> = [];
    h.rodarCampanha.mockImplementationOnce(async () => {
      escritasQuandoRodou = escritasNaCampanha();
      return { enviadas: 1, falhas: 0, cobradoCents: 12, parou: null, restam: 4 };
    });
    await chamar();
    expect(escritasQuandoRodou).toHaveLength(1);
    expect(escritasQuandoRodou[0]).toMatchObject({ status: "enviando", iniciado_em: expect.any(String) });
  });

  it("sem canal (null): pausa com sem_canal e não roda", async () => {
    h.credenciais.mockResolvedValueOnce(null);
    const corpo = (await (await chamar()).json()) as { data: { motivo: string } };
    expect(corpo.data.motivo).toBe("sem_canal");
    expect(escritasNaCampanha()).toEqual([expect.objectContaining({ status: "pausada", motivo_da_parada: "sem_canal" })]);
    expect(h.rodarCampanha).not.toHaveBeenCalled();
  });

  it("⭐ a leitura do canal falha: 500 db_error, sem pausar e sem rodar", async () => {
    h.credenciais.mockRejectedValueOnce(new Error("não consegui ler o canal oficial da organização: caiu"));
    const resp = await chamar();
    expect(resp.status).toBe(500);
    const corpo = (await resp.json()) as { error: { code: string } };
    expect(corpo.error.code).toBe("db_error");
    expect(escritasNaCampanha(), "pausar com sem_canal pararia o disparo até alguém retomar na tela").toEqual([]);
    expect(h.rodarCampanha).not.toHaveBeenCalled();
  });
});

describe("a varredura dos estornos pendentes na rota (D24)", () => {
  it("roda também quando não há campanha (nada_na_fila)", async () => {
    h.semCampanha = true;
    h.refazerEstornosPendentes.mockResolvedValueOnce({ examinadas: 2, estornadas: 1, sem_debito: 1, falhas: 0 });

    const resp = await chamar();

    expect(resp.status).toBe(200);
    const corpo = (await resp.json()) as { data: Record<string, unknown> };
    expect(corpo.data, "a varredura mudou a resposta da rota").toEqual({ rodou: false, motivo: "nada_na_fila" });
    expect(h.refazerEstornosPendentes).toHaveBeenCalledTimes(1);
    expect(h.refazerEstornosPendentes).toHaveBeenCalledWith(b.cliente);
    expect(h.rodarCampanha).not.toHaveBeenCalled();
  });

  it("⭐ a varredura que lança não muda a resposta (200 nada_na_fila)", async () => {
    h.semCampanha = true;
    h.refazerEstornosPendentes.mockRejectedValueOnce(new Error("não consegui ler os estornos pendentes do disparo: caiu"));

    const resp = await chamar();

    expect(resp.status).toBe(200);
    const corpo = (await resp.json()) as { data: Record<string, unknown> };
    expect(corpo.data).toEqual({ rodou: false, motivo: "nada_na_fila" });
  });

  it("⭐ a varredura que lança não impede a rodada quando há campanha", async () => {
    h.refazerEstornosPendentes.mockRejectedValueOnce(new Error("não consegui ler os estornos pendentes do disparo: caiu"));
    rodada({ enviadas: 3, cobradoCents: 36, restam: 0 });

    const resp = await chamar();

    expect(resp.status).toBe(200);
    expect(h.rodarCampanha).toHaveBeenCalledTimes(1);
    expect(escritasNaCampanha().at(-1)).toMatchObject({ status: "concluida" });
  });

  it("sem o segredo do cron, a varredura não roda", async () => {
    h.autorizado = false;
    await chamar();
    expect(h.refazerEstornosPendentes).not.toHaveBeenCalled();
  });
});

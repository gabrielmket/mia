// @vitest-environment node
/**
 * OBRIGAÇÕES · o "Marcar feita" que gravou responde sucesso (D20).
 *
 * `fn_mia_obrigacao_fechar_ciclo` fecha o ciclo e só DEPOIS vêm as releituras
 * (a de `marcarFeita` e a `paraATela` da rota). O defeito: uma releitura que
 * falhava virava 500, a tela mostrava o erro com o botão ainda lá, e o segundo
 * clique fechava o ciclo seguinte. O próximo vencimento pulava um período.
 *
 * Aqui:
 *  - caminho bom, e as duas releituras que falham depois de gravar: 200 com
 *    `item: null` e o `proxima_em`, auditado uma vez e um aviso no log;
 *  - as recusas de antes de gravar seguem no `respostaDoErro` de hoje;
 *  - e `marcarFeita` direto, com um cliente de mentira, separa o erro do `rpc`
 *    (não gravou) do erro da releitura (gravou, com o `gravado`).
 *
 * Dado fictício.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { logger } from "@/lib/logger";
import { lerObrigacao, paraATela } from "@/lib/obrigacoes/leitura";
import { ErroDeObrigacao, ErroDepoisDaGravacao, marcarFeita } from "@/lib/obrigacoes/operacoes";
import type { Obrigacao, ObrigacaoNaTela } from "@/lib/obrigacoes/tipos";

vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn(async () => ({})) }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn(() => ({})) }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn() }));
vi.mock("@/lib/audit", () => ({
  audit: vi.fn(async () => undefined),
  isServiceRoleConfigured: vi.fn(() => true),
}));
vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock("@/lib/obrigacoes/operacoes", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/obrigacoes/operacoes")>();
  return { ...real, marcarFeita: vi.fn() };
});
vi.mock("@/lib/obrigacoes/leitura", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/obrigacoes/leitura")>();
  return { ...real, lerObrigacao: vi.fn(), paraATela: vi.fn() };
});

const ORG = "22222222-2222-4222-8222-222222222222";
const ANA = "11111111-1111-4111-8111-111111111111";
const ITEM = "33333333-3333-4333-8333-333333333333";

/** O ciclo que a pessoa marca: vencia em 05/12, o próximo vence em 05/01. */
const RELATORIO = {
  id: ITEM,
  organization_id: ORG,
  tipo_id: null,
  nome: "Relatório de visitas",
  nome_curto: null,
  categoria: "atividade",
  lead_id: null,
  empresa_id: null,
  contact_id: null,
  quem_entrega: "nos",
  recorrencia: "mensal",
  recorrencia_meses: null,
  validade_meses: null,
  avisos_dias: [3],
  dias_sem_resposta: 7,
  pedido_em: null,
  prazo_em: null,
  cobrado_em: null,
  recebido_em: null,
  valido_ate: null,
  renovado_em: null,
  proxima_em: "2026-12-05",
  feita_em: null,
  ciclo: 4,
  arquivo_path: null,
  arquivo_nome: null,
  arquivo_mime: null,
  arquivo_bytes: null,
  responsavel_user_id: null,
  observacao: "Academia Alfa",
  origem: "tela",
  chave_natural: null,
  sem_aviso_antes_de: "2026-09-01",
  arquivado_em: null,
  created_at: "2026-09-01T12:00:00.000Z",
  updated_at: "2026-11-05T12:00:00.000Z",
} as unknown as Obrigacao;

const PROXIMA = "2027-01-05";
const DEPOIS = { ...RELATORIO, ciclo: 5, proxima_em: PROXIMA, feita_em: "2026-12-09" } as unknown as Obrigacao;
const NA_TELA = { id: ITEM, nome: "Relatório de visitas" } as unknown as ObrigacaoNaTela;

function params(id: string) {
  return { params: Promise.resolve({ id }) };
}

async function marcar(id: string = ITEM): Promise<Response> {
  const { POST } = await import("@/app/api/v1/obrigacoes/[id]/feita/route");
  return POST(new NextRequest(`https://crm.exemplo/api/v1/obrigacoes/${id}/feita`, { method: "POST" }), params(id));
}

function auditadas() {
  return vi.mocked(audit).mock.calls.filter(([e]) => (e as { action: string }).action === "obrigacao.feita");
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(requireSupportWrite).mockResolvedValue(null);
  vi.mocked(requireRole).mockResolvedValue({
    ok: true,
    user: { id: ANA, idioma: "pt-BR" } as never,
    org: { orgId: ORG, timezone: "America/Sao_Paulo" } as never,
  } as never);
  vi.mocked(paraATela).mockResolvedValue([NA_TELA]);
  vi.mocked(marcarFeita).mockResolvedValue({ item: DEPOIS, proxima_em: PROXIMA });
});

describe("POST /obrigacoes/[id]/feita", () => {
  it("caminho bom: 200 com o item, o proxima_em e o hoje; auditada uma vez", async () => {
    const res = await marcar();
    expect(res.status).toBe(200);
    const corpo = await res.json();
    expect(corpo.data).toMatchObject({ item: { id: ITEM }, proxima_em: PROXIMA });
    expect(corpo.data.hoje).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(auditadas()).toHaveLength(1);
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it("paraATela falha depois de gravar: 200 com item nulo e o proxima_em; auditada uma vez e um aviso no log", async () => {
    vi.mocked(paraATela).mockRejectedValue(new Error("não consegui ler os vínculos: tempo esgotado"));
    const res = await marcar();
    expect(res.status).toBe(200);
    expect((await res.json()).data).toMatchObject({ item: null, proxima_em: PROXIMA });
    expect(auditadas()).toHaveLength(1);
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(vi.mocked(logger.warn).mock.calls[0]![1]).toMatchObject({ organization_id: ORG, obrigacao_id: ITEM });
  });

  it("marcarFeita lança ErroDepoisDaGravacao com o gravado: 200 com item nulo e o proxima_em do gravado", async () => {
    vi.mocked(marcarFeita).mockRejectedValue(
      new ErroDepoisDaGravacao(new Error("tempo esgotado"), { anterior: RELATORIO, proxima_em: PROXIMA }),
    );
    const res = await marcar();
    expect(res.status).toBe(200);
    expect((await res.json()).data).toMatchObject({ item: null, proxima_em: PROXIMA });
    expect(auditadas()).toHaveLength(1);
    expect(auditadas()[0]![0]).toMatchObject({ resourceId: RELATORIO.id, metadata: { proxima_em: PROXIMA } });
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(vi.mocked(logger.warn).mock.calls[0]![1]).toMatchObject({ organization_id: ORG, obrigacao_id: ITEM });
    expect(paraATela).not.toHaveBeenCalled();
  });

  it("conflito: 409 e nada auditado", async () => {
    vi.mocked(marcarFeita).mockRejectedValue(
      new ErroDeObrigacao("conflito", "Este item já foi atualizado por outra pessoa. Abra de novo para ver como ficou."),
    );
    const res = await marcar();
    expect(res.status).toBe(409);
    expect(audit).not.toHaveBeenCalled();
  });

  it("documento: o status de validação de hoje e nada auditado", async () => {
    vi.mocked(marcarFeita).mockRejectedValue(
      new ErroDeObrigacao("validacao", "Só atividade recorrente é marcada como feita. Documento é recebido."),
    );
    const res = await marcar();
    expect(res.status).toBe(422);
    expect(audit).not.toHaveBeenCalled();
  });

  it("id que não é uuid: 404 e marcarFeita nunca chamado", async () => {
    const res = await marcar("nao-e-uuid");
    expect(res.status).toBe(404);
    expect(marcarFeita).not.toHaveBeenCalled();
  });

  it("suporte só de leitura: a resposta da trava e nada chamado depois", async () => {
    const trava = new Response(JSON.stringify({ error: { code: "forbidden" } }), { status: 403 });
    vi.mocked(requireSupportWrite).mockResolvedValue(trava as never);
    const res = await marcar();
    expect(res).toBe(trava);
    expect(requireRole).not.toHaveBeenCalled();
    expect(marcarFeita).not.toHaveBeenCalled();
    expect(audit).not.toHaveBeenCalled();
  });
});

describe("marcarFeita direto", () => {
  /** Um cliente de mentira: a 1ª leitura do item volta o relatório, as seguintes, `releitura`. */
  function cliente(rpc: { error: { message: string; code?: string } | null }, releitura: { data: unknown; error: unknown }) {
    let leituras = 0;
    const chamadas: Array<Record<string, unknown>> = [];
    const cadeia = {
      select: () => cadeia,
      eq: () => cadeia,
      maybeSingle: async () => (leituras++ === 0 ? { data: RELATORIO, error: null } : releitura),
    };
    const db = {
      from: () => cadeia,
      rpc: async (_nome: string, args: Record<string, unknown>) => {
        chamadas.push(args);
        return rpc;
      },
    } as never;
    return { db, chamadas };
  }

  beforeEach(async () => {
    const real = await vi.importActual<typeof import("@/lib/obrigacoes/leitura")>("@/lib/obrigacoes/leitura");
    vi.mocked(lerObrigacao).mockImplementation(real.lerObrigacao);
  });

  async function marcarDeVerdade(db: never) {
    const real = await vi.importActual<typeof import("@/lib/obrigacoes/operacoes")>("@/lib/obrigacoes/operacoes");
    return real.marcarFeita({ db, org: ORG, ator: ANA, hoje: "2026-12-09" }, ITEM);
  }

  it("rpc sem erro e releitura que falha: ErroDepoisDaGravacao com o proxima_em mandado ao rpc", async () => {
    const { db, chamadas } = cliente({ error: null }, { data: null, error: { message: "tempo esgotado" } });
    const erro = await marcarDeVerdade(db).catch((e: unknown) => e);
    expect(erro).toBeInstanceOf(ErroDepoisDaGravacao);
    expect(erro).not.toBeInstanceOf(ErroDeObrigacao);
    expect(chamadas).toHaveLength(1);
    const { gravado } = erro as ErroDepoisDaGravacao;
    expect(gravado?.anterior.id).toBe(ITEM);
    expect(gravado?.proxima_em).toBe(chamadas[0]!.p_proxima_em);
    expect(gravado?.proxima_em).toBeTruthy();
  });

  it("rpc com erro: ErroDeObrigacao, e não ErroDepoisDaGravacao", async () => {
    const { db } = cliente({ error: { message: "mia_obrigacao_mudou", code: "PT409" } }, { data: DEPOIS, error: null });
    const erro = await marcarDeVerdade(db).catch((e: unknown) => e);
    expect(erro).toBeInstanceOf(ErroDeObrigacao);
    expect(erro).not.toBeInstanceOf(ErroDepoisDaGravacao);
  });
});

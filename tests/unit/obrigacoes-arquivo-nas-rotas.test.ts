// @vitest-environment node
/**
 * OBRIGAÇÕES · o arquivo só é apagado quando a gravação não aconteceu (D17).
 *
 * As três rotas que guardam arquivo (receber, confirmar a proposta do agente e
 * o POST de arquivo) sobem o arquivo ANTES de gravar, e por isso o `catch`
 * apaga o que subiu. O defeito: o `catch` apagava também DEPOIS de o banco já
 * apontar para o arquivo (uma releitura ou um aviso que falhava). Na troca de
 * arquivo, o anterior já tinha ido para a fila de remoção: o item ficava sem
 * documento nenhum.
 *
 * Aqui:
 *  - recusa antes de gravar: o arquivo sai, uma vez, com o caminho que subiu;
 *  - falha depois de gravar (aviso, releitura): resposta de sucesso, nada sai;
 *  - `ErroDepoisDaGravacao` (a releitura dentro de `receberObrigacao`): o 500
 *    genérico de hoje, e nada sai;
 *  - e `receberObrigacao` direto, com um cliente de mentira, separa o erro do
 *    `rpc` (não gravou) do erro da releitura (gravou).
 *
 * Dado fictício.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { logger } from "@/lib/logger";
import { copiarDaConversa, descartarArquivo, guardarArquivo, type ArquivoGuardado } from "@/lib/obrigacoes/arquivo";
import { avisarDocumentoRecebido } from "@/lib/obrigacoes/avisos";
import { lerObrigacao, paraATela } from "@/lib/obrigacoes/leitura";
import {
  ErroDeObrigacao,
  ErroDepoisDaGravacao,
  anexarArquivo,
  lerPropostaPendente,
  receberObrigacao,
} from "@/lib/obrigacoes/operacoes";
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
vi.mock("@/lib/obrigacoes/arquivo", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/obrigacoes/arquivo")>();
  return { ...real, guardarArquivo: vi.fn(), copiarDaConversa: vi.fn(), descartarArquivo: vi.fn() };
});
vi.mock("@/lib/obrigacoes/operacoes", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/obrigacoes/operacoes")>();
  return {
    ...real,
    receberObrigacao: vi.fn(),
    anexarArquivo: vi.fn(),
    lerPropostaPendente: vi.fn(),
    recusarProposta: vi.fn(),
  };
});
vi.mock("@/lib/obrigacoes/leitura", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/obrigacoes/leitura")>();
  return { ...real, lerObrigacao: vi.fn(), paraATela: vi.fn() };
});
vi.mock("@/lib/obrigacoes/avisos", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/obrigacoes/avisos")>();
  return { ...real, avisarDocumentoRecebido: vi.fn() };
});

const ORG = "22222222-2222-4222-8222-222222222222";
const ANA = "11111111-1111-4111-8111-111111111111";
const ITEM = "33333333-3333-4333-8333-333333333333";
const PROPOSTA = "44444444-4444-4444-8444-444444444444";
const MENSAGEM = "55555555-5555-4555-8555-555555555555";

const TEXTO_GENERICO = "Não consegui concluir. Tente de novo em instantes.";

const ITEM_ALVARA = {
  id: ITEM,
  organization_id: ORG,
  tipo_id: null,
  nome: "Alvará",
  nome_curto: null,
  categoria: "documento",
  lead_id: null,
  empresa_id: null,
  contact_id: null,
  quem_entrega: "cliente",
  recorrencia: "anual",
  recorrencia_meses: null,
  validade_meses: 12,
  avisos_dias: [30],
  dias_sem_resposta: 7,
  pedido_em: "2026-12-01",
  prazo_em: null,
  cobrado_em: null,
  recebido_em: null,
  valido_ate: null,
  renovado_em: null,
  proxima_em: null,
  feita_em: null,
  ciclo: 1,
  arquivo_path: null,
  arquivo_nome: null,
  arquivo_mime: null,
  arquivo_bytes: null,
  responsavel_user_id: null,
  observacao: "Academia Alfa",
  origem: "tela",
  chave_natural: null,
  sem_aviso_antes_de: "2026-12-01",
  arquivado_em: null,
  created_at: "2026-12-01T12:00:00.000Z",
  updated_at: "2026-12-01T12:00:00.000Z",
} as unknown as Obrigacao;

const NA_TELA = { id: ITEM, nome: "Alvará" } as unknown as ObrigacaoNaTela;

const SUBIU: ArquivoGuardado = {
  path: `${ORG}/${ITEM}/alvara-academia-alfa.pdf`,
  nome: "alvara-academia-alfa.pdf",
  mime: "application/pdf",
  bytes: 9,
};

function params(id: string) {
  return { params: Promise.resolve({ id }) };
}

function multipart(caminho: string): NextRequest {
  const corpo = new FormData();
  corpo.set("file", new File(["%PDF-1.4\n"], "alvara-academia-alfa.pdf", { type: "application/pdf" }));
  return new NextRequest(`https://crm.exemplo/api/v1/obrigacoes/${caminho}`, { method: "POST", body: corpo });
}

function json(caminho: string, corpo: unknown): NextRequest {
  return new NextRequest(`https://crm.exemplo/api/v1/obrigacoes/${caminho}`, {
    method: "POST",
    body: JSON.stringify(corpo),
    headers: { "content-type": "application/json" },
  });
}

async function receber(): Promise<Response> {
  const { POST } = await import("@/app/api/v1/obrigacoes/[id]/receber/route");
  return POST(multipart(`${ITEM}/receber`), params(ITEM));
}

async function confirmar(): Promise<Response> {
  const { POST } = await import("@/app/api/v1/obrigacoes/propostas/[id]/route");
  return POST(json(`propostas/${PROPOSTA}`, { decisao: "confirmar", valido_ate: "2027-12-01" }), params(PROPOSTA));
}

async function anexar(): Promise<Response> {
  const { POST } = await import("@/app/api/v1/obrigacoes/[id]/arquivo/route");
  return POST(multipart(`${ITEM}/arquivo`), params(ITEM));
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(requireSupportWrite).mockResolvedValue(null);
  vi.mocked(requireRole).mockResolvedValue({
    ok: true,
    user: { id: ANA, idioma: "pt-BR" } as never,
    org: { orgId: ORG, timezone: "America/Sao_Paulo" } as never,
  } as never);
  vi.mocked(lerObrigacao).mockResolvedValue(ITEM_ALVARA);
  vi.mocked(paraATela).mockResolvedValue([NA_TELA]);
  vi.mocked(guardarArquivo).mockResolvedValue(SUBIU);
  vi.mocked(copiarDaConversa).mockResolvedValue(SUBIU);
  vi.mocked(descartarArquivo).mockResolvedValue(undefined);
  vi.mocked(avisarDocumentoRecebido).mockResolvedValue(2);
  vi.mocked(receberObrigacao).mockResolvedValue({ item: ITEM_ALVARA, renovou: false });
  vi.mocked(anexarArquivo).mockResolvedValue(ITEM_ALVARA);
  vi.mocked(lerPropostaPendente).mockResolvedValue({
    id: PROPOSTA,
    obrigacao_id: ITEM,
    message_id: MENSAGEM,
    arquivo_nome: "alvara-academia-alfa.pdf",
  });
});

describe("receber", () => {
  it("caminho bom: 200 com o item, sobe antes de gravar e nada é apagado", async () => {
    const res = await receber();
    expect(res.status).toBe(200);
    const corpo = await res.json();
    expect(corpo.data).toMatchObject({ item: { id: ITEM }, renovou: false, regras_avisadas: 2 });
    expect(vi.mocked(guardarArquivo).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(receberObrigacao).mock.invocationCallOrder[0]!,
    );
    expect(receberObrigacao).toHaveBeenCalledWith(expect.anything(), ITEM, expect.objectContaining({ arquivo: SUBIU }));
    expect(descartarArquivo).not.toHaveBeenCalled();
  });

  it("paraATela falha depois de gravar: 200 com item nulo, nada apagado e um aviso no log", async () => {
    vi.mocked(paraATela).mockRejectedValue(new Error("não consegui ler os vínculos: tempo esgotado"));
    const res = await receber();
    expect(res.status).toBe(200);
    expect((await res.json()).data).toMatchObject({ item: null, regras_avisadas: 2 });
    expect(descartarArquivo).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(vi.mocked(logger.warn).mock.calls[0]![1]).toMatchObject({ organization_id: ORG, obrigacao_id: ITEM });
  });

  it("avisarRecebimento falha depois de gravar: 200 com zero regras avisadas e nada apagado", async () => {
    vi.mocked(avisarDocumentoRecebido).mockRejectedValue(new Error("tempo esgotado"));
    const res = await receber();
    expect(res.status).toBe(200);
    expect((await res.json()).data).toMatchObject({ item: { id: ITEM }, regras_avisadas: 0 });
    expect(descartarArquivo).not.toHaveBeenCalled();
  });

  it("a auditoria falha depois de gravar: 500 genérico e nada apagado (é o `!gravou` do catch)", async () => {
    vi.mocked(audit).mockRejectedValueOnce(new Error("tempo esgotado"));
    const res = await receber();
    expect(res.status).toBe(500);
    expect((await res.json()).error.message).toBe(TEXTO_GENERICO);
    expect(descartarArquivo).not.toHaveBeenCalled();
  });

  it("receberObrigacao lança ErroDepoisDaGravacao: 500 genérico e nada apagado", async () => {
    vi.mocked(receberObrigacao).mockRejectedValue(new ErroDepoisDaGravacao(new Error("tempo esgotado")));
    const res = await receber();
    expect(res.status).toBe(500);
    expect((await res.json()).error.message).toBe(TEXTO_GENERICO);
    expect(descartarArquivo).not.toHaveBeenCalled();
  });

  it("receberObrigacao recusa antes de gravar: 409 e o arquivo que subiu apagado uma vez", async () => {
    vi.mocked(receberObrigacao).mockRejectedValue(
      new ErroDeObrigacao("conflito", "Este item já foi atualizado por outra pessoa. Abra de novo para ver como ficou."),
    );
    const res = await receber();
    expect(res.status).toBe(409);
    expect(descartarArquivo).toHaveBeenCalledTimes(1);
    expect(vi.mocked(descartarArquivo).mock.calls[0]![1]).toBe(SUBIU.path);
  });

  it("item que a pessoa não enxerga: 404 e nenhum arquivo sobe", async () => {
    vi.mocked(lerObrigacao).mockResolvedValue(null);
    const res = await receber();
    expect(res.status).toBe(404);
    expect(guardarArquivo).not.toHaveBeenCalled();
    expect(receberObrigacao).not.toHaveBeenCalled();
  });

  it("suporte só de leitura: a resposta da trava e nada chamado depois", async () => {
    const trava = new Response(JSON.stringify({ error: { code: "forbidden" } }), { status: 403 });
    vi.mocked(requireSupportWrite).mockResolvedValue(trava as never);
    const res = await receber();
    expect(res).toBe(trava);
    expect(requireRole).not.toHaveBeenCalled();
    expect(lerObrigacao).not.toHaveBeenCalled();
    expect(guardarArquivo).not.toHaveBeenCalled();
    expect(receberObrigacao).not.toHaveBeenCalled();
  });
});

describe("confirmar a proposta do agente", () => {
  it("paraATela falha depois de receber: 200, arquivo copiado e nada apagado", async () => {
    vi.mocked(paraATela).mockRejectedValue(new Error("tempo esgotado"));
    const res = await confirmar();
    expect(res.status).toBe(200);
    expect((await res.json()).data).toMatchObject({ decisao: "confirmada", item: null, arquivo_copiado: true });
    expect(descartarArquivo).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledTimes(1);
  });

  it("receberObrigacao recusa: o arquivo copiado apagado uma vez", async () => {
    vi.mocked(receberObrigacao).mockRejectedValue(new ErroDeObrigacao("nao_encontrado", "Item não encontrado."));
    const res = await confirmar();
    expect(res.status).toBe(404);
    expect(descartarArquivo).toHaveBeenCalledTimes(1);
    expect(vi.mocked(descartarArquivo).mock.calls[0]![1]).toBe(SUBIU.path);
  });
});

describe("arquivo (POST)", () => {
  it("paraATela falha depois de anexar: 201 com item nulo e nada apagado", async () => {
    vi.mocked(paraATela).mockRejectedValue(new Error("tempo esgotado"));
    const res = await anexar();
    expect(res.status).toBe(201);
    expect((await res.json()).data).toMatchObject({ item: null });
    expect(descartarArquivo).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledTimes(1);
  });

  it("anexarArquivo recusa: o arquivo que subiu apagado uma vez", async () => {
    vi.mocked(anexarArquivo).mockRejectedValue(new ErroDeObrigacao("interno", "Não consegui gravar o item: tempo esgotado"));
    const res = await anexar();
    expect(res.status).toBe(500);
    expect(descartarArquivo).toHaveBeenCalledTimes(1);
    expect(vi.mocked(descartarArquivo).mock.calls[0]![1]).toBe(SUBIU.path);
  });
});

describe("receberObrigacao direto", () => {
  /** Um cliente de mentira: a 1ª leitura do item volta o Alvará, as seguintes, `releitura`. */
  function cliente(rpc: { error: { message: string; code?: string } | null }, releitura: { data: unknown; error: unknown }) {
    let leituras = 0;
    const cadeia = {
      select: () => cadeia,
      eq: () => cadeia,
      maybeSingle: async () => (leituras++ === 0 ? { data: ITEM_ALVARA, error: null } : releitura),
    };
    return { from: () => cadeia, rpc: async () => rpc } as never;
  }

  beforeEach(async () => {
    const real = await vi.importActual<typeof import("@/lib/obrigacoes/leitura")>("@/lib/obrigacoes/leitura");
    vi.mocked(lerObrigacao).mockImplementation(real.lerObrigacao);
  });

  async function receberDeVerdade(db: never) {
    const real = await vi.importActual<typeof import("@/lib/obrigacoes/operacoes")>("@/lib/obrigacoes/operacoes");
    return real.receberObrigacao({ db, org: ORG, ator: ANA, hoje: "2026-12-09" }, ITEM, { valido_ate: null, arquivo: SUBIU });
  }

  it("rpc sem erro e releitura que falha: ErroDepoisDaGravacao", async () => {
    const erro = await receberDeVerdade(
      cliente({ error: null }, { data: null, error: { message: "tempo esgotado" } }),
    ).catch((e: unknown) => e);
    expect(erro).toBeInstanceOf(ErroDepoisDaGravacao);
    expect(erro).not.toBeInstanceOf(ErroDeObrigacao);
  });

  it("rpc com erro: ErroDeObrigacao, e não ErroDepoisDaGravacao", async () => {
    const erro = await receberDeVerdade(
      cliente({ error: { message: "mia_obrigacao_mudou", code: "PT409" } }, { data: ITEM_ALVARA, error: null }),
    ).catch((e: unknown) => e);
    expect(erro).toBeInstanceOf(ErroDeObrigacao);
    expect(erro).not.toBeInstanceOf(ErroDepoisDaGravacao);
  });
});

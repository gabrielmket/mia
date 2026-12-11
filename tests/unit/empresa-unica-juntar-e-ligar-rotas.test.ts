/**
 * EMPRESA ÚNICA — as três portas que juntam ou ligam (D19, MIA-793).
 *
 * `POST /api/v1/empresas/mesclar`, `POST|DELETE /api/v1/empresas/[id]/pessoas`
 * e `POST|DELETE /api/v1/contacts/[id]/mesma-pessoa`.
 *
 * As regras moram nas funções do banco (0263 e 9034) e já têm teste lá
 * (`tests/invariants/empresa-unica.test.ts`). Este arquivo prende o que SÓ a
 * rota faz:
 *
 * - o piso de papel (`manager` na mescla, `agent` nas outras);
 * - a organização vem da sessão (`requireRole`), nunca do corpo;
 * - o mapa de recusas (`FRASES`) vira o status e a frase de hoje, e o resto é 500;
 * - no vínculo, `p_dados` leva só as chaves que vieram (chave ausente não vira
 *   `null`, senão apagaria o papel/cargo que o vínculo já tinha);
 * - a auditoria, uma vez, com `resourceType`/`resourceId`: a tela de auditoria
 *   filtra por `resource_type` (`app/api/v1/audit/route.ts`) e a mescla, que
 *   não tem desfazer, era a única das irmãs que não aparecia ali;
 * - o suporte só de leitura recusa antes de pedir papel ou tocar no banco.
 *
 * Dado fictício.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

import { fail } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { createClient } from "@/lib/supabase/server";

vi.mock("@/lib/audit", () => ({
  audit: vi.fn(async () => undefined),
  isServiceRoleConfigured: vi.fn(() => true),
}));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/impersonate/support", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/impersonate/support")>()),
  requireSupportWrite: vi.fn(async () => null),
}));

const ORG = "22222222-2222-4222-8222-222222222222";
const OUTRA_ORG = "99999999-9999-4999-8999-999999999999";
const ANA = "11111111-1111-4111-8111-111111111111";
const VENCEDORA = "33333333-3333-4333-8333-333333333333";
const PERDEDORA = "44444444-4444-4444-8444-444444444444";
const EMPRESA = "55555555-5555-4555-8555-555555555555";
const CONTATO = "66666666-6666-4666-8666-666666666666";
const OUTRO_CONTATO = "77777777-7777-4777-8777-777777777777";

/** O que o `rpc` devolve na próxima chamada. */
let resposta: { data: unknown; error: { message: string } | null };
const rpc = vi.fn(async () => resposta);

function pedido(url: string, method: string, corpo?: unknown): NextRequest {
  return new NextRequest(`https://crm.exemplo${url}`, {
    method,
    ...(corpo === undefined ? {} : { body: JSON.stringify(corpo) }),
  });
}

const ctx = (id: string) => ({ params: Promise.resolve({ id }) });

interface Corpo {
  data?: unknown;
  error?: { code: string; message: string };
}

async function corpoDe(r: Response): Promise<Corpo> {
  return (await r.json()) as Corpo;
}

interface ArgsDoVinculo {
  p_organization_id: string;
  p_contato_id: string;
  p_empresa_id: string;
  p_dados: Record<string, unknown>;
}

beforeEach(() => {
  vi.clearAllMocks();
  resposta = { data: { ok: true }, error: null };
  vi.mocked(requireSupportWrite).mockResolvedValue(null);
  vi.mocked(requireRole).mockResolvedValue({
    ok: true,
    user: { id: ANA } as never,
    org: { orgId: ORG } as never,
  } as never);
  vi.mocked(createClient).mockResolvedValue({ rpc } as never);
});

// ─── mesclar ────────────────────────────────────────────────────────────────

const FRASES_DA_MESCLA: Array<[string, number, string]> = [
  ["insufficient_role", 403, "Juntar empresas é ação de gestor."],
  ["selecao_de_mesclagem_invalida", 422, "Escolha duas empresas diferentes."],
  ["empresa_nao_encontrada", 404, "Uma das empresas não existe nesta conta."],
  ["empresa_ja_mesclada", 409, "Essa empresa já foi juntada a outra antes."],
];

describe("POST /api/v1/empresas/mesclar", () => {
  async function mesclar(corpo: unknown) {
    const { POST } = await import("@/app/api/v1/empresas/mesclar/route");
    return POST(pedido("/api/v1/empresas/mesclar", "POST", corpo));
  }

  it("pede papel de gestor (`manager`): juntar não tem desfazer", async () => {
    await mesclar({ vencedora: VENCEDORA, perdedora: PERDEDORA });
    expect(requireRole).toHaveBeenCalledWith("manager", expect.objectContaining({ resource: "empresas" }));
  });

  it("corpo sem os dois uuids dá 422 e não chama o banco", async () => {
    for (const corpo of [{}, { vencedora: VENCEDORA }, { vencedora: "nao-e-uuid", perdedora: PERDEDORA }, null]) {
      const r = await mesclar(corpo);
      expect(r.status, JSON.stringify(corpo)).toBe(422);
    }
    expect(rpc).not.toHaveBeenCalled();
    expect(audit).not.toHaveBeenCalled();
  });

  it("a organização é a da sessão, mesmo com outra no corpo", async () => {
    await mesclar({ vencedora: VENCEDORA, perdedora: PERDEDORA, organization_id: OUTRA_ORG });
    expect(rpc).toHaveBeenCalledWith("fn_mesclar_empresas", {
      p_organization_id: ORG,
      p_vencedora: VENCEDORA,
      p_perdedora: PERDEDORA,
    });
  });

  it.each(FRASES_DA_MESCLA)("recusa `%s` vira %i com a frase de hoje", async (chave, status, frase) => {
    resposta = { data: null, error: { message: `ERRO: ${chave}` } };
    const r = await mesclar({ vencedora: VENCEDORA, perdedora: PERDEDORA });
    expect(r.status).toBe(status);
    expect((await corpoDe(r)).error?.message).toBe(frase);
    expect(audit, "recusa não é fusão: não audita").not.toHaveBeenCalled();
  });

  it("erro que o mapa não conhece dá 500", async () => {
    resposta = { data: null, error: { message: "deadlock detected" } };
    const r = await mesclar({ vencedora: VENCEDORA, perdedora: PERDEDORA });
    expect(r.status).toBe(500);
    expect(audit).not.toHaveBeenCalled();
  });

  it("o caminho bom responde o que o banco decidiu e audita uma vez, achável pela empresa que ficou", async () => {
    const resultado = { vencedora: VENCEDORA, repontado: { deals: 2, company_people: 1 } };
    resposta = { data: resultado, error: null };
    const r = await mesclar({ vencedora: VENCEDORA, perdedora: PERDEDORA });
    expect(r.status).toBe(200);
    expect((await corpoDe(r)).data).toEqual(resultado);
    expect(audit).toHaveBeenCalledTimes(1);
    expect(
      vi.mocked(audit).mock.calls[0]![0],
      "sem `resourceType`/`resourceId`, o filtro por recurso da tela de auditoria não acha a fusão",
    ).toEqual(
      expect.objectContaining({
        action: "empresas.mescladas",
        actorUserId: ANA,
        organizationId: ORG,
        resourceType: "companies",
        resourceId: VENCEDORA,
        metadata: { vencedora: VENCEDORA, perdedora: PERDEDORA, resultado },
      }),
    );
  });
});

// ─── pessoas ────────────────────────────────────────────────────────────────

describe("POST /api/v1/empresas/[id]/pessoas", () => {
  async function vincular(corpo: unknown) {
    const { POST } = await import("@/app/api/v1/empresas/[id]/pessoas/route");
    return POST(pedido(`/api/v1/empresas/${EMPRESA}/pessoas`, "POST", corpo), ctx(EMPRESA));
  }

  it("pede papel `agent`", async () => {
    await vincular({ contato_id: CONTATO });
    expect(requireRole).toHaveBeenCalledWith("agent", expect.objectContaining({ resource: "empresas" }));
  });

  it("só as chaves que vieram chegam em `p_dados` (sem `papel`, nem como null)", async () => {
    await vincular({ contato_id: CONTATO, cargo: "Compras", organization_id: OUTRA_ORG });
    expect(rpc).toHaveBeenCalledTimes(1);
    const [nome, args] = rpc.mock.calls[0] as unknown as [string, ArgsDoVinculo];
    expect(nome).toBe("fn_mia_vincular_pessoa");
    expect(args.p_organization_id).toBe(ORG);
    expect(args.p_contato_id).toBe(CONTATO);
    expect(args.p_empresa_id).toBe(EMPRESA);
    expect(
      Object.keys(args.p_dados),
      "chave que não veio no corpo não pode estar em `p_dados`: a auditoria lista " +
        "`Object.keys(p_dados)` como `campos` que mudaram, e um `?? null` no lugar " +
        "apagaria o papel e o setor que o vínculo já tinha",
    ).toEqual(["cargo"]);
    expect(args.p_dados).not.toHaveProperty("papel");
  });

  it("`null` que veio no corpo chega como `null` (é o jeito de limpar)", async () => {
    await vincular({ contato_id: CONTATO, papel: null });
    const [, args] = rpc.mock.calls[0] as unknown as [string, ArgsDoVinculo];
    expect(args.p_dados).toEqual({ papel: null });
  });

  it("`contato_anonimizado` dá 422 com a frase", async () => {
    resposta = { data: null, error: { message: "contato_anonimizado" } };
    const r = await vincular({ contato_id: CONTATO });
    expect(r.status).toBe(422);
    expect((await corpoDe(r)).error?.message).toBe(
      "Este contato foi anonimizado (LGPD): não recebe mais vínculo.",
    );
    expect(audit).not.toHaveBeenCalled();
  });

  it("o caminho bom audita uma vez, com os `campos` que mudaram", async () => {
    resposta = { data: { vinculo: "ok" }, error: null };
    const r = await vincular({ contato_id: CONTATO, papel: "decisor", principal: true });
    expect(r.status).toBe(200);
    expect((await corpoDe(r)).data).toEqual({ vinculo: "ok" });
    expect(audit).toHaveBeenCalledTimes(1);
    expect(vi.mocked(audit).mock.calls[0]![0]).toEqual(
      expect.objectContaining({
        action: "empresas.pessoa_vinculada",
        organizationId: ORG,
        resourceType: "companies",
        resourceId: EMPRESA,
        metadata: { contato_id: CONTATO, campos: ["papel", "principal"] },
      }),
    );
  });
});

describe("DELETE /api/v1/empresas/[id]/pessoas", () => {
  async function desvincular(query: string) {
    const { DELETE } = await import("@/app/api/v1/empresas/[id]/pessoas/route");
    return DELETE(pedido(`/api/v1/empresas/${EMPRESA}/pessoas${query}`, "DELETE"), ctx(EMPRESA));
  }

  it("sem `contato_id`, ou com um que não é uuid, dá 422 e não chama o banco", async () => {
    expect((await desvincular("")).status).toBe(422);
    expect((await desvincular("?contato_id=nao-e-uuid")).status).toBe(422);
    expect(rpc).not.toHaveBeenCalled();
    expect(audit).not.toHaveBeenCalled();
  });

  it("o caminho bom chama `fn_mia_desvincular_pessoa` na organização da sessão e audita", async () => {
    const r = await desvincular(`?contato_id=${CONTATO}`);
    expect(r.status).toBe(200);
    expect(requireRole).toHaveBeenCalledWith("agent", expect.anything());
    expect(rpc).toHaveBeenCalledWith("fn_mia_desvincular_pessoa", {
      p_organization_id: ORG,
      p_contato_id: CONTATO,
      p_empresa_id: EMPRESA,
    });
    expect(audit).toHaveBeenCalledTimes(1);
    expect(vi.mocked(audit).mock.calls[0]![0]).toEqual(
      expect.objectContaining({
        action: "empresas.pessoa_desvinculada",
        resourceType: "companies",
        resourceId: EMPRESA,
        metadata: { contato_id: CONTATO },
      }),
    );
  });
});

// ─── mesma pessoa ───────────────────────────────────────────────────────────

describe("POST /api/v1/contacts/[id]/mesma-pessoa", () => {
  async function juntar(corpo: unknown) {
    const { POST } = await import("@/app/api/v1/contacts/[id]/mesma-pessoa/route");
    return POST(pedido(`/api/v1/contacts/${CONTATO}/mesma-pessoa`, "POST", corpo), ctx(CONTATO));
  }

  it("`outro_contato_id` inválido dá 422 e não chama o banco", async () => {
    expect((await juntar({})).status).toBe(422);
    expect((await juntar({ outro_contato_id: "nao-e-uuid" })).status).toBe(422);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("`escolha_dois_numeros` dá 422 com a frase", async () => {
    resposta = { data: null, error: { message: "escolha_dois_numeros" } };
    const r = await juntar({ outro_contato_id: CONTATO });
    expect(r.status).toBe(422);
    expect((await corpoDe(r)).error?.message).toBe("Escolha outro número, diferente deste.");
    expect(audit).not.toHaveBeenCalled();
  });

  it("o caminho bom chama `fn_mia_juntar_numeros` e audita no contato", async () => {
    const r = await juntar({ outro_contato_id: OUTRO_CONTATO });
    expect(r.status).toBe(200);
    expect(requireRole).toHaveBeenCalledWith("agent", expect.objectContaining({ resource: "contacts" }));
    expect(rpc).toHaveBeenCalledWith("fn_mia_juntar_numeros", {
      p_organization_id: ORG,
      p_contato_id: CONTATO,
      p_outro_contato_id: OUTRO_CONTATO,
    });
    expect(audit).toHaveBeenCalledTimes(1);
    expect(vi.mocked(audit).mock.calls[0]![0]).toEqual(
      expect.objectContaining({
        action: "contatos.numeros_juntados",
        resourceType: "contacts",
        resourceId: CONTATO,
        metadata: { outro_contato_id: OUTRO_CONTATO },
      }),
    );
  });
});

describe("DELETE /api/v1/contacts/[id]/mesma-pessoa", () => {
  it("chama `fn_mia_separar_numero` e audita `contatos.numero_separado`", async () => {
    const { DELETE } = await import("@/app/api/v1/contacts/[id]/mesma-pessoa/route");
    const r = await DELETE(pedido(`/api/v1/contacts/${CONTATO}/mesma-pessoa`, "DELETE"), ctx(CONTATO));
    expect(r.status).toBe(200);
    expect(rpc).toHaveBeenCalledWith("fn_mia_separar_numero", {
      p_organization_id: ORG,
      p_contato_id: CONTATO,
    });
    expect(audit).toHaveBeenCalledTimes(1);
    expect(vi.mocked(audit).mock.calls[0]![0]).toEqual(
      expect.objectContaining({
        action: "contatos.numero_separado",
        resourceType: "contacts",
        resourceId: CONTATO,
      }),
    );
  });
});

// ─── suporte só de leitura ──────────────────────────────────────────────────

describe("suporte só de leitura", () => {
  it("as cinco escritas respondem a recusa sem pedir papel nem tocar no banco", async () => {
    const mesclar = await import("@/app/api/v1/empresas/mesclar/route");
    const pessoas = await import("@/app/api/v1/empresas/[id]/pessoas/route");
    const mesma = await import("@/app/api/v1/contacts/[id]/mesma-pessoa/route");

    const escritas: Array<[string, () => Promise<Response>]> = [
      ["mesclar POST", () => mesclar.POST(pedido("/api/v1/empresas/mesclar", "POST", { vencedora: VENCEDORA, perdedora: PERDEDORA }))],
      ["pessoas POST", () => pessoas.POST(pedido(`/api/v1/empresas/${EMPRESA}/pessoas`, "POST", { contato_id: CONTATO }), ctx(EMPRESA))],
      ["pessoas DELETE", () => pessoas.DELETE(pedido(`/api/v1/empresas/${EMPRESA}/pessoas?contato_id=${CONTATO}`, "DELETE"), ctx(EMPRESA))],
      ["mesma-pessoa POST", () => mesma.POST(pedido(`/api/v1/contacts/${CONTATO}/mesma-pessoa`, "POST", { outro_contato_id: OUTRO_CONTATO }), ctx(CONTATO))],
      ["mesma-pessoa DELETE", () => mesma.DELETE(pedido(`/api/v1/contacts/${CONTATO}/mesma-pessoa`, "DELETE"), ctx(CONTATO))],
    ];

    for (const [nome, chamar] of escritas) {
      vi.mocked(requireSupportWrite).mockResolvedValueOnce(
        fail("forbidden", "Acesso de suporte é só de leitura.", 403),
      );
      const r = await chamar();
      expect(r.status, nome).toBe(403);
    }
    expect(requireSupportWrite).toHaveBeenCalledTimes(5);
    expect(requireRole).not.toHaveBeenCalled();
    expect(rpc).not.toHaveBeenCalled();
    expect(audit).not.toHaveBeenCalled();
  });
});

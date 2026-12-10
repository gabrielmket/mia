/**
 * `lib/ai/providers-mia.ts` — o que a MIA soma à rota de provedores de IA do
 * upstream (dívida 1, MIA-582), testado sem a rota.
 *
 * A rota ponta a ponta continua em `app/api/v1/ai/providers/*.test.ts`. Aqui
 * cada peça que saiu de lá: o portão da plataforma, a resposta do GET (origem,
 * chave, preço e edição) e as duas recusas `ia_sem_chave`.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { requireRole } from "@/lib/auth/require-role";

const estado = vi.hoisted(() => ({
  /** Provedores com chave no `.env` da instalação. */
  chavesDaInstalacao: {} as Record<string, boolean>,
  /** As credenciais ativas e validadas da empresa. */
  credenciais: [] as Array<{ provider: string; is_active: boolean; validated_at: string | null }>,
  /** A linha de `organizations` (null = leitura sem linha). */
  empresa: null as null | { id: string; settings: unknown; ia_segue_a_plataforma: boolean | null },
}));

vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));

vi.mock("@/lib/instalacao/ambiente", async (original) => {
  const real = await original<typeof import("@/lib/instalacao/ambiente")>();
  return {
    ...real,
    lerAmbiente: () => ({ ...real.lerAmbiente({}), chavesDeProvedor: estado.chavesDaInstalacao }),
  };
});

function cadeia(dados: unknown, unico: unknown) {
  const chain: Record<string, unknown> = {
    maybeSingle: async () => ({ data: unico, error: null }),
    then: (ok: (v: unknown) => unknown, erro: (e: unknown) => unknown) =>
      Promise.resolve({ data: dados, error: null }).then(ok, erro),
  };
  for (const m of ["select", "eq", "in", "is", "not", "order", "limit"]) chain[m] = () => chain;
  return chain;
}

const clienteAdmin = {
  from: (tabela: string) => {
    if (tabela === "ai_provider_credentials") return cadeia(estado.credenciais, null);
    if (tabela === "organizations") return cadeia([], estado.empresa);
    return cadeia([], null);
  },
};

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => clienteAdmin }));

import {
  oQueAMiaMudaNoPainel,
  padraoDaEmpresaNaMia,
  recusaDaFuncaoSemChave,
  requireRoleQueEscolheIa,
} from "@/lib/ai/providers-mia";
import type { AuthUser } from "@/lib/auth/types";
import { MENSAGEM_IA_DA_PLATAFORMA } from "@/lib/ai/trava-da-ia";

const ORG = "22222222-2222-4222-8222-222222222222";
const VALIDADA = "2026-10-01T00:00:00Z";

type Sessao = { status: "active"; access_mode: "full" | "support_readonly"; organization_id: string };

function quem(opts: { plataforma: boolean; support?: Sessao | null }): AuthUser {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    idioma: "pt-BR",
    is_platform_admin: opts.plataforma,
    platform_admin_scope: opts.plataforma ? "full" : null,
    support: opts.support ?? null,
  } as unknown as AuthUser;
}

const PLATAFORMA = quem({ plataforma: true });
const SUPORTE_COM_EDICAO = quem({
  plataforma: true,
  support: { status: "active", access_mode: "full", organization_id: ORG },
});
const ADMIN_DA_EMPRESA = quem({ plataforma: false });

const MODELO = {
  provider: "openai",
  model_id: "gpt-5.5",
  input_price_per_million_cents: 125,
  output_price_per_million_cents: 1000,
  supports_tools: true,
};

beforeEach(() => {
  vi.clearAllMocks();
  estado.chavesDaInstalacao = {};
  estado.credenciais = [];
  estado.empresa = null;
});

describe("requireRoleQueEscolheIa: o portão da IA da plataforma depois do papel", () => {
  function entraComo(user: AuthUser) {
    vi.mocked(requireRole).mockResolvedValue({
      ok: true,
      user,
      org: { orgId: ORG, role: "admin" },
    } as unknown as Awaited<ReturnType<typeof requireRole>>);
  }

  it("repassa os argumentos ao requireRole do upstream", async () => {
    entraComo(PLATAFORMA);
    await requireRoleQueEscolheIa("admin", { resource: "ai_providers" });
    expect(vi.mocked(requireRole)).toHaveBeenCalledWith("admin", { resource: "ai_providers" });
  });

  it("a plataforma passa, com o mesmo authz", async () => {
    entraComo(PLATAFORMA);
    const authz = await requireRoleQueEscolheIa("manager", { resource: "ai_providers" });
    expect(authz.ok).toBe(true);
  });

  it("a plataforma em suporte com edição passa (MIA-218)", async () => {
    entraComo(SUPORTE_COM_EDICAO);
    expect((await requireRoleQueEscolheIa("admin")).ok).toBe(true);
  });

  it("o admin da empresa leva 403 ia_da_plataforma com a frase de sempre", async () => {
    entraComo(ADMIN_DA_EMPRESA);
    const authz = await requireRoleQueEscolheIa("admin", { resource: "ai_providers" });
    expect(authz.ok).toBe(false);
    if (authz.ok) return;
    expect(authz.response.status).toBe(403);
    const json = (await authz.response.json()) as { error: { code: string; message: string } };
    expect(json.error.code).toBe("ia_da_plataforma");
    expect(json.error.message).toBe(MENSAGEM_IA_DA_PLATAFORMA);
  });

  it("a recusa do papel volta como veio, sem passar pelo portão", async () => {
    const recusa = { ok: false, response: new Response(null, { status: 401 }) };
    vi.mocked(requireRole).mockResolvedValue(recusa as unknown as Awaited<ReturnType<typeof requireRole>>);
    expect(await requireRoleQueEscolheIa("admin")).toBe(recusa);
  });
});

describe("oQueAMiaMudaNoPainel: o que o GET devolve por cima do upstream", () => {
  it("a empresa que segue a plataforma: origem plataforma, chave da instalação", async () => {
    estado.empresa = { id: ORG, settings: { llm: { provider: "openai" } }, ia_segue_a_plataforma: true };
    estado.chavesDaInstalacao = { openai: true };
    const mia = await oQueAMiaMudaNoPainel({ user: PLATAFORMA, orgId: ORG, modelos: [MODELO], podeEditar: true });
    expect(mia.ia).toEqual({ origem: "plataforma", chave: "instalacao" });
  });

  it("a escolha própria com chave validada da empresa: origem propria, chave propria", async () => {
    estado.empresa = { id: ORG, settings: { llm: { provider: "anthropic" } }, ia_segue_a_plataforma: false };
    estado.credenciais = [{ provider: "anthropic", is_active: true, validated_at: VALIDADA }];
    const mia = await oQueAMiaMudaNoPainel({ user: PLATAFORMA, orgId: ORG, modelos: [], podeEditar: true });
    expect(mia.ia).toEqual({ origem: "propria", chave: "propria" });
  });

  it("sem chave nenhuma, a chave é null (a empresa está sem IA)", async () => {
    estado.empresa = { id: ORG, settings: { llm: { provider: "openai" } }, ia_segue_a_plataforma: false };
    const mia = await oQueAMiaMudaNoPainel({ user: PLATAFORMA, orgId: ORG, modelos: [], podeEditar: true });
    expect(mia.ia).toEqual({ origem: "propria", chave: null });
  });

  it("a leitura sem linha da empresa vira ia null (a tela não mostra o aviso)", async () => {
    const mia = await oQueAMiaMudaNoPainel({ user: PLATAFORMA, orgId: ORG, modelos: [], podeEditar: true });
    expect(mia.ia).toBeNull();
  });

  it("a plataforma fora de suporte vê o preço por milhão", async () => {
    const mia = await oQueAMiaMudaNoPainel({ user: PLATAFORMA, orgId: ORG, modelos: [MODELO], podeEditar: true });
    expect(mia.modelos).toEqual([MODELO]);
  });

  it("a sessão de suporte não vê o preço por milhão, e o resto do modelo fica", async () => {
    const mia = await oQueAMiaMudaNoPainel({
      user: SUPORTE_COM_EDICAO,
      orgId: ORG,
      modelos: [MODELO],
      podeEditar: true,
    });
    expect(mia.modelos).toEqual([
      { ...MODELO, input_price_per_million_cents: null, output_price_per_million_cents: null },
    ]);
  });

  it("podeEditar exige o papel do upstream E escolher IA", async () => {
    const base = { orgId: ORG, modelos: [] };
    expect((await oQueAMiaMudaNoPainel({ ...base, user: PLATAFORMA, podeEditar: true })).podeEditar).toBe(true);
    expect((await oQueAMiaMudaNoPainel({ ...base, user: PLATAFORMA, podeEditar: false })).podeEditar).toBe(false);
    expect((await oQueAMiaMudaNoPainel({ ...base, user: ADMIN_DA_EMPRESA, podeEditar: true })).podeEditar).toBe(
      false,
    );
  });
});

describe("recusaDaFuncaoSemChave: o PUT de uma função num provedor sem chave", () => {
  const corpo = { provider: "openai" };

  it("sem chave da empresa nem da instalação: 422 ia_sem_chave, com a frase da função", async () => {
    const res = await recusaDaFuncaoSemChave(ORG, corpo);
    expect(res?.status).toBe(422);
    const json = (await res!.json()) as { error: { code: string; message: string } };
    expect(json.error.code).toBe("ia_sem_chave");
    expect(json.error.message).toMatch(/esta função ficaria sem IA/);
  });

  it("chave da empresa cadastrada mas não validada não conta", async () => {
    estado.credenciais = [{ provider: "openai", is_active: true, validated_at: null }];
    expect((await recusaDaFuncaoSemChave(ORG, corpo))?.status).toBe(422);
  });

  it("com a chave validada da empresa, ou a da instalação, grava", async () => {
    estado.credenciais = [{ provider: "openai", is_active: true, validated_at: VALIDADA }];
    expect(await recusaDaFuncaoSemChave(ORG, corpo)).toBeNull();
    estado.credenciais = [];
    estado.chavesDaInstalacao = { openai: true };
    expect(await recusaDaFuncaoSemChave(ORG, corpo)).toBeNull();
  });

  it("fica de fora: credencial escolhida, endereço próprio, função desligada e provedor de serviço", async () => {
    expect(await recusaDaFuncaoSemChave(ORG, { ...corpo, credential_id: "c1" })).toBeNull();
    expect(await recusaDaFuncaoSemChave(ORG, { ...corpo, base_url: "https://gw.exemplo.test" })).toBeNull();
    expect(await recusaDaFuncaoSemChave(ORG, { ...corpo, is_enabled: false })).toBeNull();
    expect(await recusaDaFuncaoSemChave(ORG, { provider: "elevenlabs" })).toBeNull();
  });
});

describe("padraoDaEmpresaNaMia: o PATCH do padrão num provedor sem chave", () => {
  const admin = clienteAdmin as unknown as Parameters<typeof padraoDaEmpresaNaMia>[0];

  it("sem chave utilizável: 422 ia_sem_chave, com a frase da empresa", async () => {
    const r = await padraoDaEmpresaNaMia(admin, ORG, "openai");
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.resposta.status).toBe(422);
    const json = (await r.resposta.json()) as { error: { code: string; message: string } };
    expect(json.error.code).toBe("ia_sem_chave");
    expect(json.error.message).toMatch(/deixe a empresa seguindo a IA da plataforma/);
  });

  it("com chave: grava, e salvar o padrão é a escolha própria", async () => {
    estado.credenciais = [{ provider: "openai", is_active: true, validated_at: VALIDADA }];
    expect(await padraoDaEmpresaNaMia(admin, ORG, "openai")).toEqual({
      ok: true,
      colunas: { ia_segue_a_plataforma: false },
    });
  });

  it("com só a chave da instalação também grava", async () => {
    estado.chavesDaInstalacao = { anthropic: true };
    expect((await padraoDaEmpresaNaMia(admin, ORG, "anthropic")).ok).toBe(true);
  });
});

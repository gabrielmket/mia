/**
 * FORK MIA (MIA-801, M10) — `plataforma_publicar_followup` QUANDO UMA LEITURA FALHA.
 *
 * Duas leituras da ferramenta não olhavam o `error`:
 *
 * - a da versão em vigor (`followup_flow_versions`), que decide `ja_estava`
 *   quando o rascunho não mudou. Falhando, a ferramenta publicava uma versão
 *   idêntica e auditava `followup_flow.published`. Agora ela lança ANTES de
 *   publicar: nada é gravado, e a chamada seguinte, sem falha, responde
 *   `ja_estava`;
 * - a das versões publicadas dos agentes (`ai_agent_versions`), que decide o
 *   aviso "nenhum agente PUBLICADO o tem armado". Falhando, o aviso mandava
 *   mexer no agente sem ter conferido. Agora a resposta continua `publicou`
 *   (a publicação aconteceu) e o aviso diz que não deu para conferir.
 *
 * O cliente do cenário é envolvido aqui, como na baixa dupla da M9, para que a
 * leitura escolhida devolva `{ data: null, error }`. Dados fictícios.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { cenarioDaImplantacao, clienteMcp, ORG, TODAS_AS_OPERACOES } from "@/tests/helpers/implantacao-em-memoria";
import type { Linha } from "@/tests/helpers/banco-em-memoria";

const estado = vi.hoisted(() => ({ cliente: null as unknown }));

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => estado.cliente }));
vi.mock("@/lib/audit", () => ({
  audit: vi.fn(async () => undefined),
  auditForOrganizations: vi.fn(async () => undefined),
  isServiceRoleConfigured: () => true,
  hashEmail: (e: string) => e,
}));
// Como em `mcp-de-implantacao-operacoes.test.ts`: a chave de embedding existe.
vi.mock("@/lib/ai/embeddings/chave", () => ({ temChaveDeEmbedding: vi.fn(async () => true) }));

const { criarServidorDePlataforma } = await import("@/lib/mcp-plataforma/servidor");
const { audit } = await import("@/lib/audit");

const FLUXO = "Retomada · voltar a quem parou de responder";
const FALHA = { message: "tempo esgotado" };

type Leitura = "versao_publicada" | "agentes";

/**
 * O cenário com o cliente envolvido. Enquanto `falha.leitura` estiver marcada,
 * a leitura escolhida devolve `{ data: null, error }`; o resto do banco
 * responde normal. Desmarcar no meio do teste é a "chamada seguinte, sem falha".
 */
async function preparar() {
  const cenario = cenarioDaImplantacao();
  const tabela = (nome: string) => cenario.banco.tabela(nome) as Linha[];
  const falha: { leitura: Leitura | null } = { leitura: null };

  const original = cenario.cliente;
  estado.cliente = {
    ...original,
    from: (nome: string) => {
      const q = original.from(nome) as Record<string, unknown>;
      if (nome === "followup_flow_versions") {
        const maybeSingle = q.maybeSingle as () => Promise<unknown>;
        q.maybeSingle = async () => (falha.leitura === "versao_publicada" ? { data: null, error: FALHA } : maybeSingle());
      }
      if (nome === "ai_agent_versions") {
        const then = q.then as (ok: (v: unknown) => unknown, erro?: (e: unknown) => unknown) => unknown;
        q.then = (ok: (v: unknown) => unknown, erro?: (e: unknown) => unknown) =>
          falha.leitura === "agentes" ? Promise.resolve(ok({ data: null, error: FALHA, count: null })) : then(ok, erro);
      }
      return q;
    },
  };

  const mcp = await clienteMcp(criarServidorDePlataforma as never, TODAS_AS_OPERACOES);
  const instalado = await mcp.chamar("plataforma_garantir_followup", { organization_id: ORG, modelo: "geral-retomada" });
  expect(instalado.erro, instalado.texto).toBe(false);
  return { mcp, tabela, falha };
}

const publicar = (mcp: Awaited<ReturnType<typeof preparar>>["mcp"]) =>
  mcp.chamar("plataforma_publicar_followup", { organization_id: ORG, fluxo: FLUXO });
const publicacoesAuditadas = () =>
  vi
    .mocked(audit)
    .mock.calls.map(([e]) => e)
    .filter((e) => e.action === "followup_flow.published");

beforeEach(() => {
  vi.mocked(audit).mockClear();
});

describe("plataforma_publicar_followup quando uma leitura falha", () => {
  it("fluxo publicado e sem mudança, a leitura da versão falha: erro, nada gravado; a seguinte responde ja_estava", async () => {
    const c = await preparar();
    const primeira = await publicar(c.mcp);
    expect(primeira.erro, primeira.texto).toBe(false);
    expect(primeira.dados.desfecho).toBe("publicou");
    expect(c.tabela("followup_flow_versions")).toHaveLength(1);
    vi.mocked(audit).mockClear();

    c.falha.leitura = "versao_publicada";
    const r = await publicar(c.mcp);
    // O banco antes da resposta: sem a conferência do erro, aqui nascem 2 versões.
    expect(c.tabela("followup_flow_versions")).toHaveLength(1);
    expect(publicacoesAuditadas()).toHaveLength(0);
    expect(r.erro).toBe(true);
    expect(r.texto).toContain("não consegui conferir a versão publicada do fluxo: tempo esgotado");

    c.falha.leitura = null;
    const seguinte = await publicar(c.mcp);
    expect(seguinte.erro, seguinte.texto).toBe(false);
    expect(seguinte.dados.desfecho).toBe("ja_estava");
    expect(c.tabela("followup_flow_versions")).toHaveLength(1);
    expect(publicacoesAuditadas()).toHaveLength(0);
    await c.mcp.fechar();
  });

  it("publicar, a leitura dos agentes falha: publicou, 1 versão, e o aviso diz que não conferiu", async () => {
    const c = await preparar();
    c.falha.leitura = "agentes";
    const r = await publicar(c.mcp);
    expect(r.erro, r.texto).toBe(false);
    expect(r.dados.desfecho).toBe("publicou");
    expect(c.tabela("followup_flow_versions")).toHaveLength(1);
    expect(publicacoesAuditadas()).toHaveLength(1);
    const avisos = (r.dados.avisos as string[]).join(" ");
    expect(avisos).not.toContain("nenhum agente PUBLICADO o tem armado");
    expect(avisos).toContain(
      "Não consegui conferir se algum agente PUBLICADO tem este fluxo armado. Confira em plataforma_ver_agentes antes de mexer no agente.",
    );
    await c.mcp.fechar();
  });

  it("publicar, sem falha e sem agente armado: o aviso de hoje continua", async () => {
    const c = await preparar();
    const r = await publicar(c.mcp);
    expect(r.erro, r.texto).toBe(false);
    expect(r.dados.desfecho).toBe("publicou");
    expect(c.tabela("followup_flow_versions")).toHaveLength(1);
    const avisos = (r.dados.avisos as string[]).join(" ");
    expect(avisos).toContain("nenhum agente PUBLICADO o tem armado");
    expect(avisos).not.toContain("Não consegui conferir");
    await c.mcp.fechar();
  });
});

/**
 * FORK MIA (MIA-537, fusão 1.130 a 1.132) — `plataforma_publicar_followup` e a
 * ESPERA POR DATA do upstream 1.131 (#5346).
 *
 * A rota de publicar passou a conferir que a espera `until_lead_date` aponta
 * para um campo de data que existe num funil da empresa. A ferramenta do MCP
 * publica pelo mesmo `validateFlowForPublish` e agora lê os mesmos campos:
 * sem isso, um fluxo montado na tela com um campo que depois sumiu publicaria
 * pelo MCP e esperaria para sempre por uma data que ninguém grava.
 *
 * Diferença de propósito em relação à rota: aqui a leitura dos funis que
 * falha para a publicação (como a leitura dos canais ao lado), em vez de virar
 * ausência. Dados fictícios.
 */
import { describe, expect, it, vi } from "vitest";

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
vi.mock("@/lib/ai/embeddings/chave", () => ({ temChaveDeEmbedding: vi.fn(async () => true) }));

const { criarServidorDePlataforma } = await import("@/lib/mcp-plataforma/servidor");

const FLUXO = "Retomada · voltar a quem parou de responder";
const CAMPO = "retomar_em";

async function preparar(opcoes: { funisFalham?: boolean } = {}) {
  const cenario = cenarioDaImplantacao();
  const tabela = (nome: string) => cenario.banco.tabela(nome) as Linha[];
  const funisFalham = { agora: false };
  const original = cenario.cliente;
  estado.cliente = {
    ...original,
    from: (nome: string) => {
      const q = original.from(nome) as Record<string, unknown>;
      if (nome === "crm_pipelines" && opcoes.funisFalham) {
        const then = q.then as (ok: (v: unknown) => unknown, erro?: (e: unknown) => unknown) => unknown;
        q.then = (ok: (v: unknown) => unknown, erro?: (e: unknown) => unknown) =>
          funisFalham.agora
            ? Promise.resolve(ok({ data: null, error: { message: "tempo esgotado" }, count: null }))
            : then(ok, erro);
      }
      return q;
    },
  };

  const mcp = await clienteMcp(criarServidorDePlataforma as never, TODAS_AS_OPERACOES);
  const instalado = await mcp.chamar("plataforma_garantir_followup", { organization_id: ORG, modelo: "geral-retomada" });
  expect(instalado.erro, instalado.texto).toBe(false);

  // A primeira espera do modelo passa a esperar pela data do campo.
  const fluxo = tabela("followup_flow_pointers")[0]!;
  const grafo = fluxo.draft_graph as { nodes: Array<{ type: string; config: Linha }> };
  const espera = grafo.nodes.find((n) => n.type === "wait");
  expect(espera, "o modelo geral-retomada tem uma espera").toBeDefined();
  espera!.config = { mode: "until_lead_date", key: CAMPO };

  return { mcp, tabela, funisFalham };
}

const publicar = (mcp: Awaited<ReturnType<typeof preparar>>["mcp"]) =>
  mcp.chamar("plataforma_publicar_followup", { organization_id: ORG, fluxo: FLUXO });

function darCampoDeData(tabela: (nome: string) => Linha[]) {
  const funil = tabela("crm_pipelines").find((f) => f.organization_id === ORG);
  if (funil) {
    funil.settings = { fields: [{ key: CAMPO, label: "Retomar em", type: "date" }] };
    return;
  }
  tabela("crm_pipelines").push({
    id: "0d000000-0000-4000-8000-000000000537",
    organization_id: ORG,
    name: "Vendas",
    slug: "vendas",
    description: null,
    position: 1000,
    is_default: true,
    is_client_pipeline: false,
    is_archived: false,
    vocabulary: {},
    settings: { fields: [{ key: CAMPO, label: "Retomar em", type: "date" }] },
  });
}

describe("plataforma_publicar_followup com espera por data (#5346)", () => {
  it("⭐ campo que não existe nos funis da empresa: recusa e nada é publicado", async () => {
    const c = await preparar();
    const r = await publicar(c.mcp);
    expect(r.erro).toBe(true);
    expect(r.texto).toContain(`o campo «${CAMPO}» não é um campo de data dos funis desta conta`);
    expect(c.tabela("followup_flow_versions")).toHaveLength(0);
    await c.mcp.fechar();
  });

  it("controle: com o campo de data no funil, publica", async () => {
    const c = await preparar();
    darCampoDeData(c.tabela);
    const r = await publicar(c.mcp);
    expect(r.erro, r.texto).toBe(false);
    expect(r.dados.desfecho).toBe("publicou");
    expect(c.tabela("followup_flow_versions")).toHaveLength(1);
    await c.mcp.fechar();
  });

  it("a leitura dos funis falha: erro, nada publicado (a rota trataria como ausência)", async () => {
    const c = await preparar({ funisFalham: true });
    darCampoDeData(c.tabela);
    c.funisFalham.agora = true;
    const r = await publicar(c.mcp);
    expect(r.erro).toBe(true);
    expect(r.texto).toContain("não consegui ler os campos de data dos funis: tempo esgotado");
    expect(c.tabela("followup_flow_versions")).toHaveLength(0);
    await c.mcp.fechar();
  });
});

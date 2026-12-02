/**
 * FORK MIA (MIA-487) — o "Aviso no grupo" pelo MCP de plataforma.
 *
 * Desde a fronteira com o aviso de caso do upstream, a ação `notify_group` exige
 * o número da PRÓPRIA empresa e o id do grupo: o modo sem os dois (pelo número
 * da plataforma, no grupo do painel) saiu. O que se mede é o BANCO:
 *
 *   • com número e grupo, `plataforma_garantir_automacao` grava a ação como
 *     veio (as 3 chaves do `config`, nem uma a mais);
 *   • sem os dois, ou só com um, a montagem RECUSA e a recusa diz o que falta,
 *     sem gravar nada;
 *   • o catálogo de `plataforma_listar_modelos` mostra o formato novo.
 *
 * Nenhum dado daqui é de cliente real: empresa fictícia e ids inventados.
 */
import { describe, expect, it, vi } from "vitest";

import {
  cenarioDaImplantacao,
  clienteMcp,
  NUMERO,
  ORG,
  TODAS_AS_OPERACOES,
} from "@/tests/helpers/implantacao-em-memoria";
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

async function preparar() {
  const cenario = cenarioDaImplantacao({ comNumero: true });
  estado.cliente = cenario.cliente;
  const mcp = await clienteMcp(criarServidorDePlataforma as never, TODAS_AS_OPERACOES);
  return { ...cenario, mcp, tabela: (nome: string) => cenario.banco.tabela(nome) as Linha[] };
}

const GRUPO = "120363000000000487@g.us";
const TEXTO = "Retorno: {{nome}} ({{telefone}})";

const regraCom = (config: Record<string, unknown>) => ({
  organization_id: ORG,
  nome: "Avisar o comercial no grupo",
  gatilho: "lead.stage_changed",
  acoes: [{ type: "notify_group", config }],
});

describe("plataforma_garantir_automacao com o Aviso no grupo", () => {
  it("com o número da empresa e o grupo, grava a ação como veio", async () => {
    const { mcp, tabela } = await preparar();
    const config = { channel_session_id: NUMERO, chat_id: GRUPO, template: TEXTO };
    const r = await mcp.chamar("plataforma_garantir_automacao", regraCom(config));
    expect(r.erro, r.texto).toBe(false);
    const [regra] = tabela("automation_rules");
    expect(regra!.actions).toEqual([{ type: "notify_group", config }]);
  });

  it("sem número e sem grupo, RECUSA dizendo o que falta, e não grava nada", async () => {
    const { mcp, tabela } = await preparar();
    const r = await mcp.chamar("plataforma_garantir_automacao", regraCom({ template: TEXTO }));
    expect(r.erro, "a regra sem destino passou: o modo pelo número da plataforma voltou").toBe(true);
    expect(r.texto).toContain("channel_session_id");
    expect(r.texto).toContain("chat_id");
    expect(r.texto).toContain("Aviso no grupo");
    expect(tabela("automation_rules")).toHaveLength(0);
  });

  it("só com o grupo, RECUSA pedindo o número da empresa", async () => {
    const { mcp, tabela } = await preparar();
    const r = await mcp.chamar("plataforma_garantir_automacao", regraCom({ chat_id: GRUPO, template: TEXTO }));
    expect(r.erro).toBe(true);
    expect(r.texto).toContain("número da própria empresa");
    expect(tabela("automation_rules")).toHaveLength(0);
  });

  it("o catálogo mostra o formato com número e grupo", async () => {
    const { mcp } = await preparar();
    const r = await mcp.chamar("plataforma_listar_modelos", { secoes: ["automacoes"] });
    expect(r.erro, r.texto).toBe(false);
    expect(r.texto).toContain("Aviso no grupo");
    expect(r.texto).toContain("chat_id");
    expect(r.texto).toContain("channel_session_id");
  });
});

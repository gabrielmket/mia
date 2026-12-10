/**
 * FORK MIA (MIA-785, M9, dívida 33) — A REDAÇÃO DOS ARGUMENTOS NÃO MUDA A
 * RESPOSTA DE UMA ESCRITA.
 *
 * Se a redação dos argumentos de uma importação (ou o resumo por cima dela)
 * lançar depois do handler, a escrita já aconteceu: a resposta é a mesma de uma
 * chamada normal, e a linha `plataforma.mcp_executado` sai com
 * `argumentos: { redacao_falhou: true }`, nunca com os argumentos crus (nas
 * importações eles são a lista de pessoas do cliente).
 *
 * Nenhum dado daqui é de cliente real: empresa fictícia, e-mails `@exemplo.invalid`.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import type * as Redacao from "@/lib/mcp-plataforma/importacao/auditoria";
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
// A função de verdade, num dublê que o caso faz lançar.
vi.mock("@/lib/mcp-plataforma/importacao/auditoria", async (original) => {
  const o = await original<typeof Redacao>();
  return { ...o, argumentosParaAuditoria: vi.fn(o.argumentosParaAuditoria) };
});

const { criarServidorDePlataforma } = await import("@/lib/mcp-plataforma/servidor");
const { argumentosParaAuditoria } = await import("@/lib/mcp-plataforma/importacao/auditoria");
const { audit } = await import("@/lib/audit");

const SAIU = "saiu@exemplo.invalid";
const VOLTOU = "voltou@exemplo.invalid";

async function preparar() {
  const cenario = cenarioDaImplantacao();
  estado.cliente = cenario.cliente;
  const mcp = await clienteMcp(criarServidorDePlataforma as never, TODAS_AS_OPERACOES);
  return { mcp, tabela: (nome: string) => cenario.banco.tabela(nome) as Linha[] };
}

type LinhaDeAuditoria = { action: string; metadata?: Record<string, unknown> };
const executadas = () =>
  vi
    .mocked(audit)
    .mock.calls.map(([e]) => e as LinhaDeAuditoria)
    .filter((e) => e.action === "plataforma.mcp_executado");

beforeEach(() => {
  vi.mocked(audit).mockClear();
  vi.mocked(argumentosParaAuditoria).mockClear();
});

describe("a redação dos argumentos nunca muda a resposta de uma escrita", () => {
  it("a redação lança: a resposta é a da escrita, a supressão ficou, e a linha sai com redacao_falhou, sem os endereços", async () => {
    // A mesma importação em dois cenários iguais: com a redação funcionando e com ela lançando.
    const pedido = { organization_id: ORG, enderecos: [SAIU, VOLTOU], de_onde: "Ferramenta anterior" };

    const normal = await preparar();
    const esperada = await normal.mcp.chamar("plataforma_importar_supressao", pedido);
    expect(esperada.erro, esperada.texto).toBe(false);
    await normal.mcp.fechar();
    vi.mocked(audit).mockClear();

    const c = await preparar();
    vi.mocked(argumentosParaAuditoria).mockImplementationOnce(() => {
      throw new Error("a redação quebrou");
    });
    const r = await c.mcp.chamar("plataforma_importar_supressao", pedido);

    expect(argumentosParaAuditoria).toHaveBeenCalled();
    expect(r.erro, r.texto).toBe(false);
    expect(r.texto).toBe(esperada.texto);
    expect(r.dados).toMatchObject({ desfecho: "importou", acrescentadas: 2 });
    expect(c.tabela("campaign_suppressions")).toHaveLength(2);

    const linhas = executadas();
    expect(linhas).toHaveLength(1);
    const metadata = linhas[0]!.metadata!;
    expect(metadata).toMatchObject({
      ferramenta: "plataforma_importar_supressao",
      operacao: "implantar_configuracao",
      argumentos: { redacao_falhou: true },
      resultado: { desfechos: { importou: 1 } },
    });
    expect(metadata).toHaveProperty("token_id");
    expect(typeof metadata.duracao_ms).toBe("number");
    const json = JSON.stringify(metadata);
    expect(json).not.toContain(SAIU);
    expect(json).not.toContain(VOLTOU);
    await c.mcp.fechar();
  });
});

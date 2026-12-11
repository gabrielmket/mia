/**
 * FORK MIA (MIA-772, sobra da M5) — AS IMPORTAÇÕES DE E-MAIL DIZEM O DESFECHO, E
 * A AUDITORIA NUNCA MUDA A RESPOSTA DE UMA ESCRITA.
 *
 * 1. `plataforma_importar_consentimentos` e `plataforma_importar_supressao`
 *    respondem `desfecho` no topo (`importou`, `ja_estava`, `nao_importou`),
 *    com as contagens de sempre ao lado. Com isso a linha
 *    `plataforma.mcp_executado` delas ganha o `resultado` do #310.
 * 2. Se a conta do desfecho para a auditoria lançar, a escrita já aconteceu: a
 *    resposta é a mesma de quando a conta funciona, e a linha sai sem
 *    `resultado`.
 *
 * Nenhum dado daqui é de cliente real: empresa fictícia, e-mails `@exemplo.invalid`.
 */
import { randomUUID } from "node:crypto";

import { beforeEach, describe, expect, it, vi } from "vitest";

import type * as Desfechos from "@/lib/mcp-plataforma/desfechos-na-auditoria";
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
// A função de verdade, num dublê que um caso pode fazer lançar.
vi.mock("@/lib/mcp-plataforma/desfechos-na-auditoria", async (original) => {
  const o = await original<typeof Desfechos>();
  return { ...o, desfechosParaAuditoria: vi.fn(o.desfechosParaAuditoria) };
});

const { criarServidorDePlataforma } = await import("@/lib/mcp-plataforma/servidor");
const { desfechoDaImportacao } = await import("@/lib/mcp-plataforma/ferramentas/email-marketing");
const { desfechosParaAuditoria } = await import("@/lib/mcp-plataforma/desfechos-na-auditoria");
const { audit } = await import("@/lib/audit");

const OPERACOES = [...TODAS_AS_OPERACOES, "importar_consentimentos"];
const ANA = "ana@exemplo.invalid";
const BETO = "beto@exemplo.invalid";

async function preparar() {
  const cenario = cenarioDaImplantacao();
  for (const email of [ANA, BETO]) {
    cenario.banco.tabela("contacts").push({
      id: randomUUID(),
      organization_id: ORG,
      email,
      email_normalized: email,
      consent: null,
      is_anonymized: false,
    });
  }
  estado.cliente = cenario.cliente;
  const mcp = await clienteMcp(criarServidorDePlataforma as never, OPERACOES);
  return { mcp, tabela: (nome: string) => cenario.banco.tabela(nome) as Linha[] };
}

type LinhaDeAuditoria = { action: string; metadata?: Record<string, unknown> };
const executadas = () =>
  vi
    .mocked(audit)
    .mock.calls.map(([e]) => e as LinhaDeAuditoria)
    .filter((e) => e.action === "plataforma.mcp_executado");

const aceite = (email: string) => ({ email, data: "2026-05-10", origem: "Formulário do site" });

beforeEach(() => {
  vi.mocked(audit).mockClear();
  vi.mocked(desfechosParaAuditoria).mockClear();
});

describe("desfechoDaImportacao", () => {
  it("gravou ao menos uma: importou; nada novo e algo já lá: ja_estava; nada gravado nem já lá: nao_importou", () => {
    expect(desfechoDaImportacao(1, 0)).toBe("importou");
    expect(desfechoDaImportacao(1, 5)).toBe("importou");
    expect(desfechoDaImportacao(0, 2)).toBe("ja_estava");
    expect(desfechoDaImportacao(0, 0)).toBe("nao_importou");
  });
});

describe("plataforma_importar_consentimentos responde o desfecho", () => {
  it("a primeira chamada importa; a mesma de novo responde ja_estava; e a trilha leva os dois", async () => {
    const c = await preparar();
    const linhas = [aceite(ANA), aceite(BETO)];

    const primeira = await c.mcp.chamar("plataforma_importar_consentimentos", { organization_id: ORG, linhas });
    expect(primeira.erro, primeira.texto).toBe(false);
    expect(primeira.dados).toMatchObject({ desfecho: "importou", lidas: 2, gravadas: 2, ja_estavam: 0 });
    expect(c.tabela("mia_email_consentimentos")).toHaveLength(2);

    const segunda = await c.mcp.chamar("plataforma_importar_consentimentos", { organization_id: ORG, linhas });
    expect(segunda.erro, segunda.texto).toBe(false);
    expect(segunda.dados).toMatchObject({ desfecho: "ja_estava", lidas: 2, gravadas: 0, ja_estavam: 2 });
    expect(c.tabela("mia_email_consentimentos")).toHaveLength(2);

    const [linha1, linha2] = executadas();
    expect(executadas()).toHaveLength(2);
    expect(linha1!.metadata!.resultado).toEqual({ desfechos: { importou: 1 } });
    expect(linha2!.metadata!.resultado).toEqual({ desfechos: { ja_estava: 1 } });
    await c.mcp.fechar();
  });

  it("nenhuma linha gravada nem já lá (sem contato): nao_importou, e a recusa continua na resposta", async () => {
    const c = await preparar();
    const r = await c.mcp.chamar("plataforma_importar_consentimentos", {
      organization_id: ORG,
      linhas: [aceite("ninguem@exemplo.invalid")],
    });
    expect(r.erro, r.texto).toBe(false);
    expect(r.dados).toMatchObject({ desfecho: "nao_importou", gravadas: 0, ja_estavam: 0, sem_contato: 1 });
    expect(r.dados.recusadas).toHaveLength(1);
    expect(c.tabela("mia_email_consentimentos")).toHaveLength(0);
    await c.mcp.fechar();
  });
});

describe("plataforma_importar_supressao responde o desfecho", () => {
  it("a primeira chamada importa; a mesma de novo responde ja_estava; e a trilha leva os dois", async () => {
    const c = await preparar();
    const pedido = { organization_id: ORG, enderecos: ["saiu@exemplo.invalid", "voltou@exemplo.invalid"], de_onde: "Ferramenta anterior" };

    const primeira = await c.mcp.chamar("plataforma_importar_supressao", pedido);
    expect(primeira.erro, primeira.texto).toBe(false);
    expect(primeira.dados).toMatchObject({ desfecho: "importou", lidas: 2, acrescentadas: 2, ja_estavam: 0 });
    expect(c.tabela("campaign_suppressions")).toHaveLength(2);

    const segunda = await c.mcp.chamar("plataforma_importar_supressao", pedido);
    expect(segunda.erro, segunda.texto).toBe(false);
    expect(segunda.dados).toMatchObject({ desfecho: "ja_estava", lidas: 2, acrescentadas: 0, ja_estavam: 2 });
    expect(c.tabela("campaign_suppressions")).toHaveLength(2);

    const [linha1, linha2] = executadas();
    expect(executadas()).toHaveLength(2);
    expect(linha1!.metadata!.resultado).toEqual({ desfechos: { importou: 1 } });
    expect(linha2!.metadata!.resultado).toEqual({ desfechos: { ja_estava: 1 } });
    await c.mcp.fechar();
  });

  it("nenhum endereço válido: nao_importou", async () => {
    const c = await preparar();
    const r = await c.mcp.chamar("plataforma_importar_supressao", {
      organization_id: ORG,
      enderecos: ["nao-e-email"],
      de_onde: "Ferramenta anterior",
    });
    expect(r.erro, r.texto).toBe(false);
    expect(r.dados).toMatchObject({ desfecho: "nao_importou", acrescentadas: 0, ja_estavam: 0 });
    expect(c.tabela("campaign_suppressions")).toHaveLength(0);
    await c.mcp.fechar();
  });
});

describe("a auditoria nunca muda a resposta de uma escrita", () => {
  it("a conta do desfecho lança: a resposta é a da escrita, a escrita ficou, e a linha sai sem `resultado`", async () => {
    // A mesma importação em dois cenários iguais: com a conta funcionando e com ela lançando.
    const pedido = { organization_id: ORG, enderecos: ["saiu@exemplo.invalid"], de_onde: "Ferramenta anterior" };

    const normal = await preparar();
    const esperada = await normal.mcp.chamar("plataforma_importar_supressao", pedido);
    expect(esperada.erro, esperada.texto).toBe(false);
    await normal.mcp.fechar();
    vi.mocked(audit).mockClear();

    const c = await preparar();
    vi.mocked(desfechosParaAuditoria).mockImplementationOnce(() => {
      throw new Error("a conta do desfecho quebrou");
    });
    const r = await c.mcp.chamar("plataforma_importar_supressao", pedido);

    expect(desfechosParaAuditoria).toHaveBeenCalled();
    expect(r.erro, r.texto).toBe(false);
    expect(r.texto).toBe(esperada.texto);
    expect(r.dados).toMatchObject({ desfecho: "importou", acrescentadas: 1 });
    expect(c.tabela("campaign_suppressions")).toHaveLength(1);

    const linhas = executadas();
    expect(linhas).toHaveLength(1);
    expect(linhas[0]!.metadata).toMatchObject({
      ferramenta: "plataforma_importar_supressao",
      operacao: "implantar_configuracao",
    });
    expect(linhas[0]!.metadata).not.toHaveProperty("resultado");
    await c.mcp.fechar();
  });
});

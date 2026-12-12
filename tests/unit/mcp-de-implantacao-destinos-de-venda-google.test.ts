/**
 * FORK MIA (MIA-889) — O DESTINO DE VENDA POR CONTA DO GOOGLE ADS (upstream
 * 1.130, migration 9518) pelo MCP de plataforma, pelo protocolo, contra tabelas
 * em memória. A empresa é a fictícia Academia Alfa, com contas do Google Ads
 * inventadas.
 *
 * O que se mede é o banco: a linha gravada em `google_ads_purchase_destinations`
 * é a que a tela gravaria (a mesma função, `gravarDestinoDeVendaGoogle`); destino
 * novo nasce PAUSADO; a segunda chamada não escreve; destino ligado não é
 * editado; conta não citada fica como está; a recusa ensina e não grava nada.
 *
 * ⚠️ NUNCA fala com o Google: `fetch` é um dublê e o teste confere que ninguém o
 * chamou.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AUTOR, cenarioDaImplantacao, clienteMcp, ORG, TODAS_AS_OPERACOES } from "@/tests/helpers/implantacao-em-memoria";
import type { Linha } from "@/tests/helpers/banco-em-memoria";

const estado = vi.hoisted(() => ({ cliente: null as unknown }));

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => estado.cliente }));
vi.mock("@/lib/audit", () => ({
  audit: vi.fn(async () => undefined),
  auditForOrganizations: vi.fn(async () => undefined),
  isServiceRoleConfigured: () => true,
  hashEmail: (e: string) => e,
}));
vi.mock("@/lib/plataformas-de-anuncio/credenciais", () => ({ lerCredencial: async () => ({ ok: false, motivo: "sem_conexao" }) }));

const { criarServidorDePlataforma } = await import("@/lib/mcp-plataforma/servidor");
const { audit } = await import("@/lib/audit");

const TABELA = "google_ads_purchase_destinations";
// Contas do Google Ads inventadas.
const CONTA_A = "1112223333";
const CONTA_B = "4445556666";
const MCC = "9998887777";

async function preparar(operacoes: string[] = TODAS_AS_OPERACOES) {
  const cenario = cenarioDaImplantacao();
  const org = cenario.banco.tabela("organizations")[0] as Linha;
  Object.assign(org, { display_name: "Academia Alfa", legal_name: "Academia Alfa LTDA", slug: "academia-alfa" });
  estado.cliente = cenario.cliente;
  const mcp = await clienteMcp(criarServidorDePlataforma as never, operacoes);
  return { ...cenario, mcp, tabela: (nome: string) => cenario.banco.tabela(nome) as Linha[] };
}

const destinos = (tabela: (n: string) => Linha[]) =>
  tabela(TABELA).map((l) => [l.google_customer_id, l.google_login_customer_id, l.google_action_id, l.enabled]);

function conexaoGoogleMandando(tabela: (n: string) => Linha[]) {
  tabela("ad_platform_connections").push({
    organization_id: ORG,
    platform: "google_ads",
    google_refresh_token_encrypted: "REFRESH-CIFRADO-QUE-NUNCA-SAI",
    google_customer_id: "1231231234",
    google_login_customer_id: null,
    google_conversion_action_id: "7000000001",
    enabled: true,
  });
}

const idaAoGoogle = vi.fn();
beforeEach(() => {
  vi.mocked(audit).mockClear();
  idaAoGoogle.mockReset();
  vi.stubGlobal("fetch", idaAoGoogle);
});
afterEach(() => {
  expect(idaAoGoogle).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
});

describe("plataforma_garantir_destinos_de_venda_do_google", () => {
  it("⭐ grava pela régua da tela, PAUSADO, e a segunda chamada não escreve nada", async () => {
    const { mcp, tabela, banco } = await preparar();
    const pedido = {
      organization_id: ORG,
      destinos: [
        { conta: "111-222-3333", acao_de_conversao_id: "7123456789" },
        { conta: CONTA_B, conta_gerente: "999-888-7777", acao_de_conversao_id: "7123456790" },
      ],
    };
    const r = await mcp.chamar("plataforma_garantir_destinos_de_venda_do_google", pedido);
    expect(r.erro, r.texto).toBe(false);
    // Os hífens saem, como na tela; nasce pausado.
    expect(destinos(tabela)).toEqual([
      [CONTA_A, null, "7123456789", false],
      [CONTA_B, MCC, "7123456790", false],
    ]);
    expect(tabela(TABELA).every((l) => l.organization_id === ORG && l.updated_by === AUTOR)).toBe(true);
    expect((r.dados.destinos as Array<{ conta: string; desfecho: string; ligado: boolean }>).map((d) => [d.conta, d.desfecho, d.ligado])).toEqual([
      [CONTA_A, "criou", false],
      [CONTA_B, "criou", false],
    ]);
    expect(r.dados.como_ligar).toContain("Vendas por conta do Google Ads");
    // Sem a conexão mandando, nada a avisar.
    expect(r.dados.avisos).toBeUndefined();
    // A trilha é a da tela, com a origem.
    expect(vi.mocked(audit)).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "google_ads_purchase_destinations.updated",
        organizationId: ORG,
        actorUserId: AUTOR,
        metadata: { google_customer_id: CONTA_A, enabled: false, via: "mcp_plataforma" },
      }),
    );

    const escritas = banco.escritas.length;
    vi.mocked(audit).mockClear();
    const deNovo = await mcp.chamar("plataforma_garantir_destinos_de_venda_do_google", pedido);
    expect(deNovo.erro, deNovo.texto).toBe(false);
    expect((deNovo.dados.destinos as Array<{ desfecho: string }>).map((d) => d.desfecho)).toEqual(["ja_estava", "ja_estava"]);
    expect(banco.escritas.length).toBe(escritas);
    // A trilha do servidor (`plataforma.mcp_executado`) sai sempre; a do destino, não.
    expect(vi.mocked(audit).mock.calls.filter(([a]) => a.action === "google_ads_purchase_destinations.updated")).toEqual([]);
  });

  it("muda o pausado sem ligar, mantém a conta gerente ausente, tira com null e não toca a conta não citada", async () => {
    const { mcp, tabela } = await preparar();
    await mcp.chamar("plataforma_garantir_destinos_de_venda_do_google", {
      organization_id: ORG,
      destinos: [
        { conta: CONTA_A, conta_gerente: MCC, acao_de_conversao_id: "7123456789" },
        { conta: CONTA_B, acao_de_conversao_id: "7123456790" },
      ],
    });

    // Sem `conta_gerente`: fica a que estava; a ação muda; continua pausado.
    const r = await mcp.chamar("plataforma_garantir_destinos_de_venda_do_google", {
      organization_id: ORG,
      destinos: [{ conta: CONTA_A, acao_de_conversao_id: "7000000002" }],
    });
    expect(r.erro, r.texto).toBe(false);
    expect((r.dados.destinos as Array<{ desfecho: string }>)[0]!.desfecho).toBe("atualizou");
    expect(destinos(tabela)).toEqual([
      [CONTA_A, MCC, "7000000002", false],
      [CONTA_B, null, "7123456790", false],
    ]);

    const semGerente = await mcp.chamar("plataforma_garantir_destinos_de_venda_do_google", {
      organization_id: ORG,
      destinos: [{ conta: CONTA_A, conta_gerente: null, acao_de_conversao_id: "7000000002" }],
    });
    expect((semGerente.dados.destinos as Array<{ desfecho: string }>)[0]!.desfecho).toBe("atualizou");
    expect(destinos(tabela)[0]).toEqual([CONTA_A, null, "7000000002", false]);
  });

  it("destino LIGADO (pela tela): igual é `ja_estava`; mudar é recusado sem gravar", async () => {
    const { mcp, tabela, banco } = await preparar();
    tabela(TABELA).push({
      id: "0f000000-0000-4000-8000-000000000001",
      organization_id: ORG,
      google_customer_id: CONTA_A,
      google_login_customer_id: null,
      google_action_id: "7123456789",
      enabled: true,
      configured_at: "2026-12-01T12:00:00Z",
      created_at: "2026-12-01T12:00:00Z",
    });
    const escritas = banco.escritas.length;

    const igual = await mcp.chamar("plataforma_garantir_destinos_de_venda_do_google", {
      organization_id: ORG,
      destinos: [{ conta: CONTA_A, acao_de_conversao_id: "7123456789" }],
    });
    expect(igual.erro, igual.texto).toBe(false);
    expect(igual.dados.destinos).toEqual([
      { conta: CONTA_A, conta_gerente: null, acao_de_conversao_id: "7123456789", ligado: true, desfecho: "ja_estava" },
    ]);

    const mudar = await mcp.chamar("plataforma_garantir_destinos_de_venda_do_google", {
      organization_id: ORG,
      destinos: [
        { conta: CONTA_B, acao_de_conversao_id: "7123456790" },
        { conta: CONTA_A, acao_de_conversao_id: "7000000002" },
      ],
    });
    expect(mudar.erro).toBe(true);
    expect(mudar.texto).toContain("LIGADO");
    expect(mudar.texto).toContain("Nada foi gravado");
    // Nem a conta B, que vinha antes na lista.
    expect(banco.escritas.length).toBe(escritas);
    expect(destinos(tabela)).toEqual([[CONTA_A, null, "7123456789", true]]);
  });

  it("a recusa ensina e não grava: conta, conta gerente e ação fora do formato, conta repetida", async () => {
    const { mcp, banco } = await preparar();
    const casos: Array<[Record<string, unknown>, string]> = [
      [{ conta: "12345", acao_de_conversao_id: "7123456789" }, "`conta` «12345»"],
      [{ conta: CONTA_A, conta_gerente: "abc", acao_de_conversao_id: "7123456789" }, "`conta_gerente` «abc»"],
      [{ conta: CONTA_A, acao_de_conversao_id: "AW-123" }, "`acao_de_conversao_id` «AW-123»"],
    ];
    for (const [destino, trecho] of casos) {
      const r = await mcp.chamar("plataforma_garantir_destinos_de_venda_do_google", { organization_id: ORG, destinos: [destino] });
      expect(r.erro, JSON.stringify(destino)).toBe(true);
      expect(r.texto).toContain(trecho);
      expect(r.texto).toContain("Nada foi gravado");
    }
    const repetida = await mcp.chamar("plataforma_garantir_destinos_de_venda_do_google", {
      organization_id: ORG,
      destinos: [
        { conta: CONTA_A, acao_de_conversao_id: "7123456789" },
        { conta: "111-222-3333", acao_de_conversao_id: "7123456790" },
      ],
    });
    expect(repetida.erro).toBe(true);
    expect(repetida.texto).toContain(`A conta ${CONTA_A} aparece duas vezes`);
    expect(banco.escritas.filter((e) => e.tabela === TABELA)).toEqual([]);
  });

  it("com a conexão MANDANDO, avisa que a venda da conta fica pendente até ligar, e que é o primeiro destino", async () => {
    const { mcp, tabela } = await preparar();
    conexaoGoogleMandando(tabela);
    const r = await mcp.chamar("plataforma_garantir_destinos_de_venda_do_google", {
      organization_id: ORG,
      destinos: [{ conta: CONTA_A, acao_de_conversao_id: "7123456789" }],
    });
    expect(r.erro, r.texto).toBe(false);
    const avisos = r.dados.avisos as string[];
    expect(avisos[0]).toContain(`${CONTA_A} fica pendente (destino_google_venda_pausado)`);
    expect(avisos[1]).toContain("origem_google_do_negocio_ausente");
    expect(r.texto).not.toContain("REFRESH-CIFRADO-QUE-NUNCA-SAI");
    // Montar não liga: nem o destino nem a conexão mudaram de estado.
    expect(destinos(tabela)).toEqual([[CONTA_A, null, "7123456789", false]]);
  });

  it("quem só tem token sem `implantar_configuracao` não grava", async () => {
    const { mcp, tabela } = await preparar([]);
    const r = await mcp.chamar("plataforma_garantir_destinos_de_venda_do_google", {
      organization_id: ORG,
      destinos: [{ conta: CONTA_A, acao_de_conversao_id: "7123456789" }],
    });
    expect(r.erro).toBe(true);
    expect(r.texto).toContain("implantar_configuracao");
    expect(tabela(TABELA)).toEqual([]);
  });
});

describe("plataforma_ver_conversoes · destinos_de_venda_do_google", () => {
  it("é leitura livre e devolve cada conta com a ação, a conta gerente, se está ligada e desde quando vale", async () => {
    const { mcp, tabela } = await preparar([]);
    const vazio = await mcp.chamar("plataforma_ver_conversoes", { organization_id: ORG });
    expect(vazio.erro, vazio.texto).toBe(false);
    expect(vazio.dados.destinos_de_venda_do_google).toEqual([]);

    tabela(TABELA).push({
      id: "0f000000-0000-4000-8000-000000000002",
      organization_id: ORG,
      google_customer_id: CONTA_B,
      google_login_customer_id: MCC,
      google_action_id: "7123456790",
      enabled: true,
      configured_at: "2026-12-02T12:00:00Z",
      created_at: "2026-12-02T12:00:00Z",
    });
    const r = await mcp.chamar("plataforma_ver_conversoes", { organization_id: ORG });
    expect(r.dados.destinos_de_venda_do_google).toEqual([
      { conta: CONTA_B, conta_gerente: MCC, acao_de_conversao_id: "7123456790", ligado: true, vale_desde: "2026-12-02T12:00:00Z" },
    ]);
  });
});

/**
 * FORK MIA (MIA-458) · `plataforma_ver_numeros_fora_do_ar`, pelo servidor
 * inteiro (tools/list, a conferência dos argumentos, o handler e a resposta),
 * sobre o banco em memória dos testes do MCP de implantação.
 *
 * O que este arquivo prova:
 *  - a empresa de DEMONSTRAÇÃO (Vita Odonto) e a suspensa ficam fora da lista;
 *  - o telefone sai só com os 4 últimos dígitos;
 *  - o piscar do DEPLOY (STOPPED há 3 min) não conta;
 *  - a régua é UMA: o que a ferramenta lista é o que o bloco `canais` da
 *    `/health` conta em `fora_ha_10_min` e `em_laco_sem_qr`.
 *
 * Tudo fictício: Academia Alfa, Vita Odonto, Studio Delta, Clínica Exemplo e os
 * telefones +55 31 90000000x. As datas são relativas ao momento do teste.
 *
 *     npx vitest run tests/unit/mcp-de-implantacao-numeros-fora-do-ar.test.ts
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { PROVIDER_EM_QUE_O_NUMERO_E_A_CONEXAO } from "@/lib/channels/capabilities";
import { avaliarNumerosPorQr, type LinhaDoNumeroPorQr } from "@/lib/channels/numeros-por-qr-na-saude";
import { cenarioDaImplantacao, clienteMcp, ORG } from "@/tests/helpers/implantacao-em-memoria";

const estado = vi.hoisted(() => ({ cliente: null as unknown }));

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => estado.cliente }));
vi.mock("@/lib/audit", () => ({
  audit: vi.fn(async () => undefined),
  auditForOrganizations: vi.fn(async () => undefined),
  isServiceRoleConfigured: () => true,
  hashEmail: (e: string) => e,
}));

const { criarServidorDePlataforma } = await import("@/lib/mcp-plataforma/servidor");
const { FERRAMENTAS } = await import("@/lib/mcp-plataforma/ferramentas");

const ALFA = "0a000000-0000-4000-8000-0000000000a1";
const VITA = "0a000000-0000-4000-8000-0000000000a2";
const DELTA = "0a000000-0000-4000-8000-0000000000a3";

const S = {
  alfaRecepcao: "0e000000-0000-4000-8000-0000000000b1",
  alfaComercial: "0e000000-0000-4000-8000-0000000000b2",
  alfaVendas: "0e000000-0000-4000-8000-0000000000b3",
  alfaDePe: "0e000000-0000-4000-8000-0000000000b4",
  alfaArquivado: "0e000000-0000-4000-8000-0000000000b5",
  alfaSemTelefone: "0e000000-0000-4000-8000-0000000000b6",
  vita: "0e000000-0000-4000-8000-0000000000b7",
  delta: "0e000000-0000-4000-8000-0000000000b8",
  clinica: "0e000000-0000-4000-8000-0000000000b9",
};

const TELEFONE_DA_RECEPCAO = "+5531900000002";

const haMin = (m: number) => new Date(Date.now() - m * 60_000).toISOString();

function sessao(id: string, organizacao: string, extra: Record<string, unknown>) {
  return {
    id,
    organization_id: organizacao,
    display_name: null,
    phone_number: "+5531900000009",
    status: "WORKING",
    provider: PROVIDER_EM_QUE_O_NUMERO_E_A_CONEXAO,
    archived_at: null,
    e_numero_de_avisos: false,
    last_status_change_at: haMin(600),
    mia_fora_desde: null,
    mia_qr_no_episodio: false,
    ...extra,
  };
}

let cenario: ReturnType<typeof cenarioDaImplantacao>;

beforeEach(() => {
  cenario = cenarioDaImplantacao();
  const db = cenario.banco.db;
  const empresa = (id: string, nome: string, extra: Record<string, unknown> = {}) => ({
    id,
    display_name: nome,
    status: "active",
    settings: {},
    demonstracao: false,
    ...extra,
  });
  db.organizations!.push(
    empresa(ALFA, "Academia Alfa"),
    empresa(VITA, "Vita Odonto", { demonstracao: true }),
    empresa(DELTA, "Studio Delta", { status: "suspended" }),
  );
  db.channel_sessions = [
    // Em laço há 40 min, sem QR: a noite de 01/12. O recado da queda saiu.
    sessao(S.alfaRecepcao, ALFA, {
      display_name: "Recepção",
      phone_number: TELEFONE_DA_RECEPCAO,
      status: "FAILED",
      last_status_change_at: haMin(1),
      mia_fora_desde: haMin(40),
    }),
    // O piscar do deploy: STOPPED há 3 min. Não conta.
    sessao(S.alfaComercial, ALFA, {
      display_name: "Comercial",
      phone_number: "+5531900000003",
      status: "STOPPED",
      mia_fora_desde: haMin(3),
    }),
    // Parado há 2 h. O recado que existe é de uma queda ANTERIOR: este o cliente não recebeu.
    sessao(S.alfaVendas, ALFA, {
      display_name: "Vendas",
      phone_number: "+5531900000004",
      status: "STOPPED",
      mia_fora_desde: haMin(120),
    }),
    sessao(S.alfaDePe, ALFA, { display_name: "Financeiro", phone_number: "+5531900000005" }),
    sessao(S.alfaArquivado, ALFA, { status: "FAILED", mia_fora_desde: haMin(300), archived_at: haMin(200) }),
    sessao(S.alfaSemTelefone, ALFA, { status: "SCAN_QR_CODE", phone_number: null, mia_fora_desde: haMin(300) }),
    // Demonstração e suspensa: fora do ar, mas fora da lista.
    sessao(S.vita, VITA, { display_name: "Recepção", status: "FAILED", mia_fora_desde: haMin(60) }),
    sessao(S.delta, DELTA, { status: "FAILED", mia_fora_desde: haMin(60) }),
    // Sem relógio (fora desde antes da 9178): cai no carimbo. Mostrou QR: tem gente no celular, não é laço.
    sessao(S.clinica, ORG, {
      display_name: "  ",
      phone_number: "+5531900000006",
      status: "STARTING",
      last_status_change_at: haMin(30),
      mia_fora_desde: null,
      mia_qr_no_episodio: true,
    }),
  ];
  db.platform_avisos_enviados = [
    { chave: `numero_do_cliente_caiu:${S.alfaRecepcao}`, enviado_em: haMin(29), detalhe: {} },
    { chave: `numero_do_cliente_caiu:${S.alfaVendas}`, enviado_em: haMin(60 * 26), detalhe: {} },
    // O relógio do aviso não é marca de queda avisada.
    { chave: `numero_do_cliente_fora:${S.clinica}`, enviado_em: haMin(30), detalhe: {} },
  ];
  estado.cliente = cenario.cliente;
});

async function chamar(args: Record<string, unknown> = {}) {
  const mcp = await clienteMcp(criarServidorDePlataforma as never, []);
  const r = await mcp.chamar("plataforma_ver_numeros_fora_do_ar", args);
  await mcp.fechar();
  return r;
}

type Numero = {
  canal_id: string;
  organization_id: string;
  empresa: string | null;
  canal: string | null;
  final_do_telefone: string | null;
  estado: string | null;
  em_laco_sem_qr: boolean;
  fora_desde: string;
  minutos_fora: number;
  numero_de_avisos: boolean;
  aviso_da_queda: { saiu: boolean; em: string | null } | null;
};
type Resposta = {
  espera_min: number;
  total: number;
  empresas: number;
  em_laco_sem_qr: number;
  sem_aviso: number;
  deixados_de_fora: { demonstracao: number; empresa_parada: number };
  truncado: boolean;
  numeros: Numero[];
};

describe("a lista", () => {
  it("está lá, só lê, e a lista tem 139", async () => {
    expect(FERRAMENTAS).toHaveLength(139);
    expect(FERRAMENTAS.find((f) => f.name === "plataforma_ver_numeros_fora_do_ar")?.operacao).toBeNull();
    const mcp = await clienteMcp(criarServidorDePlataforma as never, []);
    const nomes = (await mcp.listar()).map((t) => t.name);
    await mcp.fechar();
    expect(nomes).toContain("plataforma_ver_numeros_fora_do_ar");
  });
});

describe("plataforma_ver_numeros_fora_do_ar", () => {
  it("⭐ só os números fora há mais da espera, de empresa operante, com o aviso da queda", async () => {
    const r = await chamar();
    expect(r.erro, r.texto).toBe(false);
    const d = r.dados as unknown as Resposta;

    // Por empresa, e dentro dela a queda mais antiga primeiro.
    expect(d.numeros.map((n) => n.canal_id)).toEqual([S.alfaVendas, S.alfaRecepcao, S.clinica]);
    expect(d).toMatchObject({
      espera_min: 10,
      total: 3,
      empresas: 2,
      em_laco_sem_qr: 1,
      sem_aviso: 2,
      deixados_de_fora: { demonstracao: 1, empresa_parada: 1 },
      truncado: false,
    });

    const de = (id: string) => d.numeros.find((n) => n.canal_id === id)!;
    expect(de(S.alfaRecepcao)).toMatchObject({
      organization_id: ALFA,
      empresa: "Academia Alfa",
      canal: "Recepção",
      final_do_telefone: "0002",
      estado: "FAILED",
      em_laco_sem_qr: true,
      numero_de_avisos: false,
      aviso_da_queda: { saiu: true },
    });
    // O relógio nosso manda, não o carimbo que o laço move.
    expect(de(S.alfaRecepcao).minutos_fora).toBeGreaterThanOrEqual(39);
    expect(de(S.alfaRecepcao).aviso_da_queda?.em).not.toBeNull();
    // O recado de uma queda anterior não vale para esta.
    expect(de(S.alfaVendas)).toMatchObject({ estado: "STOPPED", em_laco_sem_qr: false, aviso_da_queda: { saiu: false, em: null } });
    // Sem relógio: o carimbo; mostrou QR, não é laço; apelido em branco vira null.
    expect(de(S.clinica)).toMatchObject({ empresa: "Clínica Exemplo", canal: null, estado: "STARTING", em_laco_sem_qr: false });
  });

  it("⭐ a empresa de demonstração e a suspensa ficam fora; pedir a de demonstração ensina por quê", async () => {
    const d = (await chamar()).dados as unknown as Resposta;
    expect(d.numeros.some((n) => n.organization_id === VITA || n.organization_id === DELTA)).toBe(false);
    expect(JSON.stringify(d)).not.toContain("Vita Odonto");

    const demo = await chamar({ organization_id: VITA });
    expect(demo.erro).toBe(true);
    expect(demo.texto).toContain("demonstração");

    const parada = await chamar({ organization_id: DELTA });
    expect(parada.erro).toBe(true);
    expect(parada.texto).toContain("não está operante");
  });

  it("⭐ o telefone sai só com os 4 últimos dígitos", async () => {
    const r = await chamar();
    expect(r.texto).not.toContain("900000002");
    expect(r.texto).not.toContain(TELEFONE_DA_RECEPCAO);
    expect(r.texto).not.toMatch(/phone_number|\+55/);
    for (const n of (r.dados as unknown as Resposta).numeros) expect(n.final_do_telefone).toMatch(/^\d{4}$/);
  });

  it("⭐ o piscar do deploy não conta: todos STOPPED há 3 min → lista vazia", async () => {
    const db = cenario.banco.db;
    db.channel_sessions = db.channel_sessions!.map((s) =>
      s.status === "WORKING" ? s : { ...s, status: "STOPPED", mia_fora_desde: haMin(3), last_status_change_at: haMin(3) },
    );
    const d = (await chamar()).dados as unknown as Resposta;
    expect(d.total).toBe(0);
    expect(d.numeros).toEqual([]);
    expect(d.deixados_de_fora).toEqual({ demonstracao: 0, empresa_parada: 0 });
  });

  it("⭐ uma régua só: a lista é o que o bloco `canais` da /health conta", async () => {
    const d = (await chamar()).dados as unknown as Resposta;
    const doRecorteDaSaude = (cenario.banco.db.channel_sessions ?? []).filter(
      (s) => s.provider === PROVIDER_EM_QUE_O_NUMERO_E_A_CONEXAO && s.phone_number !== null && s.archived_at === null,
    ) as unknown as LinhaDoNumeroPorQr[];
    const canais = avaliarNumerosPorQr({ linhas: doRecorteDaSaude }, new Date());
    if (canais.por_qr === null) throw new Error("a régua devolveu desconhecido");
    expect(d.total + d.deixados_de_fora.demonstracao + d.deixados_de_fora.empresa_parada).toBe(canais.fora_ha_10_min);
    // Os de demonstração e da suspensa estão em FAILED sem QR: entram no laço da saúde.
    expect(d.em_laco_sem_qr + 2).toBe(canais.em_laco_sem_qr);
  });

  it("organization_id: só aquela empresa", async () => {
    const d = (await chamar({ organization_id: ALFA })).dados as unknown as Resposta;
    expect(d.numeros.map((n) => n.canal_id)).toEqual([S.alfaVendas, S.alfaRecepcao]);
    expect(d.deixados_de_fora).toEqual({ demonstracao: 0, empresa_parada: 0 });
  });

  it("desde: só as quedas começadas a partir dele", async () => {
    const d = (await chamar({ desde: haMin(60) })).dados as unknown as Resposta;
    expect(d.numeros.map((n) => n.canal_id)).toEqual([S.alfaRecepcao, S.clinica]);
  });

  it("empresa que não existe: a recusa diz onde achar o id", async () => {
    const r = await chamar({ organization_id: "0a000000-0000-4000-8000-0000000000ff" });
    expect(r.erro).toBe(true);
    expect(r.texto).toContain("plataforma_listar_clientes");
  });

  it("argumento errado: a recusa ensina, com o exemplo que passa", async () => {
    const r = await chamar({ desde: "ontem" });
    expect(r.erro).toBe(true);
    expect(r.texto).toContain("desde");
    expect(r.texto).toContain("Exemplo de chamada válida");
  });

  it("só lê: nada no banco muda", async () => {
    const antes = JSON.stringify(cenario.banco.db);
    await chamar();
    expect(JSON.stringify(cenario.banco.db)).toBe(antes);
  });
});

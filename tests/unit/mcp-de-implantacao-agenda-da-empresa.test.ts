/**
 * FORK MIA (MIA-607) — OS PRAZOS, OS ENDEREÇOS E OS DIAS FORA DA ROTINA DA
 * AGENDA AO ALCANCE DO MCP DE PLATAFORMA.
 *
 * O molde é o de `mcp-de-implantacao-capacidade-e-lista-de-espera.test.ts`: o
 * que se mede é o BANCO, não a resposta. Para cada ferramenta: o caminho feliz,
 * a reexecução (`ja_estava`, sem gravar e sem trilha), a recusa que ensina, e a
 * recusa item a item que não derruba os outros.
 *
 * Nenhum dado daqui é de cliente real: empresa fictícia, e-mails `.invalid`.
 */
import { randomUUID } from "node:crypto";

import { beforeEach, describe, expect, it, vi } from "vitest";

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
vi.mock("@/lib/ai/embeddings/chave", () => ({ temChaveDeEmbedding: vi.fn(async () => true) }));

const { criarServidorDePlataforma } = await import("@/lib/mcp-plataforma/servidor");
const { FERRAMENTAS } = await import("@/lib/mcp-plataforma/ferramentas");
const { CLASSE_DA_ROTA } = await import("@/lib/mcp-plataforma/cobertura-das-rotas");
const { audit } = await import("@/lib/audit");

const RECEPCAO = "0b000000-0000-4000-8000-000000000002";
const SAIU = "0b000000-0000-4000-8000-000000000003";

async function preparar(operacoes: string[] = TODAS_AS_OPERACOES) {
  const cenario = cenarioDaImplantacao();
  estado.cliente = cenario.cliente;
  // Uma segunda pessoa ativa e uma que saiu da equipe.
  const vinculos = cenario.banco.tabela("user_organizations") as Linha[];
  vinculos.push(
    { id: randomUUID(), organization_id: ORG, user_id: RECEPCAO, role: "agent", accepted_at: "2026-01-02T00:00:00Z", revoked_at: null, created_at: "2026-01-02T00:00:00Z" },
    { id: randomUUID(), organization_id: ORG, user_id: SAIU, role: "agent", accepted_at: "2026-01-03T00:00:00Z", revoked_at: "2026-02-01T00:00:00Z", created_at: "2026-01-03T00:00:00Z" },
  );
  cenario.usuarios.set(RECEPCAO, { email: "recepcao@exemplo.invalid", nome: "Recepção Exemplo" });
  cenario.usuarios.set(SAIU, { email: "saiu@exemplo.invalid", nome: "Pessoa Que Saiu" });
  const mcp = await clienteMcp(criarServidorDePlataforma as never, operacoes);
  return { ...cenario, mcp, tabela: (nome: string) => cenario.banco.tabela(nome) as Linha[] };
}
type Cenario = Awaited<ReturnType<typeof preparar>>;

async function ok(c: Cenario, nome: string, args: Record<string, unknown>) {
  const r = await c.mcp.chamar(nome, { organization_id: ORG, ...args });
  expect(r.erro, `${nome}: ${r.texto}`).toBe(false);
  return r;
}

async function recusa(c: Cenario, nome: string, args: Record<string, unknown>) {
  const r = await c.mcp.chamar(nome, { organization_id: ORG, ...args });
  expect(r.erro, `${nome} deveria recusar: ${r.texto}`).toBe(true);
  return r.texto;
}

const settings = (c: Cenario) => c.tabela("organizations").find((o) => o.id === ORG)!.settings as Linha;
const lerAgenda = async (c: Cenario) => (await ok(c, "plataforma_ver_configuracao", { secoes: ["agenda"] })).dados.agenda as Linha;
const trilhas = (acao: string) =>
  vi.mocked(audit).mock.calls.map(([l]) => l as unknown as Linha).filter((l) => l.action === acao);

beforeEach(() => vi.clearAllMocks());

describe("as três ferramentas novas da agenda", () => {
  it("são de montagem (implantar_configuracao), e a catraca aponta cada rota para a sua", () => {
    for (const nome of ["plataforma_definir_prazos_da_agenda", "plataforma_garantir_enderecos_da_agenda", "plataforma_garantir_dias_fora_da_rotina"]) {
      expect(FERRAMENTAS.find((f) => f.name === nome)?.operacao, nome).toBe("implantar_configuracao");
    }
    expect(CLASSE_DA_ROTA["agenda/configuracao"]).toEqual({ classe: "ferramenta", ferramentas: ["plataforma_definir_prazos_da_agenda"] });
    expect(CLASSE_DA_ROTA["agenda/enderecos"]).toEqual({ classe: "ferramenta", ferramentas: ["plataforma_garantir_enderecos_da_agenda"] });
    expect(CLASSE_DA_ROTA["agenda/excecoes"]).toEqual({ classe: "ferramenta", ferramentas: ["plataforma_garantir_dias_fora_da_rotina"] });
  });

  it("o token sem implantar_configuracao não grava nenhuma das três", async () => {
    const c = await preparar(["colocar_no_ar"]);
    await recusa(c, "plataforma_definir_prazos_da_agenda", { confirmacao_minutos: 30 });
    await recusa(c, "plataforma_garantir_enderecos_da_agenda", { enderecos: ["Unidade Centro"] });
    await recusa(c, "plataforma_garantir_dias_fora_da_rotina", { dias: [{ data: "2026-12-25", toda_a_equipe: true }] });
    expect(settings(c).agenda).toBeUndefined();
    expect(c.tabela("calendar_locations")).toHaveLength(0);
    expect(c.tabela("calendar_availability_exceptions")).toHaveLength(0);
  });
});

describe("plataforma_definir_prazos_da_agenda · o PATCH /api/v1/agenda/configuracao", () => {
  it("⭐ a leitura mostra os padrões; grava só o que veio, com os outros em vigor; repetir responde ja_estava", async () => {
    const c = await preparar();
    expect((await lerAgenda(c)).prazos).toEqual({ confirmacao_minutos: 10, protecao_minutos: 1440, validade_do_pedido_minutos: 1440 });

    const r = await ok(c, "plataforma_definir_prazos_da_agenda", { confirmacao_minutos: 30 });
    expect(r.dados.desfecho).toBe("atualizou");
    expect(r.dados.mudancas).toEqual(["confirmação"]);
    // A chave inteira, com as três chaves, como a função do banco grava.
    expect(settings(c).agenda).toEqual({ confirmation_delay_minutes: 30, unknown_protection_minutes: 1440, pending_expires_after_minutes: 1440 });
    expect(trilhas("agenda.settings_updated")).toHaveLength(1);
    expect(trilhas("agenda.settings_updated")[0]).toMatchObject({
      organizationId: ORG,
      actorUserId: AUTOR,
      resourceType: "organization",
      resourceId: ORG,
      metadata: { confirmation_delay_minutes: 30, via: "mcp_plataforma" },
    });
    expect((await lerAgenda(c)).prazos).toEqual({ confirmacao_minutos: 30, protecao_minutos: 1440, validade_do_pedido_minutos: 1440 });

    vi.mocked(audit).mockClear();
    const de_novo = await ok(c, "plataforma_definir_prazos_da_agenda", { confirmacao_minutos: 30, protecao_minutos: 1440 });
    expect(de_novo.dados.desfecho).toBe("ja_estava");
    expect(trilhas("agenda.settings_updated")).toHaveLength(0);
  });

  it("o padrão pedido sem nada gravado já estava: não grava a chave", async () => {
    const c = await preparar();
    const r = await ok(c, "plataforma_definir_prazos_da_agenda", { validade_do_pedido_minutos: 1440 });
    expect(r.dados.desfecho).toBe("ja_estava");
    expect(settings(c).agenda).toBeUndefined();
  });

  it("a proteção menor que a confirmação é recusada pela régua da rota, e nada muda", async () => {
    const c = await preparar();
    await ok(c, "plataforma_definir_prazos_da_agenda", { confirmacao_minutos: 60, protecao_minutos: 120 });
    const texto = await recusa(c, "plataforma_definir_prazos_da_agenda", { protecao_minutos: 30 });
    expect(texto).toContain("O prazo de proteção deve ser maior que o prazo de confirmação");
    expect(texto).toContain("Nada foi gravado");
    expect(settings(c).agenda).toMatchObject({ confirmation_delay_minutes: 60, unknown_protection_minutes: 120 });
  });

  it("sem prazo nenhum, a recusa diz quais existem", async () => {
    const c = await preparar();
    expect(await recusa(c, "plataforma_definir_prazos_da_agenda", {})).toContain("confirmacao_minutos");
  });

  it("mantém as outras chaves de settings", async () => {
    const c = await preparar();
    c.tabela("organizations").find((o) => o.id === ORG)!.settings = { colegas_podem_mexer_na_agenda: false };
    await ok(c, "plataforma_definir_prazos_da_agenda", { protecao_minutos: 2880 });
    expect(settings(c).colegas_podem_mexer_na_agenda).toBe(false);
  });
});

describe("plataforma_garantir_enderecos_da_agenda · o POST /api/v1/agenda/enderecos", () => {
  it("⭐ salva normalizado, não duplica sem diferença de caixa e espaço, recusa item a item e a leitura mostra", async () => {
    const c = await preparar();
    const r = await ok(c, "plataforma_garantir_enderecos_da_agenda", {
      enderecos: ["  Rua Exemplo,   100 · Sala 2 ", "rua exemplo, 100 · sala 2", "x".repeat(301), "Unidade Centro"],
    });
    expect(r.dados).toMatchObject({ criados: 2, ja_estavam: 1, recusados: 1 });
    const itens = r.dados.enderecos as Linha[];
    expect(itens.map((i) => i.desfecho)).toEqual(["criou", "ja_estava", "recusado", "criou"]);
    expect(String(itens[2]!.motivo)).toContain("300 caracteres");

    expect(c.tabela("calendar_locations").map((l) => l.address)).toEqual(["Rua Exemplo, 100 · Sala 2", "Unidade Centro"]);
    expect(c.tabela("calendar_locations")[0]).toMatchObject({ organization_id: ORG, created_by: AUTOR });
    expect(trilhas("agenda.endereco_salvo")).toHaveLength(2);
    expect(trilhas("agenda.endereco_salvo")[0]).toMatchObject({ resourceType: "calendar_location", metadata: { address: "Rua Exemplo, 100 · Sala 2", via: "mcp_plataforma" } });

    expect((await lerAgenda(c)).enderecos_salvos).toEqual(["Rua Exemplo, 100 · Sala 2", "Unidade Centro"]);

    vi.mocked(audit).mockClear();
    const de_novo = await ok(c, "plataforma_garantir_enderecos_da_agenda", { enderecos: ["UNIDADE CENTRO"] });
    expect(de_novo.dados).toMatchObject({ criados: 0, ja_estavam: 1 });
    expect(c.tabela("calendar_locations")).toHaveLength(2);
    expect(trilhas("agenda.endereco_salvo")).toHaveLength(0);
  });

  it("o endereço de OUTRA empresa não conta como já salvo", async () => {
    const c = await preparar();
    c.tabela("calendar_locations").push({ id: randomUUID(), organization_id: "0a000000-0000-4000-8000-000000000002", address: "Unidade Centro" });
    const r = await ok(c, "plataforma_garantir_enderecos_da_agenda", { enderecos: ["Unidade Centro"] });
    expect(r.dados).toMatchObject({ criados: 1 });
  });
});

describe("plataforma_garantir_dias_fora_da_rotina · o POST e o DELETE /api/v1/agenda/excecoes", () => {
  const excecoes = (c: Cenario) => c.tabela("calendar_availability_exceptions");

  it("⭐ o feriado para a equipe inteira: uma linha por pessoa ATIVA, dia inteiro (0..1440), e repetir responde ja_estava", async () => {
    const c = await preparar();
    const r = await ok(c, "plataforma_garantir_dias_fora_da_rotina", { dias: [{ data: "2026-12-25", toda_a_equipe: true, motivo: "Natal" }] });
    expect(r.dados).toMatchObject({ criados: 2, recusados: 0 });
    expect(excecoes(c).map((e) => e.user_id).sort()).toEqual([AUTOR, RECEPCAO].sort());
    for (const e of excecoes(c)) {
      expect(e).toMatchObject({ organization_id: ORG, exception_date: "2026-12-25", is_unavailable: true, start_minute: 0, end_minute: 1440, reason: "Natal" });
    }
    expect(trilhas("agenda.dia_bloqueado")).toHaveLength(2);
    expect(trilhas("agenda.dia_bloqueado")[0]).toMatchObject({
      resourceType: "calendar_availability_exception",
      metadata: { exception_date: "2026-12-25", dia_inteiro: true, via: "mcp_plataforma" },
    });

    vi.mocked(audit).mockClear();
    const de_novo = await ok(c, "plataforma_garantir_dias_fora_da_rotina", { dias: [{ data: "2026-12-25", toda_a_equipe: true, motivo: "Natal" }] });
    expect(de_novo.dados).toMatchObject({ criados: 0, ja_estavam: 2 });
    expect(excecoes(c)).toHaveLength(2);
    expect(trilhas("agenda.dia_bloqueado")).toHaveLength(0);
  });

  it("abrir uma faixa (o sábado excepcional) para uma pessoa, e a leitura mostra em horas e por e-mail", async () => {
    const c = await preparar();
    await ok(c, "plataforma_garantir_dias_fora_da_rotina", {
      dias: [{ data: "2099-01-03", pessoas: ["Recepcao@Exemplo.invalid"], inicio: "08:00", fim: "12:30", abre: true, motivo: "Mutirão" }],
    });
    expect(excecoes(c)).toHaveLength(1);
    expect(excecoes(c)[0]).toMatchObject({ user_id: RECEPCAO, is_unavailable: false, start_minute: 480, end_minute: 750 });
    expect(trilhas("agenda.dia_aberto")).toHaveLength(1);
    expect((await lerAgenda(c)).dias_fora_da_rotina).toEqual([
      { id: excecoes(c)[0]!.id, data: "2099-01-03", pessoa: "recepcao@exemplo.invalid", abre: true, dia_inteiro: false, inicio: "08:00", fim: "12:30", motivo: "Mutirão" },
    ]);
  });

  it("recusa item a item: quem saiu da equipe, quem não existe, data que não existe, faixa invertida; o resto grava", async () => {
    const c = await preparar();
    const r = await ok(c, "plataforma_garantir_dias_fora_da_rotina", {
      dias: [
        { data: "2026-12-24", pessoas: ["saiu@exemplo.invalid", "ninguem@exemplo.invalid", "implantador@exemplo.invalid"] },
        { data: "2026-02-31", toda_a_equipe: true },
        { data: "2026-12-31", toda_a_equipe: true, inicio: "18:00", fim: "08:00" },
        { data: "2026-12-30", inicio: "25:00", toda_a_equipe: true },
        { data: "2026-12-29" },
      ],
    });
    expect(r.dados).toMatchObject({ criados: 1, recusados: 6 });
    const recusados = (r.dados.dias as Linha[]).filter((d) => d.desfecho === "recusado").map((d) => String(d.motivo));
    expect(recusados[0]).toContain("não faz parte da equipe");
    expect(recusados[1]).toContain("não faz parte da equipe");
    expect(recusados[2]).toContain("não é uma data do calendário");
    expect(recusados[3]).toContain("O fim precisa ser depois do começo");
    expect(recusados[4]).toContain("HH:MM");
    expect(recusados[5]).toContain("`pessoas`");
    expect(excecoes(c)).toHaveLength(1);
    expect(excecoes(c)[0]).toMatchObject({ user_id: AUTOR, exception_date: "2026-12-24" });
  });

  it("o mesmo dia e horário com outro sentido ou motivo é recusado (como o 409 da rota), e a recusa diz como trocar", async () => {
    const c = await preparar();
    await ok(c, "plataforma_garantir_dias_fora_da_rotina", { dias: [{ data: "2026-12-25", pessoas: ["implantador@exemplo.invalid"], motivo: "Natal" }] });
    const r = await ok(c, "plataforma_garantir_dias_fora_da_rotina", {
      dias: [{ data: "2026-12-25", pessoas: ["implantador@exemplo.invalid"], motivo: "Folga" }],
    });
    expect(r.dados).toMatchObject({ recusados: 1, criados: 0 });
    expect(String((r.dados.dias as Linha[])[0]!.motivo)).toContain("`remover: true`");
    expect(excecoes(c)).toHaveLength(1);
    expect(excecoes(c)[0]!.reason).toBe("Natal");
  });

  it("remover: tira o registro da chave (pessoa, dia, começo) com a trilha da rota; o que não existe já estava", async () => {
    const c = await preparar();
    await ok(c, "plataforma_garantir_dias_fora_da_rotina", { dias: [{ data: "2026-12-25", toda_a_equipe: true }] });
    vi.mocked(audit).mockClear();
    const r = await ok(c, "plataforma_garantir_dias_fora_da_rotina", {
      dias: [{ data: "2026-12-25", pessoas: ["recepcao@exemplo.invalid"], remover: true }],
    });
    expect(r.dados).toMatchObject({ removidos: 1 });
    expect(excecoes(c).map((e) => e.user_id)).toEqual([AUTOR]);
    expect(trilhas("agenda.bloqueio_removido")).toHaveLength(1);
    expect(trilhas("agenda.bloqueio_removido")[0]).toMatchObject({ metadata: { exception_date: "2026-12-25", via: "mcp_plataforma" } });

    const de_novo = await ok(c, "plataforma_garantir_dias_fora_da_rotina", {
      dias: [{ data: "2026-12-25", pessoas: ["recepcao@exemplo.invalid"], remover: true }],
    });
    expect(de_novo.dados).toMatchObject({ removidos: 0, ja_estavam: 1 });
  });

  it("a leitura só traz de hoje em diante", async () => {
    const c = await preparar();
    excecoes(c).push({ id: randomUUID(), organization_id: ORG, user_id: AUTOR, exception_date: "2020-01-01", is_unavailable: true, start_minute: 0, end_minute: 1440, reason: null });
    expect((await lerAgenda(c)).dias_fora_da_rotina).toEqual([]);
  });
});

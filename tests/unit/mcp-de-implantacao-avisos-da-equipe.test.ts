/**
 * FORK MIA (MIA-469) — OS AVISOS DA EQUIPE PELO MCP DE PLATAFORMA.
 *
 * `plataforma_configurar_avisos_da_equipe` (o aviso de caso, #4989 da 1.123, e o
 * aviso de agendamento com o resumo das 7h, 9434 da 1.122) e a seção
 * `avisos_da_equipe` de `plataforma_ver_configuracao`. O que se mede é o BANCO:
 * o que foi gravado em qual linha, que a reexecução não escreve, que sem o campo
 * nada muda (o que nasce desligado continua desligado), a recusa que ensina, a
 * trava da demonstração, a trilha da tela e o telefone só com o final.
 *
 * As funções do banco (as cópias do fork da 9180) são as de mentira de
 * `tests/helpers/implantacao-em-memoria.ts`; a prova no Postgres de verdade é
 * `tests/invariants/avisos-da-equipe-pela-plataforma.test.ts`.
 *
 * Nenhum dado daqui é de cliente real: a Academia Alfa e a Ana Exemplo são
 * inventadas, os e-mails são `@exemplo.invalid` e os telefones usam o DDD 00.
 */
import { randomUUID } from "node:crypto";

import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  cenarioDaImplantacao,
  clienteMcp,
  NUMERO,
  ORG,
  TODAS_AS_OPERACOES,
  type OpcoesDoCenario,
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
// O grupo é conferido no canal (rede): aqui o canal responde que o número está no grupo de exemplo.
vi.mock("@/lib/agenda/grupo-do-aviso-de-agendamento", () => ({
  confereGrupoDaConexao: vi.fn(async (_deps: unknown, e: { grupo: string }) => (e.grupo === "120000000000000001@g.us" ? "ok" : "fora_da_conexao")),
}));

const { criarServidorDePlataforma } = await import("@/lib/mcp-plataforma/servidor");
const { FERRAMENTA_POR_NOME } = await import("@/lib/mcp-plataforma/ferramentas");
const { audit } = await import("@/lib/audit");
const { operacaoPorChave } = await import("@/lib/mcp-plataforma/operacoes");

const FERRAMENTA = "plataforma_configurar_avisos_da_equipe";
const ANA = { id: "0b000000-0000-4000-8000-0000000000a1", email: "ana.exemplo@exemplo.invalid", papel: "agent" };
const BRUNO = { id: "0b000000-0000-4000-8000-0000000000b2", email: "bruno.exemplo@exemplo.invalid", papel: "manager" };
/** O número da equipe que recebe o aviso (fictício, DDD 00). */
const TELEFONE_DA_EQUIPE = "+5500988887777";
const WHATSAPP_DA_ANA = "+5500977776666";

async function preparar(opcoes: OpcoesDoCenario = { comNumero: true }, operacoes: string[] = TODAS_AS_OPERACOES) {
  const cenario = cenarioDaImplantacao(opcoes);
  const org = cenario.banco.tabela("organizations")[0]!;
  org.display_name = "Academia Alfa";
  for (const p of [ANA, BRUNO]) {
    cenario.usuarios.set(p.id, { email: p.email, nome: p.email.split("@")[0]! });
    cenario.banco.tabela("user_organizations").push({
      id: randomUUID(),
      organization_id: ORG,
      user_id: p.id,
      role: p.papel,
      accepted_at: "2026-01-02T00:00:00Z",
      revoked_at: null,
      created_at: "2026-01-02T00:00:00Z",
      whatsapp_e164: null,
    });
  }
  estado.cliente = cenario.cliente;
  const mcp = await clienteMcp(criarServidorDePlataforma as never, operacoes);
  return { ...cenario, mcp, tabela: (nome: string) => cenario.banco.tabela(nome) as Linha[] };
}
type Cenario = Awaited<ReturnType<typeof preparar>>;

async function ok(c: Cenario, args: Record<string, unknown>, nome = FERRAMENTA) {
  const r = await c.mcp.chamar(nome, { organization_id: ORG, ...args });
  expect(r.erro, `${nome}: ${r.texto}`).toBe(false);
  return r;
}

async function recusa(c: Cenario, args: Record<string, unknown>) {
  const r = await c.mcp.chamar(FERRAMENTA, { organization_id: ORG, ...args });
  expect(r.erro, r.texto).toBe(true);
  return r.texto;
}

const avisoDeCaso = (c: Cenario) => c.tabela("config_aviso_de_caso").find((l) => l.organization_id === ORG);
const avisoDeAgenda = (c: Cenario) => c.tabela("config_aviso_de_agendamento").find((l) => l.organization_id === ORG);
const acoes = () => vi.mocked(audit).mock.calls.map((x) => (x[0] as { action: string }).action);

beforeEach(() => {
  process.env.OPENAI_API_KEY = "chave-ficticia-de-teste";
  vi.mocked(audit).mockClear();
});

describe("a ferramenta", () => {
  it("é de escrita, sob implantar_configuracao, e não carrega verbo de pôr no ar", () => {
    const f = FERRAMENTA_POR_NOME.get(FERRAMENTA);
    expect(f?.operacao).toBe("implantar_configuracao");
    expect(f?.name).not.toMatch(/publicar|pausar|ligar|submeter|reverter|convidar/);
  });

  it("o raio de `implantar_configuracao` diz que o número do aviso vira interno", () => {
    expect(operacaoPorChave("implantar_configuracao")!.raio).toMatch(/avisos no WhatsApp da equipe/);
    expect(operacaoPorChave("implantar_configuracao")!.raio).toMatch(/vira interno/);
  });

  it("token sem `implantar_configuracao` é recusado antes de tocar no banco", async () => {
    const c = await preparar({ comNumero: true }, ["colocar_no_ar"]);
    const r = await c.mcp.chamar(FERRAMENTA, { organization_id: ORG, aviso_de_caso: { conexao: NUMERO, telefone: TELEFONE_DA_EQUIPE } });
    expect(r.erro).toBe(true);
    expect(r.texto).toMatch(/implantar_configuracao/);
    expect(avisoDeCaso(c)).toBeUndefined();
  });

  it("sem seção nenhuma, a recusa ensina", async () => {
    const c = await preparar();
    expect(await recusa(c, {})).toMatch(/aviso_de_caso.*aviso_de_agendamento/);
  });
});

describe("o aviso de caso", () => {
  it("criar pede a conexão e o número, com exemplo", async () => {
    const c = await preparar();
    const texto = await recusa(c, { aviso_de_caso: { destino: "responsavel" } });
    expect(texto).toMatch(/conexao/);
    expect(texto).toMatch(/telefone/);
    expect(avisoDeCaso(c)).toBeUndefined();
  });

  it("⭐ grava pelo mesmo caminho, nasce DESLIGADO, e a reexecução responde ja_estava", async () => {
    const c = await preparar();
    const r = await ok(c, { aviso_de_caso: { conexao: "Recepção", telefone: TELEFONE_DA_EQUIPE, rotulo: "Equipe" } });
    const linha = avisoDeCaso(c)!;
    expect(linha).toMatchObject({ channel_session_id: NUMERO, telefone_destino: TELEFONE_DA_EQUIPE, rotulo: "Equipe", ligado: false, destino_modo: "fixo" });
    // O ator das colunas de autoria é quem criou o token.
    expect(linha.criado_por).toBeTruthy();
    expect((r.dados.aviso_de_caso as { desfecho: string }).desfecho).toBe("criou");
    // A trilha da tela, com o número mascarado.
    const trilha = vi.mocked(audit).mock.calls.find((x) => (x[0] as { action: string }).action === "ai.case_alert_settings_changed")?.[0] as {
      metadata: Record<string, unknown>;
    };
    expect(trilha.metadata).toMatchObject({ destino_mascarado: "••••7777", depois_ligado: false, destino_modo: "fixo", via: "mcp_plataforma" });

    const atualizadoEm = linha.updated_at;
    vi.mocked(audit).mockClear();
    const de_novo = await ok(c, { aviso_de_caso: { conexao: "Recepção", telefone: TELEFONE_DA_EQUIPE, rotulo: "Equipe" } });
    expect((de_novo.dados.aviso_de_caso as { desfecho: string }).desfecho).toBe("ja_estava");
    expect(avisoDeCaso(c)!.updated_at).toBe(atualizadoEm);
    expect(acoes()).not.toContain("ai.case_alert_settings_changed");
  });

  it("⭐ sem o campo, nada muda: mexer só no destino não liga o aviso", async () => {
    const c = await preparar();
    await ok(c, { aviso_de_caso: { conexao: NUMERO, telefone: TELEFONE_DA_EQUIPE } });
    await ok(c, { aviso_de_caso: { destino: "responsavel" } });
    expect(avisoDeCaso(c)).toMatchObject({ ligado: false, destino_modo: "responsavel", telefone_destino: TELEFONE_DA_EQUIPE, channel_session_id: NUMERO });
    // Ligar é pedir com todas as letras.
    await ok(c, { aviso_de_caso: { ligado: true } });
    expect(avisoDeCaso(c)).toMatchObject({ ligado: true, destino_modo: "responsavel" });
  });

  it("número que já é de um cliente: recusa que ensina a confirmar; confirmado, grava", async () => {
    const c = await preparar();
    c.tabela("contacts").push({ id: randomUUID(), organization_id: ORG, phone_number: TELEFONE_DA_EQUIPE });
    const texto = await recusa(c, { aviso_de_caso: { conexao: NUMERO, telefone: TELEFONE_DA_EQUIPE } });
    expect(texto).toMatch(/CLIENTE/);
    expect(texto).toMatch(/confirma_numero_de_cliente: true/);
    expect(avisoDeCaso(c)).toBeUndefined();
    await ok(c, { aviso_de_caso: { conexao: NUMERO, telefone: TELEFONE_DA_EQUIPE, confirma_numero_de_cliente: true } });
    expect(avisoDeCaso(c)?.telefone_destino).toBe(TELEFONE_DA_EQUIPE);
  });

  it("o número de uma conexão da própria empresa é recusado (o laço robô com robô)", async () => {
    const c = await preparar();
    const texto = await recusa(c, { aviso_de_caso: { conexao: NUMERO, telefone: "+5500900000001" } });
    expect(texto).toMatch(/números conectados/);
  });

  it("⭐ o WhatsApp da Ana e o \"Não enviar aviso de caso\": grava só quem veio, pela função da tela", async () => {
    const c = await preparar();
    const bruno = c.tabela("user_organizations").find((m) => m.user_id === BRUNO.id)!;
    bruno.whatsapp_e164 = "+5500966665555";
    await ok(c, {
      aviso_de_caso: {
        conexao: NUMERO,
        telefone: TELEFONE_DA_EQUIPE,
        destino: "responsavel",
        whatsapp_da_equipe: [{ pessoa: ANA.email, whatsapp: WHATSAPP_DA_ANA }],
        nao_avisar: [{ pessoa: BRUNO.email, nao_avisar: true }],
      },
    });
    expect(c.tabela("user_organizations").find((m) => m.user_id === ANA.id)?.whatsapp_e164).toBe(WHATSAPP_DA_ANA);
    // Quem não veio fica como está (#3935).
    expect(bruno.whatsapp_e164).toBe("+5500966665555");
    const settings = c.tabela("organizations")[0]!.settings as { aviso_de_caso_nao_avisar?: { user_ids: string[] } };
    expect(settings.aviso_de_caso_nao_avisar?.user_ids).toEqual([BRUNO.id]);
    expect(acoes()).toContain("ai.case_alert_nao_avisar_changed");
  });

  it("⭐ só a marca não regrava a configuração (o carimbo dos avisos enfileirados fica)", async () => {
    const c = await preparar();
    await ok(c, { aviso_de_caso: { conexao: NUMERO, telefone: TELEFONE_DA_EQUIPE, destino: "responsavel" } });
    const carimbo = avisoDeCaso(c)!.updated_at;
    vi.mocked(audit).mockClear();
    await ok(c, { aviso_de_caso: { nao_avisar: [{ pessoa: ANA.email, nao_avisar: true }] } });
    expect(avisoDeCaso(c)!.updated_at).toBe(carimbo);
    expect(acoes()).toEqual(expect.arrayContaining(["ai.case_alert_nao_avisar_changed"]));
    expect(acoes()).not.toContain("ai.case_alert_settings_changed");
    // De novo: ja_estava, e nada é gravado.
    vi.mocked(audit).mockClear();
    const de_novo = await ok(c, { aviso_de_caso: { nao_avisar: [{ pessoa: ANA.email, nao_avisar: true }] } });
    expect((de_novo.dados.aviso_de_caso as { desfecho: string }).desfecho).toBe("ja_estava");
    expect(acoes()).not.toContain("ai.case_alert_nao_avisar_changed");
  });

  it("pessoa que não é da equipe: recusa que lista quem é", async () => {
    const c = await preparar();
    const texto = await recusa(c, { aviso_de_caso: { nao_avisar: [{ pessoa: "ninguem@exemplo.invalid", nao_avisar: true }] } });
    expect(texto).toMatch(/não faz parte da equipe/);
  });
});

describe("o aviso de agendamento", () => {
  it("criar pede para onde vai", async () => {
    const c = await preparar();
    const texto = await recusa(c, { aviso_de_agendamento: { resumo_so_com_agendamento: true } });
    expect(texto).toMatch(/usar_numero_do_aviso_de_caso/);
    expect(avisoDeAgenda(c)).toBeUndefined();
  });

  it("usar o número do aviso de caso sem aviso de caso: a recusa diz o que configurar antes", async () => {
    const c = await preparar();
    const texto = await recusa(c, { aviso_de_agendamento: { usar_numero_do_aviso_de_caso: true } });
    expect(texto).toMatch(/aviso de caso ainda não tem número/);
  });

  it("⭐ as duas seções numa chamada: o resumo das 7h só com agendamento, DESLIGADO, e a reexecução não grava", async () => {
    const c = await preparar();
    const r = await ok(c, {
      aviso_de_caso: { conexao: NUMERO, telefone: TELEFONE_DA_EQUIPE },
      aviso_de_agendamento: { usar_numero_do_aviso_de_caso: true, resumo_so_com_agendamento: true },
    });
    expect(avisoDeAgenda(c)).toMatchObject({ usa_numero_do_aviso_de_caso: true, ligado: false, resumo_so_com_agendamento: true, lembrar_antes: false });
    expect((r.dados.aviso_de_agendamento as { desfecho: string }).desfecho).toBe("criou");
    const trilha = vi.mocked(audit).mock.calls.find((x) => (x[0] as { action: string }).action === "agenda.aviso_whatsapp_configurado")?.[0] as {
      metadata: Record<string, unknown>;
    };
    expect(trilha.metadata).toMatchObject({ depois_resumo_so_com_agendamento: true, depois_ligado: false, via: "mcp_plataforma" });

    vi.mocked(audit).mockClear();
    const de_novo = await ok(c, { aviso_de_agendamento: { usar_numero_do_aviso_de_caso: true, resumo_so_com_agendamento: true } });
    expect((de_novo.dados.aviso_de_agendamento as { desfecho: string }).desfecho).toBe("ja_estava");
    expect(acoes()).not.toContain("agenda.aviso_whatsapp_configurado");
  });

  it("⭐ sem o campo, nada muda: desligar o resumo não mexe no lembrete nem liga o aviso", async () => {
    const c = await preparar();
    await ok(c, {
      aviso_de_caso: { conexao: NUMERO, telefone: TELEFONE_DA_EQUIPE },
      aviso_de_agendamento: { usar_numero_do_aviso_de_caso: true, lembrar_antes: true, resumo_so_com_agendamento: true },
    });
    await ok(c, { aviso_de_agendamento: { resumo_so_com_agendamento: false } });
    expect(avisoDeAgenda(c)).toMatchObject({ resumo_so_com_agendamento: false, lembrar_antes: true, ligado: false, usa_numero_do_aviso_de_caso: true });
  });

  it("número próprio e grupo da mesma conexão; grupo de fora é recusado", async () => {
    const c = await preparar();
    await ok(c, {
      aviso_de_agendamento: { conexao: NUMERO, telefone: "+5500955554444", grupo: "120000000000000001@g.us" },
    });
    expect(avisoDeAgenda(c)).toMatchObject({ usa_numero_do_aviso_de_caso: false, channel_session_id: NUMERO, telefone_destino: "+5500955554444", grupo_destino: "120000000000000001@g.us" });
    const texto = await recusa(c, { aviso_de_agendamento: { grupo: "120000000000000009@g.us" } });
    expect(texto).toMatch(/grupo/);
    expect(avisoDeAgenda(c)?.grupo_destino).toBe("120000000000000001@g.us");
  });

  it("número do aviso de caso E número próprio juntos: recusa", async () => {
    const c = await preparar();
    expect(await recusa(c, { aviso_de_agendamento: { usar_numero_do_aviso_de_caso: true, telefone: "+5500955554444" } })).toMatch(/não andam juntos/);
  });
});

describe("a empresa de demonstração", () => {
  it("grava desligado, e LIGAR é recusado nos dois avisos", async () => {
    const c = await preparar({ comNumero: true, demonstracao: true });
    await ok(c, { aviso_de_caso: { conexao: NUMERO, telefone: TELEFONE_DA_EQUIPE } });
    expect(await recusa(c, { aviso_de_caso: { ligado: true } })).toMatch(/demonstração/);
    expect(avisoDeCaso(c)?.ligado).toBe(false);
    expect(await recusa(c, { aviso_de_agendamento: { usar_numero_do_aviso_de_caso: true, ligado: true } })).toMatch(/demonstração/);
    expect(avisoDeAgenda(c)).toBeUndefined();
  });
});

describe("a leitura e a trilha: telefone só com o final", () => {
  it("⭐ plataforma_ver_configuracao, seção avisos_da_equipe", async () => {
    const c = await preparar();
    await ok(c, {
      aviso_de_caso: {
        conexao: NUMERO,
        telefone: TELEFONE_DA_EQUIPE,
        destino: "responsavel",
        whatsapp_da_equipe: [{ pessoa: ANA.email, whatsapp: WHATSAPP_DA_ANA }],
        nao_avisar: [{ pessoa: BRUNO.email, nao_avisar: true }],
      },
      aviso_de_agendamento: { usar_numero_do_aviso_de_caso: true, resumo_so_com_agendamento: true },
    });
    const r = await ok(c, { secoes: ["avisos_da_equipe"] }, "plataforma_ver_configuracao");
    const lido = r.dados.avisos_da_equipe as {
      aviso_de_caso: Record<string, unknown>;
      equipe: Array<{ pessoa: string; whatsapp_final: string | null; nao_avisar: boolean }>;
      aviso_de_agendamento: Record<string, unknown>;
    };
    expect(lido.aviso_de_caso).toMatchObject({ ligado: false, destino: "responsavel", telefone_final: "••••7777", conexao: { id: NUMERO } });
    expect(lido.equipe.find((p) => p.pessoa === ANA.email)).toMatchObject({ whatsapp_final: "••••6666", nao_avisar: false });
    expect(lido.equipe.find((p) => p.pessoa === BRUNO.email)).toMatchObject({ nao_avisar: true });
    expect(lido.aviso_de_agendamento).toMatchObject({ usa_numero_do_aviso_de_caso: true, resumo_so_com_agendamento: true, ligado: false });
    // Nenhum telefone inteiro na resposta.
    expect(r.texto).not.toContain("988887777");
    expect(r.texto).not.toContain("977776666");
  });

  it("a resposta da escrita e a trilha do MCP não guardam o telefone inteiro", async () => {
    const c = await preparar();
    const r = await ok(c, { aviso_de_caso: { conexao: NUMERO, telefone: TELEFONE_DA_EQUIPE, whatsapp_da_equipe: [{ pessoa: ANA.email, whatsapp: WHATSAPP_DA_ANA }] } });
    expect(r.texto).not.toContain("988887777");
    expect(r.texto).not.toContain("977776666");
    const tudo = JSON.stringify(vi.mocked(audit).mock.calls);
    expect(tudo).not.toContain("988887777");
    expect(tudo).not.toContain("977776666");
    expect(acoes()).toContain("plataforma.mcp_executado");
  });
});

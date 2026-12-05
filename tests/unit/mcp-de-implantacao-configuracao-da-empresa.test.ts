/**
 * FORK MIA (MIA-605, dívida 25) · A FATIA CONFIGURAÇÃO DA EMPRESA DA CATRACA
 * DO MCP: as três ferramentas de
 * `lib/mcp-plataforma/ferramentas/configuracao-da-empresa.ts`, pelo servidor
 * inteiro (tools/list, a guarda da operação, a conferência dos argumentos, o
 * handler e a resposta), sobre o banco em memória.
 *
 * Para cada uma: grava pelo caminho da rota (a mesma linha, a mesma trilha), o
 * pedido repetido responde `ja_estava` sem escrever, a recusa ensina e não
 * grava metade, o token sem a operação não grava nada, e tirar acesso pede
 * confirmação na entrada.
 *
 * Empresa fictícia (a Clínica Exemplo do cenário), pessoas e e-mails
 * `@exemplo.invalid`, nada de cliente real.
 */
import { randomUUID } from "node:crypto";

import { beforeEach, describe, expect, it, vi } from "vitest";

import { cenarioDaImplantacao, clienteMcp, ORG, AUTOR, TODAS_AS_OPERACOES } from "@/tests/helpers/implantacao-em-memoria";
import type { Linha } from "@/tests/helpers/banco-em-memoria";

const estado = vi.hoisted(() => ({
  cliente: null as unknown,
  auditados: [] as Array<{ action: string; resourceId?: string | null; metadata?: Record<string, unknown> }>,
  linhaDoTempo: [] as Array<Record<string, unknown>>,
  invalidados: [] as string[],
}));

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => estado.cliente }));
vi.mock("@/lib/audit", () => ({
  audit: vi.fn(async (e: { action: string; metadata?: Record<string, unknown> }) => {
    estado.auditados.push(e);
  }),
  auditForOrganizations: vi.fn(async () => undefined),
  isServiceRoleConfigured: () => true,
  hashEmail: (e: string) => e,
}));
vi.mock("@/lib/inbox/atividade-de-comando", () => ({
  registrarTrocaDeComando: vi.fn(async (e: Record<string, unknown>) => {
    estado.linhaDoTempo.push(e);
  }),
}));
vi.mock("@/lib/auth/cache-curto", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  invalidarUsuario: vi.fn((...ids: string[]) => {
    estado.invalidados.push(...ids);
  }),
}));

const { criarServidorDePlataforma } = await import("@/lib/mcp-plataforma/servidor");
const { FERRAMENTA_POR_NOME } = await import("@/lib/mcp-plataforma/ferramentas");
const { esquecerMemoDosModulos } = await import("@/lib/instalacao/modulos");

const EQUIPE = "plataforma_ajustar_equipe";
const PROPOSTAS = "plataforma_configurar_propostas";
const CATALOGO = "plataforma_configurar_catalogo";

const DONA = "0f000000-0000-4000-8000-000000000605";
const RECEPCAO = "0f000000-0000-4000-8000-000000000606";
const SAIU = "0f000000-0000-4000-8000-000000000607";
const CONVITE = "0f000000-0000-4000-8000-000000000608";
const CONVITE_ACEITO = "0f000000-0000-4000-8000-000000000609";

let cenario: ReturnType<typeof cenarioDaImplantacao>;
const tabela = (nome: string) => cenario.banco.tabela(nome) as Linha[];
const org = () => tabela("organizations")[0]!;
const vinculo = (userId: string) => tabela("user_organizations").find((v) => v.user_id === userId)!;

function montar() {
  cenario = cenarioDaImplantacao();
  estado.cliente = cenario.cliente;
  const pessoa = (id: string, email: string, nome: string, role: string, revoked_at: string | null = null) => {
    cenario.usuarios.set(id, { email, nome });
    tabela("user_organizations").push({
      id: randomUUID(),
      organization_id: ORG,
      user_id: id,
      role,
      accepted_at: "2026-12-01T00:00:00Z",
      revoked_at,
      created_at: "2026-12-01T00:00:00Z",
    });
  };
  pessoa(DONA, "dona@exemplo.invalid", "Dona Exemplo", "agent");
  pessoa(RECEPCAO, "recepcao@exemplo.invalid", "Recepção Exemplo", "agent");
  pessoa(SAIU, "saiu@exemplo.invalid", "Pessoa que Saiu", "manager", "2026-12-02T00:00:00Z");
  const convite = (id: string, email: string, aceito: string | null) => ({
    id,
    organization_id: ORG,
    email,
    role: "agent",
    interface_settings: null,
    invited_by: AUTOR,
    inviter_name: "Pessoa Implantadora",
    email_dispatched: true,
    created_at: "2026-12-03T00:00:00Z",
    last_sent_at: "2026-12-03T00:00:00Z",
    resend_count: 0,
    expires_at: "2099-01-01T00:00:00Z",
    accepted_at: aceito,
    revoked_at: null,
  });
  tabela("team_invites").push(convite(CONVITE, "erro.de.digitacao@exemplo.invalid", null));
  tabela("team_invites").push(convite(CONVITE_ACEITO, "recepcao@exemplo.invalid", "2026-12-04T00:00:00Z"));
  tabela("conversations").push(
    { id: randomUUID(), organization_id: ORG, contact_id: randomUUID(), assigned_to_user_id: RECEPCAO, status: "open" },
    { id: randomUUID(), organization_id: ORG, contact_id: randomUUID(), assigned_to_user_id: RECEPCAO, status: "closed" },
  );
  tabela("push_subscriptions").push({ id: randomUUID(), organization_id: ORG, user_id: RECEPCAO });
  tabela("platform_config").push({ chave: "MODULO_PROPOSTAS", valor: "ligado" });
  tabela("organization_modules");
  tabela("modulos_instalados");
}

async function chamar(nome: string, args: Record<string, unknown>, operacoes: string[] = TODAS_AS_OPERACOES) {
  const mcp = await clienteMcp(criarServidorDePlataforma as never, operacoes);
  const r = await mcp.chamar(nome, { organization_id: ORG, ...args });
  await mcp.fechar();
  return r;
}
async function ok(nome: string, args: Record<string, unknown>) {
  const r = await chamar(nome, args);
  expect(r.erro, `${nome}: ${r.texto}`).toBe(false);
  return r.dados;
}
async function recusa(nome: string, args: Record<string, unknown>) {
  const r = await chamar(nome, args);
  expect(r.erro, `${nome} deveria recusar: ${r.texto}`).toBe(true);
  return r.texto;
}
const escritasEm = (t: string) => cenario.banco.escritas.filter((e) => e.tabela === t);
const auditorias = (acao: string) => estado.auditados.filter((a) => a.action === acao);

beforeEach(() => {
  estado.auditados = [];
  estado.linhaDoTempo = [];
  estado.invalidados = [];
  esquecerMemoDosModulos();
  montar();
});

describe("as três ferramentas", () => {
  it("estão na lista: a equipe pede convidar_equipe, Propostas e catálogo pedem implantar_configuracao", () => {
    expect(FERRAMENTA_POR_NOME.get(EQUIPE)!.operacao).toBe("convidar_equipe");
    expect(FERRAMENTA_POR_NOME.get(PROPOSTAS)!.operacao).toBe("implantar_configuracao");
    expect(FERRAMENTA_POR_NOME.get(CATALOGO)!.operacao).toBe("implantar_configuracao");
  });

  it("token sem a operação: recusa antes de olhar o pedido, e nada é gravado", async () => {
    for (const [nome, args, op] of [
      [EQUIPE, { papeis: [{ pessoa: "dona@exemplo.invalid", papel: "admin" }] }, "convidar_equipe"],
      [PROPOSTAS, { ligadas: true }, "implantar_configuracao"],
      [CATALOGO, { apresentacao_pela_ia: true }, "implantar_configuracao"],
    ] as const) {
      const r = await chamar(nome, args, ["colocar_no_ar"]);
      expect(r.erro, nome).toBe(true);
      expect(r.texto, nome).toContain(op);
    }
    // Só `implantar_configuracao` não troca papel: dar e tirar acesso é da caixinha do convite.
    expect((await chamar(EQUIPE, { papeis: [{ pessoa: "dona@exemplo.invalid", papel: "admin" }] }, ["implantar_configuracao"])).erro).toBe(true);
    expect(cenario.banco.escritas).toEqual([]);
  });
});

describe("plataforma_ajustar_equipe: o papel", () => {
  it("troca pelo e-mail, derruba o cache antes e depois, audita como a rota, e repetir é ja_estava", async () => {
    const r = await ok(EQUIPE, { papeis: [{ pessoa: "Dona@Exemplo.invalid", papel: "admin" }] });
    expect(r.ajustes).toEqual([
      { acao: "papel", pessoa: "dona@exemplo.invalid", desfecho: "trocou_papel", papel: "admin", papel_anterior: "agent" },
    ]);
    expect(vinculo(DONA).role).toBe("admin");
    expect(estado.invalidados).toEqual([DONA, DONA]);
    expect(auditorias("team.role_changed")).toEqual([
      expect.objectContaining({
        resourceId: vinculo(DONA).id,
        metadata: { target_user_id: DONA, old_role: "agent", new_role: "admin", via: "mcp_plataforma" },
      }),
    ]);

    const antes = cenario.banco.escritas.length;
    const de_novo = await ok(EQUIPE, { papeis: [{ pessoa: DONA, papel: "admin" }] });
    expect(de_novo).toMatchObject({ ja_estava: true, ajustes: [expect.objectContaining({ desfecho: "ja_estava" })] });
    expect(cenario.banco.escritas.length).toBe(antes);
  });

  it("o último admin não é rebaixado; promover outra pessoa no mesmo pedido deixa", async () => {
    expect(await recusa(EQUIPE, { papeis: [{ pessoa: "implantador@exemplo.invalid", papel: "manager" }] })).toMatch(/sem nenhum admin ativo/);
    expect(escritasEm("user_organizations")).toEqual([]);
    await ok(EQUIPE, {
      papeis: [
        { pessoa: "dona@exemplo.invalid", papel: "admin" },
        { pessoa: "implantador@exemplo.invalid", papel: "manager" },
      ],
    });
    expect(vinculo(DONA).role).toBe("admin");
    expect(vinculo(AUTOR).role).toBe("manager");
  });

  it("membro revogado não troca de papel; quem não é da equipe recusa listando a equipe; papel fora da lista recusa", async () => {
    expect(await recusa(EQUIPE, { papeis: [{ pessoa: "saiu@exemplo.invalid", papel: "agent" }] })).toMatch(/reativar/);
    expect(await recusa(EQUIPE, { papeis: [{ pessoa: "ninguem@exemplo.invalid", papel: "agent" }] })).toMatch(/dona@exemplo\.invalid/);
    expect((await chamar(EQUIPE, { papeis: [{ pessoa: DONA, papel: "dono" }] })).erro).toBe(true);
    expect(escritasEm("user_organizations")).toEqual([]);
  });
});

describe("plataforma_ajustar_equipe: tirar acesso pede confirmação", () => {
  it("sem confirmar_tirar_acesso nada é gravado, e a recusa diz quem perde o acesso e quantas conversas voltam para a fila", async () => {
    const texto = await recusa(EQUIPE, { revogar: ["recepcao@exemplo.invalid"], cancelar_convites: ["erro.de.digitacao@exemplo.invalid"] });
    expect(texto).toMatch(/confirmar_tirar_acesso: true/);
    expect(texto).toMatch(/recepcao@exemplo\.invalid \(agent\) perde o acesso agora, e 1 conversa/);
    expect(texto).toMatch(/o convite de erro\.de\.digitacao@exemplo\.invalid deixa de valer/);
    expect(cenario.banco.escritas).toEqual([]);
    expect(estado.auditados.filter((a) => a.action !== "plataforma.mcp_executado")).toEqual([]);
  });

  it("revogar confirmado: grava como a rota (conversas abertas soltas, push apagado, trilhas), e reativar desfaz com o mesmo papel", async () => {
    const r = await ok(EQUIPE, { revogar: ["recepcao@exemplo.invalid"], confirmar_tirar_acesso: true });
    expect(r.ajustes).toEqual([
      { acao: "revogar", pessoa: "recepcao@exemplo.invalid", desfecho: "revogou", papel_anterior: "agent", conversas_devolvidas_a_fila: 1 },
    ]);
    expect(vinculo(RECEPCAO).revoked_at).toEqual(expect.any(String));
    expect(tabela("push_subscriptions")).toEqual([]);
    expect(auditorias("conversation.released")).toHaveLength(1);
    expect(estado.linhaDoTempo).toEqual([
      expect.objectContaining({ organizationId: ORG, tipo: "conversation_released", motivo: "Atendente revogado da organização" }),
    ]);
    expect(auditorias("member.revoked")).toEqual([
      expect.objectContaining({
        resourceId: vinculo(RECEPCAO).id,
        metadata: expect.objectContaining({ target_user_id: RECEPCAO, revoked_role: "agent", released_conversations_count: 1, via: "mcp_plataforma" }),
      }),
    ]);
    expect(r.avisos).toEqual([expect.stringMatching(/reativar/)]);

    // Repetir é ja_estava, e nem pede confirmação (não tira acesso de ninguém).
    expect((await ok(EQUIPE, { revogar: ["recepcao@exemplo.invalid"] })).ja_estava).toBe(true);

    const volta = await ok(EQUIPE, { reativar: ["recepcao@exemplo.invalid"] });
    expect(volta.ajustes).toEqual([{ acao: "reativar", pessoa: "recepcao@exemplo.invalid", desfecho: "reativou", papel: "agent" }]);
    expect(vinculo(RECEPCAO)).toMatchObject({ revoked_at: null, role: "agent" });
    expect(auditorias("member.reactivated")).toEqual([
      expect.objectContaining({ metadata: { target_user_id: RECEPCAO, restored_role: "agent", via: "mcp_plataforma" } }),
    ]);
    expect((await ok(EQUIPE, { reativar: [RECEPCAO] })).ja_estava).toBe(true);
  });

  it("reativar com o plano cheio (PT402 do gatilho de assentos): recusa com a frase do plano, e nada do pedido é gravado", async () => {
    // O `trg_trava_assentos_do_plano` recusa o update que devolve o acesso, com
    // SQLSTATE PT402 e a mensagem `limite_do_plano:assentos:<teto>` (o formato
    // que `traduzirLimiteDoPlano` lê). Só esse update é recusado aqui.
    const cliente = cenario.cliente as unknown as { from: (t: string) => Record<string, unknown> };
    const from = cliente.from.bind(cliente);
    const recusado = () => {
      const erro = { data: null, error: { code: "PT402", message: "limite_do_plano:assentos:3" } };
      const q: Record<string, unknown> = {
        eq: () => q,
        is: () => q,
        select: () => q,
        then: (feito: (v: unknown) => unknown) => Promise.resolve(erro).then(feito),
      };
      return q;
    };
    cliente.from = (t: string) => {
      const q = from(t);
      if (t !== "user_organizations") return q;
      return new Proxy(q, {
        get(alvo, prop) {
          if (prop !== "update") return Reflect.get(alvo, prop);
          return (payload: Record<string, unknown>) =>
            "revoked_at" in payload && payload.revoked_at === null
              ? recusado()
              : (alvo.update as (p: unknown) => unknown)(payload);
        },
      });
    };

    const texto = await recusa(EQUIPE, {
      reativar: ["saiu@exemplo.invalid"],
      papeis: [{ pessoa: "dona@exemplo.invalid", papel: "admin" }],
      revogar: ["recepcao@exemplo.invalid"],
      confirmar_tirar_acesso: true,
    });
    // (a) a frase do plano, com o e-mail de quem não voltou e o caminho pela plataforma.
    expect(texto).toContain("Seu plano permite 3 pessoas e todas as vagas estão ocupadas.");
    expect(texto).toContain("O acesso de saiu@exemplo.invalid não foi devolvido.");
    expect(texto).toMatch(/Admin › Cobrança/);
    // (b) quem estava revogado continua revogado.
    expect(vinculo(SAIU).revoked_at).toBe("2026-12-02T00:00:00Z");
    // (c) nenhuma trilha de acesso devolvido.
    expect(auditorias("member.reactivated")).toEqual([]);
    // (d) o resto do pedido, que vem depois de `reativar`, não foi gravado.
    expect(vinculo(DONA).role).toBe("agent");
    expect(vinculo(RECEPCAO).revoked_at).toBeNull();
    expect(tabela("push_subscriptions")).toHaveLength(1);
    expect(escritasEm("user_organizations")).toEqual([]);
    expect(cenario.banco.escritas).toEqual([]);
    expect(auditorias("team.role_changed")).toEqual([]);
    expect(auditorias("member.revoked")).toEqual([]);
    expect(auditorias("conversation.released")).toEqual([]);
  });

  it("quem criou o token não revoga o próprio acesso, e o último admin não é revogado", async () => {
    expect(await recusa(EQUIPE, { revogar: ["implantador@exemplo.invalid"], confirmar_tirar_acesso: true })).toMatch(/criou este token/);
    tabela("user_organizations").find((v) => v.user_id === DONA)!.role = "admin";
    vinculo(AUTOR).role = "agent";
    expect(await recusa(EQUIPE, { revogar: ["dona@exemplo.invalid"], confirmar_tirar_acesso: true })).toMatch(/sem nenhum admin ativo/);
    expect(escritasEm("user_organizations")).toEqual([]);
  });

  it("cancelar convite confirmado: grava revoked_at e revoked_by, audita como a rota; repetir é ja_estava; aceito recusa apontando revogar", async () => {
    const r = await ok(EQUIPE, { cancelar_convites: ["erro.de.digitacao@exemplo.invalid"], confirmar_tirar_acesso: true });
    expect(r.ajustes).toEqual([
      { acao: "cancelar_convite", pessoa: "erro.de.digitacao@exemplo.invalid", desfecho: "cancelou_convite", papel: "agent" },
    ]);
    expect(tabela("team_invites").find((c) => c.id === CONVITE)).toMatchObject({ revoked_at: expect.any(String), revoked_by: AUTOR });
    expect(auditorias("member.invite_revoked")).toEqual([
      expect.objectContaining({ resourceId: CONVITE, metadata: { email: "erro.de.digitacao@exemplo.invalid", role: "agent", via: "mcp_plataforma" } }),
    ]);
    expect((await ok(EQUIPE, { cancelar_convites: ["erro.de.digitacao@exemplo.invalid"] })).ja_estava).toBe(true);

    expect(await recusa(EQUIPE, { cancelar_convites: ["recepcao@exemplo.invalid"], confirmar_tirar_acesso: true })).toMatch(/já foi aceito.*revogar/);
    expect(await recusa(EQUIPE, { cancelar_convites: ["sem.convite@exemplo.invalid"], confirmar_tirar_acesso: true })).toMatch(/não há convite/);
  });

  it("a mesma pessoa em duas listas, ou pedido vazio, recusa sem gravar", async () => {
    expect(
      await recusa(EQUIPE, { papeis: [{ pessoa: RECEPCAO, papel: "manager" }], revogar: ["recepcao@exemplo.invalid"], confirmar_tirar_acesso: true }),
    ).toMatch(/em `papeis` e em `revogar`/);
    expect(await recusa(EQUIPE, {})).toMatch(/plataforma_ver_configuracao/);
    expect(cenario.banco.escritas).toEqual([]);
  });
});

describe("plataforma_configurar_propostas", () => {
  it("liga as Propostas com o trio da tela, sem pisar no resto do settings, audita como a rota, e repetir é ja_estava", async () => {
    org().settings = { branding: { cor: "#00655a" } };
    const r = await ok(PROPOSTAS, { ligadas: true, condicoes: "  50% na assinatura e 50% na entrega.  " });
    expect(r.desfecho).toBe("atualizou");
    expect(org().settings).toEqual({
      branding: { cor: "#00655a" },
      proposals: { enabled: true, default_valid_days: 15, default_conditions: "50% na assinatura e 50% na entrega." },
    });
    expect(r.agora).toEqual({
      modulo_ligado: true,
      ligadas: true,
      validade_em_dias: 15,
      condicoes: "50% na assinatura e 50% na entrega.",
      followup_dias: 3,
      avisar_no_whatsapp: true,
    });
    expect(auditorias("proposals.config_changed")).toEqual([
      expect.objectContaining({
        metadata: { proposals: { enabled: true, default_conditions: "50% na assinatura e 50% na entrega." }, via: "mcp_plataforma" },
      }),
    ]);

    const antes = cenario.banco.escritas.length;
    expect((await ok(PROPOSTAS, { ligadas: true })).ja_estava).toBe(true);
    expect(cenario.banco.escritas.length).toBe(antes);

    // Só o que veio muda: o follow-up e o aviso entram por cima, o resto fica.
    await ok(PROPOSTAS, { followup_dias: 5, avisar_no_whatsapp: false });
    expect((org().settings as Linha).proposals).toEqual({
      enabled: true,
      default_valid_days: 15,
      default_conditions: "50% na assinatura e 50% na entrega.",
      followup_dias: 5,
      avisar_no_whatsapp: false,
    });
  });

  it("com as Propostas ligadas, a recusa dos modelos some e a leitura traz a configuração", async () => {
    expect((await chamar("plataforma_ver_modelos_de_proposta", {})).texto).toMatch(/plataforma_configurar_propostas/);
    await ok(PROPOSTAS, { ligadas: true, validade_em_dias: 10 });
    const lida = await ok("plataforma_ver_modelos_de_proposta", {});
    expect(lida.configuracao).toMatchObject({ ligadas: true, validade_em_dias: 10 });
  });

  it("módulo desligado na instalação ou na empresa: recusa dizendo quem liga, sem gravar", async () => {
    tabela("organization_modules").push({ organization_id: ORG, modulo: "propostas", estado: "desligado" });
    expect(await recusa(PROPOSTAS, { ligadas: true })).toMatch(/plataforma_definir_modulo_da_empresa/);
    tabela("platform_config")[0]!.valor = "desligado";
    esquecerMemoDosModulos();
    expect(await recusa(PROPOSTAS, { ligadas: true })).toMatch(/\/admin\/sistema/);
    expect(escritasEm("organizations")).toEqual([]);
  });

  it("pedido vazio recusa apontando a leitura; fora da faixa recusa pelo esquema", async () => {
    expect(await recusa(PROPOSTAS, {})).toMatch(/plataforma_ver_modelos_de_proposta/);
    expect((await chamar(PROPOSTAS, { validade_em_dias: 0 })).erro).toBe(true);
    expect((await chamar(PROPOSTAS, { condicoes: "x".repeat(4_001) })).erro).toBe(true);
    expect(escritasEm("organizations")).toEqual([]);
  });
});

describe("plataforma_configurar_catalogo", () => {
  it("liga a apresentação em settings.catalogo sem pisar no resto, uma trilha por chave, e repetir é ja_estava", async () => {
    org().settings = { catalogo: { outra: 1 }, branding: { cor: "#00655a" } };
    const r = await ok(CATALOGO, { apresentacao_pela_ia: true, campo_capacidade: false });
    expect(r.gravadas).toEqual({ apresentacao_pela_ia: "atualizou", campo_capacidade: "ja_estava" });
    expect(org().settings).toEqual({ catalogo: { outra: 1, apresentacao: true }, branding: { cor: "#00655a" } });
    expect(r.agora).toEqual({ apresentacao_pela_ia: true, campo_capacidade: false });
    const doCatalogo = () => estado.auditados.filter((a) => a.action.startsWith("catalogo."));
    expect(doCatalogo()).toEqual([
      expect.objectContaining({ action: "catalogo.apresentacao_changed", metadata: { apresentacao: true, via: "mcp_plataforma" } }),
    ]);

    const antes = cenario.banco.escritas.length;
    expect((await ok(CATALOGO, { apresentacao_pela_ia: true })).ja_estava).toBe(true);
    expect(cenario.banco.escritas.length).toBe(antes);

    await ok(CATALOGO, { campo_capacidade: true });
    expect(doCatalogo().at(-1)).toMatchObject({ action: "catalogo.capacidade_changed", metadata: { capacidade: true, via: "mcp_plataforma" } });
    expect((await ok("plataforma_ver_catalogo", {})).opcoes_do_catalogo).toEqual({ apresentacao_pela_ia: true, campo_capacidade: true });
  });

  it("pedido vazio recusa apontando a leitura", async () => {
    expect(await recusa(CATALOGO, {})).toMatch(/opcoes_do_catalogo/);
    expect(escritasEm("organizations")).toEqual([]);
  });
});

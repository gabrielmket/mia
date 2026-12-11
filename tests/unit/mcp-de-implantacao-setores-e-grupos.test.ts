/**
 * FORK MIA (MIA-535) — os SETORES de atendimento e os GRUPOS das respostas
 * prontas pelo MCP de plataforma: as seis rotas "lacuna" da catraca
 * (`attendants/sectors`, `attendants/sectors/[id]`, `attendants/sector/[user_id]`,
 * `message-template-groups`, `message-template-groups/[id]` e `.../[id]/ordem`).
 *
 * O molde é o de `mcp-de-implantacao-followup-e-setores-1107.test.ts`: o caminho
 * inteiro do MCP (lista, guarda da operação, conferência, handler), com o banco
 * em memória, e o que se mede é o BANCO. Em cada ferramenta: reexecução segura
 * (repetir não escreve), recusa que ensina (e não grava nada), a empresa de
 * demonstração, a operação do token e o filtro por organização.
 *
 * Nenhum dado daqui é de cliente real: empresa fictícia e nomes inventados.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  cenarioDaImplantacao,
  clienteMcp,
  ORG,
  OUTRA_ORG,
  TODAS_AS_OPERACOES,
  type OpcoesDoCenario,
} from "@/tests/helpers/implantacao-em-memoria";
import type { Linha } from "@/tests/helpers/banco-em-memoria";

const estado = vi.hoisted(() => ({ cliente: null as unknown }));

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => estado.cliente }));
const auditoria = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock("@/lib/audit", () => ({
  audit: auditoria,
  auditForOrganizations: vi.fn(async () => undefined),
  isServiceRoleConfigured: () => true,
  hashEmail: (e: string) => e,
}));
vi.mock("@/lib/ai/embeddings/chave", () => ({ temChaveDeEmbedding: vi.fn(async () => true) }));

const { criarServidorDePlataforma } = await import("@/lib/mcp-plataforma/servidor");

const ANA = "0b000000-0000-4000-8000-0000000000a1";
const BRUNO = "0b000000-0000-4000-8000-0000000000b1";

async function preparar(opcoes: OpcoesDoCenario & { modulo?: "ligado" | "desligado_na_instalacao" | "desligado_na_empresa" } = {}) {
  const cenario = cenarioDaImplantacao(opcoes);
  estado.cliente = cenario.cliente;
  const tabela = (nome: string) => cenario.banco.tabela(nome) as Linha[];
  if (opcoes.modulo !== "desligado_na_instalacao") tabela("platform_config").push({ chave: "MODULO_SETORES", valor: "ligado" });
  if (opcoes.modulo === "desligado_na_empresa") tabela("organization_modules").push({ organization_id: ORG, modulo: "setores", estado: "desligado" });
  tabela("user_organizations").push(
    { id: "v-ana", organization_id: ORG, user_id: ANA, role: "agent", accepted_at: "2026-01-02T00:00:00Z", revoked_at: null, created_at: "2026-01-02T00:00:00Z" },
    { id: "v-bruno", organization_id: ORG, user_id: BRUNO, role: "viewer", accepted_at: "2026-01-03T00:00:00Z", revoked_at: null, created_at: "2026-01-03T00:00:00Z" },
  );
  cenario.usuarios.set(ANA, { email: "ana@exemplo.invalid", nome: "Ana Exemplo" });
  cenario.usuarios.set(BRUNO, { email: "bruno@exemplo.invalid", nome: "Bruno Teste" });
  const mcp = await clienteMcp(criarServidorDePlataforma as never, TODAS_AS_OPERACOES);
  return { ...cenario, mcp, tabela };
}
type Cenario = Awaited<ReturnType<typeof preparar>>;

async function ok(c: Cenario, nome: string, args: Record<string, unknown>, org = ORG) {
  const r = await c.mcp.chamar(nome, { organization_id: org, ...args });
  expect(r.erro, `${nome}: ${r.texto}`).toBe(false);
  return r;
}

async function recusa(c: Cenario, nome: string, args: Record<string, unknown>, org = ORG) {
  const antes = c.banco.escritas.length;
  const r = await c.mcp.chamar(nome, { organization_id: org, ...args });
  expect(r.erro, `${nome} deveria recusar: ${r.texto}`).toBe(true);
  // Recusa que ensina não grava nada.
  expect(c.banco.escritas.length, `${nome} gravou antes de recusar`).toBe(antes);
  return r.texto;
}

const setoresDe = (c: Cenario, org = ORG) => c.tabela("attendant_sectors").filter((s) => s.organization_id === org);
const setor = (c: Cenario, nome: string, org = ORG) => setoresDe(c, org).find((s) => s.name === nome);
const setoresDaPessoa = (c: Cenario, userId: string) =>
  c
    .tabela("attendant_sector_members")
    .filter((v) => v.organization_id === ORG && v.user_id === userId)
    .map((v) => setoresDe(c).find((s) => s.id === v.sector_id)?.name)
    .sort();

beforeEach(() => vi.clearAllMocks());

describe("plataforma_garantir_setores · cria, ajusta e põe cada pessoa nos seus (rotas attendants/sectors e attendants/sector)", () => {
  it("⭐ cria com descrição, cor e horário, põe a pessoa em dois setores; repetir é ja_estava e não escreve; a leitura mostra tudo", async () => {
    const c = await preparar();
    const pedido = {
      setores: [
        { nome: "Comercial", descricao: "Quem fecha a matrícula", cor: "#1a2b3c", janelas: [{ dia: 1, inicio: "08:00", fim: "18:00" }] },
        { nome: "Financeiro" },
      ],
      atendentes: [{ pessoa: "ana@exemplo.invalid", setores: ["Comercial", "Financeiro"] }],
    };
    const r = await ok(c, "plataforma_garantir_setores", pedido);
    expect((r.dados.setores as Linha[]).map((s) => [s.nome, s.desfecho])).toEqual([
      ["Comercial", "criou"],
      ["Financeiro", "criou"],
    ]);
    expect(setor(c, "Comercial")).toMatchObject({
      description: "Quem fecha a matrícula",
      color: "#1a2b3c",
      schedule: { timezone: "America/Sao_Paulo", windows: [{ dow: 1, start: "08:00", end: "18:00" }] },
    });
    // Sem horário, a coluna não é escrita: o padrão do banco (`{}`) é 24 horas, como na rota.
    expect(setor(c, "Financeiro")).not.toHaveProperty("schedule");
    expect(setoresDaPessoa(c, ANA)).toEqual(["Comercial", "Financeiro"]);
    expect(auditoria).toHaveBeenCalledWith(expect.objectContaining({ action: "attendant.sector_created", organizationId: ORG }));
    expect(auditoria).toHaveBeenCalledWith(expect.objectContaining({ action: "attendant.sector_assigned", resourceId: ANA }));

    const antes = c.banco.escritas.length;
    const de_novo = await ok(c, "plataforma_garantir_setores", { ...pedido, setores: pedido.setores.map((s) => ({ ...s, nome: s.nome.toUpperCase() })) });
    expect((de_novo.dados.setores as Linha[]).every((s) => s.desfecho === "ja_estava")).toBe(true);
    expect((de_novo.dados.atendentes as Linha[])[0]).toMatchObject({ desfecho: "ja_estava" });
    expect(c.banco.escritas.length).toBe(antes);

    const config = await ok(c, "plataforma_ver_configuracao", { secoes: ["equipe"] });
    const detalhe = (config.dados.equipe as Linha).setores_em_detalhe as Linha;
    expect(detalhe.modulo_ligado).toBe(true);
    expect(detalhe.setores).toEqual([
      expect.objectContaining({ nome: "Comercial", cor: "#1a2b3c", atendentes: ["ana@exemplo.invalid"] }),
      expect.objectContaining({ nome: "Financeiro", horario: null, atendentes: ["ana@exemplo.invalid"] }),
    ]);
  });

  it("ajusta só o que mudou; a lista da pessoa SUBSTITUI a dela (sai do que não veio) e [] tira de todos", async () => {
    const c = await preparar();
    await ok(c, "plataforma_garantir_setores", {
      setores: [{ nome: "Comercial" }, { nome: "Suporte" }],
      atendentes: [{ pessoa: "ana@exemplo.invalid", setores: ["Comercial", "Suporte"] }],
    });
    const mudou = await ok(c, "plataforma_garantir_setores", {
      setores: [{ nome: "Suporte", cor: "#336699" }],
      atendentes: [{ pessoa: "ana@exemplo.invalid", setores: ["Suporte"] }],
    });
    expect((mudou.dados.setores as Linha[])[0]).toMatchObject({ desfecho: "atualizou", mudancas: ["cor"] });
    expect(setoresDaPessoa(c, ANA)).toEqual(["Suporte"]);

    await ok(c, "plataforma_garantir_setores", { atendentes: [{ pessoa: "ana@exemplo.invalid", setores: [] }] });
    expect(setoresDaPessoa(c, ANA)).toEqual([]);
  });

  it("renomear com `novo_nome` é seguro de repetir; renomear o que não existe recusa e ensina a criar", async () => {
    const c = await preparar();
    await ok(c, "plataforma_garantir_setores", { setores: [{ nome: "Vendas" }] });
    const id = setor(c, "Vendas")!.id;
    const r = await ok(c, "plataforma_garantir_setores", { setores: [{ nome: "Vendas", novo_nome: "Comercial" }] });
    expect((r.dados.setores as Linha[])[0]).toMatchObject({ desfecho: "atualizou", mudancas: ["nome"] });
    expect(setor(c, "Comercial")!.id).toBe(id);
    const de_novo = await ok(c, "plataforma_garantir_setores", { setores: [{ nome: "Vendas", novo_nome: "Comercial" }] });
    expect((de_novo.dados.setores as Linha[])[0]).toMatchObject({ desfecho: "ja_estava" });
    expect(setoresDe(c)).toHaveLength(1);

    const texto = await recusa(c, "plataforma_garantir_setores", { setores: [{ nome: "Recepção", novo_nome: "Atendimento" }] });
    expect(texto).toContain('Para CRIAR, mande só `nome: "Atendimento"`');
  });

  it("recusas que ensinam, sem gravar: pessoa fora da equipe (com a lista), setor que não existe, nome longo, cor fora do formato", async () => {
    const c = await preparar();
    await ok(c, "plataforma_garantir_setores", { setores: [{ nome: "Comercial" }] });

    const fora = await recusa(c, "plataforma_garantir_setores", { atendentes: [{ pessoa: "ninguem@exemplo.invalid", setores: ["Comercial"] }] });
    expect(fora).toContain("não faz parte da equipe");
    expect(fora).toContain("ana@exemplo.invalid");

    const semSetor = await recusa(c, "plataforma_garantir_setores", { atendentes: [{ pessoa: "ana@exemplo.invalid", setores: ["Financeiro"] }] });
    expect(semSetor).toContain("Não achei setor «Financeiro»");
    expect(semSetor).toContain("«Comercial»");
    expect(semSetor).toContain("Crie-o em `setores` nesta mesma chamada");

    expect(await recusa(c, "plataforma_garantir_setores", { setores: [{ nome: "x".repeat(61) }] })).toContain("o nome tem de 1 a 60 caracteres");
    expect(await recusa(c, "plataforma_garantir_setores", { setores: [{ nome: "Suporte", cor: "azul" }] })).toContain("#1a2b3c");
    expect(await recusa(c, "plataforma_garantir_setores", {})).toContain("Nada a fazer");
  });

  it("papel que não atende (viewer) entra no setor, com o aviso de que não conta na fila", async () => {
    const c = await preparar();
    const r = await ok(c, "plataforma_garantir_setores", {
      setores: [{ nome: "Comercial" }],
      atendentes: [{ pessoa: "bruno@exemplo.invalid", setores: ["Comercial"] }],
    });
    expect(setoresDaPessoa(c, BRUNO)).toEqual(["Comercial"]);
    expect((r.dados.avisos as string[])[0]).toContain("não conta na fila");
  });

  it("⭐ APAGAR só com `confirmar_apagar: true`: sem ela recusa com a contagem; com ela apaga; repetir é nao_existia", async () => {
    const c = await preparar();
    await ok(c, "plataforma_garantir_setores", {
      setores: [{ nome: "Comercial" }, { nome: "Antigo" }],
      atendentes: [{ pessoa: "ana@exemplo.invalid", setores: ["Antigo"] }],
    });

    const texto = await recusa(c, "plataforma_garantir_setores", { apagar: ["Antigo"] });
    expect(texto).toContain("`confirmar_apagar: true`");
    expect(texto).toContain("«Antigo» (1 atendente(s))");
    expect(setor(c, "Antigo")).toBeDefined();

    const r = await ok(c, "plataforma_garantir_setores", { apagar: ["antigo"], confirmar_apagar: true });
    expect(r.dados.apagados).toEqual([expect.objectContaining({ nome: "Antigo", desfecho: "apagou", atendentes_soltos: 1 })]);
    expect(setor(c, "Antigo")).toBeUndefined();
    expect(setor(c, "Comercial")).toBeDefined();
    expect(auditoria).toHaveBeenCalledWith(
      expect.objectContaining({ action: "attendant.sector_deleted", metadata: expect.objectContaining({ released_user_ids: [ANA] }) }),
    );

    const de_novo = await ok(c, "plataforma_garantir_setores", { apagar: ["Antigo"], confirmar_apagar: true });
    expect(de_novo.dados.apagados).toEqual([{ nome: "Antigo", desfecho: "nao_existia" }]);

    expect(await recusa(c, "plataforma_garantir_setores", { setores: [{ nome: "Comercial" }], apagar: ["Comercial"], confirmar_apagar: true })).toContain(
      "em `apagar` e em `setores`",
    );
    // Também quando o setor ainda não existe: criar e apagar o mesmo nome na mesma chamada é engano.
    expect(await recusa(c, "plataforma_garantir_setores", { setores: [{ nome: "Novo" }], apagar: ["novo"], confirmar_apagar: true })).toContain(
      "em `apagar` e em `setores`",
    );
  });

  it("o módulo desligado recusa antes de ler ou gravar, e diz quem liga: a instalação ou a empresa", async () => {
    const naInstalacao = await preparar({ modulo: "desligado_na_instalacao" });
    const t1 = await recusa(naInstalacao, "plataforma_garantir_setores", { setores: [{ nome: "Comercial" }] });
    expect(t1).toContain("desligados nesta INSTALAÇÃO");
    expect(t1).toContain("/admin/sistema");

    const naEmpresa = await preparar({ modulo: "desligado_na_empresa" });
    const t2 = await recusa(naEmpresa, "plataforma_garantir_setores", { setores: [{ nome: "Comercial" }] });
    expect(t2).toContain("plataforma_definir_modulo_da_empresa");
    expect(setoresDe(naEmpresa)).toEqual([]);

    const config = await ok(naEmpresa, "plataforma_ver_configuracao", { secoes: ["equipe"] });
    expect((config.dados.equipe as Linha).setores_em_detalhe).toEqual({ modulo_ligado: false, setores: [] });
  });

  it("o filtro por organização: o setor de mesmo nome de OUTRA empresa não é achado, ajustado nem apagado", async () => {
    const c = await preparar();
    c.tabela("organizations").push({ ...c.tabela("organizations").find((o) => o.id === ORG)!, id: OUTRA_ORG, slug: "academia-beta", display_name: "Academia Beta" });
    c.tabela("attendant_sectors").push({ id: "0f000000-0000-4000-8000-0000000000c1", organization_id: OUTRA_ORG, name: "Comercial", description: "da outra", color: null, schedule: null });

    const r = await ok(c, "plataforma_garantir_setores", { setores: [{ nome: "Comercial", descricao: "daqui" }] });
    expect((r.dados.setores as Linha[])[0]).toMatchObject({ desfecho: "criou" });
    expect(setor(c, "Comercial", OUTRA_ORG)).toMatchObject({ description: "da outra" });

    await ok(c, "plataforma_garantir_setores", { apagar: ["Comercial"], confirmar_apagar: true });
    expect(setor(c, "Comercial")).toBeUndefined();
    expect(setor(c, "Comercial", OUTRA_ORG)).toBeDefined();
  });

  it("funciona na empresa de demonstração: setor é configuração e não fala com ninguém de fora", async () => {
    const c = await preparar({ demonstracao: true });
    await ok(c, "plataforma_garantir_setores", { setores: [{ nome: "Comercial" }], atendentes: [{ pessoa: "ana@exemplo.invalid", setores: ["Comercial"] }] });
    expect(setoresDaPessoa(c, ANA)).toEqual(["Comercial"]);
  });
});

describe("plataforma_garantir_respostas_prontas · os GRUPOS (rotas message-template-groups)", () => {
  const gruposDe = (c: Cenario, org = ORG) =>
    c
      .tabela("message_template_groups")
      .filter((g) => g.organization_id === org)
      .sort((a, b) => Number(a.ordem) - Number(b.ordem));
  const resposta = (c: Cenario, titulo: string) => c.tabela("message_templates").find((t) => t.organization_id === ORG && t.title === titulo)!;

  it("⭐ a resposta com `grupo` cria o grupo no fim e se liga a ele; repetir é ja_estava e não escreve; a leitura mostra o grupo", async () => {
    const c = await preparar();
    const pedido = {
      respostas: [
        { titulo: "Boas-vindas", texto: "Olá! Que bom falar com você.", grupo: "Atendimento inicial" },
        { titulo: "Formas de pagamento", texto: "Pix, cartão ou boleto.", grupo: "Negociação" },
      ],
    };
    const r = await ok(c, "plataforma_garantir_respostas_prontas", pedido);
    expect((r.dados.grupos as Linha[]).map((g) => [g.nome, g.desfecho])).toEqual([
      ["Atendimento inicial", "criou"],
      ["Negociação", "criou"],
    ]);
    expect(gruposDe(c).map((g) => g.name)).toEqual(["Atendimento inicial", "Negociação"]);
    expect(resposta(c, "Boas-vindas").grupo_id).toBe(gruposDe(c)[0]!.id);
    expect(resposta(c, "Formas de pagamento").grupo_id).toBe(gruposDe(c)[1]!.id);
    expect(auditoria).toHaveBeenCalledWith(expect.objectContaining({ action: "template_group.created", organizationId: ORG }));

    const antes = c.banco.escritas.length;
    const de_novo = await ok(c, "plataforma_garantir_respostas_prontas", pedido);
    expect(de_novo.dados).toMatchObject({ criadas: 0, ja_estavam: 2 });
    expect((de_novo.dados.grupos as Linha[]).every((g) => g.desfecho === "ja_estava")).toBe(true);
    expect(c.banco.escritas.length).toBe(antes);

    const config = await ok(c, "plataforma_ver_configuracao", { secoes: ["mensagens"] });
    const mensagens = config.dados.mensagens as Linha;
    expect((mensagens.respostas_prontas as Linha[]).find((x) => x.titulo === "Boas-vindas")).toMatchObject({ grupo: "Atendimento inicial" });
    expect(mensagens.grupos_de_respostas).toEqual([
      expect.objectContaining({ nome: "Atendimento inicial", respostas: 1 }),
      expect.objectContaining({ nome: "Negociação", respostas: 1 }),
    ]);
  });

  it("`grupo: null` tira a resposta do grupo; ausente deixa onde está", async () => {
    const c = await preparar();
    await ok(c, "plataforma_garantir_respostas_prontas", { respostas: [{ titulo: "Endereço", texto: "Rua das Flores, 100.", grupo: "Atendimento inicial" }] });
    await ok(c, "plataforma_garantir_respostas_prontas", { respostas: [{ titulo: "Endereço", texto: "Rua das Flores, 100." }] });
    expect(resposta(c, "Endereço").grupo_id).toBe(gruposDe(c)[0]!.id);
    const r = await ok(c, "plataforma_garantir_respostas_prontas", { respostas: [{ titulo: "Endereço", texto: "Rua das Flores, 100.", grupo: null }] });
    expect(r.dados).toMatchObject({ atualizadas: 1 });
    expect(resposta(c, "Endereço").grupo_id).toBeNull();
    expect(gruposDe(c)).toHaveLength(1);
  });

  it("só os grupos, sem resposta: cria, renomeia com `novo_nome` e põe na ordem com `na_ordem`; repetir não escreve", async () => {
    const c = await preparar();
    await ok(c, "plataforma_garantir_respostas_prontas", { grupos: [{ nome: "Follow-up" }, { nome: "Atendimento" }, { nome: "Pós-venda" }] });
    expect(gruposDe(c).map((g) => g.name)).toEqual(["Follow-up", "Atendimento", "Pós-venda"]);

    const r = await ok(c, "plataforma_garantir_respostas_prontas", {
      grupos: [{ nome: "Atendimento", novo_nome: "Atendimento inicial" }, { nome: "Follow-up" }],
      na_ordem: true,
    });
    expect(gruposDe(c).map((g) => g.name)).toEqual(["Atendimento inicial", "Follow-up", "Pós-venda"]);
    expect((r.dados.grupos as Linha[])[0]).toMatchObject({ desfecho: "atualizou", mudancas: ["nome", "ordem"] });

    const antes = c.banco.escritas.length;
    await ok(c, "plataforma_garantir_respostas_prontas", {
      grupos: [{ nome: "Atendimento", novo_nome: "Atendimento inicial" }, { nome: "Follow-up" }],
      na_ordem: true,
    });
    expect(c.banco.escritas.length).toBe(antes);

    expect(await recusa(c, "plataforma_garantir_respostas_prontas", { na_ordem: true })).toContain("Nada a fazer");
    expect(await recusa(c, "plataforma_garantir_respostas_prontas", { grupos: [{ nome: "Fechamento", novo_nome: "Negociação" }] })).toContain(
      'Para CRIAR, mande só `nome: "Negociação"`',
    );
  });

  it("⭐ APAGAR grupo só com `confirmar_apagar_grupos: true`: sem ela recusa com a contagem; a resposta fica; repetir é nao_existia", async () => {
    const c = await preparar();
    await ok(c, "plataforma_garantir_respostas_prontas", { respostas: [{ titulo: "Endereço", texto: "Rua das Flores, 100.", grupo: "Antigo" }] });

    const texto = await recusa(c, "plataforma_garantir_respostas_prontas", { apagar_grupos: ["Antigo"] });
    expect(texto).toContain("`confirmar_apagar_grupos: true`");
    expect(texto).toContain("«Antigo» (1 resposta(s))");
    expect(texto).toContain("Nenhuma resposta é apagada");

    const r = await ok(c, "plataforma_garantir_respostas_prontas", { apagar_grupos: ["antigo"], confirmar_apagar_grupos: true });
    expect(r.dados.grupos_apagados).toEqual([{ nome: "Antigo", desfecho: "apagou", respostas_sem_grupo: 1 }]);
    expect(gruposDe(c)).toEqual([]);
    expect(resposta(c, "Endereço")).toBeDefined();
    expect(auditoria).toHaveBeenCalledWith(expect.objectContaining({ action: "template_group.deleted" }));

    const de_novo = await ok(c, "plataforma_garantir_respostas_prontas", { apagar_grupos: ["Antigo"], confirmar_apagar_grupos: true });
    expect(de_novo.dados.grupos_apagados).toEqual([{ nome: "Antigo", desfecho: "nao_existia" }]);

    expect(
      await recusa(c, "plataforma_garantir_respostas_prontas", {
        respostas: [{ titulo: "Endereço", texto: "Rua das Flores, 100.", grupo: "Velho" }],
        apagar_grupos: ["Velho"],
        confirmar_apagar_grupos: true,
      }),
    ).toContain("em `apagar_grupos` e também em `grupos` ou numa resposta");
  });

  it("o filtro por organização: o grupo de mesmo nome de OUTRA empresa não é usado nem apagado; funciona na demonstração", async () => {
    const c = await preparar({ demonstracao: true });
    c.tabela("message_template_groups").push({ id: "0f000000-0000-4000-8000-0000000000d1", organization_id: OUTRA_ORG, name: "Negociação", ordem: 1000 });
    await ok(c, "plataforma_garantir_respostas_prontas", { respostas: [{ titulo: "Desconto", texto: "À vista tem 5%.", grupo: "Negociação" }] });
    const daqui = gruposDe(c)[0]!;
    expect(daqui.id).not.toBe("0f000000-0000-4000-8000-0000000000d1");
    expect(resposta(c, "Desconto").grupo_id).toBe(daqui.id);

    await ok(c, "plataforma_garantir_respostas_prontas", { apagar_grupos: ["Negociação"], confirmar_apagar_grupos: true });
    expect(gruposDe(c, OUTRA_ORG)).toHaveLength(1);
  });
});

describe("a operação do token", () => {
  it("as duas pedem `implantar_configuracao`: um token sem ela é recusado antes do handler", async () => {
    const c = await preparar();
    const semMontar = await clienteMcp(
      criarServidorDePlataforma as never,
      TODAS_AS_OPERACOES.filter((o) => o !== "implantar_configuracao"),
    );
    const r1 = await semMontar.chamar("plataforma_garantir_setores", { organization_id: ORG, setores: [{ nome: "Comercial" }] });
    const r2 = await semMontar.chamar("plataforma_garantir_respostas_prontas", { organization_id: ORG, grupos: [{ nome: "Negociação" }] });
    expect(r1.erro).toBe(true);
    expect(r2.erro).toBe(true);
    expect(r1.texto).toContain("implantar_configuracao");
    expect(setoresDe(c)).toEqual([]);
    expect(c.tabela("message_template_groups")).toEqual([]);
  });
});

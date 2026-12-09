/**
 * FORK MIA (M6, MIA-767) — `plataforma_configurar_assistente` grava só o que
 * mudou, a partir do que está gravado de verdade.
 *
 *   - leitura de `mia_assistente_config` que falha recusa sem gravar nada (antes
 *     ela virava o padrão e gravava por cima do que a empresa tinha);
 *   - repetir o mesmo pedido responde `desfecho: "ja_estava"`, não grava e não
 *     audita `assistente.configurado`;
 *   - os papéis são um conjunto: a ordem não conta;
 *   - (M7·b, MIA-778) com o "Me mostra como" no pedido, a leitura das trilhas
 *     que falha recusa ANTES de gravar `mia_assistente_config`: nada fica
 *     gravado sem `assistente.configurado`.
 *
 * Pelo servidor inteiro, contra o banco em memória, com dado fictício.
 * O "Me mostra como" (`definirMeMostraComo`) ainda regrava o igual sem auditar
 * até a M7: aqui `mia_assistente_trilhas_config` só é conferida no caso da
 * leitura que falha.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { cenarioDaImplantacao, clienteMcp, ORG, TODAS_AS_OPERACOES } from "@/tests/helpers/implantacao-em-memoria";

const estado = vi.hoisted(() => ({ cliente: null as unknown, auditorias: [] as Array<Record<string, unknown>> }));

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => estado.cliente }));
vi.mock("@/lib/audit", () => ({
  audit: vi.fn(async (entrada: Record<string, unknown>) => {
    estado.auditorias.push(entrada);
  }),
  auditForOrganizations: vi.fn(async () => undefined),
  isServiceRoleConfigured: () => true,
  hashEmail: (e: string) => e,
}));

const { criarServidorDePlataforma } = await import("@/lib/mcp-plataforma/servidor");

const OPERACOES = [...TODAS_AS_OPERACOES];
const GRAVADA_EM = "2026-02-01T10:00:00.000Z";

function cenario() {
  const c = cenarioDaImplantacao();
  Object.assign(c.banco.tabela("organizations")[0]!, {
    display_name: "Academia Alfa",
    legal_name: "Academia Alfa LTDA",
    slug: "academia-alfa",
  });
  estado.cliente = c.cliente;
  return c;
}

/** A empresa já configurada: só gestão usa, 20 perguntas por dia. */
function comLinhaGravada(c: ReturnType<typeof cenario>) {
  c.banco.tabela("mia_assistente_config").push({
    organization_id: ORG,
    ligado: true,
    papeis: ["admin", "manager"],
    perguntas_por_pessoa_por_dia: 20,
    resumo_da_manha_padrao: false,
    tipos_de_proposta: null,
    pode_pedir: true,
    updated_by: null,
    updated_at: GRAVADA_EM,
  });
}

const configurados = () => estado.auditorias.filter((a) => a.action === "assistente.configurado");
const escritasEm = (c: ReturnType<typeof cenario>, tabela: string) => c.banco.escritas.filter((e) => e.tabela === tabela);

beforeEach(() => {
  estado.auditorias = [];
});

describe("plataforma_configurar_assistente: reexecução e leitura que falha", () => {
  it("a leitura falha: recusa, e nada é gravado nem auditado", async () => {
    const c = cenario();
    comLinhaGravada(c);
    const antes = structuredClone(c.banco.tabela("mia_assistente_config"));

    // A leitura de `mia_assistente_config` falha (tempo esgotado); toda escrita
    // nela é contada. O resto do banco segue o cenário.
    let escritasNaConfig = 0;
    const leituraQueFalha = () => {
      const q: Record<string, unknown> = {};
      const encadear = () => q;
      const escrever = async () => {
        escritasNaConfig += 1;
        return { data: null, error: null };
      };
      Object.assign(q, {
        select: encadear,
        eq: encadear,
        maybeSingle: async () => ({ data: null, error: { message: "tempo esgotado" } }),
        single: async () => ({ data: null, error: { message: "tempo esgotado" } }),
        insert: escrever,
        upsert: escrever,
        update: escrever,
        delete: escrever,
      });
      return q;
    };
    const real = c.cliente;
    estado.cliente = { ...real, from: (nome: string) => (nome === "mia_assistente_config" ? leituraQueFalha() : real.from(nome)) };

    const mcp = await clienteMcp(criarServidorDePlataforma as never, OPERACOES);
    // Só o resumo (antes, os papéis e o limite voltavam ao padrão) e, de novo,
    // com o "Me mostra como": a recusa vem antes dele também.
    for (const extra of [{}, { me_mostra_como: false }]) {
      const r = await mcp.chamar("plataforma_configurar_assistente", { organization_id: ORG, resumo_da_manha_padrao: true, ...extra });
      expect(r.erro).toBe(true);
      expect(r.texto).toContain("não consegui ler a configuração do assistente");
      expect(r.texto).toContain("tempo esgotado");
      expect(r.texto).toContain("Nada foi gravado");
    }

    expect(escritasNaConfig).toBe(0);
    expect(c.banco.tabela("mia_assistente_config")).toEqual(antes);
    expect(escritasEm(c, "mia_assistente_config")).toEqual([]);
    expect(escritasEm(c, "mia_assistente_trilhas_config")).toEqual([]);
    expect(configurados()).toEqual([]);
    await mcp.fechar();
  });

  it("a leitura das trilhas falha com o \"Me mostra como\" no pedido: recusa antes de gravar a configuração, e nada é auditado", async () => {
    const c = cenario();
    comLinhaGravada(c);
    const antes = structuredClone(c.banco.tabela("mia_assistente_config"));

    // A leitura de `mia_assistente_trilhas_config` falha (tempo esgotado); toda
    // escrita nela é contada. O resto do banco segue o cenário.
    let escritasNasTrilhas = 0;
    const leituraQueFalha = () => {
      const q: Record<string, unknown> = {};
      const encadear = () => q;
      const escrever = async () => {
        escritasNasTrilhas += 1;
        return { data: null, error: null };
      };
      Object.assign(q, {
        select: encadear,
        eq: encadear,
        maybeSingle: async () => ({ data: null, error: { message: "tempo esgotado" } }),
        single: async () => ({ data: null, error: { message: "tempo esgotado" } }),
        insert: escrever,
        upsert: escrever,
        update: escrever,
        delete: escrever,
      });
      return q;
    };
    const real = c.cliente;
    estado.cliente = { ...real, from: (nome: string) => (nome === "mia_assistente_trilhas_config" ? leituraQueFalha() : real.from(nome)) };

    const mcp = await clienteMcp(criarServidorDePlataforma as never, OPERACOES);
    // `ligado: false` muda a configuração (a gravada está ligada): antes da
    // M7·b, o `upsert` dela saía antes da leitura das trilhas.
    const r = await mcp.chamar("plataforma_configurar_assistente", { organization_id: ORG, ligado: false, me_mostra_como: true });
    expect(r.erro).toBe(true);
    expect(r.texto).toContain("não consegui ler a configuração das trilhas");
    expect(r.texto).toContain("tempo esgotado");
    expect(r.texto).toContain("Nada foi gravado");

    expect(c.banco.tabela("mia_assistente_config")).toEqual(antes);
    expect(escritasEm(c, "mia_assistente_config")).toEqual([]);
    expect(escritasNasTrilhas).toBe(0);
    expect(configurados()).toEqual([]);
    await mcp.fechar();
  });

  it("reexecução: a primeira atualiza e audita; a mesma de novo é ja_estava, sem escrita e sem auditoria", async () => {
    const c = cenario();
    const mcp = await clienteMcp(criarServidorDePlataforma as never, OPERACOES);
    const pedido = { organization_id: ORG, papeis: ["admin", "manager"] };

    const primeira = await mcp.chamar("plataforma_configurar_assistente", pedido);
    expect(primeira.erro, primeira.texto).toBe(false);
    expect(primeira.dados.desfecho).toBe("atualizou");
    expect(configurados()).toHaveLength(1);
    expect(escritasEm(c, "mia_assistente_config")).toHaveLength(1);
    const gravadaEm = c.banco.tabela("mia_assistente_config")[0]!.updated_at;

    const segunda = await mcp.chamar("plataforma_configurar_assistente", pedido);
    expect(segunda.erro, segunda.texto).toBe(false);
    expect(segunda.dados.desfecho).toBe("ja_estava");
    expect(segunda.dados.configuracao).toEqual(primeira.dados.configuracao);
    expect(escritasEm(c, "mia_assistente_config")).toHaveLength(1);
    expect(c.banco.tabela("mia_assistente_config")[0]!.updated_at).toBe(gravadaEm);
    expect(configurados()).toHaveLength(1);
    await mcp.fechar();
  });

  it("a ordem dos papéis não conta", async () => {
    const c = cenario();
    const mcp = await clienteMcp(criarServidorDePlataforma as never, OPERACOES);
    await mcp.chamar("plataforma_configurar_assistente", { organization_id: ORG, papeis: ["admin", "manager"] });

    const r = await mcp.chamar("plataforma_configurar_assistente", { organization_id: ORG, papeis: ["manager", "admin"] });
    expect(r.erro, r.texto).toBe(false);
    expect(r.dados.desfecho).toBe("ja_estava");
    expect(escritasEm(c, "mia_assistente_config")).toHaveLength(1);
    expect(configurados()).toHaveLength(1);
    await mcp.fechar();
  });

  it("só o \"Me mostra como\" muda: atualizou e audita, sem escrever na configuração", async () => {
    const c = cenario();
    const mcp = await clienteMcp(criarServidorDePlataforma as never, OPERACOES);

    const r = await mcp.chamar("plataforma_configurar_assistente", { organization_id: ORG, me_mostra_como: false });
    expect(r.erro, r.texto).toBe(false);
    expect(r.dados.desfecho).toBe("atualizou");
    expect(r.dados.me_mostra_como).toEqual({ antes: true, depois: false });
    expect(escritasEm(c, "mia_assistente_config")).toEqual([]);
    expect(c.banco.tabela("mia_assistente_config")).toEqual([]);
    expect(configurados()).toHaveLength(1);
    expect(configurados()[0]!.metadata).toMatchObject({ me_mostra_como: false });
    await mcp.fechar();
  });

  it("empresa sem linha, pedido igual ao padrão: ja_estava, nenhuma linha criada, nenhuma auditoria", async () => {
    const c = cenario();
    const mcp = await clienteMcp(criarServidorDePlataforma as never, OPERACOES);

    const r = await mcp.chamar("plataforma_configurar_assistente", { organization_id: ORG, ligado: true });
    expect(r.erro, r.texto).toBe(false);
    expect(r.dados.desfecho).toBe("ja_estava");
    expect(c.banco.tabela("mia_assistente_config")).toEqual([]);
    expect(escritasEm(c, "mia_assistente_config")).toEqual([]);
    expect(configurados()).toEqual([]);
    await mcp.fechar();
  });

  it("mudou um campo: grava, audita e responde atualizou, com o resto como estava", async () => {
    const c = cenario();
    comLinhaGravada(c);
    const mcp = await clienteMcp(criarServidorDePlataforma as never, OPERACOES);

    const r = await mcp.chamar("plataforma_configurar_assistente", { organization_id: ORG, perguntas_por_pessoa_por_dia: 30 });
    expect(r.erro, r.texto).toBe(false);
    expect(r.dados.desfecho).toBe("atualizou");
    expect(r.dados.antes).toMatchObject({ papeis: ["admin", "manager"], perguntas_por_pessoa_por_dia: 20 });
    expect(r.dados.configuracao).toEqual({
      ligado: true,
      papeis: ["admin", "manager"],
      perguntas_por_pessoa_por_dia: 30,
      resumo_da_manha_padrao: false,
      tipos_de_proposta: null,
      pode_pedir: true,
    });
    expect(escritasEm(c, "mia_assistente_config")).toHaveLength(1);
    const linha = c.banco.tabela("mia_assistente_config");
    expect(linha).toHaveLength(1);
    expect(linha[0]).toMatchObject({ papeis: ["admin", "manager"], perguntas_por_pessoa_por_dia: 30 });
    expect(linha[0]!.updated_at).not.toBe(GRAVADA_EM);
    expect(configurados()).toHaveLength(1);
    await mcp.fechar();
  });
});

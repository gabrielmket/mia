/**
 * FORK MIA (M7, MIA-768) — `plataforma_configurar_trilhas` grava só a partir do
 * que está gravado de verdade e só quando muda, recusa antes de gravar e diz o
 * desfecho. De passagem, o "Me mostra como" (`definirMeMostraComo`, que
 * `plataforma_configurar_assistente` chama) lê do mesmo jeito e não regrava o igual.
 *
 * Pelo servidor inteiro (protocolo, guarda da operação, handler), contra o
 * banco em memória. A leitura que falha é um envoltório do cliente do cenário,
 * só em `mia_assistente_trilhas_config`, aqui no teste. Dado fictício.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Linha } from "@/tests/helpers/banco-em-memoria";
import { AUTOR, cenarioDaImplantacao, clienteMcp, ORG, TODAS_AS_OPERACOES } from "@/tests/helpers/implantacao-em-memoria";

const estado = vi.hoisted(() => ({ cliente: null as unknown, auditorias: [] as Array<{ action: string; metadata?: unknown }> }));

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => estado.cliente }));
vi.mock("@/lib/audit", () => ({
  audit: vi.fn(async (a: { action: string; metadata?: unknown }) => {
    estado.auditorias.push(a);
  }),
  auditForOrganizations: vi.fn(async () => undefined),
  isServiceRoleConfigured: () => true,
  hashEmail: (e: string) => e,
}));

const { criarServidorDePlataforma } = await import("@/lib/mcp-plataforma/servidor");

const OPERACOES = [...TODAS_AS_OPERACOES];
const ANA = "0b000000-0000-4000-8000-0000000000a1";
const CONFIG = "mia_assistente_trilhas_config";

function cenario(opcoes: { config?: Linha; leituraFalha?: boolean } = {}) {
  const c = cenarioDaImplantacao();
  c.banco.tabela("organizations")[0]!.display_name = "Academia Alfa";
  c.usuarios.set(ANA, { email: "ana@academia-alfa.example", nome: "Ana Exemplo" });
  c.banco.tabela("user_organizations").push({ organization_id: ORG, user_id: ANA, role: "manager", revoked_at: null, accepted_at: "2026-01-01T00:00:00Z" });
  if (opcoes.config) c.banco.tabela(CONFIG).push({ organization_id: ORG, ...opcoes.config });
  const original = c.cliente.from;
  estado.cliente = opcoes.leituraFalha
    ? {
        ...c.cliente,
        // Na leitura, `tempo esgotado`; a escrita segue para o banco e fica em `escritas`.
        from: (nome: string) => {
          const q = original(nome);
          if (nome !== CONFIG) return q;
          const falha = { data: null, error: { message: "tempo esgotado" } };
          const leitura: Record<string, unknown> = {
            eq: () => leitura,
            maybeSingle: async () => falha,
            single: async () => falha,
            then: (ok: (v: typeof falha) => unknown) => Promise.resolve(ok(falha)),
          };
          return { ...q, select: () => leitura };
        },
      }
    : c.cliente;
  return c;
}

const escritasEm = (c: ReturnType<typeof cenario>, tabela: string) => c.banco.escritas.filter((e) => e.tabela === tabela);
const auditoriasDe = (action: string) => estado.auditorias.filter((a) => a.action === action);

beforeEach(() => {
  estado.cliente = null;
  estado.auditorias = [];
});

describe("plataforma_configurar_trilhas: a leitura que falha não grava o padrão por cima", () => {
  it("recusa, a linha continua igual, sem escrita e sem auditoria", async () => {
    const gravada = { desligadas: ["broadcast", "relatorio"], recomendada: null, me_mostra_como: false };
    const c = cenario({ config: gravada, leituraFalha: true });
    const mcp = await clienteMcp(criarServidorDePlataforma as never, OPERACOES);
    const r = await mcp.chamar("plataforma_configurar_trilhas", { organization_id: ORG, desligar: ["funil"] });
    expect(r.erro).toBe(true);
    expect(r.texto).toContain("não consegui ler a configuração das trilhas");
    expect(r.texto).toContain("Nada foi gravado");
    expect(c.banco.tabela(CONFIG)).toEqual([{ organization_id: ORG, ...gravada }]);
    expect(escritasEm(c, CONFIG)).toEqual([]);
    expect(auditoriasDe("assistente.trilhas_configuradas")).toEqual([]);
    await mcp.fechar();
  });
});

describe("plataforma_configurar_trilhas: a recusa vem antes de gravar", () => {
  it("um e-mail fora da equipe recusa e a configuração não muda", async () => {
    const c = cenario();
    const mcp = await clienteMcp(criarServidorDePlataforma as never, OPERACOES);
    const r = await mcp.chamar("plataforma_configurar_trilhas", {
      organization_id: ORG,
      desligar: ["broadcast"],
      recomecar_progresso: "ninguem@academia-alfa.example",
    });
    expect(r.erro).toBe(true);
    expect(r.texto).toContain("Ninguém da equipe");
    expect(c.banco.tabela(CONFIG)).toEqual([]);
    expect(escritasEm(c, CONFIG)).toEqual([]);
    expect(auditoriasDe("assistente.trilhas_configuradas")).toEqual([]);
    await mcp.fechar();
  });
});

describe("plataforma_configurar_trilhas: repetir o igual responde ja_estava", () => {
  it("a mesma chamada de novo não escreve nem audita", async () => {
    const c = cenario();
    const mcp = await clienteMcp(criarServidorDePlataforma as never, OPERACOES);
    const primeira = await mcp.chamar("plataforma_configurar_trilhas", { organization_id: ORG, desligar: ["broadcast"] });
    expect(primeira.erro, primeira.texto).toBe(false);
    expect(primeira.dados).toMatchObject({ desfecho: "atualizou", configuracao: { desligadas: ["broadcast"] } });
    expect(escritasEm(c, CONFIG)).toHaveLength(1);
    expect(auditoriasDe("assistente.trilhas_configuradas")).toHaveLength(1);
    const updatedAt = c.banco.tabela(CONFIG)[0]!.updated_at;

    const segunda = await mcp.chamar("plataforma_configurar_trilhas", { organization_id: ORG, desligar: ["broadcast"] });
    expect(segunda.erro, segunda.texto).toBe(false);
    expect(segunda.dados).toMatchObject({
      desfecho: "ja_estava",
      configuracao: { desligadas: ["broadcast"] },
      antes: { desligadas: ["broadcast"] },
    });
    expect(escritasEm(c, CONFIG)).toHaveLength(1);
    expect(c.banco.tabela(CONFIG)[0]!.updated_at).toBe(updatedAt);
    expect(auditoriasDe("assistente.trilhas_configuradas")).toHaveLength(1);
    await mcp.fechar();
  });

  it("ligar o que já está ligado e recomendar a que já é a recomendada: ja_estava, sem escrita", async () => {
    const c = cenario({ config: { desligadas: ["broadcast"], recomendada: "numero", me_mostra_como: true } });
    const mcp = await clienteMcp(criarServidorDePlataforma as never, OPERACOES);
    const ligar = await mcp.chamar("plataforma_configurar_trilhas", { organization_id: ORG, ligar: ["funil"] });
    expect(ligar.erro, ligar.texto).toBe(false);
    expect(ligar.dados.desfecho).toBe("ja_estava");
    const recomendada = await mcp.chamar("plataforma_configurar_trilhas", { organization_id: ORG, recomendada: "numero" });
    expect(recomendada.erro, recomendada.texto).toBe(false);
    expect(recomendada.dados.desfecho).toBe("ja_estava");
    expect(escritasEm(c, CONFIG)).toEqual([]);
    expect(auditoriasDe("assistente.trilhas_configuradas")).toEqual([]);
    await mcp.fechar();
  });

  it("só recomeçar: com progresso para apagar, atualizou sem escrever na configuração; sem progresso, ja_estava", async () => {
    const c = cenario();
    c.banco.tabela("mia_assistente_trilhas").push(
      { organization_id: ORG, user_id: ANA, trilha: "funil", situacao: "pausada", passo: 2 },
      { organization_id: ORG, user_id: AUTOR, trilha: "numero", situacao: "pausada", passo: 1 },
    );
    const mcp = await clienteMcp(criarServidorDePlataforma as never, OPERACOES);
    const com = await mcp.chamar("plataforma_configurar_trilhas", { organization_id: ORG, recomecar_progresso: "todas" });
    expect(com.erro, com.texto).toBe(false);
    expect(com.dados).toMatchObject({ desfecho: "atualizou", progresso_recomecado: 2 });
    expect(escritasEm(c, CONFIG)).toEqual([]);
    expect(auditoriasDe("assistente.trilhas_configuradas")).toHaveLength(1);

    const sem = await mcp.chamar("plataforma_configurar_trilhas", { organization_id: ORG, recomecar_progresso: "todas" });
    expect(sem.erro, sem.texto).toBe(false);
    expect(sem.dados).toMatchObject({ desfecho: "ja_estava", progresso_recomecado: 0 });
    expect(escritasEm(c, CONFIG)).toEqual([]);
    expect(auditoriasDe("assistente.trilhas_configuradas")).toHaveLength(1);
    await mcp.fechar();
  });
});

describe('o "Me mostra como" por plataforma_configurar_assistente', () => {
  it("o valor igual ao gravado não escreve na configuração das trilhas", async () => {
    const c = cenario({ config: { desligadas: [], recomendada: null, me_mostra_como: false } });
    const mcp = await clienteMcp(criarServidorDePlataforma as never, OPERACOES);
    const r = await mcp.chamar("plataforma_configurar_assistente", { organization_id: ORG, me_mostra_como: false });
    expect(r.erro, r.texto).toBe(false);
    expect(r.dados.me_mostra_como).toEqual({ antes: false, depois: false });
    expect(escritasEm(c, CONFIG)).toEqual([]);
    await mcp.fechar();
  });

  it("com a leitura das trilhas falhando e me_mostra_como no pedido, recusa e não grava nas trilhas", async () => {
    const gravada = { desligadas: ["broadcast"], recomendada: null, me_mostra_como: false };
    const c = cenario({ config: gravada, leituraFalha: true });
    const mcp = await clienteMcp(criarServidorDePlataforma as never, OPERACOES);
    const r = await mcp.chamar("plataforma_configurar_assistente", { organization_id: ORG, me_mostra_como: true });
    expect(r.erro).toBe(true);
    expect(r.texto).toContain("não consegui ler a configuração das trilhas");
    expect(c.banco.tabela(CONFIG)).toEqual([{ organization_id: ORG, ...gravada }]);
    expect(escritasEm(c, CONFIG)).toEqual([]);
    expect(auditoriasDe("assistente.configurado")).toEqual([]);
    await mcp.fechar();
  });

  it("sem me_mostra_como no pedido, a leitura que falha não atrapalha (cai no padrão, como antes)", async () => {
    const c = cenario({ leituraFalha: true });
    const mcp = await clienteMcp(criarServidorDePlataforma as never, OPERACOES);
    const r = await mcp.chamar("plataforma_configurar_assistente", { organization_id: ORG, perguntas_por_pessoa_por_dia: 30 });
    expect(r.erro, r.texto).toBe(false);
    expect(r.dados.me_mostra_como).toEqual({ antes: true, depois: true });
    expect(escritasEm(c, CONFIG)).toEqual([]);
    await mcp.fechar();
  });
});

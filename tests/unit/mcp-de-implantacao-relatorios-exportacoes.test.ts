/**
 * FORK MIA (MIA-750, R4 da dívida técnica) — `plataforma_ver_relatorios` com
 * `exportacoes: true` lê o registro das exportações do montador, pelo servidor
 * inteiro (tools/list, a guarda da operação, a conferência dos argumentos, o
 * handler e a resposta):
 *
 *   - sem o campo, nada é lido e a chave não aparece (a resposta de antes);
 *   - com o campo, as linhas da empresa, a mais nova primeiro, com o NOME de
 *     quem da equipe baixou, e nunca o id da pessoa;
 *   - a empresa passa por `alvo`, e o erro do banco vira recusa com a frase.
 *
 * A função é a mesma da tela (`listarExportacoes` e `nomesDaEquipe`, como em
 * `app/api/v1/relatorios/exportacoes/route.ts`). O banco é o de memória
 * (`tests/helpers/implantacao-em-memoria.ts`), com o Auth de mentira dele.
 *
 * Nenhum dado de cliente real: "Academia Alfa", "Ana Exemplo" e "Bruno Teste"
 * são fictícios.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { cenarioDaImplantacao, clienteMcp, ORG, OUTRA_ORG } from "@/tests/helpers/implantacao-em-memoria";

const estado = vi.hoisted(() => ({ cliente: null as unknown }));

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => estado.cliente }));
vi.mock("@/lib/audit", () => ({
  audit: vi.fn(async () => undefined),
  auditForOrganizations: vi.fn(async () => undefined),
  isServiceRoleConfigured: () => true,
  hashEmail: (e: string) => e,
}));

const { criarServidorDePlataforma } = await import("@/lib/mcp-plataforma/servidor");

const ANA = "0b000000-0000-4000-8000-0000000000a1";
const BRUNO = "0b000000-0000-4000-8000-0000000000b2";
const SEM_NOME = "0b000000-0000-4000-8000-0000000000c3";
const REGISTRO = "mia_relatorios_exportacoes";

let cenario: ReturnType<typeof cenarioDaImplantacao>;
/** Toda tabela que a ferramenta abriu, na ordem. */
let lidas: string[];

beforeEach(() => {
  cenario = cenarioDaImplantacao();
  const org = (cenario.banco.tabela("organizations") as Array<Record<string, unknown>>).find((o) => o.id === ORG)!;
  org.display_name = "Academia Alfa";
  for (const [id, nome] of [
    [ANA, "Ana Exemplo"],
    [BRUNO, "Bruno Teste"],
    [SEM_NOME, ""],
  ] as const) {
    cenario.usuarios.set(id, { email: `${id}@exemplo.invalid`, nome });
    cenario.banco.tabela("user_organizations").push({
      id: `vinculo-${id}`,
      organization_id: ORG,
      user_id: id,
      role: "manager",
      accepted_at: "2026-01-01T00:00:00Z",
      revoked_at: null,
      created_at: "2026-01-01T00:00:00Z",
    });
  }
  lidas = [];
  const fromReal = cenario.cliente.from.bind(cenario.cliente);
  cenario.cliente.from = ((tabela: string) => {
    lidas.push(tabela);
    return fromReal(tabela);
  }) as typeof cenario.cliente.from;
  estado.cliente = cenario.cliente;
});

function exportacao(id: string, organization_id: string, user_id: string | null, created_at: string, extra: Record<string, unknown> = {}) {
  cenario.banco.tabela(REGISTRO).push({
    id,
    organization_id,
    user_id,
    tipo: "relatorio",
    relatorio_nome: "Matrículas por origem",
    grupo: null,
    linhas: 10,
    created_at,
    ...extra,
  });
}

async function ver(args: Record<string, unknown>, operacoes: string[] = []) {
  const mcp = await clienteMcp(criarServidorDePlataforma as never, operacoes);
  const r = await mcp.chamar("plataforma_ver_relatorios", args);
  await mcp.fechar();
  return r;
}

type Linha = { quando: string; quem: string | null; tipo: string; relatorio: string; grupo: string | null; linhas: number };

describe("plataforma_ver_relatorios: o registro das exportações (MIA-750)", () => {
  it("⭐ sem `exportacoes`: a resposta não tem a chave e o registro não é lido", async () => {
    exportacao("e1", ORG, ANA, "2026-11-10T12:00:00Z");
    for (const args of [{ organization_id: ORG }, { organization_id: ORG, exportacoes: false }]) {
      lidas = [];
      const r = await ver(args);
      expect(r.erro, r.texto).toBe(false);
      expect(r.dados).not.toHaveProperty("exportacoes");
      expect(r.dados.empresa).toBe("Academia Alfa");
      expect(lidas).not.toContain(REGISTRO);
    }
  });

  it("⭐ com `exportacoes: true`: só as da empresa, a mais nova primeiro, com o nome de quem baixou", async () => {
    exportacao("e1", ORG, ANA, "2026-11-10T12:00:00Z", { tipo: "lista", grupo: "Instagram", linhas: 42 });
    exportacao("e3", ORG, ANA, "2026-11-12T09:30:00Z");
    exportacao("e2", ORG, BRUNO, "2026-11-11T15:00:00Z", { relatorio_nome: "Por que perdemos", linhas: 7 });
    exportacao("alheia", OUTRA_ORG, BRUNO, "2026-11-13T08:00:00Z", { relatorio_nome: "De outra empresa" });
    const r = await ver({ organization_id: ORG, exportacoes: true });
    expect(r.erro, r.texto).toBe(false);
    expect((r.dados as { exportacoes: Linha[] }).exportacoes).toEqual([
      { quando: "2026-11-12T09:30:00Z", quem: "Ana Exemplo", tipo: "relatorio", relatorio: "Matrículas por origem", grupo: null, linhas: 10 },
      { quando: "2026-11-11T15:00:00Z", quem: "Bruno Teste", tipo: "relatorio", relatorio: "Por que perdemos", grupo: null, linhas: 7 },
      { quando: "2026-11-10T12:00:00Z", quem: "Ana Exemplo", tipo: "lista", relatorio: "Matrículas por origem", grupo: "Instagram", linhas: 42 },
    ]);
    expect(r.texto).not.toContain("De outra empresa");
  });

  it("⭐ linha sem `user_id` e pessoa sem nome: `quem` é null, e nenhum id de pessoa sai", async () => {
    exportacao("e1", ORG, null, "2026-11-10T12:00:00Z");
    exportacao("e2", ORG, SEM_NOME, "2026-11-11T12:00:00Z");
    exportacao("e3", ORG, ANA, "2026-11-12T12:00:00Z");
    const r = await ver({ organization_id: ORG, exportacoes: true });
    expect(r.erro, r.texto).toBe(false);
    expect((r.dados as { exportacoes: Linha[] }).exportacoes.map((x) => x.quem)).toEqual(["Ana Exemplo", null, null]);
    expect(r.texto).not.toMatch(/user_?id/i);
    for (const id of [ANA, SEM_NOME]) expect(r.texto).not.toContain(id);
  });

  it("registro vazio: `exportacoes: []`", async () => {
    const r = await ver({ organization_id: ORG, exportacoes: true });
    expect(r.erro, r.texto).toBe(false);
    expect(r.dados.exportacoes).toEqual([]);
  });

  it("empresa errada ou inexistente: a recusa de `alvo` ensina, e o registro não é lido", async () => {
    exportacao("alheia", OUTRA_ORG, BRUNO, "2026-11-13T08:00:00Z");
    const inexistente = await ver({ organization_id: OUTRA_ORG, exportacoes: true });
    expect(inexistente.erro).toBe(true);
    expect(inexistente.texto).toContain(`Não existe organização com o id ${OUTRA_ORG}`);
    expect(inexistente.texto).toContain("plataforma_listar_clientes");

    const torta = await ver({ organization_id: "academia-alfa", exportacoes: true });
    expect(torta.erro).toBe(true);
    expect(torta.texto).toContain("organization_id");
    expect(torta.texto).toContain("Exemplo de chamada válida");

    expect(lidas).not.toContain(REGISTRO);
  });

  it("erro do banco na leitura: recusa com a frase de `recusaDoBanco`, e o servidor segue de pé", async () => {
    const fromQueConta = cenario.cliente.from;
    const falha: Record<string, unknown> = {
      then: (ok: (v: unknown) => unknown) => Promise.resolve({ data: null, error: { message: "fora do ar" } }).then(ok),
    };
    for (const m of ["select", "eq", "order", "limit"]) falha[m] = () => falha;
    cenario.cliente.from = ((tabela: string) => (tabela === REGISTRO ? falha : fromQueConta(tabela))) as typeof cenario.cliente.from;

    const mcp = await clienteMcp(criarServidorDePlataforma as never, []);
    const r = await mcp.chamar("plataforma_ver_relatorios", { organization_id: ORG, exportacoes: true });
    expect(r.erro).toBe(true);
    expect(r.texto).toContain("não li o registro das exportações");
    // O mesmo servidor responde a chamada seguinte.
    const depois = await mcp.chamar("plataforma_ver_relatorios", { organization_id: ORG });
    await mcp.fechar();
    expect(depois.erro, depois.texto).toBe(false);
  });

  it("continua leitura (`operacao: null`): um token sem nenhuma operação concedida chama", async () => {
    exportacao("e1", ORG, BRUNO, "2026-11-10T12:00:00Z");
    const r = await ver({ organization_id: ORG, exportacoes: true }, []);
    expect(r.erro, r.texto).toBe(false);
    expect((r.dados as { exportacoes: Linha[] }).exportacoes).toHaveLength(1);
  });
});

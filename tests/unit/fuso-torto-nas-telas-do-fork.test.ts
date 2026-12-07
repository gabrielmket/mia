// @vitest-environment node
/**
 * FORK MIA (MIA-645, P5) · O FUSO TORTO NÃO DERRUBA AS TELAS DO MONTADOR NEM O
 * LINK DO DONO.
 *
 * A MIA-102 levou a régua `fusoUtilizavel` ao motor, ao relatório comercial, à
 * série do Desempenho e à exportação. Três pontos do fork ficaram com
 * `timezone || "America/Sao_Paulo"`, que só recua no VAZIO: com um nome que o
 * `Intl` não conhece (`America/Sao_Pualo`), `Intl.DateTimeFormat` lança
 * `RangeError` e a tela cai em 500. O pior dos três é `lerEmpresaEFunis`
 * (`lib/paineis/calcular.ts`): o fuso dela vai direto ao `Intl` na página
 * pública do dono (`app/painel/[token]/page.tsx`), a que abre sem login.
 *
 * Nenhum escritor antigo validava `organizations.timezone` e a coluna não tem
 * CHECK (`lib/tempo/fusos.ts`), então o nome torto não é hipótese.
 *
 * Dados fictícios (Academia Alfa).
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { calcularPaineis } from "@/lib/paineis/calcular";

const RAIZ = path.resolve(__dirname, "../..");
const ORG = "a1a1a1a1-0000-4000-8000-000000000645";

/** Banco de mentira: a empresa com o fuso pedido, um funil, e o motor que recusa (o painel vira erro, não derruba). */
function bancoDaAcademia(timezone: string | null) {
  const tabelas: Record<string, unknown[]> = {
    organizations: [{ display_name: "Academia Alfa", timezone, currency: "BRL", demonstracao: false }],
    crm_pipelines: [
      { id: "a1a1a1a1-0000-4000-8000-000000000001", name: "Alunos", vocabulary: {}, is_default: true, is_archived: false, position: 1 },
    ],
  };
  const consulta = (nome: string) => {
    const q = {
      select: () => q,
      eq: () => q,
      order: () => q,
      maybeSingle: async () => ({ data: tabelas[nome]?.[0] ?? null, error: null }),
      then: (ok: (r: unknown) => unknown) => Promise.resolve({ data: tabelas[nome] ?? [], error: null }).then(ok),
    };
    return q;
  };
  return {
    from: consulta,
    rpc: async () => ({ data: null, error: { code: "XX000", message: "motor fora (teste)" } }),
  };
}

describe("(a) a empresa que os painéis e o link do dono leem", () => {
  it.each([
    ["America/Sao_Pualo", "America/Sao_Paulo"],
    ["Marte/Olimpo", "America/Sao_Paulo"],
    ["", "America/Sao_Paulo"],
    [null, "America/Sao_Paulo"],
  ])("⭐ fuso %j recua para %s", async (timezone, esperado) => {
    const r = await calcularPaineis(bancoDaAcademia(timezone) as never, {
      organizationId: ORG,
      periodo: "30",
      paineis: ["resultado"],
    });
    expect(r.empresa.fuso).toBe(esperado);
    // O que a página do dono faz com ele não lança mais.
    expect(() => new Intl.DateTimeFormat("pt-BR", { timeZone: r.empresa.fuso }).format(new Date(0))).not.toThrow();
  });

  it("fuso válido de outro lugar continua valendo (controle positivo)", async () => {
    const r = await calcularPaineis(bancoDaAcademia("America/Manaus") as never, {
      organizationId: ORG,
      periodo: "30",
      paineis: ["resultado"],
    });
    expect(r.empresa.fuso).toBe("America/Manaus");
    expect(r.empresa.nome).toBe("Academia Alfa");
  });
});

// ─── (b) A catraca: nenhum fuso com recuo literal nas telas do fork ─────────

// MIA-650: o MCP de plataforma e a implantação também (a meta do mês recuava
// com `org.timezone ?? "America/Sao_Paulo"` e o `Intl` lançava no nome torto).
const PASTAS = ["app/app/relatorios", "app/app/paineis", "app/painel", "lib/paineis", "lib/relatorios", "lib/mcp-plataforma", "lib/implantacao"];

/** `timezone` seguido de `||` ou `??` e de um texto literal: só recua no vazio, não no nome torto. */
const RECUO_LITERAL = /timezone\s*(\|\||\?\?)\s*["'`]/;

function arquivos(pasta: string): string[] {
  const abs = path.join(RAIZ, pasta);
  const saida: string[] = [];
  for (const nome of readdirSync(abs)) {
    const caminho = path.join(abs, nome);
    if (statSync(caminho).isDirectory()) saida.push(...arquivos(path.join(pasta, nome)));
    else if (/\.(ts|tsx)$/.test(nome)) saida.push(path.join(pasta, nome));
  }
  return saida;
}

describe("(b) catraca: as telas do fork usam `fusoUtilizavel`", () => {
  it("as pastas existem e têm arquivo (a catraca não passa no vazio)", () => {
    for (const pasta of PASTAS) expect(arquivos(pasta).length, pasta).toBeGreaterThan(0);
  });

  it("⭐ nenhuma linha tem `timezone || \"...\"` nem `timezone ?? \"...\"`", () => {
    const achados: string[] = [];
    for (const arquivo of PASTAS.flatMap(arquivos)) {
      readFileSync(path.join(RAIZ, arquivo), "utf8")
        .split("\n")
        .forEach((linha, i) => {
          if (RECUO_LITERAL.test(linha)) achados.push(`${arquivo}:${i + 1}: ${linha.trim()}`);
        });
    }
    expect(
      achados,
      `fuso com recuo literal (troque por fusoUtilizavel de lib/tempo/fusos.ts):\n${achados.join("\n")}`,
    ).toEqual([]);
  });

  it("a régua da catraca pega as duas formas e deixa passar a certa", () => {
    expect(RECUO_LITERAL.test(`dataCurta(x, org.timezone || "America/Sao_Paulo")`)).toBe(true);
    expect(RECUO_LITERAL.test(`fuso: o.timezone ?? 'UTC'`)).toBe(true);
    expect(RECUO_LITERAL.test(`fuso: fusoUtilizavel(o.timezone)`)).toBe(false);
  });
});

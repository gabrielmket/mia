/**
 * FORK MIA (MIA-760, dívida técnica M5) — O DESFECHO NA TRILHA DO MCP DE PLATAFORMA.
 *
 * A linha `plataforma.mcp_executado` guardava só os argumentos: a chamada que
 * mudou a empresa e a que achou tudo como estava ficavam iguais. Agora ela leva
 * `resultado`, com a contagem dos `desfecho` da resposta e o `ja_estava` do
 * topo, e NADA além disso (a resposta de uma importação traz nome e telefone).
 *
 * Duas partes:
 *  1. a função `desfechosParaAuditoria`, sem servidor;
 *  2. o servidor, pelo protocolo, no molde do caso "a escrita é auditada com o
 *     token e os argumentos" de `mcp-de-implantacao-ferramentas.test.ts`.
 *
 * Dado fictício da casa: Ana Exemplo e +55 31 900000002.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { cenarioDaImplantacao, clienteMcp, ORG, TODAS_AS_OPERACOES } from "@/tests/helpers/implantacao-em-memoria";

const estado = vi.hoisted(() => ({ cliente: null as unknown }));

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => estado.cliente }));
vi.mock("@/lib/audit", () => ({
  audit: vi.fn(async () => undefined),
  auditForOrganizations: vi.fn(async () => undefined),
  isServiceRoleConfigured: () => true,
  hashEmail: (e: string) => e,
}));
// A consulta à Receita: pelo MCP ela nunca roda.
vi.mock("@/lib/crm-b2b/enrich", () => ({ enrichCompanyFromBrasilApi: vi.fn(async () => undefined) }));

const { desfechosParaAuditoria, TETO_DE_NOS } = await import("@/lib/mcp-plataforma/desfechos-na-auditoria");
const { criarServidorDePlataforma } = await import("@/lib/mcp-plataforma/servidor");
const { audit } = await import("@/lib/audit");

// ---------------------------------------------------------------------------

describe("desfechosParaAuditoria", () => {
  it("o `desfecho` do topo é contado", () => {
    expect(desfechosParaAuditoria({ desfecho: "criou", id: "x" })).toEqual({ desfechos: { criou: 1 } });
  });

  it("a lista de itens é contada por desfecho", () => {
    const resultado = {
      total: 4,
      itens: [{ desfecho: "criou" }, { desfecho: "criou" }, { desfecho: "ja_estava" }, { desfecho: "recusou" }],
    };
    expect(desfechosParaAuditoria(resultado)).toEqual({ desfechos: { criou: 2, ja_estava: 1, recusou: 1 } });
  });

  it("o aninhado (`itens[].apresentacao.desfecho`) é contado", () => {
    const resultado = { itens: [{ apresentacao: { desfecho: "atualizou" } }, { apresentacao: { desfecho: "ja_estava" } }] };
    expect(desfechosParaAuditoria(resultado)).toEqual({ desfechos: { atualizou: 1, ja_estava: 1 } });
  });

  it("desfecho fora do formato não entra (espaço, maiúscula, mais de 40 letras, não-texto)", () => {
    const resultado = {
      itens: [
        { desfecho: "Ana Exemplo" },
        { desfecho: "Criou" },
        { desfecho: "a".repeat(41) },
        { desfecho: "" },
        { desfecho: 3 },
        { desfecho: { criou: true } },
        { desfecho: "criou" },
      ],
    };
    expect(desfechosParaAuditoria(resultado)).toEqual({ desfechos: { criou: 1 } });
  });

  it("o `ja_estava: true` do topo entra; o de baixo, a contagem ou o `false`, não", () => {
    expect(desfechosParaAuditoria({ empresa: "Academia Alfa", ja_estava: true })).toEqual({ ja_estava: true });
    expect(desfechosParaAuditoria({ ja_estava: true, desfecho: "ja_estava" })).toEqual({
      desfechos: { ja_estava: 1 },
      ja_estava: true,
    });
    expect(desfechosParaAuditoria({ ja_estava: false })).toBeNull();
    expect(desfechosParaAuditoria({ ja_estava: 3 })).toBeNull();
    expect(desfechosParaAuditoria({ parte: { ja_estava: true } })).toBeNull();
  });

  it("abaixo da profundidade 4 não conta", () => {
    expect(desfechosParaAuditoria({ a: { b: { c: { d: { desfecho: "criou" } } } } })).toEqual({ desfechos: { criou: 1 } });
    expect(desfechosParaAuditoria({ a: { b: { c: { d: { e: { desfecho: "criou" } } } } } })).toBeNull();
    // A lista também é um degrau.
    expect(desfechosParaAuditoria({ a: [[[{ desfecho: "criou" }]]] })).toEqual({ desfechos: { criou: 1 } });
    expect(desfechosParaAuditoria({ a: [[[[{ desfecho: "criou" }]]]] })).toBeNull();
  });

  it("o teto de nós segura a resposta enorme, contando primeiro o que está perto do topo", () => {
    // 3.000 itens são 6.002 nós (o topo, a lista e cada item): passa do teto.
    const itens = Array.from({ length: 3000 }, () => ({ desfecho: "criou" }));
    const r = desfechosParaAuditoria({ desfecho: "atualizou", itens });
    expect(r?.desfechos?.atualizou).toBe(1);
    expect(r?.desfechos?.criou).toBe(TETO_DE_NOS - 3002);
    // Uma lista maior que o teto nem chega aos itens; o topo já foi contado.
    const enorme = Array.from({ length: TETO_DE_NOS * 2 }, () => ({ desfecho: "criou" }));
    expect(desfechosParaAuditoria({ desfecho: "atualizou", itens: enorme })).toEqual({ desfechos: { atualizou: 1 } });
  });

  it("`null` para resultado sem desfecho, texto, número, `null` e `undefined`", () => {
    expect(desfechosParaAuditoria({ criadas: 2, etiquetas: [{ nome: "Indicação" }] })).toBeNull();
    expect(desfechosParaAuditoria({})).toBeNull();
    expect(desfechosParaAuditoria([])).toBeNull();
    expect(desfechosParaAuditoria("criou")).toBeNull();
    expect(desfechosParaAuditoria(42)).toBeNull();
    expect(desfechosParaAuditoria(null)).toBeNull();
    expect(desfechosParaAuditoria(undefined)).toBeNull();
  });

  it("nenhuma outra chave do resultado aparece, nem com nome, telefone e e-mail ao lado do desfecho", () => {
    const resultado = {
      organizacao: { id: ORG, nome: "Academia Alfa" },
      nome: "Ana Exemplo",
      total: 1,
      criou: 1,
      ja_estava: true,
      itens: [
        { desfecho: "criou", nome: "Ana Exemplo", telefone: "+55 31 900000002", email: "ana@exemplo.invalid", id: "c-1" },
      ],
    };
    const r = desfechosParaAuditoria(resultado);
    expect(r).toEqual({ desfechos: { criou: 1 }, ja_estava: true });
    expect(Object.keys(r!).sort()).toEqual(["desfechos", "ja_estava"]);
    expect(JSON.stringify(r)).not.toMatch(/Ana|Exemplo|900000002|exemplo\.invalid|Academia|c-1|0a000000/);
  });

  it('"__proto__" no desfecho vira contagem comum, sem mexer no protótipo', () => {
    const r = desfechosParaAuditoria({ itens: [{ desfecho: "__proto__" }] });
    expect(Object.getPrototypeOf(r!.desfechos)).toBe(Object.prototype);
    expect(Object.entries(r!.desfechos!)).toEqual([["__proto__", 1]]);
  });
});

// ---------------------------------------------------------------------------

type LinhaDeAuditoria = { action: string; metadata?: Record<string, unknown> };
const executadas = () =>
  vi
    .mocked(audit)
    .mock.calls.map(([e]) => e as LinhaDeAuditoria)
    .filter((e) => e.action === "plataforma.mcp_executado");

describe("pelo servidor: a linha `plataforma.mcp_executado` leva o desfecho", () => {
  beforeEach(() => {
    estado.cliente = cenarioDaImplantacao().cliente;
    vi.mocked(audit).mockClear();
  });

  it("etiquetas: a primeira chamada grava `criou: 2`; a mesma de novo, `ja_estava: 2`; a leitura não grava linha", async () => {
    const mcp = await clienteMcp(criarServidorDePlataforma as never, TODAS_AS_OPERACOES);
    const etiquetas = [
      { nome: "Indicação", cor: "#0091ff" },
      { nome: "Retorno", cor: "#12a454" },
    ];

    const primeira = await mcp.chamar("plataforma_garantir_etiquetas", { organization_id: ORG, etiquetas });
    expect(primeira.erro, primeira.texto).toBe(false);
    const segunda = await mcp.chamar("plataforma_garantir_etiquetas", { organization_id: ORG, etiquetas });
    expect(segunda.erro, segunda.texto).toBe(false);

    const [linha1, linha2] = executadas();
    expect(executadas()).toHaveLength(2);
    // O resto da linha não muda: argumentos e duração continuam lá.
    expect(linha1!.metadata).toMatchObject({
      ferramenta: "plataforma_garantir_etiquetas",
      operacao: "implantar_configuracao",
      argumentos: { organization_id: ORG, etiquetas },
      duracao_ms: expect.any(Number),
      resultado: { desfechos: { criou: 2 } },
    });
    expect(linha1!.metadata!.resultado).toEqual({ desfechos: { criou: 2 } });
    // A escrita sem efeito continua auditada, e agora diz que não mudou nada.
    expect(linha2!.metadata!.resultado).toEqual({ desfechos: { ja_estava: 2 } });

    await mcp.chamar("plataforma_ver_implantacao", { organization_id: ORG });
    expect(executadas()).toHaveLength(2);
    await mcp.fechar();
  });

  it("importação: `resultado` só com contagens, e nem o nome nem o telefone em lugar nenhum da linha", async () => {
    const mcp = await clienteMcp(criarServidorDePlataforma as never, [...TODAS_AS_OPERACOES, "importar_base"]);
    const r = await mcp.chamar("plataforma_importar_contatos", {
      organization_id: ORG,
      origem: "planilha",
      contatos: [{ nome: "Ana Exemplo", telefone: "+55 31 900000002" }],
    });
    expect(r.erro, r.texto).toBe(false);
    expect(r.dados).toMatchObject({ total: 1, criou: 1 });

    const linhas = executadas();
    expect(linhas).toHaveLength(1);
    expect(linhas[0]!.metadata).toMatchObject({
      ferramenta: "plataforma_importar_contatos",
      argumentos: { organization_id: ORG, origem: "planilha", contatos: { itens: 1 } },
      resultado: { desfechos: { criou: 1 } },
    });
    expect(linhas[0]!.metadata!.resultado).toEqual({ desfechos: { criou: 1 } });
    expect(JSON.stringify(linhas[0])).not.toMatch(/Ana|Exemplo|900000002|90000-0002/);
    await mcp.fechar();
  });
});

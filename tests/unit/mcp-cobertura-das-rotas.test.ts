// @vitest-environment node
/**
 * FORK MIA (MIA-463, dívida 19) · TODA ROTA DE ESCRITA TEM LUGAR DIANTE DO MCP DE PLATAFORMA.
 *
 * Lista todo `app/api/v1/**\/route.ts` que exporta POST, PATCH, PUT ou DELETE e
 * confere contra `lib/mcp-plataforma/cobertura-das-rotas.ts`: prefixo de
 * infraestrutura, classe declarada ou a lista congelada `AINDA_SEM_CLASSE`.
 * Rota nova sem classe reprova, com a mensagem dizendo onde classificar.
 *
 * Banco nenhum: lê arquivo e a lista de ferramentas.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it, vi } from "vitest";

import { arquivosDeCodigo, caminhoRelativo } from "./helpers/varrer-codigo";

vi.mock("@/lib/audit", () => ({
  audit: vi.fn(async () => undefined),
  auditForOrganizations: vi.fn(async () => undefined),
  isServiceRoleConfigured: () => true,
  hashEmail: (e: string) => e,
}));

const { FERRAMENTA_POR_NOME } = await import("@/lib/mcp-plataforma/ferramentas");
const { AINDA_SEM_CLASSE, CLASSE_DA_ROTA, julgarCoberturaDasRotas } =
  await import("@/lib/mcp-plataforma/cobertura-das-rotas");

/**
 * A CATRACA (dívida 29, MIA-601). As rotas de `AINDA_SEM_CLASSE` no dia em que o
 * total saiu dos testes (04/12/2026, `main` 5b165f5a5c), uma por linha. Esta
 * lista NUNCA MAIS É EDITADA: toda rota de `AINDA_SEM_CLASSE` tem de estar aqui,
 * então rota nova não tem caminho para entrar lá. Classificar uma rota é só
 * tirar a linha dela de `AINDA_SEM_CLASSE` e pôr a classe em `CLASSE_DA_ROTA`,
 * sem número para baixar. Até a .125 isto era um teto (161), e todo PR que
 * classificava rota mexia na mesma linha.
 */
const CONGELADAS_NA_ORIGEM: ReadonlySet<string> = new Set([
  "admin/ai-saldo",
  "admin/ai-saldo/[id]",
  "admin/cadastro-incorporado",
  "admin/cadastro-incorporado/numeros",
  "admin/cobranca/comissao",
  "admin/cobranca/nota-fiscal",
  "admin/cobranca/regua",
  "admin/fila-morta",
  "admin/impersonate/end",
  "admin/numero-de-avisos",
  "admin/numero-de-avisos/origem",
  "admin/platform-admins",
  "admin/repasses/extratos",
  "admin/tenants/[id]/agencia",
  "admin/tenants/[id]/impersonate",
  "admin/tenants/[id]/reactivate",
  "admin/tenants/[id]/suspend",
  "agencia/clientes",
  "agencia/clientes/[id]/abrir",
  "agencia/sessao/encerrar",
  "agenda/agendamentos",
  "agenda/agendamentos/[id]/google/meet/deliver",
  "agenda/agendamentos/[id]/google/meet/resend",
  "agenda/agendamentos/[id]/google/meet/retry",
  "agenda/agendamentos/[id]/google/resolver",
  "agenda/agendamentos/[id]/google/retry",
  "agenda/agendamentos/[id]/microsoft/resolver",
  "agenda/aviso",
  "agenda/aviso/teste",
  "agenda/configuracao",
  "agenda/enderecos",
  "agenda/excecoes",
  "agenda/google/calendarios",
  "agenda/google/calendarios/atualizar",
  "agenda/google/desconectar",
  "agenda/lista-de-espera",
  "agenda/lista-de-espera/[id]",
  "agenda/microsoft/calendarios",
  "agenda/microsoft/calendarios/atualizar",
  "agenda/microsoft/desconectar",
  "agenda/microsoft/notificacoes",
  "agenda/servicos",
  "agenda/servicos/atualizar",
  "agenda/tipos",
  "agenda/tipos/reativar",
  "ai/agents/[id]/proposals/[pid]/apply",
  "ai/agents/[id]/reconcile",
  "ai/agents/[id]/versions/[vid]/test",
  "ai/followup-flows/[id]/rollback",
  "ai/knowledge/busca",
  "ai/knowledge/provedor",
  "ai/pacing/teto-de-respostas",
  "ai/skills/[name]/install",
  "ai/skills/[name]/restore",
  "ai/skills/import",
  "ai/style-adjustments",
  "ai/voz",
  "ai/voz/preview",
  "automation-rules/runs/[runId]/disparar",
  "automation-rules/runs/[runId]/resend",
  "broadcasts/[id]/disparar",
  "broadcasts/midia",
  "cadencias",
  "cadencias/[id]",
  "cadencias/[id]/inscricoes",
  "cadencias/configuracao",
  "campaign-suppressions/[id]",
  "campaigns/[id]/[acao]",
  "carteira/compras",
  "carteira/compras/[id]/conferir",
  "channel-sessions/[id]/ai-access",
  "channel-sessions/[id]/groups",
  "channel-sessions/[id]/historico",
  "channel-sessions/[id]/negocio-da-conversa",
  "channels/graph-partner/templates",
  "channels/partner/templates",
  "channels/templates/[id]",
  "cobranca/assinatura/sincronizar",
  "cobranca/pagamento-inicial/conferir",
  "cobranca/pagamento-inicial/cupom",
  "cobranca/pagamento-inicial/plano",
  "contacts/import/agenda",
  "contacts/merge",
  "email-marketing/campanhas",
  "email-marketing/campanhas/[id]",
  "email-marketing/campanhas/[id]/acoes",
  "email-marketing/campanhas/[id]/conferencia",
  "email-marketing/campanhas/[id]/confirmar",
  "email-marketing/campanhas/[id]/controle",
  "email-marketing/campanhas/[id]/teste",
  "email-marketing/configuracao",
  "email-marketing/consentimentos/importar",
  "email-marketing/dominio",
  "email-marketing/imagens",
  "email-marketing/publico",
  "email-marketing/remetentes",
  "email-marketing/remetentes/[id]",
  "email-marketing/segmentos",
  "email-marketing/segmentos/[id]",
  "email-marketing/supressao",
  "email-marketing/supressao/importar",
  "email-marketing/textos",
  "empresas/mesclar",
  "extensions/[id]/configuration",
  "extensions/[id]/consentimento",
  "extensions/[id]/remove",
  "extensions/[id]/revert",
  "extensions/[id]/switch",
  "extensions/catalogs",
  "extensions/install",
  "extensions/operations/[id]/cancel",
  "external-db/connections/[id]/recipes/preview",
  "financeiro/comandas",
  "financeiro/comandas/[id]",
  "financeiro/comandas/[id]/estornar",
  "financeiro/comandas/[id]/finalizar",
  "financeiro/comandas/[id]/itens",
  "financeiro/comandas/[id]/itens/[itemId]",
  "financeiro/comandas/faturar-lote",
  "financeiro/fidelidade",
  "financeiro/lancamentos",
  "financeiro/lancamentos/[id]",
  "honorarios/contratos",
  "honorarios/contratos/[id]/parcelas",
  "honorarios/parcelas/[id]/pagar",
  "leads-da-meta",
  "leads-da-meta/formularios",
  "leads/bulk",
  "lgpd/anonymize",
  "lgpd/requests/[id]/approve",
  "lgpd/requests/[id]/art12",
  "marca/logo",
  "mensagens-agendadas",
  "mensagens-agendadas/[id]",
  "metrics/atrito",
  "modulos/instalar",
  "phone-numbers",
  "phone-numbers/[id]",
  "products/[id]/ai-presentation/audio",
  "products/feed",
  "relatorios/exportar",
  "relatorios/lista",
  "relatorios/valores",
  "settings/campanhas",
  "settings/catalogo",
  "settings/links-de-contato",
  "settings/proposals",
  "settings/prospeccao",
  "settings/sons",
  "system/agent",
  "system/relogio/tick",
  "system/update",
  "tabelas-de-valores",
  "tabelas-de-valores/[id]/importar",
  "team/[user_id]",
  "team/[user_id]/reactivate",
  "team/[user_id]/revoke",
  "team/[user_id]/role",
  "team/invites/[id]/revoke",
  "tenants/provision",
  "voice/opt-in",
]);

const ESCRITA =
  /export\s+(?:async\s+)?(?:function|const|let)\s+(?:POST|PATCH|PUT|DELETE)\b|export\s*\{[^}]*\b(?:POST|PATCH|PUT|DELETE)\b[^}]*\}/;

function rotasDeEscrita(): string[] {
  return arquivosDeCodigo(["app/api/v1"])
    .filter((a) => path.basename(a) === "route.ts")
    .filter((a) => ESCRITA.test(readFileSync(a, "utf8")))
    .map((a) =>
      caminhoRelativo(a)
        .replace(/^app\/api\/v1\//, "")
        .replace(/\/route\.ts$/, ""),
    )
    .sort();
}

const ROTAS = rotasDeEscrita();

describe("a varredura acha as rotas de escrita", () => {
  it("controle positivo: centenas de rotas, entre elas as conhecidas", () => {
    expect(ROTAS.length).toBeGreaterThan(500);
    // POST, PATCH e uma rota com colchetes, para provar o formato da chave.
    for (const r of ["messages", "ai/budget", "settings/api-tokens/[id]/revoke"])
      expect(ROTAS).toContain(r);
  });

  it("rota que só tem GET fica de fora", () => {
    expect(ROTAS).not.toContain("health");
  });
});

describe("a árvore de hoje está coberta", () => {
  it("nenhum problema", () => {
    expect(julgarCoberturaDasRotas({ rotas: ROTAS, ferramentas: FERRAMENTA_POR_NOME })).toEqual([]);
  });

  it("a catraca: AINDA_SEM_CLASSE só tem rota da lista de origem", () => {
    const novas = AINDA_SEM_CLASSE.filter((r) => !CONGELADAS_NA_ORIGEM.has(r)).map(
      (r) => `${r} entrou em AINDA_SEM_CLASSE: rota nova ganha classe em CLASSE_DA_ROTA, não entra na lista.`,
    );
    expect(novas).toEqual([]);
  });

  it("toda ferramenta apontada no mapa existe", () => {
    for (const c of Object.values(CLASSE_DA_ROTA)) {
      if (c.classe === "ferramenta")
        for (const n of c.ferramentas) expect(FERRAMENTA_POR_NOME.has(n), n).toBe(true);
    }
  });
});

describe("o juiz com uma árvore inventada", () => {
  const ferramentas = new Set(["plataforma_criar_coisa"]);
  const prefixos = [{ prefixo: "cron", motivo: "agendador" }];
  const base = { ferramentas, prefixos, semClasse: ["velha"] };
  const rotas = ["cron/limpar", "velha", "coisas"];

  it("rota nova sem classe reprova, dizendo onde classificar", () => {
    const problemas = julgarCoberturaDasRotas({ ...base, rotas, classes: {} });
    expect(problemas).toHaveLength(1);
    expect(problemas[0]).toContain("/api/v1/coisas");
    expect(problemas[0]).toContain("CLASSE_DA_ROTA");
    expect(problemas[0]).toContain("lib/mcp-plataforma/cobertura-das-rotas.ts");
  });

  it("'ferramenta' com nome inexistente reprova", () => {
    const problemas = julgarCoberturaDasRotas({
      ...base,
      rotas,
      classes: { coisas: { classe: "ferramenta", ferramentas: ["plataforma_criar_coiza"] } },
    });
    expect(problemas).toHaveLength(1);
    expect(problemas[0]).toContain("plataforma_criar_coiza");
    expect(problemas[0]).toContain("FERRAMENTA_POR_NOME");
  });

  it("cada classe válida passa", () => {
    for (const classe of [
      { classe: "ferramenta", ferramentas: ["plataforma_criar_coisa"] },
      { classe: "fica_na_tela", motivo: "ato de pessoa com MFA" },
      { classe: "credencial" },
      { classe: "dia_a_dia" },
      { classe: "pendente", tarefa: "MIA-999" },
    ] as const) {
      expect(
        julgarCoberturaDasRotas({ ...base, rotas, classes: { coisas: classe } }),
        classe.classe,
      ).toEqual([]);
    }
  });

  it("'fica_na_tela' sem motivo e 'pendente' sem tarefa reprovam", () => {
    expect(
      julgarCoberturaDasRotas({
        ...base,
        rotas,
        classes: { coisas: { classe: "fica_na_tela", motivo: " " } },
      }),
    ).toHaveLength(1);
    expect(
      julgarCoberturaDasRotas({
        ...base,
        rotas,
        classes: { coisas: { classe: "pendente", tarefa: "depois" } },
      }),
    ).toHaveLength(1);
  });

  it("a catraca cobra a limpeza: rota congelada que ganhou classe ou sumiu sai da lista", () => {
    const classes = {
      coisas: { classe: "dia_a_dia" } as const,
      velha: { classe: "credencial" } as const,
    };
    expect(julgarCoberturaDasRotas({ ...base, rotas, classes }).join("\n")).toContain(
      "tire de AINDA_SEM_CLASSE",
    );
    expect(
      julgarCoberturaDasRotas({
        ...base,
        rotas: ["cron/limpar", "coisas"],
        classes: { coisas: classes.coisas },
      }).join("\n"),
    ).toContain('AINDA_SEM_CLASSE tem "velha"');
  });

  it("classe de rota que não existe e prefixo que não casa com nada reprovam", () => {
    const problemas = julgarCoberturaDasRotas({
      ...base,
      prefixos: [...prefixos, { prefixo: "webhooks", motivo: "provedor" }],
      rotas,
      classes: { coisas: { classe: "dia_a_dia" }, sumiu: { classe: "credencial" } },
    });
    expect(problemas.join("\n")).toContain('CLASSE_DA_ROTA tem "sumiu"');
    expect(problemas.join("\n")).toContain('"webhooks" não casa');
  });

  it("o prefixo casa por segmento", () => {
    const problemas = julgarCoberturaDasRotas({
      ...base,
      rotas: [...rotas, "cronograma"],
      classes: { coisas: { classe: "dia_a_dia" } },
    });
    expect(problemas.join("\n")).toContain("/api/v1/cronograma");
  });
});

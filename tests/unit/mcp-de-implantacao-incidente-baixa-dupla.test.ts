/**
 * FORK MIA (MIA-785, M9) — A BAIXA DUPLA DE INCIDENTE NÃO AUDITA DUAS VEZES.
 *
 * `plataforma_resolver_incidente` lê, confere `resolved` e grava com
 * `.neq("status", "resolved")`. Se outra baixa (a tela ou outro agente) chega
 * entre a leitura e a gravação, o `update` não muda nada: a ferramenta responde
 * `ja_estava` com a nota que ficou gravada, sem auditar `incident.resolved` e
 * sem inserir no `event_log`. O caminho normal continua `resolveu`, com uma
 * auditoria e um evento.
 *
 * Dados fictícios.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { AUTOR, cenarioDaImplantacao, clienteMcp, TODAS_AS_OPERACOES } from "@/tests/helpers/implantacao-em-memoria";
import type { Linha } from "@/tests/helpers/banco-em-memoria";

const estado = vi.hoisted(() => ({ cliente: null as unknown }));

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => estado.cliente }));
vi.mock("@/lib/audit", () => ({
  audit: vi.fn(async () => undefined),
  auditForOrganizations: vi.fn(async () => undefined),
  isServiceRoleConfigured: () => true,
  hashEmail: (e: string) => e,
}));

const { criarServidorDePlataforma } = await import("@/lib/mcp-plataforma/servidor");
const { audit } = await import("@/lib/audit");

const INCIDENTE = "0f000000-0000-4000-8000-0000000000d1";
const NOTA = "O backup voltou a rodar depois da troca da credencial.";
const NOTA_DA_OUTRA = "Resolvido pela tela, antes do agente, de exemplo.";
const RESOLVIDO_PELA_OUTRA = "2026-12-01T12:00:00Z";
const OUTRO_ADMIN = "0b000000-0000-4000-8000-0000000000d2";

/**
 * O cenário com um incidente aberto da instalação. Com `outraBaixaChegaAntes`, o
 * cliente é envolvido para que, na hora do `update` de `incidents`, a linha já
 * esteja `resolved` com outra nota: a outra baixa chegou entre a leitura e a
 * gravação da ferramenta.
 */
async function preparar({ outraBaixaChegaAntes }: { outraBaixaChegaAntes: boolean }) {
  const cenario = cenarioDaImplantacao();
  const tabela = (nome: string) => cenario.banco.tabela(nome) as Linha[];
  tabela("incidents").push({
    id: INCIDENTE,
    organization_id: null,
    type: "backup_atrasado",
    severity: "critical",
    status: "open",
    payload: { detalhe: "fictício" },
    acknowledged_at: null,
    acknowledged_by: null,
    resolved_at: null,
    resolved_by: null,
    resolution_note: null,
    created_at: "2026-12-01T10:00:00Z",
  });

  const original = cenario.cliente;
  estado.cliente = !outraBaixaChegaAntes
    ? original
    : {
        ...original,
        from: (nome: string) => {
          const q = original.from(nome) as Record<string, unknown> & { update: (p: Linha) => unknown };
          if (nome !== "incidents") return q;
          const update = q.update;
          q.update = (p: Linha) => {
            const linha = tabela("incidents").find((l) => l.id === INCIDENTE)!;
            Object.assign(linha, {
              status: "resolved",
              resolved_at: RESOLVIDO_PELA_OUTRA,
              resolved_by: OUTRO_ADMIN,
              resolution_note: NOTA_DA_OUTRA,
            });
            return update(p);
          };
          return q;
        },
      };

  const mcp = await clienteMcp(criarServidorDePlataforma as never, TODAS_AS_OPERACOES);
  return { mcp, tabela };
}

const auditadas = (acao: string) => vi.mocked(audit).mock.calls.map(([e]) => e).filter((e) => e.action === acao);
const eventos = (tabela: (n: string) => Linha[]) =>
  tabela("event_log").filter((e) => e.entity_id === INCIDENTE && e.event_type === "incident.resolved");

beforeEach(() => {
  vi.mocked(audit).mockClear();
});

describe("plataforma_resolver_incidente com outra baixa no meio", () => {
  it("a outra baixa chega entre a leitura e a gravação: ja_estava com a nota gravada, sem auditar e sem evento", async () => {
    const c = await preparar({ outraBaixaChegaAntes: true });
    const r = await c.mcp.chamar("plataforma_resolver_incidente", { incidente_id: INCIDENTE, organization_id: null, nota: NOTA });

    expect(r.erro, r.texto).toBe(false);
    expect(r.dados).toEqual({
      incidente_id: INCIDENTE,
      desfecho: "ja_estava",
      situacao: "resolved",
      resolvido_em: RESOLVIDO_PELA_OUTRA,
      nota: NOTA_DA_OUTRA,
    });
    // A nota que ficou é a da outra baixa: esta chamada não gravou por cima.
    expect(c.tabela("incidents").find((l) => l.id === INCIDENTE)).toMatchObject({
      status: "resolved",
      resolved_by: OUTRO_ADMIN,
      resolution_note: NOTA_DA_OUTRA,
    });
    expect(auditadas("incident.resolved")).toHaveLength(0);
    // O evento sai em segundo plano no caminho normal: dá a ele a chance de chegar antes de conferir que não veio.
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(eventos(c.tabela)).toHaveLength(0);
    await c.mcp.fechar();
  });

  it("sem outra baixa: resolveu, audita uma vez e insere um evento", async () => {
    const c = await preparar({ outraBaixaChegaAntes: false });
    const r = await c.mcp.chamar("plataforma_resolver_incidente", { incidente_id: INCIDENTE, organization_id: null, nota: NOTA });

    expect(r.erro, r.texto).toBe(false);
    expect(r.dados).toMatchObject({ incidente_id: INCIDENTE, desfecho: "resolveu", situacao: "resolved", nota: NOTA });
    expect(c.tabela("incidents").find((l) => l.id === INCIDENTE)).toMatchObject({
      status: "resolved",
      resolved_by: AUTOR,
      resolution_note: NOTA,
    });
    expect(auditadas("incident.resolved")).toHaveLength(1);
    await vi.waitFor(() => expect(eventos(c.tabela)).toHaveLength(1));
    await c.mcp.fechar();
  });
});

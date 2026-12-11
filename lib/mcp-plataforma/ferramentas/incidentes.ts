/**
 * FORK MIA (MIA-546) · OS INCIDENTES DA INSTALAÇÃO NO MCP DE PLATAFORMA
 * (Admin › Incidentes, `incidents`).
 *
 *   leitura   `incidentes_abertos` em `plataforma_ver_saude` (`lerIncidentesAbertos`)
 *   escrita   `plataforma_resolver_incidente`, a baixa com a nota, operação
 *             própria `resolver_incidentes`
 *
 * A escrita é a de `POST /api/v1/admin/incidents/[id]/resolve`: a mesma régua da
 * nota (10 a 1000 caracteres), as mesmas colunas (`status`, `resolved_at`,
 * `resolved_by`, `resolution_note`), a mesma auditoria (`incident.resolved`) e o
 * mesmo evento de domínio no `event_log`. Duas diferenças, porque o MCP chega sem
 * a tela na frente:
 *
 *   - a empresa do incidente vem no pedido e filtra a busca (`organization_id`,
 *     `null` para o incidente da instalação, como o do backup): um id copiado da
 *     linha errada não dá baixa no incidente de outra empresa;
 *   - repetir a baixa responde `ja_estava` com a nota que ficou, em vez do 409 da
 *     rota, e não grava de novo.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { audit } from "@/lib/audit";
import { organizacaoDaImplantacao } from "@/lib/implantacao/base";

import { recusar } from "../recusa";
import type { FerramentaDePlataforma } from "../tipos";

const OPERACAO = "resolver_incidentes";

/** Quantos incidentes abertos a saúde mostra, dos mais novos. */
export const TETO_DE_INCIDENTES_NA_SAUDE = 50;

export interface IncidenteAberto {
  id: string;
  organization_id: string | null;
  tipo: string;
  gravidade: string;
  situacao: string;
  aberto_em: string;
}

/**
 * Os incidentes que ainda não tiveram baixa (abertos e reconhecidos), dos mais
 * novos. Sem o `payload`: ele pode carregar detalhe do problema, e a lista
 * completa está na tela. `null` = a leitura falhou (não é "nenhum incidente").
 */
export async function lerIncidentesAbertos(admin: SupabaseClient): Promise<IncidenteAberto[] | null> {
  try {
    const { data, error } = await admin
      .from("incidents")
      .select("id, organization_id, type, severity, status, created_at")
      .neq("status", "resolved")
      .order("created_at", { ascending: false })
      .limit(TETO_DE_INCIDENTES_NA_SAUDE);
    if (error) return null;
    return ((data ?? []) as Array<Record<string, unknown>>).map((i) => ({
      id: String(i.id),
      organization_id: (i.organization_id as string | null) ?? null,
      tipo: String(i.type),
      gravidade: String(i.severity),
      situacao: String(i.status),
      aberto_em: String(i.created_at),
    }));
  } catch {
    return null;
  }
}

export const FERRAMENTAS_DE_INCIDENTES: readonly FerramentaDePlataforma[] = [
  {
    name: "plataforma_resolver_incidente",
    description:
      "Dá BAIXA num incidente de Admin › Incidentes (número caído, backup atrasado, erro de cobrança...): marca como resolvido, com a nota de resolução, quem deu baixa e quando, como o botão \"Resolver\" da tela. " +
      "Os incidentes sem baixa, com o id, a empresa (`organization_id`; null é da própria instalação), o tipo e a gravidade, saem em plataforma_ver_saude (`incidentes_abertos`). " +
      "A empresa vem no pedido e precisa bater com a do incidente. Repetir a baixa responde `ja_estava` com a nota que ficou, sem gravar de novo. " +
      "ANTES DE dar baixa, confira que o problema passou de verdade (a saúde, o número, o backup): a baixa não conserta nada. " +
      "O QUE NÃO FAZ: não conserta o problema, não manda aviso a ninguém, não reabre incidente e não apaga o registro (ele fica na tela, como resolvido).",
    inputSchema: {
      incidente_id: z.string().uuid().describe("O id do incidente, de plataforma_ver_saude (`incidentes_abertos`)."),
      organization_id: z
        .string()
        .uuid()
        .nullable()
        .describe("A empresa do incidente, como veio em `incidentes_abertos`; null para o incidente da própria instalação (como o do backup)."),
      nota: z
        .string()
        .trim()
        .min(10, "a nota de resolução precisa de ao menos 10 caracteres")
        .max(1000)
        .describe("O que foi feito, ou por que deixou de ser problema (10 a 1000 caracteres). Fica no incidente e na auditoria."),
    },
    exemplo: {
      incidente_id: "00000000-0000-4000-8000-000000000201",
      organization_id: null,
      nota: "O backup voltou a rodar depois da troca da credencial do Drive.",
    },
    operacao: OPERACAO,
    handler: async (ctx, args) => {
      const id = String(args.incidente_id);
      const org = typeof args.organization_id === "string" ? args.organization_id : null;
      const nota = String(args.nota).trim();
      // A empresa, quando vem, existe: a recusa ensina a achar o id certo.
      if (org !== null) await organizacaoDaImplantacao(ctx.admin, org);
      // A empresa filtra a busca e a escrita: o id da linha errada não dá baixa no incidente de outra empresa.
      const lerIncidente = async () => {
        let leitura = ctx.admin
          .from("incidents")
          .select("id, status, organization_id, type, severity, resolved_at, resolution_note")
          .eq("id", id);
        leitura = org === null ? leitura.is("organization_id", null) : leitura.eq("organization_id", org);
        const { data, error } = await leitura.maybeSingle();
        if (error) throw new Error(`não consegui ler o incidente: ${error.message}`);
        return data;
      };
      const data = await lerIncidente();
      if (!data) {
        recusar(
          `Não achei o incidente ${id} ${org === null ? "da instalação (organization_id null)" : `da empresa ${org}`}. ` +
            "Os incidentes sem baixa, com a empresa de cada um, saem em plataforma_ver_saude (`incidentes_abertos`).",
        );
      }
      const incidente = data as {
        id: string;
        status: string;
        organization_id: string | null;
        type: string;
        severity: string;
        resolved_at: string | null;
        resolution_note: string | null;
      };
      if (incidente.status === "resolved") {
        return { incidente_id: id, desfecho: "ja_estava", situacao: "resolved", resolvido_em: incidente.resolved_at, nota: incidente.resolution_note };
      }

      const agora = new Date().toISOString();
      let baixa = ctx.admin
        .from("incidents")
        .update({ status: "resolved", resolved_at: agora, resolved_by: ctx.autorUserId, resolution_note: nota, updated_at: agora })
        .eq("id", id)
        .neq("status", "resolved");
      baixa = org === null ? baixa.is("organization_id", null) : baixa.eq("organization_id", org);
      const { data: mudou, error: erroDaBaixa } = await baixa.select("id");
      if (erroDaBaixa) throw new Error(`não consegui dar baixa no incidente: ${erroDaBaixa.message}`);
      // Zero linhas: outra baixa (a tela ou outro agente) chegou entre a leitura e
      // a gravação. Responde o que ficou gravado, como o `ja_estava` de cima, sem
      // auditar nem inserir evento: esta chamada não mudou nada.
      if (!mudou || mudou.length === 0) {
        const atual = (await lerIncidente()) as { status: string; resolved_at: string | null; resolution_note: string | null } | null;
        // Sem a linha resolvida na releitura, a resposta não pode dizer que está:
        // falha, e o agente confere de novo em plataforma_ver_saude.
        if (atual?.status !== "resolved") throw new Error("a baixa não mudou o incidente e ele não aparece resolvido; confira em plataforma_ver_saude");
        return { incidente_id: id, desfecho: "ja_estava", situacao: "resolved", resolvido_em: atual.resolved_at, nota: atual.resolution_note };
      }

      // A mesma trilha da rota (S-11.11), com a marca do MCP.
      void audit({
        action: "incident.resolved",
        actorUserId: ctx.autorUserId,
        actingAsPlatformAdmin: true,
        organizationId: incidente.organization_id,
        resourceType: "incident",
        resourceId: id,
        requestId: ctx.requestId,
        bypassedRls: true,
        metadata: {
          incident_id: id,
          tenant_id: incidente.organization_id,
          incident_type: incidente.type,
          incident_severity: incidente.severity,
          resolution_note: nota,
          via: "mcp",
          token_id: ctx.tokenId,
        },
      });
      void Promise.resolve(
        ctx.admin.from("event_log").insert({
          organization_id: incidente.organization_id,
          entity_kind: "incident",
          entity_id: id,
          event_type: "incident.resolved",
          payload: {
            incident_id: id,
            resolved_by: ctx.autorUserId,
            tenant_id: incidente.organization_id,
            incident_type: incidente.type,
            incident_severity: incidente.severity,
          },
        }),
      ).catch(() => undefined);

      return { incidente_id: id, desfecho: "resolveu", situacao: "resolved", resolvido_em: agora, nota };
    },
  },
];

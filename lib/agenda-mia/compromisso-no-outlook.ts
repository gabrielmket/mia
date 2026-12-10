/**
 * O bloco do Teams no detalhe de um compromisso.
 *
 * FORK MIA (docs/fork/agenda-microsoft.md, 6.4 e 11). A rota de detalhe do
 * upstream (`/api/v1/agenda/agendamentos/[id]`) chama isto numa linha; aqui mora
 * a leitura do nosso espelho, pela MESMA sessão (a RLS dele é da empresa).
 *
 * Até a MIA-483 este bloco trazia também a sincronização com o Outlook. A
 * publicação passou a ser a do upstream (PR #5426 dele), que tem o vínculo e o
 * conflito próprios; aqui fica só o estado da reunião do Teams.
 */

import type { SupabaseClient } from "@supabase/supabase-js";

import { teamsVideoUrl } from "@/lib/agenda-mia/microsoft/teams";

export interface TeamsDetalhe {
  state: "nao_pedido" | "pendente" | "pronto" | "falhou" | "cancelado";
  error: string | null;
  url: string | null;
}

export interface OutlookDoCompromisso {
  teams: TeamsDetalhe | null;
}

export async function outlookDoCompromisso(
  db: SupabaseClient,
  opcoes: {
    organizationId: string;
    appointmentId: string;
    meetingUrl: string | null;
  },
): Promise<OutlookDoCompromisso | null> {
  try {
    const { data } = await db
      .from("mia_agenda_microsoft_compromissos")
      .select("teams_pedido, teams_estado, teams_erro")
      .eq("organization_id", opcoes.organizationId)
      .eq("appointment_id", opcoes.appointmentId)
      .maybeSingle();
    const m = data as {
      teams_pedido: boolean;
      teams_estado: TeamsDetalhe["state"];
      teams_erro: string | null;
    } | null;
    if (!m?.teams_pedido) return null;
    return {
      teams: {
        state: m.teams_estado,
        error: m.teams_erro,
        url: m.teams_estado === "pronto" ? teamsVideoUrl(opcoes.meetingUrl) : null,
      },
    };
  } catch {
    // O detalhe do compromisso nunca cai por causa do Teams.
    return null;
  }
}

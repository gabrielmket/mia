"use client";

/**
 * O bloco do Outlook no detalhe do compromisso: a reunião do Teams (entrega 3).
 * FORK MIA (docs/fork/agenda-microsoft.md, 6.4 e 11). O `DetalheDoCompromisso`
 * do upstream monta isto numa linha; com Teams, este bloco toma o lugar do
 * "Mandar ao cliente" dele (mesma entrega por baixo). A sincronização com o
 * Outlook saiu na MIA-483: a publicação é a do upstream.
 */

import type { OutlookDoCompromisso } from "@/lib/agenda-mia/compromisso-no-outlook";
import type { MeetingDetail } from "../MeetDoCompromisso";

import { TeamsDoCompromisso } from "./TeamsDoCompromisso";

export function BlocosDoOutlook({
  id,
  revision,
  outlook,
  meeting,
  onSaved,
}: {
  id: string;
  revision: string;
  outlook: OutlookDoCompromisso;
  meeting?: MeetingDetail | null;
  onSaved: () => void;
}) {
  return (
    outlook.teams && (
      <TeamsDoCompromisso id={id} revision={revision} teams={outlook.teams} meeting={meeting} onSaved={onSaved} />
    )
  );
}

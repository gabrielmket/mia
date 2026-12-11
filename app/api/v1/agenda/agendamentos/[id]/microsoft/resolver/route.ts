/**
 * POST /api/v1/agenda/agendamentos/{id}/microsoft/resolver: não há mais o que
 * decidir aqui.
 *
 * FORK MIA (docs/fork/agenda-microsoft.md, 11). Até a MIA-483 esta rota
 * registrava a decisão do conflito com a NOSSA publicação no Outlook. A
 * publicação saiu: a base do Outlook é a do upstream, e a publicação dele (o PR
 * #5426) traz o conflito próprio. A rota fica só porque está no contrato
 * congelado dos módulos conectados (`tests/unit/__contrato__/modulo-contrato.json`):
 * tirá-la seria quebra que obriga a subir `HOST_API_VERSION` e suspende os
 * módulos de toda instalação. Ela não toca no banco e recusa sempre.
 */

import { randomUUID } from "node:crypto";

import { fail } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { requireSupportWrite } from "@/lib/impersonate/support";

export async function POST() {
  const denied = await requireSupportWrite();
  if (denied) return denied;
  const requestId = randomUUID();
  const auth = await requireRole("agent", { requestId, resource: "agenda" });
  if (!auth.ok) return auth.response;
  return fail(
    "state_conflict",
    "Não há conflito com o Outlook para decidir neste compromisso.",
    409,
    { requestId },
  );
}

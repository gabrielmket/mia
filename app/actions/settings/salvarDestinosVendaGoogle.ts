"use server";

import { headers } from "next/headers";
import { revalidatePath } from "next/cache";
import type { z } from "zod";
import { audit } from "@/lib/audit";
import { loadAuthUser, mfaEmDivida, resolveActiveOrg } from "@/lib/auth/server";
import { podeAdministrarEmpresa } from "@/lib/auth/pode-administrar-empresa";
import { ipDoCliente } from "@/lib/http/ip-do-cliente";
import { supportWriteError } from "@/lib/impersonate/support";
// FORK MIA (MIA-889): a validação e a gravação moram em
// `lib/conversoes/gravar-destino-venda-google.ts`, compartilhadas com o MCP de
// plataforma. A regra é a mesma; só mudou de endereço.
import {
  entradaDoDestinoDeVendaGoogle as entradaSchema,
  gravarDestinoDeVendaGoogle,
} from "@/lib/conversoes/gravar-destino-venda-google";
import { createAdminClient } from "@/lib/supabase/admin";

export type DestinoVendaGoogleInput = z.input<typeof entradaSchema>;
export type SalvarDestinoVendaResult =
  | { ok: true }
  | {
      ok: false;
      error:
        | "validation_failed"
        | "unauthenticated"
        | "forbidden_tenant"
        | "forbidden_role"
        | "mfa_required"
        | "erro_ao_gravar";
    };

/** Uma conta por gravação: pausar preserva a linha e não toca as outras contas. */
export async function salvarDestinosVendaGoogle(
  input: DestinoVendaGoogleInput,
): Promise<SalvarDestinoVendaResult> {
  const parsed = entradaSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: "validation_failed" };
  const user = await loadAuthUser();
  if (!user) return { ok: false, error: "unauthenticated" };
  if (supportWriteError(user.support)) return { ok: false, error: "forbidden_role" };
  const org = await resolveActiveOrg(user);
  if (!org) return { ok: false, error: "forbidden_tenant" };
  if (!podeAdministrarEmpresa(user, org)) return { ok: false, error: "forbidden_role" };
  if (await mfaEmDivida()) return { ok: false, error: "mfa_required" };

  const gravado = await gravarDestinoDeVendaGoogle(
    createAdminClient(),
    { organizationId: org.orgId, autorUserId: user.id },
    parsed.data,
  );
  if (!gravado.ok) return { ok: false, error: "erro_ao_gravar" };

  const hdrs = await headers();
  await audit({
    action: "google_ads_purchase_destinations.updated",
    actorUserId: user.id,
    organizationId: org.orgId,
    resourceType: "google_ads_purchase_destinations",
    resourceId: null,
    requestId: hdrs.get("x-request-id") ?? undefined,
    ip: ipDoCliente(hdrs) ?? undefined,
    userAgent: hdrs.get("user-agent") ?? undefined,
    metadata: {
      google_customer_id: parsed.data.google_customer_id,
      enabled: parsed.data.enabled,
    },
  });
  revalidatePath("/app/settings/conversoes");
  return { ok: true };
}

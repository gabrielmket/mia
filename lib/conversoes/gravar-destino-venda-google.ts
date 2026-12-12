/**
 * FORK MIA (MIA-889) — a GRAVAÇÃO do destino de venda de UMA conta do Google
 * Ads (upstream 1.130, migration 9518, `google_ads_purchase_destinations`),
 * tirada de dentro da ação `salvarDestinosVendaGoogle` para uma função que a
 * tela e o MCP de plataforma chamam (docs/fork/mcp-de-implantacao.md, "O que
 * chegou do upstream 1.130"). Mesmo caminho de `gravar-regras-google.ts`.
 *
 * O miolo é o que o upstream escreveu, sem mudança de regra: a validação
 * (`entradaDoDestinoDeVendaGoogle`, o `entradaSchema` dele) e o upsert pela
 * chave organização + conta. A ação ficou com a sessão, o papel, o segundo
 * fator, a auditoria e a revalidação da tela. Se o upstream mexer no miolo, o
 * conflito aparece na fusão da ação, e a mudança dele entra aqui.
 *
 * Uma conta por gravação: as outras contas não são tocadas, e pausar preserva a
 * linha (nada é apagado). A trava de retroatividade (`configured_at`) é do
 * gatilho da 9518, no banco.
 *
 * ⚠️ O cliente é o de serviço: `organizationId` vem de fonte confiável (a sessão
 * resolvida, ou a organização conferida pelo MCP), nunca do pedido.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { idDaContaGoogle } from "@/lib/plataformas-de-anuncio/google/metadados-da-campanha";

export const entradaDoDestinoDeVendaGoogle = z
  .object({
    google_customer_id: idDaContaGoogle,
    google_login_customer_id: z
      .union([idDaContaGoogle, z.literal("")])
      .nullish()
      .transform((v) => v || null),
    google_action_id: z
      .string()
      .trim()
      .regex(/^\d{1,32}$/),
    enabled: z.boolean(),
  })
  .strict();

export type DestinoDeVendaGoogleParaGravar = z.output<typeof entradaDoDestinoDeVendaGoogle>;

export async function gravarDestinoDeVendaGoogle(
  admin: SupabaseClient,
  quem: { organizationId: string; autorUserId: string },
  destino: DestinoDeVendaGoogleParaGravar,
): Promise<{ ok: true } | { ok: false; error: "erro_ao_gravar" }> {
  const { error } = await admin.from("google_ads_purchase_destinations").upsert(
    {
      organization_id: quem.organizationId,
      ...destino,
      updated_by: quem.autorUserId,
    },
    { onConflict: "organization_id,google_customer_id" },
  );
  if (error) return { ok: false, error: "erro_ao_gravar" };
  return { ok: true };
}

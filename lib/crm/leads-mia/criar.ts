/**
 * FORK MIA — o que é nosso no CAMINHO DE CRIAR negócio (`createLeadHandler`,
 * `app/api/v1/leads/_handler.ts`).
 *
 * Mora fora do arquivo do upstream para a fusão não conflitar nele (dívida 1 da
 * MIA-137): lá fica só a chamada, com uma marca `FORK MIA` de uma linha.
 *
 * Empresa única (.79): o negócio é DA EMPRESA (`crm_leads.empresa_id`). O que
 * vem no corpo vai para o insert; o negócio novo SEM empresa herda a do cartão do
 * contato no banco (gatilho `trg_mia_negocio_e_a_empresa`, migration 9034,
 * decisão do protótipo aprovado em 15/10/2026). Quem TIROU a empresa na tela
 * manda `empresa_id: null` de propósito, e essa escolha vale: o negócio fica sem
 * empresa (`respeitaEmpresaTirada`).
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { colunasDaImportacao, type EntradaDaImportacao } from "./importar";

/** O que o fork acrescenta à entrada de `createLeadHandler`. */
export type EntradaMiaDoNegocioNovo = EntradaDaImportacao;

/** As colunas nossas do insert do negócio novo: a empresa e a história da importação. */
export function colunasMiaDoNegocioNovo(
  input: EntradaMiaDoNegocioNovo & { empresa_id?: string | null },
): Record<string, unknown> {
  return {
    empresa_id: input.empresa_id ?? null,
    ...colunasDaImportacao(input),
  };
}

/**
 * Depois do insert: quem mandou `empresa_id: null` de propósito e recebeu a
 * empresa herdada pelo gatilho do banco fica sem empresa. Ajusta o `lead`
 * devolvido no mesmo lugar, para a resposta da rota dizer o que ficou gravado.
 * Falha da limpeza não derruba a criação (o negócio já existe).
 */
export async function respeitaEmpresaTirada(
  supabase: SupabaseClient,
  organizationId: string,
  input: { empresa_id?: string | null },
  lead: unknown,
): Promise<void> {
  const negocio = lead as { id: string; empresa_id?: string | null };
  if (input.empresa_id !== null || !negocio.empresa_id) return;
  const { error } = await supabase
    .from("crm_leads")
    .update({ empresa_id: null })
    .eq("organization_id", organizationId)
    .eq("id", negocio.id);
  if (!error) negocio.empresa_id = null;
}

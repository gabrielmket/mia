/**
 * FORK MIA — o que é nosso no CAMINHO DE MUDAR negócio (`updateLeadHandler`,
 * `app/api/v1/leads/_handler.ts`).
 *
 * Mora fora do arquivo do upstream para a fusão não conflitar nele (dívida 1 da
 * MIA-137): lá fica só a chamada, com uma marca `FORK MIA` de uma linha.
 *
 * `recurring_months` (a duração do contrato das metas) NÃO entra aqui: é gravado
 * pelo trio coerente do upstream (`recorrenciaParaGravar`), e gravar a coluna
 * sozinha furaria `crm_leads_recorrencia_coerente` (duração sem mensalidade).
 */
import { chavesPersonalizadasAlteradas } from "@/lib/cartoes/campos-da-conversa";

/** Os campos nossos que a edição pode trazer. */
export interface EntradaMiaDaEdicao {
  empresa_id?: string | null;
  originated_by_user_id?: string | null;
  revenue_kind?: "recorrente" | "avulso" | null;
}

/**
 * As colunas nossas do `patch` da edição. Só o que a requisição mencionou: a
 * chave ausente não toca a coluna.
 *
 * - `empresa_id` (empresa única, .79): independente do contato, porque o negócio
 *   é DA EMPRESA e quem fala pode mudar.
 * - `originated_by_user_id` e `revenue_kind` (metas comerciais, migration 0243 da
 *   nossa pasta): quem originou e que tipo de receita é. Entram como qualquer
 *   outro campo; o que os torna especiais é o relatório que os lê, não a gravação.
 */
export function patchMiaDaEdicao(input: EntradaMiaDaEdicao): Record<string, unknown> {
  const patch: Record<string, unknown> = {};
  if (input.empresa_id !== undefined) patch.empresa_id = input.empresa_id;
  if (input.originated_by_user_id !== undefined) patch.originated_by_user_id = input.originated_by_user_id;
  if (input.revenue_kind !== undefined) patch.revenue_kind = input.revenue_kind;
  return patch;
}

/**
 * O acréscimo ao `payload` da atividade `lead_edited`: QUAIS campos
 * personalizados mudaram (`custom_field_keys`). É daí, com o ator da atividade,
 * que o cartão aberto marca o campo que "veio da conversa" (preenchido pela IA e
 * ainda não confirmado). Nomes de campo, nunca valores.
 *
 * Compara contra o merge LOCAL da auditoria (`depois`), não contra o `patch`:
 * desde a 1.70 do upstream o merge gravado é o do banco (0502), e o `patch` não
 * leva mais `custom_fields`. Sem chave mudada, não acrescenta nada.
 */
export function chavesDaEdicaoMia(
  fields: readonly string[],
  depois: unknown,
  antes: unknown,
): { custom_field_keys?: string[] } {
  if (!fields.includes("custom_fields")) return {};
  const chaves = chavesPersonalizadasAlteradas(depois, antes);
  return chaves.length > 0 ? { custom_field_keys: chaves } : {};
}

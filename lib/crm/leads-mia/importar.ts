/**
 * FORK MIA — a importação de base (migração de outro CRM pelo MCP de plataforma)
 * dentro de `createLeadHandler` (`app/api/v1/leads/_handler.ts`).
 *
 * O negócio importado leva a data de criação, o fechamento e o motivo de perda
 * que tinha no CRM de origem, e NÃO emite `lead.created`: migrar uma base não é
 * o cliente chegando, e é esse evento que acorda automação e follow-up. O
 * racional está em `lib/leads/importacao-silenciosa.ts`. Quem preenche a opção é
 * só `lib/mcp-plataforma/importacao/negocios.ts`; ela nunca vem do corpo da
 * requisição (o schema de criação a descarta).
 *
 * Mora fora do arquivo do upstream para a fusão não conflitar nele (dívida 1 da
 * MIA-137): lá fica só a chamada, com uma marca `FORK MIA` de uma linha.
 */
import type { ImportacaoSilenciosaDoNegocio } from "@/lib/leads/importacao-silenciosa";

export type { ImportacaoSilenciosaDoNegocio };

/** O que a importação acrescenta à entrada de `createLeadHandler`. */
export interface EntradaDaImportacao {
  /**
   * Interno (importação de base pelo MCP de plataforma). Não vem do corpo da
   * requisição.
   */
  importacao_silenciosa?: ImportacaoSilenciosaDoNegocio;
}

/**
 * A história que o negócio importado traz do CRM de origem, para o insert.
 *
 * Só as quatro colunas previstas, uma a uma: espalhar o objeto deixaria quem
 * conseguisse preenchê-lo trocar QUALQUER coluna do insert, inclusive a
 * organização (guardado por `tests/unit/mcp-de-migracao-base.test.ts`).
 */
export function colunasDaImportacao(input: EntradaDaImportacao): Record<string, string> {
  if (!input.importacao_silenciosa) return {};
  return {
    ...(input.importacao_silenciosa.created_at ? { created_at: input.importacao_silenciosa.created_at } : {}),
    ...(input.importacao_silenciosa.closed_at ? { closed_at: input.importacao_silenciosa.closed_at } : {}),
    ...(input.importacao_silenciosa.lost_reason ? { lost_reason: input.importacao_silenciosa.lost_reason } : {}),
    ...(input.importacao_silenciosa.lost_from_stage_id
      ? { lost_from_stage_id: input.importacao_silenciosa.lost_from_stage_id }
      : {}),
  };
}

/**
 * O negócio novo emite `lead.created`? Não quando veio de outro CRM: calar na
 * origem cobre todo consumidor, os de hoje e os que o upstream criar amanhã.
 */
export function emiteLeadCreated(input: EntradaDaImportacao): boolean {
  return !input.importacao_silenciosa;
}

/**
 * O contato cuja origem do atendimento o negócio novo consulta
 * (`observeServiceOrigin`, `lib/atendimento/origem.ts`). Na importação, nenhum
 * (MIA-509): a origem só vai no payload de `lead.created`, que a importação não
 * emite, e sem contato `observeServiceOrigin` responde `null` sem ir ao banco.
 * É uma ida a menos por negócio novo com contato, numa base que chega aos
 * milhares. Se o upstream passar a usar a origem em outro lugar do
 * `createLeadHandler`, `tests/unit/leads-mia-fora-do-handler.test.ts` reprova.
 */
export function contatoDaOrigemDoAtendimento(
  input: EntradaDaImportacao & { contact_id?: string | null },
): string | null {
  return emiteLeadCreated(input) ? (input.contact_id ?? null) : null;
}

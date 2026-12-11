/**
 * FORK MIA — o que é nosso em `app/api/v1/leads/_handler.ts`, fora do arquivo do
 * upstream (dívida 1 da MIA-137). Um arquivo por caminho:
 *
 * - `criar.ts`: a empresa do negócio novo e a empresa tirada de propósito;
 * - `importar.ts`: a importação de base (história de origem, sem `lead.created` e
 *   sem consultar a origem do atendimento);
 * - `mudar.ts`: empresa e metas no `patch`, e as chaves personalizadas da atividade.
 *
 * Catálogo: `docs/fork/CATALOGO.md`, seção "Leads: o nosso fora do handler".
 */
export { colunasMiaDoNegocioNovo, respeitaEmpresaTirada, type EntradaMiaDoNegocioNovo } from "./criar";
export {
  colunasDaImportacao,
  contatoDaOrigemDoAtendimento,
  emiteLeadCreated,
  type EntradaDaImportacao,
  type ImportacaoSilenciosaDoNegocio,
} from "./importar";
export { chavesDaEdicaoMia, patchMiaDaEdicao, type EntradaMiaDaEdicao } from "./mudar";

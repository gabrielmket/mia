-- manifest: A BUSCA DO TOKEN DE API PARA DE VARRER A TABELA (MIA-649; dívida técnica 33). `resolveApiToken` (`lib/mcp/auth.ts`, do upstream) busca o token só por `token_hash`, sem `revoked_at is null`, de propósito: precisa dizer "revogado" e não "não existe". O único índice em `token_hash` é o do upstream, `idx_api_tokens_hash ... where revoked_at is null`, parcial, e não serve a essa consulta. Medido na produção em 06/12 (só leitura): o `EXPLAIN` da busca dá `Seq Scan on api_tokens`, o índice parcial tem 0 usos, as varreduras inteiras da tabela (10.127) batem com as buscas (9.957 desde 11/10), 12,2 ms por busca; a tabela tem 21.163 linhas, das quais 15 vivas e 21.148 `agent-run:` revogadas (uma por rodada de agente, `lib/ai/runtime/mcp_token.ts`, ~120 por dia), e só cresce. Cada chamada com token `dsk_` paga a varredura: o MCP de dentro, a API e as rodadas de agente. Índice NOSSO, inteiro, `idx_mia_api_tokens_hash_todos (token_hash)`, que serve à busca com ou sem revogação. Não é `unique` de propósito: o upstream não o declara, e um `unique` recusaria o deploy de um banco que tivesse hash repetido. Filtrar `revoked_at` na busca mexeria em arquivo do upstream e mudaria a resposta "revogado"; apagar os revogados é escrita em dado. Nenhum objeto do upstream é tocado. Só aditiva, idempotente; a tabela tem 11 MB na produção, então o índice nasce em menos de um segundo no deploy. Se o upstream passar a filtrar `revoked_at is null` na busca ou criar um índice inteiro em `token_hash`, o nosso vira duplicado e pode sair (com o ok do Gabriel). Provado em tests/invariants/busca-do-token-de-api-usa-o-indice.test.ts.
--
-- 9183 · a busca do token de API usa um índice
--
-- `idx_mia_`: objeto NOSSO numa tabela do upstream (docs/FORK-MIA.md, regra 3).
-- Idempotente: `create index if not exists`.

create index if not exists idx_mia_api_tokens_hash_todos
  on public.api_tokens (token_hash);

comment on index public.idx_mia_api_tokens_hash_todos is
  'MIA (9183): a busca do token de API (resolveApiToken, lib/mcp/auth.ts) e so por token_hash, revogado ou nao; o idx_api_tokens_hash do upstream e parcial (revoked_at is null) e nao serve a ela.';

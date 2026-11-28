-- manifest: OS ÍNDICES DO PISO OCIOSO DO CRON (MIA-378; dívida técnica item 6, a parte dos índices). O portão `lib/cron/piso-ocioso.ts` lê, uma vez por minuto, um `exists` por recurso para cada rota saber se tem trabalho. Medido na produção em 28/11 (`pg_stat_statements`, contando desde 19/11): 51 ms de média por leitura, 4.000 blocos por chamada, e é a única rota de minuto acima de 50 ms. Dois `exists` são quase todo o custo, e os dois por falta de índice que case com o predicado. (1) `followup_enrollments` com `status in ('active','waiting_reply','dormente') and next_eval_at <= now()`: o índice do upstream (`idx_followup_enrollments_due`, 0054) e o por empresa (`idx_followup_enrollments_due_por_org`, 0146) só cobrem `active` e `waiting_reply`. A 0308 do upstream quis acrescentar o `dormente` ao segundo, mas escreveu `create index if not exists` com o MESMO nome, que não faz nada onde ele já existe: em banco que atualiza e em banco novo (o baseline cria o da 0146 primeiro) o índice segue sem o `dormente`, e o planejador varre a tabela inteira (16 mil inscrições, quase todas encerradas, para 25 vivas: 18 ms e 1.483 blocos por leitura). O mesmo predicado é o da lista de empresas de `fn_claim_due_followup_enrollments`, que passa a usar o índice também. Índice NOSSO `idx_mia_followup_enrollments_vencidas (next_eval_at) where status in ('active','waiting_reply','dormente')`. (2) `webhook_events_log` com `status = 'received' and valid_signature and provider = any(...)`: o `idx_webhook_events_status_received` acha as `received` e o filtro descarta quase todas, porque a maioria é recusa por assinatura (5 ms e 1.770 blocos por leitura). Índice NOSSO `idx_mia_webhook_events_log_aceitas (provider, received_at) where status = 'received' and valid_signature`, que casa também com as duas leituras do `webhook-replay` (`lib/channels/reprocessar-entradas-aceitas.ts`, mesmo filtro e ordem por `received_at`). Os dois são parciais e pequenos (dezenas de linhas). Nenhum índice do upstream é tirado nem redefinido (nome nosso, `idx_mia_*`). O `create index` da `webhook_events_log` (a maior das duas, 121 MB na produção) lê a tabela uma vez com a escrita segurada: a varredura inteira mediu de 0,14 a 0,23 s na produção. Só aditiva, idempotente. Provado em tests/invariants/piso-ocioso-usa-os-indices.test.ts.
--
-- 9177 · os índices do piso ocioso
--
-- Nome NOSSO (`idx_mia_*`): estender, nunca redefinir (docs/FORK-MIA.md, regra 3).
-- Os índices do upstream nas duas tabelas ficam como estão.

-- ── 1. as inscrições de follow-up vencidas, com o `dormente` ────────────────
-- O predicado é o do portão (`followup`) e o da lista de empresas do claim
-- (`fn_claim_due_followup_enrollments`): `status in (...) and next_eval_at <= now()`.
create index if not exists idx_mia_followup_enrollments_vencidas
  on public.followup_enrollments (next_eval_at)
  where status in ('active', 'waiting_reply', 'dormente');

-- ── 2. as entradas aceitas que ainda não terminaram ─────────────────────────
-- O predicado é o do portão (`webhook_replay`) e o das duas leituras do
-- `webhook-replay`: `status = 'received' and valid_signature and provider in (...)`,
-- ordenadas por `received_at`.
create index if not exists idx_mia_webhook_events_log_aceitas
  on public.webhook_events_log (provider, received_at)
  where status = 'received' and valid_signature;

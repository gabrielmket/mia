-- manifest: A HORA DO ÚLTIMO STATUS APLICADO (MIA-648). Em 04/12/2026, com o app reiniciando, o WAHA reenviou os eventos `session.status` fora de ordem: o `WORKING` das 04:21:29 chegou antes do `STARTING` das 04:21:24, e o ingest (`handleSessionStatus`, `lib/waha/ingest.ts`) gravou `STARTING` por último nos 5 números de uma empresa que estavam de pé. Cada evento traz a hora em que o WAHA o emitiu (`timestamp` do envelope, em ms); para ignorar o evento mais velho que o último aplicado falta guardar essa hora. O `last_status_change_at` do upstream não serve: é a hora da MUDANÇA, no nosso relógio, e deixa de andar no evento repetido (a outra metade desta tarefa), então o `STARTING` velho passaria por ele. Coluna NOSSA `channel_sessions.mia_status_do_evento_em timestamptz`, nula até o primeiro evento com hora; gravada só pelo ingest, no mesmo UPDATE do status, e conferida nele (`or(... is null, ... <= hora)`) para dois eventos processados juntos. Sem preenchimento: nula, o primeiro evento passa como sempre passou. Nenhum objeto do upstream é tocado. Só aditiva, idempotente. Regra em `lib/waha/ordem-do-status.ts`; provado em tests/invariants/hora-do-status-aplicado.test.ts.
--
-- 9182 · a hora do último status aplicado
--
-- Coluna NOSSA (`mia_*`) numa tabela do upstream: estender, nunca redefinir
-- (docs/FORK-MIA.md, regra 3). docs/fork/vigia-dos-canais.md.

alter table public.channel_sessions
  add column if not exists mia_status_do_evento_em timestamptz;

comment on column public.channel_sessions.mia_status_do_evento_em is
  'MIA (9182): a hora, no relogio do WAHA (timestamp do envelope), do ultimo evento session.status aplicado. O ingest ignora evento com hora anterior a esta. Nula ate o primeiro evento com hora.';

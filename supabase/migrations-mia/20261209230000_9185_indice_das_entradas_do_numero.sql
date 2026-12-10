-- manifest: AS RÉGUAS DA ENTRADA DO NÚMERO PARAM DE LER O HISTÓRICO INTEIRO (MIA-822; dívida técnica 36, vista pelo Arquiteto no parecer do #327, MIA-817). A sonda da saúde dos canais (`channel-health`, a cada 5 min) mede, para cada número por QR, a régua do atraso (`completarComAEntrada`, `lib/channels/entrada-atrasada.ts`: as entradas das últimas 48 h, da mais nova para a mais velha, até 200) e a régua do silêncio (`medirSilencio`, `lib/channels/entrada-calada.ts`: a última entrada que não é histórico importado e depois as entradas dos 14 dias antes dela, até 3000). As três leituras filtram `channel_session_id = $1 and direction = 'inbound'` e ordenam por `created_at desc`. Nenhum índice de `messages` casa com isso: o `idx_messages_channel_session_id` do upstream acha todas as mensagens do número (entrada e saída, de sempre), e o banco filtra e ordena tudo para devolver a primeira. A leitura da última entrada passa pelo histórico inteiro do número (medido no parecer da MIA-817), e o histórico só cresce. Índice NOSSO, parcial, `idx_mia_messages_entradas_do_numero (channel_session_id, created_at desc) where direction = 'inbound'`: o banco desce o índice do número já na ordem e para no `limit` (a última entrada lê uma linha; as janelas de 48 h e de 14 dias leem só o que está nelas). O `organization_id` fica fora da chave de propósito: o número já é de uma empresa só, e as leituras o filtram por cima. Nenhum índice do upstream é tirado nem redefinido, e a lógica das réguas não muda. As colunas da chave e do predicado não mudam depois da gravação (o ack, o status e o metadata mudam), então a troca de status segue em HOT update. O `create index` lê `messages` uma vez com a escrita segurada; sem `concurrently` pelo mesmo motivo da 0585 do upstream (o runner usa transação). Só aditiva, idempotente. Provado em tests/invariants/entradas-do-numero-usam-o-indice.test.ts.
--
-- 9185 · as réguas da entrada do número usam um índice
--
-- `idx_mia_`: objeto NOSSO numa tabela do upstream (docs/FORK-MIA.md, regra 3).
-- Idempotente: `create index if not exists`.

create index if not exists idx_mia_messages_entradas_do_numero
  on public.messages (channel_session_id, created_at desc)
  where direction = 'inbound';

comment on index public.idx_mia_messages_entradas_do_numero is
  'MIA (9185): as entradas de cada numero, da mais nova para a mais velha. Serve a regua do atraso (completarComAEntrada, lib/channels/entrada-atrasada.ts) e a do silencio (medirSilencio, lib/channels/entrada-calada.ts), lidas pela sonda da saude dos canais a cada 5 min.';

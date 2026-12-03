-- manifest: OS SINAIS DO CARTÃO DO FUNIL LEEM UMA LINHA POR CONTATO (MIA-461; dívida técnica, revisão 12, item A). `fn_mia_sinais_do_cartao` (nossa, 9012 e 9046) era a segunda leitura mais lenta da abertura do quadro: 245 ms de média em 22,5 mil chamadas no `pg_stat_statements` da produção. Medido num Postgres descartável com dado fictício (5 mil contatos, 98 mil mensagens, 30 mil checkpoints; lotes de 100 contatos como o `buscaEmLotes` manda; como `authenticated`; plano genérico, que é o que o PG17 usa em função SQL): mediana de 1.502 ms e 13.734 blocos por chamada. O `EXPLAIN` mostrou a causa: a regra de leitura de `messages` (`messages_select`: `fn_is_platform_admin()` ou a conversa visível) custa caro POR LINHA, e o planejador, para avaliá-la em menos linhas, cruza o índice de `contact_id` com o de `organization_id` (`BitmapAnd`) uma vez por contato, lendo o índice da empresa inteira 100 vezes; depois ainda avalia a regra em toda saída dos 100 contatos para ficar com uma por contato (`distinct on`). A migration 9517 do upstream (v1.130, `auth.uid()` uma vez por consulta) aplicada à mão no mesmo banco não muda isso (1.333 ms, os mesmos 13.734 blocos): ela não toca `messages_select`. Conserto do nosso lado, em duas peças que só funcionam juntas (medido cada uma sozinha: só a função, 13.085 blocos; só o índice, 84 ms e 5.137 blocos): (1) a função passa a buscar o último checkpoint e a última saída de CADA contato com `left join lateral (... order by ... limit 1)`, e (2) um índice parcial NOSSO `idx_mia_messages_ultima_saida (organization_id, contact_id, sent_at desc) where direction = 'outbound' and status <> 'failed' and type <> 'reaction'`, que entrega as saídas do contato já na ordem: a leitura para na primeira que a regra deixa ver. Com as duas: mediana de 14 a 20 ms e 1.309 blocos, com ou sem a 9517. Mesma assinatura, mesmas colunas, mesmas linhas (a reação e a falha seguem fora, como na 9046), mesmas permissões, `security invoker`. Nenhum objeto do upstream é tocado; `messages` na produção tem 20 mil linhas (10 MB), então o índice nasce em milissegundos no deploy. Provado em tests/invariants/sinais-do-cartao-usa-o-indice.test.ts (equivalência com o corpo da 9046 e plano) e tests/invariants/sinais-do-cartao.test.ts.
--
-- 9179 · os sinais do cartão leem uma linha por contato
--
-- `fn_mia_` e `idx_mia_`: só objetos NOSSOS (docs/FORK-MIA.md, regra 3).
-- Idempotente: `create index if not exists`, `create or replace` e as
-- permissões reemitidas como na 9046.

-- ── 1. a última saída de cada contato, já na ordem ──────────────────────────
-- O predicado é o da leitura `s` da função abaixo: saída, que não falhou, que
-- não é reação (9046). `sent_at desc` é a ordem da leitura (nulos primeiro,
-- como no `order by sent_at desc` da 9046).
create index if not exists idx_mia_messages_ultima_saida
  on public.messages (organization_id, contact_id, sent_at desc)
  where direction = 'outbound' and status <> 'failed' and type <> 'reaction';

-- ── 2. a função: uma linha por contato, sem `distinct on` ───────────────────
create or replace function public.fn_mia_sinais_do_cartao(p_org uuid, p_contatos uuid[])
returns table (
  contact_id uuid,
  objecoes jsonb,
  objecoes_em timestamptz,
  ultima_saida_via text,
  ultima_saida_por uuid,
  ultima_saida_em timestamptz
)
language sql
stable
security invoker
set search_path = public
as $f$
  with alvo as (
    select distinct c as contact_id
      from unnest(coalesce(p_contatos, '{}'::uuid[])) as c
     where c is not null
  )
  select a.contact_id,
         r.objections,
         r.created_at,
         s.sent_via,
         s.sent_by_user_id,
         s.sent_at
    from alvo a
    -- 9179: o último retrato do contato (`idx_lead_checkpoints_latest`).
    left join lateral (
      select lc.contact_id, lc.objections, lc.created_at
        from public.lead_checkpoints lc
       where lc.organization_id = p_org
         and lc.contact_id = a.contact_id
       order by lc.seq desc
       limit 1
    ) r on true
    -- 9179: a última saída do contato (`idx_mia_messages_ultima_saida`): a
    -- leitura para na primeira linha que a regra de `messages` deixa ver.
    left join lateral (
      select m.contact_id, m.sent_via, m.sent_by_user_id, m.sent_at
        from public.messages m
       where m.organization_id = p_org
         and m.contact_id = a.contact_id
         and m.direction = 'outbound'
         and m.status <> 'failed'
         and m.type <> 'reaction'  -- 9046: reagir pelo celular não é a última fala
       order by m.sent_at desc
       limit 1
    ) s on true
   where r.contact_id is not null or s.contact_id is not null;
$f$;

comment on function public.fn_mia_sinais_do_cartao(uuid, uuid[]) is
  'MIA (9012, 9046, 9179): para cada contato, as objecoes do ULTIMO checkpoint da IA (o retrato atual; o que sumiu dele foi respondido) e quem mandou a ultima mensagem de saida (messages.sent_via e sent_by_user_id), sem contar a reacao do WhatsApp (9046). Leitura do cartao do funil (com quem esta a bola, objecao aberta). security invoker: vale a RLS de quem chama, mais o filtro explicito de organizacao. 9179: uma linha por contato (lateral com limit 1) sobre idx_mia_messages_ultima_saida, para a regra de messages ser avaliada so ate a primeira saida visivel.';

revoke execute on function public.fn_mia_sinais_do_cartao(uuid, uuid[]) from public, anon;
grant execute on function public.fn_mia_sinais_do_cartao(uuid, uuid[]) to authenticated, service_role;

notify pgrst, 'reload schema';

-- manifest: OS DOIS AVISOS DA EQUIPE DO CLIENTE pelo MCP de PLATAFORMA (MIA-469): o aviso de caso (upstream 0292 a 9102: numero, conexao, modo do destino fixo ou responsavel, WhatsApp de cada pessoa da equipe, modelo aprovado e responder ao caso pelo WhatsApp) e o aviso de agendamento (0753, 9060, 9326, 9434: numero proprio ou o do aviso de caso, grupo, lembrar antes do horario e o resumo das 7h so nos dias com agendamento). As portas do upstream (`fn_definir_aviso_de_caso`, `fn_definir_aviso_de_agendamento`, `fn_definir_lembrete_do_aviso_de_agendamento`, `fn_definir_resumo_do_aviso_de_agendamento`) exigem SESSAO de admin membro com MFA provado (`auth.uid()`, `fn_role_at_least(...,'admin')`, `fn_session_mfa_proven()`); o MCP age por um token de plataforma e a porta recusa (`aviso_de_caso_forbidden`). Duas funcoes NOVAS nossas, no molde da 9022 e da 9045: `fn_mia_aviso_de_caso_pela_plataforma(p_org, p_token, ...)` e `fn_mia_aviso_de_agendamento_pela_plataforma(p_org, p_token, ...)`, SECURITY DEFINER, so `service_role` executa, e o ator e o TOKEN DE PLATAFORMA vivo (nao revogado, nao vencido) com a operacao `implantar_configuracao` e cujo criador continua admin de plataforma de escopo cheio; o criador vai para `criado_por`/`atualizado_por` (FK de auth.users). Dali em diante o corpo e o MESMO das portas do upstream, com as mesmas mensagens de recusa: E.164, modo fechado, conexao da empresa e nao arquivada, modelo da empresa e da conexao, numero de conexao da propria empresa recusado, numero de cliente so com confirmacao (menos o membro da equipe no modo responsavel, #3900), chave `whatsapp` ausente nao mexe no numero da pessoa (#3935), troca de numero zera o `destino_jid`; e no agendamento o numero do aviso de caso precisa existir, o grupo na forma `@g.us`, e o lembrete e o resumo (que pedem a configuracao) na MESMA transacao. Nenhum objeto do upstream e tocado. A copia e vigiada: `tests/unit/mcp-de-implantacao-espelhos.test.ts` guarda a impressao das quatro funcoes do upstream e reprova quando ele as muda. Provado em tests/invariants/avisos-da-equipe-pela-plataforma.test.ts (com controle negativo: a porta do upstream recusa o mesmo ator).
--
-- 9180 · os avisos da equipe pela plataforma (MCP de implantação)
--
-- `fn_mia_`: só objetos NOSSOS (docs/FORK-MIA.md, regra 3). Idempotente:
-- `create or replace` de função nossa, `revoke`/`grant` repetíveis.
--
-- Os códigos e as mensagens de erro são os das portas do upstream (42501,
-- 22023): quem traduz a recusa em frase (`lib/implantacao/avisos-da-equipe.ts`)
-- lê a mensagem. As duas recusas do ATOR são nossas e dizem o que falta.

-- ── 1. o aviso de caso ──────────────────────────────────────────────────────
create or replace function public.fn_mia_aviso_de_caso_pela_plataforma(
  p_org uuid,
  p_token uuid,
  p_channel uuid,
  p_telefone text,
  p_rotulo text,
  p_ligado boolean,
  p_confirma_contato boolean default false,
  p_resposta_whatsapp_habilitada boolean default false,
  p_destino_modo text default 'fixo',
  p_responsaveis jsonb default null,
  p_modelo uuid default null
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_criador uuid;
  v_revogado timestamptz;
  v_vence timestamptz;
  v_operacoes text[];
  v_antes public.config_aviso_de_caso;
  v_arch timestamptz;
  v_digitos text;
  v_variantes text[];
  v_modo text;
  v_item jsonb;
  v_uid uuid;
  v_numero text;
  v_digitos_do_membro text;
  v_variantes_do_membro text[];
  v_destino_e_de_membro boolean;
begin
  if p_token is null or p_org is null then
    raise exception 'aviso_de_caso_sem_token_de_plataforma' using errcode = '42501';
  end if;

  -- Quem muda: o TOKEN DE PLATAFORMA vivo, com a operação de montar a
  -- implantação, e o criador dele continua admin de plataforma de escopo cheio.
  -- A mesma conferência que o servidor do MCP faz antes do handler, repetida
  -- aqui como defesa em profundidade (o molde da 9022 e da 9045).
  select t.created_by, t.revoked_at, t.expires_at, t.operacoes
    into v_criador, v_revogado, v_vence, v_operacoes
    from public.platform_api_tokens t
   where t.id = p_token;
  if v_criador is null
     or v_revogado is not null
     or (v_vence is not null and v_vence <= now())
     or not ('implantar_configuracao' = any(coalesce(v_operacoes, array[]::text[]))) then
    raise exception 'aviso_de_caso_sem_token_de_plataforma'
      using errcode = '42501',
            detail = 'O aviso de caso só é gravado por um token de plataforma vivo com a operação implantar_configuracao.';
  end if;
  if not exists (
    select 1
      from public.platform_admins pa
     where pa.user_id = v_criador
       and pa.revoked_at is null
       and pa.scope = 'full'
  ) then
    raise exception 'aviso_de_caso_sem_admin_de_plataforma'
      using errcode = '42501',
            detail = 'Quem criou o token deixou de ser admin de plataforma (ou é só de suporte).';
  end if;

  -- Daqui para baixo, o corpo de `fn_definir_aviso_de_caso` (9102), sem a
  -- sessão: o porquê de cada guarda está escrito lá.
  if p_telefone is null or p_telefone !~ '^\+[1-9][0-9]{7,14}$' then
    raise exception 'aviso_de_caso_telefone_invalido' using errcode = '22023';
  end if;

  v_modo := coalesce(nullif(btrim(p_destino_modo), ''), 'fixo');
  if v_modo not in ('fixo', 'responsavel') then
    raise exception 'aviso_de_caso_destino_invalido' using errcode = '22023';
  end if;

  if p_channel is not null then
    select archived_at into v_arch
      from public.channel_sessions
     where id = p_channel and organization_id = p_org;
    if not found or v_arch is not null then
      raise exception 'aviso_de_caso_canal_invalido' using errcode = '22023';
    end if;
  end if;

  if p_modelo is not null then
    if p_channel is null or not exists (
         select 1 from public.meta_templates t
          where t.id = p_modelo
            and t.organization_id = p_org
            and (t.channel_session_id = p_channel
                 or (t.channel_session_id is null and exists (
                       select 1 from public.channel_sessions s
                        where s.organization_id = p_org
                          and s.id = p_channel
                          and s.provider = 'meta_cloud'
                          and s.meta_waba_id = t.waba_id)))) then
      raise exception 'aviso_de_caso_modelo_invalido' using errcode = '22023';
    end if;
  end if;

  v_digitos := regexp_replace(p_telefone, '\D', '', 'g');
  v_variantes := array[v_digitos];
  if v_digitos like '55%' then
    if length(v_digitos) = 13
       and substring(v_digitos from 5 for 1) = '9'
       and substring(v_digitos from 6 for 1) between '6' and '9' then
      v_variantes := v_variantes || (substring(v_digitos from 1 for 4) || substring(v_digitos from 6));
    elsif length(v_digitos) = 12
       and substring(v_digitos from 5 for 1) between '6' and '9' then
      v_variantes := v_variantes || (substring(v_digitos from 1 for 4) || '9' || substring(v_digitos from 5));
    end if;
  end if;

  if exists (
       select 1 from public.channel_sessions s
        where s.organization_id = p_org
          and s.archived_at is null
          and s.phone_number is not null
          and regexp_replace(s.phone_number, '\D', '', 'g') = any (v_variantes)) then
    raise exception 'aviso_de_caso_numero_da_propria_org' using errcode = '22023';
  end if;

  v_destino_e_de_membro := false;
  if v_modo = 'responsavel' then
    select exists (
      select 1 from public.user_organizations uo
       where uo.organization_id = p_org
         and uo.revoked_at is null
         and uo.whatsapp_e164 is not null
         and regexp_replace(uo.whatsapp_e164, '\D', '', 'g') = any (v_variantes)
    ) into v_destino_e_de_membro;

    if not v_destino_e_de_membro and jsonb_typeof(p_responsaveis) = 'array' then
      select exists (
        select 1
          from jsonb_array_elements(p_responsaveis) as e
          join public.user_organizations uo
            on uo.organization_id = p_org
           and uo.revoked_at is null
           and uo.user_id::text = btrim(coalesce(e ->> 'user_id', ''))
         where nullif(btrim(coalesce(e ->> 'whatsapp', '')), '') is not null
           and regexp_replace(e ->> 'whatsapp', '\D', '', 'g') = any (v_variantes)
      ) into v_destino_e_de_membro;
    end if;
  end if;

  if not v_destino_e_de_membro
     and not coalesce(p_confirma_contato, false)
     and exists (
       select 1 from public.contacts c
        where c.organization_id = p_org
          and c.phone_number is not null
          and regexp_replace(c.phone_number, '\D', '', 'g') = any (v_variantes)) then
    raise exception 'aviso_de_caso_numero_de_cliente' using errcode = '22023';
  end if;

  if p_responsaveis is not null then
    if jsonb_typeof(p_responsaveis) <> 'array' then
      raise exception 'aviso_de_caso_whatsapp_invalido' using errcode = '22023';
    end if;
    for v_item in select * from jsonb_array_elements(p_responsaveis) loop
      if jsonb_typeof(v_item) <> 'object' then
        raise exception 'aviso_de_caso_whatsapp_invalido' using errcode = '22023';
      end if;
      v_uid := nullif(btrim(coalesce(v_item ->> 'user_id', '')), '')::uuid;
      if v_uid is null then
        raise exception 'aviso_de_caso_whatsapp_invalido' using errcode = '22023';
      end if;
      -- A CHAVE, não o valor: ausente = não mexe (#3935).
      if not (v_item ? 'whatsapp') then
        continue;
      end if;
      v_numero := nullif(btrim(coalesce(v_item ->> 'whatsapp', '')), '');
      if v_numero is not null then
        v_numero := '+' || regexp_replace(v_numero, '\D', '', 'g');
        if v_numero !~ '^\+[1-9][0-9]{7,14}$' then
          raise exception 'aviso_de_caso_whatsapp_invalido' using errcode = '22023';
        end if;
        v_digitos_do_membro := regexp_replace(v_numero, '\D', '', 'g');
        v_variantes_do_membro := array[v_digitos_do_membro];
        if v_digitos_do_membro like '55%' then
          if length(v_digitos_do_membro) = 13
             and substring(v_digitos_do_membro from 5 for 1) = '9'
             and substring(v_digitos_do_membro from 6 for 1) between '6' and '9' then
            v_variantes_do_membro := v_variantes_do_membro
              || (substring(v_digitos_do_membro from 1 for 4) || substring(v_digitos_do_membro from 6));
          elsif length(v_digitos_do_membro) = 12
             and substring(v_digitos_do_membro from 5 for 1) between '6' and '9' then
            v_variantes_do_membro := v_variantes_do_membro
              || (substring(v_digitos_do_membro from 1 for 4) || '9' || substring(v_digitos_do_membro from 5));
          end if;
        end if;
        if exists (
             select 1 from public.channel_sessions s
              where s.organization_id = p_org
                and s.archived_at is null
                and s.phone_number is not null
                and regexp_replace(s.phone_number, '\D', '', 'g') = any (v_variantes_do_membro)) then
          raise exception 'aviso_de_caso_numero_da_propria_org' using errcode = '22023';
        end if;
      end if;
      update public.user_organizations uo
         set whatsapp_e164 = v_numero
       where uo.organization_id = p_org
         and uo.user_id = v_uid
         and uo.revoked_at is null;
    end loop;
  end if;

  select * into v_antes from public.config_aviso_de_caso where organization_id = p_org;

  insert into public.config_aviso_de_caso
    (organization_id, channel_session_id, telefone_destino, rotulo, ligado, resposta_whatsapp_habilitada, destino_modo, modelo_id, criado_por, atualizado_por)
  values
    (p_org, p_channel, p_telefone, nullif(btrim(p_rotulo), ''), coalesce(p_ligado, false), coalesce(p_resposta_whatsapp_habilitada, false), v_modo, p_modelo, v_criador, v_criador)
  on conflict (organization_id) do update
    set channel_session_id = excluded.channel_session_id,
        telefone_destino   = excluded.telefone_destino,
        rotulo             = excluded.rotulo,
        ligado             = excluded.ligado,
        resposta_whatsapp_habilitada = excluded.resposta_whatsapp_habilitada,
        destino_modo       = excluded.destino_modo,
        modelo_id          = excluded.modelo_id,
        atualizado_por     = v_criador,
        destino_jid        = case
                               when excluded.telefone_destino is distinct from config_aviso_de_caso.telefone_destino
                               then null
                               else config_aviso_de_caso.destino_jid
                             end,
        updated_at         = now();

  return jsonb_build_object(
    'trocou_numero', (v_antes.telefone_destino is distinct from p_telefone),
    'antes_ligado',  coalesce(v_antes.ligado, false),
    'destino_modo',  v_modo,
    'destino_e_de_membro', v_destino_e_de_membro
  );
end;
$$;

comment on function public.fn_mia_aviso_de_caso_pela_plataforma(uuid, uuid, uuid, text, text, boolean, boolean, boolean, text, jsonb, uuid) is
  'MIA (9180): o aviso de caso (upstream 0292 a 9102) gravado pelo MCP de plataforma. O ator e o token de plataforma vivo com implantar_configuracao, cujo criador e admin de plataforma de escopo cheio (vai para criado_por/atualizado_por); o resto e o corpo de fn_definir_aviso_de_caso (E.164, modo fixo ou responsavel, conexao da empresa e nao arquivada, modelo da empresa e da conexao, numero de conexao da propria empresa recusado, numero de cliente so com confirmacao salvo o membro da equipe no modo responsavel, chave whatsapp ausente nao mexe, troca de numero zera destino_jid). Execucao so para service_role.';

revoke all on function public.fn_mia_aviso_de_caso_pela_plataforma(uuid, uuid, uuid, text, text, boolean, boolean, boolean, text, jsonb, uuid)
  from public, anon, authenticated;
grant execute on function public.fn_mia_aviso_de_caso_pela_plataforma(uuid, uuid, uuid, text, text, boolean, boolean, boolean, text, jsonb, uuid)
  to service_role;

-- ── 2. o aviso de agendamento, com o lembrete e o resumo das 7h ─────────────
--
-- Uma função só para as três portas do upstream (9060, 9326, 9434): a tela as
-- chama em sequência e, se a segunda recusa, a primeira já gravou. Aqui as três
-- escritas vão na MESMA transação. `null` em `p_lembrar_antes` ou em
-- `p_resumo_so_com_agendamento` = não mexe na escolha gravada (o "ausente" do
-- corpo da rota); as duas pedem a configuração, que a primeira parte garante.
create or replace function public.fn_mia_aviso_de_agendamento_pela_plataforma(
  p_org uuid,
  p_token uuid,
  p_usa_numero_do_aviso_de_caso boolean,
  p_channel uuid,
  p_telefone text,
  p_ligado boolean,
  p_confirma_contato boolean default false,
  p_grupo text default null,
  p_lembrar_antes boolean default null,
  p_resumo_so_com_agendamento boolean default null
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_criador uuid;
  v_revogado timestamptz;
  v_vence timestamptz;
  v_operacoes text[];
  v_antes public.config_aviso_de_agendamento;
  v_arch timestamptz;
  v_digitos text;
  v_variantes text[];
  v_usa boolean := coalesce(p_usa_numero_do_aviso_de_caso, true);
  v_channel uuid := p_channel;
  v_telefone text := nullif(btrim(coalesce(p_telefone, '')), '');
  v_grupo text := nullif(btrim(coalesce(p_grupo, '')), '');
  v_antes_lembrava boolean;
  v_antes_resumo boolean;
begin
  if p_token is null or p_org is null then
    raise exception 'aviso_de_agendamento_sem_token_de_plataforma' using errcode = '42501';
  end if;

  select t.created_by, t.revoked_at, t.expires_at, t.operacoes
    into v_criador, v_revogado, v_vence, v_operacoes
    from public.platform_api_tokens t
   where t.id = p_token;
  if v_criador is null
     or v_revogado is not null
     or (v_vence is not null and v_vence <= now())
     or not ('implantar_configuracao' = any(coalesce(v_operacoes, array[]::text[]))) then
    raise exception 'aviso_de_agendamento_sem_token_de_plataforma'
      using errcode = '42501',
            detail = 'O aviso de agendamento só é gravado por um token de plataforma vivo com a operação implantar_configuracao.';
  end if;
  if not exists (
    select 1
      from public.platform_admins pa
     where pa.user_id = v_criador
       and pa.revoked_at is null
       and pa.scope = 'full'
  ) then
    raise exception 'aviso_de_agendamento_sem_admin_de_plataforma'
      using errcode = '42501',
            detail = 'Quem criou o token deixou de ser admin de plataforma (ou é só de suporte).';
  end if;

  -- Daqui para baixo, o corpo de `fn_definir_aviso_de_agendamento` (9060), sem
  -- a sessão.
  if v_usa then
    if not exists (
         select 1 from public.config_aviso_de_caso c
          where c.organization_id = p_org
            and c.channel_session_id is not null) then
      raise exception 'aviso_de_agendamento_sem_aviso_de_caso' using errcode = '22023';
    end if;
    v_channel := null;
    v_telefone := null;
  else
    if v_telefone is null or v_telefone !~ '^\+[1-9][0-9]{7,14}$' then
      raise exception 'aviso_de_agendamento_telefone_invalido' using errcode = '22023';
    end if;
    if v_channel is null then
      raise exception 'aviso_de_agendamento_canal_invalido' using errcode = '22023';
    end if;
    select archived_at into v_arch
      from public.channel_sessions
     where id = v_channel and organization_id = p_org;
    if not found or v_arch is not null then
      raise exception 'aviso_de_agendamento_canal_invalido' using errcode = '22023';
    end if;

    v_digitos := regexp_replace(v_telefone, '\D', '', 'g');
    v_variantes := array[v_digitos];
    if v_digitos like '55%' then
      if length(v_digitos) = 13
         and substring(v_digitos from 5 for 1) = '9'
         and substring(v_digitos from 6 for 1) between '6' and '9' then
        v_variantes := v_variantes || (substring(v_digitos from 1 for 4) || substring(v_digitos from 6));
      elsif length(v_digitos) = 12
         and substring(v_digitos from 5 for 1) between '6' and '9' then
        v_variantes := v_variantes || (substring(v_digitos from 1 for 4) || '9' || substring(v_digitos from 5));
      end if;
    end if;

    if exists (
         select 1 from public.channel_sessions s
          where s.organization_id = p_org
            and s.archived_at is null
            and s.phone_number is not null
            and regexp_replace(s.phone_number, '\D', '', 'g') = any (v_variantes)) then
      raise exception 'aviso_de_agendamento_numero_da_propria_org' using errcode = '22023';
    end if;

    if not coalesce(p_confirma_contato, false) and exists (
         select 1 from public.contacts c
          where c.organization_id = p_org
            and c.phone_number is not null
            and regexp_replace(c.phone_number, '\D', '', 'g') = any (v_variantes)) then
      raise exception 'aviso_de_agendamento_numero_de_cliente' using errcode = '22023';
    end if;
  end if;

  if v_grupo is not null and v_grupo !~ '^[0-9-]+@g\.us$' then
    raise exception 'aviso_de_agendamento_grupo_invalido' using errcode = '22023';
  end if;

  select * into v_antes from public.config_aviso_de_agendamento where organization_id = p_org for update;

  insert into public.config_aviso_de_agendamento
    (organization_id, usa_numero_do_aviso_de_caso, channel_session_id, telefone_destino, grupo_destino, ligado, criado_por, atualizado_por)
  values
    (p_org, v_usa, v_channel, v_telefone, v_grupo, coalesce(p_ligado, false), v_criador, v_criador)
  on conflict (organization_id) do update
    set usa_numero_do_aviso_de_caso = excluded.usa_numero_do_aviso_de_caso,
        channel_session_id          = excluded.channel_session_id,
        telefone_destino            = excluded.telefone_destino,
        grupo_destino               = excluded.grupo_destino,
        ligado                      = excluded.ligado,
        atualizado_por              = v_criador,
        updated_at                  = now();

  -- O lembrete antes do horário (o corpo de `fn_definir_lembrete_do_aviso_de_agendamento`, 9326).
  select lembrar_antes, resumo_so_com_agendamento
    into v_antes_lembrava, v_antes_resumo
    from public.config_aviso_de_agendamento
   where organization_id = p_org;
  if p_lembrar_antes is not null then
    update public.config_aviso_de_agendamento
       set lembrar_antes  = coalesce(p_lembrar_antes, false),
           atualizado_por = v_criador,
           updated_at     = now()
     where organization_id = p_org;
  end if;
  -- O resumo das 7h só nos dias com agendamento (o corpo de
  -- `fn_definir_resumo_do_aviso_de_agendamento`, 9434).
  if p_resumo_so_com_agendamento is not null then
    update public.config_aviso_de_agendamento
       set resumo_so_com_agendamento = coalesce(p_resumo_so_com_agendamento, false),
           atualizado_por            = v_criador,
           updated_at                = now()
     where organization_id = p_org;
  end if;

  return jsonb_build_object(
    'trocou_numero', (v_antes.telefone_destino is distinct from v_telefone
                      or v_antes.usa_numero_do_aviso_de_caso is distinct from v_usa),
    'antes_ligado',  coalesce(v_antes.ligado, false),
    'antes_lembrava', coalesce(v_antes_lembrava, false),
    'antes_resumo_so_com_agendamento', coalesce(v_antes_resumo, false)
  );
end;
$$;

comment on function public.fn_mia_aviso_de_agendamento_pela_plataforma(uuid, uuid, boolean, uuid, text, boolean, boolean, text, boolean, boolean) is
  'MIA (9180): o aviso de agendamento (upstream 0753, 9060, 9326, 9434) gravado pelo MCP de plataforma, numa transacao so. O ator e o token de plataforma vivo com implantar_configuracao, cujo criador e admin de plataforma de escopo cheio; o resto e o corpo de fn_definir_aviso_de_agendamento (numero do aviso de caso existente ou numero proprio E.164 numa conexao da empresa nao arquivada, numero de conexao da propria empresa recusado, numero de cliente so com confirmacao, grupo @g.us), de fn_definir_lembrete_do_aviso_de_agendamento e de fn_definir_resumo_do_aviso_de_agendamento (null = nao mexe). Execucao so para service_role.';

revoke all on function public.fn_mia_aviso_de_agendamento_pela_plataforma(uuid, uuid, boolean, uuid, text, boolean, boolean, text, boolean, boolean)
  from public, anon, authenticated;
grant execute on function public.fn_mia_aviso_de_agendamento_pela_plataforma(uuid, uuid, boolean, uuid, text, boolean, boolean, text, boolean, boolean)
  to service_role;

notify pgrst, 'reload schema';

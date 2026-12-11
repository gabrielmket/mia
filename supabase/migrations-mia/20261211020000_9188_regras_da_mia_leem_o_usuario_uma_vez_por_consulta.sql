-- manifest: AS REGRAS DE ACESSO DA MIA LEEM O USUARIO UMA VEZ POR CONSULTA (fusao v1.129 a v1.130, MIA-457). A 9517 do upstream (v1.130, perf(rls), lint `auth_rls_initplan`) envolveu `auth.uid()` em `(select auth.uid())` nas 20 policies DELE, e a invariante dela (tests/invariants/rls-auth-uid-uma-vez-por-consulta.test.ts) varre TODO o `public`: reprovou 28 policies NOSSAS que citavam `auth.uid()` solta, reavaliada a cada linha candidata em vez de virar um InitPlan calculado uma vez. Esta migration reescreve so essas 28 (mia_agenda_microsoft_*, mia_assistente_*, mia_chamados, mia_paineis_usuario*, mia_relatorios*), com `alter policy` (troca so as expressoes; papel, comando e permissividade ficam) e idempotente. Nenhuma expressao foi escrita a mao: cada uma saiu da ultima `create policy` dela no `baseline-mia.sql`, com a troca textual APENAS das 36 chamadas fora de subconsulta, conferida por script (desfeita a troca, a expressao volta igual byte a byte). Semantica identica: `auth.uid()` e STABLE e sem argumento. `fn_is_platform_admin()` fica como esta (a invariante so a cobra nas 20 da 9517). Nenhuma policy do upstream e tocada.
--
-- 9188 · as regras de acesso da MIA leem o usuário uma vez por consulta
--
-- Só objeto NOSSO (docs/FORK-MIA.md, regra 3): as policies das tabelas `mia_*`.
-- `alter policy` e não drop/create porque o baseline-mia roda a cada implantação
-- e uma regra que some no meio do caminho amplia o acesso (MIA-354).

alter policy mia_agenda_microsoft_calendarios_dono_ou_gerente on public.mia_agenda_microsoft_calendarios
  using (
    public.fn_is_platform_admin()
    or ((organization_id in (select public.fn_user_org_ids()))
        and exists (
          select 1 from public.mia_agenda_microsoft_conexoes c
           where c.id = conexao_id
             and (c.user_id = (select auth.uid()) or public.fn_role_at_least(c.organization_id, 'manager'))
        ))
  );

alter policy mia_agenda_microsoft_conexoes_dono_ou_gerente on public.mia_agenda_microsoft_conexoes
  using (
    public.fn_is_platform_admin()
    or ((organization_id in (select public.fn_user_org_ids()))
        and (user_id = (select auth.uid()) or public.fn_role_at_least(organization_id, 'manager')))
  );

alter policy "mia_assistente_conversas_insert" on public.mia_assistente_conversas
  with check (
    organization_id in (select public.fn_user_org_ids())
    and user_id = (select auth.uid())
    and origem = 'pergunta'
  );

alter policy "mia_assistente_conversas_select" on public.mia_assistente_conversas
  using (
    organization_id in (select public.fn_user_org_ids())
    and user_id = (select auth.uid())
  );

alter policy "mia_assistente_conversas_update" on public.mia_assistente_conversas
  using (
    organization_id in (select public.fn_user_org_ids())
    and user_id = (select auth.uid())
  )
  with check (
    organization_id in (select public.fn_user_org_ids())
    and user_id = (select auth.uid())
  );

alter policy "mia_assistente_mensagens_insert" on public.mia_assistente_mensagens
  with check (
    organization_id in (select public.fn_user_org_ids())
    and user_id = (select auth.uid())
    and tipo in ('pergunta', 'resposta')
    and exists (
      select 1 from public.mia_assistente_conversas c
       where c.id = conversa_id
         and c.organization_id = mia_assistente_mensagens.organization_id
         and c.user_id = (select auth.uid())
    )
  );

alter policy "mia_assistente_mensagens_select" on public.mia_assistente_mensagens
  using (
    organization_id in (select public.fn_user_org_ids())
    and user_id = (select auth.uid())
  );

alter policy "mia_assistente_mensagens_update" on public.mia_assistente_mensagens
  using (
    organization_id in (select public.fn_user_org_ids())
    and user_id = (select auth.uid())
  )
  with check (
    organization_id in (select public.fn_user_org_ids())
    and user_id = (select auth.uid())
  );

alter policy "mia_assistente_preferencias_insert" on public.mia_assistente_preferencias
  with check (
    organization_id in (select public.fn_user_org_ids())
    and user_id = (select auth.uid())
  );

alter policy "mia_assistente_preferencias_select" on public.mia_assistente_preferencias
  using (
    organization_id in (select public.fn_user_org_ids())
    and user_id = (select auth.uid())
  );

alter policy "mia_assistente_preferencias_update" on public.mia_assistente_preferencias
  using (
    organization_id in (select public.fn_user_org_ids())
    and user_id = (select auth.uid())
  )
  with check (
    organization_id in (select public.fn_user_org_ids())
    and user_id = (select auth.uid())
  );

alter policy "mia_assistente_propostas_insert" on public.mia_assistente_propostas
  with check (
    organization_id in (select public.fn_user_org_ids())
    and public.fn_role_at_least(organization_id, 'agent')
    and (conversa_id is null or exists (
      select 1 from public.mia_assistente_conversas c
       where c.id = conversa_id
         and c.organization_id = mia_assistente_propostas.organization_id
         and c.user_id = (select auth.uid())
    ))
  );

alter policy "mia_assistente_propostas_select" on public.mia_assistente_propostas
  using (
    organization_id in (select public.fn_user_org_ids())
    and (
      public.fn_role_at_least(organization_id, 'manager')
      or (criada_por = (select auth.uid()) and public.fn_role_at_least(organization_id, 'agent'))
    )
  );

alter policy "mia_assistente_trilhas_insert" on public.mia_assistente_trilhas
  with check (
    organization_id in (select public.fn_user_org_ids())
    and user_id = (select auth.uid())
  );

alter policy "mia_assistente_trilhas_select" on public.mia_assistente_trilhas
  using (
    organization_id in (select public.fn_user_org_ids())
    and (user_id = (select auth.uid()) or public.fn_role_at_least(organization_id, 'manager'))
  );

alter policy "mia_assistente_trilhas_update" on public.mia_assistente_trilhas
  using (
    organization_id in (select public.fn_user_org_ids())
    and user_id = (select auth.uid())
  )
  with check (
    organization_id in (select public.fn_user_org_ids())
    and user_id = (select auth.uid())
  );

alter policy "mia_chamados_insert" on public.mia_chamados
  with check (
    organization_id in (select public.fn_user_org_ids())
    and (conversa_id is null or exists (
      select 1 from public.mia_assistente_conversas c
       where c.id = conversa_id
         and c.organization_id = mia_chamados.organization_id
         and c.user_id = (select auth.uid())
    ))
  );

alter policy "mia_chamados_select" on public.mia_chamados
  using (
    organization_id in (select public.fn_user_org_ids())
    and (user_id = (select auth.uid()) or public.fn_role_at_least(organization_id, 'admin'))
  );

alter policy "mia_paineis_usuario_delete" on public.mia_paineis_usuario
  using (
    organization_id in (select public.fn_user_org_ids())
    and (created_by = (select auth.uid())
         or (compartilhado and public.fn_role_at_least(organization_id, 'admin')))
  );

alter policy "mia_paineis_usuario_insert" on public.mia_paineis_usuario
  with check (
    organization_id in (select public.fn_user_org_ids())
    and created_by = (select auth.uid())
  );

alter policy "mia_paineis_usuario_select" on public.mia_paineis_usuario
  using (
    organization_id in (select public.fn_user_org_ids())
    and (created_by = (select auth.uid()) or compartilhado)
  );

alter policy "mia_paineis_usuario_update" on public.mia_paineis_usuario
  using (
    organization_id in (select public.fn_user_org_ids())
    and (created_by = (select auth.uid())
         or (compartilhado and public.fn_role_at_least(organization_id, 'admin')))
  )
  with check (
    organization_id in (select public.fn_user_org_ids())
    and (created_by = (select auth.uid()) or public.fn_role_at_least(organization_id, 'admin'))
  );

alter policy "mia_paineis_usuario_itens_escrita" on public.mia_paineis_usuario_itens
  using (
    organization_id in (select public.fn_user_org_ids())
    and exists (
      select 1 from public.mia_paineis_usuario p
       where p.id = mia_paineis_usuario_itens.painel_id
         and (p.created_by = (select auth.uid())
              or (p.compartilhado and public.fn_role_at_least(p.organization_id, 'admin'))))
  )
  with check (
    organization_id in (select public.fn_user_org_ids())
    and exists (
      select 1 from public.mia_paineis_usuario p
       where p.id = mia_paineis_usuario_itens.painel_id
         and (p.created_by = (select auth.uid())
              or (p.compartilhado and public.fn_role_at_least(p.organization_id, 'admin'))))
    and (relatorio_id is null
         or exists (select 1 from public.mia_relatorios r where r.id = mia_paineis_usuario_itens.relatorio_id))
  );

alter policy "mia_relatorios_delete" on public.mia_relatorios
  using (
    organization_id in (select public.fn_user_org_ids())
    and (created_by = (select auth.uid())
         or (compartilhado and public.fn_role_at_least(organization_id, 'admin')))
  );

alter policy "mia_relatorios_insert" on public.mia_relatorios
  with check (
    organization_id in (select public.fn_user_org_ids())
    and created_by = (select auth.uid())
  );

alter policy "mia_relatorios_select" on public.mia_relatorios
  using (
    organization_id in (select public.fn_user_org_ids())
    and (created_by = (select auth.uid()) or compartilhado)
  );

alter policy "mia_relatorios_update" on public.mia_relatorios
  using (
    organization_id in (select public.fn_user_org_ids())
    and (created_by = (select auth.uid())
         or (compartilhado and public.fn_role_at_least(organization_id, 'admin')))
  )
  with check (
    organization_id in (select public.fn_user_org_ids())
    and (created_by = (select auth.uid()) or public.fn_role_at_least(organization_id, 'admin'))
  );

alter policy "mia_relatorios_exportacoes_insert" on public.mia_relatorios_exportacoes
  with check (
    organization_id in (select public.fn_user_org_ids())
    and public.fn_role_at_least(organization_id, 'manager')
    and user_id = (select auth.uid())
  );

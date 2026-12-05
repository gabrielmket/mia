/**
 * 9180 · OS AVISOS DA EQUIPE PELA PLATAFORMA — as funções do fork
 * `fn_mia_aviso_de_caso_pela_plataforma` e `fn_mia_aviso_de_agendamento_pela_plataforma`,
 * no Postgres de verdade (MIA-469).
 *
 * ─── O que se mede, e por quê ───────────────────────────────────────────────
 *
 * 1. CONTROLE NEGATIVO: as portas do upstream (`fn_definir_aviso_de_caso` e
 *    `fn_definir_resumo_do_aviso_de_agendamento`) RECUSAM o ator do MCP de
 *    plataforma: sem sessão de admin membro. É por isso que a 9180 existe.
 * 2. Com um token de plataforma vivo, que carrega `implantar_configuracao` e foi
 *    criado por um admin de plataforma de escopo cheio, o aviso de caso é gravado
 *    com o criador do token como autor, e o WhatsApp da pessoa da equipe com a
 *    régua do #3935 (chave ausente não mexe, `null` apaga).
 * 3. O corpo copiado recusa com as mensagens do upstream: telefone torto, modo
 *    inventado, conexão arquivada ou de outra empresa, número de conexão da
 *    própria empresa, número de cliente sem confirmação (e grava com ela).
 * 4. O aviso de agendamento: exige o número do aviso de caso quando o usa, grava
 *    o resumo das 7h e o lembrete na mesma transação, e `null` não mexe neles.
 *    O que nasce desligado continua desligado.
 * 5. O ator: token sem a operação, revogado, vencido, ou cujo criador deixou de
 *    ser admin de plataforma, é recusado (42501). E só o `service_role` executa.
 *
 * Organização própria (namespace `a7a7a7a7-`) para não encostar nas fixtures
 * dos outros arquivos. Nenhum dado de cliente real: a Academia Alfa e a Ana
 * Exemplo são inventadas, e os telefones usam o DDD 00.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { lastLine, sql } from "./gov-helpers";

const ORG = "a7a7a7a7-0000-4000-8000-000000000001";
const OUTRA_ORG = "a7a7a7a7-0000-4000-8000-000000000002";
const ADMIN_DA_PLATAFORMA = "a7a7a7a7-1111-4000-8000-000000000001"; // cria o token; NÃO é membro da empresa
const EX_ADMIN = "a7a7a7a7-1111-4000-8000-000000000002";
const ANA = "a7a7a7a7-1111-4000-8000-000000000003"; // agent, a Ana Exemplo
const BRUNO = "a7a7a7a7-1111-4000-8000-000000000004"; // agent

const TOKEN_VIVO = "a7a7a7a7-2222-4000-8000-000000000001";
const TOKEN_SEM_MONTAR = "a7a7a7a7-2222-4000-8000-000000000002";
const TOKEN_REVOGADO = "a7a7a7a7-2222-4000-8000-000000000003";
const TOKEN_VENCIDO = "a7a7a7a7-2222-4000-8000-000000000004";
const TOKEN_DO_EX_ADMIN = "a7a7a7a7-2222-4000-8000-000000000005";

const NUMERO = "a7a7a7a7-3333-4000-8000-000000000001";
const NUMERO_ARQUIVADO = "a7a7a7a7-3333-4000-8000-000000000002";
const NUMERO_ALHEIO = "a7a7a7a7-3333-4000-8000-000000000003";

const TELEFONE_DO_NUMERO = "+5500900009180";
const TELEFONE_DA_EQUIPE = "+5500988889180";
const TELEFONE_DE_CLIENTE = "+5500977779180";
const WHATSAPP_DA_ANA = "+5500966669180";
const WHATSAPP_DO_BRUNO = "+5500955559180";

function txt(v: string | null): string {
  return v === null ? "null" : `'${v}'`;
}

function falha(err: unknown): string {
  return ((err as { stderr?: string }).stderr ?? "").replace(/\s+/g, " ");
}

/** A cópia do aviso de caso, como o MCP chama: `service_role`. */
function casoPelaPlataforma(
  token: string,
  o: { telefone?: string; canal?: string | null; ligado?: boolean; modo?: string; confirma?: boolean; responsaveis?: string | null; org?: string } = {},
): { ok: boolean; saida: string } {
  try {
    const saida = sql(`
      set role service_role;
      select public.fn_mia_aviso_de_caso_pela_plataforma(
        '${o.org ?? ORG}', '${token}', ${o.canal === undefined ? `'${NUMERO}'` : txt(o.canal)}, '${o.telefone ?? TELEFONE_DA_EQUIPE}',
        'Equipe', ${o.ligado === true}, ${o.confirma === true}, false, '${o.modo ?? "fixo"}',
        ${o.responsaveis ?? "null"}, null);
    `);
    return { ok: true, saida: lastLine(saida) };
  } catch (err) {
    return { ok: false, saida: falha(err) };
  }
}

/** A cópia do aviso de agendamento, como o MCP chama. */
function agendaPelaPlataforma(
  token: string,
  o: { usa?: boolean; canal?: string | null; telefone?: string | null; ligado?: boolean; lembrar?: boolean | null; resumo?: boolean | null } = {},
): { ok: boolean; saida: string } {
  const bool = (v: boolean | null | undefined) => (v === null || v === undefined ? "null" : String(v));
  try {
    const saida = sql(`
      set role service_role;
      select public.fn_mia_aviso_de_agendamento_pela_plataforma(
        '${ORG}', '${token}', ${o.usa ?? true}, ${txt(o.canal ?? null)}, ${txt(o.telefone ?? null)},
        ${o.ligado === true}, false, null, ${bool(o.lembrar)}, ${bool(o.resumo)});
    `);
    return { ok: true, saida: lastLine(saida) };
  } catch (err) {
    return { ok: false, saida: falha(err) };
  }
}

function linhaDoCaso(): string {
  return lastLine(
    sql(`
      select coalesce((
        select coalesce(channel_session_id::text, 'NULL') || '|' || telefone_destino || '|' || ligado || '|' || destino_modo || '|' ||
               coalesce(criado_por::text, 'NULL') || '|' || coalesce(atualizado_por::text, 'NULL')
          from public.config_aviso_de_caso where organization_id = '${ORG}'
      ), 'SEM AVISO');
    `),
  );
}

function linhaDaAgenda(): string {
  return lastLine(
    sql(`
      select coalesce((
        select usa_numero_do_aviso_de_caso || '|' || ligado || '|' || lembrar_antes || '|' || resumo_so_com_agendamento || '|' ||
               coalesce(atualizado_por::text, 'NULL')
          from public.config_aviso_de_agendamento where organization_id = '${ORG}'
      ), 'SEM AVISO');
    `),
  );
}

function whatsappDe(usuario: string): string {
  return lastLine(sql(`select coalesce(whatsapp_e164, '<null>') from public.user_organizations where organization_id = '${ORG}' and user_id = '${usuario}';`));
}

describe("9180 · os avisos da equipe pela plataforma", () => {
  beforeAll(() => {
    sql(`
      insert into auth.users (id, email) values
        ('${ADMIN_DA_PLATAFORMA}', 'admin-plataforma-9180@invariant.test'),
        ('${EX_ADMIN}', 'ex-admin-9180@invariant.test'),
        ('${ANA}', 'ana-exemplo-9180@invariant.test'),
        ('${BRUNO}', 'bruno-9180@invariant.test')
      on conflict (id) do nothing;

      insert into public.platform_admins (user_id, granted_by, reason, scope) values
        ('${ADMIN_DA_PLATAFORMA}', '${ADMIN_DA_PLATAFORMA}', 'invariante 9180', 'full'),
        ('${EX_ADMIN}', '${ADMIN_DA_PLATAFORMA}', 'invariante 9180', 'full')
      on conflict (user_id) do nothing;
      update public.platform_admins set revoked_at = null, revoked_by = null, scope = 'full' where user_id = '${ADMIN_DA_PLATAFORMA}';
      update public.platform_admins set revoked_at = now(), revoked_by = '${ADMIN_DA_PLATAFORMA}', revoke_reason = 'saiu'
        where user_id = '${EX_ADMIN}';

      insert into public.platform_api_tokens (id, name, prefix, token_hash, operacoes, created_by, reason, expires_at, revoked_at, revoked_by) values
        ('${TOKEN_VIVO}', 'vivo', 'dskp_918a', '\\x21', '{implantar_configuracao}', '${ADMIN_DA_PLATAFORMA}', 'invariante', null, null, null),
        ('${TOKEN_SEM_MONTAR}', 'sem montar', 'dskp_918b', '\\x22', '{importar_base}', '${ADMIN_DA_PLATAFORMA}', 'invariante', null, null, null),
        ('${TOKEN_REVOGADO}', 'revogado', 'dskp_918c', '\\x23', '{implantar_configuracao}', '${ADMIN_DA_PLATAFORMA}', 'invariante', null, now(), '${ADMIN_DA_PLATAFORMA}'),
        ('${TOKEN_VENCIDO}', 'vencido', 'dskp_918d', '\\x24', '{implantar_configuracao}', '${ADMIN_DA_PLATAFORMA}', 'invariante', now() - interval '1 day', null, null),
        ('${TOKEN_DO_EX_ADMIN}', 'do ex-admin', 'dskp_918e', '\\x25', '{implantar_configuracao}', '${EX_ADMIN}', 'invariante', null, null, null)
      on conflict (id) do nothing;

      insert into public.organizations (id, slug, legal_name, display_name) values
        ('${ORG}', 'academia-alfa-9180', 'Academia Alfa 9180', 'Academia Alfa'),
        ('${OUTRA_ORG}', 'outra-9180', 'Outra 9180', 'Outra 9180')
      on conflict (id) do nothing;
      insert into public.user_organizations (user_id, organization_id, role, accepted_at, whatsapp_e164) values
        ('${ANA}', '${ORG}', 'agent', now(), null),
        ('${BRUNO}', '${ORG}', 'agent', now(), '${WHATSAPP_DO_BRUNO}')
      on conflict (user_id, organization_id) do nothing;

      -- DO + exception e não ON CONFLICT: channel_sessions tem unique DEFERRABLE (phone_per_org).
      do $seed$ begin
        insert into public.channel_sessions (id, organization_id, waha_session_name, webhook_secret_encrypted) values
          ('${NUMERO}', '${ORG}', 'avisos-9180-a', '\\x00'::bytea),
          ('${NUMERO_ARQUIVADO}', '${ORG}', 'avisos-9180-b', '\\x00'::bytea),
          ('${NUMERO_ALHEIO}', '${OUTRA_ORG}', 'avisos-9180-c', '\\x00'::bytea);
      exception when unique_violation then null; end $seed$;
      update public.channel_sessions set phone_number = '${TELEFONE_DO_NUMERO}' where id = '${NUMERO}';
      update public.channel_sessions set archived_at = now() where id = '${NUMERO_ARQUIVADO}';

      insert into public.contacts (id, organization_id, display_name, phone_number) values
        ('a7a7a7a7-4444-4000-8000-000000000001', '${ORG}', 'Cliente Exemplo', '${TELEFONE_DE_CLIENTE}')
      on conflict (id) do nothing;
    `);
  });

  afterAll(() => {
    sql(`
      delete from public.config_aviso_de_agendamento where organization_id in ('${ORG}', '${OUTRA_ORG}');
      delete from public.config_aviso_de_caso where organization_id in ('${ORG}', '${OUTRA_ORG}');
      delete from public.contacts where organization_id in ('${ORG}', '${OUTRA_ORG}');
      delete from public.event_log where organization_id in ('${ORG}', '${OUTRA_ORG}');
      delete from public.channel_sessions where organization_id in ('${ORG}', '${OUTRA_ORG}');
      delete from public.user_organizations where organization_id in ('${ORG}', '${OUTRA_ORG}');
      delete from public.organizations where id in ('${ORG}', '${OUTRA_ORG}');
      delete from public.platform_api_tokens where id in
        ('${TOKEN_VIVO}', '${TOKEN_SEM_MONTAR}', '${TOKEN_REVOGADO}', '${TOKEN_VENCIDO}', '${TOKEN_DO_EX_ADMIN}');
      delete from public.platform_admins where user_id in ('${ADMIN_DA_PLATAFORMA}', '${EX_ADMIN}');
      delete from auth.users where id in ('${ADMIN_DA_PLATAFORMA}', '${EX_ADMIN}', '${ANA}', '${BRUNO}');
    `);
  });

  it("⭐ CONTROLE NEGATIVO: as portas do upstream recusam o ator do MCP de plataforma", () => {
    let caso = "";
    try {
      sql(`
        set role authenticated;
        select set_config('request.jwt.claims', '{"sub":"${ADMIN_DA_PLATAFORMA}","aal":"aal1"}', false);
        select public.fn_definir_aviso_de_caso('${ORG}', '${NUMERO}', '${TELEFONE_DA_EQUIPE}', null, false);
      `);
    } catch (err) {
      caso = falha(err);
    }
    expect(caso).toContain("aviso_de_caso_forbidden");
    let resumo = "";
    try {
      sql(`
        set role authenticated;
        select set_config('request.jwt.claims', '{"sub":"${ADMIN_DA_PLATAFORMA}","aal":"aal1"}', false);
        select public.fn_definir_resumo_do_aviso_de_agendamento('${ORG}', true);
      `);
    } catch (err) {
      resumo = falha(err);
    }
    expect(resumo).toContain("aviso_de_agendamento_forbidden");
    expect(linhaDoCaso()).toBe("SEM AVISO");
  });

  it("o aviso de agendamento que usa o número do aviso de caso exige que ele exista", () => {
    expect(agendaPelaPlataforma(TOKEN_VIVO, { usa: true, resumo: true }).saida).toContain("aviso_de_agendamento_sem_aviso_de_caso");
    expect(linhaDaAgenda()).toBe("SEM AVISO");
  });

  it("⭐ com o token vivo: grava o aviso de caso DESLIGADO, com o criador do token como autor", () => {
    const r = casoPelaPlataforma(TOKEN_VIVO);
    expect(r.ok, r.saida).toBe(true);
    expect(linhaDoCaso()).toBe(`${NUMERO}|${TELEFONE_DA_EQUIPE}|false|fixo|${ADMIN_DA_PLATAFORMA}|${ADMIN_DA_PLATAFORMA}`);
    expect(JSON.parse(r.saida)).toMatchObject({ trocou_numero: true, antes_ligado: false, destino_modo: "fixo" });
  });

  it("o WhatsApp da equipe: a chave ausente não mexe, o número novo grava, o `null` apaga (#3935)", () => {
    const r = casoPelaPlataforma(TOKEN_VIVO, {
      modo: "responsavel",
      responsaveis: `'[{"user_id":"${ANA}","whatsapp":"${WHATSAPP_DA_ANA}"},{"user_id":"${BRUNO}"}]'::jsonb`,
    });
    expect(r.ok, r.saida).toBe(true);
    expect(whatsappDe(ANA)).toBe(WHATSAPP_DA_ANA);
    expect(whatsappDe(BRUNO)).toBe(WHATSAPP_DO_BRUNO);
    expect(casoPelaPlataforma(TOKEN_VIVO, { modo: "responsavel", responsaveis: `'[{"user_id":"${ANA}","whatsapp":null}]'::jsonb` }).ok).toBe(true);
    expect(whatsappDe(ANA)).toBe("<null>");
  });

  it("o corpo copiado recusa com as mensagens do upstream, e nenhuma recusa mexe no que estava", () => {
    const antes = linhaDoCaso();
    expect(casoPelaPlataforma(TOKEN_VIVO, { telefone: "31999990000" }).saida).toContain("aviso_de_caso_telefone_invalido");
    expect(casoPelaPlataforma(TOKEN_VIVO, { modo: "inventado" }).saida).toContain("aviso_de_caso_destino_invalido");
    expect(casoPelaPlataforma(TOKEN_VIVO, { canal: NUMERO_ARQUIVADO }).saida).toContain("aviso_de_caso_canal_invalido");
    expect(casoPelaPlataforma(TOKEN_VIVO, { canal: NUMERO_ALHEIO }).saida).toContain("aviso_de_caso_canal_invalido");
    expect(casoPelaPlataforma(TOKEN_VIVO, { telefone: TELEFONE_DO_NUMERO }).saida).toContain("aviso_de_caso_numero_da_propria_org");
    expect(casoPelaPlataforma(TOKEN_VIVO, { telefone: TELEFONE_DE_CLIENTE }).saida).toContain("aviso_de_caso_numero_de_cliente");
    expect(linhaDoCaso()).toBe(antes);
    // Confirmado, grava; e volta ao número da equipe para os casos seguintes.
    expect(casoPelaPlataforma(TOKEN_VIVO, { telefone: TELEFONE_DE_CLIENTE, confirma: true }).ok).toBe(true);
    expect(casoPelaPlataforma(TOKEN_VIVO).ok).toBe(true);
  });

  it("⭐ o aviso de agendamento: o resumo das 7h e o lembrete na mesma gravação, `null` não mexe, e nasce desligado", () => {
    const r = agendaPelaPlataforma(TOKEN_VIVO, { usa: true, resumo: true, lembrar: true });
    expect(r.ok, r.saida).toBe(true);
    expect(linhaDaAgenda()).toBe(`true|false|true|true|${ADMIN_DA_PLATAFORMA}`);
    expect(JSON.parse(r.saida)).toMatchObject({ antes_ligado: false, antes_lembrava: false, antes_resumo_so_com_agendamento: false });
    // Só o resumo muda: o lembrete fica.
    const s = agendaPelaPlataforma(TOKEN_VIVO, { usa: true, resumo: false, lembrar: null });
    expect(s.ok, s.saida).toBe(true);
    expect(linhaDaAgenda()).toBe(`true|false|true|false|${ADMIN_DA_PLATAFORMA}`);
    expect(JSON.parse(s.saida)).toMatchObject({ antes_lembrava: true, antes_resumo_so_com_agendamento: true });
  });

  it("o aviso de agendamento com número próprio: recusa o número de conexão da empresa e o de cliente sem confirmação", () => {
    expect(agendaPelaPlataforma(TOKEN_VIVO, { usa: false, canal: NUMERO, telefone: TELEFONE_DO_NUMERO }).saida).toContain(
      "aviso_de_agendamento_numero_da_propria_org",
    );
    expect(agendaPelaPlataforma(TOKEN_VIVO, { usa: false, canal: NUMERO, telefone: TELEFONE_DE_CLIENTE }).saida).toContain(
      "aviso_de_agendamento_numero_de_cliente",
    );
    expect(agendaPelaPlataforma(TOKEN_VIVO, { usa: false, canal: NUMERO_ALHEIO, telefone: TELEFONE_DA_EQUIPE }).saida).toContain(
      "aviso_de_agendamento_canal_invalido",
    );
    expect(linhaDaAgenda()).toBe(`true|false|true|false|${ADMIN_DA_PLATAFORMA}`);
  });

  it("o ator: token sem `implantar_configuracao`, revogado, vencido, ou de quem deixou de ser admin de plataforma, é recusado", () => {
    for (const token of [TOKEN_SEM_MONTAR, TOKEN_REVOGADO, TOKEN_VENCIDO, "a7a7a7a7-2222-4000-8000-0000000000ff"]) {
      expect(casoPelaPlataforma(token).saida, token).toContain("aviso_de_caso_sem_token_de_plataforma");
      expect(agendaPelaPlataforma(token).saida, token).toContain("aviso_de_agendamento_sem_token_de_plataforma");
    }
    expect(casoPelaPlataforma(TOKEN_DO_EX_ADMIN).saida).toContain("aviso_de_caso_sem_admin_de_plataforma");
    expect(agendaPelaPlataforma(TOKEN_DO_EX_ADMIN).saida).toContain("aviso_de_agendamento_sem_admin_de_plataforma");
  });

  it("só o `service_role` executa: a sessão autenticada não alcança as duas funções", () => {
    for (const chamada of [
      `public.fn_mia_aviso_de_caso_pela_plataforma('${ORG}', '${TOKEN_VIVO}', '${NUMERO}', '${TELEFONE_DA_EQUIPE}', null, false)`,
      `public.fn_mia_aviso_de_agendamento_pela_plataforma('${ORG}', '${TOKEN_VIVO}', true, null, null, false)`,
    ]) {
      let erro = "";
      try {
        sql(`
          set role authenticated;
          select set_config('request.jwt.claims', '{"sub":"${ANA}"}', false);
          select ${chamada};
        `);
      } catch (err) {
        erro = falha(err);
      }
      expect(erro).toMatch(/permission denied for function fn_mia_aviso_de_(caso|agendamento)_pela_plataforma/);
    }
  });
});

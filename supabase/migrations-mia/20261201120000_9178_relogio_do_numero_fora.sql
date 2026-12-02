-- manifest: O RELÓGIO DO NÚMERO FORA (MIA-440). Em 01/12/2026 o WhatsApp subiu a versão mínima do WhatsApp Web, os números por QR caíram todos juntos e nenhum mostrava QR; a `/api/v1/health` seguiu verde e ninguém foi avisado. Para a saúde dizer "vários caíram juntos" e "este está em laço sem QR", falta saber DESDE QUANDO cada número está fora do `WORKING`: o `last_status_change_at` do upstream é a idade do status ATUAL, e um laço `STARTING` ↔ `FAILED` o reinicia a cada volta. Duas colunas NOSSAS em `channel_sessions`: `mia_fora_desde timestamptz` (quando o status saiu de `WORKING`; nulo enquanto está de pé) e `mia_qr_no_episodio boolean not null default false` (o número mostrou QR desde que caiu: aí há gente no celular, e não é a versão recusada). O gatilho NOSSO `trg_mia_relogio_do_numero_fora` (BEFORE INSERT OR UPDATE OF status, `fn_mia_relogio_do_numero_fora`, sem definer) mantém as duas: `WORKING` fecha o relógio e limpa a marca; qualquer outro status abre o relógio se estiver fechado (nunca o move) e `SCAN_QR_CODE` acende a marca. Pega todo escritor do status (webhook, reconciliador do worker, vigia `channel-health`, telas) na MESMA instrução, sem escrita a mais (#3695). Sem preenchimento das linhas que já existem: a saúde usa o `last_status_change_at` quando o relógio está vazio. Nenhuma função, gatilho ou coluna do upstream é tocada. Só aditiva, idempotente. Lida pela `/api/v1/health` (bloco `canais`, só contagens; `lib/channels/numeros-por-qr-na-saude.ts`). Provado em tests/invariants/relogio-do-numero-fora.test.ts.
--
-- 9178 · o relógio do número fora
--
-- Coluna e gatilho NOSSOS (`mia_*`) numa tabela do upstream: estender, nunca
-- redefinir (docs/FORK-MIA.md, regra 3). docs/fork/whatsapp-por-qr.md.

alter table public.channel_sessions
  add column if not exists mia_fora_desde timestamptz;

alter table public.channel_sessions
  add column if not exists mia_qr_no_episodio boolean not null default false;

comment on column public.channel_sessions.mia_fora_desde is
  'MIA (9178): quando o status saiu de WORKING. Nulo enquanto o numero esta de pe. Mantido pelo gatilho trg_mia_relogio_do_numero_fora; nao anda quando o status troca entre dois estados de fora (o laco STARTING/FAILED).';

comment on column public.channel_sessions.mia_qr_no_episodio is
  'MIA (9178): o numero mostrou QR (SCAN_QR_CODE) desde que saiu de WORKING. Volta a false quando ele volta.';

create or replace function public.fn_mia_relogio_do_numero_fora()
returns trigger
language plpgsql
set search_path = ''
as $f$
begin
  if new.status = 'WORKING' then
    new.mia_fora_desde := null;
    new.mia_qr_no_episodio := false;
    return new;
  end if;
  -- Abre, nunca move: o relógio é do episódio, não do status.
  if new.mia_fora_desde is null then
    new.mia_fora_desde := now();
  end if;
  if new.status = 'SCAN_QR_CODE' then
    new.mia_qr_no_episodio := true;
  end if;
  return new;
end
$f$;

comment on function public.fn_mia_relogio_do_numero_fora() is
  'MIA (9178): o relogio do numero fora. WORKING fecha o relogio e limpa a marca do QR; qualquer outro status abre o relogio se estiver fechado (nunca o move); SCAN_QR_CODE acende a marca.';

revoke all on function public.fn_mia_relogio_do_numero_fora() from public;
revoke execute on function public.fn_mia_relogio_do_numero_fora() from anon, authenticated;

drop trigger if exists trg_mia_relogio_do_numero_fora on public.channel_sessions;
create trigger trg_mia_relogio_do_numero_fora
  before insert or update of status on public.channel_sessions
  for each row execute function public.fn_mia_relogio_do_numero_fora();

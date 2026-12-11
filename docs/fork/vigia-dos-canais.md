# O batimento do vigia dos canais

**Tarefa:** MIA-154 (saída da MIA-152). **Migration:** 9168.

## O que responde

"O vigia dos números passou, e quando?" O vigia é o cron `channel-health`
(`app/api/v1/cron/channel-health/route.ts`, do upstream), que a cada 5 min pergunta ao
transporte se cada número está de pé. Numa rodada estável (todo número `WORKING`,
contador do anti-pisco em zero) ele não escreve nada, de propósito: a rodada comum não
paga uma escrita por sessão. Por isso ninguém tinha como saber se ele tinha rodado.

Em 23/11 a ronda leu `channel_sessions.last_health_check_at` e concluiu que a checagem
estava parada desde 19/11. Aquela coluna é da tela de Conexões, não do vigia, e o vigia
estava rodando (MIA-152).

## Como funciona

1. No fim de cada rodada, o vigia chama `registrarBatimento(admin, "channel-health", resumo)`
   (`lib/cron/batimento.ts`). A função faz `upsert` de uma linha em
   `public.mia_batimentos_de_cron` (`rota` é a chave): `ultima_rodada_em` e o `resumo` da
   rodada, que é a mesma resposta da rota (`sessoes`, `verificadas`, `ignoradas` e os
   desfechos). Só contagens, nunca id, nome ou telefone.
2. A `GET /api/v1/health` lê a linha do vigia pelo PostgREST do servidor, com o
   `service_role` (o mesmo caminho do carimbo do schema e do bloco `backup`), e responde:

   ```json
   "vigia_dos_canais": { "ultima_rodada_em": "2026-11-23T22:40:00.000Z", "em_dia": true }
   ```

| `em_dia` | quando |
|---|---|
| `true` | bateu há menos de 15 min (três batidas do agendamento de 5 min) |
| `false` | bateu há mais de 15 min, ou nunca bateu (`ultima_rodada_em: null`) |
| `null` | não se sabe: a tabela não existe (`motivo: "sem_tabela"`), a leitura falhou (`falha_de_leitura`) ou o servidor não tem a URL e a chave (`nao_configurado`) |

Um monitor trata `em_dia !== true` como problema, igual ao bloco `backup`.

**O bloco não muda o `status` da saúde nem o HTTP.** O passo 1 do trem de implantação lê
só `status` e `schema`, e um vigia atrasado não impede o produto de atender.

**O batimento nunca derruba o vigia.** Falhou a escrita (tabela ainda não criada, rede,
permissão), vira `logger.warn("[batimento] não gravou")` com a rota, e a rodada responde
o que responderia.

## O que ele NÃO cobre

- **A saída ociosa não bate o ponto.** Sem nenhum número ativo (não arquivado), o vigia
  sai pelo portão do piso ocioso (`recursoOcioso("canal_vigiado")`) antes de tocar o
  banco. Essa é uma regra do upstream (#3731), provada em
  `tests/unit/piso-ocioso-das-filas.test.ts`, que exige **zero** `from()` nessa saída. Gravar
  o batimento ali quebraria a regra. Consequência: numa instalação sem número ativo, o
  batimento para e a `/health` diz `em_dia: false`. Na produção da MIA há números, então
  isso não acontece. Se acontecer, `em_dia: false` é verdade: não há nada sendo vigiado.
- **A consulta das sessões que falha não bate o ponto.** A rota responde 500 e o vigia não
  rodou de fato.
- **Os outros crons.** A tabela é por rota, e estender a outro cron é uma chamada a
  `registrarBatimento` com outra rota, sem migration. Fica para a dívida técnica, se este
  der certo.

## O número por QR que não recebe a tempo (MIA-648)

**Tarefa:** MIA-648 (saída da MIA-647). **Migration:** 9182.

**O defeito.** Um número por QR seguiu `WORKING` e, desde 02/12/2026, recebeu todas as
mensagens dos clientes de 14 a 18 h depois. Nada avisou: o transporte dizia `WORKING` e o
"não recebe" (`numero_nao_recebe_mensagens`) só existia no canal oficial, onde quem informa
é a plataforma.

**A régua** (`lib/channels/entrada-atrasada.ts`). Na sonda do vigia, depois do
`checkHealth`, para número por QR de pé e sem outro defeito: lê as entradas que chegaram nas
últimas **48 h** (`messages`, `direction = 'inbound'`, por `created_at`, sem o histórico
importado) e compara `sent_at` (a hora do WhatsApp) com `created_at` (a hora em que chegou
aqui).

| situação | o que a sonda devolve |
|---|---|
| 3 ou mais entradas na janela, todas com mais de **30 min** de atraso | `detail: numero_nao_recebe_mensagens` (acusa) |
| defeito já gravado e nenhuma entrada da janela em dia (mesmo menos de 3) | segue acusando |
| alguma entrada em dia, ou janela sem entrada | nada (o vigia limpa o motivo que ele gravou) |
| a leitura falhou | `defeitosSemMedida: ["nao_recebe"]` (não acusa nem solta) |

Por que 3: com 1 ou 2, uma queda única de verdade (o celular sem bateria uma noite) entrega
tudo atrasado de uma vez e acusaria um número que já voltou. O número medido recebia 2,4
entradas por dia e seria acusado em cerca de um dia. Por que 30 min: a reconexão normal do
motor (o ciclo de 50 min) entrega o que ficou no meio em segundos.

Daí em diante o caminho é o que já existia: `motivoParaGravar` grava o motivo em
`status_reason`, o cartão de Conexões mostra "Atenção" e a Central abre o crítico
`channel_number_alert` do episódio `NAO_RECEBE`, que fecha sozinho quando a sonda volta limpa.
Só os textos mudam no número por QR (o oficial segue dizendo "A Meta informa…"): o corpo do
aviso (`entradaAtrasada`, trocado por `textoDaEntradaAtrasada` em `avisoDaConexao`) e a
frase do cartão (`oficial` em `DefeitoDoNumero`).

**O webhook de status não fecha o aviso.** O `session.status` do número por QR passa
`defeitosSemMedida: ["nao_recebe"]` e o motivo gravado para `sincronizarSaudeDaConexao`. Sem
isso, cada reconexão de 50 min (`WORKING` de novo) fechava o "não recebe" e a varredura
seguinte abria outro. Em contrapartida, a regra "defeito sem medida não fecha" deixou de
segurar episódio de QUEDA (`STOPPED`, `FAILED`, QR, `STARTING` preso): a volta a `WORKING`
mede e desmente a queda, então fecha (`quedaDesmentida`, em `entrada-atrasada.ts`). Os outros
episódios (o do próprio defeito, `UNREACHABLE`) seguem segurados como no upstream.

**A ordem dos eventos de status** (`lib/waha/ordem-do-status.ts`, migration 9182). Em 04/12
o WAHA reenviou fora de ordem (o `STARTING` velho chegou depois do `WORKING` novo e ficou
gravado). Agora `handleSessionStatus`:

- grava a hora do evento (`timestamp` do envelope, em ms) em
  `channel_sessions.mia_status_do_evento_em`, no mesmo UPDATE do status;
- ignora inteiro (status, carimbo e aviso) o evento com hora anterior à gravada, e confere
  de novo no UPDATE (`or(col.is.null,col.lte.<hora>)`) para dois eventos processados juntos;
- regrava `last_status_change_at` só quando o status muda, comparando com o status do banco
  (a leitura feita ali mesmo, não a linha que a rota guarda por 30 s). O upstream fez o
  mesmo na v1.136 (#5522); ao fundir, fica uma versão só.

Evento sem hora segue como antes. O ciclo de 50 min do WAHA não muda: é reconexão de verdade
e continua sendo gravado.

**Onde mora (MIA-686).** As regras estão nos nossos arquivos e os do upstream só chamam, com
uma marca `FORK MIA` no import: `lib/channels/entrada-atrasada.ts` (`textoDaEntradaAtrasada`,
`quedaDesmentida` e o campo `entradaAtrasada` de `SaudeObservada`, por `declare module`) e
`lib/waha/ordem-do-status.ts` (`eventoDeStatusVelhoIgnorado`, `camposDoStatus`,
`soSeAHoraNaoForMaisVelha`, `gravouNaOrdem`, `motivoGravado`, `defeitosQueOStatusNaoMede`). Ao
fundir a v1.136, o conflito que sobra no `ingest.ts` é a linha de `camposDoStatus` contra o
carimbo do #5522.

Testes: `tests/unit/numero-por-qr-que-nao-recebe-a-tempo.test.ts` (a régua, a sonda e o
webhook que não fecha o aviso), `tests/unit/status-da-sessao-na-ordem.test.ts` (evento velho
ignorado, repetido sem carimbo) e `tests/invariants/hora-do-status-aplicado.test.ts` (a
coluna e o filtro do UPDATE num banco de verdade).

## Banco (9168)

`public.mia_batimentos_de_cron (rota text primary key, ultima_rodada_em timestamptz not null, resumo jsonb)`.
RLS ligado, nenhuma policy, `revoke all` de `public`, `anon` e `authenticated`; só o
`service_role` lê e escreve. A linha é regravada, não acumulada: o histórico dos crons é o
log. Nenhuma função e nenhum gatilho.

Por que no banco, e não no Redis com TTL: o carimbo no Redis some quando ele reinicia, e a
`/health` diria "parado" sobre um vigia que está rodando.

## MCP de plataforma

Não se aplica. O batimento não é função de empresa nem configuração de cliente: é estado da
plataforma, e a leitura é pela `/health` (pública, sem segredo), que o n8n e a ronda já
consultam.

## Testes

- `tests/unit/vigia-dos-canais-bate-o-ponto.test.ts`: a rodada estável grava exatamente um
  batimento e nada mais; o resumo só tem contagens; o batimento que falha (erro ou exceção)
  não muda a resposta e deixa o `warn`; a consulta que falha e a saída ociosa não batem o ponto.
- `app/api/v1/health/health-diz-se-o-vigia-dos-canais-passou.test.ts`: em dia, atrasado, sem
  linha, sem tabela, leitura falhando; o `status` não muda; só a data e o booleano saem.
- `tests/invariants/batimento-dos-crons.test.ts` (banco de verdade): o `upsert` regrava a linha
  da rota; RLS ligado, zero policies, `anon` e `authenticated` sem acesso; a migration roda de
  novo sem erro.

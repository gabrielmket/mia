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

### O número que para de receber (MIA-814, desenho MIA-804)

A régua do atraso solta quando a janela de 48 h fica sem entrada: o número que **para** de
receber ficava de fora. Em 09/12, dois números de cliente estavam `WORKING` e calados havia
horas. A régua irmã (`lib/channels/entrada-calada.ts`) roda dentro de `completarComAEntrada`,
só depois do veredicto "em dia" do atraso, e devolve o mesmo `detail` com `entradaAtrasada`:
mesmo motivo, mesmo aviso, mesmo cartão. **Sem texto novo** (o aviso fala de "mais de 30
minutos de atraso", o que é verdade, e a ação, Reconectar, é a certa; um texto próprio é
proposta ao Gabriel).

- **Quem é medido:** o mesmo número por QR de pé e sem outro defeito; ficam de fora a empresa
  de demonstração (`organizations.demonstracao`) e o número de avisos
  (`channel_sessions.e_numero_de_avisos`).
- **Horas úteis:** de segunda a sábado, das 8h às 20h, no fuso da empresa
  (`organizations.timezone`, lido uma vez por empresa na rodada; inválido cai em
  `America/Sao_Paulo`). Noite, domingo e **feriado nacional** não contam (MIA-820): o
  calendário que o CRM já tem (`HOLIDAYS_BR_ISO`, `lib/lgpd/holidays-br.ts`, o do prazo da
  LGPD, das cadências e do agente), com a data de Brasília. Vale para os fixos (01/01, 21/04,
  01/05, 07/09, 12/10, 02/11, 15/11, 20/11 e 25/12) e para os móveis (Carnaval, Sexta-feira
  Santa, Corpus Christi). Feriado estadual e municipal e horário por empresa
  (`channel_schedules`) contam como dia útil (dívida 37).
- **Início do silêncio:** o mais recente entre a última entrada de verdade (sem
  `metadata.historico_importado`) e a volta da última queda depois dela (`quedasDosEventos`:
  saída de `WORKING` de 5 min ou mais, então o ciclo de 50 min não zera). Nunca
  `last_status_change_at`, que o webhook regrava a cada reconexão.
- **Normal do número:** as lacunas entre entradas seguidas, em horas úteis, nos **14 dias
  antes da última entrada** (o número morto há 20 dias segue tendo normal). Menos de **10
  lacunas**: sem normal, não acusa.
- **Limiar:** 2 × o p90 das lacunas, com **piso de 10 h** e **teto de 24 h** úteis.

| situação | o que a sonda devolve |
|---|---|
| horas úteis caladas ≥ limiar | `detail: numero_nao_recebe_mensagens`, `entradaAtrasada: true` |
| primeira entrada em dia | nada (solta; se chegou atrasada, a régua do atraso segue acusando) |
| número sai de `WORKING` | a queda segue o caminho dela; na volta, o silêncio recomeça |
| a leitura falhou (ou lançou) | `defeitosSemMedida: ["nao_recebe"]` (não acusa nem solta) |

**Por que injetada.** `entrada-atrasada.ts` vai ao navegador junto com `health.ts` (um
componente "use client" importa `STATUS_SAUDAVEL`), e `quedasDosEventos` mora em módulo de
servidor. Por isso a rota do vigia passa `medirSilencio` como último argumento de
`completarComAEntrada`, na mesma chamada que já existia; quem não passa fica só com o atraso.

**Banco:** três leituras por número de pé a cada rodada (a última entrada; as entradas dos 14
dias antes dela, só `created_at`, teto de 3000; os eventos `channel_session.status_changed`
desde 24 h antes dela, teto de 1000), mais duas por empresa a cada 4 min (fuso e demonstração;
número de avisos). Sem migration e sem estado novo: o vigia recalcula a cada rodada.

**Medir o ruído:** cada acusação deixa uma linha `[entrada-calada]` no log com `motivo:
"silencio"`, os 8 primeiros caracteres do id da sessão, o limiar e as horas caladas, sem
telefone. Na primeira rodada depois da implantação, os 3 números medidos em 09/12 (os 2 de
cliente da MIA-548 e o da nossa empresa) já passam do limiar.

Testes: `tests/unit/numero-por-qr-calado-fora-do-normal.test.ts` (os 11 casos do desenho, a
leitura e a sonda), `tests/unit/numero-por-qr-que-nao-recebe-a-tempo.test.ts` (a régua, a
sonda, a rota com o número calado e o webhook que não fecha o aviso), `tests/unit/status-da-sessao-na-ordem.test.ts` (evento velho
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

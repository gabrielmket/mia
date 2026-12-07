# O WhatsApp por QR: a imagem fixada, a versão viva e o aviso da queda em massa

**Tarefa:** MIA-440 (saída da MIA-438); a troca para a 2026.11.1 é da MIA-674. **Migration:** 9181.

## O que aconteceu

Em 01/12/2026, por volta de 00:15 a 00:25 UTC, o WhatsApp subiu a versão mínima do WhatsApp Web.
A imagem da produção (`latest-2026.7.2`) anuncia a 2.3000.1043857760 e passou a levar 405. Os 8
números por QR caíram e nenhum conseguia mostrar QR ("Preparando o código…"). A `/api/v1/health`
seguiu verde, com `waha: ok`: o contêiner respondia, só nenhuma sessão subia. Ninguém foi avisado.

A emergência foi resolvida pondo uma versão fixa (`WAHA_NOWEB_WA_VERSION`) no Environment. Este é o
definitivo, em três partes.

**Por que a 2026.11.1 e não a 2026.10.1 (MIA-674, 07/12).** O NOWEB até a 2026.10.1 (Baileys
7.0.0-rc14 do fork do WAHA) não responde ao `<status>` que o WhatsApp passou a mandar a algumas contas
desde novembro. A sessão segue `WORKING`, mas não recebe mensagem nem `message.ack`, e cai a cada
~50 min com `Stream Errored (ack)`; reiniciar não resolve, porque o WhatsApp reentrega o mesmo
`<status>`. É o devlikeapro/waha#2346, corrigido na 2026.11.1 (publicada em 02/12; o commit
"[WAHA] fix(groups): handle <status> stanza" no fork do Baileys). O upstream foi para a mesma versão
no #5796. O sintoma bate com o da MIA-647 (reconexão a cada ~3.000 s e entrada com horas de atraso)
na 2026.7.2 da produção, cujo Baileys também não tem a correção.

## 1. A imagem fixada por tag e digest

`docker-compose.easypanel.yml`, serviços `waha` e `raio-x-leitor`, com a mesma referência:

```
${WAHA_IMAGE:-devlikeapro/waha:latest-2026.11.1@sha256:10269d02a020472ca6ed6d58a3a7c3a67cae6a551bb45ebdfe3492077121feaf}
```

- O digest é o do índice OCI publicado da variante x86 (`latest-*` só traz linux/amd64), conferido em
  07/12/2026 no Docker Hub (`/v2/repositories/devlikeapro/waha/tags/latest-2026.11.1`) e no registro
  (`docker-content-digest` do manifesto). Bate com o anotado no upstream #5796. A ideia de fixar por
  digest é do upstream #5510.
- **Só amd64.** A produção é amd64: ela já roda a `latest-2026.7.2`, que também só publica
  linux/amd64 (sem variante para outra arquitetura, o `docker pull` falharia). Nunca usar a
  `noweb-arm-*` aqui.
- Tamanho (lido no registro em 07/12): 1,07 GB para baixar (só uma camada pequena em comum com a
  2026.10.1, e a produção não tem a 2026.10.1). Extraída, não medida (a 2026.10.1 dava 2,87 GB). A
  2026.7.2 continua no disco até alguém apagar, e é ela a volta.
- O `${WAHA_IMAGE:-…}` fica: um `WAHA_IMAGE` no Environment vence este padrão.
- O job de QR do e2e (`.github/workflows/e2e.yml`, parte 4) sobe a mesma referência. É ele que prova,
  na CI, que a imagem da produção mostra QR. `tests/unit/waha-da-producao-fixado-e-com-versao-viva.test.ts`
  cobra que os três lugares não divirjam.
- `docker-compose.prod.yml`, `docker-compose.local.yml` e o instalador são do upstream e chegam pela
  fusão quando o #5510 (ou o #5549) for juntado lá.

## 2. A versão do WhatsApp Web buscada a cada início

`WAHA_NOWEB_WA_VERSION: ${WAHA_NOWEB_WA_VERSION:-auto-web}` no `environment` dos dois serviços, na
forma do upstream #5549. O job de QR do e2e usa `auto-web` direto. Lido na doc da NOWEB e no código
do WAHA (`src/core/config/NowebEngineConfigService.ts`, tag 2026.10.1; o arquivo é o mesmo na
2026.11.1, que não está entre os 101 arquivos que mudaram de uma tag para a outra, e as notas da
2026.11.1 não falam do `auto-web`):

- `auto-web` existe desde a 2026.8.1. A 2026.7.2 não o conhece: ela registra "invalid format" e
  segue com a embutida.
- No início do contêiner, o WAHA busca a versão atual do WhatsApp Web (teto de 15 s). Se a busca
  falha, segue com a embutida e registra um aviso. Se a versão buscada for menor que a embutida, vale
  a embutida (a não ser com `WAHA_NOWEB_WA_VERSION_FORCE`, que não usamos).
- A busca é **uma por início do contêiner** (o valor fica guardado no processo). Se o WhatsApp subir
  a mínima com o WAHA de pé, os números caem de novo e **reiniciar o `waha` resolve**. O aviso da
  seção 3 é o que diz que é hora disso.
- **Uma linha no Environment fixa a versão e vence o `auto-web`.** Enquanto a linha
  `WAHA_NOWEB_WA_VERSION=2.3000.1056653580` posta no Environment do EasyPanel na emergência existir,
  é ela que vale. O `auto-web` passa a valer quando o Gabriel apagar essa linha.

## 3. O aviso: números que caem juntos ou ficam em laço sem QR

### O relógio (migration 9181)

O `last_status_change_at` do upstream é a idade do status ATUAL. No laço da versão recusada o número
vai de `STARTING` a `FAILED` e volta, e cada troca reinicia esse carimbo: a idade nunca passa de
minutos. Por isso duas colunas nossas em `channel_sessions`:

| coluna | o que é |
|---|---|
| `mia_fora_desde` | quando o status saiu de `WORKING`. Nulo enquanto o número está de pé. |
| `mia_qr_no_episodio` | o número mostrou QR (`SCAN_QR_CODE`) desde que saiu. Aí há gente no celular, e não é a versão recusada. |

O gatilho `trg_mia_relogio_do_numero_fora` (`BEFORE INSERT OR UPDATE OF status`) mantém as duas:
`WORKING` fecha o relógio e apaga a marca; qualquer outro status abre o relógio se estiver fechado e
**nunca o move**; `SCAN_QR_CODE` acende a marca. Ele pega todo escritor do status (webhook,
reconciliador do worker, vigia `channel-health`, telas) na mesma instrução, sem escrita a mais. Por
isso nenhum código do upstream foi tocado para manter o relógio: o reconciliador tem a regra de uma
escrita só por volta (#3695), e um UPDATE a mais nele a quebraria.

Sem preenchimento das linhas antigas: o número que já estava fora antes da 9181 e não mudou de status
desde então não tem relógio, e a saúde usa o `last_status_change_at` dele.

### O bloco `canais` da saúde

A `GET /api/v1/health` lê os números por QR já pareados (com telefone) e não arquivados e responde,
igual com e sem o segredo:

```json
"canais": {
  "por_qr": 8, "conectados": 0, "fora": 8, "fora_ha_10_min": 8,
  "em_laco_sem_qr": 8, "caidos_juntos": 8, "queda_em_massa": true, "alerta": true
}
```

| campo | quando |
|---|---|
| `fora` | fora do `WORKING` agora, há qualquer tempo (inclui o piscar do deploy) |
| `fora_ha_10_min` | fora há mais de 10 min (a espera do aviso ao cliente) |
| `em_laco_sem_qr` | fora há mais de 10 min, em `STARTING` ou `FAILED`, sem QR no episódio |
| `caidos_juntos` | o maior grupo de quedas (já além dos 10 min) começadas dentro de 15 min umas das outras |
| `queda_em_massa` | `caidos_juntos` chega a 3 (ou a todos, na instalação com menos de 3 números; nunca menos de 2) |
| `alerta` | `queda_em_massa` ou `em_laco_sem_qr > 0`. **É o campo que a ronda trata como problema.** |

Não se sabe (banco não configurado, leitura com erro ou lenta, coluna ainda não criada): todos `null`
e `motivo` (`banco_nao_configurado` ou `falha_de_leitura`). Desconhecido não é "tudo bem".

- **Não muda o `status` da saúde nem o HTTP.** O passo de conferência da implantação lê o `status`,
  e logo depois de todo deploy os números ficam uns 3 minutos `STOPPED` (o app perde o aviso do
  WAHA enquanto os dois sobem; o reconciliador corrige). A espera de 10 min existe para esse piscar
  nunca contar.
- **A rota é pública:** só contagens e booleanos. Telefone, nome, ids e o status de cada número nem
  saem do banco (o "tem telefone" é filtro do PostgREST; a coluna não vem).
- Mora em `lib/channels/numeros-por-qr-na-saude.ts` (a régua, pura; o nome do provedor fica em
  `lib/channels/`) e em `lib/channels/canais-na-saude.ts` (a leitura no PostgREST). Na
  `app/api/v1/health/route.ts` fica só o ponto de ligação, com uma marca: o `import`,
  `canaisNaSaude(withTimeout)` no `Promise.all` e o campo `canais,`.

### Quem age

A ronda de 30 min lê `canais.alerta`. `true` abre a tarefa de Produção. O primeiro passo é ver se o
WhatsApp subiu a versão mínima de novo: com o `auto-web`, reiniciar o serviço `waha` busca a versão
nova. Se não voltar, é outra causa.

## O #5522 do upstream (o webhook zerava o carimbo)

Estava no nosso código: `lib/waha/ingest.ts` regravava `last_status_change_at` em todo
`session.status`, mesmo com o status igual. Num laço de reconexão a idade do status nunca passava do
prazo de 5 min, e nem o aviso de `STARTING` preso nem o restart automático do reconciliador
disparavam. O conserto entrou na .128 pelo MIA-648 (#272): o carimbo só muda quando o status muda,
comparado com o status lido do banco (`docs/fork/vigia-dos-canais.md`). Esta entrega não mexe mais no
`ingest.ts`; o teste que veio do #5528 do upstream, `tests/unit/carimbo-do-status-so-muda-quando-muda.test.ts`,
ficou e passa em cima do conserto do MIA-648.

## O que o código dizia ter medido na 2026.7.2 (e o que a 2026.11.1 muda)

Comparado na fonte do WAHA entre as tags 2026.7.2 e 2026.10.1 (não medido num WAHA rodando: o
contêiner do time não tem Docker, e não há número de teste pareado). O e2e da CI sobe a imagem fixada e
prova o QR.

| onde | o que diz | na 2026.10.1 |
|---|---|---|
| `lib/waha/webhook-auth.ts`, `lib/env.ts` | o WAHA só assina com `WHATSAPP_HOOK_HMAC_KEY` | igual: mesmo nome, mesmo cabeçalho `X-Webhook-Hmac`, sha512 (o código mudou de pasta, `src/modules/waha-webhook/`) |
| `lib/waha/client.ts` `listarConversas` | id como `id` ou `id._serialized`; `@lid`, `@g.us`, `status@broadcast` | `getChats` igual; não medido num número pareado |
| `lib/waha/client.ts` `listarMensagens` | ordena por `sortBy` e filtra por `filter.timestamp.gte` | `getChatMessages` passou a resolver o chat por um gancho de id; o `downloadMedia` deixou de ter padrão `true` na rota e cai no padrão de mídia da instalação. O CRM sempre manda `downloadMedia` explícito, então não muda |
| `lib/waha/client.ts` `baixarMidiaDaMensagem` | `media.url` nula quando não baixou | a 2026.8.2 passou a mandar `media.url: null` sempre que não baixou; o `?? null` de `mediaUrlOf` e do cliente já cobre |
| `lib/waha/client.ts` `definirRecebimentoDeGrupos` | o `PUT` da sessão reinicia sozinho | a rota `PUT` é igual; o reinício não foi medido de novo |
| `lib/channels/publicacao-de-status.ts` | `prepareJidsForStatus`: com lista, vira JID direto | com lista, cada contato passa pelo resolvedor de id do motor (antes era conversão direta) e continua sem consultar o acervo; sem lista, igual (lê os contatos do acervo) |
| `lib/channels/waha-server.ts` | `multipleSessions: "supported"` só na 2026.7.2 | não estendido: na 2026.10.1 fica `"unknown"`. Nada consome o campo (só o `engine` é lido) |

### Da 2026.10.1 para a 2026.11.1 (MIA-674)

Comparado na fonte (`compare/2026.10.1...2026.11.1` do WAHA, 47 commits, e o fork do Baileys de
`f6bf3cf` para `1b20924`, 7 commits), também **sem WAHA rodando**. O e2e da CI sobe a 2026.11.1 e
prova o QR.

| onde | na 2026.11.1 |
|---|---|
| webhook e assinatura (`webhook-auth.ts`, `env.ts`) | nenhum arquivo de webhook mudou |
| `auto-web` (`NowebEngineConfigService.ts`) | não mudou |
| mídia (`mediaUrlOf`, `baixarMidiaDaMensagem`) | o `WAMedia` só trocou o exemplo da doc; no Baileys, a mídia deixa de montar o endereço de download no host provisório `a.whatsapp.net` (#2900). Nada que o CRM leia mudou de forma |
| `sendSeen` (`client.ts`) | campo novo `type` (`read` ou `played`), com padrão `read`: o corpo que mandamos dá o mesmo resultado |
| `listarConversas`, `listarMensagens` | sem mudança nas rotas; o `ack` de mensagem de grupo passa a subir pelo maior recibo dos participantes (#2357) |
| ids de mensagem (`message-id.ts`) | o WAHA passou a ler ids com `_` no meio (`__part__` dos status em lote, só em `status@broadcast`, que o ingest já descarta com rastro) |
| `message.reaction` (`ingest.ts`) | ganhou `_data`; os campos que lemos ficam iguais |
| **status de grupo** (`ingest.ts`, `lib/grupos/ingest.ts`) | **novo:** o status postado num grupo chega como `message` do grupo, com `isGroupStatus: true` (#2350). Nos grupos que a empresa ligou na caixa de entrada, ele aparece como mensagem do grupo. O ingest não olha o campo. Não medido: depende de alguém postar status num grupo |
| `markOnline: false` (#2390) | o NOWEB deixa de ficar "online" quando não deve; não mexemos nisso |
| armazenamento e credenciais | nenhum arquivo de store nem de autenticação do NOWEB mudou no WAHA, e nenhum de autenticação nem do Signal no Baileys (ver o plano de volta) |

## Plano de volta

Imagem 2026.7.2 e a versão fixa de novo no Environment do EasyPanel, sem mexer no resto da compose:

```
WAHA_IMAGE=devlikeapro/waha:latest-2026.7.2
WAHA_NOWEB_WA_VERSION=2.3000.<a versão aceita no dia>
```

(A 2026.7.2 não conhece o `auto-web`; com ele, ela anunciaria a embutida, que leva 405.)

**A volta traz o defeito do `<status>` de volta:** a 2026.7.2 também não tem a correção do #2346, então
os números voltam a ficar sem receber e a cair a cada ~50 min. É volta de emergência, não lugar para ficar.

**Não confirmado por nós** se as sessões gravadas pela 2026.11.1 abrem na 2026.7.2: o contêiner do
time não tem Docker e não há número de teste pareado. O que dá para ler na fonte: da 2026.10.1 para a
2026.11.1 nenhum arquivo de store nem de autenticação do NOWEB mudou no WAHA, e do Baileys da 2026.7.2
(`0124c8f`) para o da 2026.11.1 (`1b20924`), 30 commits, nenhum arquivo de autenticação nem do Signal
mudou. Então a volta da 2026.11.1 tem o mesmo risco que a da 2026.10.1, descrito a seguir.

O que existe é de terceiros e lido na fonte (sobre a 2026.10.1): o upstream #5510 diz ter testado ida e
volta no mesmo volume com sessões **não pareadas** (`SCAN_QR_CODE`) e lido que o fork do Baileys é o mesmo nas duas, com o mesmo formato de escrita das credenciais e só
tabelas novas no store (`CREATE TABLE IF NOT EXISTS`). Sessão pareada (`WORKING`) não foi provada por
ninguém. Se a volta não reabrir as sessões, é QR de novo nos números.

## MCP de plataforma

Não se aplica. A imagem, a versão e o relógio não são configuração de empresa, e o aviso é estado da
plataforma, lido pela `/health` (pública, sem segredo), que a ronda já consulta. O mesmo critério do
batimento do vigia (`vigia-dos-canais.md`).

## Testes

- `lib/channels/numeros-por-qr-na-saude.test.ts`: a noite de 01/12 acende; o piscar do deploy não; um
  número em laço acende sem ser massa; quem mostrou QR não é laço; quedas antigas e separadas não são
  "juntas"; 3 de 8 juntos é massa e 2 não; sem relógio usa o carimbo; leitura que falha é `null`.
- `app/api/v1/health/health-diz-se-os-numeros-por-qr-cairam.test.ts`: o bloco na rota, o `status` e o
  HTTP não mudam, o recorte e as colunas pedidas, nenhum dado que identifique.
- `tests/invariants/relogio-do-numero-fora.test.ts` (banco de verdade): o gatilho abre, não anda no
  laço, fecha na volta, marca o QR, ignora UPDATE sem status, nasce aberto; a função fechada para
  `anon` e `authenticated`.
- `tests/unit/waha-da-producao-fixado-e-com-versao-viva.test.ts`: a compose e o e2e com a mesma
  referência e digest; a compose com `${WAHA_NOWEB_WA_VERSION:-auto-web}` e o e2e com `auto-web`.
- `tests/unit/carimbo-do-status-so-muda-quando-muda.test.ts` (do upstream #5528).

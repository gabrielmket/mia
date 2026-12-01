# O WhatsApp por QR: a imagem fixada, a versão viva e o aviso da queda em massa

**Tarefa:** MIA-440 (saída da MIA-438). **Migration:** 9178.

## O que aconteceu

Em 01/12/2026, por volta de 00:15 a 00:25 UTC, o WhatsApp subiu a versão mínima do WhatsApp Web.
A imagem da produção (`latest-2026.7.2`) anuncia a 2.3000.1043857760 e passou a levar 405. Os 8
números por QR caíram e nenhum conseguia mostrar QR ("Preparando o código…"). A `/api/v1/health`
seguiu verde, com `waha: ok`: o contêiner respondia, só nenhuma sessão subia. Ninguém foi avisado.

A emergência foi resolvida pondo uma versão fixa (`WAHA_NOWEB_WA_VERSION`) no Environment. Este é o
definitivo, em três partes.

## 1. A imagem fixada por tag e digest

`docker-compose.easypanel.yml`, serviços `waha` e `raio-x-leitor`, com a mesma referência:

```
${WAHA_IMAGE:-devlikeapro/waha:latest-2026.10.1@sha256:2fc1787ddbd343ed2e7d59482846d1b22aa5ca134e29aa8d42d0e88c54e24779}
```

- O digest é o do índice OCI publicado da variante x86 (`latest-*` só traz linux/amd64), conferido em
  01/12/2026 no Docker Hub (`/v2/repositories/devlikeapro/waha/tags/latest-2026.10.1`) e no registro
  (`docker-content-digest` do manifesto). É a ideia do upstream #5510, que ainda está em rascunho lá.
- Tamanho (lido no registro em 01/12): 1,07 GB para baixar (nenhuma camada em comum com a 2026.7.2)
  e 2,87 GB extraída. A 2026.7.2 continua no disco até alguém apagar, e é ela a volta.
- O `${WAHA_IMAGE:-…}` fica: um `WAHA_IMAGE` no Environment vence este padrão.
- O job de QR do e2e (`.github/workflows/e2e.yml`, parte 4) sobe a mesma referência. É ele que prova,
  na CI, que a imagem da produção mostra QR. `tests/unit/waha-da-producao-fixado-e-com-versao-viva.test.ts`
  cobra que os três lugares não divirjam.
- `docker-compose.prod.yml`, `docker-compose.local.yml` e o instalador são do upstream e chegam pela
  fusão quando o #5510 (ou o #5549) for juntado lá.

## 2. A versão do WhatsApp Web buscada a cada início

`WAHA_NOWEB_WA_VERSION: ${WAHA_NOWEB_WA_VERSION:-auto-web}` no `environment` dos dois serviços, na
forma do upstream #5549. O job de QR do e2e usa `auto-web` direto. Lido na doc da NOWEB e no código
do WAHA (`src/core/config/NowebEngineConfigService.ts`, tag 2026.10.1):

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

### O relógio (migration 9178)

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

Sem preenchimento das linhas antigas: o número que já estava fora antes da 9178 e não mudou de status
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
  `lib/channels/`) e em `app/api/v1/health/route.ts` (`lerNumerosPorQr`).

### Quem age

A ronda de 30 min lê `canais.alerta`. `true` abre a tarefa de Produção. O primeiro passo é ver se o
WhatsApp subiu a versão mínima de novo: com o `auto-web`, reiniciar o serviço `waha` busca a versão
nova. Se não voltar, é outra causa.

## O #5522 do upstream (o webhook zerava o carimbo)

Estava no nosso código: `lib/waha/ingest.ts` regravava `last_status_change_at` em todo
`session.status`, mesmo com o status igual. Num laço de reconexão a idade do status nunca passava do
prazo de 5 min, e nem o aviso de `STARTING` preso nem o restart automático do reconciliador
disparavam. Trazido do upstream #5528 (aberto lá) com as **mesmas linhas**, para a fusão juntar sem
conflito: o carimbo só muda quando o status muda. Teste: `tests/unit/carimbo-do-status-so-muda-quando-muda.test.ts`
(do #5528).

## O que o código dizia ter medido na 2026.7.2

Comparado na fonte do WAHA entre as tags 2026.7.2 e 2026.10.1 (não medido num WAHA rodando: o
contêiner do time não tem Docker, e não há número de teste pareado). O e2e da CI sobe a 2026.10.1 e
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

## Plano de volta

Imagem 2026.7.2 e a versão fixa de novo no Environment do EasyPanel, sem mexer no resto da compose:

```
WAHA_IMAGE=devlikeapro/waha:latest-2026.7.2
WAHA_NOWEB_WA_VERSION=2.3000.<a versão aceita no dia>
```

(A 2026.7.2 não conhece o `auto-web`; com ele, ela anunciaria a embutida, que leva 405.)

**Não confirmado por nós** se as sessões gravadas pela 2026.10.1 abrem na 2026.7.2: o contêiner do
time não tem Docker e não há número de teste pareado. O que existe é de terceiros e lido na fonte: o
upstream #5510 diz ter testado ida e volta no mesmo volume com sessões **não pareadas** (`SCAN_QR_CODE`)
e lido que o fork do Baileys é o mesmo nas duas, com o mesmo formato de escrita das credenciais e só
tabelas novas no store (`CREATE TABLE IF NOT EXISTS`). Sessão pareada (`WORKING`) não foi provada por
ninguém. Se a volta não reabrir as sessões, é QR de novo nos números.

## MCP de plataforma

A imagem, a versão e o relógio não são configuração de empresa: não têm ferramenta de escrita. O
aviso é estado da plataforma, lido pela `/health` (pública, sem segredo), que a ronda já consulta.

A `/health` diz QUANTOS números estão fora, nunca QUAIS. Para saber qual empresa, a ronda lia
`channel_sessions` com SQL escrito na hora e a chave de serviço. Desde a MIA-458 isso é a ferramenta
de leitura **`plataforma_ver_numeros_fora_do_ar`** (`lib/mcp-plataforma/ferramentas/numeros-fora-do-ar.ts`,
leitura em `lib/channels/numeros-fora-do-ar.ts`):

- **Uma régua só.** O recorte é o da saúde (número por QR, já pareado, não arquivado) e cada número
  passa por `julgarNumeroPorQr`, a mesma função que o bloco `canais` usa para `fora_ha_10_min` e
  `em_laco_sem_qr`. O piscar de todo deploy não aparece, pela mesma espera de 10 min.
- **Só empresas operantes, sem as de demonstração.** O número fora numa empresa cortada sai só na
  contagem `deixados_de_fora`. Pedir uma delas por `organization_id` recusa e diz por quê.
- **Por número:** a empresa (id e nome), o apelido do canal, o telefone só com os 4 últimos dígitos, o
  `estado`, `em_laco_sem_qr`, `fora_desde`, `minutos_fora`, `numero_de_avisos` e `aviso_da_queda`.
- **`aviso_da_queda.saiu`** = a marca `numero_do_cliente_caiu:<sessão>` do aviso da queda (MIA-48) é
  posterior ao começo desta queda. O aviso não sai para `STARTING`, para o número de avisos, nem para
  empresa sem grupo ou com o aviso desligado: aí fica `false`, que é a verdade (o cliente não sabe).
  Uma sessão sem relógio cujo status trocou entre dois estados de fora depois do recado pode dar
  `false` com o recado dado: o carimbo é a melhor idade que existe para ela.
- **Filtros:** `organization_id` e `desde` (ISO 8601; só as quedas começadas a partir dele).
- **Só lê.** Nunca devolve o telefone inteiro nem conversa, e não religa nada: religar sessão parada é
  do `session-reconciler` do worker.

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
- `tests/unit/mcp-de-implantacao-numeros-fora-do-ar.test.ts` (MIA-458): a ferramenta pelo servidor
  inteiro, com dado fictício: demonstração e suspensa fora, telefone cortado, deploy não conta, o
  recado de uma queda anterior não vale, e a lista fecha com a contagem do `canais`.

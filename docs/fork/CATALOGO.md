# Catálogo das funções do fork MIA

Este documento é o roteiro de quem confere se as NOSSAS funções continuam ligadas. Ele é lido
por um agente revisor (ou por uma pessoa) a cada fusão do upstream e a cada PR de função nova.

O defeito que ele existe para pegar é sempre o mesmo: o upstream muda ou cria um caminho, e uma
peça nossa deixa de ser chamada ou é contornada, **sem erro e sem teste vermelho**. Exemplo real
(fusão da v1.107): entrou um arquivo novo do upstream, `lib/cadencias/worker.ts`, que chamava
`sendEmail(` sem `organizationId`. O roteador de e-mail só pergunta se a empresa é de demonstração
quando recebe a organização; sem ela, a cadência mandaria e-mail de verdade a contato fictício.
O conserto foi uma linha (`organizationId: inscricao.organization_id`) e a conferência desta
página existe para esse tipo de linha não escapar de novo.

As regras de convivência com o upstream estão em [`../FORK-MIA.md`](../FORK-MIA.md). Cada função
tem o seu documento em `docs/fork/`; este catálogo aponta para eles e diz **o que conferir**.

## Como usar

**Quando conferir.** Toda fusão do upstream (o agente de fusão e quem revisa) e todo PR que cria
ou muda uma função do fork. Em PR de função nova, a entrada dela neste catálogo entra no mesmo PR.

**Ordem.**

1. As **regras que valem para todas as funções** (seção seguinte). São as que o diff do upstream
   mais quebra, e nenhuma depende de saber qual função foi tocada.
2. Descubra **quais funções o diff toca**: rode a lista de arquivos alterados (abaixo) e procure,
   nas seções por função, os arquivos citados em "Pontos de encaixe".
3. Em cada função tocada, rode as conferências de "Como conferir depois de uma fusão".

Lista dos arquivos que a fusão mexeu, e dos que nasceram nela (`vA` é a versão antes, `vB` a
depois; use o rótulo da tag, por exemplo `v1.107.0`, ou os dois commits):

```bash
git diff --name-only vA vB -- lib app components hooks easypanel .github docker > /tmp/tocados.txt
git diff --name-only --diff-filter=A vA vB -- lib app components hooks > /tmp/novos.txt
node scripts/assinaturas-do-upstream.mjs vA vB HEAD > /tmp/assinaturas.txt
```

O último lista as funções e os tipos exportados do upstream que mudaram de assinatura na faixa
(parâmetro novo, removido ou de outro tipo, retorno trocado, renomeada, campo novo obrigatório)
e o `arquivo:linha` nosso que os usa, primeiro o que provavelmente quebra. Lista também a
assinatura que o fork mudou num arquivo dele (bloco `FORK MIA`) e que código novo do upstream
chama do jeito dele. É leitura do código, sem typecheck: retorno inferido, método de classe e
import por reexportação ficam de fora, e o typecheck da CI continua sendo o juiz. Use como
`vA` a base da fusão (`git merge-base HEAD vB`), não a tag anterior: na 1.107 a base era a
v1.100, e o que mudou entre a .100 e a .106 também quebrou. O `sincronizar-upstream.mjs` já
faz assim. Guardado por `tests/unit/assinaturas-do-upstream.test.ts`.

**Defeito achado.** Corrija no mesmo PR da fusão. Sempre que der, **transforme a conferência em
teste automático** (uma cerca em `tests/unit`, ou uma invariante em `tests/invariants`) e cite o
teste na seção da função: o objetivo é nunca mais depender de olho humano para aquele caso.
Uma cerca nova só reprova padrão que existe de verdade (rode-a contra o defeito antes de
confiar nela). O que ainda depende de conferência manual está marcado com **LACUNA**.

**Como ler os comandos.** `git grep` roda na raiz do repositório, na árvore já fundida.
"Lê só" quer dizer que a ferramenta do MCP de plataforma não grava nada. A empresa de
demonstração é a **Empresa Modelo · Demonstração** (slug `empresa-modelo-demonstracao`); nunca
confira com empresa de cliente real.

---

## Regras que valem para todas as funções

### R1. A trava da empresa de demonstração

Toda saída que chegaria a uma pessoa de verdade tem de passar pela trava da empresa de
demonstração. A marca é a coluna `organizations.demonstracao`; a pergunta é `fn_mia_e_demonstracao`
(`lib/demonstracao/trava.ts`, `travaDaDemonstracao`). A trava **falha fechada**. Detalhes em
[`cliente-modelo.md`](cliente-modelo.md), seção "A trava: o que bloqueia".

Há duas portas, e o defeito é sempre uma saída nova que não passa por nenhuma:

| saída | onde é barrada | o que o diff novo pode contornar |
|---|---|---|
| e-mail (`sendEmail`, roteador) | `lib/email/roteador.ts`, só quando recebe `organizationId` | chamada de `sendEmail(` sem `organizationId`; chamada direta a `lib/email/resend.ts`, `smtp.ts` ou `ses.ts` |
| e-mail das automações | `lib/automation/actions/send-email.ts` (`travaDaDemonstracao`) e o gatilho da 9043 | ação nova de automação que envia por outro caminho |
| mensagem de WhatsApp | a fila de `messages` recusa saída `queued`/`sending` (9010) | envio **sem** passar pela tabela `messages`: chamada direta à API do provedor |
| campanha, broadcast, follow-up, prospecção, lembrete | banco, na mudança de estado (9010) | caminho novo que dispara sem mudar o estado barrado |
| conversões da Meta e do Google | a conexão de conversões não liga na demonstração (9010); as conversões do site, que usam a credencial da variável e não a conexão, perguntam à `travaDaDemonstracao` em `lib/conversoes/site.ts` | consumidor novo que fala com a rede sem ler a conexão |
| agenda externa, push, ligação, servidor MCP externo, webhook de saída | gatilhos da 9010, 9016, 9043 | integração nova com conexão própria |
| e-mail marketing | `lib/email-marketing/envio.ts` (`travaDaDemonstracao`) e `trg_mia_email_demonstracao_nao_envia` (9064) | motor novo que manda sem o `mandar` |
| recusa de ligação recebida, WAHA `call.received` | `lib/waha/ingest.ts` (`handleCallReceived`, `travaDaDemonstracao`) | handler novo de evento que age no WhatsApp sem passar por `messages` |

**Conferir.**

```bash
# 1. Arquivo NOVO (não só os de sempre) que chama sendEmail: cada chamada precisa de organizationId
git diff --name-only --diff-filter=A vA vB | xargs grep -l "sendEmail(" 2>/dev/null
# e o mesmo para os arquivos que a fusão alterou
git diff --name-only vA vB -- lib app | xargs grep -l "sendEmail(" 2>/dev/null
# em cada arquivo achado, a chamada e as 14 linhas seguintes têm de conter organizationId
git grep -n -A14 "sendEmail(" -- lib app ':!lib/email' ':!*.test.*' | grep -c organizationId
# 2. Alguém falando direto com os transportes, sem o roteador
git grep -n "from \"@/lib/email/\(resend\|smtp\|ses\)\"" -- lib app ':!lib/email' ':!lib/email-marketing' ':!*.test.*'
# 3. Envio de WhatsApp fora da fila de messages (arquivo novo que fala com o provedor)
git diff --name-only --diff-filter=A vA vB -- lib app | xargs grep -l "graph.facebook.com\|uazapi\|/send/text" 2>/dev/null
# 4. Conversões: consumidor ou handler novo de evento de anúncio
git diff --name-only --diff-filter=A vA vB -- lib | xargs grep -l "conversions\|capi\|gtag\|measurement" 2>/dev/null
# 5. Os testes que provam a trava
npx vitest run tests/unit/send-email-na-demonstracao.test.ts tests/unit/cliente-modelo-trava.test.ts \
  tests/unit/convite-de-equipe-na-demonstracao.test.ts tests/invariants/empresa-de-demonstracao-nao-envia.test.ts \
  tests/unit/recusa-de-ligacao-na-demonstracao.test.ts
```

Hoje há onze chamadores de `sendEmail(` fora de `lib/email/` (`git grep -ln "sendEmail(" -- lib app`).
Quem manda para a PLATAFORMA ou para o dono de uma empresa de verdade (cobrança, chamado, raio-X) pode
não passar a organização; todo o resto passa.

**LACUNA.** Não existe cerca que reprove, em qualquer arquivo, um `sendEmail(` sem
`organizationId` (o teste `send-email-na-demonstracao.test.ts` prova só a ação de automação). É o
candidato número um a virar teste: percorrer `lib/` e `app/` e exigir `organizationId` ou uma
exceção nomeada, no molde de `convite-de-equipe-na-demonstracao.test.ts`, que já reprova um
segundo chamador da exceção do convite.

### R2 e R3. O schema mora ao lado do do upstream, e a gente estende, nunca redefine

`supabase/baseline.sql` e `supabase/migrations/` (arquivos e `MANIFEST.md`) são do upstream e entram
**byte a byte**. O nosso mora em `supabase/baseline-mia.sql` e `supabase/migrations-mia/` (o
`easypanel/bootstrap.sh` aplica os dois, nessa ordem), na faixa 9000+, com a descrição numa linha
`-- manifest:` no próprio arquivo. O `baseline-mia.sql` não pode fazer `create or replace` de função,
gatilho, view ou constraint que já exista no `baseline.sql`: vale o nosso (roda por último) e a melhoria
futura do upstream some em silêncio. Migration do upstream que passa a definir um nome que o fork já usa
também é colisão. O carimbo (`lib/schema/carimbo.ts` e o `insert` no `baseline-mia.sql`) é a nossa mais nova.
Exceção à ordem: o trecho entre `-- >>> ANTES DO BASELINE DO UPSTREAM` e `-- <<< ...` do `baseline-mia.sql`
(migration 9163) roda ANTES do `baseline.sql`, recortado por `antes_do_upstream` nas duas passadas do modo update
do `bootstrap.sh` e pelo `scripts/ensaio-de-banco.sh`; se ele some ou perde a chamada, nada dá erro e a
`organization_modules` do upstream (9416) cai na nossa.

**Índice nosso em tabela do upstream** (`idx_mia_*`) serve a uma consulta dele e só vale enquanto o
predicado dela casa com o do índice. A 9177 (MIA-378) pôs dois sob o portão do piso ocioso
(`lib/cron/piso-ocioso.ts`), que roda uma vez por minuto em toda instalação: `idx_mia_followup_enrollments_vencidas`
(as inscrições vivas, com o `dormente` que a 0308 do upstream quis pôr no índice dele e não conseguiu, porque
repetiu o nome com `if not exists`) e `idx_mia_webhook_events_log_aceitas` (as entradas aceitas que não
terminaram, também lidas pelo `webhook-replay`). Na fusão: se o upstream mudar o `where` do `followup` ou do
`webhook_replay` no portão, o invariante abaixo fica vermelho e o índice tem de acompanhar; se ele mesmo criar
um índice que cubra o `dormente`, o nosso vira duplicado e pode sair (com o ok do Gabriel, regra 2).
A 9179 (MIA-461) pôs `idx_mia_messages_ultima_saida` sob a nossa `fn_mia_sinais_do_cartao` (a última saída
de cada contato do quadro, `docs/fork/cartoes-e-fichas.md`): se a função ou o predicado mudar, o índice tem
de acompanhar, e o invariante dela fica vermelho antes.
A 9183 (MIA-649, dívida 33) pôs `idx_mia_api_tokens_hash_todos` (inteiro, em `token_hash`) sob a busca do token
de API de `lib/mcp/auth.ts`, que não filtra `revoked_at` para poder dizer "revogado" e por isso não usa o parcial
`idx_api_tokens_hash` do upstream: se o upstream passar a filtrar `revoked_at is null` ou criar um índice inteiro em
`token_hash`, o invariante dela fica vermelho e o nosso pode sair (com o ok do Gabriel, regra 2).
A 9185 (MIA-822, dívida 36) pôs `idx_mia_messages_entradas_do_numero` (`channel_session_id, direction, created_at desc`,
sem `where`, para servir também ao plano genérico) sob as três leituras das réguas da entrada do número por QR, `completarComAEntrada` (`lib/channels/entrada-atrasada.ts`)
e `medirSilencio` (`lib/channels/entrada-calada.ts`): se uma delas deixar de filtrar o número e a entrada ou de ordenar por
`created_at` decrescente, o invariante dela fica vermelho e o índice tem de acompanhar.
A 9186 (MIA-832, dívida 12) pôs `idx_mia_webhook_events_log_received_at` (`received_at`, sem `where`) sob o `DELETE` da poda
das linhas velhas do arquivo de webhooks (`podarArquivoDeWebhooks`, `lib/channels/retencao-do-arquivo.ts`): serve ao plano sob
medida e ao `auto`; com o genérico forçado o planejador segue descendo a chave primária na ordem de `id`, o que só muda no código
da poda (do upstream). O esvaziamento do corpo continua no parcial `webhook_events_log_a_esvaziar_idx` (0163), e o invariante
cobra que siga nele. Se o upstream mudar o filtro ou a ordem do `DELETE`, o invariante fica vermelho e o índice tem de acompanhar.

```bash
git diff --stat upstream/main vB -- supabase/baseline.sql supabase/migrations   # vazio se vB é o upstream puro
ls supabase/migrations supabase/migrations-mia | grep -E "_9[0-9]{3}_" | sort | uniq -d   # número repetido
node scripts/redefinicoes-do-upstream.mjs supabase/baseline.sql supabase/baseline-mia.sql
npx vitest run tests/unit/schema-mia-estende-nunca-redefine.test.ts tests/unit/carimbo-do-schema.test.ts   tests/unit/mcp-de-implantacao-espelhos.test.ts   # o último guarda as funções do upstream que copiamos (9022, 9045, 9180)
npx vitest run tests/unit/schema-mia-antes-do-upstream.test.ts   # o trecho da 9163 existe e roda antes do baseline.sql
pnpm test:db tests/invariants/piso-ocioso-usa-os-indices.test.ts   # o portão do piso ocioso usa os índices da 9177
pnpm test:db tests/invariants/sinais-do-cartao-usa-o-indice.test.ts   # os sinais do cartão: mesmas linhas da 9046 e o índice da 9179
pnpm test:db tests/invariants/busca-do-token-de-api-usa-o-indice.test.ts   # a busca do token de API usa o índice da 9183
pnpm test:db tests/invariants/entradas-do-numero-usam-o-indice.test.ts   # as réguas da entrada do número usam o índice da 9185
pnpm test:db tests/invariants/poda-do-arquivo-usa-o-indice.test.ts   # a poda do arquivo de webhooks usa o índice da 9186
```

### R4. LGPD: anonimização e exportação cobrem as tabelas nossas

Toda tabela nossa com dado de pessoa (ou `contact_id`) é anonimizada **e** entra no pacote do titular; toda
coluna nova de pessoa do upstream precisa de resposta para "isto é dado pessoal?". Encaixes:
`lib/lgpd/export-collector.ts` e `copia-do-titular.ts` (as seções do fork) e as funções nossas de
anonimização (9007, 9047, 9051, 9064); a `fn_lgpd_cascade_redact_contact` é do upstream e o fork NÃO a redefine.

Desde a MIA-470, os tipos e as leituras das seções nossas (obrigações, e-mail marketing, assistente, traço do
turno, cópia do parceiro e dos dados de cobrança) moram em `lib/lgpd/export-collector-mia.ts`. No coletor do
upstream ficam uma chamada por ponto, cada uma com a sua marca, e os `.from("<tabela>")` literais, passados como
`() => admin.from("<tabela>")`: as cercas `lgpd-exporta-o-que-redige` e `lgpd-empresa-redigida-exporta` acham as
tabelas visitadas pelo texto do coletor. Conflito nele na fusão: fique com o lado do upstream e recoloque os
pontos marcados (o import, o `extends SecoesDaMiaNoExport` do `ExportPayload`, as três chamadas depois de
`broadcasts_recebidos`, a do traço do turno depois de `ai_agent_runs` e as duas funções do fim do arquivo). Ficam
entrelaçados no código do upstream, com a marca: a empresa única (.79), as colunas do `select` de `contacts`, a
leitura única de `ai_agent_runs` e o alcance dela pelas conversas. O dourado
`tests/unit/lgpd-export-mia-saida-identica.test.ts` prova que a cópia sai igual depois da fusão.

```bash
npx vitest run tests/unit/lgpd-as-duas-pontas.test.ts tests/unit/lgpd-exporta-o-que-redige.test.ts   tests/unit/lgpd-varredura-completa-a-cascata.test.ts tests/unit/lgpd-pacote-do-titular-paridade.test.ts
npx vitest run -c vitest.db.config.ts tests/invariants/lgpd-redact-unificado-alcanca-pelo-catalogo.test.ts
git grep -c "FORK MIA" -- lib/lgpd/export-collector.ts lib/lgpd/copia-do-titular.ts   # os pontos nossos continuam (12 no coletor desde a MIA-470)
npx vitest run tests/unit/lgpd-export-mia-saida-identica.test.ts tests/unit/lgpd-empresa-redigida-exporta.test.ts   # a cópia do titular igual ao dourado
```

### R5. Toda função nova entra no MCP de plataforma

Regra do dono do produto: a ferramenta entra **na mesma versão** da função, nos dois arrays:
`FERRAMENTAS` em `lib/mcp-plataforma/ferramentas.ts` e `OPERACOES` em `operacoes.ts`. Ferramenta que sumiu
do array na fusão não dá erro: a função só deixa de existir para o agente de implantação. Função nova ou
alterada **do upstream** também entra (um `mcp-de-implantacao-novidades-do-upstream-<versão>.test.ts` por versão
trazida; ver o `-1107`).

```bash
for f in lib/mcp-plataforma/ferramentas/*.ts; do b=$(basename $f .ts); git grep -q "ferramentas/$b" lib/mcp-plataforma/ferramentas.ts || echo "SEM LIGAÇÃO: $b"; done
npx vitest run tests/unit/mcp-de-implantacao-ferramentas.test.ts tests/unit/mcp-de-plataforma-escopo.test.ts   tests/unit/mcp-de-implantacao-espelhos.test.ts
```

### R6. Toda tela nova tem manual e pergunta do assistente

Toda tela do app (`app/app/**/page.tsx`, porta do catálogo de navegação) tem manual em
`lib/assistente/manuais-das-telas.ts` (ou roteiro), e a subpágina é alcançada pela ajuda da tela de cima.
Tela do upstream que nasceu na fusão entra na mesma conta.

```bash
npx vitest run tests/unit/assistente-ajuda-cobre-todas-as-telas.test.ts tests/unit/ajuda-leva-a-telas-que-existem.test.ts   tests/unit/navegacao-completude.test.ts
git diff --name-only --diff-filter=A vA vB -- app | grep "page.tsx"      # tela nova: tem manual?
```

### R7. RLS em toda tabela `mia_*`

Tabela nova do fork nasce com RLS ligada, política por empresa (gerente lê, só o servidor escreve, salvo
decisão em contrário) e entra nas provas.

```bash
npx vitest run -c vitest.db.config.ts tests/invariants/rls-tabelas-da-mia.test.ts   tests/invariants/rls-completude-varredura.test.ts tests/invariants/hardening-definer-varredura.test.ts
for f in $(git ls-files supabase/migrations-mia | grep ".sql$"); do grep -qi "create table" $f && ! grep -qi "enable row level security" $f && echo "SEM RLS?: $f"; done
```

### R8. Workflows e robôs: o que é só do fork

`.github/workflows/sincronizar-upstream.yml` e `.github/workflows/relogio-adiantado.yml` são nossos (o segundo
é a suíte sem banco com o `Date` adiantado, toda segunda, e só escreve issue no próprio fork via
`GH_REPO=${{ github.repository }}`; peças em `vitest.relogio-adiantado.config.ts` e
`tests/setup/relogio-adiantado.ts`, cerca do Proxy em `tests/unit/relogio-adiantado.test.ts`), e
`.github/workflows/canario-do-qr.yml` também (todo dia às 07h sobe só o WAHA da imagem do `e2e.yml` e da compose,
lidas dos dois arquivos, e espera o QR; vermelho abre a issue "Canário do QR: o WhatsApp recusou a imagem" no fork,
verde fecha; peças em `scripts/canario-do-qr.sh`, teste em `tests/unit/canario-do-qr.test.ts`); os outros vêm do upstream, com toques `FORK MIA` em
`ci.yml`, `e2e.yml`, `mysql-integracao.yml`, `perf.yml` e `publish-image.yml`. O defeito típico é workflow
**novo** do upstream que publica imagem, tag, release ou issue no namespace DELE. Os cron das funções nossas
moram em `docker/scheduler/entrypoint.sh` (`ia-pendente`, `email-marketing`, `leads-da-meta`, `raio-x`,
`obrigacoes-avisos`, `assistente-resumo-da-manha`, `cobranca`): se a fusão reescreveu o arquivo, as linhas e as
rotas em `app/api/v1/cron/` têm de continuar.

**O build único do e2e (MIA-360).** O `e2e.yml` tem um job nosso, `e2e-build`, que faz o `pnpm e2e:build`
uma vez por rodada e sobe o `.next` como artefato (`e2e-next-build`). As 8 partes do `e2e-parte` têm
`needs` nele, baixam o artefato e conferem o sha256 das `NEXT_PUBLIC_*` (`scripts/e2e-next-public-sha256.sh`)
contra o gravado no build; diferiu, a parte falha. O passo "Build de produção" do upstream fica no lugar
com `if: ${{ false }}`. São três marcas `FORK MIA (MIA-360)`: o job, o `needs` da parte e o par
"baixar e conferir" mais o `if: false`. Os passos de preparo do `e2e-build` são cópia dos de mesmo nome
da parte. Se a fusão mexeu no preparo da parte, a cerca `e2e-build-unico-igual-ao-da-parte` reprova até a
cópia ser atualizada (ou o passo novo ser declarado "só da parte", com o motivo). Se a fusão trouxe um
job novo no `e2e.yml`, a `concorrencia-so-nos-jobs-pesados` pede a decisão dele, e o `e2e-build` está
na lista de pesados com marca nossa.

```bash
git diff --name-only --diff-filter=A vA vB -- .github/workflows               # workflow novo
git grep -n "FORK MIA (MIA-360)" -- .github/workflows/e2e.yml tests/unit       # o build único
npx vitest run tests/unit/e2e-build-unico-igual-ao-da-parte.test.ts tests/unit/concorrencia-so-nos-jobs-pesados.test.ts
git grep -n "melgarafael" -- .github/workflows ':!.github/workflows/acolhida.yml'   # só comentário, nunca alvo de escrita
git grep -n "cron/" docker/scheduler/entrypoint.sh
npx vitest run tests/unit/robo-da-sincronizacao-fala-com-o-fork.test.ts tests/unit/workflows-tem-permissions.test.ts   tests/unit/namespace-das-imagens.test.ts tests/unit/toda-imagem-publicada-constroi-em-pr.test.ts   tests/unit/acolhida-nao-toca-no-fork.test.ts
```

### R9. Os marcadores, as rotas públicas e os textos-contrato `FORK MIA` não podem sumir

Os marcadores são os pontos de encaixe. Fusão que resolve conflito "pegando o lado do upstream"
apaga o encaixe e a função desliga em silêncio. Compare a contagem por arquivo antes e depois:

```bash
git grep -c "FORK MIA" vA -- lib app components easypanel .github | sed 's/^[^:]*://' | sort > /tmp/marc-antes.txt
git grep -c "FORK MIA" HEAD -- lib app components easypanel .github | sed 's/^[^:]*://' | sort > /tmp/marc-depois.txt
diff /tmp/marc-antes.txt /tmp/marc-depois.txt        # linha com contagem MENOR depois = encaixe que sumiu
```

**Encaixe de desempenho na contagem do inbox** (MIA-380). Em `app/api/v1/conversations/counts/route.ts`
(do upstream), o `countExact` termina em `.limit(0)`. O badge das abas se refaz a cada 30 s com a tela
aberta, e sem o limite o PostgREST lê o mesmo `where` duas vezes, a página de até 1000 linhas e o total.
Na Fila e no Automático o `where` chama `comando_da_conversa` por linha, então a conta custava o dobro
(medido na produção em 28/11/2026: 1,57 s com a página e 0,82 s sem ela, o mesmo total). Se a fusão
reescrever o `countExact` e o limite sumir, a tela continua certa e só o banco sente, por isso a cerca:

```bash
npx vitest run tests/unit/contagem-do-inbox-nao-le-a-pagina.test.ts   # toda contagem exata da rota leva limit(0)
```

O resto do custo (0,6 ms por conversa sem dono, quase todo na chamada da `comando_da_conversa`) é da
função do upstream e só sai lá: a proposta está na MIA-380.

Arquivos do upstream que levam encaixe de **várias** funções (confira primeiro, quase toda fusão
os toca): `lib/audit/actions.ts` (códigos de auditoria `*.` das funções), `lib/i18n/dicionario.ts`
(uma linha que espalha cada `lib/i18n/dicionario-mia-*.ts`), `lib/auth/public-paths.ts` (rotas
públicas: preços, preferências de e-mail, raio-X, consultas de cupom), `lib/navigation/catalogo.ts`
(portas do menu), `lib/mcp-plataforma/ferramentas.ts` e `operacoes.ts`, `lib/lgpd/export-collector.ts`,
`docker/scheduler/entrypoint.sh`, `components/admin/AdminSidebar.tsx`.

```bash
# cada dicionário nosso continua importado e espalhado
for f in lib/i18n/dicionario-mia-*.ts lib/i18n/dicionario-cartoes-mia.ts lib/i18n/dicionario-empresas-mia.ts \
         lib/i18n/dicionario-obrigacoes-mia.ts lib/i18n/dicionario-relatorios-mia.ts; do
  b=$(basename $f .ts); git grep -q "$b" lib/i18n/dicionario.ts || echo "DICIONÁRIO DESLIGADO: $b"; done
npx vitest run tests/unit/i18n-espanhol-cobre-a-tela.test.ts
```

Duas leituras que o upstream muda sem aviso e desligam função nossa: a lista de rotas públicas
(`lib/auth/public-paths.ts`: as nossas são ancoradas; reescrita da lista derruba `/precos`, as preferências
de e-mail ou o link do raio-X) e os textos-contrato (etiqueta `Formulario_Meta`, chave `MetaEtapa:<uuid>`,
a marca `demonstracao`), lidos por código nosso. Confira com `git grep -n "Formulario_Meta" -- lib`.

### R10. Worker e cron não leem sem teto

O PostgREST devolve no máximo 1000 linhas por pedido (`supabase/config.toml`, `max_rows`) e não
avisa. Em worker e cron ninguém olha o resultado, então a leitura cortada vira defeito calado: o
observador de risco gravou o mesmo "Negócio esfriou" milhares de vezes por dia numa empresa
(MIA-267), e a lista de empresas do mesmo cron só via quem caía nas primeiras 1000 linhas (MIA-320).

**A regra.** Em `lib/**/*worker*`, `lib/**/*sweep*` e `app/api/v1/cron/**`, e desde a MIA-385 em
`lib/agenda/google/`, `lib/agenda/microsoft/` e nos arquivos de sincronização listados na cerca (mais cinco na MIA-389)
(`ARQUIVOS_DE_SINCRONIZACAO`), toda leitura `.from(...).select(...)` tem `.range()`, `.limit()`, `.single()`, `.maybeSingle()` ou `head: true`.
Para ler tudo, use `lerTodasAsPaginas` (`lib/leitura/todas-as-paginas.ts`): a consulta ordenada por
uma chave única (`.order("id")`), `{ count: "exact" }` na primeira página e `range(de, ate)` no fim.
Leitura por lista de ids com várias linhas por id: `buscaEmLotesSemTeto`
(`lib/leitura/em-lotes-sem-teto.ts`). O `truncado` de volta não se ignora: em worker que decide o
que gravar ou a quem mandar, leitura cortada falha fechada (lança, e o laço daquela empresa ou daquele
fluxo pula a passada).

**A cerca.** `tests/unit/leitura-sem-teto-em-worker-e-cron.test.ts` lê o código pela árvore do
TypeScript e reprova leitura sem teto fora da lista `CONHECIDAS`. Cada entrada da lista tem arquivo,
tabela, quantas leituras e a classe: **teto natural** (o conjunto é pequeno por construção e o motivo
diz qual é o teto) ou **resolvido** (já trocado num PR que ainda não entrou). A lista só encolhe:
trocou uma leitura, baixe o número ou apague a entrada no mesmo PR.

**Não há mais "a trocar".** Havia uma terceira classe, para o conjunto que cresce com a empresa ou com
a instalação e ainda cabia em 1000 linhas por sorte do tamanho. Eram 25 quando a cerca nasceu
(MIA-340, 27/11/2026); a MIA-383 trocou as últimas 6 e a classe saiu do tipo. Daqui em diante,
leitura nova sem teto num worker ou cron só entra na lista como **teto natural**, com o motivo que diz
qual é o teto. Conjunto que cresce lê com `lerTodasAsPaginas` e falha fechado quando vem cortado. Em
27/11/2026 só as duas leituras de inscrições encerradas do `lib/followup/silence-sweep.ts` (pausa de
reentrada e cooldown) passavam de 1000 na produção, e foram trocadas primeiro.

**Trocadas depois, por área.** Os três crons de proposta (MIA-367, 28/11/2026):
`proposal-promised-not-created` passou a FILTRAR antes de paginar (só as promessas vencidas com
negócio; só as propostas dos negócios delas, por empresa e em lotes de 100; só as empresas delas),
em vez de ler todas as propostas e todas as empresas da instalação; `proposal-expiry` e
`proposal-acceptance-rate` paginam o que já liam. Leitura cortada derruba a rodada (500, nada
gravado), menos a das propostas de UMA empresa na taxa de aceite, que tira só aquela empresa da
rodada, como a falha de leitura dela já tirava. O fuso das empresas no vencimento, ilegível, agora
também derruba a rodada: antes vencia pelo fuso padrão. Teste contra o dublê que corta em 1000:
`tests/unit/crons-de-proposta-leem-tudo.test.ts`.

Os três crons de automação por tempo (MIA-369, 28/11/2026): `contact-birthdays`,
`lead-date-field-due` e `lead-time-triggers` leem as regras ativas paginadas por `id` (cortada ou
ilegível, a rodada sai 500 e nada dispara), e as empresas dessas regras em lotes de 100 (antes só o
primeiro lote: a 101ª empresa com regra ficava de fora). A trava do `event_log`, que diz quem já foi
avisado, é lida inteira nos dois de negócio; no `lead-time-triggers` ela também é FILTRADA por
`created_at >= âncora mais antiga do lote - 1 dia` (o aviso de uma âncora nasce depois dela). No
`lead-date-field-due` não há filtro a mais: a trava compara o valor da data normalizado e não tem
janela de tempo, então só pagina. Trava ilegível ou cortada tira a regra da rodada
(`pulados.trava_ilegivel`) em vez de avisar de novo, também nas duas leituras da trava do
aniversário, que antes ignoravam o erro. Teste: `tests/unit/crons-de-automacao-por-tempo-leem-tudo.test.ts`.

Os dois crons de devolução (MIA-373, 28/11/2026): `handoff-devolucao` (ao agente) lê as empresas com
prazo, os agentes publicados delas e os roteadores ativos delas paginados por `id`; `rodizio-devolucao`
(à fila) lê as empresas com prazo do mesmo jeito. As leituras já eram filtradas pelo que o cron usa
(só empresa com o prazo ligado, só agente publicado e roteador ativo dessas empresas), então só
paginam. Cortada ou ilegível, a rodada sai 500 e nada é devolvido. Antes, a empresa fora da primeira
página nunca tinha devolução, e o agente ou roteador fora dela fazia a sessão parecer sem ninguém que
atenda. O `SCAN_LIMIT` das conversas e o `ASSIGNMENT_EVENT_LIMIT` não mudaram. Teste:
`tests/unit/crons-de-devolucao-leem-tudo.test.ts`.

Os dois crons de catálogo e o de lembrete (MIA-376, 28/11/2026): `sync-model-catalog` lê o catálogo
conhecido da OpenRouter em `ai_models` (660 linhas na produção em 28/11, e só cresce);
`catalog-feed-sync` lê o catálogo da empresa em `catalog_products` (o maior tinha 318 produtos);
`task-reminder` lê os avisos já gravados das tarefas da rodada em `agent_inbox_items` (a varredura de
28/11 trazia 10 tarefas e 5 avisos, mas cada tarefa ganha um aviso a cada responsável e prazo novos).
Os três paginam por `id`. Antes, o modelo fora da primeira página que saiu da origem nunca era
aposentado, o produto fora dela parecia novo e era gravado de novo, e a ocasião fora dela parecia nunca
avisada. Cortada ou ilegível: no catálogo de modelos a rodada sai 500 antes de qualquer escrita; no
catálogo por feed a fonte falha sem tocar no catálogo (a falha fica na fonte e conta para o aviso, como
qualquer outra) e as outras fontes seguem; no lembrete a rodada sai 500 e ninguém é avisado. O
`LIMITE_DA_VARREDURA`, o prazo do lembrete e a regra de sincronização não mudaram. Teste:
`tests/unit/crons-de-catalogo-e-lembrete-leem-tudo.test.ts`.

As últimas seis (MIA-383, 28/11/2026), de 0 a 68 linhas na produção, todas da instalação inteira:
o sweep de silêncio lê os fluxos ativos em `followup_flow_pointers`; a nossa rotina do Outlook lia as
conexões saudáveis em `mia_agenda_microsoft_conexoes` (saiu na MIA-483: a leitura do Outlook é só a
do `agenda-microsoft-sync` do upstream, sobre `calendar_connections`); `contact-proposals-watcher` lê as
propostas vencidas das duas filas (`contact_field_proposals` e `lead_field_proposals`) para montar a
lista de empresas; `kb-conversations-batch` lê os agentes ativos em `ai_agents`; `recurring-entries`
lê os moldes ativos em `recurring_entries`. Todos paginam por `id`, menos os agentes, que paginam por
`created_at` com desempate por `id`: o "primeiro ativo" de cada empresa, o único que é ingerido, passa
a ser o mais antigo, e não o que a ordem física da tabela desse. Antes, o fluxo, a conta, a empresa e
o molde depois da linha 1000 ficavam de fora sem erro. Cortada ou ilegível: o sweep lança (a
varredura inteira falha na passada) e os quatro crons saem 500 antes de qualquer efeito. A fila do
card ilegível continua sem congelar a do contato (o clone antigo sem a tabela); cortada, derruba a
rodada. O `ORG_LIMIT`, os tetos do Outlook, o prazo dos lançamentos e o critério das propostas não
mudaram. Teste: `tests/unit/crons-e-silencio-leem-tudo.test.ts`.

As sincronizações fora de worker e cron (MIA-385, 28/11/2026). A cerca passou a olhar também
`lib/agenda/google/`, `lib/agenda/microsoft/` e quatro arquivos que liam a empresa ou a instalação
inteira no caminho de um cron. As seis trocadas: `apenasDeMembrosAtivos`
(`lib/agenda/google/membros.ts`, chamada pelos sete crons da agenda do Google e do Outlook) lê os
vínculos em `user_organizations` em lotes de 50 pares (cabe na URL como um lote de 100 ids), cada lote
até o fim por `id`; `organizacoesOperantes` (`lib/channels/historico/quedas.ts`, do cron do histórico)
lê as empresas que operam; `sincronizarAvisoDoAgendador` (`lib/channels/aviso-do-agendador.ts`) lê
todas as empresas e os avisos abertos dele em `agent_inbox_items`; `rodarLeadsDaMeta`
(`lib/leads-da-meta/rodada.ts`) lê as configurações ligadas, pela chave `organization_id`;
`syncTemplates` (`lib/channels/meta/template-sync.ts`) lê o espelho de `meta_templates` da conta.
Antes, a pessoa cujo vínculo caía depois da linha 1000 era tratada como quem saiu (a agenda parava de
sincronizar, calada); a empresa depois da linha 1000 não tinha os avisos do histórico fechados, nem o
aviso do agendador, nem os leads da Meta lidos; a que já tinha o aviso do agendador depois da linha 1000
da Central ganhava um repetido a cada batida que falhasse; e o modelo sumido da Meta depois da linha
1000 do espelho nunca era marcado DISABLED. Cortada ou ilegível: a checagem de membros não deixa
ninguém passar (falha fechada, como já era no erro), o aviso do agendador não abre nada e avisa no log,
e as outras três lançam como já lançavam no erro. As outras leituras sem teto das pastas novas na cerca
são de UMA empresa, UMA conexão ou UM evento, e entraram como `teto natural`. O resto de `lib/agenda`
e de `lib/channels` (50 leituras, quase todas de tela ou por id de uma empresa) fica para uma parte
própria. Testes: `tests/unit/agenda-apenas-de-membros-ativos.test.ts` e
`tests/unit/sincronizacoes-leem-tudo.test.ts`.

Coexistência, histórico e avisos dos leads da Meta (MIA-389, 28/11/2026). Mais cinco arquivos na cerca,
por arquivo: `lib/channels/meta/coexistencia/varredura.ts`, `leitura.ts` e `gravar-lote.ts`,
`lib/channels/historico/rodada.ts` e `lib/leads-da-meta/aviso-de-falha.ts`. Das oito leituras sem teto
deles, uma foi trocada: `fecharAvisosSemLeitura` lê os avisos não resolvidos da empresa por
`lerTodasAsPaginas`, na ordem de `id`. Antes, o aviso de formulário desligado que caía depois da linha
1000 nunca fechava. Cortada ou ilegível: não fecha nada e avisa no log. E `fecharAvisos` passou a
fechar em lotes de 100 ids, porque a lista inteira de órfãos pode passar do tamanho que um `.in()`
aguenta. As outras sete ficaram como `teto natural`, e cinco delas têm o teto numa trava única do banco. As
três de `messages` por `external_id` (`gravarMensagens` e a da mídia no histórico, `inserirMensagens`
na coexistência): a unique `messages_org_external_id_unique` dá no máximo uma mensagem por id, num
lote de no máximo 100 ids. `buscaEmLotesSemTeto` não serve aqui, porque não tem o `bytesPorLote` que o
`external_id` precisa para não levar 414 do Kong. As duas de `mia_coexistencia_sincronizacoes`: a
unique `(conexao_id, tipo)` com dois tipos dá no máximo dois pedidos por ciclo, num lote de 100 ciclos
(leitura) ou 200 (varredura). A dos números da coexistência é uma linha por id num lote de 100, e a dos
administradores do push é de UMA empresa. `tests/unit/sincronizacoes-leem-tudo-parte-8.test.ts`
reprova se alguma dessas travas ou o tamanho dos lotes mudar.

Os públicos de campanha (MIA-394, 28/11/2026). Aqui a leitura cortada chegava à pessoa do outro lado.
No WhatsApp: "já em campanha" (`contatosJaEmCampanha`, `lib/campanhas/consulta-de-audiencia.ts`)
lia os destinatários das campanhas vivas sem `range`, e quem passava da linha 1000 entrava em outra
campanha ao mesmo tempo; as recusas de marketing na plataforma (erro 131050) pediam `.limit(10_000)`
e recebiam 1000, e a recusa depois disso voltava à lista; a lista de exclusão da operação
(`hashesExcluidos`, `lib/campanhas/exclusoes.ts`) também lia sem `range`, e o número excluído depois
da linha 1000 voltava a receber. No e-mail (`lib/email-marketing/publico.ts`): "cliente nos últimos 24
meses" (`clientesRecentes`, a base de interesse legítimo) lia negócios ganhos e pedidos em lotes de
150 contatos, várias linhas por contato, e o cliente depois do corte saía como "não é cliente"; a
campanha anterior parava na guarda de 200 páginas sem dizer nada. Agora as campanhas vivas, as
recusas e a lista de exclusão paginam por `id`; os destinatários vivos e os clientes leem por
`buscaEmLotesSemTeto` (lotes de 100, cada um até o fim; os destinatários com `paginasPorLote` de
1000, porque 100 campanhas vivas passam das 20 páginas do padrão); a campanha anterior lança quando a
guarda acaba sem a página vazia. Leitura cortada ou com erro numa página do meio LANÇA: a prévia e a
preparação falham, e a campanha não monta público pela metade. O resto já lia tudo: os negócios do
recorte, os contatos sem recorte de negócio e os negócios de `{{lead.x}}` (`leadsMaisRecentes`)
paginam por keyset em (`created_at`, `id`) com `.limit(PAGINA_DO_POSTGREST)`, e os contatos por
`id` (recorte de negócio, incluídos à mão, `lerContatosDoEmail`) vêm em lotes de no máximo 150 ids,
uma linha por id (teto natural). A cerca passou a olhar esses três arquivos (`ARQUIVOS_DE_PUBLICO`),
não `lib/campanhas` inteira, e aprendeu a função de corpo em bloco que devolve a cadeia pelo nome
(`const base = () => { let q = …; return q; }` com `base().limit(…)`). Nenhuma regra de
elegibilidade ou consentimento mudou. Teste: `tests/unit/publicos-de-campanha-leem-tudo.test.ts`.

O resto do e-mail marketing (MIA-416, 29/11/2026). A lista de supressão (`lerSupressoesDeEmail`,
`lib/email-marketing/banco.ts`) já paginava por keyset em `id`, mas a guarda de 500 páginas acabava
calada, e quem ficava depois dela (descadastro, bounce, reclamação) voltava a receber. Agora a guarda
que acaba sem a página vazia LANÇA, como o erro numa página já lançava. Fica em keyset, e não em
`lerTodasAsPaginas`, porque a lista pode ter centenas de milhares de linhas e o `offset` do `range`
relê tudo o que veio antes a cada página. O motor (`motor.ts`) passou a ler a supressão ANTES de
reservar o lote (`fn_mia_email_reivindicar`): lida depois, uma leitura que lança deixava o lote em
"enviando", e envio preso vira falha (`soltarPresos`); agora nada é reservado e a campanha espera a
rodada seguinte. Nos resultados (`resultados.ts`): os cliques de cada link pediam `.limit(50_000)` e
recebiam 1000; o cobrado paginava sem `order` e engolia o erro da página; "quem clicou" pedia
`.limit(5000)` e recebia 1000, e os cliques de um lote de 150 pessoas passavam de 1000 linhas (quem
clicou por último saía sem link); "negócio para quem clicou" lia os negócios abertos de 150 contatos,
vários por contato, e quem ficava depois do corte ganhava negócio em dobro. Agora os cliques por link,
o cobrado e quem clicou leem por `lerTodasAsPaginas` (ordem `id`; quem clicou até o `limite`, que é o
teto de propósito), e os cliques e os negócios abertos por lote leem por `buscaEmLotesSemTeto`.
Cortada ou com erro, LANÇA. A cerca passou a olhar `lib/email-marketing/` inteira
(`PASTAS_NO_ESCOPO`), e as leituras de teto natural entraram em `CONHECIDAS` com o motivo: os
remetentes, os textos de consentimento, os segmentos e os modelos de UMA empresa (cadastrados à mão,
um por nome, versão ou chave); os links de UMA campanha (um por botão, no máximo 40 blocos); os
cliques de UM destinatário (a regra do robô do primeiro minuto); e as empresas e os contatos por lote
de 150 ids, uma linha por id. Nenhuma regra de envio, elegibilidade ou cobrança mudou, e a regra do
recorte de negócio acima de 20 mil linhas que sai `truncado` (MIA-394) ficou como estava. Teste:
`tests/unit/email-marketing-le-tudo.test.ts`.

A função do banco (MIA-422, 29/11/2026). O `max_rows` corta também a `rpc` que devolve conjunto
(`returns setof` ou `returns table`). A cerca passou a olhar toda chamada `.rpc(...)` no mesmo escopo:
ou ela está paginada na cadeia, ou está em `RPC_CONHECIDAS`, por arquivo e função, com a classe:
`escalar` (devolve um valor só, inclusive um `jsonb` agregado, que o PostgREST não corta), `uma linha`
(conjunto com uma linha por construção) ou `teto natural` (conjunto com teto abaixo de 1000 dentro da
função). A cerca confere a classe na definição vigente da função (`supabase/baseline-mia.sql` por
cima de `supabase/baseline.sql`): `escalar` não pode ser conjunto, e nas outras duas o trecho que
garante o teto (`prova`) tem de estar no corpo. Se uma fusão trocar a função por outra sem o teto, a
CI cai. Quando o nome vem numa variável, a cerca lê as funções possíveis, nesta ordem: no tipo do
parâmetro (`nome: "fn_a" | "fn_b"`, as podas do `data-retention`); no método da interface, quando o
parâmetro é de um método de objeto tipado (o adaptador `PodaDb` do mesmo cron); e nos chamadores do
envoltório, no próprio arquivo e em todo arquivo de `lib/` e `app/` que o importa, seguindo um
envoltório que chama outro (`rpcDoServico` → `googleRpc`) e os dois ramos de um ternário. Chamada que
a cerca não consegue ler (nome montado, envoltório passado como valor, reexportado ou importado com
`* as`) derruba a CI. A classe vale para todas as funções que a chamada alcança; a que for diferente
vai em `porFuncao`.

Com a .121, que trouxe a agenda do Google e do Outlook, a coexistência e a rodada do histórico para
o escopo, são 34 chamadas, 8 nossas: o motor do e-mail reserva o lote por `fn_mia_email_reivindicar`,
que corta em 500 (`teto natural`), e cobra por `fn_mia_email_cobrar` (`escalar`); a supressão devolve
o endereço por `fn_mia_email_voltar_a_receber` (`escalar`); o relatório da plataforma lê
`fn_mia_estado_do_backup` (`uma linha`); o `rpcMicrosoft` da nossa agenda do Outlook alcançava 6
funções (saiu na MIA-483 com a nossa publicação; fica a entrada da `fn_microsoft_calendar_save` do
upstream, `escalar`); e a coexistência chama `emit_event` e `fn_mia_coexistencia_recontar` na varredura e 4 funções
`escalar` pelo `rpc` local da gravação do lote. As 26 do upstream entraram com a classe, entre elas
o `googleRpc`, que alcança 20 funções, todas `escalar`. Nenhuma devolvia conjunto que cresce, nenhuma
é defeito, e nenhum código mudou.

**O que a cerca não vê.** O `workers/` da raiz, a `rpc` chamada fora de `objeto.rpc(...)`, o chamador
do envoltório fora de `lib/` e `app/`, por `import()` dinâmico ou por `export *`, se o teto que existe
é o certo (um `.limit(5000)` passa e devolve 1000) e se a ordem da paginação é estável. Esses ficam
com a revisão.

```bash
npx vitest run tests/unit/leitura-sem-teto-em-worker-e-cron.test.ts lib/leitura/todas-as-paginas.test.ts \
  tests/unit/crons-de-proposta-leem-tudo.test.ts tests/unit/crons-de-automacao-por-tempo-leem-tudo.test.ts \
  tests/unit/crons-de-devolucao-leem-tudo.test.ts tests/unit/crons-de-catalogo-e-lembrete-leem-tudo.test.ts \
  tests/unit/crons-e-silencio-leem-tudo.test.ts tests/unit/sincronizacoes-leem-tudo.test.ts \
  tests/unit/agenda-apenas-de-membros-ativos.test.ts tests/unit/sincronizacoes-leem-tudo-parte-8.test.ts
```

---

## Uma seção por função

Em cada seção: o que faz, onde mora, os pontos de encaixe no upstream, o que protege, como conferir
e os riscos conhecidos. Os testes citados existem em `tests/unit` ou `tests/invariants`. As
invariantes precisam do Postgres de teste (`-c vitest.db.config.ts`).

### 1. Agenda com o Microsoft 365 · [`agenda-microsoft.md`](agenda-microsoft.md)
**O que faz.** Desde a MIA-483 a base do Outlook é a do **upstream** (#1754, 9511): a pessoa conecta
o Outlook pelo caminho dele (`calendar_connections` com `provider = microsoft_calendar`, app da
instalação em `/admin/microsoft`, cron `agenda-microsoft-sync`), e o motor dele soma o ocupado na
grade e na IA. A publicação no Outlook virá dele, pelo PR #5426. O que é **nosso** é o Microsoft
Teams como local de atendimento, **desligado** (portão `TEAMS_NOS_TIPOS_LIGADO = false`) até
estender a publicação dele. **Migrations** 9011 (conexão e ocupação), 9014 (publicação), 9015
(Teams), 9016 (demonstração sem Outlook), 9044: as tabelas e funções ficam no banco; as da 9011 e da
9014 sem uso. **Mora em** `lib/agenda-mia/{tipos-com-teams,opcao-do-teams,compromisso-no-outlook}.ts`,
`lib/agenda-mia/microsoft/teams.ts` (só a validação do link),
`components/agenda/microsoft/{AvisoDoTeamsNoTipo,TeamsDoCompromisso,BlocosDoOutlook}.tsx`. A rota
`POST /api/v1/agenda/agendamentos/[id]/microsoft/resolver` ficou só como recusa fixa, porque está no
contrato congelado dos módulos.

**Saiu na MIA-483** (seção 11 do documento): a nossa conexão (`app/api/v1/agenda-mia/microsoft/`,
`/admin/microsoft-365`, `mia_microsoft_oauth_da_plataforma` no código, `MICROSOFT_CALENDAR_*`), as
rotinas `agenda-outlook-mia-*`, as notificações da Graph, a nossa ocupação em `lib/agenda/consulta.ts`
e `lib/agenda/ocupacao-externa.ts` (voltaram ao byte do upstream), a nossa publicação e os cartões.

**Pontos de encaixe no upstream** (só os do Teams): `app/app/settings/tenant/agenda/{page,_client}.tsx`,
`app/api/v1/agenda/tipos/route.ts` (apelido `microsoft_teams`),
`app/api/v1/agenda/agendamentos/_handler.ts` e `[id]/route.ts`,
`components/agenda/DetalheDoCompromisso.tsx`, `lib/agent-engine/agent/meet-delivery.ts`,
`lib/agenda/texto-do-compromisso.ts`, `lib/mcp/tools/agendamento.ts`,
`lib/agent-engine/agent/compromissos-do-contato.ts`.

**Protege.** `tests/unit/agenda-outlook-uma-base.test.ts` (a segunda base não volta; o portão do Teams
desligado), `tests/unit/agenda-microsoft-traducoes.test.ts` (o link do Teams), `tests/invariants/agenda-microsoft-mia.test.ts` e as irmãs `agenda-microsoft-*.test.ts` (as tabelas e funções que ficaram), `tests/invariants/empresa-de-demonstracao-nao-envia.test.ts` (com o caso `provider = microsoft_calendar`); a `agenda-microsoft-leitura.test.ts` e a `tests/invariants/agenda-microsoft.test.ts` são do upstream.

**Conferir depois da fusão.**
1. `npx vitest run tests/unit/agenda-outlook-uma-base.test.ts tests/unit/agenda-microsoft-traducoes.test.ts`.
2. `git diff <tag do upstream> -- lib/agenda/consulta.ts lib/agenda/ocupacao-externa.ts` vazio (nada nosso voltou ao motor dele).
3. Se a fusão trouxer o #5426: abrir a tarefa da extensão do Teams (seção 11 do documento) e listar
   ao Gabriel a escolha do destino que aparece na tela dele.
4. Na demonstração, `trg_mia_demonstracao_sem_agenda_externa` segue em `calendar_connections`:
   `git grep -n "trg_mia_demonstracao_sem_agenda_externa" -- supabase/migrations-mia`.

**Riscos.** Até o #5426 entrar, ninguém publica no Outlook nem cria Teams (hoje ninguém usa: 0
conexões, 0 compromissos publicados, 0 tipos com Teams). Os gatilhos nossos em tabela do upstream
fazem uma consulta vazia por escrita (dívida técnica, remover só com o ok do Gabriel). Falta o teste
com conta real, depois do cadastro do app.

### 2. Área de cobrança e o lado da Time · [`area-de-cobranca.md`](area-de-cobranca.md)
**O que faz.** A empresa vê as cobranças com nota e recibo, paga, troca o cartão e pede a correção de
uma nota errada; a Time vê o funil e a situação do pagamento e, depois de 30 dias sem pagar, pode
apagar o cadastro. **Migrations** 9125 (cartão das mensalidades), 9126 (funil e cadastro sem
pagamento). **Mora em** `lib/area-de-cobranca/`, `components/area-de-cobranca/`,
`lib/pagamento-inicial/situacao-na-lista.ts` e `cadastro-sem-pagamento.ts`.

**Pontos de encaixe** (seção 7). `app/app/settings/billing/page.tsx` (a área, só do administrador),
`app/admin/(protected)/empresas-do-cadastro/page.tsx` (funil, coluna e botão),
`components/pagamento-inicial/CamposFiscais.tsx` (prop `documentoTravado`),
`lib/mcp-plataforma/ferramentas/plataforma.ts` (`cobrancas` no `plataforma_ver_cliente`),
`easypanel/bootstrap.sh` (aplica o schema com espera curta por lock e repete a passada inteira, até 3 vezes, quando algum comando perde a disputa; MIA-348; depois da última passada, recria do próprio arquivo a política ou o gatilho que ficou fora do banco, só quando aquele `create` é a última palavra do arquivo sobre a regra, e o que não voltar conta em `schema.erros`; MIA-354), `lib/assistente/manuais-das-telas.ts`.

**Protege.** `tests/unit/area-de-cobranca-regras.test.ts`, `area-de-cobranca-leitura.test.ts`,
`area-de-cobranca-servico.test.ts`, `area-de-cobranca-cartao-fora-dos-registros.test.ts`,
`area-de-cobranca.test.ts`, `cadastro-sem-pagamento-apagar.test.ts`,
`bootstrap-reaplica-no-deadlock.test.ts`, `bootstrap-confere-regras.test.ts`,
`baseline-do-upstream-zera-o-lock-timeout.test.ts`, `mcp-de-implantacao-area-de-cobranca.test.ts`;
as etapas 3b e 3c do `scripts/ensaio-de-banco.sh`.

**Conferir.**
1. `git grep -n "FORK MIA" -- app/app/settings/billing/page.tsx app/admin/\(protected\)/empresas-do-cadastro/page.tsx easypanel/bootstrap.sh`.
2. `npx vitest run tests/unit/area-de-cobranca-servico.test.ts tests/unit/bootstrap-reaplica-no-deadlock.test.ts tests/unit/bootstrap-confere-regras.test.ts tests/unit/area-de-cobranca-cartao-fora-dos-registros.test.ts`.
3. MCP (lê só): `plataforma_ver_cobranca` e `plataforma_ver_cliente` na demonstração.

**Riscos.** O cartão nunca pode aparecer em registro nenhum (só final e bandeira); "Apagar o cadastro"
só depois de 30 dias sem pagamento, com verificação em duas etapas.

### 3. O assistente da MIA · [`assistente.md`](assistente.md)
**O que faz.** O chat da equipe do cliente dentro do sistema: rotina, números, uso do sistema; chamados
ao suporte; "Me mostra como" (trilhas); propostas que ele faz com aprovação humana. **Migrations**
9050, 9051, 9052, 9080, 9081, 9082, 9090, 9091, 9100, 9101 (e a 9010 para a demonstração). **Mora em**
`lib/assistente/`, `components/assistente/`, `app/app/assistente/`, `app/api/v1/assistente/`.

**Pontos de encaixe** (seção 7 do documento): `components/shell/TopBar.tsx` (o botão),
`lib/navigation/catalogo.ts` e `registry.ts`, `lib/ai/pontos/registro.ts` e `lib/ai/custo/natureza.ts`
(o ponto de IA e a natureza do gasto), `lib/ai/inbox-destino.ts` (as referências `mia_chamado`,
`mia_assistente_resumo`, `mia_assistente_proposta`), `lib/api/client.ts`, `lib/lgpd/export-collector.ts`,
`lib/ai/agents/publish.ts` (o follow-up proposto sai com o agente), `components/admin/AdminSidebar.tsx`,
`docker/scheduler/entrypoint.sh`.

**Protege.** `tests/unit/assistente-faz-com-aprovacao.test.ts`, `assistente-trilhas-marcadores.test.ts`, `assistente-ajuda-cobre-todas-as-telas.test.ts`, `primeiros-passos-do-assistente.test.ts`, `demonstracao-recomeca-o-assistente.test.ts`, `mcp-de-implantacao-assistente.test.ts`; invariante `tests/invariants/assistente-da-mia.test.ts`.

**Conferir.**
1. `git grep -n "FORK MIA" -- components/shell/TopBar.tsx lib/ai/pontos/registro.ts lib/ai/inbox-destino.ts lib/ai/agents/publish.ts`.
2. `npx vitest run tests/unit/assistente-faz-com-aprovacao.test.ts tests/unit/assistente-ajuda-cobre-todas-as-telas.test.ts`.
3. Se o diff mexeu em `lib/ai/` ou nas telas que a trilha destaca: `npx vitest run tests/unit/assistente-trilhas-marcadores.test.ts` (um `data-testid` por elemento destacado).
4. MCP (lê só): `plataforma_ver_assistente`, `plataforma_ver_propostas_do_assistente`, `plataforma_ver_trilhas`.

**Riscos.** O assistente só **propõe**; quem decide é a pessoa (regra que não se dobra, seção 1). Tela do
upstream que perde um `data-testid` quebra a trilha sem erro.

### 4. Broadcast unificado · [`broadcast-unificado.md`](broadcast-unificado.md)
**O que faz.** Um produto só chamado Broadcast, com a tela de Campanhas do upstream como base e três
caminhos: número oficial, número por QR (as Campanhas dele) e e-mail. Os motores seguem separados.
**Sem migration própria.** **Mora em** `lib/broadcast/` (`canais-do-disparo.ts`, `lista-unificada.ts`,
`acesso.ts`), `lib/modulos/recusa-por-recurso.ts`, `components/broadcast/`, `app/app/broadcast/`.

**Pontos de encaixe.** `app/app/campaigns/page.tsx` (redireciona para o Broadcast),
`app/app/campaigns/layout.tsx`, `lib/auth/require-role.ts` (a trava por módulo, uma chamada),
`lib/navigation/catalogo.ts` (sai a entrada Campanhas), `.github/workflows/e2e.yml` (a spec nova).

**Protege.** `tests/unit/broadcast-unificado.test.ts`, `navegacao-completude.test.ts`,
`navegacao-registry.test.ts`; `tests/e2e/broadcast-unificado.spec.ts`.

**Conferir.**
1. `git grep -n "FORK MIA" -- app/app/campaigns/page.tsx lib/auth/require-role.ts lib/navigation/catalogo.ts`.
2. `npx vitest run tests/unit/broadcast-unificado.test.ts tests/unit/navegacao-completude.test.ts`.
3. Se o upstream mexeu em `app/app/campaigns/`: o redirecionamento ainda leva a `/app/broadcast`.

**Riscos.** O formulário de Campanhas oferece também o número que só entrega modelo aprovado
(candidato a PR no upstream).

### 5. Cartões e fichas do CRM · [`cartoes-e-fichas.md`](cartoes-e-fichas.md)
**O que faz.** O cartão fechado do funil responde "quanto vale, vai fechar, o que fazer, com quem
está a bola"; o cartão aberto é uma gaveta larga; a ficha do contato mostra as fichas conectadas.
**Migrations** 9012 (sinais do cartão), 9013 (papel do contato na empresa), 0264. **Mora em**
`lib/cartoes/`, `components/cartoes/`. As pessoas do negócio (o `envolvido` do fork, com a lista fechada de
papéis, e o `related` do upstream, v1.88, com papel livre) ficam as duas, sem converter dado (decisão da
.87, Gabriel, 24/10/2026), e uma leitura une as duas: `lib/leads/pessoas-do-negocio.ts` (seção 2.1 do documento).

**Pontos de encaixe.** `components/kanban/KanbanCard.tsx`, `KanbanBoard.tsx`, `FilterBar.tsx`,
`ConversaSlot.tsx`; `app/app/pipelines/[id]/_client.tsx`; `app/app/contacts/[id]/_client.tsx` (a
ficha conectada, uma linha); `app/api/v1/leads/_handler.ts` (`updateLeadHandler`, o "veio da
conversa"); `app/api/v1/pipelines/[id]/board/route.ts`; `app/api/v1/leads/[id]/contatos-relacionados/route.ts`
(três trechos `FORK MIA` que unem as pessoas do negócio dos dois modelos).

**Protege.** `tests/unit/cartao-fechado-mia.test.tsx`, `cartao-aberto-mia.test.tsx`,
`pessoas-do-negocio-dos-dois-modelos.test.ts`, `fichas-conectadas-mia.test.tsx`.

**Conferir.**
1. `git grep -n "FORK MIA" -- components/kanban/KanbanCard.tsx app/api/v1/pipelines/\[id\]/board/route.ts app/api/v1/leads/\[id\]/contatos-relacionados/route.ts`.
2. `npx vitest run tests/unit/cartao-fechado-mia.test.tsx tests/unit/pessoas-do-negocio-dos-dois-modelos.test.ts`.
3. O teste do upstream `contatos-relacionados-nao-vaza-outra-org` segue verde (`git grep -l "contatos-relacionados-nao-vaza" tests`).

**Riscos.** Contrato de altura do cartão (o do upstream, `docs/handoffs/BRIEFING-crm-vivo.md`, seção 5):
linha nova no cartão sem respeitá-lo quebra o quadro. Pessoas do negócio vivem em dois modelos
(`envolvido` do fork e `related` do upstream); a leitura une os dois e não converte dado.

### 6. O cliente modelo · as empresas de demonstração · [`cliente-modelo.md`](cliente-modelo.md)
**O que faz.** Cinco empresas de dados fictícios, em produção, marcadas para que nada saia de verdade
e tiradas dos números da plataforma. A mesma semente gera todas. **Migrations** 9010 (a marca e a
trava), 9016, 9017, 9018, 9020 (convite de equipe sai), 9021, 9043. **Mora em** `lib/demonstracao/`
(`trava.ts`, `selo.ts`, `semente/`), `lib/mcp-plataforma/ferramentas/demonstracao.ts`.

**Pontos de encaixe.** `lib/email/roteador.ts` (a pergunta antes de enviar), `lib/automation/actions/send-email.ts`,
`app/api/v1/messages/_handler.ts` (o 403 `organizacao_de_demonstracao`), `lib/api/errors.ts`,
`app/app/layout.tsx` (o selo), `app/app/team/invite/_components/AvisoDeConviteNaDemonstracao.tsx`,
`lib/catalogo/origens-do-fork.ts` (a origem `demonstracao`). A regra geral é a **R1**.

**Protege.** `tests/unit/cliente-modelo-trava.test.ts`, `cliente-modelo-semente.test.ts`,
`convite-de-equipe-na-demonstracao.test.ts`, `send-email-na-demonstracao.test.ts`,
`mcp-de-demonstracao.test.ts`, `seed-de-demonstracao-recusa-destino-remoto.test.ts`,
`automacoes-de-demonstracao-sao-coerentes.test.ts`, `mcp-externo-na-demonstracao.test.ts`; invariantes
`empresa-de-demonstracao-nao-envia.test.ts`, `cliente-modelo-semente.test.ts`, `mcp-de-demonstracao.test.ts`.

**Conferir.** (Esta é a função mais importante: rode sempre.)
1. Os comandos da **R1**.
2. `npx vitest run tests/unit/cliente-modelo-trava.test.ts tests/unit/send-email-na-demonstracao.test.ts`.
3. MCP (lê só): `plataforma_listar_demonstracoes` (as cinco aparecem marcadas).
4. Ação nova do upstream que "envia algo" (automação, aviso, integração): ela tem porta própria na tabela da seção
   "A trava" do documento? Se não, abra a porta (gatilho em migration 9xxx) antes de implantar.

**Riscos.** A trava não cobre "Testar o agente" (gasta saldo real da OpenAI), configuração em conta de
fora e o e-mail de login (GoTrue); estão no documento. O convite de equipe sai de propósito (9020), com
exceção nomeada e um só chamador.

### 7. Contatos em massa · [`contatos-em-massa.md`](contatos-em-massa.md)
**O que faz.** A planilha de contatos entra com o telefone; "Selecionar todos os N contatos deste
filtro" etiqueta em massa além de 100; o Broadcast explica a lista vazia. **Sem migration** (o carimbo
não muda). **Mora em** `lib/contacts/completar-na-importacao.ts`, `lib/contacts/lote-em-partes.ts`,
`app/api/v1/contacts/bulk/filtro/`, `lib/implantacao/etiquetar-contatos.ts`.

**Pontos de encaixe** (seção 5 do documento, todos `FORK MIA (.97)`): `lib/contacts/csv.ts`
(`HEADER_ALIASES` com `phone`), `app/api/v1/contacts/import/route.ts`, `app/api/v1/contacts/_handler.ts`
(`com_total`), `hooks/contacts/useBulkContacts.ts`, `components/contacts/ImportContactsDialog.tsx`,
`BarraDeContatosEmLote.tsx`, `app/app/contacts/_client.tsx`.

**Protege.** `tests/unit/disparo-conferencia-do-filtro.test.ts`, `mcp-etiquetar-contatos.test.ts`.

**Conferir.**
1. `git grep -n "phone" lib/contacts/csv.ts | head` (o alias do telefone vive).
2. `git grep -n "FORK MIA (.97)" -- lib/contacts app/api/v1/contacts hooks/contacts components/contacts`.
3. `npx vitest run tests/unit/disparo-conferencia-do-filtro.test.ts tests/unit/mcp-etiquetar-contatos.test.ts`.

**Riscos.** O upstream mexe na mesma leitura da importação (`contatosDonosDosExtras`, telefone extra
da ficha): ela entra na lista de quem é conhecido, sem mudar a decisão por linha. LACUNA: não há teste da
importação por planilha de ponta a ponta; confira com um CSV de dado fictício.

### 8. Conversões da Meta por etapa · [`conversoes-da-meta.md`](conversoes-da-meta.md)
**O que faz.** Avisa a Meta de cada etapa do funil (quanto antes o sinal, mais rápido o anúncio aprende);
a volta dos leads de formulário e o diagnóstico "Testar conexão" são nossos; a régua por etapa é do
upstream desde a .72 (0524). **Migrations** 9003, 9010, 9017, 9019 (obsoleta, mantém objetos). **Mora em**
`lib/conversoes-meta/`, `lib/implantacao/conversoes.ts`, `lib/mcp-plataforma/ferramentas/conversoes.ts`,
`components/cartoes/aberto/ConversoesDaOrigem.tsx`.

**As conversões do site** (MIA-169: o cadastro e a assinatura da MIA viram evento de SITE na Meta e importação de
clique no Google, pelo motor do upstream e com regras nossas por etapa) moram em `lib/conversoes/site.ts`,
`lib/conversoes/etapa-site.handler.ts`, `lib/plataformas-de-anuncio/meta/evento-do-site.ts` e
`lib/implantacao/conversoes-do-site.ts`, com o schema na 9170 (`mia_regras_de_conversao_do_site`); a lista fechada
dos pontos de ligação no código do upstream está na seção "Conversões do site" do documento.

**Pontos de encaixe.** `lib/conversoes/gravar-regras-meta.ts` (o miolo tirado da gravação da tela, par
de `gravar-regras-google.ts`), `lib/event-log/register-handlers.ts` (o consumidor dos formulários),
`app/app/settings/conversoes/page.tsx` (o link do negócio na pendência),
`app/actions/settings/conversoesDaMeta.ts`, `lib/plataformas-de-anuncio/meta/diagnostico-de-conversoes.ts`.

**Protege.** `tests/unit/conversoes-da-meta-por-etapa.test.ts`, `conversoes-da-meta-consumidor.test.ts`
(a regra da casa: **uma ida só à Meta por evento**, com os três consumidores juntos),
`conversoes-da-meta-transporte.test.ts`, `conversoes-da-meta-regras-e-diagnostico.test.ts`,
`conversoes-da-meta-acoes.test.ts`, `conversoes-da-meta-tela.test.tsx`, `mcp-de-implantacao-conversoes.test.ts`;
invariante `conversoes-da-meta-por-etapa.test.ts`, `rls-tabelas-da-mia.test.ts`.

**Conferir.**
1. `git grep -n "conversoesDoLeadDeFormulario\|conversaoDoLeadDeFormularioHandler" lib/event-log/register-handlers.ts` (o consumidor segue registrado).
2. `git grep -n "FORK MIA" -- lib/conversoes/gravar-regras-meta.ts app/app/settings/conversoes/page.tsx`.
3. `npx vitest run tests/unit/conversoes-da-meta-consumidor.test.ts tests/unit/conversoes-da-meta-por-etapa.test.ts`.
4. Um consumidor novo de evento de anúncio do upstream repete o envio de um evento? A regra da casa (seção "A regra da casa" do documento) reprova.
5. MCP (lê só): `plataforma_ver_conversoes`, `plataforma_diagnosticar_conversoes_da_meta`.

**Riscos.** Perdas ao adotar a régua do upstream (valor por etapa, canal de entrada, chave por evento) são
candidatas a PR. Falta prova com conta real da Meta. Na demonstração, sem conexão ligada o consumidor para
em `sem_conexao`.

### 9. Cupons, parceiros e comissão · [`cupons-e-parceiros.md`](cupons-e-parceiros.md)
**O que faz.** Cupom de desconto ou de dias grátis (o desconto vai para o Asaas), parceiro que indica e
ganha comissão sobre o líquido, repasse do mês com extrato por e-mail, setup de implantação cobrado à
parte. **Migrations** 9122, 9130, 9131, 9132. **Mora em** `lib/cupons/`, `lib/parceiros/`,
`lib/setup-de-implantacao/`, `components/cupons/`.

**Pontos de encaixe** (seção 12): `lib/cobranca/checkout.ts` (o desconto na assinatura recém-criada),
`lib/cobranca/sincronizar.ts` (`conferirPreco`: preço de cupom não é divergência),
`lib/cobranca/sinal.handler.ts`, `components/auth/SignupForm.tsx`, `lib/auth/schemas.ts`,
`app/actions/auth/signUp.ts`, `app/(public)/signup/page.tsx`, `app/auth/callback/route.ts` (o cupom no
cadastro pelo Google), `lib/auth/public-paths.ts` (a consulta pública), `app/admin/(protected)/cobranca/page.tsx`.

**Protege.** `tests/unit/cupons-regras.test.ts`, `cupons-desconto-no-asaas.test.ts`,
`cupons-no-passo-e-setup.test.ts`, `cupom-no-cadastro-pelo-google.test.ts`,
`parceiros-comissao-e-repasse.test.ts`, `cupons-e-parceiros.test.ts`, `mcp-de-implantacao-cupons-e-parceiros.test.ts`;
invariante `tests/invariants/cupons-e-parceiros.test.ts`.

**Conferir.**
1. `git grep -n "FORK MIA" -- lib/cobranca/checkout.ts lib/cobranca/sincronizar.ts lib/cobranca/sinal.handler.ts app/auth/callback/route.ts`.
2. `npx vitest run tests/unit/cupons-desconto-no-asaas.test.ts tests/unit/cupom-no-cadastro-pelo-google.test.ts`.
3. Se o upstream mexeu na cobrança (`lib/cobranca/`): a assinatura recém-criada ainda recebe o desconto.
4. MCP (lê só): `plataforma_ver_cupons`, `plataforma_ver_parceiros`, `plataforma_ver_repasses`.

**Riscos.** O repasse é Pix feito por fora pela Time (`plataforma_marcar_repasse_pago` registra). Cobrança
do upstream que passa a recalcular preço sem olhar o cupom desfaz o desconto em silêncio.

### 10. Disparo de e-mail marketing · [`email-marketing.md`](email-marketing.md)
**O que faz.** Campanhas de e-mail para a base da empresa, pelo domínio dela, com descadastro de um
clique, lista de supressão, aquecimento e cobrança da mesma carteira do número oficial; transporte é a
Amazon (SES v2). **Migrations** 9060 a 9065, 9110 (preço por plano). **Mora em** `lib/email-marketing/`,
`lib/email/ses.ts`, `app/api/v1/email-marketing/`, `app/api/v1/webhooks/email-marketing/`,
`app/preferencias/[token]/`, `components/email-marketing/`.

**Pontos de encaixe.** `lib/lgpd/export-collector.ts` (a chamada; a leitura mora em `export-collector-mia.ts`) e `copia-do-titular.ts` (duas seções do relatório do
titular), `lib/navigation/catalogo.ts` e `interface.ts`, `lib/recursos-opcionais/*`, `lib/auth/public-paths.ts`
(preferências), `lib/env.ts`, `docker/scheduler/entrypoint.sh` (cron `email-marketing`),
`app/app/contacts/[id]/_client.tsx` (o consentimento na ficha), `lib/planos-mia/preco-por-email.ts`.

**Protege.** `tests/unit/email-marketing-regras.test.ts`, `email-marketing-rotas-publicas.test.ts`,
`email-marketing.test.ts`, `preco-do-email-por-plano.test.ts`, `mcp-de-implantacao-email-marketing.test.ts`;
invariante `tests/invariants/email-marketing.test.ts` (isolamento, demonstração, supressão que só
acrescenta, anonimização, débito por lote).

**Conferir.**
1. `git grep -n "travaDaDemonstracao" lib/email-marketing/envio.ts` (a porta do código; a do banco é `trg_mia_email_demonstracao_nao_envia`).
2. `git grep -n "email-marketing" docker/scheduler/entrypoint.sh lib/auth/public-paths.ts`.
3. `npx vitest run tests/unit/email-marketing-regras.test.ts tests/unit/email-marketing-rotas-publicas.test.ts`.
4. Se o upstream mexeu em `lib/email/` (roteador, SMTP, Resend): `lib/email/ses.ts` não pode depender do que ele mudou.
5. MCP (lê só): `plataforma_ver_email_marketing`, `plataforma_ver_campanhas_de_email`.
6. Desde a MIA-609 o POST de `email-marketing/textos` grava pela `salvarVersaoDoTexto` de `lib/email-marketing/consentimentos.ts`, a mesma de `plataforma_garantir_textos_de_consentimento`; a classe de cada rota `email-marketing/*` está em `lib/mcp-plataforma/cobertura-das-rotas.ts`.

**Riscos.** Tópicos de assunto ainda não existem. A imagem do bloco vai para o bucket privado
`email-marketing-imagens`; imagem apagada da campanha não sai do bucket.

### 11. Empresa única · [`empresa-unica.md`](empresa-unica.md)
**O que faz.** Um cadastro de empresa só: a ponte entre `companies` (upstream) e `crm_empresas` (fichas,
cartões, obrigações, importação), com a consulta à Receita só pela tela. **Migrations** 9032, 9033, 9034
(e 9013). **Mora em** `lib/empresas/`, `app/api/v1/empresas/`, `lib/mcp-plataforma/ferramentas/empresa.ts`.

**Pontos de encaixe.** `lib/crm-b2b/import-process.ts` (a planilha do upstream reaproveita a empresa sem
CNPJ), `app/api/v1/companies/route.ts` e `[id]/route.ts` (o INSERT direto segue só do gestor),
`app/api/v1/imports/route.ts`, `app/actions/settings/updateTenant.ts`, `app/app/companies/[id]/page.tsx`,
a ficha do contato (`FichaConectadaDoContato`, uma linha).

**Protege.** `tests/unit/empresa-unica.test.ts`, `empresa-unica-lista-e-receita.test.ts`,
`papel-do-contato-na-empresa.test.ts`, `fichas-conectadas-mia.test.tsx`, `mcp-de-migracao-vinculos.test.ts`,
`mcp-de-migracao-importa-em-silencio.test.ts`; invariantes `hardening-definer-varredura.test.ts`,
`rls-tabelas-da-mia.test.ts`.

**Conferir.**
1. `git grep -n "fn_mia_gravar_empresa" -- lib app | head` (a escrita passa pela função nossa).
2. `git grep -n "FORK MIA" -- lib/crm-b2b/import-process.ts app/api/v1/companies`.
3. `npx vitest run tests/unit/empresa-unica.test.ts tests/unit/papel-do-contato-na-empresa.test.ts`.
4. Código novo do upstream que escreve em `companies` direto: ele cria a empresa duas vezes?

**Riscos.** A parte 5 (as pessoas do negócio alinhadas e a saída de `crm_empresas`) ficou para depois.
A demonstração não consulta a Receita (a trava vem antes da rede).

### 12. A IA responde a mensagem pendente · [`ia-responde-pendente.md`](ia-responde-pendente.md)
**O que faz.** Quando a equipe devolve a conversa, ou o silêncio de 5 minutos acaba, a IA responde o que o
cliente deixou pendente em vez de calar; e a pausa por outra conversa do mesmo contato aparece numa faixa.
**Sem migration** (a 9054 que o documento cita é de uma frente anterior). **Mora em**
`lib/escalacao/mensagem-pendente.ts`, `lib/escalacao/pausa-por-outra-conversa.ts`,
`components/inbox/FaixaDaPausaPorOutraConversa.tsx`, `app/api/v1/cron/ia-pendente/`.

**Pontos de encaixe** (seção 5; todos `FORK MIA (.107)`): `lib/escalacao/retomada.ts` (a opção `responderPendente`),
`app/api/v1/conversations/[id]/release/route.ts`, `app/api/v1/conversations/[id]/close/route.ts`
(`responderPendente: false`), `lib/escalacao/handoff-tecnico.ts` (`responderPendente: false`),
`lib/agent-engine/agent/inbound-turn.ts` (`registrarPausaPorOutraConversa`),
`components/inbox/ConversationHeader.tsx`, `docker/scheduler/entrypoint.sh` (cron `ia-pendente`).

**Protege.** `tests/unit/ia-responde-pendente.test.ts`, `ia-responde-pendente-faixa.test.tsx`.

**Conferir.**
1. `git grep -n "FORK MIA (.107)" -- lib/escalacao lib/agent-engine/agent/inbound-turn.ts app/api/v1/conversations components/inbox`.
2. `git grep -n "responderPendente" lib app | wc -l` (as quatro chamadas em `retomada.ts`, `release`, o fechamento (`conversations/[id]/_handler.ts` desde a v1.124), `handoff-tecnico`).
3. `npx vitest run tests/unit/ia-responde-pendente.test.ts tests/unit/ia-responde-pendente-faixa.test.tsx`.
4. Se o upstream mexeu em `inbound-turn.ts` ou `retomada.ts`: reconferir os dois casos do documento (seção 1).

**Riscos.** `inbound-turn.ts` é o arquivo do upstream que mais recebe encaixe nosso (aqui e na trava de
robô, função 22): o merge dele é o mais provável de desligar uma das duas.

**Convive com a retomada ao devolver do upstream** (v1.125, `lib/escalacao/retomada-ao-devolver.ts`,
opção do agente `trigger_config.resume_on_handback`, nasce desligada). As duas falam na devolução, mas
nunca pelo mesmo caso: a do fork só pede o turno quando a ÚLTIMA fala é do cliente, sem saída depois
dela; a do upstream só enfileira quando a última fala é da EQUIPE (`ultima_fala_nao_e_da_equipe`
recusa o resto) e recua se houver follow-up vivo. Se o upstream afrouxar essa recusa, as duas
mandariam mensagem na mesma devolução: conferir na fusão.

### 13. Jornada de assinatura: a cobrança · [`jornada-de-assinatura.md`](jornada-de-assinatura.md)
**O que faz.** A empresa que chega pelo site escolhe um plano, se cadastra, testa, paga e usa o que o
plano libera, sem ninguém da Time no meio; a Time acompanha e recebe no zap só o que exige ação. Tudo sai
desligado. Desde a MIA-168, todo cadastro do `/signup` vira lead no funil "MIA - SDR" da Time e anda nele
(seção 12 do documento). Desde a MIA-250 D, o plano diz quantos agentes de IA a empresa cria (seção 2.4;
inerte até um plano ter teto). **Migrations** 9070 (o plano libera módulo), 9071 (origem), 9072 (crédito por Pix), 9110, 0245,
9169 (o cadastro no CRM da Time), 9174 (o teto de agentes de IA, `trg_mia_trava_agentes_do_plano`).
**Mora em** `lib/planos-mia/`, `components/planos-mia/`, `lib/carteira/compra-pelo-asaas.ts`, `app/precos/`. O lead
do cadastro (MIA-168) mora em `lib/planos-mia/lead-do-cadastro*.ts` e `lib/planos-mia/origem-do-cadastro.ts`, com o
núcleo comum com o raio-X em `lib/time/captacao-na-time.ts`.

**Pontos de encaixe** (seção 11; os espelhos das rotas do card Cobrança, seção 6): `lib/modulos/liberacao.ts` (`moduloLiberado`, `modulosDaOrganizacao`
somam o plano), `lib/cobranca/sincronizar.ts` (`aplicarRegua`) e `lib/cobranca/troca.ts`,
`lib/cobranca/sinal.handler.ts`, `lib/cobranca/rodada.ts`, `lib/cobranca/emails.ts`,
`app/api/v1/cron/cobranca/route.ts` (a rodada da jornada depois da do upstream),
`lib/agent-engine/edge/llm/orcamento.ts`, `lib/ai/inbox-destino.ts` (`ref_kind` `plano`),
`lib/crm-b2b/route-helpers.ts`, `components/auth/SignupForm.tsx`, `app/actions/registration/decide.ts`,
`components/cobranca/PainelDaAssinatura.tsx`, `lib/auth/public-paths.ts` (`/precos`). MIA-168:
`app/actions/auth/signUp.ts` (`registrarCadastroDoSignup`), `app/(public)/signup/page.tsx` e
`components/auth/SignupForm.tsx` (`mia_origem`), `lib/auth/schemas.ts`, `lib/cobranca/sinal.handler.ts`
(`informarPagamentoATime`) e `lib/event-log/register-handlers.ts` (`leadDoCadastroHandler`). MIA-250 D (o teto de
agentes, `lib/planos-mia/limite-de-agentes.ts`): os sete pontos de criação de agente (seção 2.4), `lib/cobranca/troca.ts`,
`components/admin/tenants/CardDeCobranca.tsx` (`FRASE_DO_EXCEDENTE.agentes`) e `components/cobranca/PainelDaAssinatura.tsx`.

**Protege.** `tests/unit/jornada-de-assinatura.test.ts`, `jornada-tudo-desligado.test.ts`, `planos-mia-regras.test.ts`, `entrada-paga-sem-aviso-de-suspensa.test.ts`, `rotina-pula-modulo-fora-do-plano.test.ts`, `compra-de-creditos-pelo-asaas.test.ts`, `mcp-de-implantacao-cobranca.test.ts`, `lead-do-cadastro.test.ts`, e
`tests/invariants/cadastro-na-time.test.ts`; MIA-250 D: `tests/invariants/limite-de-agentes-do-plano.test.ts`,
`limite-de-agentes-do-plano.test.tsx`, `mcp-de-implantacao-limite-de-agentes.test.ts`, `agente-acima-do-teto-do-plano.test.ts`.

**Conferir.**
1. `git grep -n "FORK MIA" -- lib/modulos/liberacao.ts lib/cobranca/sincronizar.ts lib/cobranca/rodada.ts app/api/v1/cron/cobranca/route.ts`.
   O lead do cadastro: `git grep -n "MIA-168" -- app/actions/auth/signUp.ts lib/cobranca/sinal.handler.ts lib/event-log/register-handlers.ts components/auth/SignupForm.tsx`.
2. `npx vitest run tests/unit/jornada-tudo-desligado.test.ts tests/unit/entrada-paga-sem-aviso-de-suspensa.test.ts tests/unit/rotina-pula-modulo-fora-do-plano.test.ts`.
3. `lib/cobranca/sincronizar.test.ts` (do upstream) tem um caso trocado pela regra do fork, marcado `FORK MIA`: se a fusão o reverteu, o teste pede o aviso de "suspensa" que a regra da entrada paga cala.
4. MCP (lê só): `plataforma_ver_assinatura`, `plataforma_listar_modulos`, `plataforma_ver_cobranca`.
5. MIA-250 D: caminho NOVO do upstream que cria agente já é pego pelo gatilho da 9174; só falta a frase. `git grep -n "MIA-250 D" -- app lib components`
   (os sete pontos, a troca e o painel) e, no banco, `select tgname from pg_trigger where tgname = 'trg_mia_trava_agentes_do_plano'`.

**Riscos.** O upstream mexe muito em `lib/cobranca/` (zona quente). "Tudo desligado" é a premissa: função
nova ligada por padrão reprova `jornada-tudo-desligado`.

### 14. Leads dos formulários da Meta · [`leads-da-meta.md`](leads-da-meta.md)
**O que faz.** Os anúncios de cadastro instantâneo entregam o lead direto no funil (contato, negócio,
respostas, origem do anúncio e automações de "lead criado"), por consulta periódica e, se disponível, em
tempo real. Cada Página é de uma empresa. **Migrations** 9003, 9004, 9005, 9008, 9009, 9017.
**Mora em** `lib/leads-da-meta/`, `lib/plataformas-de-anuncio/meta/leads.ts`,
`app/api/v1/leads-da-meta/`, `app/api/v1/webhooks/leads-da-meta/`, `app/api/v1/cron/leads-da-meta/`.

**Pontos de encaixe.** `lib/ai/inbox-destino.ts` (o aviso quando a leitura para),
`lib/modulos/vendaveis.ts` (`LEADS_DA_META_E_MODULO_VENDAVEL`), `app/app/settings/meta-ads/page.tsx` e
`_formularios.tsx`, `createLeadHandler` (`app/api/v1/leads/_handler.ts`, que a gravação chama),
`registrarCaptacao` em `webhook_lead_captures`, `docker/scheduler/entrypoint.sh` (cron a cada 5 min).

**Protege.** `tests/unit/paginas-da-meta-por-empresa.test.ts`; invariante
`tests/invariants/paginas-da-meta-por-empresa.test.ts`.

**Conferir.**
1. `git grep -n "Formulario_Meta" -- lib` (a etiqueta-contrato; renomear desliga a régua de follow-up em silêncio).
2. `git grep -n "leads-da-meta" docker/scheduler/entrypoint.sh`.
3. `npx vitest run tests/unit/paginas-da-meta-por-empresa.test.ts`.
4. Se o upstream mudou `createLeadHandler`, `mapInboundPayload` ou o evento `lead.created`: a gravação (`lib/leads-da-meta/gravar.ts`) ainda os usa na mesma assinatura.
5. MCP (lê só): `plataforma_ver_conversoes` mostra a chave de leads de formulário; a ligação é `plataforma_ligar_leads_de_formulario_da_meta`.

**Riscos.** `ad_source_id` fica vazio de propósito (é o `meta_lead_id` do negócio que volta para a Meta).
LACUNA: o único teste de unidade é o das Páginas por empresa; a gravação e a deduplicação só se provam
com a conta real da Meta.

### 15. MCP de implantação · [`mcp-de-implantacao.md`](mcp-de-implantacao.md)
**O que faz.** O MCP de plataforma (`/api/mcp/plataforma`) cria o cliente e o monta por dentro (empresa,
funil, catálogo, etiquetas, conhecimento, follow-up, agente, automações, agenda, equipe, conversões,
canais, os avisos da equipe), de modo que uma sessão do Claude Code implanta tudo conversando. **Migrations** 9022, 9045 e 9180 (as
funções copiadas do upstream: o dono do contato, a distribuição do número e, MIA-469, o aviso de caso e o de agendamento), 9030, 9031, 9040 a 9042. **Mora em** `lib/mcp-plataforma/`
(`ferramentas.ts`, `operacoes.ts`, `servidor.ts`, `ferramentas/*`), `lib/implantacao/`, `lib/paineis/`.
Desde a MIA-309, a operação `definir_teto_de_ia` (`plataforma_definir_teto_de_ia`, em
`lib/mcp-plataforma/ferramentas/teto-de-ia.ts`): o teto de IA de uma empresa (`ai_budgets`), com a regra
de `lib/ai/budget/mudanca-do-teto.ts`, a mesma que a rota `/api/v1/ai/budget` do upstream agora chama.
Desde a MIA-607, a agenda da empresa (`lib/implantacao/agenda-da-empresa.ts`): os endereços salvos
(`plataforma_garantir_enderecos_da_agenda`) e os dias fora da rotina, o feriado da empresa inclusive
(`plataforma_garantir_dias_fora_da_rotina`), e as 25 rotas `agenda/*` com classe na catraca
(`lib/mcp-plataforma/cobertura-das-rotas.ts`). Os prazos da agenda só se leem: a gravação exige sessão com
MFA (`fn_agenda_settings`) e fica na tela (MIA-610).
Desde a MIA-609, as versões do texto de consentimento do e-mail marketing
(`plataforma_garantir_textos_de_consentimento`, pela mesma `salvarVersaoDoTexto` da rota
`email-marketing/textos`, em `lib/email-marketing/consentimentos.ts`) e as 21 rotas do e-mail marketing
(`email-marketing/*`, `campaigns/[id]/[acao]` e `campaign-suppressions/[id]`) com classe na catraca. O MCP
continua sem disparar: confirmar, pausar, retomar e cancelar são do cliente, na tela.
Desde a MIA-613, as 13 rotas da comanda, dos lançamentos, da fidelidade e dos honorários com classe na
catraca, todas `dia_a_dia`, sem ferramenta nova: o MCP não abre, não finaliza, não estorna, não fatura,
não lança e não paga. A cerca `tests/unit/mcp-nao-mexe-no-dinheiro-do-cliente.test.ts` segura isso.
Desde a MIA-616, as 10 rotas que sobravam sem decisão (prévias, arquivo binário, agenda do celular,
números de voz e cadências) com classe na catraca: 8 ficam na tela, com o motivo, e `cadencias` e
`cadencias/configuracao` são `pendente` da MIA-20. Nenhuma ferramenta nova. As outras três da tarefa
(`ai/knowledge/busca`, `ai/voz/preview` e `settings/sons`) ficaram com a classe do #258 e do #259.

**Pontos de encaixe.** As **seis rotas do upstream** de onde a lógica foi tirada para uma função
compartilhada, e as rotas espelhadas (seção 5): a cerca dos espelhos guarda a impressão de cada uma e
**reprova quando o código da rota muda**, para alguém reler o espelho. Também
`lib/ai/trava-da-ia-na-rota.ts` (o token nunca escolhe IA) e o token `dsk_` do upstream
(`resolveAuthDual`). Desde a v1.121, `lib/ai/agents/edicao.ts` (salvar rascunho, publicar e
reverter o agente, que o upstream tirou da tela para o MCP de agentes dele usar também): a trava
da IA mora ali, pelo `quemPede` do ator; sem ele (o token), vale `TOKEN_NAO_ESCOLHE_IA` (a mesma
constante das rotas) e ninguém escolhe IA. No fork o `crm_save_ai_agent_draft` do upstream não
oferece `provedor` nem `modelo` (MIA-115). Desde a MIA-309, `app/api/v1/ai/budget/route.ts`
(`FORK MIA (MIA-309)`): a escada, o piso, a carência, o desarme e o schema do PATCH saíram para
`lib/ai/budget/mudanca-do-teto.ts`, que o MCP também usa; a rota só lê, chama a regra, grava e audita. A conferência de sobreposição entre o MCP de agentes da
empresa e o nosso está em `mcp-de-implantacao.md`, "O MCP de agentes da empresa e o MCP de plataforma".

**Protege.** `tests/unit/mcp-de-implantacao-ferramentas.test.ts`, `mcp-de-implantacao-espelhos.test.ts`, `mcp-de-implantacao-operacoes.test.ts`, `mcp-de-implantacao-ponta-a-ponta.test.ts`, `mcp-de-plataforma-escopo.test.ts`, `distribuicao-do-numero-pela-plataforma.test.ts`, `dono-do-contato-pela-plataforma.test.ts`, `avisos-da-equipe-pela-plataforma.test.ts`, `mcp-de-implantacao-agenda-da-empresa.test.ts` (MIA-607) e `mcp-de-implantacao-avisos-da-equipe.test.ts` (MIA-469: a 9180, a ferramenta e a leitura com o telefone só no final), `mcp-de-implantacao-servidores-mcp-do-agente.test.ts` (os servidores MCP por agente, 9095), `mcp-de-implantacao-financeiro-proposta-obrigacao-agenda.test.ts` (MIA-539: o catálogo financeiro, ver e ajustar o modelo de proposta, tirar o tipo de obrigação e o título da agenda), `mcp-de-implantacao-duplicar-memoria-raio-x-incidente.test.ts` (MIA-546: duplicar agente, ajustar anotação da memória, ajustar raio-X e dar baixa em incidente), `mcp-de-implantacao-campanhas-de-whatsapp.test.ts` (MIA-547: o rascunho de campanha de WhatsApp, os textos salvos, a lista de exclusão e a prévia, com a porta do módulo `disparador`), `mcp-de-implantacao-broadcast-e-apresentacao.test.ts` (MIA-552: o rascunho do Broadcast oficial, com a porta do módulo `disparador`, e a apresentação do produto pela IA), `mcp-de-implantacao-teto-de-ia.test.ts` (MIA-309: o teto pela regra do PATCH, a reexecução, as recusas e a operação própria; com `tests/unit/api-orcamento-de-ia.test.ts`, a rota do upstream depois da extração), `mcp-de-implantacao-pessoas-planilha-art15-interface.test.ts` (MIA-553: a planilha da tela Importações, a pessoa pelo contato, as alíneas do art. 15 e o menu da pessoa), `mcp-de-implantacao-cold-call.test.ts` (MIA-562: o funil de cold call e o roteiro pelo espelho da rota, a reexecução, as duas recusas do módulo e a leitura em `plataforma_ver_funis`) e a família `mcp-de-implantacao-novidades-do-upstream-*.test.ts`. A trava da IA no token do MCP de agentes do upstream: o `describe` "edição pelo token do MCP" de `tests/unit/trava-da-ia-portas.test.ts` (chama o `edicao.ts` direto com ator de token, cada caso com o controle da plataforma, mais o esquema do rascunho; MIA-115/MIA-116).

**Conferir.**
1. `npx vitest run tests/unit/mcp-de-implantacao-espelhos.test.ts` (vermelho = o upstream mudou uma rota espelhada: releia o espelho e regrave a impressão) Desde a MIA-607 a cerca guarda também `agenda/enderecos` e `agenda/excecoes`: vermelho nelas = releia `lib/implantacao/agenda-da-empresa.ts`.
2. `npx vitest run tests/unit/mcp-de-implantacao-ferramentas.test.ts tests/unit/mcp-de-plataforma-escopo.test.ts`.
3. Função nova do upstream na faixa fundida: existe `mcp-de-implantacao-novidades-do-upstream-<versão>.test.ts` para ela? (R5)
4. MCP (lê só, na demonstração): `plataforma_ver_catalogo`, `plataforma_ver_implantacao`, `plataforma_ver_configuracao`.
5. Se o upstream mexeu em `lib/ai/agents/edicao.ts` ou em `lib/mcp/tools/agentes.ts`: `npx vitest run tests/unit/trava-da-ia-portas.test.ts` (vermelho no `describe` do token = o MCP dele passou a escolher IA, ou `provedor`/`modelo` voltaram ao esquema do `crm_save_ai_agent_draft` na fusão: tire de novo, com o `FORK MIA` do lado).
6. Se o upstream mexeu em `app/api/v1/ai/budget/route.ts` (MIA-309): `git grep -n "decidirMudancaDoTeto\|pedidoDoTetoSchema" -- app/api/v1/ai/budget/route.ts lib/mcp-plataforma/ferramentas/teto-de-ia.ts` (**as duas portas usam a mesma regra**) e `npx vitest run tests/unit/api-orcamento-de-ia.test.ts tests/unit/mcp-de-implantacao-teto-de-ia.test.ts`. Regra nova do upstream no PATCH entra em `mudanca-do-teto.ts`, não na rota; se ele mudou o corpo, regenere o contrato (`UPDATE_CONTRATO=1`, `tests/unit/modulo-contrato-congelado.test.ts`).

**Riscos.** Uma ferramenta que grava passa pelo mesmo caminho da tela; se o caminho do upstream ganhar
um passo, o espelho fica atrás. A tela de tokens lista `OPERACOES`: chave nova aparece sozinha, sem migration.

### 16. MCP de migração · [`mcp-de-migracao.md`](mcp-de-migracao.md)
**O que faz.** Ferramentas do MCP de plataforma para trazer a base de outro CRM (empresas, contatos,
negócios, materiais) sem ninguém clicar na tela, sem disparar automação nem aviso. **Migration** 9022 (a
dependência). **Mora em** `lib/mcp-plataforma/importacao/` (um arquivo por assunto).

**Pontos de encaixe.** `FERRAMENTAS_DE_IMPORTACAO` em `lib/mcp-plataforma/ferramentas.ts`,
`OPERACOES_DE_IMPORTACAO` em `operacoes.ts`, `AREAS_DE_IMPORTACAO` (checklist), `argumentosParaAuditoria`
em `lib/mcp-plataforma/servidor.ts`, `app/api/v1/leads/_handler.ts` (`createLeadHandler` aceita
`importacao_silenciosa`: leva a história de origem e **não emite `lead.created`**),
`lib/audit/actions.ts` (`plataforma.importacao`).

**Protege.** `tests/unit/mcp-de-migracao-base.test.ts` (reprova se uma das ligações se perder),
`mcp-de-migracao-contatos.test.ts`, `mcp-de-migracao-empresas.test.ts`, `mcp-de-migracao-negocios.test.ts`,
`mcp-de-migracao-vinculos.test.ts`, `mcp-de-migracao-materiais.test.ts`, `mcp-de-migracao-importa-em-silencio.test.ts`.

**Conferir.**
1. `git grep -n "importacao_silenciosa" -- app lib`.
2. `npx vitest run tests/unit/mcp-de-migracao-base.test.ts tests/unit/mcp-de-migracao-importa-em-silencio.test.ts`.
3. Se o upstream mudou o `createLeadHandler`: a importação continua sem emitir evento (senão dispara régua e aviso para a base inteira).
4. MCP (lê só): `plataforma_ver_importacao`.

**Riscos.** O ponto sensível é o "silencioso": um evento a mais num handler do upstream vira disparo em
massa para contatos importados.

### 17. Documentos e obrigações com vencimento · [`obrigacoes.md`](obrigacoes.md)
**O que faz.** Os documentos e deveres que se repetem (alvará, AVCB, CNH, relatório mensal) viram uma lista
só, **Obrigações**, com avisos que saem pelas automações; o agente de IA propõe e a pessoa confirma.
**Migrations** 9018 (e 9010 para a demonstração). **Mora em** `lib/obrigacoes/`, `components/obrigacoes/`,
`app/app/obrigacoes/`, `app/api/v1/obrigacoes/`, `app/api/v1/cron/obrigacoes-avisos/`.

**Pontos de encaixe.** `lib/schemas/webhooks.ts` (os cinco gatilhos que o motor reconhece, e a recusa do
gatilho "de X dias" sem o X), `lib/automation/engine.ts` (um ramo em `buildContext` para `mia_obrigacao`),
`app/app/webhooks/_components/labels.ts` e `RuleEditor.tsx`, `components/kanban/KanbanCard.tsx` (o aviso no
rodapé), `lib/mcp/tools/index.ts` e `lib/leads/escopo-de-funil.ts` (as duas ferramentas do agente),
`lib/lgpd/export-collector.ts`, `docker/scheduler/entrypoint.sh`, `lib/navigation/catalogo.ts`.

**Protege.** `tests/unit/obrigacoes.test.ts`, `obrigacoes-situacao.test.ts`, `obrigacoes-gatilhos.test.ts`, `obrigacoes-contexto-da-automacao.test.ts`, `obrigacoes-ferramentas-do-agente.test.ts`, `obrigacoes-pelo-mcp.test.ts` (e `obrigacoes-*.test.ts*`).

**Conferir.**
1. `git grep -n "mia_obrigacao" lib/automation/engine.ts lib/schemas/webhooks.ts` (o ramo e os gatilhos vivos).
2. `npx vitest run tests/unit/obrigacoes-gatilhos.test.ts tests/unit/obrigacoes-contexto-da-automacao.test.ts`.
3. Se o upstream reescreveu o motor de automação (`lib/automation/`): reconferir o contexto da automação e a recusa do gatilho sem X.
4. MCP (lê só): `plataforma_ver_obrigacoes`.

**Riscos.** Os avisos reutilizam as automações; o e-mail delas passa pela trava da demonstração (R1).

### 18. Pagamento no início · [`pagamento-no-inicio.md`](pagamento-no-inicio.md)
**O que faz.** Quem chega num plano de entrada paga paga na própria tela (Pix, cartão ou boleto) antes de
montar a MIA; quem chega num plano com teste escolhe como paga depois; a nota fiscal sai pelo Asaas só
quando o dinheiro entra; no fim do teste sem pagar, bloqueia. **Migrations** 9120 (dados fiscais), 9121
(pagamento inicial), 9122 (bloqueio no fim do teste), 9125. **Mora em** `lib/dados-fiscais/`,
`lib/asaas-mia/`, `lib/pagamento-inicial/`, `components/pagamento-inicial/`.

**Pontos de encaixe** (seção 10, `FORK MIA (.96)`): `lib/auth/server.ts` (`resolveActiveOrg`: o destino da
empresa parada), `app/app/layout.tsx`, `app/onboarding/layout.tsx`, `app/onboarding/page.tsx`,
`app/account-suspended/page.tsx`, `components/auth/SignupForm.tsx`, `lib/auth/schemas.ts`,
`app/actions/auth/signUp.ts`, `lib/cobranca/sincronizar.ts` (`aplicarRegua`: o gancho do fim do teste),
`lib/cobranca/sinal.handler.ts`, `app/admin/(protected)/cobranca/page.tsx`, `lib/auth/public-paths.ts`;
(.99) `lib/lgpd/export-collector.ts` (`exportarDadosDeCobrancaDaEmpresa`, que chama `copiaDosDadosDeCobranca` em `export-collector-mia.ts`).

**Protege.** `tests/unit/pagamento-no-inicio.test.ts`, `pagamento-inicial-servico.test.ts`,
`pagamento-inicial-cartao-rota.test.ts`, `pagamento-inicial-rotas.test.ts` (a guarda e as decisões das rotas e o CPF ou CNPJ que não muda depois do primeiro pagamento, MIA-664),
`pagamento-inicial-fim-do-teste.test.ts`, `dados-fiscais-regras.test.ts`,
`asaas-da-mia.test.ts`, `cartao-fora-dos-registros.test.ts`, `lgpd-dados-de-cobranca-da-empresa.test.ts`,
`lgpd-empresa-redigida-exporta.test.ts`; invariante `tests/invariants/pagamento-no-inicio.test.ts`.

**Conferir.**
1. `git grep -n "FORK MIA (.96)" -- lib/auth/server.ts app/app/layout.tsx app/onboarding lib/cobranca/sincronizar.ts`.
2. `npx vitest run tests/unit/pagamento-inicial-fim-do-teste.test.ts tests/unit/cartao-fora-dos-registros.test.ts`.
3. Se o upstream mexeu em `resolveActiveOrg` ou no layout do app: a empresa parada ainda vai para o passo "Pagamento".
4. MCP (lê só): `plataforma_ver_cobranca`, `plataforma_listar_pedidos_de_cadastro`.

**Riscos.** O cartão nunca fica em registro nosso. Em modo teste o sandbox do Asaas gera Pix simulado;
falta o Pix real visto pelo dono.

### 19. Os primeiros passos · [`primeiros-passos.md`](primeiros-passos.md)
**O que faz.** O caminho de quem acabou de entrar até a empresa estar de pé: o modelo do segmento, o "o
que falta", o assistente ao lado do passo, as propostas. Estende o `/onboarding` do upstream. **Migrations**
9070, 9071, 9080, 9081, 9082. **Mora em** `lib/onboarding/` (`modelos-de-agente-da-mia.ts`,
`pacotes-da-mia.ts`), `lib/assistente/propostas/`, `lib/assistente/retratos.ts`.

**Pontos de encaixe** (seção 7, lista fechada): `lib/schemas/onboarding.ts` (`welcome.segmento`),
`app/onboarding/welcome/_form.tsx`, `app/actions/onboarding/acceptWelcome.ts`,
`app/onboarding/setup-ai/_form.tsx`, `app/actions/onboarding/createDefaultAgent.ts`,
`app/onboarding/funil/_client.tsx`, `app/actions/onboarding/montarQuadro.ts`,
`app/onboarding/connect-whatsapp/_client.tsx`, `app/onboarding/layout.tsx`, `app/app/page.tsx`,
`app/app/layout.tsx`, `lib/ai/agents/publish.ts`, `tests/e2e/wizard-do-funcionario.spec.ts`.

**Protege.** `tests/unit/raiz-do-app-respeita-o-passo-a-passo.test.ts`,
`welcome-do-upstream-funciona-sozinho.test.tsx`, `primeiros-passos-do-assistente.test.ts`.

**Conferir.**
1. `git grep -n "FORK MIA" -- app/onboarding lib/schemas/onboarding.ts app/actions/onboarding`.
2. `npx vitest run tests/unit/welcome-do-upstream-funciona-sozinho.test.tsx tests/unit/raiz-do-app-respeita-o-passo-a-passo.test.ts`.
3. Se o upstream mexeu nos seis passos ou no ensaio sem envio: o nosso entra por ponto pequeno; reconferir "A MIA leu como".
4. MCP (lê só): `plataforma_ver_implantacao` (a lista do "o que falta").

**Riscos.** O e2e do upstream do wizard foi ajustado (aceita "Comecei por um quadro pronto"); se ele
reescrever o teste, o ajuste some.

### 20. O produto ou serviço no negócio · [`produto-no-negocio.md`](produto-no-negocio.md)
**O que faz.** O negócio diz o que foi vendido: itens do catálogo com preço congelado e valor que soma, a
janela "Marcar como ganho" no botão e no arrasto, a palavra e as duas opções por funil, dois quadros no
relatório de vendas, comanda do ganho por item. Com as vendas registradas do upstream (v1.124), o negócio com item continua com o valor dos itens. **Migrations** 9160, 9161 (as duas primeiras da faixa 9160-9169), 9167. **Mora em**
`lib/produto-no-negocio/`, `components/produto-no-negocio/`, `hooks/produto-no-negocio/`,
`app/api/v1/leads/[id]/itens/`, `app/api/v1/pipelines/[id]/produto-no-negocio/`,
`lib/mcp-plataforma/ferramentas/produto-no-negocio.ts`.

**Pontos de encaixe** (seção 10, `FORK MIA (.109)`): `components/kanban/LeadFieldsForm.tsx`,
`NewLeadDialog.tsx`, `KanbanCard.tsx`, `KanbanCardActions.tsx` ("Marcar como ganho" abre a janela),
`KanbanBoard.tsx` (a janela no arrasto), `hooks/kanban/useUpdateLead.ts`, `lib/schemas/settings.ts`
(`vocabulary.produto`, `pedir_produto_no_ganho`), `app/api/v1/leads/[id]/win/route.ts` e `move/route.ts`
(a recusa do ganho sem item), `app/api/v1/proposals/[id]/send/route.ts` (o recálculo do valor),
`lib/financeiro/comanda-do-ganho.ts` e `.handler.ts`, `app/app/settings/tenant/pipelines/_client.tsx`; e `FORK MIA (fusão v1.124)` em `LeadFieldsForm.tsx` e `components/inbox/CRMSidePanel.tsx` (o Valor só segue as vendas registradas sem item).

**Protege.** `tests/unit/produto-no-negocio.test.ts`, `produto-no-negocio-regras.test.ts`,
`produto-no-negocio-relatorio.test.ts`, `produto-no-negocio-servidor.test.ts`,
`mcp-de-implantacao-produto-no-negocio.test.ts`; invariantes `rls-completude-varredura.test.ts`,
`rls-tabelas-da-mia.test.ts`, `valor-do-negocio-segue-os-itens.test.ts` (9167 no Postgres de verdade: item
e depois venda, venda e depois item, item de proposta, último item sai, a cura e a auto-cura da 9450).

**Conferir.**
1. `git grep -n "FORK MIA (.109)" -- components/kanban app/api/v1/leads app/api/v1/proposals lib/financeiro | wc -l` (compare com a contagem antes da fusão).
2. `npx vitest run tests/unit/produto-no-negocio.test.ts tests/unit/produto-no-negocio-servidor.test.ts`.
3. O arrasto até a etapa de ganho e o botão "Ganho" no cartão aberto abrem a janela; rota `win` e `move` recusam ganho sem item quando a opção está ligada.
4. MCP (lê só): `plataforma_ver_funis`; a escrita é `plataforma_configurar_produto_no_negocio`.

**Riscos.** `KanbanBoard.tsx` e `LeadFieldsForm.tsx` são arquivos muito disputados com o upstream. A coluna
de recorrência (`crm_leads.recurring_months`) é dos dois lados desde a .100: as metas do fork (0243) gravavam
nela os "meses de contrato", com a mensalidade em `value_cents`; a v1.99 (#3602, migration 9028 do upstream) usa a
MESMA coluna como duração, ao lado de `recurring_value_cents` e `recurring_period`, com o CHECK
`crm_leads_recorrencia_coerente` (duração só com mensalidade). Na fusão: o formulário do negócio tem UM campo para a
coluna (o "Duração (meses)" do upstream, junto do "Valor recorrente (mensal)"); "Tipo de receita" e "Originado por
(SDR)" do fork ficam; a gravação passa pelo trio coerente do upstream; e as metas e o relatório de vendas leem as
duas formas (`lib/crm/metas/partes-da-venda.ts`). O CHECK do fork (`crm_leads_recurring_months_check`, até 120
meses) continua e é mais estreito que o do upstream (até 600). Negócio antigo com duração e sem mensalidade faz o
CHECK novo do upstream falhar na implantação (o bootstrap conta o erro e o app sobe). O que segue em aberto está
em [`../FORK-MIA.md`](../FORK-MIA.md), "O que ainda não está resolvido".

### 21. O raio-X do atendimento · [`raio-x-do-atendimento.md`](raio-x-do-atendimento.md)
**O que faz.** Ferramenta da Time: lê, só para leitura, as conversas do WhatsApp comercial de uma empresa
(por link, termo e código de 8 letras), transcreve áudios e gera o relatório do atendimento (velocidade,
quem ficou sem resposta, origem, nota, recomendações). Há o raio-X do cliente ativo (.102) e o grátis por
cadastro (.107). **Migrations** 9150, 9151, 9152 (e 9031); a faixa 9150-9159 ficou para ele (a 9140-9149 segue reservada e
vazia) e, na .108, a 9153 e a 9154 foram para a trava de robô, por escolha do dono. **Mora em** `lib/raio-x/`, `lib/channels/raio-x/`,
`components/raio-x/`, `app/raio-x/`, `app/admin/(protected)/raio-x/`, `app/api/v1/admin/raio-x/`,
`app/api/v1/publico/raio-x/`, `app/api/v1/cron/raio-x/`, `lib/mcp-plataforma/ferramentas/raio-x.ts`.

**Pontos de encaixe** (seção 11): `lib/audit/actions.ts` (`raio_x.*`), `lib/auth/public-paths.ts` (as seis
entradas públicas, ancoradas), `lib/admin/navegacao.ts`, `docker/scheduler/entrypoint.sh` (cron),
`tests/unit/suporte-cobertura-de-efeitos.test.ts` (a exceção nomeada dos dois POST públicos sem sessão),
`tests/unit/mcp-de-implantacao-ferramentas.test.ts` (as ferramentas sem `organization_id`),
`tests/invariants/rls-completude-varredura.test.ts` (`mia_raio_x`).

**Protege.** `tests/unit/raio-x-do-atendimento.test.ts`, `raio-x-leitor-nao-envia.test.ts` (o leitor nunca escreve no número), `raio-x-anonimizar.test.ts`, `raio-x-metricas.test.ts`, `raio-x-por-cadastro.test.ts`, `raio-x-cliente-ativo-regras.test.ts`, `mcp-de-implantacao-raio-x.test.ts` (e as irmãs `raio-x-*.test.ts`).

**Conferir.**
1. `git grep -n "raio-x\|raio_x" lib/auth/public-paths.ts lib/audit/actions.ts lib/admin/navegacao.ts docker/scheduler/entrypoint.sh`.
2. `npx vitest run tests/unit/raio-x-leitor-nao-envia.test.ts tests/unit/raio-x-anonimizar.test.ts tests/unit/suporte-cobertura-de-efeitos.test.ts`.
3. Se o upstream mexeu em `lib/channels/` (provedores de canal, sessão): o leitor continua num contêiner próprio e só lê.
4. MCP (lê só): `plataforma_ver_raio_x`, `plataforma_precos_do_raio_x`.

**Riscos.** O relatório inclui o bloco "o que a MIA resolveria" só para a Time; conversas de exemplo saem
anonimizadas (LGPD, seção 6 do documento). Falta o primeiro cadastro real pelo formulário.

### 22. A trava de robô · [`trava-de-robo.md`](trava-de-robo.md)
**O que faz.** Quando o robô de outra empresa responde às nossas mensagens, o laço para sem chamar o modelo:
o contato é calado, os negócios abertos viram perdidos e a conversa é encerrada; mais o teto de 30
respostas da IA por conversa em 60 minutos, e o ritmo de máquina (sinal D, MIA-210), que pausa como o teto. **Migrations** 9153, 9154, 9171. **Mora em** `lib/trava-de-robo/`
(`deteccao.ts`, `config.ts`, `aplicar.ts`, `no-turno.ts`, `registros.ts`, `etiqueta.ts`, `textos.ts`),
`lib/mcp-plataforma/ferramentas/trava-de-robo.ts`.

**Pontos de encaixe** (seção 10; todos `FORK MIA (.108)`): `lib/agent-engine/agent/inbound-turn.ts` (o import e a
chamada a `travaDeRoboNoTurno` no handler do `inbound_turn`), `lib/leads/nascimento-do-lead.ts` (o motivo
`contato_robo`, a coluna `force_human` e a recusa), `lib/audit/actions.ts` (`ai.trava_de_robo_*`),
`lib/mcp-plataforma/ferramentas.ts` e `operacoes.ts`, `lib/assistente/leituras/por-que-a-ia-nao-respondeu.ts`.

**Protege.** `tests/unit/trava-de-robo.test.ts`, `mcp-de-implantacao-trava-de-robo.test.ts`;
invariantes `lgpd-redact-unificado-alcanca-pelo-catalogo.test.ts`, `rls-tabelas-da-mia.test.ts`,
`rls-completude-varredura.test.ts`; unidade `lgpd-exporta-o-que-redige.test.ts`.

**Conferir.**
1. `git grep -n "travaDeRoboNoTurno" lib/agent-engine/agent/inbound-turn.ts` (**a chamada existe**; sem ela a trava desliga em silêncio).
2. `git grep -n "contato_robo" lib/leads/nascimento-do-lead.ts`.
3. `npx vitest run tests/unit/trava-de-robo.test.ts tests/unit/lgpd-exporta-o-que-redige.test.ts`.
4. MCP (lê só): `plataforma_ver_travas_de_robo`; desfazer é `plataforma_desfazer_trava_de_robo`.

**Riscos.** `inbound-turn.ts` é compartilhado com a função 12 (IA responde pendente). LACUNA: o teste
prova a detecção e a aplicação, mas não que a chamada em `inbound-turn.ts` continua no caminho do turno;
o `git grep` acima é a conferência manual, e é o candidato a cerca.

---

### 23. Coexistência do WhatsApp: o histórico da Meta, a conexão pelo app, a saída e a volta · [`coexistencia.md`](coexistencia.md)
**O que faz.** O número usado no app WhatsApp Business e na MIA ao mesmo tempo. S2: o histórico de até 180 dias
que a Meta manda no campo `history` entra como histórico importado (`metadata.historico_importado = 'true'`,
o corte da 0760) e não dispara nada; os contatos da agenda do app somam no pedido de contatos. S3: a empresa com a
chave ligada conecta o número pela janela da Meta (SDK JS), já amarrado a ela, com a origem `embedded_signup` do
upstream; a MIA pede contatos e histórico (`smb_app_data`) uma vez só, atrás da trava `unique (conexao_id, tipo)`;
o canal por QR do mesmo número sai do ar (D5). S4: o número que sai da coexistência (`PARTNER_REMOVED`,
`ACCOUNT_OFFBOARDED`) fica fora do ar com aviso na Central, e o que volta (`ACCOUNT_RECONNECTED` ou a janela de novo)
reaproveita sessão, contato, conversa e cartão; a edição e o apagar feitos no WhatsApp (pelo cliente ou pelo dono no
app) chegam na mensagem original, que só é marcada. S5: o Assistente responde sobre a conexão e sobre o número fora do ar
(manuais `coexistencia-pelo-app` e `coexistencia-fora-do-ar` em `lib/assistente/manuais-das-telas.ts`), e o teste com um
número de verdade tem roteiro (seção 8 do documento). **Migrations** 9162, 9164. **Mora em**
`lib/channels/meta/coexistencia/` (S2: `historico.ts`, `mapear.ts`, `estado.ts`, `receber.ts`, `contatos.ts`,
`gravar-lote.ts`, `lote.handler.ts`; S3: `chave.ts`, `ligar.ts`, `janela.ts`, `conectar.ts`, `sincronizacao.ts`,
`sincronizacao.handler.ts`, `avisos.ts`, `qr-do-mesmo-numero.ts`, `leitura.ts`, `varredura.ts`; S4: `saida-e-volta.ts`,
`edicao.ts`, `motivo.ts`),
`components/connections/coexistencia/`, `components/admin/coexistencia/` (na tela pelo layout do fork
`app/admin/(protected)/meta/layout.tsx`), `lib/mcp-plataforma/ferramentas/coexistencia.ts`.

**Pontos de encaixe** (seções 2, 5.1 e 6.4; todos `FORK MIA`): `app/api/v1/webhooks/meta/[token]/route.ts` (a chamada a
`receberHistoricoDaMeta` logo depois de nascer `desfechos`, e `ingerirContatoDoAppContando` no lugar de
`ingestMetaAppContactSync`; S4: `receberSaidaEVolta` logo depois, e o ramo `message_edit` com `aplicarEdicaoDaMeta`),
`lib/channels/meta/webhook.ts` (S4: o tipo `MessageEditEvent`; no campo `messages`, o `edit`/`revoke` desviado antes do
ramo genérico; no eco, o bloco ANTES do `continue` do upstream, que fica), `lib/channels/consumidores.ts` (o `loteDoHistoricoHandler` e o
`pedidoDaSincronizacaoHandler`), `components/connections/CanalOficialClient.tsx` (`<ConectarPeloApp />`),
`app/api/v1/channel-sessions/[id]/route.ts`
(`barrarQrEmCoexistencia`), `docker/scheduler/entrypoint.sh` (a varredura `api/v1/cron/coexistencia`).

**Protege.** Invariantes `coexistencia-historico-nao-dispara.test.ts` (nada dispara, nada muda na conversa
e no negócio que já existiam, reentrega não duplica, com o controle), `coexistencia-pedido-unico.test.ts` (o pedido
sai uma vez só, nem com chegadas simultâneas; e a varredura: lote cru de 7 dias perde o `payload`, lote esquecido é
pedido ao worker uma vez), `coexistencia-conexao-pelo-app.test.ts` (a conexão de ponta a ponta com
a Meta simulada), `coexistencia-saida-e-volta.test.ts` (S4: sair e voltar pelos dois caminhos sem duplicar contato,
conversa, cartão, sessão nem ciclo; a edição e o apagar no banco), `historico-importado-nao-dispara.test.ts` (o corte da 0760), `rls-tabelas-da-mia.test.ts`,
`rls-completude-varredura.test.ts`; unidade `coexistencia-historico-leitura.test.ts`,
`coexistencia-conexao-pelo-app.test.ts`, `coexistencia-ids-em-fatias.test.ts` (/admin/meta com 350 empresas, nenhum
`.in` com mais de 100 ids), `coexistencia-saida-e-volta.test.ts` e `meta-edicao-e-apagar.test.ts` (S4), `mcp-de-implantacao-coexistencia.test.ts`, `assistente-perguntas-reais.test.ts` (S5), `dispatcher-org-parada.test.ts`,
`evento-comando-tem-consumidor.test.ts`, `cron-respeita-org-operante.test.ts`, `canal-consulta-por-organizacao.test.ts`,
`historico-midia-so-guarda.test.ts` (a mídia do histórico, pelos dois chamadores, a coexistência e a importação
do canal não oficial, só é guardada: sem derivação, transcrição, visão nem IA, com o controle sem a chave).

**Conferir.**
1. `git grep -n "receberHistoricoDaMeta\|ingerirContatoDoAppContando\|receberSaidaEVolta\|aplicarEdicaoDaMeta" "app/api/v1/webhooks/meta/[token]/route.ts"` (**as quatro chamadas existem**; sem a primeira o histórico volta a ser ignorado em silêncio, sem a terceira o número que sai da coexistência fica "no ar" na MIA). E `git grep -n "edicaoDaMensagem" lib/channels/meta/webhook.ts` (dois encaixes: `messages` e eco; se o upstream mexer no ramo do eco, o bloco nosso continua ANTES do `continue` dele).
2. `git grep -n "historico_importado" supabase/migrations/*0760*` e a mesma chave em `fn_emit_message_event` no `baseline.sql` (se o upstream mudar o corte, o histórico passa a acordar a IA).
3. `git grep -n "ConectarPeloApp\|CoexistenciaPorEmpresa\|barrarQrEmCoexistencia\|pedidoDaSincronizacaoHandler" components app lib` (os quatro encaixes da S3 existem) e `grep -n "cron/coexistencia" docker/scheduler/entrypoint.sh`.
4. `git grep -n "ORIGEM_DO_EMBEDDED_SIGNUP\|meta_connection_origin" lib/channels/meta/origem-da-conexao.ts` (a origem da conexão do upstream continua com o mesmo nome; a S3 a usa, não inventa a sua).
5. `npx vitest run tests/unit/coexistencia-historico-leitura.test.ts tests/unit/coexistencia-conexao-pelo-app.test.ts tests/unit/mcp-de-implantacao-coexistencia.test.ts tests/unit/dispatcher-org-parada.test.ts`.
6. `npx vitest run tests/unit/historico-midia-so-guarda.test.ts` (se reprovar, o worker de mídia voltou a pedir
   a derivação paga para conversa de meses atrás: a guarda é o `historicoImportado` de `workers/media-persist-worker.ts`).
7. MCP: `plataforma_ver_coexistencia`, `plataforma_ligar_coexistencia` (`colocar_no_ar`) e `plataforma_ver_sincronizacao_do_app`.

**Riscos.** Se o upstream passar a ler o campo `history` no `parseMetaWebhook` ou a gravar o histórico por
`ingestMetaInbound`, o histórico entraria duas vezes ou como mensagem nova: conferir na fusão. Relatórios e
raio-X do fork ainda contam o histórico importado (9172, espera a decisão D3). Da S3: se o upstream renomear
ou trocar a origem `embedded_signup` (`ORIGEM_DO_EMBEDDED_SIGNUP` em `lib/channels/meta/origem-da-conexao.ts`),
o número conectado pelo app perde a marca da origem (a conferência 4 pega); se a Meta mudar o nome do evento
de fim da janela (`FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING`, em `janela.ts` e `sdk-da-meta.ts`), a janela
fecha e a MIA não conclui a conexão, sem erro na tela. LACUNA: nenhum teste abre o `ConectarPeloApp` e chama a
rota `concluir` pela tela (o `e2e.yml` aponta `META_GRAPH_BASE_URL` para uma porta que recusa); a prova de
ponta a ponta é a invariante `coexistencia-conexao-pelo-app.test.ts`, no servidor.

**O Embedded Signup do upstream** (v1.125, #5113: `components/connections/ConectarPeloFacebook.tsx`,
`app/api/v1/channels/official/embedded-signup/`, colunas `app_id` e `config_id` da 9463 em
`platform_meta_app`) abre a mesma janela da Meta (`featureType: "whatsapp_business_app_onboarding"`) e
grava o canal com a origem `embedded_signup`, mas sem pedir a sincronização do histórico. O botão dele só
aparece com o App ID e o Configuration ID preenchidos em Admin › API Oficial; enquanto ficarem vazios, o
"Conectar pelo app" do fork é a única porta. Os dois ouvintes de `postMessage` só concluem com o código
da própria janela, então uma janela aberta por um não conclui no outro. Encaixar o nosso sobre o dele é
decisão do Gabriel (PR da fusão v1.125).

---

### 24. O consumo de IA por mês e por agente · [`consumo-de-ia.md`](consumo-de-ia.md)
**O que faz.** A leitura do consumo de IA de um cliente num mês do calendário em Brasília (ou em N dias),
quebrada por agente, pela linha "Sistema" (chamadas sem `agent_id`) e por finalidade, em centavos de dólar e
em reais pela cotação de cada dia. Usada pela aba Uso do cliente e pelo MCP. Nas telas (MIA-46), "Este mês" e
"Mês passado" no seletor de `/admin/usage` e da aba Uso, e na aba Uso o R$ no card do custo de IA e as tabelas
por agente (com "Sistema") e por finalidade. Só no painel da plataforma: `/app/ai/usage` não mudou. Desde a
MIA-99, o custo de mensagem da Meta (aba Uso, `/admin/custo-da-meta` e o MCP) usa o preço vigente no instante de
cada mensagem, e o mês fechado não muda quando o preço muda depois (seção 9 do documento). Desde a MIA-136, a
soma das linhas (agentes com o Sistema, finalidades, empresas) fecha com o total em R$ e em US$ (`fecharPeloTotal`:
o total manda), e o MCP tem o ranking da plataforma (`lerRankingDoConsumo`, ferramenta
`plataforma_ver_ranking_de_consumo_de_ia`): as empresas sem as de demonstração, no período e na ordem por custo da
tela geral; o desempate é por chamadas de IA e nome, e na tela geral por mensagens (seção 10 do documento).
Desde a MIA-309, `plataforma_ver_consumo_de_ia` traz `teto_de_ia`: o teto mensal da empresa em `ai_budgets` (o
freio de emergência, diferente do teto do plano), com valor, modo, limiar e desde quando a parada vale, ao lado do
gasto que ele limita; `null` = a leitura falhou. Não muda nenhum número do consumo. Quem grava é
`plataforma_definir_teto_de_ia` (seção 15).
**Migrations** 9165 (o histórico de preços da Meta, `mia_precos_meta_vigencias`, e o gatilho em
`platform_precos_meta`), 9173 (só o servidor grava em `llm_calls` e `ai_agent_runs`, MIA-251 D), 9175 (a sessão não lê custo, tokens, provedor nem modelo nas três tabelas de IA, MIA-251 G); o resto lê `llm_calls`, `ai_agents` e `platform_fx_rates` (0241). **Mora em**
`lib/ai/usage/consumo-do-periodo.ts`, `lib/ai/usage/atalhos-de-periodo.ts`,
`lib/ai/usage/contatos-pessoais.ts` (a lista dos contatos pessoais que as duas telas tiram da contagem, MIA-78),
`lib/mcp-plataforma/ferramentas/consumo-de-ia.ts` (desde a MIA-309, também o `teto_de_ia`), `components/admin/tenants/UsoDoTenant.tsx`,
`lib/channels/meta/custo-do-periodo.ts` e `calcularCustoPorVigencia` em `lib/channels/meta/custo-da-conversa.ts`
(MIA-99), `lib/mcp-plataforma/ferramentas/precos-da-meta.ts` (MIA-99).

**Pontos de encaixe** (todos `FORK MIA (MIA-44)`): `app/api/v1/admin/tenants/[id]/usage/route.ts` (a rota é
do fork; o `mes` e a chamada a `lerConsumoDoPeriodo`), `lib/mcp-plataforma/ferramentas.ts`
(`FERRAMENTAS_DE_CONSUMO_DE_IA`), `app/api/v1/admin/usage/route.ts` (o `mes`, `periodoDoPedido` e o dia de
Brasília nas séries), `app/admin/(protected)/usage/_client.tsx` e `components/admin/usage/UsageTable.tsx` (o
seletor e o nome do CSV), `hooks/useAdminUsage.ts`, `lib/i18n/dicionario.ts` (o espalhamento de
`DICIONARIO_DO_CONSUMO_DE_IA`), `app/api/v1/admin/custo-da-meta/route.ts` (`FORK MIA (MIA-99)`: a conta pela
vigência), `lib/mcp-plataforma/operacoes.ts` (`definir_custo_da_meta`). Do upstream, só as colunas de `llm_calls`: `agent_id` (0130), `purpose`,
`input_tokens`, `output_tokens`, `cache_read_tokens`, `cost_cents`.

**Protege.** `tests/unit/consumo-de-ia-por-mes-e-por-agente.test.ts` (paginação acima de 1000, agente x
Sistema, cache, virada do mês em Brasília com TZ de Brasília e UTC, R$ e dia sem cotação, a rota e o MCP com os
mesmos números), `consumo-de-ia-telas-este-mes-e-mes-passado.test.tsx` (os atalhos, `/admin/usage?mes=` e a aba
Uso), `painel-de-custo-nao-para-na-linha-1000.test.ts`, `orcamento-uma-regua-de-gasto.test.ts` (nenhuma segunda
régua de gasto mensal), `consumo-de-ia-as-duas-telas-dao-o-mesmo-numero.test.ts` (MIA-78: a tela geral e a aba Uso
com os mesmos pessoais fora e a mesma janela de N dias de Brasília, e leitura que falha virando 500, não zero),
`preco-da-meta-com-vigencia.test.ts` (MIA-99: outubro igual depois do reajuste de novembro nas três leituras, a
virada de Brasília, as ferramentas de preço), `consumo-de-ia-ranking-e-soma-que-fecha.test.ts` (MIA-136: a soma
que fecha, o ranking sem a demonstração e no mês de Brasília, o MCP contra a tela geral e o desempate das duas
listas fixado), `mcp-de-implantacao-teto-de-ia.test.ts` (MIA-309: o `teto_de_ia` na leitura, `gravado: false` sem
teto, `null` quando a leitura falha), o invariante `tests/invariants/preco-da-meta-com-vigencia.test.ts` (o
gatilho no Postgres de verdade) e a e2e `admin-consumo-de-ia-por-mes-e-por-agente.spec.ts`.

**Conferir.**
1. `git grep -n "lerConsumoDoPeriodo" "app/api/v1/admin/tenants/[id]/usage/route.ts" lib/mcp-plataforma/ferramentas/consumo-de-ia.ts` (**as duas chamadas existem**; sem uma delas a tela e o MCP passam a divergir).
2. Se a fusão mexeu em `llm_calls` (`git diff vA vB -- supabase/migrations supabase/baseline.sql | grep -n "llm_calls"`), confira que as seis colunas acima continuam com o mesmo nome e o mesmo sentido (`cache_read_tokens` como parte de `input_tokens`).
3. `npx vitest run tests/unit/consumo-de-ia-por-mes-e-por-agente.test.ts tests/unit/consumo-de-ia-telas-este-mes-e-mes-passado.test.tsx tests/unit/orcamento-uma-regua-de-gasto.test.ts tests/unit/consumo-de-ia-as-duas-telas-dao-o-mesmo-numero.test.ts tests/unit/consumo-de-ia-ranking-e-soma-que-fecha.test.ts`.
4. MCP (lê só): `plataforma_ver_consumo_de_ia` com a empresa de demonstração e o mês corrente (desde a MIA-309, com o `teto_de_ia` dela), `plataforma_ver_ranking_de_consumo_de_ia` com o mês corrente (a demonstração não aparece, e a soma das empresas é o `total`) e `plataforma_ver_precos_da_meta` (o histórico tem uma vigência aberta por categoria).
5. Se a fusão mexeu em `app/api/v1/admin/usage/route.ts` (do upstream), confira que `mes` ainda passa por `periodoDoPedido` e que a fatura e as cotações têm o limite de cima (`git grep -n "periodoDoPedido\|ultimoDia" app/api/v1/admin/usage/route.ts`).
6. MIA-99: `git grep -n "lerCustoDeMensagemDoPeriodo\|calcularCustoPorVigencia" app/api/v1/admin lib/mcp-plataforma` (**a aba Uso, o MCP e `/admin/custo-da-meta` fazem a conta pela vigência**; quem voltar a `calcularCusto` com a tabela atual devolve o defeito) e, no banco, `select tgname from pg_trigger where tgname = 'trg_mia_precos_meta_vigencia'`.
7. MIA-251 D (9173): escritor novo do upstream em `llm_calls` ou `ai_agent_runs` vai pelo cliente admin, depois do portão (seção 11 do documento). `npx vitest run tests/unit/custo-de-ia-fora-da-escrita-da-sessao.test.ts` e, no banco, `select has_table_privilege('authenticated', 'public.llm_calls', 'UPDATE')` tem de dar `false`.
8. MIA-251 G (9175): leitor novo do upstream de custo, tokens, provedor ou modelo em `llm_calls`, `agent_turn_traces` ou `ai_agent_runs` (ou de `fn_uso_de_ia`) pela sessão vai para o cliente admin depois do portão (seção 12 do documento). `npx vitest run tests/unit/colunas-de-custo-fora-da-sessao.test.ts` e, no banco, `select has_column_privilege('authenticated', 'public.llm_calls', 'cost_cents', 'SELECT')` tem de dar `false`.

**Riscos.** O mês daqui é o de Brasília e o do teto (`fn_gasto_de_ia_do_mes`) é o do banco, em UTC: os dois
números podem diferir pelas chamadas das últimas 3 horas do mês. Fica assim por decisão (mudar o teto muda o que
o cliente recebe). Se o upstream trouxer a soma de uso no banco por organização (`fn_uso_de_ia`, 0586) com
quebra por agente, a leitura daqui pode passar a perguntar a ela, desde que a régua do custo continue a mesma.

### 25. O fuso da organização nos relatórios · [`fuso-da-organizacao.md`](fuso-da-organizacao.md)
**O que faz.** Uma regra só para o fuso dos relatórios: `organizations.timezone` vazio, só espaços ou com nome
que não existe vale `America/Sao_Paulo` no relatório comercial, na série do Desempenho, no relatório de vendas,
na planilha e no motor dos relatórios montados e dos painéis prontos. E a gravação recusa o nome que não existe
(Configurações, painel da plataforma, boas-vindas, MCP). **Migrations** 9166 (redefine a nossa
`fn_mia_relatorio_preparar`, corpo da 9041). **Mora em** `lib/tempo/fuso-gravavel.ts`.

**Pontos de encaixe** (todos `FORK MIA (MIA-102)` ou `MIA-102`): do upstream, `lib/relatorios/janela.ts`
(`TZ_PADRAO = FUSO_PADRAO`), `app/api/v1/reports/comercial/route.ts` (`fusoDoRelatorio(org.timezone)`),
`lib/schemas/settings.ts` (`tenantSchema.timezone`), `lib/schemas/onboarding.ts` (`welcomeSchema.timezone`),
`app/app/settings/tenant/_form.tsx` (a frase da recusa no toast); do fork, `app/api/v1/relatorios/exportar/route.ts`,
`app/api/v1/relatorio-de-vendas/route.ts`, `lib/implantacao/empresa.ts`, `lib/i18n/dicionario-relatorios-mia.ts`.

**Protege.** `tests/unit/fuso-dos-relatorios-uma-regra.test.ts` (a regra em TypeScript, a rota comercial, a
gravação e a catraca de que nenhum leitor de relatório tem recuo próprio) e o invariante
`fuso-invalido-nos-relatorios.test.ts` (o motor no Postgres com fuso inválido, vazio e só espaços, Tóquio como
controle, pela sessão de um gestor).

**Conferir.**
1. `git grep -n "TZ_PADRAO = \|fusoDoRelatorio(org.timezone)" lib/relatorios/janela.ts app/api/v1/reports/comercial/route.ts` (as duas linhas existem; se o upstream reescreveu a janela, o recuo para UTC pode ter voltado).
2. `git grep -n "fusoGravavelSchema" lib/schemas/settings.ts lib/schemas/onboarding.ts` (o fuso da organização segue passando pela régua da gravação).
3. Se a fusão trouxe uma rota nova de relatório que lê `organizations.timezone`, ela entra na lista da catraca em `fuso-dos-relatorios-uma-regra.test.ts`.
4. `npx vitest run tests/unit/fuso-dos-relatorios-uma-regra.test.ts`.

**Riscos.** `lib/relatorios/janela.ts` tem PR aberto no upstream (#5002, a meia-noite pulada); a linha do
`TZ_PADRAO` fica fora do trecho dele, mas confira na fusão. A empresa que já tem um fuso torto gravado continua
lendo Brasília e só consegue salvar os dados da empresa escolhendo um fuso válido.

### 26. O realtime do sistema com a semente desligada · [`realtime-do-sistema.md`](realtime-do-sistema.md)
**O que faz.** O serviço `realtime` do Supabase próprio sobe com `SEED_SELF_HOST: "false"`. Assim o `run.sh`
do realtime não apaga e recria o tenant `realtime-dev` a cada subida, e o `poll_interval_ms` aprovado (500 ms,
MIA-141, contra os 100 ms de fábrica que faziam o `realtime.list_changes` pesar 79% do tempo do banco) fica entre
reinícios. **Migrations** nenhuma (o tenant mora no esquema `_realtime`, do próprio realtime). **Mora em**
`infra/supabase-sistema-mia/docker-compose.yml` (a fonte) e no `docker-compose.inline.yml` gerado dele pelo
`gerar-inline.mjs`.

**Pontos de encaixe.** Nenhum no upstream: `infra/supabase-sistema-mia/` só existe no fork. O risco vem da imagem
`supabase/realtime` (hoje v2.76.5): uma versão nova pode mudar o nome da variável ou o que o `run.sh` faz com ela.

**Protege.** Nenhum teste automático: a variável é do compose, e o valor que importa está no banco de produção.
A conferência é a leitura abaixo.

**Conferir.**
1. `git grep -n 'SEED_SELF_HOST' infra/supabase-sistema-mia/` (as duas linhas, no compose e no inline, dizem `"false"`; se só uma diz, rode de novo `node gerar-inline.mjs`).
2. Ao trocar a tag da imagem `supabase/realtime`, leia o `run.sh` da versão nova e confirme que `SEED_SELF_HOST` desligado ainda não recria o tenant.
3. Depois de reiniciar o realtime em produção (só com aprovação do Gabriel), leia `settings->>'poll_interval_ms'` em `_realtime.extensions` (tipo `postgres_cdc_rls`): deve ser 500.

**Riscos.** Trocar o `JWT_SECRET`, instalar do zero ou restaurar num banco vazio (o `_realtime` não entra no
backup) pedem mexer no tenant à mão, como diz o documento. Sem isso, as telas deixam de atualizar ao vivo, e o
resto do sistema continua funcionando.

---

### 27. O batimento do vigia dos canais · [`vigia-dos-canais.md`](vigia-dos-canais.md)
**O que faz.** No fim de cada rodada, o vigia dos números (`channel-health`, a cada 5 min) regrava a linha dele
em `mia_batimentos_de_cron`, e a `/api/v1/health` responde `vigia_dos_canais: { ultima_rodada_em, em_dia }`
(menos de 15 min), sem mudar o `status`. É o sinal de que o vigia passou, que a rodada estável não dava
(MIA-152). Desde a MIA-648 a sonda também acusa o número por QR "conectado" que recebe tudo atrasado (3 ou mais
entradas em 48 h, todas com mais de 30 min entre `sent_at` e `created_at`) com o motivo `numero_nao_recebe_mensagens`
do canal oficial, e o `session.status` ignora evento mais velho que o último aplicado e só carimba
`last_status_change_at` quando o status muda. Desde a MIA-814 (desenho MIA-804) acusa também, com o mesmo motivo,
o número por QR `WORKING` que PAROU de receber: calado, em horas úteis (seg. a sáb., 8h às 20h, fuso da empresa),
por 2 × o p90 das lacunas dele nos 14 dias antes da última entrada (piso 10 h, teto 24 h; com menos de 10 lacunas
não acusa), contando da última entrada ou da volta da última queda de verdade, nunca do `last_status_change_at`.
**Migrations** 9168, 9182. **Mora em** `lib/cron/batimento.ts`, `lib/channels/entrada-atrasada.ts`,
`lib/channels/entrada-calada.ts` e `lib/waha/ordem-do-status.ts`.

**Pontos de encaixe da MIA-648** (todos `FORK MIA (MIA-648)`): do upstream, `app/api/v1/cron/channel-health/route.ts`
(`completarComAEntrada` em volta do `checkHealth`), `lib/channels/health.ts` (uma marca, no import: as chamadas
`textoDaEntradaAtrasada` em `avisoDaConexao` e `quedaDesmentida` em `sincronizarSaudeDaConexao`; o campo
`entradaAtrasada` de `SaudeObservada` é declarado em `entrada-atrasada.ts`, MIA-686), `lib/waha/ingest.ts` (uma
marca, no import: em `handleSessionStatus`, o parâmetro `horaDoEvento`, `COLUNAS_DA_ORDEM_DO_STATUS` no select e as
chamadas `eventoDeStatusVelhoIgnorado`, `camposDoStatus`, `soSeAHoraNaoForMaisVelha`, `gravouNaOrdem`,
`motivoGravado` e `defeitosQueOStatusNaoMede`, MIA-686), `components/connections/DefeitoDoNumero.tsx` e `ConnectionsClient.tsx` (a frase do número por QR). Ao
fundir a v1.136 do upstream (#5522, o mesmo carimbo só na mudança), fica uma versão só do carimbo. A MIA-814 não abre ponto novo:
na mesma chamada da rota, `completarComAEntrada` recebe `medirSilencio` (injetado, porque `entrada-atrasada.ts` vai
ao navegador junto com `health.ts` e a régua do silêncio lê `quedasDosEventos`, de módulo de servidor).

**Pontos de encaixe** (todos `FORK MIA (MIA-154)`): do upstream, `app/api/v1/cron/channel-health/route.ts` (o
`registrarBatimento` antes do `return` final, e os dois passos em `PASSOS_DEPOIS_DO_PORTAO`),
`app/api/v1/health/route.ts` (`lerBatimentoDoVigia` e o bloco `vigia_dos_canais`) e
`tests/unit/voz-nao-derruba-a-vigilancia-de-canal.test.ts` (o dublê aceita o `upsert`).

**Protege.** `tests/unit/vigia-dos-canais-bate-o-ponto.test.ts` (a rodada grava exatamente um batimento; a falha
dele não muda a resposta), `app/api/v1/health/health-diz-se-o-vigia-dos-canais-passou.test.ts` (em dia, atrasado,
sem linha, sem tabela) e o invariante `batimento-dos-crons.test.ts` (o `upsert` regrava; só o `service_role`).

**Conferir.**
1. `git grep -n "registrarBatimento(admin, ROTA_DO_VIGIA_DOS_CANAIS" app/api/v1/cron/channel-health/route.ts` (a chamada existe e está DEPOIS do laço, antes do `return` final; se o upstream reescreveu o fim da rodada, ela pode ter sumido).
2. `git grep -n "vigia_dos_canais: avaliarVigiaDosCanais" app/api/v1/health/route.ts` (o bloco segue na resposta).
3. Se o upstream passou a gravar algo na saída ociosa do vigia, o batimento pode ir para lá também (ver "O que ele NÃO cobre" no documento).
4. `npx vitest run tests/unit/vigia-dos-canais-bate-o-ponto.test.ts app/api/v1/health/health-diz-se-o-vigia-dos-canais-passou.test.ts tests/unit/cron-passa-pelo-portao.test.ts`.

**Riscos.** Instalação sem número ativo sai pelo portão do piso ocioso antes do batimento, e a `/health` diz
`em_dia: false`. Na produção da MIA há números.

---

### 28. A IA de toda empresa segue a da plataforma · [`ia-da-plataforma.md`](ia-da-plataforma.md)
**O que faz.** Toda empresa segue o par de IA de **Admin › Modelo de IA** (`platform_ia`), salvo escolha
própria feita pela plataforma, em modo suporte, na tela Provedores de IA da empresa. Trocar o par da plataforma
troca todas as que seguem. A trava recusa salvar um padrão num provedor sem chave, e o aviso (tela, cartão do
admin, `/health`, relatório interno e MCP) pega a empresa que mesmo assim ficou sem chave. **Migrations** 9172.
**Mora em** `lib/ai/ia-da-empresa.ts` (a régua), `lib/ai/aviso-da-ia-das-empresas.ts` (o aviso) e
`lib/ai/trava-da-ia.ts` (`plataformaEditaEmSuporte`) e, desde a MIA-309, `lib/ai/agente-segue-a-plataforma.ts`
(o agente publicado segue a troca).

**O agente publicado segue a troca (MIA-309).** O agente publicado de quem segue responde no par em vigor
da empresa, não no provedor e modelo gravados na versão: a carga da versão lê `settings.llm` de quem segue
(com par em `platform_ia`) e troca provedor e modelo, zera a credencial e, com outro provedor, o modelo do
operador e a reserva. Quem tem escolha própria fica na versão. O PUT de `/admin/modelo-de-ia` recusa o modelo
sem visão quando um agente publicado de quem segue lê foto, e `plataforma_ver_ia_das_empresas` diz quantos
agentes publicados respondem fora do par. Seção 3 do documento.

**O cliente não vê a IA (MIA-262).** Provedor, modelo, chave, consumo e custo saem da resposta e da
tela para quem não é da plataforma: Provedores de IA dá 403 e sai do menu, o editor do agente perde o
cartão da IA e os freios de gasto, as execuções e o roteamento perdem tokens, custo e modelo, e o aviso
de orçamento fala a língua do plano. Portões e lista completa na seção 7 do documento; a regra mora em
`lib/ai/custo-e-da-plataforma.ts`. Pontos de encaixe: `git grep -n "FORK MIA (MIA-262)"`.
Desde a MIA-304 o MCP do CRM (leituras de agente) e `/api/v1/prospecting/agents*` também saem sem
provedor e modelo (`lib/prospecting/sem-modelo-ao-cliente.ts`; `git grep -n "FORK MIA (MIA-304)"`).

**Pontos de encaixe** (`FORK MIA (9172)` e `FORK MIA (MIA-218)`): do upstream,
`app/api/v1/ai/providers/route.ts` (o `ia` do GET e a trava do PATCH e do PUT; desde a MIA-582 a regra mora
em `lib/ai/providers-mia.ts` e a rota tem só o import e um trecho por verbo),
`app/api/v1/admin/modelo-de-ia/route.ts` (`empresas` do GET e a trava do PUT),
`lib/agent-engine/edge/llm/credentials.ts`, `app/api/v1/health/route.ts` (`lerIaDasEmpresas` e o bloco `ia`),
`app/api/v1/cron/report-da-plataforma/route.ts` (seção 3b), `components/admin/modelo-de-ia/ModeloDeIa.tsx` (a
`ContagemDasEmpresas`), `hooks/useModeloDeIa.ts` (o tipo de `empresas`) e
`app/app/ai/providers/_components/PainelDeProvedores.tsx` (o `AvisoDaChave`). Desde a MIA-309
(`FORK MIA (MIA-309)`): `lib/agent-engine/agent/agent-config.ts`, um dos arquivos que o upstream mais mexe,
em dois pontos (a coluna `COLUNA_DA_IA_DA_PLATAFORMA` no fim de `SELECT_AGENT_CONFIG_COLUMNS`, com o import e
o campo de `Row`, e o `agenteSegueAPlataforma` no retorno de `mapAgentConfigRow`), e a trava da visão em
`app/api/v1/admin/modelo-de-ia/route.ts`. A chave continua fora do suporte:
`app/api/v1/ai/credentials/[id]/route.ts` e `app/actions/onboarding/chaveDaIa.ts` usam `podeConfigurarChaveDeIa`.

**Protege.** `tests/invariants/ia-segue-a-plataforma.test.ts` (o banco: a empresa nova segue, a troca propaga,
quem escolheu fica), `lib/ai/ia-da-empresa.test.ts`, `lib/ai/trava-da-ia.test.ts`,
`app/api/v1/ai/providers/modo-suporte-escolhe-a-ia.test.ts` (passa só a plataforma em suporte com edição),
`AvisoDaChave.test.tsx`, `ContagemDasEmpresas.test.tsx`, `health-diz-se-ha-empresa-sem-ia.test.ts`,
`report-da-plataforma-ia-sem-chave.test.ts` e `mcp-de-implantacao-ia-das-empresas.test.ts`. Da MIA-309:
`tests/unit/agente-publicado-segue-a-plataforma.test.ts` (a regra e as três cargas com banco de mentira),
`tests/invariants/agente-publicado-segue-a-plataforma.test.ts` (as três cargas contra o Postgres com `platform_ia`
preenchido: quem segue recebe o par, a troca propaga, a escolha própria e o `platform_ia` vazio ficam na versão)
e `app/api/v1/admin/modelo-de-ia/trava-da-visao.test.ts`. Da MIA-284:
`tests/unit/prova-de-saldo-so-quem-configura-a-chave.test.tsx` (a prova paga de `/system/instalacao?provar=1`
só sai para quem configura a chave, e quem pede sem o portão, inclusive a plataforma em suporte, recebe o
retrato escondido de `retratoAoCliente`, sem `prova` e sem provedor, modelo e chave). Da MIA-698:
`tests/unit/ia-da-plataforma-fora-da-resposta-ao-cliente.test.ts` (puro, sem banco: `estadoDaChaveAoCliente`,
`retratoAoCliente` e `motivoDeIaAoCliente`; falha se `EstadoDaChave` ou `RetratoDaInstalacao` ganhar campo sem
linha em `DESTINO_*`).

**Conferir.**
1. `git grep -n "FORK MIA (9172" -- app/api/v1/ai/providers/route.ts app/api/v1/admin/modelo-de-ia/route.ts lib/agent-engine/edge/llm/credentials.ts` (o núcleo vivo).
2. `git grep -n "MIA-218" -- app/api/v1/health/route.ts app/api/v1/cron/report-da-plataforma/route.ts components/admin/modelo-de-ia/ModeloDeIa.tsx` (o aviso vivo).
3. O upstream mexeu em `fn_seed_org_llm_defaults` ou criou um "padrão da instalação"? O gatilho `trg_ia_segue_a_plataforma` tem de continuar rodando antes do seed.
4. O upstream mudou `escolheIa` ou a sessão de suporte? `plataformaEditaEmSuporte` continua exigindo plataforma, `scope = full`, sessão ativa, edição e `agency_id` vazio.
5. `npx vitest run lib/ai/ia-da-empresa.test.ts lib/ai/trava-da-ia.test.ts app/api/v1/ai/providers/modo-suporte-escolhe-a-ia.test.ts app/api/v1/health/health-diz-se-ha-empresa-sem-ia.test.ts tests/unit/report-da-plataforma-ia-sem-chave.test.ts tests/unit/mcp-de-implantacao-ia-das-empresas.test.ts tests/unit/prova-de-saldo-so-quem-configura-a-chave.test.tsx tests/unit/ia-da-plataforma-fora-da-resposta-ao-cliente.test.ts` (o último também reprova no `pnpm typecheck` quando a fusão trouxe campo novo a `EstadoDaChave` ou `RetratoDaInstalacao`: decida `passa` ou `some` na linha nova de `DESTINO_*`).
6. O agente publicado segue (MIA-309): `git grep -n "COLUNA_DA_IA_DA_PLATAFORMA\|agenteSegueAPlataforma" -- lib/agent-engine/agent/agent-config.ts` (**os dois pontos existem**: a coluna na lista e a regra no `mapAgentConfigRow`; sem um deles a troca na plataforma não chega ao agente publicado) e `npx vitest run tests/unit/agente-publicado-segue-a-plataforma.test.ts app/api/v1/admin/modelo-de-ia/trava-da-visao.test.ts`. Se o upstream mudou a consulta de algum carregador (`from ai_agents a`) ou passou a ler `v.provider`/`v.model`/`v.credential_id` fora de `mapAgentConfigRow`, o invariante `tests/invariants/agente-publicado-segue-a-plataforma.test.ts` acusa.

**Riscos.** A empresa que virou escolha própria só volta a seguir a plataforma por migration (o botão ficou
fora). A `/health` passa a ler `organizations` e `ai_provider_credentials` a cada chamada (duas leituras, com o
teto de tempo das outras).

### 29. O aviso da queda e da volta do número no grupo do cliente · [`aviso-da-queda.md`](aviso-da-queda.md)
**O que faz.** Quando um número por QR de um cliente cai (e a queda dura 10 minutos), o número de avisos manda
UMA mensagem no grupo de avisos daquele cliente com o final do telefone e o passo a passo do QR, e uma curta
quando ele volta. Trava de um aviso por queda por dia (`jaAvisou`, chave por sessão). Chave por cliente
`settings.aviso_da_queda_do_numero`, ligada por padrão. **Migrations** nenhuma. **Mora em**
`lib/avisos/aviso-da-queda.ts` e `lib/avisos/chave-do-aviso-da-queda.ts`.

**Pontos de encaixe** (todos do fork): `app/api/v1/cron/report-da-plataforma/route.ts` (o passo 0b,
`avisarQuedasEVoltas`, antes da saída "sem grupo de report"); `lib/implantacao/empresa.ts`
(`configurarAtendimento`, o campo `aviso_da_queda_do_numero`); `plataforma_ver_cliente` (`aviso_da_queda`).

**Protege.** `aviso-da-queda.test.ts` (um aviso só, a volta, sem grupo, a Alfa nunca no grupo da Beta, o
número de avisos caído), `app/api/v1/cron/report-da-plataforma/route.test.ts` (o report interno igual),
`mcp-de-implantacao-aviso-da-queda.test.ts`, `cron-respeita-org-operante.test.ts`.

**Conferir.**
1. `git grep -n "avisarQuedasEVoltas" app/api/v1/cron/report-da-plataforma/route.ts` (**a chamada existe e vem antes de `grupoDeReport`**).
2. `git grep -n "STATUS_SAUDAVEL\|PROVIDER_EM_QUE_O_NUMERO_E_A_CONEXAO" lib/channels/health.ts lib/channels/capabilities.ts` (se o upstream renomear o estado saudável ou o provedor do QR, o aviso cala).
3. Se a fusão mexer em `components/connections/ConnectionsClient.tsx`, conferir se os botões *Reconectar* e *Gerar novo QR* ainda têm esse nome: o texto do aviso os cita.
4. `npx vitest run lib/avisos/aviso-da-queda.test.ts app/api/v1/cron/report-da-plataforma/route.test.ts`.

**A saúde (MIA-406).** A `/api/v1/health` responde `numero_de_avisos: { configurado, conectado, desde }` (informativo, não muda o `status`), lido por `lerNumeroDeAvisos` e julgado em `lib/avisos/numero-de-avisos-na-saude.ts`; protegido por `health-diz-se-o-numero-de-avisos-esta-conectado.test.ts`.

**Riscos.** O texto é só em português. A rota da tela de conexões (`/app/connections`) está escrita no texto.

---

### 30. O observador de risco lê a lista de empresas inteira · [`observador-de-risco.md`](observador-de-risco.md)
**O que faz.** A rota do upstream `app/api/v1/cron/risk-watcher/route.ts` monta a lista das empresas com negócio
aberto lendo `crm_leads` página a página (`lerTodasAsPaginas`, ordem `organization_id`, `id`), em vez de um
`select` sem `range` que parava na linha 1000. Teto acabado vira `logger.error` e `organizations_truncado: true`.
**Migrations** nenhuma. (A seção 29 está reservada para o aviso da queda, PR #99.)

**Pontos de encaixe** (`FORK MIA (MIA-320)`): só `app/api/v1/cron/risk-watcher/route.ts`. O upstream ainda tem a
leitura sem página: conflito nesta rota resolvido "pegando o lado dele" traz o defeito de volta.

**Protege.** `tests/unit/risco-lista-de-empresas-le-todas-as-paginas.test.ts` (banco falso com teto de 1000 por
pedido; a empresa que vem depois da linha 1000 entra na lista).

**Conferir.**
1. `git grep -n "FORK MIA (MIA-320)" -- app/api/v1/cron/risk-watcher/route.ts`.
2. `NODE_ENV=test npx vitest run tests/unit/risco-lista-de-empresas-le-todas-as-paginas.test.ts`.

**Riscos.** A lista agora sai na ordem de `organization_id`: com mais de 50 empresas com negócio aberto
(`ORG_LIMIT`), as mesmas 50 primeiras são observadas em toda passada.

---

### 31. O agendador espalha as rotas dentro do minuto · [`agendador-espalhado.md`](agendador-espalhado.md)
**O que faz.** Cada linha do crontab do agendador dorme um atraso fixo (0 a 45 s, tirado do `cksum` do caminho
da rota) antes do `curl`, para as rotas deixarem de bater todas no segundo zero (MIA-341, dívida 6). O atraso
nunca passa da folga entre o `-m` e a batida seguinte, porque o `crond` do busybox pula a linha que ainda roda.
A frequência de nenhuma rota muda. **Migrations** nenhuma. **Mora em** `docker/scheduler/entrypoint.sh`.

**Pontos de encaixe** (todos `FORK MIA (MIA-341)`): do upstream, `docker/scheduler/entrypoint.sh` (um bloco no
laço que escreve o crontab, antes do `printf`; o atraso vai no fim de `quando` e o `printf` segue o do upstream)
e `tests/shell/scheduler-entrypoint.test.sh` (o dublê de `sleep`).

**Protege.** `tests/unit/agendador-espalha-as-rotas.test.ts` (roda o entrypoint: toda linha com atraso, a
mesma lista, frequência e `-m` da tabela `CRONS=`, o atraso do `cksum`, no máximo 4 rotas por segundo fora do
zero, nenhum atraso acima da folga).

**Conferir.**
1. `git grep -n "FORK MIA (MIA-341)" docker/scheduler/entrypoint.sh tests/shell/scheduler-entrypoint.test.sh` (um em cada; se a fusão reescreveu o laço, o bloco tem de continuar antes do `printf`).
2. Se o upstream mudou o formato da linha do `printf` (o `curl` deixou de vir logo depois do agendamento), confira que o `sleep` continua antes do `curl` no crontab gerado.
3. `npx vitest run tests/unit/agendador-espalha-as-rotas.test.ts tests/unit/cron-routes-scheduled.test.ts` e `bash tests/shell/scheduler-entrypoint.test.sh`.

**Riscos.** Seis rotas de minuto sem folga (`-m` 60 ou 240) seguem juntas no segundo zero; o documento lista
quais e por quê. Rota nova que cair num segundo com 4 reprova o teste: muda-se o agendamento ou o `-m` dela.

---

### 32. As fatias dos invariantes de banco na CI · [`fatias-dos-invariantes.md`](fatias-dos-invariantes.md)
**O que faz.** O `invariants-majors` do `ci.yml` roda a suíte de banco em 4 fatias por major, cortadas por
tempo medido de cada arquivo (e não pelo hash do caminho do vitest), para nenhuma fatia virar o caminho
crítico. **Migrations** nenhuma. **Mora em** `vitest.fatias.ts` (a divisão e o
sequenciador), `vitest.fatias.pesos.json` e `scripts/peso-dos-invariantes.mjs`. Ficam na raiz, e não em
`tests/`, porque `vitest.db.config.ts` os importa e entra na imagem (`tests/` fica fora pelo `.dockerignore`).

**Pontos de encaixe** (do upstream): `vitest.db.config.ts` (`sequence: { sequencer: ... }`) e o job
`invariants-majors` do `.github/workflows/ci.yml` (`fatia: [1, 2, 3, 4]` e `--shard=${{ matrix.fatia }}/4`).

**Protege.** `fatia-por-peso.test.ts` (todo arquivo roda uma vez, com qualquer número de fatias; a config
usa o sequenciador; a ordem continua sorteada) e `invariants-majors-em-fatias.test.ts`.

**Conferir.**
1. `git grep -n "sequencer: SequenciadorDosInvariantes" vitest.db.config.ts` (**sem ela o corte volta ao hash, sem teste de banco nenhum reprovar**).
2. `npx vitest run tests/unit/fatia-por-peso.test.ts tests/unit/invariants-majors-em-fatias.test.ts`.

**Riscos.** Tabela de pesos velha desequilibra as fatias, mas não deixa arquivo de fora; refazer com o
script (seção 3 do documento).

---

### 33. A marca padrão desenha a MIA · [`marca-padrao.md`](marca-padrao.md)
**O que faz.** Com a marca do produto em vigor (nome "MIA" e nenhum logo, inclusive quando a leitura da
marca falha), a aba, os ícones do app instalado, a barra lateral, a fachada e o onboarding desenham o
símbolo e o logotipo da MIA, nunca o "D" do Deskcomm. O `/icon` leva a versão do desenho na URL
(MIA-437). **Migrations** nenhuma. **Mora em** `lib/branding/desenho.ts` (arquivo do upstream, reescrito)
e `docs/brand/mia-*.svg`.

**Pontos de encaixe** (todos `FORK MIA (MIA-437)`): do upstream, `lib/branding/desenho.ts`,
`components/branding/MarcaDoProduto.tsx`, `app/icon.tsx`, `lib/branding/icone-do-app.tsx`,
`lib/branding/icone.ts` (`ICONE_DESENHADO`) e os testes `marca-do-produto.test.tsx` e
`branding-icone-da-aba.test.ts`.

**Protege.** `marca-padrao-e-a-da-mia.test.ts` (o "M" por extenso, nada do "D", do `modulo` ou da sálvia,
e os PNGs de verdade com a leitura da marca falhando).

**Conferir.**
1. `git grep -n "M26 108V43" -- lib app components` não acha nada (é o começo do "D" do upstream).
2. `npx vitest run tests/unit/marca-padrao-e-a-da-mia.test.ts tests/unit/marca-do-produto.test.tsx tests/unit/branding-icone-da-aba.test.ts`.

**Riscos.** Se o upstream redesenhar a marca dele, o conflito cai em `desenho.ts` e nos três arquivos que
desenham: fique com o lado da MIA.

---

### 34. Aviso no grupo: a fronteira com o aviso de caso do upstream · [`aviso-no-grupo.md`](aviso-no-grupo.md)
**O que faz.** O aviso de caso no WhatsApp é o do upstream (`lib/escalacao/`, `notify_team`,
`config_aviso_de_caso`). O nosso é só o **"Aviso no grupo"**: a ação `notify_group`, que manda a um grupo do
WhatsApp, pelo número da própria empresa, o que o upstream não manda de propósito (ele recusa destino livre na
regra). Decisão da MIA-480, como o disparo em massa na .58. Na MIA-487 saíram o aviso no grupo da passagem de
bastão (os dois motores voltaram a ser os do upstream) e o modo "padrão" da ação (sem canal e sem grupo, pelo
número da plataforma). O número da plataforma ficou para o report interno e o aviso da queda.
**Migrations** nenhuma. **Mora em** `lib/automation/actions/notify-group.ts` e `lib/avisos/registro-do-aviso.ts`.

**Pontos de encaixe** (trechos `FORK MIA` no código do upstream): `lib/schemas/webhooks.ts` (o ramo
`notify_group`, com canal e grupo obrigatórios), `app/app/webhooks/_components/labels.ts` (o rótulo "Aviso no
grupo"), `app/app/webhooks/_components/ActionConfigForm.tsx` (`NotifyGroupForm`),
`app/app/webhooks/automacoes/[id]/_components/visual.ts`, `lib/automation/desenho-da-regra.ts`. **Nenhum** em
`lib/agent-engine/agent/human-handoff.ts` nem em `lib/ai/handoff/orchestrator.ts`.

**Protege.** `aviso-no-grupo-as-regras-de-hoje-seguem-iguais.test.ts` (o formato das regras de produção, com dado
fictício, passa sem mudança pelo schema, pelo editor e pelo executor), `lib/automation/actions/notify-group.test.ts`,
`lib/avisos/registro-do-aviso.test.ts`, `designer-de-automacoes-conhece-o-fork.test.ts`,
`mcp-de-implantacao-aviso-no-grupo.test.ts`.

**Conferir.**
1. `git grep -n "aviso-da-passagem\|avisarGrupoDaPassagem" -- lib app` volta vazio (se a fusão trouxe de volta, foi o lado errado do conflito).
2. `git grep -n "notify_group" -- lib/schemas/webhooks.ts app/app/webhooks/_components/labels.ts`.
3. `npx vitest run tests/unit/aviso-no-grupo-as-regras-de-hoje-seguem-iguais.test.ts lib/automation/actions/notify-group.test.ts`.

**Riscos.** Se o upstream passar a aceitar grupo no `notify_team`, a fronteira volta à mesa (com o Gabriel).
`settings.grupo_de_avisos` continua na tela do admin porque é o destino do aviso da queda (seção 29).

---

### 35. A CI do fork: o typecheck dos arquivos tocados e os fluxos desligados · [`ci-do-fork.md`](ci-do-fork.md)
**O que faz.** `pnpm typecheck:tocados` confere os tipos só dos `.ts`/`.tsx` que a branch mudou contra
`origin/main`, com as regras do `tsconfig.typecheck.json`, e cabe no contêiner de 3 GB (o typecheck
inteiro não cabe). O documento também registra os fluxos do upstream desligados no fork pela aba
Actions (`release` e `acolhida`). **Migrations** nenhuma. **Mora em** `scripts/typecheck-tocados.sh`
(escolhe os arquivos e divide em lotes) e `scripts/typecheck-tocados.mjs` (a API do TypeScript, só os
tocados passam pelo checker).

**Pontos de encaixe** (do upstream): o `package.json` (`typecheck:tocados` e a linha no `test:shell`). Lê
o `tsconfig.typecheck.json` sem mexer nele.

**Testes afetados** (MIA-581): `pnpm testes:afetados` roda as cercas inteiras e só os testes de unidade que
importam, por qualquer cadeia (e por `vi.mock`), um arquivo que a branch mudou. **Mora em**
`scripts/testes-afetados.sh`. **Pontos de encaixe:** o `package.json` (`testes:afetados` e a linha no
`test:shell`). **Protege:** `tests/shell/testes-afetados.test.sh` (base inexistente sai 2; sem mudança
escolhe 0; cadeia, `@/` e `vi.mock` entram, o resto não; teto e códigos 0/1/2 com um vitest falso).

**Protege.** `tests/shell/typecheck-tocados.test.sh` (sai 0 sem `.ts` tocado, 1 com erro no tocado, 2
com base inexistente; erro de arquivo não tocado não conta; mudança não commitada, arquivo novo, lotes e
o `.d.ts` global).

**Conferir.**
1. `bash tests/shell/typecheck-tocados.test.sh` e `bash tests/shell/testes-afetados.test.sh`.
2. Depois de fusão que mexa em `tsconfig.json`, `tsconfig.typecheck.json` ou na versão do `typescript`:
   rodar `pnpm typecheck:tocados` sobre uma branch de MCP e comparar com o passo Typecheck da CI.

**Riscos.** Não pega o erro em quem chama o que você mudou, se esse arquivo não foi tocado (a CI pega).

---

## Tabela final: por função, o documento, as migrations e os testes principais

| # | função | documento | migrations | testes principais |
|---|---|---|---|---|
| 1 | Agenda Microsoft 365 (base do upstream; nosso é o Teams, desligado) | `agenda-microsoft.md` | 9011, 9014, 9015, 9016, 9044 | `agenda-outlook-uma-base.test.ts`, `agenda-microsoft-mia.test.ts` |
| 2 | Área de cobrança | `area-de-cobranca.md` | 9125, 9126 | `area-de-cobranca-servico.test.ts`, `bootstrap-reaplica-no-deadlock.test.ts`, `bootstrap-confere-regras.test.ts` |
| 3 | Assistente da MIA | `assistente.md` | 9050-9052, 9080-9082, 9090, 9091, 9100, 9101 | `assistente-faz-com-aprovacao.test.ts`, `assistente-ajuda-cobre-todas-as-telas.test.ts` |
| 4 | Broadcast unificado | `broadcast-unificado.md` | nenhuma | `broadcast-unificado.test.ts`, `navegacao-completude.test.ts` |
| 5 | Cartões e fichas | `cartoes-e-fichas.md` | 9012, 9013 (0264) | `cartao-fechado-mia.test.tsx`, `pessoas-do-negocio-dos-dois-modelos.test.ts` |
| 6 | Cliente modelo (demonstração) | `cliente-modelo.md` | 9010, 9016, 9020, 9021, 9043 | `cliente-modelo-trava.test.ts`, `send-email-na-demonstracao.test.ts` |
| 7 | Contatos em massa | `contatos-em-massa.md` | nenhuma | `disparo-conferencia-do-filtro.test.ts` |
| 8 | Conversões da Meta | `conversoes-da-meta.md` | 9017, 9019, 9170 (9003, 9010) | `conversoes-da-meta-consumidor.test.ts`, `conversoes-da-meta-por-etapa.test.ts` |
| 9 | Cupons e parceiros | `cupons-e-parceiros.md` | 9122, 9130, 9131, 9132 | `cupons-desconto-no-asaas.test.ts`, `parceiros-comissao-e-repasse.test.ts` |
| 10 | E-mail marketing | `email-marketing.md` | 9060-9065, 9110 | `email-marketing-regras.test.ts`, `tests/invariants/email-marketing.test.ts` |
| 11 | Empresa única | `empresa-unica.md` | 9032, 9033, 9034 | `empresa-unica.test.ts`, `papel-do-contato-na-empresa.test.ts` |
| 12 | IA responde pendente | `ia-responde-pendente.md` | nenhuma | `ia-responde-pendente.test.ts`, `ia-responde-pendente-faixa.test.tsx` |
| 13 | Jornada de assinatura | `jornada-de-assinatura.md` | 9070, 9071, 9072, 9110, 9169, 9174 | `jornada-tudo-desligado.test.ts`, `planos-mia-regras.test.ts` |
| 14 | Leads da Meta | `leads-da-meta.md` | 9003, 9004, 9005, 9008, 9009 | `paginas-da-meta-por-empresa.test.ts` |
| 15 | MCP de implantação | `mcp-de-implantacao.md` | 9022, 9045, 9180, 9030, 9031, 9040-9042 | `mcp-de-implantacao-espelhos.test.ts`, `mcp-de-implantacao-ferramentas.test.ts` |
| 16 | MCP de migração | `mcp-de-migracao.md` | 9022 | `mcp-de-migracao-base.test.ts`, `mcp-de-migracao-importa-em-silencio.test.ts` |
| 17 | Obrigações | `obrigacoes.md` | 9018 | `obrigacoes-gatilhos.test.ts`, `obrigacoes-contexto-da-automacao.test.ts` |
| 18 | Pagamento no início | `pagamento-no-inicio.md` | 9120, 9121, 9122 | `pagamento-inicial-fim-do-teste.test.ts`, `cartao-fora-dos-registros.test.ts` |
| 19 | Primeiros passos | `primeiros-passos.md` | 9070, 9071, 9080-9082 | `welcome-do-upstream-funciona-sozinho.test.tsx`, `raiz-do-app-respeita-o-passo-a-passo.test.ts` |
| 20 | Produto no negócio | `produto-no-negocio.md` | 9160, 9161, 9167 | `produto-no-negocio-servidor.test.ts`, `produto-no-negocio-regras.test.ts`, `valor-do-negocio-segue-os-itens.test.ts` |
| 21 | Raio-X do atendimento | `raio-x-do-atendimento.md` | 9150, 9151, 9152 | `raio-x-leitor-nao-envia.test.ts`, `raio-x-anonimizar.test.ts` |
| 22 | Trava de robô | `trava-de-robo.md` | 9153, 9154, 9171 | `trava-de-robo.test.ts`, `lgpd-redact-unificado-alcanca-pelo-catalogo.test.ts` |
| 23 | Coexistência do WhatsApp | `coexistencia.md` | 9162, 9164 | `coexistencia-historico-nao-dispara.test.ts`, `coexistencia-pedido-unico.test.ts`, `coexistencia-conexao-pelo-app.test.ts`, `coexistencia-historico-leitura.test.ts`, `historico-midia-so-guarda.test.ts`, `coexistencia-saida-e-volta.test.ts`, `meta-edicao-e-apagar.test.ts` |
| 24 | Consumo de IA por mês e por agente | `consumo-de-ia.md` | 9165 (o preço da Meta com vigência), 9173 (só o servidor grava o custo), 9175 (a sessão não lê custo, tokens, provedor nem modelo); lê a 0241 | `consumo-de-ia-por-mes-e-por-agente.test.ts`, `consumo-de-ia-telas-este-mes-e-mes-passado.test.tsx`, `orcamento-uma-regua-de-gasto.test.ts`, `consumo-de-ia-as-duas-telas-dao-o-mesmo-numero.test.ts`, `preco-da-meta-com-vigencia.test.ts`, `custo-de-ia-fora-da-escrita-da-sessao.test.ts`, `tests/invariants/custo-de-ia-a-sessao-nao-grava.test.ts`, `colunas-de-custo-fora-da-sessao.test.ts`, `tests/invariants/custo-de-ia-a-sessao-nao-le.test.ts` |
| 25 | O fuso da organização nos relatórios | `fuso-da-organizacao.md` | 9166 | `fuso-dos-relatorios-uma-regra.test.ts`, `tests/invariants/fuso-invalido-nos-relatorios.test.ts` |
| 26 | O realtime do sistema com a semente desligada | `realtime-do-sistema.md` | nenhuma | nenhum (conferência pela leitura do tenant) |
| 27 | O batimento do vigia dos canais | `vigia-dos-canais.md` | 9168, 9182 | `vigia-dos-canais-bate-o-ponto.test.ts`, `health-diz-se-o-vigia-dos-canais-passou.test.ts`, `tests/invariants/batimento-dos-crons.test.ts`, `numero-por-qr-que-nao-recebe-a-tempo.test.ts`, `numero-por-qr-calado-fora-do-normal.test.ts`, `status-da-sessao-na-ordem.test.ts`, `tests/invariants/hora-do-status-aplicado.test.ts` |
| 28 | A IA de toda empresa segue a da plataforma | `ia-da-plataforma.md` | 9172 | `tests/invariants/ia-segue-a-plataforma.test.ts`, `modo-suporte-escolhe-a-ia.test.ts`, `health-diz-se-ha-empresa-sem-ia.test.ts`, `mcp-de-implantacao-ia-das-empresas.test.ts`, `ia-so-no-admin.test.ts`, `as-empresas-com-chave-propria-seguem-respondendo.test.ts`, `mcp-do-crm-sem-modelo-ao-cliente.test.ts`, `prospeccao-sem-modelo-ao-cliente.test.ts`, `agente-publicado-segue-a-plataforma.test.ts` (unidade e invariante), `prova-de-saldo-so-quem-configura-a-chave.test.tsx`, `ia-da-plataforma-fora-da-resposta-ao-cliente.test.ts` (falha se `EstadoDaChave` ou `RetratoDaInstalacao` ganhar campo sem linha em `DESTINO_*`) |
| 29 | Aviso da queda do número | `aviso-da-queda.md` | nenhuma | `aviso-da-queda.test.ts`, `mcp-de-implantacao-aviso-da-queda.test.ts`, `health-diz-se-o-numero-de-avisos-esta-conectado.test.ts` |
| 30 | O observador de risco lê a lista de empresas inteira | `observador-de-risco.md` | nenhuma | `risco-lista-de-empresas-le-todas-as-paginas.test.ts` |
| 31 | O agendador espalha as rotas no minuto | `agendador-espalhado.md` | nenhuma | `agendador-espalha-as-rotas.test.ts`, `tests/shell/scheduler-entrypoint.test.sh` |
| 32 | As fatias dos invariantes na CI | `fatias-dos-invariantes.md` | nenhuma | `fatia-por-peso.test.ts`, `invariants-majors-em-fatias.test.ts` |
| 33 | A marca padrão desenha a MIA | `marca-padrao.md` | nenhuma | `marca-padrao-e-a-da-mia.test.ts`, `marca-do-produto.test.tsx`, `branding-icone-da-aba.test.ts` |
| 34 | Aviso no grupo (fronteira com o aviso de caso do upstream) | `aviso-no-grupo.md` | nenhuma | `aviso-no-grupo-as-regras-de-hoje-seguem-iguais.test.ts`, `notify-group.test.ts`, `mcp-de-implantacao-aviso-no-grupo.test.ts` |
| 35 | A CI do fork: typecheck dos tocados, testes afetados e fluxos desligados | `ci-do-fork.md` | nenhuma | `tests/shell/typecheck-tocados.test.sh`, `tests/shell/testes-afetados.test.sh` |

Função nova do fork: crie `docs/fork/<nome>.md`, e **no mesmo PR** acrescente aqui a sua seção e a sua
linha na tabela. A cerca acima reprova o PR que esquecer.

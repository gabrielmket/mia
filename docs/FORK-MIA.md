# O fork da MIA — como trazer o upstream sem estragar o nosso

A plataforma MIA é um fork do [DeskcommCRM](https://github.com/melgarafael/DeskcommCRM).
O autor original é muito rápido — perto de **240 commits por dia** — e traz coisa que
vale a pena ter: ligação por voz, campanhas, financeiro, prospecção. A MIA também
anda: multi-tenant de plataforma, cadastro incorporado da Meta, LGPD nas duas pontas.

Este documento é o jeito de os dois andarem juntos. Ele existe porque a primeira
sincronização (23/09/2026, 2.764 commits de uma vez) custou uma tarde inteira e quase
deixou passar um buraco de LGPD que ninguém teria visto.

**Quem confere uma fusão, ou revisa uma função nova, começa por [`docs/fork/CATALOGO.md`](fork/CATALOGO.md):** as regras que valem para todas as funções e, por função, os pontos de encaixe no código do upstream e como conferir que ela continua ligada. Toda função nova do fork entra no catálogo no mesmo PR (a cerca `tests/unit/catalogo-do-fork-cobre-cada-funcao.test.ts` reprova se faltar).

## As seis regras

### 1. O nosso mora ao lado do dele, nunca dentro

| do upstream — **nunca editar** | nosso |
|---|---|
| `supabase/baseline.sql` | `supabase/baseline-mia.sql` |
| `supabase/migrations/` (arquivos e `MANIFEST.md`) | `supabase/migrations-mia/` (arquivos e `MANIFEST.md`) |

O `easypanel/bootstrap.sh` aplica os dois, nesta ordem. Os arquivos do upstream entram
da sincronização **exatamente** como ele os escreveu — e por isso não conflitam nunca.

Na fusão de 23/09, o `baseline.sql` sozinho deu 11 blocos de conflito cobrindo 15 mil
linhas. Com esta separação, na medição seguinte (479 commits depois), deu **zero**.

### 2. Migration nova da MIA usa a faixa 9000

`9001`, `9002`, ... O upstream está passando de `0390` e cresce. As nossas `0239..0272`
mantêm o número porque são história — o código as cita por ele — mas na pasta delas.

⚠️ Desde a v1.91 o upstream também numera na faixa 9000 (na v1.99 ele vai de
9016 a 9083, em `supabase/migrations/`). Os nomes não colidem porque o prefixo de
timestamp é outro e as pastas são separadas (o carimbo lê só `migrations-mia/`),
mas o número deixou de dizer de quem é a migration. Na .100 a faixa reservada
para o fork passou a ser a 9160-9169; a próxima escolha de faixa é do dono.

Desde a 9019 (.72) a descrição de migration nova mora no PRÓPRIO arquivo, numa
linha `-- manifest: <o quê e por quê>`, como o upstream passou a fazer na 1.70
(#2149): duas frentes em paralelo acrescentando linha no fim do mesmo MANIFEST
conflitavam sempre. O MANIFEST da MIA fica como histórico até a 9018; cada
migration se descreve num lugar só, vigiado por
`schema-mia-estende-nunca-redefine`. O carimbo (`lib/schema/carimbo.ts` e o
`insert` no `baseline-mia.sql`) continua sendo a migration mais nova.

### 3. Estender, nunca redefinir

Nada no `baseline-mia.sql` pode fazer `create or replace` de função, gatilho, view ou
constraint que já exista no `baseline.sql`. Quando a MIA precisa de mais, **pendura o
seu ao lado**: gatilho próprio, tabela nova, função com nome nosso.

O porquê é concreto. Se o nosso redefine um objeto dele, vale o nosso (roda por
último), e toda melhoria futura dele naquele objeto é desfeita **em silêncio** — sem
erro, sem teste vermelho. Foi assim que a nossa `fn_lgpd_cascade_redact_contact`
(7 tabelas) quase apagou a dele (19) da anonimização.

O próprio upstream estende assim: `trg_contacts_anonimizado_limpa_custom_fields`.

Vigiado por `tests/unit/schema-mia-estende-nunca-redefine.test.ts`.

**Tabela com o mesmo nome também é redefinição.** Os dois lados escrevem `create table
if not exists`, então nada dá erro: quem nasce primeiro fica com o nome e o outro é
pulado em silêncio. Na v1.118 a 9416 do upstream criou uma `organization_modules`
(módulo opcional por empresa, coluna `estado`) com o nome da nossa da 0245 (módulo
vendável contratado, `revoked_at`). A 9163 renomeou a nossa para
`mia_modulos_contratados`. Tabela nova da MIA nasce com o prefixo `mia_`, e a cerca e o
`scripts/redefinicoes-do-upstream.mjs` passaram a comparar tabelas.

**O que tem de rodar ANTES do `baseline.sql`.** O bootstrap aplica o dele primeiro, e
uma tabela nossa no caminho de uma dele precisa sair antes que ele chegue. O trecho
fica no próprio `baseline-mia.sql`, entre `-- >>> ANTES DO BASELINE DO UPSTREAM` e
`-- <<< ANTES DO BASELINE DO UPSTREAM`; o `easypanel/bootstrap.sh` (modo update) e o
`scripts/ensaio-de-banco.sh` o recortam e aplicam primeiro, e no resto do arquivo ele
roda de novo sem fazer nada. Tem de ser idempotente e só mexer em objeto nosso.

### 4. Sincronizar sempre, nunca acumular

A dor de uma fusão cresce **mais** que o número de commits: nove dias divergindo não
dão 9 pontos de contato, dão 66. O robô `.github/workflows/sincronizar-upstream.yml`
mede todo dia útil e mantém **uma** issue atualizada com o veredito.

Ele **não funde nada** — a fusão é decisão de gente.

**Workflows só do fork** (a fusão nunca os apaga, e o upstream não os tem): `sincronizar-upstream.yml`, `acolhida.yml`, `relogio.yml`, `vigia-de-colisao.yml`, `ensaio-de-banco.yml`, `relogio-adiantado.yml` e `canario-do-qr.yml`. O `canario-do-qr.yml` roda todo dia às 07h de Brasília (e à mão, com uma imagem para ensaiar uma tag nova): sobe só o WAHA da imagem que o `e2e.yml` usa e da que a `docker-compose.easypanel.yml` traz como padrão, lidas dos dois arquivos, cria uma sessão e espera o QR. Vermelho abre ou atualiza a issue "Canário do QR: o WhatsApp recusou a imagem", verde depois de vermelho fecha; o QR e o log do WAHA não saem do runner (MIA-496). Ele testa o padrão do arquivo, não o `WAHA_IMAGE` que o EasyPanel possa sobrescrever. O `relogio-adiantado.yml` roda toda segunda (e à mão) a suíte sem banco com o `Date` 14 dias à frente e abre ou atualiza a issue "Relógio adiantado: teste que vence" com o arquivo e o caso, para a próxima data fixa de fixture vencer como aviso e não como `main` vermelha (MIA-462). O `ensaio-de-banco.yml` é o ensaio de banco do PR: sobe um Postgres descartável com o schema da versão que está no ar (a etiqueta do `docker-compose.easypanel.yml` da base), carrega as demonstrações, aplica a versão do PR duas vezes e reprova erro, perda de dado, coluna sumida ou objeto nosso que diminui. As conferências moram em `scripts/ensaio-de-banco.sh`, que também roda na máquina.

### 5. Armadilha conhecida vira teste

Cada coisa que entrou quebrada **sem dar erro** na fusão de 23/09 virou teste que
falha alto:

| armadilha | teste |
|---|---|
| objeto do upstream redefinido pela MIA | `schema-mia-estende-nunca-redefine` |
| coluna nova de pessoa sem resposta para "isto é dado pessoal?" | `lgpd-as-duas-pontas` |
| tabela nova com `contact_id` que nada anonimiza | `lgpd-exporta-o-que-redige` |
| namespace das imagens voltando para o do upstream | `namespace-das-imagens` |
| o schema da MIA deixando de ser aplicado no deploy | `carimbo-do-schema` |
| nome de evento do `event_log` com três segmentos, que o CHECK `event_type_format` recusa e o bloco do gatilho engole (PR #138) | `nome-de-evento-do-event-log-tem-dois-segmentos` |

Estas catracas são **nossas** e o upstream não as tem. Na fusão de 25/09 elas acharam
quatro buracos de LGPD no código novo dele, dois dias depois de ele escrever.

### 6. Defeito genérico vai para ele

Bug que não é particularidade da MIA vira pull request no repositório dele. Volta de
graça na próxima sincronização, e a gente carrega uma diferença a menos. Candidatos
abertos:

- `contacts.social_identity` não é anonimizada por nenhum caminho, nem exportada
- `google_ads_click_refs` / `meta_ads_click_refs` guardam `query_raw` e nada as alcança
- a rota direta de anonimização não zera `consent`, `tags`, `source_metadata`
- `agent_turn_traces` (0721, o traço do turno do agente) guarda o texto de erro do
  turno e de cada ferramenta e nenhum caminho de anonimização dele o alcança; o fork
  redige pela 9047 e entrega no acesso do titular (achado da catraca na fusão da .86)
- o diagnóstico da Meta (o par do `lerDiagnosticoGoogle`). O link do negócio na
  lista de pendências da tela de Conversões o upstream consertou na v1.88. A régua
  por etapa da Meta o upstream fez (0524) e a MIA adotou na .72; o "todo evento de
  etapa lê Compra" ele consertou no mesmo lançamento. Da régua dele faltam, se
  fizerem falta: valor por etapa e canal de entrada
- as pessoas relacionadas do negócio (v1.88, #3083): o leitor
  (`GET /api/v1/leads/[id]/contatos-relacionados`) mostra a lápide de uma fusão de
  contatos pelo VENCEDOR, mas o `DELETE` apaga só o vínculo cujo `target_id` é o id
  que a tela manda (o do vencedor): a pessoa que entrou antes da fusão não sai pelo
  "Remover", e a resposta diz `removido: false`. O fork tira pelo cartão também o
  vínculo da lápide (`alvosDoContato`, `lib/leads/pessoas-do-negocio.ts`, .87)

## Como fazer uma sincronização

```bash
# 1. Medir antes (o que o robô faz todo dia). Com node_modules, o relatório traz a
#    seção "Assinaturas que mudaram": função ou tipo exportado do upstream que
#    mudou de parâmetro, retorno ou campo na faixa, e o arquivo:linha nosso que o
#    usa. É o erro que passa limpo no merge e só aparece no typecheck da CI.
#    Ajuste quem usa antes do primeiro push. A mesma medição, por faixa:
#    node scripts/assinaturas-do-upstream.mjs vA vB HEAD   (--json para a lista inteira)
node scripts/sincronizar-upstream.mjs

# 2. Fundir numa árvore separada — nunca direto na main que está em produção
git worktree add ../DeskcommCRM-sync -b sync/upstream-AAAA-MM-DD main
cd ../DeskcommCRM-sync
git merge upstream/main

# 3. Resolver os conflitos (só de código — se aparecer conflito no schema do
#    upstream, alguém quebrou a regra 1; ache o commit antes de continuar)

# 4. Provar
node scripts/redefinicoes-do-upstream.mjs supabase/baseline.sql supabase/baseline-mia.sql
pnpm typecheck
pnpm lint:channels
npx vitest run

# 5. Backup do banco ANTES de implantar — reverter imagem desfaz código, não
#    desfaz migration. Só o backup desfaz.
```

## O que ainda não está resolvido

O endereço de cada peça nossa (onde mora, as migrations, os pontos de ligação no código do
upstream e os testes) está no [catálogo das funções do fork](fork/CATALOGO.md). Aqui fica só
o que está em aberto.

- **Código ainda conflita.** A regra 1 resolve o schema; o código da MIA ainda mora
  dentro de arquivos do upstream em vários lugares (navegação, canais, agenda). Mover
  para módulos próprios é trabalho contínuo, feito a cada vez que se mexe num desses arquivos.
- **Funcionalidade duplicada sem decisão.** O disparo em massa (Broadcast, .58), as
  pessoas do negócio (.87), o aviso no WhatsApp (MIA-480: o aviso de caso é do upstream,
  o nosso é só o "Aviso no grupo") e a agenda do Outlook (MIA-483: a base é a do upstream,
  e o nosso é só o Teams, desligado até a publicação dele, o PR #5426, entrar) já têm
  decisão, registrada no catálogo (seções 4, 5, 34 e 1). Segue aberta uma, levada ao
  Gabriel na MIA-402 (a proposta peça por peça é a MIA-401):
  - **Cadastro incorporado da Meta:** o do upstream e a conexão pela janela da coexistência;
    catálogo, seção 23.
- **Recorrência do negócio.** A fusão da .100 juntou os dois usos de
  `crm_leads.recurring_months` (catálogo, seção 20, "Riscos"). Converter os negócios antigos
  com duração e sem mensalidade, ou trocar o CHECK do fork, é decisão do dono.
- **A voz precisa de fiação.** O agente de voz é uma quarta imagem e um quinto
  contêiner (`asterisk`); o `docker-compose.easypanel.yml` é nosso e não recebe isso
  da fusão.

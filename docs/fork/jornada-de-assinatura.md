# Jornada de assinatura: a cobrança (fork MIA, .90)

A empresa que chega pelo site escolhe um plano, se cadastra, testa, paga e usa o que o
plano dela libera, sem ninguém da Time no meio. A Time acompanha numa tela própria e
recebe no zap só os momentos em que precisa agir.

O protótipo clicável foi aprovado pelo Gabriel em 25/10/2026
(`Projeto sistema MIA/Produto/Prototipo-jornada-de-assinatura-2026-10-25.html`). Esta
versão (.90) é a parte da **cobrança**: telas 1 (preços), 2 (cadastro), 4 (o plano
libera módulo), 5 (as empresas que entraram sozinhas), 6 (atraso e suspensão) e 8 (MCP).
Os primeiros passos e o assistente de quem acabou de entrar são da .91.

A base é a cobrança do upstream (Rafael, `docs/saas/cobranca.md`): planos, assinaturas,
régua, troca de plano, link de pagamento, Asaas e Stripe. Ela já estava no sistema,
desligada. O que é nosso fica ao lado: schema nas migrations **9070 a 9072**, código em
`lib/planos-mia/` e `lib/carteira/compra-pelo-asaas.ts`.

> **Plano e preço são DADO, nunca código.** Os valores do protótipo (R$ 297, 597 e 990,
> os pacotes de crédito, os 14 dias de teste) são exemplos. Quem cria os planos é a Time,
> pela aba Planos do painel (os módulos de cada plano, em `/admin/cobranca/modulos-dos-planos`)
> ou pelo MCP (`plataforma_garantir_planos`).

---

## 1. Tudo sai desligado

A .90 chega à produção sem mudar nada para ninguém:

- a cobrança (`MODULO_COBRANCA`) continua **desligada**;
- as empresas de hoje continuam **isentas** (sem linha em `cobranca_assinaturas`);
- o cadastro continua **"com aprovação"** (o modo é do upstream, em `/admin/cadastro`).

Com a cobrança desligada: nenhum módulo vem pelo plano (a função do banco devolve vazio),
a liberação à mão segue valendo, Vendas B2B segue a instalação, o preço por mensagem é o
combinado de sempre, a página de preços e a rota pública dizem "indisponível", o cadastro
não mostra cartões, os recados da jornada calam, a compra de crédito por Pix não existe e
as rotinas do Broadcast e do e-mail não pausam nada.

Provas: `tests/unit/jornada-tudo-desligado.test.ts` (peça por peça),
`tests/invariants/jornada-de-assinatura.test.ts` (o banco),
`tests/unit/rotina-pula-modulo-fora-do-plano.test.ts` e
`tests/unit/compra-de-creditos-pelo-asaas.test.ts`.

## 2. O plano libera módulo

Cada plano de `cobranca_planos` (do upstream, intocado) ganha uma linha ao lado em
**`mia_plano_modulos`** (9070): os módulos vendáveis que ele liga (`disparador`,
`email_marketing`, `crm_b2b`), o preço por mensagem do Broadcast, o preço por e-mail
(desde a .95, 9110; seção 2.2), a frase e o selo do cartão da página de preços.

**Duas origens** para um módulo numa empresa:

| origem | onde mora | sai com troca de plano? |
|---|---|---|
| **pela Time** | `mia_modulos_contratados` (0245), a liberação à mão de sempre | não |
| **pelo plano** | `mia_plano_modulos` do plano ATUAL da assinatura | sim |

A pergunta "o plano liga este módulo?" é feita ao banco na hora
(`fn_mia_modulos_do_plano`), sem cópia que envelheça. Ela devolve vazio com a cobrança
desligada e para a empresa isenta. A isenta nunca ganha módulo pelo plano.

**Quando a mudança vale** é a regra de troca do upstream (`lib/cobranca/troca.ts`), e o
módulo segue o `plano_id`:

- no **teste**, a troca vale na hora, e o módulo também;
- **subindo** depois do teste, vale quando a diferença é paga (a releitura no provedor);
- **descendo**, vale na renovação. **Sete dias antes**, quem administra recebe e-mail e
  aviso na Central com os módulos que vão sair (`avisarModulosQueSaem`, uma vez por troca
  agendada).

**Desligado pelo plano**, o módulo some do menu, a tela mostra "não contratado"
(`components/planos-mia/ForaDoPlano.tsx`), a rota recusa (`403 modulo_nao_contratado` no
Vendas B2B; o Broadcast e o e-mail já recusavam pela `moduloLiberado`) e a rotina pausa a
campanha com o motivo `modulo_nao_contratado` na tela (seção 2.1). **Os dados ficam**:
lista, campanhas, números. Voltando o módulo, tudo está lá.

**Regras do banco** (9070):

- plano com assinante (atual, agendado ou troca pendente) **não perde módulo nem muda o
  preço por mensagem nem, desde a 9110, o preço por e-mail**: o gatilho recusa com
  `plano_com_assinantes` (23514). Acrescentar
  módulo pode, e vale na hora para as empresas do plano. Para tirar, arquiva-se o plano e
  cria-se outro;
- **Vendas B2B** só vem pelo plano com o módulo da instalação (`MODULO_CRM_B2B`) ligado.
  Com a cobrança ligada, a empresa que tem plano sem Vendas B2B não o vê; a isenta segue a
  instalação, como hoje.

O histórico do que ligou e desligou pelo plano fica em `mia_modulos_do_plano_registro`
(gravado só por `fn_mia_seguir_o_plano`, que não repete). Cada mudança deixa aviso na
Central da empresa e a auditoria `planos_mia.modulos_seguiram_o_plano`. O registro sai na
hora quando a mudança passa pelo nosso código (a releitura do pagamento, a troca no teste, o
MCP, a página dos módulos dos planos) e, nas ações do card Cobrança do upstream (atribuir e isentar pela tela,
cuja rota ficou intocada), na rodada de hora em hora da cobrança
(`app/api/v1/cron/cobranca`), que segue o plano em todas as empresas. O módulo em si vale
na hora em todos os casos: quem decide é a função do banco, não o registro.

### 2.1 A rotina pula a empresa

O motor do Broadcast (`app/api/v1/cron/broadcast-worker`) e o do e-mail marketing
(`lib/email-marketing/motor.ts`) perguntam `moduloSaiuPeloPlano` antes de mandar. Só pausa
quando as quatro coisas foram lidas e são certas: cobrança ligada, empresa com assinatura,
sem liberação da Time e plano atual sem o módulo. Leitura que falha segue como sempre: a
pergunta aqui é "paro o que o gestor já mandou sair?", e pausar campanha paga por uma
oscilação do banco seria o erro visível.

### 2.2 O preço do e-mail por plano (.95)

Pedido do Gabriel em 27/10/2026: "o valor do disparo de WhatsApp e do e-mail é
diferente". O plano tem dois preços, lado a lado em `/admin/cobranca/modulos-dos-planos`
("Mensagem do Broadcast (R$)" e "E-mail (R$)") e no MCP (`preco_broadcast` e
`preco_email`, em reais): `mia_plano_modulos.preco_por_mensagem_cents` e
`preco_por_email_cents` (9110).

O preço por e-mail chega à empresa pelo **mesmo caminho** do preço por mensagem
(`lib/planos-mia/preco-por-email.ts` e `preco-por-mensagem.ts`, uma leitura só do
plano, `precoDoPlanoDaEmpresa`), perguntado na hora e nunca copiado para a empresa:

| degrau | mensagem do Broadcast | e-mail |
|---|---|---|
| 1. definido à mão para a empresa (`tenant_broadcast_pricing`, pela carteira do painel ou `plataforma_definir_preco`) | vence | vence |
| 2. o do plano ATUAL da assinatura, com a cobrança ligada | vale | vale |
| 3. sem nenhum dos dois | o disparo recusa | o padrão de R$ 0,02 |

- **Empresa nova** num plano: paga o preço do plano desde o primeiro envio (não há
  preço definido à mão).
- **Empresa que já está no plano**: o preço do plano assinado não muda (a trava do
  banco); para mudar, arquiva-se o plano e cria-se outro, como o preço da mensalidade.
  Plano sem assinante muda à vontade, e vale na hora para quem entrar nele.
- **Troca de plano**: o preço segue o `plano_id`, no dia em que a troca vale (no
  teste na hora, subindo quando a diferença é paga, descendo na renovação).
- **Isenta** (sem assinatura) e **cobrança desligada**: não há plano; vale o definido
  à mão ou o padrão, como antes da .95.
- **Definido à mão vence o plano.** Campo vazio na carteira (ou `null` no
  `plataforma_definir_preco`) tira o definido à mão, e a empresa volta a seguir o plano.
- A **campanha já confirmada** não muda: o preço dela é congelado na confirmação
  (`mia_email_campanhas.preco_cents`).
- A leitura do plano que falha **lança** no e-mail (cobrar o padrão de quem tem outro
  preço seria cobrar errado calado) e vira "sem preço" na mensagem (o disparo recusa),
  como sempre.

Onde aparece: a carteira de cada empresa no painel (`CarteiraDoTenant`: os dois preços,
o que vale e de onde vem, "pelo plano X", "definido à mão para esta empresa" ou "o padrão
do sistema", e os campos para definir à mão), Configurações › E-mail marketing ("(pelo
plano)"), o bloco Créditos do Plano e cobrança, a lista do Broadcast, a página de preços
e a rota pública (seção 4).

### 2.3 A entrada paga ainda não paga (.95)

Teste do Gabriel em produção, 27/10/2026. A empresa que nasce num plano de **entrada paga**
(0 dia de teste) fica suspensa até o primeiro pagamento, pela regra do upstream (0679:
`pagamento_inicial_pendente = true` na assinatura e a suspensão do tipo `cobranca` com o
motivo "Aguardando o primeiro pagamento"). Para quem acabou de assinar, o upstream dizia
"Conta suspensa" e mandava "Conta suspensa por falta de pagamento". O fork
(`lib/planos-mia/entrada-paga.ts`):

- **a tela** `/account-suspended`: o topo diz "Falta só o primeiro pagamento" e "Assim que o
  pagamento for confirmado, a sua conta é liberada na hora" (o cartão do plano logo abaixo
  diz "Aguardando o primeiro pagamento"); o bloco "Solicitações LGPD" só aparece se houver
  pedido (ou o link de um). Quem não administra lê que falta o primeiro pagamento e que
  avise quem administra;
- **os avisos**: nenhum "suspensa" (nem o lembrete semanal), nem por e-mail nem na
  Central, enquanto `pagamento_inicial_pendente` for verdadeiro; no primeiro pagamento, a
  liberação diz "Pagamento confirmado: a sua conta está liberada", com o botão **Entrar**
  (o sinal é o motivo da suspensão que vai ser desfeita: a releitura já desligou a
  pendência antes de aplicar a régua).

A suspensão por **atraso** de quem já pagou fica como o upstream escreveu: "Conta
suspensa", a LGPD sempre (o prazo corre durante a suspensão), o aviso de "suspensa" e a
liberação com "tudo voltou a funcionar". Nenhum e-mail novo de boas-vindas nem lembrete
(fica para o passo do pagamento no início, em protótipo).

### 2.4 Quantos agentes de IA o plano deixa criar (MIA-250 D, 9174)

Desenho na MIA-258. O teto é **do plano** e mora na nossa `mia_plano_modulos.max_agentes`
(1 a 1000; vazio = sem limite). `cobranca_planos` e `fn_limite_do_plano` do upstream não
mudam. **Inerte até alguém pôr teto:** hoje nenhum plano tem, e nada muda para nenhuma
empresa. O número de cada plano é decisão da MIA-249.

**O que conta:** todo agente **não arquivado** da empresa, de qualquer tipo (`rag_bot`,
`mcp_agent`, texto ou voz) e em qualquer estado (rascunho, publicado, pausado, desligado).
Não contam o arquivado, a versão (`ai_agent_versions`) e o roteador (`ai_routers`). O
rascunho conta porque publicar, ligar e despausar não passam pela trava: se só o publicado
contasse, a empresa criaria dez rascunhos e publicaria todos.

**Quem decide é o banco.** O gatilho nosso `trg_mia_trava_agentes_do_plano` (BEFORE INSERT
OR UPDATE OF archived_at, organization_id em `ai_agents`) pega todo caminho que cria agente,
inclusive o SQL cru da prospecção e qualquer um que o upstream trouxer. Com a empresa no teto,
levanta `PT402` com a mensagem `limite_do_plano:agentes:<teto>`, a mesma forma dos gatilhos de
pessoas e números do upstream. `fn_mia_limite_de_agentes(org)` responde o teto pela mesma régua
de `fn_limite_do_plano`: nulo com a cobrança desligada, na empresa sem assinatura (isenta), no
plano sem linha nossa ou sem teto; vale o `plano_id`, nunca o agendado. Trava consultiva por
empresa (`hashtextextended(org, 2283)`): dois cliques ao mesmo tempo não passam do teto.

**O servidor traduz** (`lib/planos-mia/limite-de-agentes.ts`, pela mensagem, como
`lib/cobranca/limites.ts`) em 409 `plan_limit_reached`, nos sete pontos de criação:

| ponto | o que a pessoa vê |
|---|---|
| `POST /api/v1/ai/agents` (agente novo e de voz) | 409 com a frase |
| criar pela tela (`/app/ai/agents/new`) | o aviso com a frase |
| duplicar (rota `[id]/duplicate` e o menu da lista) | 409 / o aviso com a frase |
| a prospecção (`lib/prospecting/agent-setup.ts`, o SQL cru de `create-draft.ts`) | 409 com a frase |
| `plataforma_garantir_agente` | a recusa que ensina (o teto, "Nada foi criado" e os três caminhos). O agente que já existe pelo nome é atualizado e não conta de novo |
| o onboarding (`createDefaultAgent`) | **nunca trava o cadastro**: o passo da IA segue sem criar (como "pular"), com aviso no log. Na prática não acontece: o teto mínimo é 1 e a empresa nova tem 0 |

**Quem já passa do teto** (plano reduzido, cobrança ligada sobre empresas existentes) fica com
todos os agentes atendendo: nada é arquivado, pausado ou desligado sozinho. Só não cria, não
duplica e não desarquiva até ficar abaixo. Editar, renomear, pausar e arquivar sempre passam.

**O teto pode mudar em plano assinado** (como pessoas e números no upstream): vale na hora para
as empresas do plano, só para criar. A trava de assinantes da 9070 não muda.

**Troca e atribuição de plano.** A troca pelo cliente (`lib/cobranca/troca.ts`) e a atribuição
pelo dono (`lib/planos-mia/acoes-do-dono.ts`) somam `agentes` à lista do que tirar
(`excedente.agentes` / `o_que_tirar.agentes`), ao lado de pessoas e números; a tela diz
"Arquive {n} agente(s) de IA em Agentes de IA.". A renovação que aplica a descida agendada não
reconfere, como no upstream.

**Onde aparece:**
- `/admin/cobranca/modulos-dos-planos`: o campo "Agentes de IA (vazio = sem limite)";
- Configurações › Plano e cobrança: a linha **"Agentes de IA: X de N" só quando o plano tem
  teto** (sem "(sem limite)" por enquanto);
- MCP: campo `agentes` em `plataforma_garantir_planos` e em `plataforma_ver_cobranca`, e
  `limite_de_agentes` (`em_uso`, `limite_do_plano`) em `plataforma_ver_agentes`.
- A página de preços **não** mostra "N agentes" no cartão: entra quando a MIA-249 fechar o texto.

**Textos (proposta).** As frases que o cliente vê (pt, es e en em
`lib/i18n/dicionario-mia-limite-de-agentes.ts`; o produto serve hoje pt-BR e es, e o en fica
pronto para quando o idioma for ligado) são proposta do desenho, seção 8. Só chegam ao
cliente quando um plano tiver teto; o Chefe leva ao Gabriel antes de qualquer teto ser ligado.

**Antes de ligar um teto menor que o uso de hoje:** leitura de produção só com contagem
("N empresas com mais de X agentes"), nunca nome.

## 3. A origem da empresa

`mia_origem_da_empresa` (9071) diz por onde a empresa nasceu: **`cadastro`** (a própria
pessoa, no cadastro aberto ou no pedido aprovado) ou **`implantacao`** (a Time: painel, MCP,
demonstração). Grava no nascimento, pelo gatilho `trg_mia_origem_da_empresa`: sem autor ou
com autor admin de plataforma é implantação; senão, cadastro. As empresas que já existiam
entraram como `implantacao`. O `plataforma_criar_cliente` grava `implantacao` também.

## 4. O cadastro, a página de preços e a rota pública

- **Cadastro** (`/signup`): os planos oferecidos viram cartões
  (`components/planos-mia/CartoesDoPlano.tsx`) e `?plano=<slug ou id>` chega com o plano
  marcado. Plano escondido ou inexistente no link cai no padrão do cadastro. Pelo Google, a
  empresa entra no plano padrão do cadastro (a regra do upstream). Um campo novo, opcional,
  "o que a empresa faz" (até 200 caracteres), vai no pedido para a Time ler antes de
  aprovar.
- **Página de preços**: `https://app.iamia.com.br/precos` (`app/precos/page.tsx`). Desde a
  .95, o cartão diz "E-mail marketing, com e-mail a R$ X" e a comparação tem a linha do
  preço por e-mail. O selo do topo ("14 dias grátis, sem cartão") só aparece quando
  **todo** plano oferecido tem teste (`seloDoTesteGratis`): com plano de entrada paga na
  lista, não há selo, e cada cartão diz o seu ("Assinar" e "Entrada paga"); com testes de
  tamanhos diferentes, "Teste grátis em todos os planos". A pergunta "O que acontece no fim
  do teste?" some quando nenhum plano tem teste. A rota pública não muda por isso: ela já
  devolve `trial_dias` de cada plano, e o site faz a mesma conta.
- **Cartão Enterprise** (MIA-242, `lib/planos-mia/enterprise.ts`): depois dos cartões dos
  planos, um cartão fixo "Enterprise", **sem preço**, com "Para quem passa de N conversas, N
  números ou N pessoas. Condições sob medida." e o botão "Falar com o comercial". **Não é
  plano**: não tem linha em `cobranca_planos` e não sai na rota pública. Aparece só quando
  a lista aparece (cobrança ligada e algum plano oferecido) e some com ela. Os três números
  são **lidos do plano oferecido mais caro** (`limitesDoPlanoMaisAlto`): mudou o plano, a
  frase muda junto; se esse plano tiver algum "sem limite", sai a frase genérica "Para quem
  precisa de mais do que os planos acima. Condições sob medida.". O botão abre
  `https://wa.me/<número>` do número declarado em `MIA_WHATSAPP_DO_COMERCIAL` (ambiente ou
  `platform_config`, lido pelo `valorDaInstalacao`; só dígitos, com DDI). O número não mora
  no código: o repositório é público e a instalação do revendedor não pode mandar o
  cliente dele para o comercial da Time. Sem o número, o botão leva ao `SUPPORT_EMAIL`; sem
  nenhum dos dois, o cartão fica sem botão. Sem ferramenta no MCP: o cartão não tem estado
  próprio (os limites vêm dos planos, que o MCP já gere), e a chave é da instalação, como o
  `SUPPORT_EMAIL`, que também fica fora do MCP.
- **Rota pública** para o site da iamia: `GET https://app.iamia.com.br/api/v1/publico/planos`.
  Sem sessão, CORS aberto, cache curto. Devolve `disponivel` e os planos oferecidos com
  `slug`, `nome`, `frase`, `destaque`, `padrao`, `preco_cents`, `intervalo`, `trial_dias`,
  `pessoas`, `numeros`, `conversas_estimadas`, `modulos` (chave, nome, descrição),
  `preco_por_mensagem_cents` (só com Broadcast), `preco_por_email_cents` (desde a .95,
  só com e-mail marketing; o plano que não diz mostra o padrão de R$ 0,02, que é o que a
  empresa paga nele) e `cadastro` (o link absoluto com o plano marcado). **Nunca o teto de IA em dólar**: no lugar dele, "cerca de N conversas por mês"
  (`conversasEstimadas`: teto ÷ US$ 0,048 por conversa, arredondado a 50).

## 5. O dinheiro na tela da empresa

- **Painel da assinatura** (Configurações › Plano e cobrança): a IA em **porcentagem do
  incluído**, nunca em dólar. Em 80%, aviso; em 100%, a IA para até o mês virar e as
  conversas novas vão para a equipe (o teto do plano do upstream, que agora vale também
  para quem não tem chave própria). Os módulos do plano com a origem. No bloco Créditos,
  o preço da mensagem do Broadcast e, desde a .95, o preço por e-mail de quem tem e-mail
  marketing.
- **Créditos por Pix** (`lib/carteira/compra-pelo-asaas.ts`, 9072): a empresa com plano no
  Asaas compra um pacote (`mia_pacotes_de_creditos`) por Pix, pelo mesmo Asaas da
  cobrança. O valor entra na carteira **só quando a releitura no Asaas diz pago**, pela
  função `fn_mia_confirmar_compra_de_creditos`, uma vez só (a trava é a linha da compra e o
  índice único da carteira). O CPF ou CNPJ de quem paga fica só no Asaas. A isenta continua
  com a Time; Stripe não compra por aqui.
- Nada em dólar sai para o cliente: a tela de suspensão e o painel passam por `semDolar`.

## 6. Os espelhos

O MCP e a tela da Time fazem o que o card Cobrança do upstream faz. Onde a lógica mora
dentro da rota do upstream, há um espelho, e a cerca
`tests/unit/mcp-de-implantacao-espelhos.test.ts` guarda a impressão de cada rota: mudou o
código dela, reprova e diz qual espelho reler.

| rota do upstream | espelho |
|---|---|
| `app/api/v1/admin/tenants/[id]/assinatura/route.ts` (atribuir, trocar, isentar) | `lib/planos-mia/acoes-do-dono.ts` |
| `app/api/v1/admin/tenants/[id]/assinatura/prazo/route.ts` | `lib/planos-mia/acoes-do-dono.ts` |
| `app/actions/registration/decide.ts` (a fila de `/admin/cadastro`) | `lib/planos-mia/pedidos-de-cadastro.ts` |
| `app/api/v1/admin/cobranca/planos/route.ts` e `[id]/route.ts` | `lib/planos-mia/garantir-planos.ts` |
| `lerCobrancaDoTenant` em `app/admin/(protected)/tenants/[id]/page.tsx` (página, sem impressão: conferir à mão na fusão) | `lib/planos-mia/card-de-cobranca.ts` |

## 7. A tela da Time: Empresas do cadastro

`/admin/empresas-do-cadastro` (menu do painel). Números do topo, filtros por situação,
"só quem entrou sozinho", a tabela (origem, plano, situação, passos feitos de 6, o próximo
passo da régua), os pedidos de cadastro esperando (com o plano escolhido e o que a empresa
faz; aprovar e recusar com o motivo, que vai por e-mail), os números oficiais esperando
ligação e o detalhe da empresa com a régua ponto a ponto e o card Cobrança. A empresa de
demonstração fica de fora. As escritas seguem `falhaDaEscritaDePlatformAdmin` (MFA).

Os passos contam os primeiros passos do upstream (`passosVisiveis`). Desde a .91, ao lado
deles vem o "o que falta" pela MESMA fonte do bloco do cliente
(`lib/onboarding/primeiros-passos-para-a-time.ts`, veja [`primeiros-passos.md`](primeiros-passos.md)):
na tabela, "faltam M de N" do retrato mais novo (a rodada que o cliente viu no Início; sem
retrato, ficam só os passos); no detalhe, a conta de agora, item a item, com quem faz (o
cliente, o assistente ou a Time) e a dependência. No cartão dos números oficiais entram
também as EMPRESAS que entraram com o Facebook no passo do telefone e esperam a Time
(`whatsapp.status = "esperando_a_time"`): a Time sabe a conta da Meta e a empresa.

## 8. Os recados no zap da Time

O mesmo grupo interno dos chamados do assistente (.88), pelo `reportar`
(`lib/planos-mia/recados.ts`, no cron `report-da-plataforma`). Quatro momentos:

1. pedido novo de cadastro, com o plano escolhido;
2. número oficial esperando ligação: o número que chegou da Meta sem empresa e, desde a
   .91, a empresa que entrou com o Facebook e espera a Time (chave
   `jornada:zap:numero_da_empresa:<empresa>:<dia>`);
3. o teste acaba amanhã sem assinatura;
4. um dia antes de suspender quem entrou sozinho.

Só o nome da empresa e o que fazer, nunca e-mail, telefone ou nome de pessoa. Cada recado
tem chave própria (`jornada:zap:...`) e sai uma vez. **Com a cobrança desligada, calam.**

## 9. Pelo MCP de plataforma

Nove ferramentas novas (`lib/mcp-plataforma/ferramentas/cobranca.ts`; a lista vai a 92, e a 94 com as duas das propostas do assistente da .91),
descritas em [`mcp-de-implantacao.md`](mcp-de-implantacao.md), "A cobrança da jornada de
assinatura (.90)". Três caixinhas novas no token: `gerir_planos`, `gerir_cobranca` e
`decidir_cadastro`. Crescem três: `plataforma_ver_cliente` (a cobrança e os módulos com a
origem), `plataforma_criar_cliente` (`plano` ou `isenta`, e a origem implantação) e
`plataforma_liberar_modulo` (aceita `crm_b2b`, diz a origem "pela Time" e avisa o que o
plano já liga). `plataforma_ver_implantacao` não mudou.

A .95 não pediu ferramenta nova (a lista segue em 99): `plataforma_garantir_planos` aceita
`preco_email` (em reais; ausente ou `null` = o padrão de R$ 0,02), `plataforma_ver_cobranca`
devolve `preco_email` de cada plano e `preco_email_padrao`, `plataforma_ver_assinatura`
devolve `precos` (os dois preços que valem para a empresa, em reais, com a origem:
`definido_a_mao`, `plano` ou `padrao`), `plataforma_ver_email_marketing` diz a origem do
preço, e `plataforma_definir_preco` explica que o preço dele é o definido à mão, que vence
o do plano.

**O MCP não** conecta nem troca a chave do provedor, não marca nada como pago, não cancela
a assinatura do cliente, não muda o modo do cadastro e não arquiva plano.

## 10. Passo a passo para o Gabriel ligar

Uma vez, na plataforma inteira. Antes, os requisitos do upstream (`docs/saas/cobranca.md`,
"Antes de começar"): endereço https público, envio de e-mail configurado e
`AI_CRED_AES_KEY`.

1. **Conta no Asaas.** Abra a conta de **sandbox** (testes) e, depois, a de produção, com
   o CNPJ da Time.
2. **Ligar a cobrança.** Painel › **Recursos opcionais** › **Cobrança dos seus clientes**.
   As empresas de hoje continuam isentas.
3. **Chave de teste pela tela.** **Cobrança** › **Conexão** › Asaas: cole a chave de
   sandbox (`$aact_hmlg_...`) e **Testar e conectar**. Se aparecer "Falta um passo", cadastre
   o aviso de pagamento no Asaas como o quadro mostra. A chave nunca passa pelo MCP.
4. **Planos pelo MCP.** `plataforma_garantir_planos` com os planos de verdade (preço em
   reais, dias de teste, pessoas, números, teto de IA, módulos, preço do Broadcast, preço
   por e-mail, frase, qual é o do cadastro) e os `pacotes_de_creditos`. Confira em `/precos`.
5. **Testar.** Uma empresa de teste com outro e-mail, o plano escolhido no cadastro,
   assinar e pagar no sandbox, comprar um pacote de crédito por Pix, e ver em Empresas do
   cadastro. A régua e os recados aparecem no zap da Time.
6. **Chave de produção.** De volta à **Conexão**, troque pela chave `$aact_prod_...`.
7. **Nota fiscal.** O sistema não emite. Ligue a emissão de nota de serviço no **painel do
   Asaas**, com o contador.
8. **WhatsApp do comercial.** `MIA_WHATSAPP_DO_COMERCIAL=<DDI+DDD+número, só dígitos>` no
   ambiente do app (o mesmo número que o site publica no `wa.me`). É o botão "Falar com o
   comercial" do cartão Enterprise em `/precos`; sem ele, o botão leva ao e-mail de suporte.
9. **Site da iamia.** Aponte os botões para `https://app.iamia.com.br/signup?plano=<slug>`
   ou leia `https://app.iamia.com.br/api/v1/publico/planos`.
10. **Cadastro aberto** (quando quiser): `/admin/cadastro`. Até lá, os pedidos esperam a
   aprovação da Time (o recado avisa).

## 11. Para quem mexe no código

### Onde o código do upstream foi tocado (marcado `FORK MIA`)

- `lib/modulos/liberacao.ts`: `moduloLiberado` e `modulosDaOrganizacao` somam o plano.
- `lib/cobranca/sincronizar.ts` (depois da releitura aplicada) e `lib/cobranca/troca.ts`
  (troca no teste): os módulos seguem o plano. Desde a .95, `aplicarRegua` cala o
  "suspensa" da entrada paga ainda não paga e manda a liberação dela com a frase própria
  (seção 2.3), e `lib/cobranca/emails.ts` aceita o botão próprio do aviso ("Entrar"). O
  caso do upstream em `lib/cobranca/sincronizar.test.ts` que esperava o lembrete de
  "suspensa" para quem aguarda a entrada foi trocado pela regra do fork (marcado `FORK MIA`).
- `lib/cobranca/sinal.handler.ts`: o aviso do Asaas também relê as compras de crédito da
  empresa e, desde a MIA-168, informa o primeiro pagamento ao CRM da Time (seção 12).
- `lib/event-log/register-handlers.ts`: o consumidor `planos_mia.lead_do_cadastro`
  (MIA-168, seção 12).
- `lib/cobranca/rodada.ts`: o aviso de 80% em porcentagem, sem dólar.
- `app/api/v1/cron/cobranca/route.ts`: a rodada da jornada depois da do upstream.
- `lib/agent-engine/edge/llm/orcamento.ts`: o teto do plano vale sem chave própria.
- `lib/ai/inbox-destino.ts`: a Central aceita `ref_kind` `plano`.
- `lib/crm-b2b/route-helpers.ts`, `app/app/people/layout.tsx`, `app/app/imports/layout.tsx`,
  `app/app/crm/page.tsx`, `app/app/layout.tsx`: Vendas B2B fora do plano.
- `components/auth/SignupForm.tsx`, `app/(public)/signup/page.tsx`, `lib/auth/schemas.ts`,
  `app/actions/auth/signUp.ts`: os cartões, o `?plano=` e o "o que a empresa faz"; desde a
  MIA-168, o campo escondido `mia_origem` (os `utm_*` e os ids de clique do link) e o lead do
  cadastro no CRM da Time (seção 12).
- `app/actions/registration/decide.ts`: o e-mail para quem pediu.
- `components/cobranca/PainelDaAssinatura.tsx`, `components/cobranca/AcoesDaAssinatura.tsx`,
  `app/app/settings/billing/page.tsx`, `app/account-suspended/page.tsx`: sem dólar, a IA
  em %, os módulos e o crédito por Pix; desde a .95, o hub da entrada paga ainda não paga
  (seção 2.3).
- `app/admin/(protected)/cobranca/page.tsx` e `components/admin/AdminSidebar.tsx`: o link
  da aba Planos para a página própria dos módulos (`/admin/cobranca/modulos-dos-planos`) e o
  item Empresas do cadastro. A aba não lê nada a mais nem repete o nome de plano nenhum ao lado
  da lista do upstream (o e2e dele acha o plano pelo nome).
- `lib/auth/public-paths.ts`: `/precos` e a rota pública.
- `lib/env.ts` e `.env.example`: `MIA_WHATSAPP_DO_COMERCIAL` (MIA-242, o botão do cartão
  Enterprise).
- MIA-250 D (seção 2.4): `app/api/v1/ai/agents/route.ts`, `app/api/v1/ai/agents/[id]/duplicate/route.ts`,
  `app/app/ai/agents/[id]/_actions.ts`, `app/app/ai/agents/_actions.ts`, `lib/prospecting/agent-setup.ts`,
  `app/actions/onboarding/createDefaultAgent.ts`, `lib/cobranca/troca.ts`,
  `components/admin/tenants/CardDeCobranca.tsx` (`FRASE_DO_EXCEDENTE.agentes`) e
  `components/cobranca/PainelDaAssinatura.tsx` (a linha dos agentes): um ponto curto cada.
- `lib/audit/actions.ts`, `lib/i18n/dicionario.ts`, `lib/mcp-plataforma/ferramentas.ts`,
  `lib/mcp-plataforma/operacoes.ts`, `lib/mcp-plataforma/ferramentas/plataforma.ts`.

Do fork (não do upstream), também tocados: o Broadcast (`app/api/v1/broadcasts/*`,
`app/api/v1/carteira/route.ts`, o worker e `components/broadcast/textos.ts`: o preço do
plano e a pausa), a carteira do painel (`app/api/v1/admin/carteira/route.ts`,
`components/admin/tenants/CarteiraDoTenant.tsx`: os dois preços com a origem, .95), a
leitura do preço por e-mail (`lib/email-marketing/banco.ts`, `lerPrecoPorEmail`, .95), o e-mail marketing (`lib/email-marketing/motor.ts` e `rotulos.ts`) e o
`report-da-plataforma` (os recados).

### LGPD

Até a .90, nenhuma tabela nova guardava dado do titular (contato): só ids de empresa, de plano e de
quem criou. A exceção é a `mia_cadastro_na_time` (9169, seção 12), que guarda o IP, o navegador e
os ids de clique de quem se cadastrou, só para a medição, e os zera sozinha. O documento de quem paga vai direto ao Asaas. As cinco tabelas são só do
servidor (RLS ligada, sem política, `authenticated` e `anon` recebem permission denied).

### Provas

| arquivo | o que prova |
|---|---|
| `tests/invariants/jornada-de-assinatura.test.ts` | o banco: módulo pelo plano (desligado, isenta, B2B, sessão), a trava do plano assinado (com o preço por e-mail desde a 9110), seguir o plano sem repetir, a origem, a compra paga que lança uma vez, as tabelas só do servidor |
| `tests/unit/jornada-tudo-desligado.test.ts` | nada muda com a cobrança desligada |
| `tests/unit/planos-mia-regras.test.ts` | o catálogo, as conversas estimadas, o `?plano=`, a vitrine sem dólar, a situação, a régua e os recados |
| `tests/unit/rotina-pula-modulo-fora-do-plano.test.ts` | as rotinas do Broadcast e do e-mail |
| `tests/unit/compra-de-creditos-pelo-asaas.test.ts` | o Pix: quem compra, a cobrança avulsa, a releitura |
| `tests/unit/mcp-de-implantacao-cobranca.test.ts` | as nove ferramentas, a contagem (99 desde a .94) e o que o MCP não faz; o `preco_email` dos planos (.95) |
| `tests/unit/preco-do-email-por-plano.test.ts` | o preço por e-mail: os três degraus, a isenta, a cobrança desligada, a origem, a vitrine, o selo do teste e o espelho da 9110 |
| `tests/unit/entrada-paga-sem-aviso-de-suspensa.test.ts` | a entrada paga ainda não paga e o atraso, para o aviso de "suspensa" e o da liberação |
| `tests/unit/hub-da-entrada-paga.test.tsx` | o topo do `/account-suspended` e a LGPD só com pedido, na entrada paga; o atraso como o upstream |
| `tests/unit/painel-da-assinatura.test.tsx` | a IA em %, o aviso de 80% e a parada de 100% |
| `tests/invariants/limite-de-agentes-do-plano.test.ts` | MIA-250 D: o gatilho da 9174 (teto 2, arquivado, desarquivar, acima do teto edita, troca de empresa, corrida, sem limite nos quatro casos, o `plano_id`, a coluna e o EXECUTE só do servidor) |
| `tests/unit/limite-de-agentes-do-plano.test.tsx` | MIA-250 D: a tradução (1 e N, en e es), a régua igual à do gatilho, troca e atribuição com `agentes`, o campo no MCP e no admin, a linha do painel só com teto |
| `tests/unit/mcp-de-implantacao-limite-de-agentes.test.ts` | MIA-250 D: `plataforma_garantir_agente` recusa que ensina e reexecução segura; `plataforma_ver_agentes` com a vaga |
| `tests/unit/agente-acima-do-teto-do-plano.test.ts` | MIA-250 D: `POST /api/v1/ai/agents` (novo e voz) responde 409 `plan_limit_reached`, sem versão órfã |
| `tests/unit/lead-do-cadastro.test.ts` | MIA-168: o corpo do lead, o envio, os três momentos, a repetição que não move, a falta da fonte ou da etapa, o valor do pagamento e a leitura do MCP |
| `tests/invariants/cadastro-na-time.test.ts` | MIA-168: a tabela só do servidor, as travas, o gatilho do nascimento e a limpeza da LGPD |

### Lacunas conhecidas

- Desligar a cobrança depois de ligada não grava o "desligou" no histórico de cada
  empresa (a rodada da cobrança para junto). Não muda o efeito: a função do banco já
  devolve vazio.
- Crédito por Pix só pelo Asaas. Quem assina pela Stripe recarrega com a Time.
- A compra de teste **pela tela** contra o sandbox do Asaas de verdade não foi feita aqui
  (os testes usam um Asaas dublado); é o passo 5 da seção 10.

## 12. O lead do cadastro no CRM da Time (MIA-168)

Todo cadastro do `/signup` vira negócio no funil **"MIA - SDR"** da org da Time e anda nele
quando a conta anda. Desenho: [MIA-163](/MIA/issues/MIA-163#document-plan), seções 4.1 a 4.3.
A parte das conversões na Meta e no Google (MIA-169) lê a mesma tabela.

### A entrada

A mesma do Raio-X (`lib/raio-x/lead-da-time.ts`): uma **fonte de formulário** da org da Time,
"App · cadastro" (destino MIA - SDR › Novo contato, sem segredo, sem IA na captação, sem
atualizar card), chamada **por dentro** pelo núcleo comum `lib/time/captacao-na-time.ts`. O id
da fonte vem de **`CADASTRO_FONTE_DO_CRM`**. A fonte e as etapas se criam pelo MCP
(`plataforma_garantir_fonte_de_formulario` e `plataforma_garantir_funil`), nunca no código.

- `external_id`: `mia-cadastro-<user_id>` (no envio a empresa ainda não existe).
- O mapa: `email`, `empresa` (o `org_name`), `plano` (o nome), `cupom`, `utm_source`,
  `utm_medium`, `utm_campaign`, `utm_term`, `utm_content`, `gclid`, `gbraid`, `wbraid`, `fbclid`,
  `consentimento_cookies` e `origem: "cadastro-mia"`. `nome` e `telefone` só na entrada paga (é
  onde a tela pede). `fbp` e `fbc` só com o cookie `mia_consentimento=medicao`.
- A página lê da URL os `utm_*` e os ids de clique (`lib/planos-mia/origem-do-cadastro.ts`) e o
  formulário manda num campo escondido, `mia_origem`, com chaves fechadas e teto de 500 por valor
  no `signupSchema`. Nada aparece na tela.
- A action lê os cookies `_fbp`, `_fbc` e `mia_consentimento` (do site, em `.iamia.com.br`), o
  IP e o navegador (`lib/planos-mia/lead-do-cadastro-no-signup.ts`).
- Só conta nova de verdade: sem convite e com `identities`. Conta que já existia recebe a
  resposta ofuscada (anti-enumeração) e não vira lead.
- Cadastro pelo Google não passa pelo `signUp`: o lead nasce quando a empresa nasce, sem IP,
  navegador nem cookies.

### Os momentos

| momento | quando | onde | etapa |
|---|---|---|---|
| envio | conta criada, e-mail a confirmar | `signUp.ts` › `registrarCadastroDoSignup` | Novo contato (pela fonte) |
| cadastro concluído | a empresa nasceu (e-mail confirmado ou pedido aprovado) | gatilho da 9169 › `cadastro.empresa_nasceu` › `lead-do-cadastro.handler.ts` | Cadastro concluído |
| teste começou | a empresa nasceu em `trial`, com prazo e sem pagamento pendente | o mesmo consumidor | Em teste |
| pagamento confirmado | o primeiro pagamento no Asaas | `informarPagamentoATime` no `cobranca.sinal` e na rodada da jornada | Assinante, com o valor em BRL |

- O card anda pela porta do kanban (`moveLeadHandler`), que emite o `lead.stage_changed` das
  automações e do motor de conversões. O valor vai antes, por `updateLeadHandler`
  (`value_cents`, `currency: "BRL"`). O ator é a própria fonte (`webhook_source`), como na rota de
  captação. Cada momento deixa uma nota na linha do tempo do negócio.
- **Idempotente** pelas colunas `cadastro_concluido_em`, `teste_comecou_em` e
  `pagamento_confirmado_em`: marcado, não move nem regrava. Card que já está na etapa não é
  movido.
- Etapa casada pelo **nome** no funil do lead. Etapa faltando não marca o momento: a linha
  fica com `crm_erro = sem_etapa:<nome>` e a rodada tenta de novo.
- O valor é o da cobrança paga de `mia_pagamento_inicial.pagamento_ref` (entrada paga) ou o da
  primeira cobrança paga da assinatura no Asaas (plano com teste). Sem conseguir ler o valor, o
  momento não é marcado: o lead **nunca** vai a Assinante sem valor. Renovação não conta.
- Empresa de implantação (a origem é relida na hora: o MCP grava `implantacao` depois do
  insert), isenta (sem assinatura) ou de demonstração fica fora.
- Nada aqui lança: o cadastro, a confirmação e a cobrança seguem iguais se o CRM falhar.

### A tabela `mia_cadastro_na_time` (9169)

Uma linha por conta (`user_id` único): `organization_id` e `lead_id` (o negócio na Time, nulos
enquanto não há lead), `empresa_cliente_id` (quando nasce), `ip`, `navegador` (até 512), `fbp` e
`fbc` (só com `consentimento = medicao`, o banco recusa o resto), `gclid`, `gbraid`, `wbraid`,
`consentimento`, `pagina` (sem a query), `origem` (os `utm_*`, o `fbclid`, o plano e o cupom, para
refazer o lead quando a fonte faltou no envio), `pedido_id` e `valor_cents` (o primeiro
pagamento), `crm_erro` (`sem_fonte`, `fonte_inexistente`, `recusado`, `falhou` ou
`sem_etapa:<nome>`), os três momentos, `capturado_em`, `guardar_ate` (90 dias) e `limpo_em`.
RLS ligada sem política: só o `service_role` lê e escreve.

O gatilho `trg_mia_cadastro_empresa_nasceu` fica na nossa `mia_origem_da_empresa` (nada no
upstream) e o `emit_event` dele vai num bloco que engole o erro: nunca impede a empresa de
nascer.

### A rodada e a LGPD

Na rodada horária da jornada (`lib/planos-mia/rodada.ts`, depois da do upstream, no mesmo cron
da cobrança), `rodadaDoCadastroNaTime`:

1. a limpeza: `fn_mia_cadastro_na_time_limpar` zera IP, navegador, `fbp`, `fbc`, os ids de clique
   e o `fbclid` passado o `guardar_ate`, 7 dias depois do pagamento informado (a janela da Meta)
   ou com o contato da Time anonimizado. Fica o vínculo (lead, empresa, momentos, valor). Roda
   sempre, com ou sem a fonte;
2. o nascimento perdido: as empresas do cadastro dos últimos 7 dias sem "Cadastro concluído"
   (o evento perdido e o cadastro pelo Google);
3. o pagamento perdido: até 50 linhas com lead, sem pagamento informado e dentro do prazo.

A finalidade é a medição (Meta e Google). IP e navegador ficam só nesta tabela, fora do card.

### No MCP

- `plataforma_ver_assinatura` devolve `lead_na_time`: o lead, a org da Time, os momentos, o
  valor em BRL e o erro; `configurado: false` quando `CADASTRO_FONTE_DO_CRM` falta.
- `plataforma_listar_pedidos_de_cadastro` devolve o `lead_na_time` de cada pedido e
  `cadastros_na_time`: se a variável está configurada e os últimos cadastros cujo lead falhou
  (só ids, datas e o erro).

### Para ligar (falta com o Gabriel e a configuração pelo MCP)

1. Criar a fonte "App · cadastro" na org da Time (`plataforma_garantir_fonte_de_formulario`).
2. Criar as etapas "Cadastro concluído", "Em teste" e "Assinante" no MIA - SDR, abertas e sem
   passo do agente (`plataforma_garantir_funil`, com a lista inteira). Não podem ser de ganho.
3. Colar `CADASTRO_FONTE_DO_CRM` com o id da fonte no ambiente.
4. Conferir que nenhuma automação da Time em `lead.created` desse funil manda mensagem sozinha.

### Lacunas conhecidas

- O envio do formulário chama a rota de captação na hora, como o Raio-X: o cadastro novo fica
  um pouco mais lento que o de uma conta que já existia. Se pesar, vai para depois da resposta.
- Quem fez o Raio-X e depois se cadastrou fica com dois cards (o `external_id` é outro).
- O `emit_event` recusa quando a empresa nasce pela sessão de um usuário que ainda não é
  membro dela; aí o evento se perde e a rodada cura em até uma hora.

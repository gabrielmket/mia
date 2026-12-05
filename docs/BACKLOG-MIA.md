# MIA — o que falta

Atualizado em 18/09/2026. Ordenado por bloco; dentro de cada bloco, por valor.

> Esta lista é viva. Item concluído sai daqui e vira linha no histórico do git.

---

## Fechado e no ar (`v1.21.0-mia.26`)

Fatura da OpenAI (cron provado rodando sozinho) · metas e relatório de vendas ·
reunião marcada e no-show · liberação por módulo · MIA Broadcast fases 1 e 2
(carteira, motor, margem, templates pela plataforma) · webhook multi-WABA ·
credencial do canal por service role · disparo virando mensagem na conversa ·
ver destinatários com erro por linha · QR sem piscar · chave de IA fora da vista
do cliente · seletor de tags com contagem · editar e excluir campanha · agendar
campanha · cabeçalho com imagem no template · meta do mês voltando a gravar.

**Na próxima imagem** (ainda não cortada): o **aviso no grupo** na passagem de
bastão — número da plataforma no painel administrativo, grupo escolhido pelo
nome em cada cliente, e o recado saindo dos dois motores de handoff com dedup
compartilhado. Ver o Bloco G.

---

## ~~Bloco A — Disparador~~ — FECHADO

> Os oito itens entregues. O disparador tem tags com contagem, etapa do funil,
> edição e exclusão de campanha, agendamento, custo por cliente, tela própria
> por campanha, edição e exclusão de template, e cabeçalho com imagem sem
> precisar hospedar arquivo.

### O que era

| # | o que | tamanho | por quê |
|---|---|---|---|
| ~~A1~~ | ~~**Seletor de tags** em vez de texto livre~~ | — | seletor de tags com contagem, na tela da campanha |
| ~~A2~~ | ~~**Editar campanha** completo (trocar template, remontar lista)~~ | — | trocar template, renomear e remontar a lista |
| ~~A3~~ | ~~**Agendar campanha**~~ | — | agendar campanha pela tela — o worker já sabia, faltava quem criasse |
| ~~A4~~ | ~~**Gravar o custo que vem no webhook** e mostrar a quem paga~~ | — | `/admin/custo-da-meta`: categoria e cobrança por mensagem + tabela de preços nossa |
| ~~A5~~ | ~~**Tela própria por campanha**~~ | — | `/app/broadcast/[id]` com resumo clicável por estado, filtro e paginação |
| ~~A6~~ | ~~**Filtrar por tag do lead e etapa do funil**~~ | — | Funil + Etapa ao lado das tags; só negócio ABERTO, e a mesma regra vale ao editar |
| ~~A7~~ | ~~**Editar/excluir template**~~ | — | editar e excluir na tela, com o aviso de que editar aprovado volta para análise |
| ~~A8~~ | ~~**Cabeçalho com imagem/vídeo** e botões de link/telefone~~ | — | cabeçalho com imagem, e o arquivo sobe direto sem precisar de hospedagem pública |

---

## Bloco B — Defeitos que queimam conversa de cliente

| # | o que | tamanho | por quê |
|---|---|---|---|
| ~~B1~~ | ~~**A despedida de 6 segundos**~~ | — | **corrigido**, e o diagnóstico que estava aqui era FALSO. Não era "olha a conversa errada": a detecção sempre foi por CONTATO. A resposta do lead FOI vista, acordou a espera e empurrou a régua para o passo seguinte — que era a despedida. `cancel_on_reply` passou a valer também para a espera ativa (`lib/followup/reactivity.ts`) |
| ~~B1-a~~ | ~~**Decidir o PADRÃO da régua**~~ | — | decidido na `.46` pela opção **2 (encerrar)**, e só para régua NOVA (migration 0270 troca o default da coluna). Nenhuma régua existente foi tocada: mudar o comportamento de uma régua viva daria o sintoma dias depois, num lead que deixou de receber o follow-up que recebia. Para as antigas, a chave está em **IA › Follow-ups › Gatilho › "Cancelar se o lead responder"** — e a tela agora explica os DOIS lados dela, que é o que faltava para a escolha ser informada. A opção 3 (porta própria) segue aberta: pede nó de saída no editor, é desenho, não default. |

### B1-a, em português

Um lead está numa régua de follow-up, parado num nó de espera. **Ele responde.**
O que a régua deve fazer, por padrão, para quem não configurou nada?

1. **Seguir em frente** (hoje) — a resposta acorda a espera e o motor vai para o
   próximo passo. Se o próximo passo for a despedida, ele se despede de alguém
   que acabou de falar com a gente.
2. **Encerrar a régua** — respondeu, então a régua cumpriu o papel e sai de cena;
   a conversa segue com o agente ou com uma pessoa.
3. **Sair por uma porta própria** — o autor da régua desenha o que acontece
   quando alguém responde, e a régua só segue por ali.

A 2 é o que quase todo mundo espera ao ler "follow-up". A 3 é a mais correta e a
mais trabalhosa. A 1 é a que está no ar.

---

## Bloco B2 — Pacing e alertas (auditoria de 18/09)

Detalhe e evidências em `docs/audits/2026-09-18-pacing-janela-adiada-e-alertas-fantasma.md`.

| # | o que | tamanho | por quê |
|---|---|---|---|
| ~~B2-1~~ | ~~**Alargar a janela reprograma turno adiado**~~ | — | feito: `job_queue.motivo` em coluna própria (não string livre), `rescheduleJob` grava sempre, e o `PUT /api/v1/ai/pacing` chama `reprogramarTurnosAdiadosPelaJanela` quando um campo de JANELA muda — só janela, porque cap diário e horário do agente dependem de outra condição e voltariam cedo demais |
| ~~B2-2~~ | ~~**Gatilho de `updated_at` em `channel_knobs`**~~ | — | feito (migration 0260): gatilho, não conserto do upsert — pega SQL direto e rota futura também |
| B2-3 | ~~Resolver `conhecimento_nao_indexado`~~ + ~~varredura dos `kind`~~ | — | feito em 18/09 — resultado abaixo |

### ~~O resultado da varredura (18/09): 19 de 26 alertas não têm quem os feche~~ — RESOLVIDO

> Fechado por `lib/inbox-do-agente/como-cada-aviso-fecha.ts` + o cron
> `varredura-de-avisos`: todo `kind` agora é OBRIGADO pelo compilador a
> declarar como deixa de valer (condição, idade ou decisão humana), e o vigia
> aplica. Os que só uma pessoa fecha estão declarados como tal, com o motivo —
> isso não é dívida, é a resposta certa escrita.

#### O diagnóstico original

Auditados todos os `kind` de `agent_inbox_items`. **Só 7 são resolvidos por
algum caminho automático.** Os outros 19 ficam abertos até alguém fechar à mão —
e a maioria tem condição que se desfaz sozinha, então o aviso passa a mentir.

**Consertados em 18/09** (a condição se desfaz e agora o aviso morre junto):

- `handoff` — fecha ao devolver o atendimento à IA. ⚠️ Era o mais grave de
  todos: a chave de dedup de quem ABRE exige que não haja item aberto para
  aquele contato, então o aviso velho **calava o handoff novo e real**.
- `snooze_expired` — fecha quando o lead responde, ainda que atrasado.
- `conhecimento_nao_indexado` — fechado no ramo de sucesso da indexação.

**Ainda abertos, por gravidade:**

| gravidade | kinds |
|---|---|
| **alta** | `midia_nao_lida`, `channel_template_review`, `channel_number_alert` (fecha só em parte), `promise_unfulfilled`, `job_dead`, `next_action_ambiguous`, `reactivation_expired`, `capabilities_missing` |
| **média** | `voice_call_missed`, `event_dead`, `followup_dead`, `promotion_review`, `risk_backlog_seeded` |
| **baixa** | `message_send_stuck`, `contact_proposal_expired`, `judge_unaligned` |

Dois casos merecem nota própria:

- **`job_dead`** — o cabeçalho de `queue.ts` registra um incidente real desta
  VPS: 49 jobs mortos numa rajada de segundos por limite de taxa da OpenAI. O
  limite cede em minutos; os 49 avisos críticos ficam para sempre. E `dead` é
  terminal — nada ressuscita o job, então nem existe a ação que fecharia o item.
  Precisa de decisão: agrupar por causa, expirar sozinho, ou virar outra coisa.
- **`event_dead`** — o oposto do órfão: declarado no CHECK, com rótulo de tela
  e orientação ao operador, e **ninguém o emite**. O dead-letter real
  (`drain.ts`) só faz `log.error`. Um evento que morre em definitivo não deixa
  uma linha na Central. A tela promete um aviso que nunca chega.

## Bloco C — Empresa (o CRM virar B2B de verdade)

| # | o que | tamanho |
|---|---|---|
| C1 | ~~Entidade **empresa** + vínculo do contato~~ · **falta cargo e setor** | pequeno (o que sobrou) |
| ~~C2~~ | ~~**Modo B2B/B2C por organização**~~ | — | feito na `.44`. Em **Configurações › Organização › Para quem esta empresa vende**. Em B2C somem: a aba Empresas do menu e do hub, os campos empresa/cargo/setor do cadastro de contato, o campo empresa do negócio novo, e a capacidade `crm_registrar_empresa_do_contato` deixa de ser OFERECIDA ao agente. Não revoga o que já está ligado nem apaga dado — esconde a porta, não tranca. Padrão `b2b`: é o que não tira nada de ninguém, então cada cliente B2C precisa ser marcado. |
| ~~C3~~ | ~~Adaptar **cartão do funil** e **painel do atendimento**~~ | — | a empresa aparece no card (sem reservar linha para quem não a usa) e no painel do inbox, com o cargo ao lado |
| ~~C4~~ | ~~**Fusão de empresas duplicadas**~~ | — | `fn_mesclar_empresas` (0263): FKs de `pg_constraint`, vencedora herda só o que não tem, tags somam, perdedora vira lápide |
| ~~C5~~ | ~~**A Rafa perguntar o nome da empresa**~~ | — | capacidade `crm_registrar_empresa_do_contato`: a IA anota, casando grafias para não criar a quinta ficha do mesmo cliente |
| ~~C6~~ | ~~**Campos adicionais** em EMPRESA e em LEAD~~ | — | as definições saem do mesmo registro do contato e do lead (`crm_pipelines.settings.fields`) |

Sobre o C6, pedido do Gabriel em 18/09: o cadastro precisa de campo livre além
do núcleo. É o terceiro nível do desenho — **núcleo** (o que o sistema usa),
**derivado** (o que ele calcula) e **livre** (o que cada cliente precisa).
O que a clínica precisa não é o que a imobiliária precisa, e adivinhar isso no
schema é como se acumula campo morto.

Regra que segura o desenho: **a conversa é sempre com uma PESSOA**. WhatsApp é
número de telefone; empresa é vínculo do contato, nunca substituto. Isso mantém
inbox, janela de 24h e agente intocados.

---

## Bloco D — Canais

| # | o que | tamanho | estado |
|---|---|---|---|
| D1 | **Ligar chamada de voz** (WaCalls) | pequeno | já construído; falta o contêiner no compose do EasyPanel, dois segredos e ativar por organização |
| D2 | **Disparador fase 3** — cadastro embutido | — | bloqueado: depende de virar Tech Provider da Meta |
| D3 | **Instagram Direct** | — | bloqueado na Meta |

---

## Bloco E — Plataforma e operação

| # | o que | tamanho | por quê |
|---|---|---|---|
| ~~E1~~ | ~~**Aba "Uso"** do admin~~ | — | já existia: `/admin/usage` traz `ai_cost_cents` por tenant, com exportação. Com `/admin/custo-da-meta` ao lado, o custo dos DOIS lados (IA e mensagem) está na tela |
| ~~E2~~ | ~~**Tela de modelo padrão da plataforma**~~ | — | `/admin/modelo-de-ia`: vale para todo cliente novo, e a aba Operação deixou de ser a porta dos fundos |
| ~~E3~~ | ~~**Aba "Equipe"** do admin~~ | — | construída: quem tem acesso ao cliente, com papel, situação do convite e último acesso. `convidado` e `nunca entrou` com destaque próprio — são as duas respostas de "ninguém está vendo as conversas" |
| E4 | **Ligar agregação de logs** na VPS | pequeno | **do Gabriel, e não meu — conferido em 19/09.** O MCP do EasyPanel tem `updateLogsSettings`, e o estado hoje é desligado (`getLogsSettings` devolve nulo, `getLogsStats` dá uso zero). Não liguei: isso instala Loki e Promtail **no servidor inteiro**, fora da fronteira `clientes/deskcomm`, numa VPS com CPU saturada rodando produção de outros clientes (n8n, Supabase, calcom). Custa CPU e disco de todo mundo — é decisão dele. Enquanto estiver desligado, log de contêiner efêmero não existe: foi o que me impediu de ler o bootstrap depois do deploy, e o que motivou o carimbo do schema (0268/0269) como substituto parcial. |
| E5 | ~~Desligar o workflow `release`~~ | — | feito em 18/09 |
| ~~E7~~ | ~~**A página legal nomeia o CLIENTE como controlador**~~ | — | feito na `.42` (migration 0267). `platform_branding` ganhou razão social, CNPJ, encarregado e política do OPERADOR da instalação, e `operador_razao_social` é o interruptor: nula segue self-host (sai da sessão, como sempre), preenchida vale para todo leitor — com sessão ou sem. Interruptor implícito e não uma coluna `modo`, porque um modo explícito pode ficar em 'gerenciado' com a razão social vazia e aí a página diria "o controlador é " e pararia. Preenche-se em **Admin › Marca › Responsável legal desta instalação**. Leitura que FALHA cai no documento genérico e não na sessão: voltar a nomear o cliente em silêncio é exatamente o defeito. |
| E6 | **MCP de administração da plataforma** | médio | **no ar** (migration 0271). `/api/mcp/plataforma`, token `dskp_` em tabela própria, tela em **Admin › Tokens de plataforma**. LER é livre: `listar_clientes`, `ver_cliente`, `listar_modulos`, `ver_saude` (o estado do schema com a amostra do erro, canais fora do ar e crédito de IA). ESCREVER é nomeado: `criar_cliente`, `liberar_modulo`, `lancar_credito`, `definir_preco`. Token sem nenhuma marcada só lê; não existe curinga, e há teste reprovando `*`, `all`, `admin`, `full` e `tudo`. **O que NÃO entrou, e o motivo:** `convidar_pessoa` entrega dado de terceiro e é a mais difícil de desfazer — quer o fluxo de convite atravessado com o cuidado que a tela já tem. `criar_template` e `conectar_canal` **não são operações de plataforma**: a primeira é de TENANT (usa as credenciais Meta daquele cliente) e a segunda termina num QR que só um humano lê numa tela autenticada. Embrulhar as duas aqui criaria um segundo jeito de fazer a mesma coisa, que diverge no primeiro conserto — é o risco que o docstring de `ferramentas.ts` descreve. **Atualização (MCP de implantação):** o convite e o modelo oficial entraram, cada um pelas MESMAS funções da tela e com operação própria (`convidar_equipe`, `colocar_no_ar`); o modelo usa a conta oficial do próprio cliente e é recusado quando ele não tem uma. Conectar o número segue sendo de uma pessoa. O MCP também passou a MONTAR o cliente (funil, catálogo, agente, follow-up, agenda): ver [`docs/fork/mcp-de-implantacao.md`](fork/mcp-de-implantacao.md). |
| ~~E8~~ | ~~**Testes que falham por CARGA, não por defeito**~~ | — | fechado na `.53`, em três passos e com duas correções de rumo minhas. (1) Um era defeito claro: `drain-loop` dava 60s ao processo filho e o vitest o matava aos 15. (2) Declarei tempo por arquivo nos quatro seguintes — e **ficou pela metade**: só `testTimeout`, quando o custo mora no `beforeEach`, e `hookTimeout` tem orçamento próprio. (3) Medido que eram **sete** arquivos em seis rodadas, todos passando isolados, a causa era estrutural e não excepcional: `hookTimeout` nunca tinha sido declarado (ficou no padrão de 10s, MENOR que o dos testes) e a suíte passou de 842 arquivos, indo de ~390s para 774-813s sob disputa. Os dois tetos agora são 30s no `vitest.config.ts`, com a medição escrita. Travamento continua reprovando — só 15s depois. |

Sobre o E6, pedido do Gabriel em 18/09. O que já se sabe do desenho:

- O MCP atual é **por organização** (o token carrega um `organizationId` e um
  papel) e o catálogo só tem operações de dentro de um cliente. Administração
  não existe nele — é **servidor novo**, não extensão.
- As rotas de administração **já existem e já exigem admin de plataforma**
  (`/api/v1/admin/tenants`, `/admin/carteira`, módulos). O MCP é camada fina
  por cima; a permissão não precisa ser reinventada.
- ⚠️ "Acesso total" é o que cria o estrago: o token de hoje erra dentro de um
  cliente, um de plataforma erra em todos — e mora num arquivo de configuração
  que qualquer sessão carrega. Escopar pelo que se repete ao implantar (criar
  organização, liberar módulo, conectar canal, definir preço, lançar crédito,
  criar template) resolve o mesmo problema sem o raio.
- Leitura livre, escrita nomeada e auditada com o token como autor.
- **Ordem:** rende mais DEPOIS do bloco C (empresa e campos adicionais) — aí dá
  para implantar um cliente inteiro por conversa, cadastro incluído.

---

## Fora do meu alcance — do Gabriel

- **Revisar o preço ao cliente** (R$ 0,12 nos testes) agora que se sabe que o
  custo da Meta é do cliente, não nosso
- **Virar Tech Provider** da Meta — destrava D2 e D3
- **Conferir a fatura da Meta** depois dos testes, para saber o valor unitário real

---

## Entregue entre a .29 e a .32

| o quê | onde |
|---|---|
| Modelo de IA escolhido pela plataforma (e a aba Operação deixou de ser a porta dos fundos) | `/admin/modelo-de-ia` |
| Cadastro incorporado da Meta, ao lado da conexão manual | `/admin/cadastro-incorporado` + Conexões |
| Report interno no grupo: crédito acabando, número caído, resumo diário | `/admin/numero-de-avisos` |
| Parear o número de avisos na própria tela, com QR | `/admin/numero-de-avisos` |
| Empresas: o cliente que é organização, com contatos e negócios | `/app/empresas` |
| Trabalho parado: fila morta agrupada pela causa, com volta | `/admin/fila-morta` |
| Arquivo na campanha sem hospedagem pública (+ nome no PDF) | tela da campanha |
| Custo das mensagens da Meta por cliente | `/admin/custo-da-meta` |
| Todo aviso da Central declara como fecha, e um vigia aplica | Central |
| Segmentar campanha pela etapa do funil | tela da campanha |

---

## Bloco G — Aviso no grupo (entregue; o que sobra é operação)

> **MIA-487 (12/2026):** a passagem de bastão **não avisa mais o grupo**. O aviso de caso é o do upstream
> (`lib/escalacao/`), e o nosso ficou sendo só o "Aviso no grupo", a ação `notify_group`, com o número da
> própria empresa. O número da plataforma ficou para o report interno e o aviso da queda. O texto abaixo é o
> histórico. Ver [`docs/fork/aviso-no-grupo.md`](fork/aviso-no-grupo.md).

O time comercial do cliente não vive na tela do CRM: ele trabalha num grupo de
WhatsApp. A passagem de bastão já registrava (Central, fila, timeline) e não
**chamava** ninguém. Agora chama.

**Como ficou.** O número é da PLATAFORMA — um só, marcado em
`/admin/numero-de-avisos`, e é lá também que se escolhe, **pelo nome**, o grupo
de cada empresa (guardado em `organizations.settings.grupo_de_avisos`). O recado
sai colado ao item de Central do handoff, e só quando ele é recém-aberto: os
dois motores (`performHumanHandoff` e `triggerHandoff`) deduplicam um contra o
outro, então uma conversa escalada duas vezes rende um recado, não dois.

⚠️ **Ponto único de falha assumido.** Se esse número cair, NENHUM cliente recebe
aviso. A contrapartida já está de pé: ele é uma sessão como as outras, entra no
vigia de `channel-health` e a tela do admin mostra a saúde dele em destaque.

| # | o que falta | tamanho | por quê |
|---|---|---|---|
| ~~G1~~ | ~~**Conectar o número pela própria tela do admin** (QR ali dentro)~~ | — | **já estava fechado** e a linha é que estava velha (a terceira do bloco G, junto com G2 e G4 — vale reler o bloco inteiro antes de abrir item daqui). `/admin/numero-de-avisos` tem o botão "Conectar e mostrar o QR" e renderiza o código na própria tela, atualizando a cada 3s porque ele expira em segundos. Está inclusive listado na tabela de entregues logo acima. |
| ~~G2~~ | ~~**Aviso quando o número de avisos cai** chegando a quem OPERA~~ | — | **já estava fechado** e a linha é que estava velha: o report da plataforma (cron `report-da-plataforma`) avisa o grupo INTERNO quando qualquer número cai, e tem texto próprio, mais alto, quando o que caiu é o número de avisos ("Enquanto ele estiver fora, NENHUM cliente recebe aviso de lead qualificado no grupo"). Quem opera é exatamente quem lê aquele grupo. |
| G3 | **Grupo por agente**, e não só por empresa | médio | cliente com dois times (venda e suporte) quer bastão em grupos diferentes — só aparece quando acontecer |
| ~~G4~~ | ~~**Tirar o número de avisos do seletor de atendimento**~~ | — | feito na `.51`. `listSelectableChannels` é a fonte única dos seletores de "Número conectado" e passou a filtrá-lo. Ele **continua** em Conexões da organização que o conectou — é por ali que se lê o QR e se reconecta. O filtro FALHA ABERTA de propósito: `e_numero_de_avisos` veio de migration, e num banco sem ela um `.neq()` derrubaria a consulta e o editor de agente pararia de abrir. Tolera-se o que, dando errado, devolve a lista de ANTES do filtro — nunca o que a esvazia. |

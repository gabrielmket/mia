# MCP de implantação · o agente implanta um cliente sem ninguém clicar na tela

O MCP de **plataforma** (`/api/mcp/plataforma`) já criava o cliente, liberava
módulo e lançava crédito. Agora ele também **monta o cliente por dentro**: dados
da empresa, funil, catálogo, etiquetas, memória, conhecimento, follow-up, agente
de IA, roteador de intenção, automações (com os planos de tarefa), agenda, equipe,
mensagens prontas, as regras de conversão para a Meta e o Google, a fonte de
formulário, os ajustes de cada número de WhatsApp e a coluna do cliente no banco
externo. Uma sessão do Claude Code
com um token de plataforma faz a implantação inteira conversando, e para só onde
o produto exige uma pessoa (ler o QR Code do WhatsApp, por exemplo).

Três regras valem para todas as ferramentas:

- **Ler é livre, escrever é nomeado.** Um token sem operação marcada lê tudo e
  não escreve nada. Cada escrita exige uma operação, marcada na tela de tokens,
  com o tamanho do estrago escrito ao lado.
- **Cada escrita passa pelo caminho da tela.** A ferramenta valida com o mesmo
  esquema, grava as mesmas colunas e deixa a mesma auditoria da tela
  correspondente. O que a tela recusa, a ferramenta recusa.
- **Pode chamar de novo.** Toda ferramenta de escrita acha o que já existe pela
  chave natural (nome do funil, código do produto, nome do agente) e responde
  `criou`, `atualizou` ou `ja_estava`. Nada é apagado por não ter sido citado,
  salvo quando um parâmetro pede isso com todas as letras.

O ator de cada escrita é **quem criou o token**. A auditoria guarda a pessoa, o
token, a ferramenta e os argumentos (`plataforma.mcp_executado`) e, desde a M5, a
contagem dos desfechos que a ferramenta respondeu (`resultado.desfechos`), para
separar a chamada que mudou da que achou tudo como estava.

O id do token de plataforma vai sempre na `metadata` (`token_id` na linha
`plataforma.mcp_executado`, `token_de_plataforma_id` nas linhas de domínio dos planos e
da cobrança, desde a MIA-256), nunca em `actor_api_token_id`: essa coluna é chave
estrangeira para o token de CLIENTE (`api_tokens`), e o id de um token de plataforma
nela derruba o insert da auditoria em silêncio. A cerca está em
`tests/unit/planos-mia-rastro-e-campo-ausente.test.ts`. Cada chamada grava também
`last_used_at` e `last_used_ip` do token (o IP é rastro para reconhecer padrão, nunca
decide nada).

---

## 1. Como ligar: o token e o `.mcp.json`

### 1.1 Criar o token

1. Entre como admin de plataforma e abra **Admin › Tokens de plataforma**
   (`/admin/tokens-de-plataforma`).
2. Em **Emitir um token**, dê um nome, a validade em dias e o motivo.
3. Em **O que este token pode ESCREVER**, marque as operações. Para implantar um
   cliente de ponta a ponta:

   | operação | o que libera | quando marcar |
   |---|---|---|
   | `criar_cliente` | criar a organização | se o agente também cria o cliente |
   | `liberar_modulo` | ligar módulo vendido | se o cliente contratou algum módulo |
   | `implantar_configuracao` | montar tudo, inclusive os **rascunhos** de agente, follow-up e automação, os planos de tarefa, a fonte de formulário, os ajustes de um número (dias da prospecção, guardar o histórico, pausa agendada) e a coluna do cliente no banco externo | sempre |
   | `colocar_no_ar` | publicar e pausar agente, publicar follow-up, ligar automação, ligar lembrete, ligar o roteador de intenção, submeter modelo à Meta, ligar regra de conversão e a volta dos leads de formulário | quando o agente também publica |
   | `convidar_equipe` | mandar convite por e-mail com o papel escolhido e, desde a MIA-605, ajustar a equipe: trocar papel, devolver acesso, cancelar convite e revogar acesso (os dois últimos com confirmação na chamada) | quando o agente também convida ou conserta a equipe |

   As três últimas são separadas pelo tamanho do estrago. Um token só com
   `implantar_configuracao` monta o cliente inteiro e não faz o sistema mandar
   uma mensagem sequer para o cliente final. É o token certo para deixar a
   implantação pronta e uma pessoa conferir antes de pôr no ar.
4. Clique em **Emitir token**. O token (`dskp_...`) aparece **uma vez**. Copie.

### 1.2 Guardar o token fora do repositório

O token vai numa variável de ambiente do sistema, nunca escrito em arquivo.

```powershell
# Windows (PowerShell), vale para os próximos terminais
[Environment]::SetEnvironmentVariable("MIA_PLATAFORMA_TOKEN", "dskp_...", "User")
```

```bash
# macOS e Linux: no arquivo de perfil do shell (~/.zshrc, ~/.bashrc)
export MIA_PLATAFORMA_TOKEN="dskp_..."
```

### 1.3 O `.mcp.json`

Na pasta do projeto em que o Claude Code vai rodar:

```json
{
  "mcpServers": {
    "mia-plataforma": {
      "type": "http",
      "url": "https://<endereço do sistema>/api/mcp/plataforma",
      "headers": {
        "Authorization": "Bearer ${MIA_PLATAFORMA_TOKEN}"
      }
    }
  }
}
```

O arquivo guarda só o **nome** da variável. Abra o Claude Code num terminal novo
(para a variável existir) e confira com `/mcp`: o servidor `mia-plataforma`
aparece com as ferramentas `plataforma_...`.

Token de cliente (`dsk_...`) não entra aqui, e token de plataforma não entra no
MCP de cliente (`/api/mcp`): os prefixos são diferentes e a recusa diz a porta
certa.

---

## 2. O roteiro de implantação

A ordem importa porque uma coisa referencia a outra: o agente aponta para o
funil, para os materiais e para os follow-ups, então eles vêm antes.

O agente começa e termina por `plataforma_ver_implantacao`: o checklist diz o
que já está pronto, o que falta (com a ferramenta que resolve) e o que só uma
pessoa faz (com a tela e o caminho).

| passo | o que acontece | ferramenta | quem |
|---|---|---|---|
| 1 | Criar a organização | `plataforma_criar_cliente` | agente |
| 2 | Liberar os módulos contratados | `plataforma_listar_modulos`, `plataforma_liberar_modulo` | agente |
| 3 | Ver o ponto de partida | `plataforma_ver_implantacao` | agente |
| 4 | Dados da empresa (nome, CNPJ, fuso, modo de venda, a meta do mês e, desde a MIA-442, as metas por vendedor) e distribuição do atendimento | `plataforma_configurar_empresa`, `plataforma_configurar_atendimento` | agente |
| 5 | Funil, etapas, campos, motivos e o vocabulário do segmento (inclusive o nome do compromisso da agenda) | `plataforma_garantir_funil` | agente |
| 6 | Catálogo, em lote; e, desde a MIA-536, os serviços (consulta, projeto com prazo e sinal, plano recorrente) com as variações, quando o módulo `catalogo_servicos` está instalado | `plataforma_garantir_produtos`, `plataforma_garantir_servicos` | agente |
| 7 | Etiquetas | `plataforma_garantir_etiquetas` | agente |
| 8 | Memória: as regras da casa e as anotações | `plataforma_gravar_memoria` | agente |
| 9 | Conhecimento por texto (perguntas e respostas, documento; desde a MIA-536, trocar o texto de um documento colado) e, quando um material ficou com erro, reindexar | `plataforma_garantir_conhecimento`, `plataforma_reindexar_conhecimento` | agente |
| 10 | Instalar os follow-ups (rascunho), de um modelo ou copiados de outra empresa | `plataforma_listar_modelos`, `plataforma_garantir_followup`, `plataforma_copiar_followup` | agente |
| 11 | Criar o agente de IA (rascunho), com o funil, os materiais, os follow-ups e, desde a .85, o horário de atendimento da IA (as faixas em que ela fica ativa) | `plataforma_garantir_agente` | agente |
| 11a | Desde a MIA-602, como a IA responde na empresa inteira: o teto de respostas por conversa, os ajustes de estilo e a voz das respostas em áudio (o voice_id que o cliente escolheu ouvindo as prévias na tela); e a skill do catálogo da plataforma que vai ganhar etiquetas, instalada antes de `skills_por_etiqueta` | `plataforma_configurar_respostas_da_ia`, `plataforma_instalar_skill` | agente |
| 12 | Automações (nascem desligadas), tipos de agendamento, jornada e respostas prontas | `plataforma_garantir_automacao`, `plataforma_garantir_tipos_de_agendamento`, `plataforma_definir_jornada`, `plataforma_garantir_respostas_prontas` | agente |
| 12a | Planos de tarefa (antes da automação que os aplica) e a fonte de formulário do site (antes da automação que reage a ela) | `plataforma_garantir_planos_de_tarefa`, `plataforma_garantir_fonte_de_formulario` | agente |
| 13 | **Conectar o número de WhatsApp** | tela **Conexões** (`/app/connections`) | **pessoa do cliente** |
| 13a | Depois do número: os dias da prospecção, por QR Code guardar o histórico, desde a .83 quem recebe as conversas dele (a distribuição do número: responsáveis, modo próprio e atendente padrão; a equipe já tem de ter aceitado o convite) e, desde a .85, a janela de RESPOSTA do número quando o horário da IA cai fora dela (`plataforma_ver_agentes` avisa) e, da 1.119, o funil de entrada do número quando ele não deve cair no funil padrão | `plataforma_configurar_canal` | agente |
| 14 | Conferir o rascunho com o cliente antes de pôr no ar e, desde a MIA-602, testá-lo com perguntas reais do cliente (gasta IA, não envia nada) | `plataforma_ver_agentes`, `plataforma_ver_followup`, `plataforma_testar_agente` | agente e pessoa |
| 15 | Publicar os follow-ups e o agente | `plataforma_publicar_followup`, `plataforma_publicar_agente` | agente |
| 15a | Só com dois ou mais agentes no MESMO número: montar o roteador de intenção (uma intenção por agente, e o funil de destino de cada uma) e ligá-lo | `plataforma_garantir_roteador`, `plataforma_ligar_roteador` | agente |
| 16 | Ligar as automações e os lembretes | `plataforma_ligar_automacao`, `plataforma_ligar_lembrete` | agente |
| 16a | Conversões (opcional, para quem anuncia): montar as regras por etapa, e ligar depois de a pessoa conectar a conta de anúncios | `plataforma_ver_conversoes`, `plataforma_garantir_conversoes_da_meta`, `plataforma_garantir_conversoes_do_google`, `plataforma_ligar_conversoes`, `plataforma_ligar_leads_de_formulario_da_meta`; na empresa dona da fonte do cadastro, também `plataforma_garantir_conversoes_do_site` e `plataforma_testar_conversoes_do_site` (MIA-169) | agente (a conexão é com a pessoa do cliente; a credencial do site é variável do servidor) |
| 17 | Convidar a equipe (o link curto de cada convite volta na resposta, para mandar por WhatsApp) | `plataforma_convidar_pessoas` | agente |
| 17a | Depois que a equipe aceitou o convite: os setores de atendimento e quem é de cada um (módulo opcional `setores`; MIA-535) | `plataforma_garantir_setores` | agente |
| 18 | Conferir o checklist: `pode_atender` e a lista do que ficou com uma pessoa | `plataforma_ver_implantacao` | agente |
| 18a | Os relatórios e o painel do segmento (montador de relatórios), os números do primeiro dia, e o link para o dono preparado (mandado só quando o cliente pedir) | `plataforma_garantir_relatorios`, `plataforma_ver_relatorios`, `plataforma_ver_paineis`, `plataforma_garantir_link_do_dono` | agente (quem manda o link é uma pessoa) |
| 18b | E-mail marketing (opcional, módulo `email_marketing`): liberar o módulo e o preço por e-mail, cadastrar o domínio (os seis registros vão a quem cuida do DNS do cliente), remetente e rodapé, a supressão e os aceites da ferramenta anterior, os segmentos e os modelos, e uma campanha em RASCUNHO com o teste para a equipe. **O envio é da pessoa da empresa, pela tela** | `plataforma_liberar_modulo`, `plataforma_definir_preco`, `plataforma_verificar_dominio_de_email`, `plataforma_configurar_email_marketing`, `plataforma_importar_supressao`, `plataforma_garantir_textos_de_consentimento`, `plataforma_importar_consentimentos`, `plataforma_garantir_segmentos`, `plataforma_garantir_modelos_de_email`, `plataforma_criar_campanha_de_email`, `plataforma_ver_email_marketing` | agente (o DNS e o envio são de pessoas) |

### O que a pessoa faz no meio

- **Passo 13, sempre.** Sem número conectado nenhum agente é publicado. O QR
  Code é lido no celular do cliente, e o número oficial pede o login dele na
  Meta. A recusa de `plataforma_publicar_agente` diz isso com o caminho da tela.
  Até aqui o agente implantador faz tudo sozinho: o rascunho do agente de IA
  nasce sem número.
- **Passo 14, recomendado.** Publicar é o momento em que o sistema passa a falar
  com os clientes do cliente. Vale ler o prompt e os textos do follow-up com
  alguém antes.
- **Depois do passo 17**, cada convidado aceita o convite pelo e-mail.
- **O resto é opcional** e aparece em `so_pela_tela` no checklist: conectar a
  agenda do Google ou do Outlook, o token de conversões e o ID da Página da Meta,
  a verificação em duas etapas da equipe. A seção 4 lista tudo.

### O funil que já vem pronto

Toda organização nasce com um funil de e-commerce chamado **Pedidos** (Carrinho
abandonado, Aguardando pagamento...). Ele é o funil padrão e não pode ser
apagado. Para a primeira implantação, chame `plataforma_garantir_funil` com
`adotar_funil_padrao: true`: o funil padrão ganha o nome e as etapas do cliente
e continua sendo o padrão. Só funciona enquanto o funil não tem negócio. Sem o
parâmetro, a ferramenta cria um segundo funil e deixa o **Pedidos** onde está.

### Quantos agentes de IA, e quem responde

Uma organização pode ter **vários agentes**. O único limite é o nome, que não se
repete (nem com o de um agente arquivado). Quem responde a uma mensagem é
decidido assim, nesta ordem:

1. A conversa que já tem um agente continua com ele.
2. Senão, vale o agente **publicado no número** em que a mensagem chegou. Com
   mais de um publicado no mesmo número, vence o de maior `prioridade` e, no
   empate, o mais antigo.
3. Para dividir o atendimento entre dois agentes do mesmo número por assunto,
   existe o **roteador de intenção** (IA › Roteadores, `/app/ai/routers`). Desde
   a .73 ele tem ferramenta: `plataforma_garantir_roteador` monta (nome, número,
   agente reserva e as intenções, cada uma com o agente e, se quiser, o funil de
   destino do negócio) e `plataforma_ligar_roteador` liga.

O desenho simples é **um agente por número**, e aí não se cria roteador. A IA do
agente e a do classificador do roteador (provedor, modelo e chave) são da
plataforma: a ferramenta não recebe nem devolve chave.

### O roteador nasce desligado

Na tela o roteador nasce ativo. Pela ferramenta, não: roteador ativo decide quem
responde a cada mensagem do número e, com destino de funil, **move o negócio do
cliente** (o card vai para o funil de destino e o de origem é encerrado como
transferência, que não conta como perda). Isso é pôr no ar. Por isso montar
grava o roteador desligado (`implantar_configuracao`) e ligar é outra ferramenta,
com `colocar_no_ar`. O roteador não tem rascunho: ligado, ele não é editado pela
ferramenta (desliga, ajusta, religa), como as automações.

---

## 3. Todas as ferramentas

São **158** ferramentas no servidor em 05/12/2026 (o número que vale é o tamanho de `NOMES`, veja "Como acrescentar uma ferramenta", abaixo). A MIA-424 somou as três da tabela de valores de negociação (veja "A tabela de valores de negociação (MIA-424)", nesta seção). A MIA-609 somou a das versões do texto de consentimento do e-mail marketing (veja "A catraca do e-mail marketing (MIA-609)", nesta seção). A MIA-607 somou as duas da agenda da empresa: os endereços e os dias fora da rotina (veja "A agenda da empresa: prazos, endereços e dias fora da rotina (MIA-607)", nesta seção). Antes disso (a .105 somou a de ler o raio-X de novo, a .107 a dos preços do raio-X, a .108 as três da trava de robô, a .109 as duas do produto no negócio, a MIA-18 a da lista de espera da agenda, a MIA-44 a do consumo de IA, [`consumo-de-ia.md`](consumo-de-ia.md), a MIA-67 as três da 1.117: contar os negócios e ver e revogar as conexões do MCP da empresa, a MIA-79 as duas da 1.118: o módulo opcional por empresa e a tela inicial, a MIA-99 as duas do preço que a Meta cobra por mensagem, a MIA-103 as duas leituras da Análise do funil e das conversas do mês, e a MIA-169 as duas das conversões do site: garantir as regras e testar com a Ana Exemplo, [`conversoes-da-meta.md`](conversoes-da-meta.md#conversões-do-site), a MIA-28 as três da coexistência do WhatsApp, a MIA-136 o ranking do consumo de IA da plataforma, [`consumo-de-ia.md`](consumo-de-ia.md), seção 10, e a MIA-218 a da IA de cada empresa, [`ia-da-plataforma.md`](ia-da-plataforma.md)): as desta página e as da migração
([`mcp-de-migracao.md`](mcp-de-migracao.md)). A .95 (o preço do e-mail por plano) não pediu
ferramenta nova, só campos: `plataforma_garantir_planos` aceita `preco_email`,
`plataforma_ver_cobranca` e `plataforma_ver_assinatura` devolvem o preço por e-mail (veja "A
cobrança da jornada de assinatura (.90)", nesta seção). A .94 juntou as duas partes do assistente que ensina e
faz. A mais nova é `plataforma_desfazer_proposta_do_assistente`, do assistente que faz com aprovação
([`assistente.md`](assistente.md), seção 12; veja "O assistente faz com aprovação (.94)", nesta
seção). As quatro de antes dela (.93) são as do "Me mostra como" e de onde os clientes travam
([`assistente.md`](assistente.md), seção 11): `plataforma_ver_trilhas`, `plataforma_configurar_trilhas`,
`plataforma_ver_onde_os_clientes_travam` e `plataforma_anotar_melhoria_do_produto` (veja "O assistente
ensina (.93)", nesta seção). Cresceram `plataforma_ver_propostas_do_assistente`,
`plataforma_decidir_proposta_do_assistente`, `plataforma_configurar_assistente`,
`plataforma_ver_assistente` e `plataforma_ver_implantacao`. As duas de antes delas (.91) são as das
propostas do assistente nos primeiros passos ([`primeiros-passos.md`](primeiros-passos.md)):
`plataforma_ver_propostas_do_assistente` e `plataforma_decidir_proposta_do_assistente`
(veja "Os primeiros passos e as propostas do assistente (.91)", nesta seção), e
`plataforma_ver_implantacao` cresceu com o rótulo do cliente. As nove de antes delas (.90) são as da cobrança da
jornada de assinatura ([`jornada-de-assinatura.md`](jornada-de-assinatura.md); veja "A cobrança
da jornada de assinatura (.90)", nesta seção). As nove de antes delas (.89) são as do disparo de
e-mail marketing ([`email-marketing.md`](email-marketing.md); veja "O disparo de e-mail
marketing (.89)", nesta seção). As cinco de antes delas (.88) são as do
assistente da MIA ([`assistente.md`](assistente.md)): `plataforma_configurar_assistente`,
`plataforma_garantir_conhecimento_do_assistente`, `plataforma_ver_assistente`,
`plataforma_ver_chamados` e `plataforma_responder_chamado` (veja "O assistente da MIA
(.88)", nesta seção). A fusão das v1.87 e v1.88 (.86) não pediu
ferramenta nova, só campos e regras novas (veja "O que chegou do upstream 1.87 e 1.88",
nesta seção). A mais nova (.84, a fusão do upstream
v1.86) é `plataforma_copiar_followup`: a exportação e a importação de fluxo da tela,
de outra empresa ou de um `.fluxo.json` (veja "O que chegou do upstream 1.86", nesta
seção). As fusões da v1.84 (.82) e da v1.85 (.83) não pediram ferramenta nova, só campos
e regras novas (veja "O que chegou do upstream 1.84" e "O que chegou do upstream 1.85").
A da .81 (a fusão do upstream v1.81 a v1.83) é `plataforma_configurar_servidor_mcp_externo`. As duas
da .80 (item 9 do mapa: o montador de relatórios) são `plataforma_garantir_relatorios` e
`plataforma_ver_relatorios`. A da .79 (empresa única,
[`empresa-unica.md`](empresa-unica.md)) é `plataforma_vincular_pessoas_a_empresas`, da
migração. As quatro do item 8 do mapa (.78: painéis prontos e link para o dono) são
`plataforma_ver_paineis`, `plataforma_ver_links_do_dono`, `plataforma_garantir_link_do_dono`
e `plataforma_revogar_link_do_dono`. As quatro da .76 são
`plataforma_garantir_planos_de_tarefa`, `plataforma_configurar_canal`,
`plataforma_garantir_fonte_de_formulario` e `plataforma_configurar_banco_externo`.

### Como acrescentar uma ferramenta (sem número para mudar)

Desde a dívida 29 (MIA-601), o total de ferramentas não está escrito em teste nenhum: é o
tamanho de `NOMES`, em `tests/unit/mcp-lista-de-ferramentas.test.ts`, um nome por linha, em
ordem alfabética. Ferramenta nova é uma linha ali, no lugar dela na ordem; o teste diz o que
falta de cada lado ("está no registro e não em NOMES" ou "está em NOMES e saiu do registro").
O teste da entrega confere só os nomes dele (`FERRAMENTA_POR_NOME.has`), sem `toHaveLength`.
Na catraca das rotas (`lib/mcp-plataforma/cobertura-das-rotas.ts`), classificar uma rota é
tirar a linha dela de `AINDA_SEM_CLASSE` e pôr a classe em `CLASSE_DA_ROTA`, sem teto para
baixar: `tests/unit/mcp-cobertura-das-rotas.test.ts` confere cada rota de `AINDA_SEM_CLASSE`
contra `CONGELADAS_NA_ORIGEM`, a lista de 04/12/2026, que nunca é editada, então rota nova
não entra lá. Com nomes diferentes, dois PRs de MCP mexem em linhas diferentes e o git junta
os dois sem conflito.

### Leitura (nenhuma operação: qualquer token de plataforma lê)

| ferramenta | o que devolve | reexecução |
|---|---|---|
| `plataforma_listar_clientes` | as organizações da instalação, com busca por nome; desde a .96, `situacao_do_pagamento: "aguardando_primeiro_pagamento"` traz só quem espera o primeiro pagamento, com a forma escolhida, a situação e desde quando | leitura |
| `plataforma_ver_cliente` | o retrato de um cliente: módulos, números, saldo e, em `configuracao`, a limpeza automática de mídia, o freio do passo "a IA decide", o bloqueio de afirmação clínica e quantos planos de tarefa existem; desde a .96, em `pagamento_inicial`, o passo "Pagamento" do início; desde a 1.118 (MIA-79), em `modulos_opcionais`, cada módulo opcional que se decide por empresa, com o estado escolhido (`herda`, `ligado`, `desligado`), se vale agora (`efetivo`) e se a instalação o tem desligado (`bloqueado_pela_instalacao`); desde a MIA-48, em `aviso_da_queda`, a chave do aviso da queda do número e os últimos avisos de queda e de volta | leitura |
| `plataforma_listar_modulos` | os módulos que se vendem separado | leitura |
| `plataforma_ver_saude` | o estado da instalação, e se a chave que cifra o CPF dos contatos está semeada (só sim ou não; o valor nunca sai). Desde a MIA-546, `incidentes_abertos`: os incidentes sem baixa de Admin › Incidentes (até 50, dos mais novos: id, empresa, tipo, gravidade, situação e quando abriu; sem o `payload`; `null` = a leitura falhou). A baixa é com `plataforma_resolver_incidente`. Desde a MIA-699, `fila_morta`: a fila morta de Admin › Fila morta, pela mesma leitura da tela (`lerFilaMorta`: `dead`, fora da demonstração), com `total`, `truncado` e até 20 grupos pela causa, dos maiores (assinatura, quantidade, tipos, ids das empresas, o mais antigo e o mais recente; sem id de job, sem o erro inteiro e sem o `payload`; `null` = a leitura falhou). Devolver à fila é na tela. E `numeros_sem_ia`: os números em que a IA não responde a ninguém (conectados, sem arquivar, em `pre_go_live` sem nenhum número nem identidade social de teste, de empresa operante e fora da demonstração; até 50, com `canal_id`, `organization_id`, `nome` e `testadores: 0`; sem a lista de testadores; `null` = a leitura falhou). O `nome` pode ser o número do canal quando ele não tem apelido, a mesma régua de `canais_fora_do_ar`. Abrir a IA do número ou cadastrar testador é na tela do canal | leitura |
| `plataforma_ver_consumo_de_ia` | o consumo de IA de um cliente num mês do calendário em Brasília ou nos últimos N dias de Brasília (`dias`, a mesma janela das telas; MIA-44 e MIA-78, [`consumo-de-ia.md`](consumo-de-ia.md)): o total, cada agente, a linha "Sistema" (chamadas sem agente) e a quebra por finalidade, cada uma com chamadas, tokens de entrada e saída, quantos vieram do cache, o custo em centavos de dólar (a régua do teto) e em reais (cotação de cada dia). Desde a MIA-99, `mensagens_cobradas`: as mensagens que a Meta cobrou no período, cada uma ao preço que valia no instante dela (o mês fechado não muda com o reajuste; [`consumo-de-ia.md`](consumo-de-ia.md), seção 9). Os mesmos números da aba Uso do cliente. Desde a MIA-136, a soma dos agentes com o Sistema, e a das finalidades, fecha com o total em R$ e em US$ (o total manda; [`consumo-de-ia.md`](consumo-de-ia.md), seção 10). Desde a MIA-309, `teto_de_ia`: o teto mensal da empresa em `ai_budgets` (o freio de emergência, diferente do teto do plano), com `teto_usd_cents` (0 = sem teto), `modo` (`off`, `avisar`, `bloquear`), `limiar_pct`, `parada_vale_desde` e `gravado: false` para quem nunca teve teto; `null` = a leitura falhou. Muda com `plataforma_definir_teto_de_ia` | leitura |
| `plataforma_ver_ranking_de_consumo_de_ia` | o consumo de IA da PLATAFORMA no mesmo período (`mes` em Brasília ou `dias`; MIA-136, [`consumo-de-ia.md`](consumo-de-ia.md), seção 10): as empresas em ordem de custo, sem as de demonstração, a visão da tela geral de uso (`/admin/usage`) no mesmo período e na mesma ordem por custo (o desempate é por chamadas de IA e nome; na tela geral, por mensagens), cada uma lida por `lerConsumoDoPeriodo` (a conta da aba Uso). Cada empresa com posição, chamadas, tokens, cache, US$, R$ e chamadas sem preço; o `total` da plataforma, com o qual a soma das empresas fecha; `limite` corta a lista, não o total | leitura |
| `plataforma_ver_ia_das_empresas` | a IA de CADA empresa da instalação (MIA-218, [`ia-da-plataforma.md`](ia-da-plataforma.md)): se segue a IA da plataforma (`origem: "plataforma"`, o par de Admin › Modelo de IA) ou tem escolha própria (`"propria"`), o par em vigor (`provedor`, `provedor_nome`, `modelo`) e de onde sai a chave: `propria` (cadastrada e validada), `instalacao` (a da plataforma) ou `null` (nenhuma: a empresa não responde com IA). `contagem` traz quantas OPERANTES seguem, quantas têm escolha própria e quantas estão sem chave, os mesmos números do cartão do admin, da `/health` e do relatório interno (a suspensa aparece com `operante: false` e não conta). Filtros: `so_sem_chave` e `organization_id`; as sem chave vêm primeiro. A chave em si nunca sai. Desde a MIA-309, por empresa, `agentes_publicados` e `agentes_fora_do_par` (os que respondem num par diferente do em vigor, já com a regra do turno: quem segue a plataforma responde no par dela mesmo com a versão gravada noutro modelo), e `agentes` com a soma das operantes e `fora_do_par_de_quem_segue`, que TEM DE DAR ZERO ([`ia-da-plataforma.md`](ia-da-plataforma.md), seção 3). Não há ferramenta de troca: trocar o modelo é no painel, por uma pessoa, com MFA | leitura |
| `plataforma_ver_precos_da_meta` | o preço que a Meta cobra por mensagem, por categoria, em centavos de real (MIA-99, [`consumo-de-ia.md`](consumo-de-ia.md), seção 9): o de hoje, as categorias sem preço e o histórico das vigências (`vigente_desde: null` = desde sempre, `vigente_ate: null` = o atual) | leitura |
| `plataforma_ver_implantacao` | o **checklist**: por área, o que está pronto, o que falta (com a ferramenta) e o que é com uma pessoa (com a tela). Desde a .91, as áreas `primeiros_passos` (onde a empresa está no passo a passo e o número oficial que espera a Time) e `plano_e_cobranca` (assinou ou não, das tabelas de assinatura do upstream), e o `rotulo_do_cliente`: o "o que falta" que a empresa nova vê | leitura |
| `plataforma_listar_modelos` | os modelos e vocabulários que as outras ferramentas aceitam: modelos de follow-up, pacotes e capacidades do agente, gatilhos e ações de automação, passos do funil, tipos de campo | leitura |
| `plataforma_ver_funis` | os funis inteiros: etapas (desde a 1.118, com a cor e o `criterio`), passo do agente, campos (desde a 1.118, cada um com `ia_pode_ler`: se a IA lê o valor), motivos; desde a MIA-562, `cold_call` (`{ roteiro }` no funil de cold call, `null` nos outros) | leitura |
| `plataforma_ver_agentes` | os agentes, a versão no ar, o rascunho, o limiar de sentimento, a passagem por assunto jurídico e o que falta para publicar; desde a .85, o horário de atendimento da IA da versão publicada (`horario_de_atendimento`: faixas, fuso, `ativa_agora`, `proxima_troca` e se cai fora da janela de resposta do número); com `agente`, o horário da versão vigente; o bloqueio de afirmação clínica da empresa (`seguranca_da_empresa`); os **roteadores** de intenção (número, se está ligado, agente reserva, janela de contexto do classificador e cada intenção com o agente e o funil de destino); e os servidores MCP de cada agente (`servidores_mcp`, 9095: host, autenticação, chave só como "configurada" e 4 últimos, ferramentas da versão vigente); desde a MIA-250 D, a vaga do plano (`limite_de_agentes`: `em_uso`, todo agente não arquivado, e `limite_do_plano`, null = sem limite); desde a MIA-414, se o agente continua a conversa quando a equipe devolve ao automático (`continuar_quando_a_equipe_devolver`, upstream 1.125, só leitura) | leitura |
| `plataforma_ver_versoes_do_agente` | (MIA-358) as versões de um agente, da mais nova: número, situação (`publicada`, `rascunho`, `rascunho_superado`, `antiga`), quando foi criada e publicada, quem publicou (`tela`, `token_da_empresa` ou `mcp_de_plataforma`, com a pessoa; lido do `api_audit_log`, sem coluna nova), de qual versão é cópia quando nasceu de uma reversão, o tamanho do prompt (o texto não vem) e o que cada uma tem de diferente da publicada. Até 100 (`limite`, padrão 20) | leitura |
| `plataforma_ver_respostas_da_ia` | (MIA-602) como a IA responde na EMPRESA INTEIRA: o teto de respostas por conversa (`efetivo`, o `padrao` da instalação lido do mesmo env do worker e se a empresa já `configurado`), com o teto da trava de robô ao lado (os dois convivem e o menor para a IA primeiro); os ajustes de estilo (lista fechada do código); e o voice_id das respostas em áudio (sem ele, o agente com áudio ligado responde em texto) | leitura |
| `plataforma_ver_catalogo` | os produtos e serviços, com busca e paginação. Desde a MIA-552, com `com_apresentacao`, a APRESENTAÇÃO PELA IA de cada produto da página (`GET /api/v1/products/[id]/ai-presentation`: ligada, tipo, título, texto, fotos, preço e se tem áudio, sem o endereço do áudio) e se a empresa ligou a apresentação de produtos | leitura |
| `plataforma_ver_servicos` | (MIA-536) os SERVIÇOS do módulo `catalogo_servicos`, como a tela os mostra (`GET /api/v1/servicos`): cada principal com código, tipo, unidade, prazo, o sinal já calculado, o «a partir de», as instruções para a IA, se a IA oferece, a revisão e as variações com o preço de cada uma; 50 por página. Com o módulo da instalação desligado, recusa | leitura |
| `plataforma_ver_catalogo_financeiro` | (MIA-539) o catálogo financeiro como a tela o mostra (`GET /api/v1/financeiro/catalogo/[tipo]`): as contas (tipo, saldo inicial, moeda), as formas de pagamento com o nome da conta e o plano de contas (entrada ou saida); só os ativos, ou todos com `inativos: true`. Avisa quando há forma sem conta | leitura |
| `plataforma_ver_modelos_de_proposta` | (MIA-539) os modelos de proposta do cliente (`listarModelosDaOrganizacao`, a lista da tela): slug, nome, origem (plataforma, personalizado, empresa), quantas seções e se está oculto; com `modelo`, as seções na ordem, como `GET /api/v1/settings/proposal-templates/[slug]`. Com as Propostas desligadas, recusa | leitura |
| `plataforma_ver_obrigacoes` | os documentos e obrigações com vencimento: contadores (vencidos, vencendo em 30 dias, pedidos sem resposta, em dia), os itens por situação e o catálogo de tipos por funil | leitura |
| `plataforma_ver_configuracao` | o conteúdo do que está configurado, por seção (etiquetas, memória, conhecimento, follow-ups, automações, agenda, equipe, números, atendimento, mensagens, planos de tarefa, fontes de formulário, banco externo e, desde a MIA-442, metas). Em agenda, desde a MIA-539, `titulo_da_agenda` (null = «Agendamentos»). Em equipe, desde a 1.118 (MIA-79), a tela inicial de cada pessoa e a da empresa, com as opções. Em números, também os dias da prospecção, se guarda o histórico, se está pausado, as pausas agendadas e, desde a .83, a distribuição do número (regra própria, modo, atendente padrão e responsáveis, por e-mail); em atendimento, o freio do passo "a IA decide" e, desde a MIA-442, `aviso_de_mensagem` (a cor por canal ligada ou não e a cor de cada canal, o token do tema); em metas (MIA-442), as metas de um mês (`mes`, padrão o corrente no fuso da empresa): a de cada vendedor e a da empresa na tela Metas (`crm_metas`) e a do painel "Meta do mês" (`meta_do_mes_do_painel_cents`); nas fontes, nunca o segredo; no banco externo, nunca endereço, usuário ou senha. Desde a MIA-546, em `memoria`, cada anotação ativa traz `id` e `valido_ate`, e `anotacoes_arquivadas` lista as 20 arquivadas mais recentes (com o id, para reativar com `ajustar_anotacoes`). Desde a MIA-552, a seção `broadcasts`: os disparos do Broadcast pelo número oficial (`GET /api/v1/broadcasts`, os 100 mais recentes), com a situação, o modelo, os valores fixos, o preço por mensagem gravado e o andamento contado das linhas (`contarAndamento`); só o `rascunho` é `editavel_pelo_mcp`. Sem o Broadcast contratado, `broadcast_contratado: false`. Desde a MIA-414, quatro escolhas do upstream 1.122 a 1.125 que o MCP só lê: em equipe, quem marcou "Não enviar aviso de caso" (`sem_aviso_de_caso`, id e nome; desde a MIA-469 a marca se grava em `plataforma_configurar_avisos_da_equipe`); em números, o "Teto do dia só na abordagem" com o teto do follow-up (`teto_so_abordagem`); em atendimento, o "Bloquear chamadas recebidas" (`bloquear_chamadas_recebidas`) e o menu de atendimento sem IA (`menu_de_atendimento`) | leitura |
| `plataforma_ver_followup` | um fluxo de follow-up por dentro: gatilho, nós, textos e esperas, a etapa de destino das caixas de mover e as etiquetas das caixas de etiquetar, e as setas entre os nós | leitura |
| `plataforma_ver_conversoes` | as conversões de um cliente: as conexões da Meta e do Google **sem segredo**, se a identidade da Meta (ID da Página ou da conta do WhatsApp Business) está preenchida, as regras por funil das duas plataformas, a chave dos leads de formulário, o evento recomendado para cada etapa e os 20 últimos envios com a situação e o motivo . Desde a MIA-169, a seção `site`: as regras das conversões do site, se as variáveis do servidor estão configuradas (sim ou não), o modo de teste e os últimos envios do site, sem dado de pessoa | leitura |
| `plataforma_listar_demonstracoes` | as empresas de demonstração por segmento (construtora, clínica odontológica, indústria, academia) e a bancada: se existe, o id, quando a semente foi aplicada e as contagens; e qualquer outra organização marcada como demonstração | leitura |
| `plataforma_diagnosticar_conversoes_da_meta` | o diagnóstico da Meta, o mesmo do botão "Testar conexão": token, destino, permissão, último envio aceito, recusas em 7 dias e modo de teste. Faz três leituras na Meta com o token do cliente; nenhum evento é enviado | leitura |
| `plataforma_ver_paineis` | os doze PAINÉIS PRONTOS de um cliente (resultado do mês, meta do mês, funil, de onde vêm, por que perdemos, atendimento, tempo de resposta, agenda, follow-up, anúncios, previsão, assuntos), com os números do motor de conta no banco (`fn_mia_relatorio`, 9030): todas as linhas do período, no fuso e na moeda da empresa. Período 7, 30 ou 90 dias, ou o mês; funil opcional; com ou sem valores em reais. Nada de custo de IA, gasto com anúncio, nome ou contato | leitura |
| `plataforma_ver_relatorios` | o MONTADOR DE RELATÓRIOS de um cliente (.80): os doze relatórios prontos e o funil a que estão ligados, os relatórios e os painéis da equipe (compartilhados ou criados pela implantação) com o que cada um mede e agrupa, e quantos são só de quem criou (esses não são listados: o "só para mim" não aparece para ninguém). Com `numeros: true`, calcula cada relatório dos painéis no banco (`fn_mia_relatorio`) e devolve total e maiores grupos; diz qual relatório fica fora do link do dono por mostrar pessoa da equipe. Com `exportacoes: true`, o registro das exportações (quem da equipe baixou, quando, qual relatório e quantas linhas; as 200 mais recentes, como a tela). As linhas da planilha não passam pelo MCP. | leitura |
| `plataforma_ver_analise_do_funil` | a ANÁLISE DO FUNIL de um cliente (MIA-103), com os mesmos números da tela Painéis > Análise do funil: a passagem etapa a etapa de cada funil (entraram, passaram, taxa nula sem amostra, desvios), a mediana e os quartis dos dias até fechar dos ganhos, a origem por situação com o valor por moeda, a contra-métrica (turnos e opt-outs de `fn_atrito_metrics`) e as duas parcelas do período (vendido único e recorrência nova mensal). Janela: 7, 30 ou 90 dias até agora (`dias`, como os botões da tela) ou um mês do calendário no fuso da empresa (`mes`, o corrente até agora). A conta é `lib/metrics/funil.ts`, pela mesma sequência da rota `/api/v1/metrics/funil` (`lib/implantacao/analise-do-funil.ts`, espelho conferido na seção 5); a paridade com a rota é medida em teste. Nada de negócio, contato ou nome | leitura |
| `plataforma_ver_conversas_do_mes` | as CONVERSAS de um cliente num mês do calendário, no fuso da empresa (MIA-103), por quem respondeu: `agente` (só o agente de IA), `equipe` (uma pessoa respondeu) e `sem_resposta`, sempre os três; o total, a taxa de resolvidas pelo agente e o tempo até a primeira resposta do agente e da equipe em segundos (metade e 9 em 10). `por_canal: true` repete os três dentro de cada canal. É o motor dos relatórios (`fn_mia_relatorio`, fonte "conversas", agrupada por "quem"), a mesma conta do painel "Atendimento: agente e equipe" e do montador; cada conversa conta pelo dia em que o cliente escreveu. Sem `mes`, o mês corrente até hoje; mês que ainda não começou é recusado. Nada de conversa, contato ou pessoa da equipe | leitura |
| `plataforma_ver_email_marketing` | o RETRATO do e-mail marketing (.89): módulo, Amazon ligada no servidor (só sim ou não, nunca a chave), o domínio e os seis registros com o que falta, os remetentes, o "responder para", o rodapé, o ritmo e a janela, o degrau do aquecimento, a saúde dos 30 dias, o preço por e-mail (desde a .95, com a origem: definido à mão, o plano ou o padrão), o saldo, a supressão, os textos de consentimento, os segmentos, os modelos e as PENDÊNCIAS para o primeiro envio | leitura |
| `plataforma_ver_campanhas_de_email` | as campanhas de e-mail (.89): situação, por que pausou, o andamento e, com `campanha_id`, os resultados (entregues, aberturas como estimativa, cliques únicos sem robô, descadastros, rejeições, reclamações, cobrado e cliques por link) | leitura |
| `plataforma_ver_campanhas_de_whatsapp` | (MIA-547) as campanhas de WhatsApp de um cliente (`GET /api/v1/campaigns`): estado (só o `rascunho` é editável pelo MCP), número, texto ou modelo, base legal, ritmo e a lista preparada; os textos salvos (`GET /api/v1/campaign-templates`); e a lista de exclusão (`GET /api/v1/campaign-suppressions`), só com os 4 últimos dígitos. Com `previa` (por `campanha` ou por `publico`, com `texto`), a prévia do público pela mesma conta da preparação (`preverAudiencia`, `POST /api/v1/campaigns/preview`): total, elegíveis, excluídos e o motivo de cada exclusão. Não grava e não traz nome de contato (a amostra da tela fica de fora). Sem o Broadcast contratado, responde `broadcast_contratado: false` | leitura |
| `plataforma_ver_links_do_dono` | os links para o dono do negócio de um cliente: para quem, o endereço, a situação (ativo, vencido, revogado), os painéis, o período, se mostra valores, a validade, o último acesso e quantos acessos | leitura |
| `plataforma_contar_negocios` | (upstream 1.117, MIA-67) quantos negócios um cliente tem, por funil, etapa (nome ou id) e situação: o total e, sem filtro de situação, o total aberto, ganho e perdido. Só números, pela porta do `crm_count_leads` (`countLeadsHandler`): o negócio de contato pessoal não conta | leitura |
| `plataforma_ver_conexoes_do_mcp` | (upstream 1.117, 9390, MIA-67) os aplicativos conectados ao MCP da empresa pelo OAuth: o nome que o aplicativo declarou, o host para onde o acesso foi entregue, a situação (ativa, revogada, vencida), o acesso (`ler` ou `ler_e_alterar`), o papel gravado no token, quem autorizou, o nome na tela de API Tokens e o último uso. Nada do token nem do refresh; os tokens colados à mão não aparecem | leitura |
| `plataforma_ver_tabela_de_valores` | (MIA-424) a TABELA DE VALORES DE NEGOCIAÇÃO do cliente (upstream 9386, #4612): sem filtro, as tabelas com quantos itens e quantas importações cada uma tem; com `tabela` (nome ou id), as últimas 10 importações (chave, linhas lidas, aceitas e recusadas) e os primeiros itens (`busca`, `limite` até 200); com `codigo`, aquele procedimento, com a partida e o limite em US e em R$ (centavos e a faixa escrita, `faixa_brl` e `faixa_us`). Só a tabela da própria empresa; o id de uma tabela de outra empresa não acha nada | leitura |

### Operações que já existiam

| ferramenta | operação | o que faz | reexecução |
|---|---|---|---|
| `plataforma_criar_cliente` | `criar_cliente` | cria a organização; quem criou o token entra como admin | a mesma `chave` devolve a mesma organização |
| `plataforma_liberar_modulo` | `liberar_modulo` | libera ou tira um módulo vendido (desde a .89, também `email_marketing`) | liberar de novo não duplica |
| `plataforma_lancar_credito` | `lancar_credito` | lança crédito ou estorno na carteira de disparo | **não** é reexecutável: cada chamada lança |
| `plataforma_definir_preco` | `definir_preco` | define o preço por mensagem de disparo e, desde a .89, o preço por e-mail (`preco_por_email_cents`). Os dois são opcionais: o ausente fica como está. Desde a .95, deixa claro que são o preço DEFINIDO À MÃO para a empresa, que vence o do plano; `null` tira o definido à mão (vale o do plano e, sem plano, a mensagem fica sem preço e o e-mail volta ao padrão de 2 centavos) | grava o mesmo valor |

### Empresas de demonstração por segmento

As quatro demonstrações (construtora, clínica odontológica, indústria e academia) e a
bancada de teste saem da mesma semente do terminal (`scripts/cliente-modelo.ts`); o que
cada uma mostra está em [cliente-modelo.md](cliente-modelo.md). A gravação vai pelo
Postgres do app (`SUPABASE_DB_URL`), numa transação só, em poucos segundos: a resposta já
traz as contagens. Sem `SUPABASE_DB_URL` no app, a recusa ensina o caminho do terminal
(`--sql`).

| ferramenta | operação | o que faz | reexecução |
|---|---|---|---|
| `plataforma_criar_demonstracao` | `criar_cliente` | cria a empresa de demonstração de um segmento, inteira e travada; quem criou o token e os `emails_de_acesso` entram como admin | se a do segmento já existe, não grava nada e devolve a que existe (`ja_estava`) |
| `plataforma_reaplicar_demonstracao` | `implantar_configuracao` | regrava os dados fictícios de uma demonstração que já existe e renova as datas; recusa empresa que não é a do segmento ou que está desmarcada | ids estáveis: rodar de novo não duplica nada |

### Montagem · operação `implantar_configuracao`

| ferramenta | o que faz | chave natural | teto por chamada |
|---|---|---|---|
| `plataforma_configurar_empresa` | nome, razão social, CNPJ, país (desde a .82, trocar o país sem mandar `fuso` leva o fuso sugerido do país, como a tela), fuso, idioma, moeda, modo de venda, retenção de mídia, a limpeza automática de mídia antiga (ligada, apaga sem volta), encarregado e política de privacidade; e, desde a .79, a **meta do mês** (`meta_do_mes`: o faturamento dos ganhos da empresa inteira, em centavos, no mês corrente ou no `mes` pedido), pelo mesmo upsert da tela de Desempenho (`lib/crm/metas/gravar.ts`). É ela que vira a barra do painel "Meta do mês"; e, da 1.125 (MIA-410), os **tipos de link do contato** (`links_de_contato`: a lista inteira, só ids do catálogo; `null` volta ao catálogo inteiro), lidos na área `empresa` de `plataforma_ver_implantacao`. Desde a MIA-442, as **metas por vendedor** (`metas_por_vendedor`: vendedor pelo nome completo ou e-mail, `indicador` `vendas_ganhas` ou `valor_vendido`, `alvo`, `mes`), pelo espelho da tela Metas (`lib/implantacao/metas-por-vendedor.ts`). Desde a MIA-553, as **alíneas do art. 15** (`art15`: `finalidades`, `destinatarios`, `prazo_conservacao`), o texto que o relatório de acesso imprime em nome do cliente, pela régua de `PATCH /api/v1/settings/art15` (`art15SettingsSchema`); o texto VEM DO CLIENTE e a ferramenta nunca redige | a organização; a meta, pelo mês; a do vendedor, por (vendedor, indicador, mês) | só os campos que vieram mudam (no `art15`, só as alíneas que vieram); a meta igual à gravada não escreve |
| `plataforma_configurar_atendimento` | modo de distribuição (manual, rodízio ou menor carga; desde a .83 vale para os números SEM regra própria), visibilidade das conversas, devolução para a IA, quanto a IA espera depois de uma resposta pelo celular, o nome de quem fala (atendente ou IA) em negrito na mensagem (desde a .86, também o nome de cada agente), o freio da empresa para o passo "a IA decide" das automações, desde a .81 as duas opções da agenda (atendentes mexem na agenda dos colegas; Google Meet com acesso aberto) e, desde a .86, a devolução à fila da conversa do rodízio sem resposta, o telefone que entra sozinho na ficha sem número e as etiquetas de contato interno; desde a MIA-48, o aviso no grupo do cliente quando um número dele cai e volta (`aviso_da_queda_do_numero`, `aviso-da-queda.md`); desde a MIA-442, a cor por canal no aviso de mensagem nova da equipe (`cor_por_canal_no_aviso`) | a organização | idem |
| `plataforma_garantir_funil` | funil, etapas na ordem, passo do agente por etapa, probabilidade, janela de esfriando (`prazo_esperado_horas`, pela régua da tela: 1 a 8760 horas inteiras), cor e, desde a 1.118, o `criterio` da etapa (o texto que o agente lê para mover o card; cor e critério pela operação da tela de etapas), campos personalizados (desde a 1.118 com a marca `ia_pode_ler`, que a ferramenta só grava quando o pedido manda; com obrigatoriedade por etapa; desde a .84, de quem é o campo, `escopo` negócio ou contato, só no funil padrão, e a lista pesquisável `searchable_select` com `aliases` e `allow_new`), motivos de perda e de ganho, vocabulário (desde a .79 também `compromisso` e `compromisso_plural`, como o segmento chama o que a agenda marca: o plural é o título do painel pronto de agenda) | nome do funil; nome da etapa; `key` do campo; rótulo do motivo | 20 etapas |
| `plataforma_garantir_cold_call` | (MIA-562) o funil de cold call da empresa (etapas fixas e motivos de perda de `lib/cold-call/regras.ts`, nome «Cold Call» ou «Cold Call (ligações)») e o roteiro da ligação, gravado como veio no pedido. Espelho do POST e do PATCH de `/api/v1/cold-call` (`lib/implantacao/cold-call.ts`). Sem `roteiro`, o funil novo nasce com o roteiro padrão do sistema e o que já existe não muda. O módulo nasce desligado: desligado na instalação ou só na empresa, recusa | o funil marcado em `settings.cold_call` (um por empresa); o roteiro igual ao gravado não escreve | um funil |
| `plataforma_garantir_produtos` | catálogo em lote, com preço em centavos ou em texto (`"R$ 189,90"`); item com problema é recusado com motivo e não derruba os outros. Desde a MIA-552, a `apresentacao` do item: o texto com que a IA apresenta o produto (`PATCH /api/v1/products/[id]/ai-presentation`), com desfecho próprio em `itens[].apresentacao` (ver "O Broadcast oficial em rascunho e a apresentação do produto pela IA") | código do produto (sem código, o nome); a apresentação, pelo produto | 200 produtos |
| `plataforma_garantir_broadcasts_oficiais` | (MIA-552) o RASCUNHO do Broadcast pelo número oficial: modelo aprovado, valores fixos e a lista (etiquetas, etapas, funil) montada e peneirada como na tela; `tirar` apaga rascunho. NÃO dispara, não agenda, não cobra (ver a seção da MIA-552) | nome do disparo (sem acento e sem caixa); dois rascunhos de mesmo nome pedem o `id`; a lista, pela gente que ela tem | 10 itens |
| `plataforma_garantir_etiquetas` | etiquetas no vocabulário, com cor e descrição | nome da etiqueta, sem diferenciar maiúscula | 50 etiquetas |
| `plataforma_etiquetar_contatos` (.97) | põe ou tira uma etiqueta em todos os contatos de um filtro, sem disparar automação; `apenas_contar` confere antes (operação `importar_base`, ver [`contatos-em-massa.md`](contatos-em-massa.md)) | etiqueta por contato: repetir não duplica | 1000 contatos por chamada, com `cursor` |
| `plataforma_gravar_memoria` | as regras da casa (documento que todos os agentes seguem) e as anotações. Desde a MIA-546, `ajustar_anotacoes` corrige uma anotação que já existe (o `PATCH /api/v1/ai/memory/entries/[id]` da tela): arquiva, reativa e muda a validade (`valido_ate`, `null` tira o prazo), achando pelo id ou pelo título de uma ativa. Recusa, sem gravar nada da chamada, o aprendizado proposto (aprova-se na tela IA › Evolução) e reativar um título que já está ativo em outra; os ajustes vêm antes das `anotacoes`, então "arquive a errada e grave a certa" cabe numa chamada | o documento é um só; anotação pelo título; ajuste pelo id ou título (o mesmo ajuste responde `ja_estava` sem gravar) | 50 anotações e 50 ajustes |
| `plataforma_garantir_conhecimento` | material por **texto**: perguntas e respostas, ou documento. Desde a MIA-536, o documento que já existe com OUTRO texto tem o texto TROCADO no mesmo material, pela regra de `PUT /api/v1/ai/knowledge/sources/[id]/texto` (upstream #4596): regrava o mesmo arquivo, guarda a impressão do texto, pede a indexação e audita `ai.knowledge_source_updated` só com o nome do campo. Recusa documento de arquivo enviado (PDF, planilha), arquivo fora da pasta da empresa e material arquivado. Antes a troca era recusada | nome do material; o documento, pela impressão do texto (igual responde `ja_estava`) | 200 perguntas; 200 mil caracteres |
| `plataforma_reindexar_conhecimento` | (MIA-536) o «Preparar de novo» de UM material (`material`, pelo nome sem maiúscula nem acento, ou pelo id; `POST /api/v1/ai/knowledge/sources/[id]/reindex`) e o «Preparar tudo» (`todos: true`; `POST /api/v1/ai/knowledge/reindex-all`, pela mesma `enfileirarTodosOsMateriais`, os que não estão prontos primeiro). Limpa o erro anterior, emite `knowledge_source.updated` e audita como a tela. **Gasta IA da empresa** (a chave de indexação): as rotas não têm teto nem trava; o indexador pula o material cujo conteúdo e modelo não mudaram. Recusa material arquivado, nome que não existe (lista os que existem) e pedido sem alvo ou com os dois. Sem chave de indexação, o pedido entra e a resposta avisa. O checklist (`plataforma_ver_implantacao`, área `conhecimento`) aponta esta ferramenta quando há material com erro de indexação | o material; repetir só põe na fila de novo | um material, ou todos |
| `plataforma_garantir_servicos` | (MIA-536) o catálogo de SERVIÇOS em lote (módulo opcional da instalação `catalogo_servicos`, upstream #3372): principal com tipo (`hora_marcada`, `projeto`, `recorrente`), unidade de cobrança, preço, prazo (só projeto), sinal percentual ou fixo, instruções para a IA e se a IA oferece; variação com `variacao_de` (o código do principal, já gravado ou antes na mesma lista). É o POST e o PATCH de `/api/v1/servicos` em lote: o mesmo contrato (`servicoCreateSchema`, `servicoPatchSchema`, `problemasDoServico`), a mesma escrita (`fn_catalogo_servicos_salvar`, com a revisão lida na hora), a moeda da empresa e as trilhas `catalog_service.*`. Recusa, item a item e com a frase da regra, o que a tela recusa; recusa também o código de um produto de prateleira (não vira serviço) e o código com outra caixa. Com o módulo desligado, recusa e diz o caminho | o código (sem código, o nome), sem diferença de maiúscula; só o campo que veio e mudou é gravado | 50 itens |
| `plataforma_garantir_followup` | instala um fluxo a partir de um modelo e ajusta textos, esperas, etapa do gatilho e política; no gatilho de silêncio, o teto do silêncio e a pausa antes de recomeçar; e garante as caixas que mexem no negócio sem falar com o cliente (`mover_no_funil` e `etiquetar`), antes de um nó do fluxo; desde a .83, a `midia` do passo de texto fixo (imagem ou PDF por endereço, com o texto de legenda); desde a .84, no gatilho de silêncio, `so_se_a_equipe_respondeu` e `repeticoes_por_contato` | nome do fluxo; a caixa, pelo lugar onde está | um fluxo; 10 caixas de cada tipo |
| `plataforma_copiar_followup` | (.84) copia um fluxo de follow-up de OUTRA EMPRESA da plataforma (`de_outra_empresa`) ou de um `.fluxo.json` exportado pela tela (`arquivo`), pelo caminho da importação do upstream (#3056): nasce RASCUNHO; etapas, modelos, responsáveis e próximos fluxos casam por id ou por nome, e o que não casa volta em `pendencias` (com a frase da tela e se bloqueia a publicação). Não copia roteiro de atendimento | o NOME no cliente: nome que já existe responde `ja_estava` e nada é copiado | um fluxo |
| `plataforma_garantir_agente` | cria ou altera o **rascunho** do agente: prompt, capacidades por pacote, funis, materiais, follow-ups, palavras de passagem, passagem por assunto jurídico, o horário de atendimento da IA (faixas por dia; desde a .85), o filtro de palavras (desde a .86), número. O limiar de sentimento e os servidores MCP do agente (`servidores_mcp`, 9095) são do cadastro e valem na hora; o bloqueio de afirmação clínica é da EMPRESA (todos os agentes) e vale na hora. Desde a MIA-250 D, agente NOVO com o teto de agentes do plano cheio é recusado com o teto e os três caminhos (arquivar, aumentar o teto em `plataforma_garantir_planos` campo `agentes`, trocar o plano); o que já existe pelo nome é atualizado e não conta de novo. Desde a MIA-546, `copiar_de` (nome ou id) faz o "Duplicar" da tela pelo NOME DE DESTINO: se `nome` ainda não existe, ele nasce como cópia da origem (o rascunho mais novo, sem rascunho a publicada, vira a versão 1 em rascunho, com a IA atual da origem; `duplicateAgentWithVersion`, a mesma função da rota e do botão) e os outros campos do pedido valem por cima; se já existe, nada é copiado. A cópia conta no limite de agentes do plano, não vai ao ar e, sem `numero`, fica com o número da origem (a resposta avisa). Não vai junto com `agente_id` | nome do agente | um agente |
| `plataforma_configurar_respostas_da_ia` | (MIA-602) três escolhas da EMPRESA que valem na hora para todo agente, cada uma pelo espelho da rota da tela (`lib/implantacao/respostas-da-ia.ts`, impressões na cerca dos espelhos): `teto_de_respostas` (os três campos juntos, como em `PUT /api/v1/ai/pacing/teto-de-respostas`: `por_conversa` 1 a 500, `janela_minutos` 1 a 1440, `silenciar_minutos` 0 a 1440; em `settings.anti_ban.teto_de_respostas`, trilha `ai.teto_de_respostas_updated`); `ajustes_de_estilo` (a lista fechada de `PUT /api/v1/ai/style-adjustments`, hoje `sem_travessao_longo`; upsert em `org_guardrail_layers`, trilha `ai.style_adjustment_changed`); `voz` (só o voice_id de `PATCH /api/v1/ai/voz`: o modelo de voz e a chave são da plataforma, e o modelo gravado fica; trilha `ai.voz_settings_updated`). `settings` grava por comparar-e-trocar. Não mexe no teto da trava de robô (`plataforma_configurar_trava_de_robo`) nem liga o áudio de agente (`voz_enabled`, em `plataforma_garantir_agente`) | a empresa; cada parte igual à gravada responde `ja_estava` sem escrever | as três partes |
| `plataforma_testar_agente` | (MIA-602) o Testar da tela: simula a mensagem de um cliente contra o rascunho (padrão), a publicada ou um número de versão, pela mesma `testarVersaoDoAgente` da rota `POST /api/v1/ai/agents/[id]/versions/[vid]/test` e do `crm_test_ai_agent_version` (prévia: não chama o canal, não cria mensagem, não toca contato; abre `ai_agent_runs` com `is_dry_run` e audita `ai_agent.tested`). Devolve a resposta, as ferramentas, as ações propostas e a avaliação. Recusa antes de gastar IA o histórico acima de 30 mensagens ou 20.000 caracteres e a versão que não existe (com a lista). **Gasta IA**, como a tela | não há: cada chamada é um teste novo | uma mensagem |
| `plataforma_instalar_skill` | (MIA-602) o "Instalar" da tela Skills (`POST /api/v1/ai/skills/[name]/install`, `installPlatformSkill`): a empresa ganha a cópia da skill do catálogo da plataforma, que passa a se editar (`skills_por_etiqueta` em `plataforma_garantir_agente`, que antes mandava uma pessoa instalar na tela). A cópia fica parada no texto de hoje. Trilha `ai.skill_installed` | o nome da skill; a que a empresa já tem responde `ja_estava` e NADA é copiado por cima (a rota copia de novo e desfaz a edição) | uma skill |
| `plataforma_garantir_roteador` | cria ou ajusta o roteador de intenção de um número, **desligado**: nome, número, agente reserva, a janela de contexto do classificador (0 a 16 mensagens, 8 no roteador novo) e as intenções, cada uma com o agente e o funil (e a etapa) de destino do negócio | nome do roteador; nome da intenção | 20 intenções |
| `plataforma_garantir_automacao` | cria ou ajusta uma regra de automação, **desligada**. É também o webhook de saída: os gatilhos de ganho, perda, reabertura e troca de responsável com a ação `call_webhook`. Aceita o passo "a IA decide" (`ai_decide`, com as ações das opções conferidas pela mesma régua), aplicar um plano de tarefas, etiqueta no contato, o recorte por fonte de formulário e o funil e a etapa dos gatilhos de tempo; desde a .83, a `media_url` da mensagem de WhatsApp (imagem ou PDF, conferida antes de gravar); desde a .84, o RODÍZIO da ação atribuir (`{ "modo": "rodizio", "fila": [...] }`, cada pessoa conferida contra a equipe) e a recusa do gatilho por data num campo do contato | nome da regra | uma regra |
| `plataforma_garantir_planos_de_tarefa` | os planos de tarefa (a sequência de tarefas que uma automação aplica ao negócio), com título, prazo, prioridade e responsável de cada passo | o `id` do plano, ou o nome | 50 planos; 30 passos por plano |
| `plataforma_definir_tela_inicial` | (1.118, #4864, MIA-79) a tela que abre depois de entrar: a da EMPRESA (sem `pessoa`) ou a de uma pessoa da equipe (`pessoa`, por e-mail); a da pessoa vence. Só aceita área que está no menu de quem entra (a recusa lista as opções); `null` volta ao padrão. Troca só a chave `inicio` do `interface_settings`, como a tela (o menu e a trava do Inbox ficam), e audita `org.interface_changed` ou `team.interface_changed`. Desde a MIA-553, com `pessoa`, também o **menu** dela (`menu`: `"completa"`, `"simplificada"` ou a lista de áreas), o resto do diálogo Equipe › Interface do membro, pela regra de `PATCH /api/v1/team/[user_id]/interface` (sobra ao menos uma área além das essenciais) | a empresa, ou a pessoa | uma tela e um menu |
| `plataforma_garantir_fonte_de_formulario` | a fonte de formulário: destino (funil e etapa), as perguntas do formulário, o mapeamento dos campos, o endereço de retorno, a autorização de IA na captação e, desde a .82, a atualização do card no reenvio (`atualizar_card_no_reenvio`); as duas últimas exigem a assinatura, posta pela pessoa. Devolve o caminho do endereço de captação | nome da fonte | uma fonte; 20 perguntas |
| `plataforma_configurar_canal` | de um número: o nome interno (.81), os dias da prospecção, guardar o histórico (só QR Code; desligar pede confirmação escrita) e a pausa agendada de até 24 horas (de um número ou de todos), com o ajuste dos horários de uma que ainda não começou (.81) e o cancelamento; e, desde a .83, a `distribuicao` do número (os `responsaveis`, o `modo` próprio e o `atendente_padrao`, ou `voltar_ao_padrao_da_organizacao`), gravada pela função do fork da `9045`; e, desde a .85, a `janela_de_resposta` (as horas em que o número responde a quem escreveu, 0 a 24; disparo e prospecção não mudam); e, da 1.119, o `funil_de_entrada` (o funil e a etapa onde a conversa nova do número vira negócio; `funil: null` volta ao padrão); e, da 1.124 (MIA-410), `conversa_nova_cria_negocio` (false: a conversa nova do número não vira card). Nunca credencial, token ou número | o número; a pausa, pelo número e pela janela | um número |
| `plataforma_configurar_banco_externo` | numa conexão de banco externo que já existe: as fontes liberadas (o modo e a lista de tabelas e colunas que o agente pode ler, .81) e a coluna que identifica o cliente nas conversas (telefone ou e-mail). Desde a .84 a resposta e a leitura dizem o motor (`tipo_do_banco`: PostgreSQL ou MySQL) e o aviso do último teste. Nunca lê nem devolve a conexão ou a senha | o nome da conexão | uma conexão |
| `plataforma_configurar_servidor_mcp_externo` | (.81) o servidor MCP externo do cliente (o sistema de fora que a IA consulta): o endereço https público e a chave, gravada CIFRADA e nunca devolvida (a resposta traz os quatro últimos caracteres; a trilha leva só o host); `apagar: true` tira. Recusa a empresa de demonstração | a organização | um servidor |
| `plataforma_garantir_tipos_de_obrigacao` | o catálogo de tipos de documentos e obrigações de um funil, inclusive `modelo_do_segmento` (os tipos prontos do segmento). Desde a MIA-539, `tirar` (nomes ou ids) tira tipos do catálogo do funil pelo mesmo `arquivarTipo` de `DELETE /api/v1/obrigacoes/tipos/[id]`: o tipo é ARQUIVADO, os itens que nasceram dele ficam como estão (cada item guarda as próprias regras), a trilha é a mesma (`obrigacao.tipo_arquivado`) e o mesmo nome pode voltar com `tipos`. `tirar` é conferido inteiro antes da primeira escrita: recusa nome que não existe no funil (lista os que existem), o mesmo tipo em `tipos` e em `tirar` e tipo do modelo aplicado na mesma chamada | nome do tipo dentro do funil; tirar de novo responde `ja_estava` | 60 tipos por funil |
| `plataforma_garantir_tipos_de_agendamento` | tipos de agendamento (duração, local, categoria), com o lembrete desligado; desde a .81, o número que manda o lembrete (`canal_do_lembrete`), com aviso quando a empresa tem 2 ou mais números e um tipo com lembrete está sem ele; desde a MIA-539, `titulo_da_agenda`: o título que a tela Agenda mostra no lugar de «Agendamentos» (até 80 caracteres; null ou vazio volta ao padrão), pelo espelho de `PATCH /api/v1/settings/agenda-apresentacao` (grava só `settings.agenda_presentation.title`, com comparar-e-trocar, e audita `settings.agenda_presentation_updated`). Pode vir sem `tipos` | nome do tipo; o título igual responde `ja_estava` | 30 tipos |
| `plataforma_garantir_catalogo_financeiro` | (MIA-539) o catálogo financeiro em lote (Financeiro › Catálogo): `contas` (caixa, banco ou outro, saldo inicial em centavos, a moeda da empresa), `formas_de_pagamento` (cada uma com a conta, pelo nome ou id, inclusive criada na mesma chamada; sem conta é aceita e não fecha comanda) e `planos_de_conta` (entrada ou saida, obrigatória no novo). É o POST e o PATCH de `/api/v1/financeiro/catalogo/[tipo]` com o mesmo contrato (`SCHEMA_POR_ENTIDADE`, `lerAlteracao`), a moeda pela `moedaDaOrganizacao` e as trilhas `financeiro.catalogo_criado` e `catalogo_alterado`. Recusa item a item, com a frase da regra, sem derrubar os outros. NÃO inativa (ver "Falta no MCP" abaixo) | o nome entre os ativos de cada entidade, sem diferença de maiúscula nem acento; só o campo que veio e mudou é gravado | 50 itens por lista |
| `plataforma_ajustar_modelo_de_proposta` | (MIA-539) ajusta um modelo de proposta (nome, descrição, seções com título, texto, obrigatória e condicional), pelo espelho de `PATCH /api/v1/settings/proposal-templates/[slug]`: a mesma porta (Propostas ligadas), `secaoSchema` e `validarModelo`, `proximaVersao`, `secoesParaGravar` e `proposal_template.saved`. O que não vem fica; `secoes` é a lista completa, na ordem, e numa seção existente o que não vier fica o gravado. O modelo PRONTO da plataforma sem cópia é personalizado na hora (o `personalizar` da tela) já com o ajuste. Não gasta IA. NÃO desativa modelo (ver "Falta no MCP" abaixo) | o slug ou o nome do modelo; o igual ao gravado responde `ja_estava` e não sobe a versão | um modelo, até 40 seções |
| `plataforma_configurar_propostas` | (MIA-605) liga as Propostas da empresa e grava os padrões de toda proposta nova: `ligadas`, `validade_em_dias`, `condicoes` (texto do cliente, gravado como veio; null tira), `followup_dias` e `avisar_no_whatsapp`. Espelho de `PATCH /api/v1/settings/proposals`: o módulo `propostas` pela empresa (desligado, a recusa diz quem liga cada camada), os limites do `patchSchema`, a mescla sobre `settings.proposals` e `proposals.config_changed`. A leitura é `configuracao` em `plataforma_ver_modelos_de_proposta`, e a recusa "Propostas desligadas" das três ferramentas de modelo passou a apontar esta | a organização; só o que veio muda, e o igual ao gravado responde `ja_estava` | uma empresa |
| `plataforma_configurar_catalogo` | (MIA-605) as duas opções do catálogo da empresa: `apresentacao_pela_ia` (sem ela, o campo `apresentacao` de `plataforma_garantir_produtos` é recusado, e a recusa aponta esta) e `campo_capacidade`. Espelho de `PATCH /api/v1/settings/catalogo`: mescla em `settings.catalogo`, uma trilha por chave (`catalogo.apresentacao_changed`, `catalogo.capacidade_changed`). Desligar não apaga o cadastrado. A leitura é `opcoes_do_catalogo` em `plataforma_ver_catalogo` | a organização; o igual ao gravado responde `ja_estava` | uma empresa |
| `plataforma_definir_jornada` | a jornada de uma pessoa da equipe, pelo e-mail | a pessoa | uma pessoa |
| `plataforma_garantir_enderecos_da_agenda` | (MIA-607) os ENDEREÇOS salvos da agenda, que a tela oferece ao marcar presencial. Espelho de `POST /api/v1/agenda/enderecos`: `normalizarEndereco`, o teto de 300 caracteres, o 23505 como já salvo e a trilha `agenda.endereco_salvo`. Recusa item a item. Não apaga (a tela também não) | o endereço sem caixa e sem espaço nas pontas (o índice único `lower(btrim(address))`) | 30 endereços |
| `plataforma_garantir_dias_fora_da_rotina` | (MIA-607) fecha ou abre a agenda de pessoas num DIA (feriado, folga, férias, o sábado excepcional com `abre: true`), para `pessoas` (e-mails) ou `toda_a_equipe` (cada pessoa ativa hoje); sem `inicio` e `fim`, o dia inteiro; `remover: true` tira. Espelho de `POST` e `DELETE /api/v1/agenda/excecoes`: o contrato do corpo (data AAAA-MM-DD, faixa de 0 a 1440 minutos no fuso da jornada, fim depois do começo, motivo até 200), o DELETE de verdade e as trilhas `agenda.dia_bloqueado`, `agenda.dia_aberto` e `agenda.bloqueio_removido`. A mesma chave com outro fim, sentido ou motivo é recusada, como o 409 da rota, e a recusa diz como trocar. Recusa item a item (pessoa fora da equipe, data que não existe) | a pessoa, o dia e o minuto do começo (o índice único da tabela) | 60 dias |
| `plataforma_garantir_respostas_prontas` | respostas prontas compartilhadas da equipe; desde a .81, até 5 imagens por resposta, por endereço https público (a lista inteira; a imagem entra pelo conteúdo e repetir não empilha); desde a MIA-535, os GRUPOS da lista (`respostas[].grupo`, `grupos` com `novo_nome` e `na_ordem`, `apagar_grupos` só com `confirmar_apagar_grupos: true`; ver "Setores de atendimento e grupos de respostas prontas") | título da resposta; nome do grupo | 50 respostas; 30 grupos |
| `plataforma_garantir_setores` | (MIA-535) os setores de atendimento (nome, descrição, cor, horário) e quem é de cada um (a lista inteira de setores de cada pessoa); `apagar` só com `confirmar_apagar: true`. Módulo opcional `setores`: desligado, recusa e diz quem liga | nome do setor; a pessoa, pelo e-mail | 30 setores; 50 pessoas |
| `plataforma_garantir_conversoes_da_meta` | o que cada etapa aberta de um funil informa à Meta (a régua do upstream, 0524): o evento padrão; com `usar_recomendado: true`, o sistema escolhe o evento pelo nome da etapa. A regra nasce **desligada** | a etapa do funil | 20 regras |
| `plataforma_garantir_relatorios` | o MONTADOR DE RELATÓRIOS pronto (.80, item 9): liga os doze prontos ao funil do cliente (o principal ou `funil_id`, em `mia_relatorios_da_empresa`), cria os relatórios a mais do segmento (`clinica`, `construtora`, `industria`, `academia` ou `geral`: três do segmento e a conversão por origem) e monta o painel do segmento com oito relatórios, compartilhados com a equipe (`lib/relatorios/segmentos.ts`, a mesma receita da demonstração). Aceita `meta_do_mes` (a mesma de `plataforma_configurar_empresa`) e devolve o link para o dono SUGERIDO (para quem e quais prontos), sem criá-lo | o relatório pela chave natural (`mia_relatorios.chave`); o painel pela dele; no painel só COMPLETA o que faltar: o que o cliente pôs, o tamanho e a ordem que mudou ficam | um segmento |
| `plataforma_garantir_conversoes_do_google` | o que cada etapa aberta informa ao Google Ads: o nome da conversão e o id da ação de conversão (que já tem de existir na conta do Google); desde a MIA-419, a conta de destino de cada regra (`conta_de_destino`, `conta_gerente`). A regra nasce **desligada** | a etapa do funil e a conta de destino | 20 regras |
| `plataforma_garantir_conversoes_do_site` | (MIA-169) as CONVERSÕES DO SITE, só na empresa dona da fonte `CADASTRO_FONTE_DO_CRM`: por etapa aberta, o evento de site da Meta (CompleteRegistration, StartTrial, Subscribe, Purchase) e a ação do Google Ads; várias regras por etapa, Purchase e Subscribe sempre com valor. A regra nasce **desligada**; a demonstração e as outras empresas recusam | (etapa, evento) e (etapa, ação) | 20 regras |
| `plataforma_garantir_tabela_de_valores` | (MIA-424) cria a tabela de valores de negociação pelo nome, vazia, pela porta do upstream (`criarTabelaDeValores`), com as bordas da rota (nome de 2 a 120, descrição até 500). Auditoria com o código da rota (`tabela_de_valores.criada`), o antes (nada) e o depois e `via: "mcp_plataforma"`. Não renomeia nem troca a descrição de uma que já existe | o nome, sem diferenciar maiúscula nem acento (o banco não tem `unique` de nome; a ferramenta procura antes de criar) | uma tabela |
| `plataforma_importar_tabela_de_valores` | (MIA-424) os procedimentos de uma tabela: `codigo`, `descricao` e as pontas da faixa em R$ e/ou US, em centavos ou em texto como na planilha. As linhas viram a matriz de uma planilha e passam pelo MESMO leitor da tela (`lerPlanilhaDaTabelaDeValores`), pela prévia (`previaDaPlanilha`) e só então pela gravação (`importarTabelaDeValores`); `somente_previa: true` só confere. Linha recusada (limite menor que a partida, faixa pela metade, sem valor, valor inválido ou negativo, código repetido ou já na tabela) volta em `recusadas` com a posição na lista, o código do motivo e a frase, sem derrubar as outras. O preço de um código que já está na tabela nunca muda. Nenhuma linha válida com chave nova não grava nada. Auditoria com o código da rota (`tabela_de_valores.importada`), só contagens, o antes e o depois (itens e importações) e `via: "mcp_plataforma"`; a trilha do servidor leva só quantas linhas | a `chave_do_arquivo` (o SHA-256 do arquivo, ou outra chave estável; sem ela, o SHA-256 das linhas): a mesma chave responde `repetida` sem gravar; e o código do procedimento na tabela | 2000 linhas |

Todas respondem `criou`, `atualizou` ou `ja_estava`, item a item quando a chamada
é em lote.

### Pôr no ar · operação `colocar_no_ar`

| ferramenta | o que faz | reexecução |
|---|---|---|
| `plataforma_publicar_agente` | publica o rascunho do agente: ele passa a responder no número | sem rascunho novo, `ja_estava` |
| `plataforma_pausar_agente` | pausa ou retoma um agente sem despublicar; desde a v1.84 do upstream, outro agente no ar no mesmo número passa a responder ali | mesmo pedido, `ja_estava` |
| `plataforma_reverter_agente` | (MIA-358) volta um agente que está no ar para uma versão anterior pelo número: copia o conteúdo dela numa versão nova e a publica (`reverterParaVersao` do `edicao.ts`, o botão "Reverter" da tela). A IA não volta: a cópia fica com a IA atual do agente. Recusa versão que não existe (dizendo quais existem), rascunho, agente sem versão publicada e agente de outra empresa; publicação recusada não deixa versão. Auditoria `ai_agent.reverted` com a versão de origem, a de antes e a nova, `via: "mcp_plataforma"` | o que está no ar já tem o conteúdo pedido, `ja_estava` |
| `plataforma_publicar_followup` | publica (ou desliga) um fluxo de follow-up; desde a .84, recusa o passo cujo modelo de mensagem não existe na empresa e devolve os avisos do gatilho de silêncio (sem teto, sem limite de repetições, alcançando quem a equipe não respondeu), com o campo que resolve cada um | sem mudança no rascunho, `ja_estava` |
| `plataforma_ligar_automacao` | liga ou desliga uma regra | mesmo estado, `ja_estava` |
| `plataforma_ligar_roteador` | liga ou desliga o roteador de intenção: ligado, ele escolhe o agente a cada mensagem do número e as intenções com destino movem o negócio. Roteador sem intenção não liga, e só um fica ligado por número | mesmo estado, `ja_estava` |
| `plataforma_ligar_lembrete` | liga o lembrete de um tipo de agendamento, com antecedência e texto; desde a MIA-419, quais degraus saem sem o link da reunião (`sem_link_minutos`) | mesmo pedido, `ja_estava` |
| `plataforma_configurar_lista_de_espera` | liga ou desliga a lista de espera da agenda da empresa e escolhe os três prazos da oferta (upstream 9235, módulo opcional): ligada, a vaga que abre é oferecida pelo WhatsApp a uma pessoa da fila por vez. Sem o módulo instalado, recusa com "módulo não instalado" e não instala | mesmo pedido, `ja_estava` |
| `plataforma_submeter_modelo_whatsapp` | submete à Meta um modelo oficial de mensagem (só texto) | modelo que já existe na conta não é reenviado |
| `plataforma_ligar_conversoes` | liga ou desliga as regras de conversão por etapa de um funil, na Meta ou no Google: o sistema passa a mandar evento de cliente para a plataforma de anúncio. Ligar não envia o passado . Com `plataforma: "site"` (MIA-169), as regras do site, e a resposta avisa se falta variável no servidor ou se o código de teste ainda está lá | mesmo pedido, `ja_estava` |
| `plataforma_testar_conversoes_do_site` | (MIA-169) manda UM evento com a pessoa fictícia Ana Exemplo à Meta, no dataset do site e em modo de teste (recusa sem `META_TEST_EVENT_CODE`), e, com uma ação, ao Google só validando (`validateOnly`). Não grava no livro-razão: é a prova do aceite | não grava nada; repetir manda outro evento de teste |
| `plataforma_ligar_leads_de_formulario_da_meta` | liga ou desliga a volta dos leads de formulário para a Meta | mesmo pedido, `ja_estava` |

### Equipe · operação `convidar_equipe`

| ferramenta | o que faz | reexecução |
|---|---|---|
| `plataforma_convidar_pessoas` | convida por e-mail, até 20 pessoas por chamada, cada uma com um papel (`viewer`, `agent`, `manager`, `admin`). Funciona também na empresa de demonstração. Convite que o banco não grava volta como `nao_gravou`, sem e-mail, e os outros seguem. Desde a `9023` cada convite emitido (`convidou`, `reenviou`) volta com `link_curto` (`https://<instalação>/c/<código>`), o mesmo link do e-mail, para mandar por WhatsApp | quem já é da equipe é pulado; convite pendente **não** é reenviado, salvo com `reenviar: true`, e volta **sem** link (o código do e-mail não fica guardado); `gerar_link: true` devolve um link NOVO sem e-mail, e o anterior, inclusive o do e-mail, deixa de valer |
| `plataforma_ajustar_equipe` | (MIA-605) o conserto da equipe depois do convite: `papeis` (troca o papel de quem já é membro), `cancelar_convites` (pelo e-mail), `revogar` (tira o acesso agora; as conversas abertas da pessoa voltam para a fila) e `reativar` (devolve o acesso com o papel que tinha). Espelho das rotas da tela Equipe (`team/[user_id]`, `.../role`, `.../revoke`, `.../reactivate` e `team/invites/[id]/revoke`), com as mesmas regras e trilhas e `via: mcp_plataforma`. **Revogar e cancelar convite pedem `confirmar_tirar_acesso: true`**: sem isso nada é gravado e a recusa diz quem perderia o acesso e quantas conversas voltariam para a fila. O último admin não é rebaixado nem revogado, quem criou o token não revoga o próprio acesso, e tudo é conferido antes da primeira escrita | o que já está como pedido volta `ja_estava`, sem escrever; desfazer a revogação é `reativar`, e o convite cancelado, um convite novo |

O link curto (migration `9023`, `lib/team/link-curto.ts`): 12 caracteres de um
alfabeto sem os que se confundem (~59 bits), guardado só como hash (HMAC com o
segredo do servidor) na linha do convite. Cai no mesmo aceite
(`/team/accept-invite/<token>`), abrir não consome o convite, e ele vale enquanto
o link do e-mail valeria: morre quando o convite vence, é revogado (inclusive ao
marcar a empresa como demonstração) ou reenviado. Aceitar NÃO mata: o aceite do
upstream é repetível, e quem já aceitou e abre de novo cai no mesmo aceite, como
pelo link longo. Na tela, a ação "Copiar link do convite" da lista de
convites (aba Membros) faz o mesmo que `gerar_link`, e a tela Convidar membros
mostra o link do e-mail para copiar logo depois do envio.

### Link para o dono do negócio · operação `compartilhar_paineis`

O link abre, sem usuário nem senha e no celular, os painéis prontos escolhidos de
uma empresa, com o nome dela no topo e só números somados (nenhum nome, telefone
ou conversa de cliente, nem nome de quem é da equipe). Caixinha própria no token
porque o estrago é outro: não dá login a ninguém e não fala com o cliente final,
mas abre o faturamento e a meta a quem tiver o endereço.

| ferramenta | o que faz | reexecução |
|---|---|---|
| `plataforma_garantir_link_do_dono` | cria o link: para quem (rótulo livre, até 120 caracteres), os painéis, o período (`escolhe`, ou fixo em 7, 30, 90 dias ou o mês), se mostra valores em reais, o funil (opcional) e a validade (30, 90 ou 365 dias; padrão 90). Devolve o endereço; quem manda ao dono é uma pessoa | a chave é `para_quem`: link ATIVO com o mesmo nome e o mesmo conteúdo responde `ja_estava`; com outro conteúdo é ajustado no MESMO endereço (`atualizou`) |
| `plataforma_revogar_link_do_dono` | revoga pelo `link_id` ou por `para_quem` (os ativos com esse nome): quem abrir vê "não está disponível". Revogado não volta | revogado de novo responde `ja_estava` |

O link (migration `9031`, `lib/paineis/link.ts`): 24 caracteres do base32 de
Crockford (120 bits), DERIVADOS do id da linha por HMAC com o segredo do servidor;
no banco fica só o hash. Por isso "Copiar link" funciona a qualquer hora e
"Renovar" (do vencido, na tela) mantém o endereço. A página
(`/painel/<token>`) tem teto de 30 aberturas por minuto por IP, responde igual
(404) para link malformado, inexistente, vencido, revogado ou de empresa parada,
não manda dado nenhum para a prévia do WhatsApp, conta e audita cada abertura sem
identificar a pessoa, e usa metadados fixos. Na empresa de demonstração o link
funciona com os dados fictícios e a página avisa que é demonstração.

### As conexões de aplicativo ao MCP da empresa · operação `revogar_conexao_do_mcp` (1.117)

Desde a 1.117 (migration 9390) um aplicativo que não deixa colar chave, como o
ChatGPT, conecta ao `/api/mcp` da empresa pelo OAuth: o administrador da empresa
autoriza na tela do CRM e o aplicativo recebe um token `dsk_` de `api_tokens`
marcado `aud:mcp` (só vale no `/api/mcp`). Cada conexão é uma linha de
`mcp_oauth_concessoes` com o token dela, e a tela de API Tokens a mostra e revoga
como um token. O MCP de plataforma só lê e revoga: não cria conexão (o
consentimento é do administrador da empresa) e não mexe no acesso que "Ler e
alterar" dá ao aplicativo, que é do banco (`fn_mcp_oauth_trocar_codigo`). Caixinha
própria no token porque o estrago é outro: não monta nada e não fala com ninguém,
mas corta um acesso que a empresa deu.

| ferramenta | o que faz | reexecução |
|---|---|---|
| `plataforma_revogar_conexao_do_mcp` | revoga UMA conexão pelo `conexao_id` (de `plataforma_ver_conexoes_do_mcp`): o token fica revogado (`revoked_at`, `revoked_by`, como na tela, e a trilha `token.revoked`) e a concessão marcada `revogada_em` (como `fn_mcp_oauth_desligar`), então o aplicativo para na hora e a renovação é recusada. Recusa a conexão de outra empresa e a que aponta para token sem `aud:mcp` (token à mão nunca é revogado por aqui) | revogada de novo, ou revogada antes na tela, responde `ja_estava` sem escrever |

### O módulo opcional por empresa · operação `gerir_modulo_opcional` (1.118)

Desde a 1.118 (migration 9416, #3868) cada módulo opcional da instalação que o
upstream decide por empresa (`MODULOS_POR_EMPRESA`: banco externo, fluxos de
atendimento, propostas, B2B, setores, avisos, conferir WhatsApp, MCP por agente e
cold call) pode ter a EXCEÇÃO de uma empresa (`organization_modules`). É o módulo do
upstream, como ele é: não é o módulo vendido do fork (`mia_modulos_contratados`,
`plataforma_liberar_modulo`), e as duas camadas convivem (seção 3 do PR #113). Na tela
do upstream só o admin de plataforma decide, então a caixinha é própria: um token que
já tinha `liberar_modulo` não ganha esta em silêncio.

| ferramenta | o que faz | reexecução |
|---|---|---|
| `plataforma_definir_modulo_da_empresa` | `herda` (apaga a exceção: segue a instalação), `desligado` (tira o módulo SÓ desta empresa) ou `ligado`. As regras são as da ação da tela (`updateModuloDaEmpresa`), num espelho com a impressão registrada: a instalação é o teto (ligar o que ela tem desligado é recusado, com o caminho de `/admin/sistema`), o que ainda não se liga é recusado, desligar não apaga dado (religar traz de volta) e a trilha é `organization.modulo_updated` com o de e o para. A lista de capacidades que a tela do agente oferece continua seguindo a instalação (`capacidadesOferecidas` espelha `GET /api/v1/mcp/tools`, que o upstream deixou assim) | o mesmo estado responde `ja_estava` sem escrever nem auditar |

### O preço que a Meta cobra por mensagem · operação `definir_custo_da_meta` (MIA-99)

O preço de CUSTO de cada categoria de mensagem da Meta (`platform_precos_meta`, a tabela da tela
`/admin/custo-da-meta`), que entra no custo de todos os clientes. Desde a 9165 ele tem vigência: o preço
novo vale a partir de agora, e as mensagens de antes continuam ao preço antigo, então um mês fechado não
muda ([`consumo-de-ia.md`](consumo-de-ia.md), seção 9). Caixinha própria no token, e não `definir_preco`:
aquela muda o que UM cliente paga; esta, o custo de TODOS.

| ferramenta | o que faz | reexecução |
|---|---|---|
| `plataforma_definir_precos_da_meta` | grava os preços pedidos (`precos: [{ categoria, centavos_brl }]`, só as categorias que a Meta usa hoje) em `platform_precos_meta`, como o PUT da tela; o gatilho da 9165 fecha a vigência atual e abre a nova. Cada categoria volta com `antes` e `resultado`: `mudou` (vale a partir de agora) ou `primeiro_preco` (a categoria nunca teve preço, e este vale desde sempre). Categoria repetida no pedido é recusada. Não apaga preço, não muda o que o cliente paga e não envia nada | o mesmo preço responde `ja_estava` e não escreve |

### O teto de IA de uma empresa · operação `definir_teto_de_ia` (MIA-309)

O teto mensal de `ai_budgets` (do upstream), por empresa, com os modos `off` (só acompanhar), `avisar`
(aviso na Central ao passar do limiar) e `bloquear` (a IA para de responder no teto). É o freio de
emergência. O teto do PLANO (`cobranca_planos.teto_ia_usd_cents`, nosso) é outro: comercial, e só
para a chamada com a chave da instalação. Os dois valem.

Até a MIA-309 ninguém gravava este teto: o PATCH de `/api/v1/ai/budget` pede um membro da empresa
(`requireRole`) que também seja admin da plataforma fora de suporte (`podeVerCusto`), e ninguém é as
duas coisas. A regra do PATCH saiu para `decidirMudancaDoTeto` (`lib/ai/budget/mudanca-do-teto.ts`), e
a rota e a ferramenta chamam a mesma. Caixinha própria no token, de **dinheiro**: decide quanto a
plataforma gasta com a IA de um cliente e se essa IA para. Marque só no token do Gabriel.

| ferramenta | o que faz | reexecução |
|---|---|---|
| `plataforma_definir_teto_de_ia` | grava o teto em centavos de dólar (`teto_usd_cents`), o `modo` e o limiar do aviso (`limiar_pct`, de 50 a 99); manda só o que muda. As regras da tela: avisar ou bloquear pedem teto de pelo menos US$ 1,00; de `off` não se vai direto para `bloquear` (a recusa ensina a chamar `avisar` antes); armar `bloquear` vale 72 horas depois (`comecar_agora: true` renuncia à carência); voltar de `bloquear` zera a data e fecha os avisos de orçamento abertos na Central (não o do plano). Auditoria com o código da rota (`ai.budget_limit_changed`, `…_enforcement_armed`, `…_enforcement_disarmed`), o antes e o depois dos três campos e `via: "mcp_plataforma"`. Na empresa de demonstração grava igual (nada sai para fora), e o aviso diz que `bloquear` pode calar a IA no meio de uma demonstração. A leitura está em `plataforma_ver_consumo_de_ia` (`teto_de_ia`) | o mesmo estado responde `ja_estava` sem gravar nem auditar |

### A tabela de valores de negociação (MIA-424)

A tabela é do upstream (migration 9386, issue #4612, fatia 1): procedimento a procedimento, o valor de
PARTIDA e o valor LIMITE, em US e em reais (a tabela de credenciamento de uma clínica, por exemplo). As
duas rotas dele (`POST /api/v1/tabelas-de-valores` e `.../{id}/importar`) recusam token com 403 e a tela
ainda não existe; o MCP é o caminho da implantação até lá. A operação mora em
`lib/implantacao/tabela-de-valores.ts`, um ESPELHO das duas rotas (impressão em
`tests/unit/mcp-de-implantacao-espelhos.test.ts`): chama o store do upstream
(`lib/tabela-de-valores/store.ts`) pelo pool do motor, e as linhas pedidas viram a matriz de uma
planilha com cabeçalho fixo, lida pelo MESMO `lerPlanilhaDaTabelaDeValores` da tela. A recusa por linha
(faixa, par, algum valor, valor inválido ou negativo, repetido) é a do leitor do upstream, com o
mesmo código de motivo e a mesma frase; nenhuma conta é refeita no fork.

O roteiro: `plataforma_garantir_tabela_de_valores` com o nome, `plataforma_importar_tabela_de_valores`
com `somente_previa: true` para conferir, a mesma chamada sem ela para gravar, e
`plataforma_ver_tabela_de_valores` com um `codigo` para conferir um procedimento. As ferramentas
estão nas tabelas acima (leitura e montagem). Operação `implantar_configuracao`.

O que fica de fora: a tela, editar ou apagar procedimento, desativar tabela e ligar a tabela ao agente
ou à conversa de negociação (fatia 2 do upstream, #4612, que chega pela fusão). Hoje nenhum agente lê a
tabela. Na empresa de demonstração funciona igual: nada sai para fora.

### Dar baixa em incidente · operação `resolver_incidentes` (MIA-546)

Os incidentes de Admin › Incidentes (`incidents`, do upstream: número caído, backup atrasado, erro de cobrança),
de um cliente ou da própria instalação (`organization_id` nulo, como o do backup). Até a MIA-546 o MCP não lia
nem dava baixa neles. A leitura entrou em `plataforma_ver_saude` (`incidentes_abertos`) e a baixa é a escrita de
`POST /api/v1/admin/incidents/[id]/resolve`. Caixinha própria no token: não muda nada de cliente nenhum e não fala
com ninguém, mas tira da lista um alerta que a Time precisa ver.

| ferramenta | o que faz | reexecução |
|---|---|---|
| `plataforma_resolver_incidente` | marca como resolvido, com a nota (10 a 1000 caracteres), quem deu baixa (o autor do token) e quando, como o botão "Resolver" da tela. A empresa do incidente vem no pedido (`organization_id`, `null` para o da instalação) e filtra a busca e a escrita: o id com a empresa errada é recusado, com o caminho para achar o certo. Mesma auditoria da rota (`incident.resolved`, com a nota, o tipo e a gravidade, e `via: "mcp"`) e o mesmo evento `incident.resolved` no `event_log`. Não conserta o problema, não manda aviso e não reabre | incidente já resolvido responde `ja_estava` com a nota que ficou, sem gravar (a rota responde 409) |

### O disparo de e-mail marketing (.89)

Função do fork, e entra no MCP na mesma versão. Desenho e passo a passo da Amazon em
[`email-marketing.md`](email-marketing.md); a prova está em
`tests/unit/mcp-de-implantacao-email-marketing.test.ts` (a CONTAGEM da lista morou ali
na .89, com 83; desde a .90 mora no teste da cobrança).

**O MCP nunca dispara.** Ele monta tudo e manda o TESTE; quem envia é uma pessoa da
empresa (gestor para cima), na tela da campanha, com a declaração da base legal
assinada por ela. Nenhum arquivo de `lib/mcp-plataforma/` importa a confirmação, a
retomada ou o motor do envio (o teste confere no código-fonte). E o teste pelo MCP vai
SÓ para e-mails da equipe do cliente ou de quem criou o token: um token vazado não
manda e-mail com o domínio do cliente para endereço de fora.

| ferramenta | operação | o que faz | reexecução |
|---|---|---|---|
| `plataforma_verificar_dominio_de_email` | `implantar_configuracao` | cadastra o domínio na Amazon (uma vez) e confere no DNS os seis registros: 3 CNAME de DKIM, o MX e o SPF do subdomínio de retorno (padrão `envio`) e o DMARC. Devolve a tabela para quem cuida do DNS; recusa provedor gratuito | rodar de novo só confere |
| `plataforma_configurar_email_marketing` | `implantar_configuracao` | os remetentes (nome e parte antes do @; um padrão), o "responder para", o rodapé obrigatório (razão social, CNPJ, endereço, motivo, privacidade ou a página padrão, que é rascunho para revisão jurídica), o ritmo, a janela e os dias úteis | campo ausente fica; o mesmo pedido responde `ja_estava` |
| `plataforma_garantir_segmentos` | `implantar_configuracao` | os segmentos salvos (o recorte do Broadcast mais empresa e campanha anterior, com a base legal; interesse legítimo exige `lia_ref`) | pelo nome |
| `plataforma_garantir_modelos_de_email` | `implantar_configuracao` | os modelos do catálogo por segmento de negócio e os escritos à parte | pela chave |
| `plataforma_importar_supressao` | `implantar_configuracao` | os descadastros da ferramenta anterior entram como `importada` e nunca mais recebem | só acrescenta; o repetido é `ja_estava` |
| `plataforma_garantir_textos_de_consentimento` | `implantar_configuracao` | (MIA-609) as versões do texto de consentimento da empresa (o texto revisado por ela, no lugar do padrão, que é rascunho para revisão jurídica): `versao` (código curto), `texto` ({empresa} vira o nome) e `inclui_aviso_de_medicao`. É o POST de `/api/v1/email-marketing/textos` pela mesma função (`versaoDoTextoSchema` e `salvarVersaoDoTexto`, em `lib/email-marketing/consentimentos.ts`), com a mesma porta do módulo e a trilha `email_marketing.texto_de_consentimento_salvo`. Versão não se edita: o código gravado com outro texto, ou arquivado, é recusado com a frase da rota. Recusa item a item. Não arquiva versão | o código da versão; o mesmo texto e a mesma marca de medição respondem `ja_estava`, sem escrita nem trilha |
| `plataforma_importar_consentimentos` | `importar_consentimentos` | aceites com data, ORIGEM (obrigatória), versão do texto e evidência, no contato com aquele e-mail. Quem está na supressão continua fora | o aceite igual não duplica |
| `plataforma_criar_campanha_de_email` | `criar_campanha_de_email` | o RASCUNHO (de um modelo, de um segmento ou com o conteúdo escrito ali), com `campanha_id` edita; com `teste_para` (até 5, da equipe) manda o teste com [TESTE] no assunto, sem cobrar. Devolve a conferência: quem recebe, quem fica de fora e por quê, o plano dia a dia, o custo, o saldo e o que trava. **Não dispara** | cada chamada sem `campanha_id` cria um rascunho |

As duas caixinhas novas do token, e o raio de cada uma: `importar_consentimentos` LIBERA
envio para pessoas (o aceite importado é o que prova o consentimento), e
`criar_campanha_de_email` manda e-mail pelo domínio do cliente (o teste, só para a
equipe). A área nova do checklist (`email_marketing`, em `plataforma_ver_implantacao`) é
opcional sem o módulo e nunca conta o envio como pendência do implantador.

### As campanhas de WhatsApp em rascunho (MIA-547)

Seis rotas que a catraca do MCP (`lib/mcp-plataforma/cobertura-das-rotas.ts`) marcava como
lacuna ganharam ferramenta (dívida 25, item K): `campaigns` (POST) e `campaigns/[id]` (PATCH),
`campaign-templates` (POST) e `campaign-templates/[id]` (PATCH e DELETE),
`campaign-suppressions` (POST) e `campaigns/preview` (POST, não grava). As operações moram em
`lib/implantacao/campanhas-de-whatsapp.ts`, sobre as mesmas funções das rotas
(`criarCampanhaSchema`, `editarCampanhaSchema`, `lerModoDoCanal`, `decidirConteudo`,
`decidirVelocidade`, `gravarPool`, `preverAudiencia`, `hashDoEndereco`), e as seis rotas estão no
teste dos espelhos. A prova está em `tests/unit/mcp-de-implantacao-campanhas-de-whatsapp.test.ts`.

**O MCP nunca dispara.** Ele monta o rascunho; preparar a lista, iniciar, agendar, pausar,
retomar, cancelar, duplicar e testar (`campaigns/[id]/[acao]`) são de uma pessoa da empresa, na
tela (Broadcast › Número por QR, `/app/campaigns/[id]`). Nenhuma das seis rotas agenda envio: o
agendamento é a ação `agendar` da `[acao]`.

**A porta do módulo.** No fork, as rotas de campanha ficam atrás do Broadcast contratado (módulo
`disparador`, `QR_EXIGE_O_MODULO` em `lib/broadcast/canais-do-disparo.ts`). O MCP faz a mesma
pergunta, com as mesmas funções (`moduloExigidoPeloRecurso` e `moduloLiberado`): sem o módulo,
escrever e a prévia recusam ensinando a liberar com `plataforma_liberar_modulo`.

| ferramenta | operação | o que faz | reexecução |
|---|---|---|---|
| `plataforma_garantir_campanhas_de_whatsapp` | `implantar_configuracao` | `campanhas`: o RASCUNHO pelo nome, com `numero` (nome, telefone ou id), `texto` (número por QR) ou `modelo` aprovado (número oficial), `base_legal` (consentimento, ou interesse_legitimo com `referencia_lia`), `publico` (o recorte da tela), o ritmo (intervalo, janela, tetos, `velocidade`, `dividir_em_baloes`), `numeros_extras` do rodízio e `funil`, `etapa` e `agente` de quem responder. As recusas de conteúdo e de velocidade são as da rota, com a frase da tela (rápida e broadcast só com modelo; modelo no QR e texto no oficial recusados). Campanha fora do rascunho é recusada, inclusive o ritmo. `textos_salvos` (os modelos de campanha) pelo nome e `tirar_textos_salvos`. Na demonstração o rascunho é recusado com a frase da trava (não há número); os textos salvos valem | pelo nome (sem acento e sem caixa); dois rascunhos de mesmo nome pedem o `id`; igual é `ja_estava`, sem escrita nem trilha |
| `plataforma_excluir_das_campanhas` | `implantar_configuracao` | põe telefones na lista de exclusão das campanhas (hash do telefone, os 4 últimos dígitos, `source: manual`, o contato conferido na organização) com a trilha `campaign.suppression_added` sem o telefone. Até 200 por chamada | pelo hash: o mesmo telefone, escrito de outro jeito, é `ja_estava` |

A trilha é a da tela: `campaign.created` ao criar (com `via: mcp_plataforma`), nada ao editar o
rascunho (como na rota), e `campaign.suppression_added` ao pôr na lista.

Falta no MCP (cada item com o motivo):

- disparar, pausar, retomar, cancelar, duplicar e testar (`campaigns/[id]/[acao]`): mudam o envio
  e falam com contatos. São dia a dia, na tela (classe `dia_a_dia` na catraca desde a MIA-609);
- o ritmo de uma campanha que já saiu do rascunho: a rota aceita (para desacelerar uma campanha em
  andamento), o MCP não. Só o rascunho se edita pelo MCP;
- tirar número da lista de exclusão (`campaign-suppressions/[id]`, DELETE): quem pediu para sair
  não volta pelo MCP. Fica na tela (classe `fica_na_tela` na catraca desde a MIA-609);
- a campanha de e-mail das Campanhas do upstream (`canal: email`, módulo `campanha_por_email`): o
  e-mail do fork é o e-mail marketing (`plataforma_criar_campanha_de_email`);
- a área no checklist `plataforma_ver_implantacao`: campanha não é passo obrigatório da
  implantação, e a área do e-mail marketing já cobre o disparo opcional.

### O Broadcast oficial em rascunho e a apresentação do produto pela IA (MIA-552)

Três rotas que a catraca do MCP (`lib/mcp-plataforma/cobertura-das-rotas.ts`) marcava como
lacuna ganharam ferramenta (teto da catraca de 195 para 192): `broadcasts` (POST),
`broadcasts/[id]` (PATCH e DELETE) e `products/[id]/ai-presentation` (PATCH). As operações moram
em `lib/implantacao/broadcasts-oficiais.ts` e `lib/implantacao/apresentacao-do-produto.ts`, e as
três rotas estão no teste dos espelhos. O contrato do disparo saiu de dentro das duas rotas para
`lib/broadcast/esquemas.ts`, e rota e MCP usam o mesmo. A prova está em
`tests/unit/mcp-de-implantacao-broadcast-e-apresentacao.test.ts`.

**O MCP nunca dispara nem cobra.** Criar o rascunho lê o saldo e o preço só para AVISAR se dá para
disparar (`podeComecar`, como a tela): nada é reservado, e o débito só nasce no envio. Disparar e
agendar (`broadcasts/[id]/disparar`) são de uma pessoa da empresa, na tela (Broadcast › Número
oficial). Preço por mensagem, saldo e franquia não mudam por aqui.

**A porta do módulo.** As rotas recusam quem não tem o Broadcast contratado (módulo `disparador`);
o MCP pergunta com a mesma função (`moduloLiberado`) e recusa ensinando `plataforma_liberar_modulo`.

**A reexecução.** O filtro (etiquetas, etapas, funil) não fica gravado no disparo, só a lista que
ele produziu. Por isso a segunda chamada compara a LISTA: a mesma gente, com os mesmos valores, é
`ja_estava` sem regravar. Onde o MCP difere da rota de edição: a variável do nome, ao remontar, é a
do pedido ou o padrão da criação (`"1"`), e não a gravada em `valores_padrao` (que a criação nunca
grava, e a tela remonta sem nome). Os valores fixos não se editam, como na tela: a recusa ensina a
tirar e criar de novo.

**A apresentação do produto pela IA** entra como o campo `apresentacao` do item de
`plataforma_garantir_produtos` (vem só o que muda, o resto fica como está) e se lê com
`com_apresentacao` em `plataforma_ver_catalogo`. Pede a apresentação de produtos ligada na empresa
(`settings.catalogo.apresentacao`); desde a MIA-605, ligar é `plataforma_configurar_catalogo`
(`apresentacao_pela_ia: true`), com o ok da empresa: a IA passa a apresentar o catálogo nas conversas. As recusas são as da rota: ligar sem texto, ligar com áudio
que não subiu, ligar com as fotos do catálogo sem foto no produto. Na empresa de demonstração a
apresentação é gravada (é configuração; nada sai de lá).

A trilha é a da tela, com `via: mcp_plataforma`: `broadcast.criado`, `broadcast.editado`,
`broadcast.excluido` e `catalog_product.ai_presentation_updated`.

Falta no MCP (cada item com o motivo):

- disparar e agendar (`broadcasts/[id]/disparar`): gastam o crédito e falam com contatos. São de
  uma pessoa da empresa, na tela (classe `dia_a_dia` na catraca desde a MIA-665);
- a mídia do disparo (`broadcasts/midia`) e o áudio da apresentação
  (`products/[id]/ai-presentation/audio`): os dois são arquivo binário de até 16 MB (a mídia sobe
  para a Meta; o áudio vira nota de voz), que não cabe no JSON de uma chamada de ferramenta. Ficam
  na tela (desde a MIA-616 com a classe `fica_na_tela` na catraca) e sobem pela tela. O DELETE do
  áudio também fica: a rota é uma só, e a classe vale para ela inteira;
- o preço do Broadcast e a franquia: estão no protótipo da MIA-484, com o Gabriel;
- a área no checklist `plataforma_ver_implantacao`: disparo não é passo obrigatório da implantação.

### A cobrança da jornada de assinatura (.90)

Função do fork, e entra no MCP na mesma versão. Desenho e passo a passo para ligar em
[`jornada-de-assinatura.md`](jornada-de-assinatura.md); a prova está em
`tests/unit/mcp-de-implantacao-cobranca.test.ts` (a CONTAGEM da lista mora ali desde a .90:
92, e 94 com a .91). Os valores vão em **reais**; o teto de IA é o único em dólar, e só a plataforma o vê.
Desde a .95, o plano tem o preço por e-mail ao lado do preço do Broadcast (`preco_email`, 9110;
ausente ou `null` = o padrão de R$ 0,02), com as mesmas regras: vale para as empresas do plano
sem preço definido à mão, segue o plano na troca e não muda em plano assinado. A prova está no
mesmo teste e em `tests/unit/preco-do-email-por-plano.test.ts`.

**O MCP não** conecta nem troca a chave do provedor (só pela tela, cifrada), não marca nada
como pago (o pagamento só vem do aviso do provedor e da releitura), não cancela a
assinatura do cliente (é decisão dele, na tela dele), não muda o modo do cadastro (abre ou
fecha a porta da instalação, em `/admin/cadastro`) e não arquiva plano. Com a cobrança
desligada, as escritas recusam com o caminho para ligar.

| ferramenta | operação | o que faz | reexecução |
|---|---|---|---|
| `plataforma_ver_cobranca` | leitura | a cobrança da instalação: ligada ou não, provedor e modo, se o aviso de pagamento chega, a régua, o que falta para a primeira cobrança, os planos (limites, `agentes` desde a MIA-250 D, módulos, preço do Broadcast, preço por e-mail `preco_email` desde a .95 com o `preco_email_padrao`, conversas estimadas, quantas empresas assinam), as empresas por situação, os pacotes de crédito e o modo do cadastro. A chave nunca sai | leitura |
| `plataforma_garantir_planos` | `gerir_planos` | os planos pelo nome (preço, intervalo, teste, pessoas, números, `agentes` de IA desde a MIA-250 D (1 a 1000, null = sem limite; muda também em plano assinado), teto de IA, módulos, preço do Broadcast, preço por e-mail `preco_email` desde a .95, frase e selo, oferecido ou escondido, o do cadastro) e os `pacotes_de_creditos`. Plano assinado não muda de preço nem perde módulo (nem muda o preço do Broadcast ou o por e-mail): a resposta manda arquivar e criar outro. **Campo ausente** (MIA-256): no plano que já existe, fica como está (esquecer `numeros` não tira o limite, esquecer `teste_dias` não volta a 14); o padrão só vale na criação; para tirar um limite, `null`. Não arquiva plano, não muda o preço do setup e não mexe em cupom | pelo nome; o igual volta em `sem_mudanca` |
| `plataforma_listar_assinaturas` | leitura | as empresas por situação, com plano, agendado, origem, fim do teste, o próximo aviso da régua, a suspensão prevista, o link em aberto e os passos feitos; filtro `so_cadastro_proprio` | leitura |
| `plataforma_ver_assinatura` | leitura | uma empresa: plano, situação, datas, a régua ponto a ponto, quem administra (e-mail mascarado), os passos e os módulos com a origem; desde a .95, `precos`: o da mensagem do Broadcast e o por e-mail que valem, em reais, cada um com a origem (`definido_a_mao`, `plano` ou `padrao`) e o definido à mão; desde a MIA-168, `lead_na_time`: o negócio do cadastro no funil MIA - SDR da Time, os momentos (cadastro concluído, teste começou, pagamento confirmado com o valor em BRL) e o erro (`sem_fonte`, `fonte_inexistente`, `recusado`, `falhou`, `sem_etapa:<nome>`), com `configurado` dizendo se `CADASTRO_FONTE_DO_CRM` está no ambiente | leitura |
| `plataforma_atribuir_plano` | `gerir_cobranca` | atribui ou troca o plano como o dono no card Cobrança: a isenta passa a pagar em teste; no teste a troca vale na hora, depois fica para a renovação (plano negociado não paga diferença). Aceita plano escondido. O uso que não cabe vem em `o_que_tirar` (pessoas, números e, desde a MIA-250 D, agentes) | o mesmo plano responde `mudou: false` |
| `plataforma_gerar_link_de_pagamento` | `gerir_cobranca` | o mesmo botão do card: devolve o link em aberto ou cria um; no Asaas, a primeira vez pede o `documento` de quem paga, que vai direto ao Asaas e não fica guardado (nem na auditoria) | devolve o link em aberto |
| `plataforma_ajustar_cobranca` | `gerir_cobranca` | `dar_prazo` (até 60 dias), `isentar` (recusa com assinatura viva no provedor) ou `voltar_a_cobranca` (com o `plano`). Prazo e isenção reativam quem foi suspenso por pagamento | o mesmo pedido regrava a mesma situação (`mudou: false` no isentar) |
| `plataforma_listar_pedidos_de_cadastro` | leitura | os pedidos esperando aprovação: empresa, quem pediu (mascarado), plano escolhido e o que a empresa faz; desde a MIA-168, o `lead_na_time` de cada pedido e `cadastros_na_time` (a variável configurada ou não, e os últimos cadastros cujo lead falhou, só com ids, datas e o erro) | leitura |
| `plataforma_decidir_pedido_de_cadastro` | `decidir_cadastro` | aprova (a empresa nasce no plano escolhido, pelo mesmo caminho do cadastro) ou recusa com o `motivo`, que vai por e-mail a quem pediu | o pedido decidido devolve a decisão anterior |

As caixinhas do token para a cobrança, e o raio de cada uma: `gerir_planos` mexe no preço e nos
módulos de TODO cliente novo (um plano de R$ 5 como padrão do cadastro) e nos pacotes de
crédito, `gerir_cupons` (desde a MIA-256; antes o cupom vinha junto de `gerir_planos`) dá
desconto a qualquer cliente novo (um cupom de 100% sem limite), `gerir_cobranca`
isenta ou troca o plano de qualquer empresa, e `decidir_cadastro` deixa entrar quem a Time
não conferiu, gastando IA no teste. Marque só no token de quem cuida da cobrança.

**O rastro de cada mudança de plano** (MIA-256). Criar e editar plano, pelo MCP ou pelo
painel, grava na auditoria quem, quando, `metadata.antes` e `metadata.depois`, só com os
campos que mudaram (na criação, `antes` é nulo). As linhas:

| ação | tabela | quem grava |
|---|---|---|
| `cobranca.plano_salvo` | `cobranca_planos` (preço, intervalo, teste, limites, teto, oferecido, o do cadastro) | `plataforma_garantir_planos` e a aba Planos (`POST`/`PATCH /api/v1/admin/cobranca/planos`) |
| `planos_mia.planos_garantidos` | `mia_plano_modulos` (módulos, preço do Broadcast e por e-mail, teto de agentes, frase, selo) | `plataforma_garantir_planos` e a página dos módulos dos planos (`PUT /api/v1/admin/planos-mia/[id]`) |
| `planos_mia.pacotes_garantidos` | `mia_pacotes_de_creditos` (os ativos e os desativados) | `plataforma_garantir_planos` |
| `setup.preco_do_plano` | `mia_plano_setup` (antes e depois do preço) | só o painel (`PUT /api/v1/admin/planos-mia/[id]/setup`): o MCP não mexe no setup |

A comparação é `lib/planos-mia/rastro.ts`; a prova, `tests/unit/planos-mia-rastro-e-campo-ausente.test.ts`
(MCP) e `tests/unit/planos-mia-rastro-no-painel.test.ts` (painel).

Três ferramentas de antes crescem: `plataforma_ver_cliente` devolve `cobranca` (plano,
situação, datas) e `modulos_com_origem` (pelo plano, pela Time); `plataforma_criar_cliente`
aceita `plano` (com a cobrança ligada) ou `isenta`, e grava a origem `implantacao`;
`plataforma_liberar_modulo` aceita `crm_b2b`, devolve a origem "pela Time" e avisa quando o
plano já liga o módulo (e quando, tirada a liberação, ele continua ligado pelo plano).
`plataforma_ver_implantacao` não mudou.

### Pessoas, a planilha, o art. 15 e a interface do membro (MIA-553)

As quatro rotas de escrita que a catraca de `cobertura-das-rotas.ts` marcava como
"lacuna" e que a implantação de um cliente vindo de outro sistema pede. Teto da catraca
de 195 para 191.

| rota | ferramenta | operação | o que faz | reexecução |
|---|---|---|---|---|
| `POST /api/v1/imports` | `plataforma_importar_planilha` (nova) | `importar_base` | A planilha da tela Importações (módulo Vendas B2B), em **CSV como texto, até 512 KB e 2.000 linhas por chamada**: cada linha vira a empresa (CNPJ ou nome), a pessoa ligada a ela (com o cargo) e o contato. `previa: true` só classifica e conta. Usa as peças da rota (`parseImportFile`, `previaDaImportacao`, `processCompaniesPeopleImport`) e a trilha `imports.companies_people` com `via: "mcp_plataforma"`, que `plataforma_ver_importacao` lista. XLSX não passa pelo MCP (salve como CSV, ou suba pela tela). Nunca consulta a Receita. Exige Vendas B2B para o cliente (desligado, a recusa aponta `plataforma_definir_modulo_da_empresa` ou `plataforma_importar_contatos`) | pela régua da rota: contato que já existe (celular com ou sem +55 e o 9, ou e-mail pessoal) volta `ja_existe` e não é tocado; empresa pelo CNPJ (sem CNPJ, pelo mesmo nome) é reaproveitada; a segunda chamada só deixa um lote com zero gravadas |
| `POST /api/v1/people` | `plataforma_importar_contatos` (e a planilha) | `importar_base` | No fork a pessoa (`people`) nasce do contato com empresa: o gatilho da 9034 (`fn_mia_nova_pessoa_do_contato`) cria a pessoa e o vínculo com cargo, setor, papel e principal. Não precisou de ferramenta nem de campo novo; a descrição de `plataforma_importar_contatos` passou a dizer isso. Pessoa sem telefone e sem e-mail não entra (a rota aceita, de propósito o MCP não: seria cadastro órfão, a mesma régua da planilha) | a de `plataforma_importar_contatos` |
| `PATCH /api/v1/settings/art15` | `plataforma_configurar_empresa`, campo `art15` | `implantar_configuracao` | As alíneas a), c) e d) do art. 15.º do RGPD que o relatório de acesso imprime em nome do cliente. A ferramenta grava SÓ o texto que veio no pedido, nunca preenche nem sugere; a descrição diz que o dado vem do cliente. Vazio ou `null` apaga (o relatório volta a "não informado pelo controlador"). Trilha `org.art15_updated`, como a rota. Empresa no Brasil grava e recebe o aviso de que a tela só mostra o cartão fora do Brasil. A leitura é `cliente.settings.art15` em `plataforma_ver_cliente` | só as alíneas que vieram mudam; o mesmo texto responde `ja_estava` sem escrever |
| `PATCH /api/v1/team/[user_id]/interface` | `plataforma_definir_tela_inicial`, campo `menu` (com `pessoa`) | `implantar_configuracao` | O menu da pessoa (`preset` e `destinos` no vínculo), montado como o `InterfaceEditor`: a lista guarda o preset que estava e a tela inicial sobrevive. Com `tela` junto, a tela é conferida contra o menu NOVO. Trilha `team.interface_changed`. A leitura é `menu` de cada membro na seção `equipe` de `plataforma_ver_configuracao`. O menu da EMPRESA não tem rota (é a ação da tela de Configurações) e segue fora | o mesmo menu responde `ja_estava` sem escrever |

Nenhuma das quatro envia mensagem: na empresa de demonstração valem como em qualquer outra
(o teste cobre). Fora de propósito, na mesma ronda: `contacts/import/agenda` (lê a agenda do
celular pareado do cliente), `settings/sons` (arquivo de áudio) e `cadencias/**` (esperam a
MIA-20).

### O funil de cold call e o grupo interno de avisos (MIA-562)

As duas últimas rotas de escrita de montagem que a catraca de `cobertura-das-rotas.ts` marcava
como "lacuna" sem decisão pendente (ronda de 03/12). Teto da catraca de 195 para 193.

| rota | classe | o que faz | reexecução |
|---|---|---|---|
| `POST` e `PATCH /api/v1/cold-call` | ferramenta `plataforma_garantir_cold_call` (nova, `implantar_configuracao`) | Cria o funil de cold call (o funil comum marcado em `settings.cold_call`, com as sete etapas e os motivos de perda que os resultados da ligação gravam) e troca o roteiro. Não é campo de `plataforma_garantir_funil` porque lá as etapas são do pedido, e aqui são fixas: a fila e os botões de resultado andam pelo slug delas. A rota é do upstream e não foi mexida; `lib/implantacao/cold-call.ts` é ESPELHO dela, com a régua de `lib/cold-call/regras.ts` (e a impressão da rota em `mcp-de-implantacao-espelhos.test.ts`). O roteiro é texto da equipe do cliente: a ferramenta grava só o que vier em `roteiro` e nunca escreve roteiro; sem o campo, o funil novo nasce com o roteiro padrão do sistema (o mesmo da tela) e o que já existe não muda. A trava do módulo pergunta pela instalação E pela empresa (a rota só pela instalação): desligado na instalação, a recusa aponta `/admin/sistema`; desligado só na empresa, aponta `plataforma_definir_modulo_da_empresa`. Trilhas `pipeline.created` e `cold_call.script_updated`, como a rota. A leitura é `cold_call` em `plataforma_ver_funis` | empresa que já tem o funil responde `ja_estava` e não cria outro; roteiro igual ao gravado responde `ja_estava` sem escrever |
| `PUT /api/v1/admin/numero-de-avisos/report` | `fica_na_tela` | O grupo INTERNO da plataforma (crédito de IA acabando, número caído, resumo do dia), o limite do saldo e o resumo diário. Fica pelo mesmo motivo da irmã `admin/numero-de-avisos/grupo` (seção 4): o grupo é escolhido da lista que o número de avisos enxerga, na mesma tela, e um id errado manda dado da plataforma para o lugar errado | |

`cold-call/resultado` continua `dia_a_dia`. Nenhuma das duas envia mensagem: na empresa de
demonstração a ferramenta vale como em qualquer outra (o teste cobre). Prova:
`tests/unit/mcp-de-implantacao-cold-call.test.ts`.

### A fatia IA da catraca do MCP (MIA-602)

Dívida 25 da MIA-137, fatia IA: as 13 rotas de escrita de `app/api/v1/ai/` que estavam em
`AINDA_SEM_CLASSE` (`lib/mcp-plataforma/cobertura-das-rotas.ts`) ganharam classe, e a lista
congelada foi de 161 para 148. Cinco viraram ferramenta, porque a implantação as usa no meio do
caminho; as outras ficam na tela ou são do dia a dia, cada uma com o motivo no mapa. Nenhuma ficou
`pendente`. As ferramentas moram em `lib/mcp-plataforma/ferramentas/configuracao-da-ia.ts`, e a
prova está em `tests/unit/mcp-de-implantacao-configuracao-da-ia.test.ts`.

| rota | classe | por quê |
|---|---|---|
| `ai/agents/[id]/proposals/[pid]/apply` | fica na tela | aplicar proposta do aprendizado publica versão nova do agente, e a rota a declara o gate humano; a proposta só nasce de conversas reais, depois da implantação |
| `ai/agents/[id]/reconcile` | fica na tela | conserto do agente legado (anterior às versões) que nunca foi ao ar; o agente da implantação nasce com versão |
| `ai/agents/[id]/versions/[vid]/test` | `plataforma_testar_agente` | testar o rascunho antes de publicar é o passo 14 do roteiro |
| `ai/followup-flows/[id]/rollback` | fica na tela | voltar fluxo a uma versão anterior é conserto depois do uso; na implantação o fluxo é refeito e publicado |
| `ai/knowledge/busca` | dia a dia | o operador pergunta ao acervo e a pergunta vira métrica; a implantação confere a base pelo teste do agente |
| `ai/knowledge/provedor` | fica na tela | a família da base é escolha de IA (MIA-262), exige a chave da família e refaz a base inteira |
| `ai/pacing/teto-de-respostas` | `plataforma_configurar_respostas_da_ia` | o teto por empresa que a 1.119 trouxe e que estava em "Falta no MCP" |
| `ai/skills/[name]/install` | `plataforma_instalar_skill` | a recusa de `skills_por_etiqueta` mandava uma pessoa instalar na tela |
| `ai/skills/[name]/restore` | fica na tela | voltar skill a uma versão anterior é conserto depois do uso, no histórico da tela |
| `ai/skills/import` | fica na tela | o pacote é um .zip por formulário, que não cabe no JSON de uma chamada (o motivo do `broadcasts/midia`) |
| `ai/style-adjustments` | `plataforma_configurar_respostas_da_ia` | o estilo do texto da IA é escolha da implantação |
| `ai/voz` | `plataforma_configurar_respostas_da_ia` | sem voice_id, o agente com áudio ligado responde em texto: a implantação que liga o áudio precisa gravar a voz |
| `ai/voz/preview` | fica na tela | a prévia é áudio para uma pessoa ouvir, e cada uma é síntese paga |

**O que não mudou.** Nenhuma regra de IA nem o que o cliente vê: as gravações são espelhos das
rotas (a mesma chave, os mesmos limites, a mesma trilha, com `via: "mcp_plataforma"`), e o teste
do agente é a mesma função da tela. As quatro rotas espelhadas (teto, estilo, voz e instalar
skill) estão na cerca dos espelhos. O MCP não escolhe o modelo de voz nem toca chave de
provedor, e `ai/providers` e `ai/credentials` seguem como estavam.

**Onde o MCP difere da rota, a favor de quem implanta.** Pedido igual ao gravado responde
`ja_estava` sem escrever. Instalar uma skill que a empresa já tem não copia o catálogo por cima
(a rota copia, e desfaz a edição da empresa). A voz grava só o voice_id, e o modelo gravado fica.

**Os dois tetos.** O teto de respostas por empresa (o do upstream, 20 em 60 min e 60 min de
pausa, por padrão) e o teto da trava de robô (o do fork, 30 em 60 min) convivem desde a fusão da
1.119, enquanto a seção 3.1 do PR #119 não é decidida. O menor para a IA primeiro. Por isso
`plataforma_ver_respostas_da_ia` mostra os dois lado a lado, e a descrição de
`plataforma_configurar_respostas_da_ia` avisa que subir só um não deixa a IA responder mais que o
outro.

### A fatia configuração da empresa da catraca do MCP (MIA-605)

Dívida 25 da MIA-137, fatia configuração da empresa: as 19 rotas de escrita de `settings`, `team` e
`extensions` que estavam em `AINDA_SEM_CLASSE` (`lib/mcp-plataforma/cobertura-das-rotas.ts`)
ganharam classe, e a lista congelada foi de 148 para 129. Três ferramentas novas cobrem sete delas,
porque a implantação as usa no primeiro dia e as ferramentas de hoje paravam mandando uma pessoa
clicar: `plataforma_ajustar_equipe` (operação `convidar_equipe`), `plataforma_configurar_propostas`
e `plataforma_configurar_catalogo` (as duas em `implantar_configuracao`). Moram em
`lib/mcp-plataforma/ferramentas/configuracao-da-empresa.ts`, a regra em
`lib/implantacao/ajustes-da-equipe.ts` e `lib/implantacao/propostas-e-catalogo.ts`, e a prova em
`tests/unit/mcp-de-implantacao-configuracao-da-empresa.test.ts`. Uma ficou `pendente`, com a tarefa
que decide.

| rota | classe | por quê |
|---|---|---|
| `settings/campanhas` | fica na tela | os padrões de campanha só pré-preenchem o formulário de campanha nova (o único leitor fora da rota é `hooks/campanhas/useConfiguracao.ts`); o rascunho do MCP já grava o ritmo de cada campanha |
| `settings/catalogo` | `plataforma_configurar_catalogo` | a apresentação do produto pela IA (MIA-552) era recusada com a capacidade desligada, e ligar só pela tela |
| `settings/links-de-contato` | pendente, MIA-410 | o campo `links_de_contato` de `plataforma_configurar_empresa` está no #202, que parte da fusão do #195 |
| `settings/proposals` | `plataforma_configurar_propostas` | as três ferramentas de modelo de proposta recusavam com "Ligue em Configurações › Propostas" |
| `settings/prospeccao` | fica na tela | a voz e o vocabulário da campanha de prospecção, que o MCP não monta (1.120 e 1.124); o texto da abordagem é do cliente |
| `settings/sons` | fica na tela | o som do aviso é um arquivo de áudio por formulário, que não cabe no JSON de uma chamada |
| `team/[user_id]` | `plataforma_ajustar_equipe` | trocar o papel (o dono convidado como atendente) |
| `team/[user_id]/role` | `plataforma_ajustar_equipe` | o apelido da mesma troca de papel |
| `team/[user_id]/revoke` | `plataforma_ajustar_equipe` | tirar o acesso de quem não fica, com confirmação na entrada |
| `team/[user_id]/reactivate` | `plataforma_ajustar_equipe` | o desfazer da revogação |
| `team/invites/[id]/revoke` | `plataforma_ajustar_equipe` | cancelar o convite do e-mail digitado errado, com confirmação na entrada |
| `extensions/[id]/configuration` | fica na tela | só de sessão de quem administra a empresa, por desenho do upstream (spec 33), e nenhuma implantação instala módulo conectado |
| `extensions/[id]/consentimento` | fica na tela | consentir que um módulo de terceiro leia áreas do CRM é ato de quem administra a empresa; o MCP não consente em nome do cliente |
| `extensions/[id]/remove` | fica na tela | ato do administrador da instalação, com MFA, que vale para todas as empresas |
| `extensions/[id]/revert` | fica na tela | idem |
| `extensions/[id]/switch` | fica na tela | idem |
| `extensions/catalogs` | fica na tela | idem, e o catálogo é um arquivo assinado de até 512 KB |
| `extensions/install` | fica na tela | idem: baixa e instala o pacote de um módulo de terceiro |
| `extensions/operations/[id]/cancel` | fica na tela | idem |

**O que não mudou.** Nenhuma das 19 rotas nem o que o cliente vê: as ferramentas são espelhos das
rotas (a mesma linha, as mesmas regras, a mesma trilha, com `via: "mcp_plataforma"`), e as seis rotas
espelhadas entraram na cerca dos espelhos. Nenhuma credencial passou pelo MCP (`extensions/token`,
`extensions/[id]/segredo` e `extensions/[id]/contexto` seguem `credencial`).

**Onde o MCP difere da rota, a favor de quem implanta.** Revogar e cancelar convite pedem
`confirmar_tirar_acesso: true`; sem ela a recusa mostra o que mudaria. A pessoa é o e-mail, não o id.
O pedido da equipe é conferido inteiro antes da primeira escrita (a exceção é o limite de pessoas do
plano, que o banco confere a cada acesso devolvido). Em Propostas vem só o que muda, e o trio que a
tela sempre manda (ligada, validade, condições) é gravado com o valor que ela já mostrava. Pedido
igual ao gravado responde `ja_estava` sem escrever.

**As recusas que mudaram.** "Propostas desligadas" (importar, ver e ajustar modelo) e "apresentação
desligada" (`plataforma_garantir_produtos`) passaram a apontar a ferramenta que liga, e a área
`modelos_de_proposta` de `plataforma_ver_importacao` passou o item de "só pela tela" para "falta".

### Recusas

Uma recusa diz o campo, o que era esperado e mostra um exemplo que passa. Campo
desconhecido é recusado pelo nome (`etapa` no lugar de `etapas` não é ignorado
em silêncio). Operação que o token não tem é recusada antes de olhar o pedido, e
a recusa diz qual operação pedir.

### A empresa de demonstração

Na empresa de demonstração a montagem funciona inteira (é assim que ela é
preenchida), e nada sai para os contatos nem para fora: modelo oficial do
WhatsApp e automação ligada com webhook ou aviso de grupo são recusados com a
frase da trava, inclusive quando o webhook ou o aviso está entre as opções do passo
"a IA decide" (a trava do banco alcança esse caso desde a 9021, e a ferramenta de
ligar explica antes de chegar ao banco). **O convite de equipe é a exceção** (migration `9020`):
`plataforma_convidar_pessoas` funciona nela como em qualquer empresa, porque
fala com uma pessoa de verdade que quem administra escolheu, e a resposta avisa
que quem aceitar vai ver dados fictícios. É o jeito de dar acesso a quem ainda
não tem login; `emails_de_acesso`, em `plataforma_criar_demonstracao` e
`plataforma_reaplicar_demonstracao`, continua incluindo sem convite quem já tem.
Ela não tem número de
WhatsApp conectado, então nenhum agente é publicado lá. As regras de conversão
podem ser gravadas e ligadas nela, e nada é enviado, porque a conexão de
conversões ligada não existe lá: a resposta da ferramenta avisa.

### Documentos e obrigações

Três ferramentas, descritas em [`docs/fork/obrigacoes.md`](obrigacoes.md), seção 8.
Duas estão nas tabelas acima (`plataforma_ver_obrigacoes` e
`plataforma_garantir_tipos_de_obrigacao`). A terceira grava em lote e pede a
operação da migração:

| ferramenta | operação | o que faz | chave natural | teto por chamada |
|---|---|---|---|---|
| `plataforma_garantir_obrigacoes` | `importar_base` | cria ou atualiza os itens (documentos e atividades recorrentes) de um cliente; serve para a implantação e para migrar a planilha de vencimentos. A situação não é informada: mandam-se as datas. Não envia nada e não dispara aviso atrasado | tipo + a quem o item está ligado | 100 itens |

Os avisos são regras de automação: os cinco gatilhos `obrigacao.*` aparecem em
`plataforma_listar_modelos` (seção `automacoes`, com a configuração de cada um) e
são aceitos por `plataforma_garantir_automacao`. O checklist tem a área
`obrigacoes`, opcional: ela nunca entra em "falta".

### Catálogo financeiro, modelo de proposta, tipo de obrigação e título da agenda (MIA-539)

Quatro rotas que a catraca do MCP (`lib/mcp-plataforma/cobertura-das-rotas.ts`) marcava como
lacuna ganharam ferramenta (dívida 25): `financeiro/catalogo/[tipo]`
(`plataforma_garantir_catalogo_financeiro` e `plataforma_ver_catalogo_financeiro`),
`settings/proposal-templates/[slug]` (`plataforma_ajustar_modelo_de_proposta` e
`plataforma_ver_modelos_de_proposta`), `obrigacoes/tipos/[id]` (`tirar` na
`plataforma_garantir_tipos_de_obrigacao`) e `settings/agenda-apresentacao` (`titulo_da_agenda` na
`plataforma_garantir_tipos_de_agendamento`). As quatro rotas estão no teste dos espelhos.

A regra de apagar foi a da tarefa: tirar só pelo que a rota já recusa. Tirar tipo de obrigação
entrou porque a rota ARQUIVA e nada em uso quebra (o item guarda as próprias regras, e o nome
pode voltar). Os outros dois ficaram de fora.

Falta no MCP (cada item com o motivo):

- inativar conta, forma de pagamento ou plano de contas (`DELETE` de `financeiro/catalogo/[tipo]`):
  a rota inativa sem conferir se o item está em uso (a forma de pagamento ativa que aponta para a
  conta, a recorrência que usa o plano) e não tem volta pela API, porque o `PATCH` não reativa.
  Fica na tela, em Financeiro › Catálogo. Para pôr no MCP, a rota precisa antes recusar o item em
  uso (ou o `PATCH` aceitar reativar);
- desativar um modelo de proposta (`DELETE` de `settings/proposal-templates/[slug]`): a rota
  desativa a cópia da empresa sem conferir as propostas que ainda usam o modelo. A proposta em
  rascunho monta o documento pelo slug na hora (`resolverModelo`): com o modelo da empresa
  desativado, ela fica sem documento (o modelo personalizado cai no pronto da plataforma, que não
  quebra). Fica na tela até a rota recusar o modelo da empresa em uso;
- a regra de comissão e o lançamento recorrente, da mesma rota do catálogo: a primeira é do módulo
  `financeiro` (comanda) e o segundo gera lançamento todo mês. Ficam para pedido próprio;
- ocultar e mostrar um modelo pronto (`POST` de `settings/proposal-templates`, ações `ocultar` e
  `mostrar`): a rota já está classificada pela importação, e nenhuma implantação pediu.

### O que chegou do upstream 1.70 a 1.73

A regra é: função nova ou alterada do sistema chega ao MCP na mesma versão,
inclusive a que vem do upstream. Cada novidade de configuração da 1.70 à 1.73 foi
conferida no código. A prova de cada linha está em
`tests/unit/mcp-de-implantacao-novidades-do-upstream.test.ts`.

| novidade do upstream | versão | como o MCP alcança | operação |
|---|---|---|---|
| Aviso configurável para quem escreve fora do horário de atendimento | 1.72 | campo novo `aviso_fora_do_horario` em `plataforma_garantir_agente`. Desde a .85 só vale no agente que ainda tem o horário ANTIGO gravado pela tela: com o horário da IA é recusado (ver "O horário de atendimento da IA (.85)") | `implantar_configuracao` |
| Limiar de sentimento do agente | 1.71 | campo novo `limiar_de_sentimento` em `plataforma_garantir_agente`. É do cadastro, e vale na hora | `implantar_configuracao` |
| Agente criado sem versão nasce com rascunho v1 | 1.73 | já alcançava: o espelho usa a mesma receita da rota (`mcpAgentDraftRecords`) | `implantar_configuracao` |
| Cada intenção do roteador leva o negócio para o funil de destino | 1.73 | ferramentas novas `plataforma_garantir_roteador` (com `destino` por intenção) e `plataforma_ligar_roteador` | `implantar_configuracao` e `colocar_no_ar` |
| Janela de esfriando editável por etapa | 1.70 | `prazo_esperado_horas` de `plataforma_garantir_funil` passou a gravar pela operação da tela de etapas, com a régua dela (1 a 8760 horas inteiras) | `implantar_configuracao` |
| Régua de campos obrigatórios valendo também na criação do negócio | 1.73 | já alcançava: `campos[].obrigatorio_em` de `plataforma_garantir_funil`. A importação de negócios segue isenta, como a captação | `implantar_configuracao` |
| Caixas "mover lead no funil" e "editar tag do lead" no follow-up | 1.70 | campos novos `mover_no_funil` e `etiquetar` em `plataforma_garantir_followup`. A publicação valida as caixas pela régua do upstream | `implantar_configuracao` |
| Gatilho de silêncio: teto do silêncio e pausa antes de recomeçar | 1.70 | campos novos `silencio_maximo_minutos`, `pausa_para_recomecar_minutos` e `pausa_conta_do_ultimo_envio` em `plataforma_garantir_followup` | `implantar_configuracao` |
| Catálogo editável pela tela, com `descricao` e `ativo` | 1.73 | já alcançava: `plataforma_garantir_produtos` grava os dois e `plataforma_ver_catalogo` devolve. O produto que entra pela ferramenta abre editável na tela nova (ver a seção 5) | `implantar_configuracao` |
| Webhook de saída com os gatilhos de ganho, perda, reabertura e troca de responsável | 1.71 | já alcançava: `plataforma_garantir_automacao` aceita os quatro gatilhos (a lista vem do upstream) e recusa, com a frase dele, a ação que fecharia laço | `implantar_configuracao` |
| Campos do formulário nas mensagens das automações (`{{servico}}`) | 1.70 | já alcançava: o texto da ação vai como veio. `plataforma_listar_modelos` ensina as marcações | `implantar_configuracao` |
| Mensagem mostra quem fala (atendente ou IA) em negrito | 1.70 | campo novo `assinatura` em `plataforma_configurar_atendimento` | `implantar_configuracao` |
| Distribuição por menor carga | 1.70 | `modo: "load"` em `plataforma_configurar_atendimento` (a lista de modos vem do upstream) | `implantar_configuracao` |
| Quanto a IA espera depois de uma resposta pelo celular | 1.70 | campo novo `ia_espera_apos_resposta_pelo_celular_minutos` em `plataforma_configurar_atendimento` | `implantar_configuracao` |
| Cadastrar como campo do lead o campo que o formulário mandou | 1.70 | já alcançava: `campos` de `plataforma_garantir_funil` grava pela mesma função do botão da tela | `implantar_configuracao` |
| Regras por etapa da Meta (a régua do upstream) | 1.70 | já alcançava desde a .72: `plataforma_garantir_conversoes_da_meta` e `plataforma_ligar_conversoes` | `implantar_configuracao` e `colocar_no_ar` |
| ID da Página (ou da conta do WhatsApp Business) para a venda de clique-para-WhatsApp | 1.70 | só leitura: `plataforma_ver_conversoes` e o checklist dizem se está preenchido. Preencher fica com a pessoa (seção 4) | leitura |
| Valor da venda lido da conversa quando o negócio está sem valor | 1.70 | nada a configurar: é automático | |

O que dessas versões fica com a pessoa está na seção 4, com o motivo.

### O que chegou do upstream 1.74 a 1.80 (.76)

Mesma regra, na fusão da v1.80. Cada novidade de configuração foi conferida no
código. A prova de cada linha está em
`tests/unit/mcp-de-implantacao-novidades-do-upstream-180.test.ts` (e a do dono do
contato em `tests/unit/mcp-de-migracao-contatos.test.ts` e
`tests/invariants/dono-do-contato-pela-plataforma.test.ts`).

| novidade do upstream | versão | como o MCP alcança | operação |
|---|---|---|---|
| Interruptor da limpeza automática de mídia antiga (0557) | 1.74 | campo novo `limpeza_automatica_de_midia` em `plataforma_configurar_empresa`, pela régua da tela (`tenantSchema`); a leitura em `plataforma_ver_cliente` e no checklist | `implantar_configuracao` |
| O passo "a IA decide" das automações (`ai_decide`) | 1.74 | `plataforma_garantir_automacao` aceita `ai_decide`; a ação de cada opção passa pelas mesmas conferências das de primeiro nível; a regra só nasce com `custo_de_token: true` | `implantar_configuracao` |
| Freio da empresa para o passo "a IA decide" | 1.76 | campo novo `ia_decide_nas_automacoes` em `plataforma_configurar_atendimento`, com a mescla e a auditoria da tela | `implantar_configuracao` |
| Planos de tarefa e a ação "aplicar um plano de tarefas" | 1.77 | ferramenta nova `plataforma_garantir_planos_de_tarefa`; `apply_task_plan` em `plataforma_garantir_automacao`, com o plano conferido | `implantar_configuracao` |
| Etiqueta da automação gravada no contato (`add_tag` com `destino`) | 1.80 | já alcançava: o schema do upstream valida; `plataforma_listar_modelos` ensina | `implantar_configuracao` |
| Regra recortada por fonte de formulário (`webhook_source_id`) | 1.78 | a fonte é conferida contra a empresa, com a frase da rota | `implantar_configuracao` |
| Funil e etapa nos gatilhos de tempo (sem se perder ao salvar) | 1.79 | já gravava a configuração inteira; os ids passam a ser conferidos contra a empresa | `implantar_configuracao` |
| Passagem para uma pessoa por assunto jurídico, por agente (0616) | 1.79 | campo novo `passagem_por_assunto_juridico` em `plataforma_garantir_agente` (do rascunho); a publicação deixa `ai_agent.legal_handoff_changed` com o autor do token | `implantar_configuracao` |
| Bloqueio de afirmação clínica (camada de segurança da empresa) | 1.74 | campo novo `bloquear_afirmacao_clinica` em `plataforma_garantir_agente`; vale para todos os agentes da empresa, na hora | `implantar_configuracao` |
| Janela de contexto do classificador do roteador | 1.74 | campo novo `mensagens_de_contexto` em `plataforma_garantir_roteador`; roteador novo nasce com 8, como na rota | `implantar_configuracao` |
| Dias da semana da prospecção por conexão (0642) | 1.80 | ferramenta nova `plataforma_configurar_canal` (`dias_da_prospeccao`) | `implantar_configuracao` |
| Guardar o histórico do número (QR Code) | 1.74 | `plataforma_configurar_canal` (`guardar_historico`), pela função da tela; desligar pede confirmação escrita | `implantar_configuracao` |
| Pausa agendada de conexões (0626) | 1.79 | `plataforma_configurar_canal` (`pausa_agendada` e `cancelar_pausa_agendada`), com as recusas da rota | `implantar_configuracao` |
| Perguntas do formulário por fonte (0595) | 1.78 | ferramenta nova `plataforma_garantir_fonte_de_formulario` (`perguntas`) | `implantar_configuracao` |
| Autorizar o atendimento por IA a partir do formulário (0577) | 1.76 | `plataforma_garantir_fonte_de_formulario` (`autorizar_ia_na_captura`); exige a assinatura, que fica com a pessoa | `implantar_configuracao` |
| Coluna que identifica o cliente no banco externo (0558) | 1.74 | ferramenta nova `plataforma_configurar_banco_externo`; recusa com o módulo da instalação desligado | `implantar_configuracao` |
| O vendedor dono do contato, a "carteira do cliente" do upstream (0622) | 1.79 | campo novo `vendedor_responsavel` em `plataforma_importar_contatos`, gravado pela função do fork da migration `9022` (a porta do upstream exige gerente membro como ator) | `importar_base` |
| Chave do CPF semeada no banco (0597) | 1.78 | `plataforma_ver_saude` diz sim ou não (`chave_do_cpf`), sem nunca devolver o valor | leitura |
| Paleta das etiquetas com o verde e o vermelho mais escuros | 1.74 | já alcançava: a cor antiga é lida como a nova pela mesma régua da tela | `implantar_configuracao` |
| Limite de assentos do plano no convite (cobrança do revendedor) | 1.78 | `plataforma_convidar_pessoas` faz a mesma conta da rota e recusa com a mesma frase; com a cobrança desligada, não há limite | `convidar_equipe` |

### O que chegou do upstream 1.81 a 1.83 (.81)

Mesma regra, na fusão da v1.83. A prova de cada linha está em
`tests/unit/mcp-de-implantacao-novidades-do-upstream-183.test.ts` (que também guarda
a contagem: 68).

| novidade do upstream | versão | como o MCP alcança | operação |
|---|---|---|---|
| Canal do lembrete por tipo (`calendar_event_types.reminder_channel_session_id`) | 1.83 | campo novo `canal_do_lembrete` em `plataforma_garantir_tipos_de_agendamento`, conferido pela régua da rota (`canalDoLembreteValido`); aviso de remetente ambíguo com 2+ números; a leitura devolve `canal_do_lembrete_id` | `implantar_configuracao` |
| Atendentes mexem na agenda dos colegas (`settings.colegas_podem_mexer_na_agenda`) | 1.80/1.81 | campo novo `colegas_podem_mexer_na_agenda` em `plataforma_configurar_atendimento` (a função do upstream exige sessão com MFA: o espelho grava a mesma chave de topo pelo servidor, com a mesma auditoria) | `implantar_configuracao` |
| Google Meet com acesso aberto (`settings.google_meet_acesso_aberto`, 0648) | 1.81 | campo novo `google_meet_com_acesso_aberto` em `plataforma_configurar_atendimento`, pelo mesmo caminho | `implantar_configuracao` |
| Fontes liberadas do banco externo (`source_mode`, `sources`, 0618) | 1.81 | campo novo `fontes_liberadas` em `plataforma_configurar_banco_externo`, conferido por `atualizarFontesSchema` | `implantar_configuracao` |
| Servidor MCP externo (`settings.mcp_externo`, chave cifrada da 0580) | 1.83 | ferramenta NOVA `plataforma_configurar_servidor_mcp_externo`; campo novo `servidor_mcp_externo` em `plataforma_garantir_agente` (`ferramentas` vira `tool_ids` `mcp_externo:*`; `no_atendimento` vira `ai_agents.config.mcp_externo_no_atendimento`). As duas recusam a empresa de demonstração | `implantar_configuracao` |
| "Sempre atendimento humano" (`contacts.ai_opt_out`, 0624) | 1.81 | campo novo `sempre_atendimento_humano` em `plataforma_importar_contatos` (só liga, como o opt-out), com a auditoria `contacts.always_human_marked` | `importar_base` |
| Ação `send_email`, `start_message_flow.config.surface`, gatilhos `contact.phone_added` e a continuação no `lead.won` | 1.81 | `send_email` em `TIPOS_DE_ACAO`; `plataforma_listar_modelos` ensina o formato do e-mail, a `surface` do fluxo de atendimento, o gatilho do telefone ganho e a exceção do ganho; a regra com e-mail não liga na demonstração | `implantar_configuracao` |
| Campo condicional do funil (`settings.fields[].mostrar_quando`, #2728) | 1.81 | campo novo `mostrar_quando` nos `campos` de `plataforma_garantir_funil` (o campo de quem depende tem de existir; `null` tira) | `implantar_configuracao` |
| Nome interno da conexão (`channel_sessions.display_name`) e ajuste da pausa agendada (PATCH de `channel-schedules`) | 1.81 | campos novos `nome_interno` e `ajustar_pausa_agendada` em `plataforma_configurar_canal` | `implantar_configuracao` |
| Resposta pronta com imagens (`message_templates.midias`, até 5, bucket privado) | 1.81 | campo novo `imagens` em `plataforma_garantir_respostas_prontas` | `implantar_configuracao` |
| Par (provedor, modelo) recusado antes de gravar (#2955) | 1.83 | `plataforma_garantir_agente` confere o par que a plataforma escolheu pela mesma régua (`validarParProvedorModelo`) e recusa com "Nada foi criado" | `implantar_configuracao` |

Ficou de fora desta fusão, por decisão: o agente em vários números
(`ai_agent_version_channels`, 0665), que o upstream ainda não usa na execução.

### O que chegou do upstream 1.84 (.82)

Mesma regra, na fusão da v1.84. A prova de cada linha está em
`tests/unit/mcp-de-implantacao-novidades-do-upstream-184.test.ts` (que agora
guarda a contagem: 68, nenhuma ferramenta nova).

| novidade do upstream | versão | como o MCP alcança | operação |
|---|---|---|---|
| Fonte de webhook atualiza o card quando a integração reenvia o mesmo cadastro (`webhook_sources.update_existing_lead_on_capture`, 0683, #2316) | 1.84 | campo novo `atualizar_card_no_reenvio` em `plataforma_garantir_fonte_de_formulario`: só no ajuste (fonte nova não nasce com ela, como na rota), recusa sem a assinatura com a frase própria da opção (`opcaoSemAssinatura`, a régua da rota), avisa que a edição manual do card pode ser sobrescrita; a leitura (`plataforma_ver_configuracao`, seção `fontes_de_formulario`) devolve a opção | `implantar_configuracao` |
| Escolher o país sugere o fuso dele (`perfilDoPais().fusoDoSugerido`, #2347) | 1.84 | `plataforma_configurar_empresa`: `pais` NOVO sem `fuso` leva o fuso sugerido, com aviso; `fuso` junto vence; o mesmo país não mexe no fuso | `implantar_configuracao` |
| A visibilidade do atendente também decide o que ele assume e transfere (0667) | 1.84 | já alcançava: `visibilidade` de `plataforma_configurar_atendimento`; a descrição ensina o efeito novo | `implantar_configuracao` |
| Agente pausado não cala o número quando há outro agente no ar nele | 1.84 | já alcançava: `plataforma_pausar_agente`; a descrição ensina que outro agente no ar no mesmo número passa a responder | `colocar_no_ar` |
| Publicação do follow-up recusa a cadência linear que o motor não terminaria (`max_engine_steps_exceeded`) e conta só o que o cliente sente | 1.84 | já alcançava: `plataforma_publicar_followup` publica pela régua do upstream (`validateFlowForPublish`), e a recusa chega com o motivo | `colocar_no_ar` |
| Roteadores de IA aceitam token `dsk_` (#2824) | 1.84 | nada a configurar: o MCP de plataforma não passa pela rota | |
| Marca a conversa como lida depois de responder (visto azul, #2987) | 1.84 | nada a configurar: o upstream ainda não tem opção por conexão | |
| O agente recebe o anúncio de onde o contato veio | 1.84 | nada a configurar: é automático | |

Ficou de fora desta fusão, por decisão: o plano padrão do cadastro, a entrada
paga e a troca de plano proporcional (0679): é a cobrança do revendedor, que fica
desligada no fork (`platform_config.MODULO_COBRANCA`), como na .76.

### O que chegou do upstream 1.86 (.84)

Mesma regra, na fusão da v1.86. A prova de cada linha está em
`tests/unit/mcp-de-implantacao-novidades-do-upstream-186.test.ts` (que agora
guarda a contagem: 69, uma ferramenta nova).

| novidade do upstream | versão | como o MCP alcança | operação |
|---|---|---|---|
| Exportar e importar fluxo de follow-up (`.fluxo.json`, #3056) | 1.86 | ferramenta NOVA `plataforma_copiar_followup`: de outra empresa da plataforma (a exportação e a importação numa chamada, sem o arquivo passar de mão em mão) ou de um arquivo; as regras são as do upstream (`lib/followup/portabilidade.ts`); nasce rascunho; a chave é o nome no cliente; auditoria `followup_flow.imported` | `implantar_configuracao` |
| Publicar confere se o modelo de mensagem existe nesta conta (#3056) e devolve avisos do gatilho de silêncio (#3048) | 1.86 | `plataforma_publicar_followup` passa a ler os modelos citados (`carregaModelosCitados`) e o gatilho, como a rota; os avisos voltam em `avisos` com o campo do MCP que resolve cada um | `colocar_no_ar` |
| Gatilho de silêncio: "só começar se a equipe já respondeu" e "quantas vezes no máximo, por contato" (`exige_resposta_da_equipe`, `max_enrollments_por_contato`, #3048) | 1.86 | campos novos `so_se_a_equipe_respondeu` e `repeticoes_por_contato` em `plataforma_garantir_followup` (`false` e `null` tiram a chave, como a tela). A inscrição única por silêncio do fork continua valendo por baixo | `implantar_configuracao` |
| Condição por "data de um campo do negócio" no follow-up (`lead_date`, #3048) | 1.86 | já alcançava: o rascunho segue a forma do upstream (`flowGraphSchema`) e a publicação é a dele | |
| Campo do funil do CONTATO ou do NEGÓCIO (`escopo`, #2791) | 1.86 | campo novo `escopo` em cada item de `campos` de `plataforma_garantir_funil`: só no funil padrão (o que a ficha do contato lê), não combina com `obrigatorio_em`; marcar como do contato um campo de data que uma regra LIGADA do gatilho por data lê é recusado nomeando a regra (a recusa mora em `gravarConfiguracaoDoFunil`, compartilhada com a tela) | `implantar_configuracao` |
| Lista pesquisável (`searchable_select`, apelidos, "permitir valor novo", #2521) | 1.86 | tipo novo `searchable_select`, `options[].aliases` e `allow_new` (só nesse tipo) em `plataforma_garantir_funil` | `implantar_configuracao` |
| O gatilho por data recusa campo do contato (#2791) | 1.86 | `plataforma_garantir_automacao` (criar e reescrever) e `plataforma_ligar_automacao` (ligar) recusam com a frase da rota | `implantar_configuracao` e `colocar_no_ar` |
| Rodízio de atendentes na ação "Atribuir a um atendente" (`assign_owner` com `modo: "rodizio"` e `fila`, 0692, #2041) | 1.86 | já alcançava pelo esquema do upstream (o tipo da ação é o mesmo); o espelho passou a conferir cada pessoa da fila contra a equipe (vínculo vivo, papel que atende) e `plataforma_listar_modelos` ensina o formato | `implantar_configuracao` |
| O motor do banco externo e o aviso do último teste (`db_type`, `last_test_aviso`, 0691; MySQL pela API) | 1.86 | `plataforma_configurar_banco_externo` e a leitura (`plataforma_ver_configuracao`, seção `banco_externo`) devolvem `tipo_do_banco` e `aviso_do_ultimo_teste`. O motor é escolhido na criação, que é da pessoa (credencial) | |
| Lembrete de prazo da tarefa na Central e no aparelho do responsável (0655, 0689) | 1.86 | nada a configurar pela implantação: a antecedência, a repetição e o WhatsApp são preferência de CADA pessoa (no perfil dela, Configurações › Notificações) | |
| Nome salvo na agenda do celular (0593), reação do cliente (0684), motivo `verificacao_manual` na passagem (0693), Gemini 4 Argon no catálogo (0703), marcar conversa como exemplo pela lista | 1.86 | nada a configurar: automáticos, do dia a dia ou escolha de modelo (que é da plataforma) | |

Ficou de fora desta fusão, por decisão: responder ao caso pelo WhatsApp da
equipe (`config_aviso_de_caso.resposta_whatsapp_habilitada`, 0687). O aviso de caso
inteiro (o número da equipe que recebe o caso) não tem ferramenta: a porta do
upstream (`fn_definir_aviso_de_caso`) exige uma pessoa admin com verificação em
duas etapas, o número passa a ser INTERNO (o que chega dele deixa de virar
contato), e a resposta dele retoma a IA com o cliente. Veja a seção 4.
(Mudou na MIA-469: o aviso de caso, com o responder pelo WhatsApp, entrou em
`plataforma_configurar_avisos_da_equipe`, pela cópia do fork da porta, migration 9180.)

### O que chegou do upstream 1.87 e 1.88 (.86)

Mesma regra, na fusão das v1.87 e v1.88. A prova de cada linha está em
`tests/unit/mcp-de-implantacao-novidades-do-upstream-188.test.ts` (que agora
guarda a contagem: 69, nenhuma ferramenta nova).

| novidade do upstream | versão | como o MCP alcança | operação |
|---|---|---|---|
| Fonte de webhook com assinatura reaproveita o card ABERTO do contato no funil (`webhook_sources.reuse_open_lead_on_capture`, 0722, #3101) | 1.88 | campo novo `reaproveitar_card_aberto` em `plataforma_garantir_fonte_de_formulario`, a régua da opção irmã: só no ajuste, recusa sem a assinatura com a frase própria (`opcaoSemAssinatura` = `reuse_lead`), avisa que a edição manual pode ser sobrescrita; a leitura devolve a opção | `implantar_configuracao` |
| A assinatura da IA com o nome de CADA agente (`assinatura_mensagens.por_agente`, #3318) | 1.88 | campo novo `assinatura.nome_de_cada_agente` em `plataforma_configurar_atendimento`. O espelho passou a MANTER o gravado quando o campo não vem (a régua da rota): antes, mexer só no nome apagaria a escolha feita na tela | `implantar_configuracao` |
| A conversa do rodízio sem resposta humana volta para a fila (`routing.unanswered_return_minutes`, #2988, cron novo `rodizio-devolucao`) | 1.88 | campo novo `devolver_a_fila_sem_resposta_minutos` (5 min a 24 h; `null` desliga) em `plataforma_configurar_atendimento`, pela mescla do upstream (`mesclarSettingsDeAtendimento`) e a auditoria `routing.config_changed`. Sem tela no upstream | `implantar_configuracao` |
| O telefone dito na conversa entra sozinho na ficha SEM número (`settings.crm.telefone_de_ficha_vazia`, #2593) | 1.87 | campo novo `telefone_de_ficha_vazia` em `plataforma_configurar_atendimento`, a mescla da ação da tela e a auditoria `crm.telefone_de_ficha_vazia_alterado` | `implantar_configuracao` |
| Etiquetas de CONTATO INTERNO: o contato com uma delas não vira card e a IA não responde (`settings.crm.internal_contact_tags`, refs #2353) | 1.88 | campo novo `etiquetas_de_contato_interno` (a lista inteira, normalizada como a tela) em `plataforma_configurar_atendimento`, com a auditoria `crm.tags_internas_alteradas` | `implantar_configuracao` |
| O FILTRO DE PALAVRAS do agente passou a VALER (`trigger_config.filters.keyword_regex`, #2696): sem uma das palavras, a IA não responde | 1.87 | campo novo `filtro_de_palavras` em `plataforma_garantir_agente` (a expressão que não compila é recusada, `null` tira); `plataforma_ver_agentes` devolve `filtro_de_palavras` de cada agente e da versão vigente | `implantar_configuracao` |
| Condições das automações: "não contém", "está vazio", "está preenchido", maior/menor (número ou data) e o grupo "qualquer uma" (`OPS_DE_CONDICAO`, `{ any: [...] }`, #2727) | 1.87 | `condicoes[].op` de `plataforma_garantir_automacao` passa a ser a lista do upstream (o `value` fica opcional no "está vazio"/"está preenchido") e o campo novo `combinar_condicoes` ("todas", o padrão, ou "qualquer"); a descrição ensina a mudança do `neq` em campo ausente | `implantar_configuracao` |
| Automação "Mensagem para a equipe" (`notify_team`, #2642) e o e-mail para uma PESSOA da equipe (`send_email` com `membro_da_equipe` e `{{resumo}}`) | 1.88 | `notify_team` entra nos tipos de ação (a lista segue EXATAMENTE a do upstream); `plataforma_listar_modelos` ensina que ela sai pelo número do aviso de caso (que uma pessoa cadastra); o `membro_id` do e-mail é conferido contra a equipe | `implantar_configuracao` |
| Agenda por SERVIÇO, com turmas, capacidade e calendários compartilhados (0716, #3132) | 1.87 | campo novo `servico_em_rascunho` em `plataforma_garantir_tipos_de_agendamento` (só no tipo novo, como a tela: serviço desativado e sem responsável); a leitura (`plataforma_ver_configuracao`, seção `agenda`) devolve o `servico` de cada tipo. A PROGRAMAÇÃO e a ativação ficam na tela (veja abaixo) | `implantar_configuracao` |
| Receitas prontas do banco externo: produtos do WooCommerce (0706, #3096) e conteúdo do WordPress (#3213), no MySQL | 1.87 e 1.88 | campo novo `receitas` em `plataforma_configurar_banco_externo` (a lista inteira), pelo caminho de `PUT .../recipes`: `atualizarReceitasSchema`, `validarFixosDaReceita` (a recusa diz o campo), receita contra o motor da conexão, auditoria `external_db_recipes.updated`; a resposta e a leitura dizem quantas receitas há | `implantar_configuracao` |
| A ORDEM das respostas prontas (`message_templates.ordem`, 0729, #3244) | 1.88 | `plataforma_garantir_respostas_prontas` grava as NOVAS no topo, na ordem do pedido (a rota grava a nova no topo); a que já existe não muda de lugar | `implantar_configuracao` |
| Regras de "negócio criado" passam a rodar para o negócio da Prospecção; o eco da mensagem enviada não pausa a IA; transferir a conversa leva o negócio; "PARAR" encerra as demandas | 1.88 | nada a configurar: comportamento do motor (ver os riscos da .86) | |
| App no celular, MFA com dispositivo confiável, últimas compras no Inbox, encaminhar mensagem, traço do turno, mediana da 1ª resposta | 1.87 e 1.88 | nada a configurar pela implantação: escolha de cada pessoa ou leitura | |

Ficou de fora desta fusão, por decisão:

- o AVISO DE AGENDAMENTO no WhatsApp do dono (0753): a porta do upstream
  (`fn_definir_aviso_de_agendamento`) exige uma pessoa admin com a verificação em duas
  etapas provada na sessão, e o número escolhido vira INTERNO (o que chega dele deixa de
  virar atendimento). É a mesma razão do aviso de caso (.84). Configurações › Sua
  empresa › Aviso de agendamento (mudou na MIA-469: entrou em
  `plataforma_configurar_avisos_da_equipe`, pela cópia do fork das portas, migration 9180);
- a PROGRAMAÇÃO do serviço da agenda (0716: individual por profissional ou turma com
  capacidade, horários, exceções, profissionais, recursos, bloqueios e o calendário
  Google de destino): a porta (`fn_calendar_service_configure`) confere o ator como
  MEMBRO gerente da empresa ou token dela, e a programação depende das agendas Google de
  cada pessoa. O MCP cria o serviço em rascunho e a pessoa programa e ativa na tela;
- a CAMPANHA pelo número oficial com modelo aprovado (0710) e a saída configurável da
  prospecção (0705): são campanhas, operação do dia a dia, e o MCP não monta campanha
  (mudou na MIA-547: o RASCUNHO de campanha de WhatsApp, com o modelo aprovado conferido no
  número, entrou em `plataforma_garantir_campanhas_de_whatsapp`; disparar segue na tela);
- a RESPOSTA PRONTA de ÁUDIO (#2833): o MCP segue recebendo imagens; o áudio sobe pela
  tela (Respostas rápidas), que confere os bytes;
- o nome e o "responder para" do e-mail das automações (Configurações › Marca, #3312):
  no fork a marca é da plataforma (`MARCA_DA_ORGANIZACAO=travada`), e a ação da tela
  recusa os dois campos junto com a marca;
- caixa de mensagem bloqueada até assumir e os três campos das últimas compras
  (Configurações › Empresa): preferência de operação da equipe, sem efeito na montagem.

### O que chegou do upstream 1.100 a 1.107 (fusão de 17/11)

Mesma regra, na fusão das v1.100 a v1.107. A prova de cada linha está em
`tests/unit/mcp-de-implantacao-novidades-do-upstream-1107.test.ts` (as duas ações
novas, nos testes da lista de tipos de ação); a dos campos novos do agente, em
`tests/unit/mcp-de-implantacao-campos-novos-do-agente-1107.test.ts` (MIA-15); a do
modelo aprovado da agenda, em `tests/unit/mcp-de-implantacao-modelo-da-agenda.test.ts`
(MIA-16); e a do follow-up com a conversa atribuída e dos setores, em
`tests/unit/mcp-de-implantacao-followup-e-setores-1107.test.ts` (MIA-21). Na fusão,
nenhuma ferramenta nova, só campos e seções de leitura. Depois dela (MIA-18), a lista
de espera da agenda ganhou uma ferramenta própria, `plataforma_configurar_lista_de_espera`
(a lista vai de 117 a 118; a contagem mora no teste da cobrança). A leitura do link de
pagamento na conversa (MIA-19) é uma seção nova de `plataforma_ver_cliente`, sem
ferramenta nova, e a prova está no mesmo arquivo das novidades.

| novidade do upstream | versão | como o MCP alcança | operação |
|---|---|---|---|
| O negócio PERDIDO de pouco tempo atrás volta a ser o mesmo card (`settings.reabrir_perdido_dias`, #4076) | 1.103 | campo novo `reabrir_perdido_dias` em `plataforma_garantir_funil` (0 desliga, teto `DIAS_MAXIMO_PARA_REABRIR` do domínio), pela mesma porta da tela (`gravarConfiguracaoDoFunil`); a leitura (`plataforma_ver_funis`) devolve o valor | `implantar_configuracao` |
| O evento do Google leva os dados do negócio na descrição (`calendar_event_types.levar_dados_do_negocio`, 9209, #4006) | 1.104 | campo novo `levar_dados_do_negocio` em `plataforma_garantir_tipos_de_agendamento` (nasce desligado, como na tela); a leitura (seção `agenda`) devolve o valor de cada tipo | `implantar_configuracao` |
| A ação que TIRA etiquetas (`remove_tag`) e a que põe a conversa num setor (`define_sector`, #3881) | 1.104 e 1.103 | dois tipos novos em `plataforma_garantir_automacao` (a lista é a do `actionSchema` dele); o `sector_id` é conferido contra `attendant_sectors` da organização | `implantar_configuracao` |
| Mover para etapa de PERDA pede o motivo na ação (`lost_reason`, #4297) | 1.107 | `plataforma_garantir_automacao` recusa como as rotas, com as mesmas funções (`motivo-da-perda-na-acao`), e o catálogo das ações descreve o campo | `implantar_configuracao` |
| A versão do agente ganhou `skill_names`, `image_vision_enabled` e `reply_min_interval_ms` | 1.101 a 1.107 | `plataforma_garantir_agente` lê as três e a versão nova as HERDA da de referência, como a rota (sem isso, a versão aberta pela ferramenta as perderia); as skills passam pela conferência de escopo. Mudar as três pela ferramenta: as três linhas abaixo | `implantar_configuracao` |
| A pausa mínima entre uma resposta da IA e a próxima na mesma conversa (`reply_min_interval_ms`, 9101) | 1.101 | campo novo `pausa_entre_respostas_segundos` em `plataforma_garantir_agente`, em SEGUNDOS como na tela (0 a 600, inteiro; o banco guarda ms); `null` ou 0 = sem pausa. É do rascunho. A leitura (`plataforma_ver_agentes`) devolve `pausa_entre_respostas_segundos` da versão vigente | `implantar_configuracao` |
| O agente vê as fotos que o cliente envia (`image_vision_enabled`, 9108) | 1.107 | campo novo `ver_fotos_do_cliente` (ligado por padrão, como na tela; cada foto descrita é uma chamada paga). É do rascunho. A leitura devolve `ver_fotos_do_cliente` | `implantar_configuracao` |
| Quais skills o agente usa (`skill_names`, 9107) | 1.107 | campo novo `skills`: `null` = todas as da empresa e da plataforma (o padrão), `[]` = nenhuma, nomes = só estas. O nome que não existe na empresa (ou é de outra) é recusado com a lista do que existe, antes da conferência de escopo da rota. É do rascunho. A leitura devolve `skills` por agente e `skills_da_empresa` (nome, de onde vem, etiquetas), a mesma resolução da tela (`skillsDisponiveis`) | `implantar_configuracao` |
| As etiquetas pelas quais a skill entra sem a palavra-chave (`matcher.any_tags`, 9230) | 1.107 | campo novo `skills_por_etiqueta: [{ skill, etiquetas }]` (a lista INTEIRA de cada skill; `[]` tira). É da SKILL, não do agente: vale NA HORA para todo agente que a usa. Grava pelo caminho do `PUT /api/v1/ai/skills/[name]` (versão nova da skill com manifesto e vínculo herdados, arquivos do pacote copiados antes do ponteiro, auditoria `ai.skill_saved`), em `lib/implantacao/skills-do-agente.ts`. Recusa, ANTES de qualquer escrita: a etiqueta que não existe no vocabulário da empresa, a skill de plataforma não instalada, a skill que não existe, a repetida e mais de 20 etiquetas. Etiquetas iguais às gravadas respondem `ja_estava` sem abrir versão. Avisa quando a skill não está nas `skills` do agente. A leitura (`skills_da_empresa`) devolve as etiquetas | `implantar_configuracao` |
| O lembrete da agenda por MODELO APROVADO da Meta quando a janela de 24 h do cliente fechou (`calendar_event_types.reminder_meta_template_id`, 9092) | 1.100 | campo novo `modelo_do_lembrete` (id ou nome) em `plataforma_garantir_tipos_de_agendamento`, gravado pelo mesmo contrato da rota (`criarComRascunhoSchema`/`alterarSchema`); a conferência (`lib/implantacao/modelos-aprovados.ts`) usa as réguas do upstream (`isStatusSendable`, `variaveisQueOLembretePreenche`, o número dono da linha como o cron confere) e recusa o modelo não aprovado (a rota deixa para o cron; o MCP só escolhe entre aprovados), o de OUTRO número que o do lembrete e o de variável que o lembrete não preenche. `null` tira. A leitura (seção `agenda`) devolve `modelo_do_lembrete` de cada tipo, com `serve` e o porquê | `implantar_configuracao` |
| Os modelos APROVADOS de cada número, para escolher | 1.100 | seção nova `modelos_aprovados` em `plataforma_ver_configuracao`: por número, os aprovados (`modelosDaConexao`, a mesma busca da tela do aviso) com id, nome, idioma, categoria, variáveis (onde, chave, o que espera), `serve_ao_lembrete` (com o porquê, quando não) e `serve_ao_aviso_da_equipe` (`avaliarModeloDoAviso`) | leitura |
| O aviso à equipe por modelo aprovado (`config_aviso_de_caso.modelo_id`, 9094; o destino no WhatsApp de um membro, 9099) | 1.100 | SÓ LEITURA: `modelos_aprovados.aviso_da_equipe` devolve o número, o modelo escolhido e se ele ainda serve. Escolher fica na tela Aviso no WhatsApp (`/app/ai/cases/avisos`): a única porta que grava é `fn_definir_aviso_de_caso`, que exige pessoa logada (`auth.uid()`), papel admin e a verificação em duas etapas na sessão (`PUT /api/v1/ai/cases/alerta`). Um token não tem sessão, e gravar a coluna pelo cliente de serviço seria pular a porta (o mesmo motivo dos prazos da agenda). Desde a MIA-469 o modelo se escolhe em `plataforma_configurar_avisos_da_equipe` (`aviso_de_caso.modelo_id`), pela cópia do fork da porta (9180) | leitura |
| O follow-up envia mesmo com a conversa atribuída a uma pessoa (`followup_flow_pointers.send_when_assigned`, #3974) | 1.107 | campo novo `enviar_com_conversa_atribuida` em `plataforma_garantir_followup`, pela mesma conferência do PATCH da tela (`patchFollowupFlowSchema`); sem o campo, o fluxo nasce com o padrão do banco (desligado), como na tela; num fluxo publicado a chave vale na hora e é recusada até desligar, como o gatilho e `quando_humano_assume`; `plataforma_ver_followup` e a seção `followups` devolvem o valor; `plataforma_copiar_followup` leva a chave, como a importação da tela | `implantar_configuracao` |
| Os SETORES de atendimento (`attendant_sectors`, #3881), que a ação `define_sector` pede | 1.103 | a seção `equipe` de `plataforma_ver_configuracao` ganhou `setores`, só da organização pedida, com id e nome (sem quem é de cada setor); a recusa do `sector_id` alheio em `plataforma_garantir_automacao` aponta essa leitura. Desde a MIA-535 a mesma seção traz `setores_em_detalhe` (descrição, cor, horário e quem é de cada um) e a escrita é `plataforma_garantir_setores` | leitura |
| Servidores MCP POR AGENTE, com OAuth por contato (`ai_agent_mcp_servers`, 9095; módulo opcional `mcp_por_agente`, que nasce desligado) | 1.100 a 1.107 | campo novo `servidores_mcp` em `plataforma_garantir_agente`: cada item liga, troca ou tira (`apagar: true`) um servidor pelo NOME, pela mesma régua e pelas mesmas peças da ação da tela (`EntradaDoServidorSchema`, `conferirEndpointDoServidor`, `descobrir`, `registrarCliente`, `cifrar`, `revogarAcessosDoServidor`, auditorias `agent.mcp_servidor_salvo`/`_removido`); o cadastro vale na hora e as `ferramentas` de cada servidor vão para o rascunho (`mcp_externo:<servidor_id>:*`). A chave e o `client_secret` entram cifrados e nunca voltam (só "configurado" e os 4 últimos da chave), nem na trilha (`redigirParaAuditoria`). O que o OAuth pede de uma pessoa volta em `com_o_humano` e o MCP não faz: registrar o aplicativo à mão quando o sistema de fora não tem registro automático (o servidor NÃO é gravado, como na tela, e a resposta traz o endereço de retorno, estável entre as chamadas) e a autorização de cada contato no navegador. A leitura (`plataforma_ver_agentes`) devolve `servidores_mcp` de cada agente, com as ferramentas da versão vigente, e se o módulo está ligado. Módulo desligado e demonstração recusam antes de gravar. Prova em `tests/unit/mcp-de-implantacao-servidores-mcp-do-agente.test.ts` | `implantar_configuracao` |
| A LISTA DE ESPERA da agenda como módulo opcional (9235, #3414, doc 208): a vaga que abre é oferecida a uma pessoa da fila por vez, com três prazos escolhidos pela empresa | 1.105 | ferramenta nova `plataforma_configurar_lista_de_espera` (`ligada` e os três prazos), espelho de `PATCH /api/v1/agenda/lista-de-espera`: o mesmo `configDaListaDeEsperaSchema` (sem padrão: ligar pela primeira vez pede os três), a mesma chave `settings.lista_de_espera` e a mesma auditoria `agenda.lista_de_espera_configurada`. É por EMPRESA, não por tipo: o upstream guarda os prazos fora do tipo, e quem entra na fila escolhe o serviço na inscrição. Sem o módulo instalado, recusa com "módulo não instalado" e não instala. A leitura (seção `agenda`) devolve `lista_de_espera`: `modulo_instalado`, `ligada` e `prazos` | `colocar_no_ar` |
| O LUGAR com capacidade por período (mesa, camarote, quadra: recurso `kind='space'`, `sector`, a reserva com `service_party_size`, 9224) | 1.105 | só a leitura: `plataforma_ver_configuracao`, seção `agenda`, devolve em `servico.lugares` de cada tipo o `nome`, a `area`, a `capacidade_de_pessoas` e se está `ativo`. Gravar fica na tela (veja abaixo) | |
| O LINK DE PAGAMENTO na conversa: o recebimento do cliente final da empresa (`pagamento_recebimentos`, 9312, #3509; módulo opcional `link_de_pagamento`, que nasce desligado) | 1.106 | SÓ LEITURA: seção nova `link_de_pagamento` em `plataforma_ver_cliente` (`lib/pagamentos/para-a-time.ts`), com `modulo_da_instalacao_ligado`, `quem_liga: "instalacao"`, os `provedores` que o degrau conhece, `recebimentos_por_situacao` (contagem do banco, só da organização pedida) e `ultimo_pago_em`. Não devolve o endereço de aviso, o hash do segredo, o id no provedor nem o valor. Leitura que falha não derruba o retrato: as contagens e o último pago dizem `"nao_lido"`, e o módulo cai para `false` (falha fechada, então `false` também cobre "não consegui ler"). Ligar e desligar é da instalação (/admin/sistema, `MODULO_LINK_DE_PAGAMENTO`, vale para todas as empresas); a escrita por empresa ("liga, desliga, qual conta recebe") espera o gateway por organização do upstream (#4093) entrar pela fusão | leitura |
| O índice da mensagem que espera em `queued` (9242) | 1.105 | nada a configurar: índice do banco, sem opção | |

Falta no MCP (fica para uma tarefa própria, porque cada item pede ferramenta ou
leitura nova, e não um campo):

- as cadências de e-mail da empresa (9249, 9251, módulo opcional `cadencias`), a
  conta Resend da organização (0795) e a ouvidoria (9040): ferramentas novas, e as
  três encostam no nosso e-mail marketing e na marca travada da plataforma;
- o molde de IA das empresas novas (9096, que encosta no cliente-modelo).

Fica na tela, por decisão: CRIAR o lugar com capacidade e ligá-lo ao serviço (9224).
A porta do upstream (`fn_calendar_service_resource`, e `fn_calendar_service_configure`
para ligar o lugar ao serviço) confere o ator como gerente MEMBRO da empresa ou token
DELA, e o token de plataforma não é nenhum dos dois. É a mesma razão da .86 para a
programação do serviço, e o lugar ainda depende do módulo `reservas_de_lugar` da
instalação. O MCP cria o serviço em rascunho, e a pessoa cria os lugares e programa
em Configurações › Agenda › Configurar.

Nada a configurar pela implantação: o contrato do webhook da Meta (1.107), o CPF só
como "preenchido" na API, o escopo de leitura do negócio, a exportação em PDF, a
menção em nota, as reações e os tiques do número oficial.

### O que chegou do upstream 1.108 a 1.116 (fusão de 17/11, segunda parte)

A fusão entrou sem ferramenta nem campo novo: a faixa é grande (9 versões) e o PR ficou só
com ela. O que faltava veio em seguida, num PR próprio (MIA-59), sem ferramenta nova (a
contagem não muda): cinco campos e uma recusa em ferramentas que já existiam. A prova está em
`tests/unit/mcp-de-implantacao-novidades-do-upstream-1116.test.ts` e
`tests/unit/planos-mia-moeda-do-plano.test.ts`.

| novidade do upstream | versão | como o MCP alcança | operação |
|---|---|---|---|
| As categorias de perda PRÓPRIAS do funil (`settings.lost_reason_categories`, #4437) | 1.111 | campo `categorias_de_perda` em `plataforma_garantir_funil`, pela porta compartilhada `gravarConfiguracaoDoFunil` (`lib/pipelines/pipeline-config.ts`). A lista pedida SUBSTITUI a declarada, aparada e sem repetida; `[]` esconde todas e a de fábrica não volta; tirar uma categoria não muda o `categoria` dos motivos que já a usam. `plataforma_ver_funis` devolve `categorias_de_perda` (o catálogo efetivo de `categoriasDoFunil`: o declarado, ou o de fábrica, mais as categorias em uso) e `categorias_de_perda_declaradas` | `implantar_configuracao` |
| O filtro de funil e etiqueta do gatilho "negócio criado" do follow-up (`params.pipeline_id`, `params.tag`, #4587) | 1.112 | campos `funil_do_negocio` (nome ou id de um funil vivo da empresa) e `etiqueta_do_negocio` (gravada na forma de `normalizarTag`) em `plataforma_garantir_followup`, ao lado do `numero` do fork. `null` tira cada filtro; sem nenhum, `params` some e o gatilho volta a valer para qualquer card. Só no fluxo de `lead_created` (outro gatilho é recusado com o motivo) e, como todo ajuste de gatilho, só com o fluxo desligado. `plataforma_ver_followup` já devolvia o `gatilho` inteiro | `implantar_configuracao` |
| A pesquisa de satisfação do encerramento (`settings.satisfacao`, #4023, 9352) | 1.112 | campo `pesquisa_de_satisfacao: { ligado?, janela_horas?, pergunta? }` em `plataforma_configurar_atendimento`. A mescla é a de `PATCH /api/v1/settings/atendimento` (o resto de `settings` e do bloco fica; janela e pergunta preenchidas pelo padrão) e a auditoria tem o mesmo nome (`settings.satisfacao_alterada`). Recusa a pergunta fora de 10 a 300 caracteres e a janela fora de 1 a 168 horas. Pedido igual à leitura de `lerOpcaoDaSatisfacao` não escreve. `plataforma_ver_configuracao`, seção `atendimento`, devolve `pesquisa_de_satisfacao`. FALA COM O CLIENTE: ligada, a pergunta sai no próximo encerramento | `implantar_configuracao` |
| O gatilho "negócio alterado" (`lead.updated`, 9383, #1749) e a condição `campo_alterado` | 1.114 | `plataforma_garantir_automacao` já aceitava os dois, porque a lista de gatilhos (`GATILHOS_OFERECIDOS`) e a de operadores (`OPS_DE_CONDICAO`) vêm do upstream, e a recusa da condição fora do gatilho vem do `createAutomationRuleSchema`. Faltava ensinar: `plataforma_listar_modelos`, seção `automacoes`, ganhou `gatilhos_novos` com o formato da condição e os campos aceitos (`CAMPOS_ALTERAVEIS_DO_NEGOCIO`) | `implantar_configuracao` |
| O gatilho "ligação recebida não atendida" (`voice_call.missed`, #4365, #4409) | 1.109 | aceito pela mesma lista. Como a tela só oferece o gatilho com a telefonia em uso (`gatilhoOferecido`), `garantirAutomacao` recusa a regra NOVA com ele quando `capacidadesDaOrganizacao` não traz `telefonia`, porque ela nunca dispararia; a regra que já tem o gatilho continua aceitando ajustes, como na tela | `implantar_configuracao` |
| A moeda do plano de cobrança (`cobranca_planos.moeda`: BRL, USD, EUR, 9332) | 1.112 | campo `moeda` em `plataforma_garantir_planos`, só na CRIAÇÃO (ausente = BRL, o padrão do banco), com a régua de `POST /api/v1/admin/cobranca/planos`: fora do real com o Asaas conectado é recusado. O plano que já existe não troca de moeda (recusa que manda criar outro). `plataforma_ver_cobranca` devolve `moeda` em cada plano, e o `preco` está nela. Mudou em `lib/planos-mia/` (`leitura.ts` lê a coluna; `garantir-planos.ts` grava) | `gerir_planos` |
| O alterar e o desativar do tipo de agendamento saíram da rota (`lib/agenda/tipos-de-agendamento.ts`, #4688) | 1.116 | o módulo do upstream virou a base do contrato que o MCP já usava (`criarSchema`, `slugDe`, `canalDoLembreteValido`), sem mudar as faixas | `implantar_configuracao` |

Falta no MCP (cada item com o motivo; nenhum é campo de uma ferramenta que já existe):

- o catálogo por feed (9382): módulo opcional `catalogo_por_feed`, desligado por padrão; a
  leitura, o plano e a aplicação moram dentro da rota `POST /api/v1/products/feed` e
  precisam sair dela antes, e o feed escreve no mesmo catálogo de `plataforma_garantir_produtos`
  (a régua de qual dos dois manda num produto é decisão a tomar). Entra se o módulo for ligado;
- o material da empresa enviado pela IA (9222, 9356): o upstream criou as tabelas e o leitor
  do agente, mas não há tela, rota nem função que cadastre material. Quando o upstream
  trouxer a porta de cadastro, a ferramenta reusa ela;
- os templates de aparência (9388): a única porta é `fn_definir_aparencia_da_organizacao`,
  que exige sessão de administrador com a verificação em duas etapas, e o token de
  plataforma não tem sessão. Gravar `settings.aparencia` direto contornaria essa trava de
  propósito: fica para decisão do Gabriel;
- o feriado nacional do agente: a chave mora no `business_hours` do upstream, que o horário
  da IA do fork zera ao gravar (`lib/implantacao/agente.ts`), e a tela do agente não mostra
  o editor antigo. No fork a opção não teria efeito; entra se o horário da IA ganhar a regra
  do feriado (decisão de produto).

Fica de fora por natureza (não é montagem da empresa):

- a mensagem agendada na conversa (9336): é ação de uma pessoa numa conversa, não
  configuração;
- a tarefa recorrente (9369): é tarefa de uma pessoa da equipe; o MCP monta os PLANOS de
  tarefa (`plataforma_garantir_planos_de_tarefa`), que são outra coisa;
- criar pessoa com senha provisória (9380, 9381): é acesso, e a resposta traria a senha em
  texto. A equipe entra pelo convite por e-mail (`plataforma_convidar_pessoas`);
- Agências (9373 a 9379) e o módulo Amigo (9392, 9393): módulos opcionais desligados no
  fork; entram no MCP só se forem ligados.

Nada a configurar pela implantação: a origem da conexão oficial (9328) é gravada pelo próprio
cadastro. O teto de respostas da IA por conversa (#4590) era variável de ambiente do worker
(`TETO_DE_RESPOSTAS_POR_CONVERSA`); desde a 1.119 é também por empresa, e desde a MIA-602 a
implantação o grava com `plataforma_configurar_respostas_da_ia`.

### O que chegou do upstream 1.128 e 1.129 (fusão de 28/11, MIA-391)

A fusão entra sem ferramenta nova. Uma gravação espelhada mudou de regra: as regras de conversão
do Google por etapa (`lib/conversoes/gravar-regras-google.ts`, usada pela tela e por
`plataforma_garantir_conversoes_do_google` e `plataforma_ligar_conversoes`) passaram a ter uma regra
por conta de destino (#5286, migration 9509, chave etapa + `google_customer_id`). Na fusão o MCP
mexia só na regra da conta PADRÃO de cada etapa (destino nulo) e levava as de destino explícito
inteiras na lista, para a gravação não desligá-las. Desde a MIA-419 ele grava também o destino de
cada regra (linha da tabela abaixo). O `dispatch_mode` de
`crm_send_whatsapp_message`, o `channel_session_id` no envio por telefone e as pré-condições de
`crm_close_conversation` são do MCP da EMPRESA e vêm prontos do upstream.

| novidade do upstream | versão | como o MCP alcança | operação |
|---|---|---|---|
| Meta de vendas por funil | 1.128 | nada a configurar na implantação: meta é do dia a dia do gestor | |
| Busca por palavra em Follow-ups e Funis; até 4 etiquetas na lista do Inbox | 1.128, 1.129 | nada a configurar: tela | |
| Poda diária das chaves de idempotência (9506) | 1.128 | nada a configurar: rotina `data-retention` | |
| Teto do visitante anônimo na passagem para humano (9505) | 1.128 | nada a configurar: regra do turno | |
| "Atribuir dono" leva a conversa sem dono da passagem (#5328) | 1.129 | nada a configurar: regra de automação que já existe | |
| Webhook de saída com o bloco `attribution` | 1.129 | nada a configurar: o webhook leva sozinho | |
| Aviso de IA sem saldo (#5312) | 1.128 | nada a configurar: aviso na tela | |
| Módulos conectados: áreas de tarefas e financeiro (9508) | 1.128 | nada a configurar: vocabulário, sem tela | |
| O destino Google por regra (#5286, 9509, `google_customer_id` e `google_login_customer_id` em `google_ads_conversion_rules`) | 1.129 | desde a MIA-419, campos `conta_de_destino` e `conta_gerente` em cada regra de `plataforma_garantir_conversoes_do_google`, e `conta_de_destino` em `plataforma_ligar_conversoes`. A régua é a da tela (`salvarRegrasDeConversaoGoogle`): o id pelo `idDaContaGoogle` do upstream (10 dígitos, com ou sem hífens, gravado só com os dígitos), a conta gerente só com destino explícito, um destino por etapa no pedido, e a conta padrão e um destino que são a mesma conta não ficam ligados juntos na etapa (recusa da gravação compartilhada `gravarRegrasDeConversaoGoogle`). A chave da regra passa a ser etapa + conta; todas as regras da etapa levam o mesmo `event_name`. A regra nova nasce desligada, como a da conta padrão; regra ligada não é editada (nem a conta gerente). Sem os campos, nada muda: a regra é a da conta padrão e `plataforma_ligar_conversoes` liga e desliga só ela. `plataforma_ver_conversoes` devolve, em cada etapa, `google` (a da conta padrão) e `google_por_conta_de_destino` (as outras, com a conta e a conta gerente). Prova: `tests/unit/mcp-de-implantacao-campos-1127-1129.test.ts`, com a regra da Academia Beta, na mesma conta de destino, que a Academia Alfa não enxerga nem liga | `implantar_configuracao`; ligar, `colocar_no_ar` |

Falta no MCP (cada item com o motivo):

- **a agenda do Outlook do upstream** (#1754, 9511, `/admin/microsoft`, `platform_microsoft_oauth`):
  é o app da Microsoft da instalação, credencial, e fica fora do MCP pela regra da seção 3. A NOSSA
  agenda do Outlook (`/admin/microsoft-365`) segue como estava; as duas convivem
  (`docs/fork/agenda-microsoft.md`, seção 10). A implantação de um cliente não cadastra a dele;
- **as mensagens institucionais** (`dispatch_mode: institutional`, escopo `messages:institutional`,
  #5284 e #5362): só um token com o escopo novo envia. O MCP de plataforma não cria token de API de
  empresa com esse escopo e não deve: é acesso. Quando a implantação passar a entregar integração
  que manda aviso operacional, o escopo entra no roteiro de criação do token, à mão;
- **o setor de entrada por número** (9513, fila de entrada do canal, só com o módulo Setores): a
  implantação que usa Setores escolheria a fila de cada número. Hoje o MCP não configura Setores;
  entra junto quando Setores entrar;
- **a opção de não pausar a IA antes da primeira resposta** (#5198, prospecção, desligada por
  padrão): configuração da prospecção, que o MCP ainda não monta;
- **quem conduz a consulta** (#5341, tela e API de agendamentos): registro de cada consulta, não
  configuração da implantação; entra no MCP da empresa se o agente passar a escolher.

### O que chegou do upstream 1.127 (fusão de 27/11, MIA-339)

A fusão entrou sem ferramenta nova e sem campo novo no MCP de plataforma; os dois campos vieram em
seguida, na MIA-419 (linhas da tabela abaixo). Uma rota espelhada mudou: o cadastro do servidor MCP
do agente (`app/actions/agents/servidoresMcpDoAgente.ts`, espelhado em
`lib/implantacao/servidores-mcp-do-agente.ts`) passou a guardar o prazo do link de autorização em
`oauth_metadados.prazo_do_link_minutos`. O espelho acompanha a conta da tela: o prazo gravado
continua quando o endereço muda e a descoberta é refeita, e sem prazo vale o padrão (10). O
`phone_whatsapp` de `crm_start_conversation_and_send` (DES-1950) e o número de pessoas na escolha
automática de sala em `crm_book_appointment` são do MCP da EMPRESA e vêm prontos do upstream.

| novidade do upstream | versão | como o MCP alcança | operação |
|---|---|---|---|
| Período do painel Desempenho e o abandono que conta envios do período (9478) | 1.127 | nada a configurar: tela do dia a dia | |
| Levar para outro funil reaproveita a cópia aberta (9492, 9496, índice único) | 1.127 | nada a configurar: regra do banco. A 9496 encerra como perda as cópias abertas repetidas que já existirem | |
| Histórico do follow-up separa geração, espera e envio (9493, `followup_delivery_events`) | 1.127 | nada a configurar: registro do dossiê | |
| Retomada do follow-up em até 1 hora depois de cancelar o compromisso | 1.127 | nada a configurar: regra da proteção do follow-up | |
| Login com bloqueio crescente por conta, contado no dia | 1.127 | nada a configurar: régua do login, com o mesmo contador (Upstash ou memória) | |
| Aviso de caso respondido por citação (`?` ou `PERGUNTAR`) | 1.127 | nada a configurar: só nas conexões por QR Code | |
| `llm_calls.cache_write_1h_tokens` (9481) | 1.127 | nada a fazer: só o servidor grava, e a 9175 (MIA-334) fecha a leitura de toda coluna com `tokens` no nome | |
| O lembrete sem o link da reunião por degrau (#5154, 9479, `calendar_event_types.reminder_sem_link_offsets_minutes`) | 1.127 | desde a MIA-419, campo `sem_link_minutos` em `plataforma_ligar_lembrete`: os minutos dos degraus que saem sem a linha automática do link. A régua é a do `alterarSchema` do upstream (cada item de 15 a 10080, sem repetição, gravado em ordem decrescente, como a tela); a mais, o degrau que não é do tipo (o principal e os extras DEPOIS do pedido) é recusado com a lista dos que existem. `[]` faz todos levarem o link, o padrão. Sem o campo, a escolha gravada fica; só quando o pedido tira um degrau, a entrada dele sai junto (como a tela, que grava a lista inteira), para um degrau futuro com os mesmos minutos não nascer sem o link. A mesma escolha responde `ja_estava`. A seção `agenda` de `plataforma_ver_configuracao` devolve `lembrete_extras_minutos` e `lembrete_sem_link_minutos` de cada tipo (`lerDegrausSemLink`, a leitura do cron). Prova: `tests/unit/mcp-de-implantacao-campos-1127-1129.test.ts`, com o tipo da Academia Beta que a Academia Alfa não acha nem grava | `colocar_no_ar` |
| O prazo do link de autorização do servidor MCP do agente (#5126, sem migration, `oauth_metadados.prazo_do_link_minutos`) | 1.127 | desde a MIA-419, campo `prazo_do_link_minutos` em cada item de `servidores_mcp` de `plataforma_garantir_agente`, só com `oauth_por_contato`. A conta é a de `salvarServidorMcpDoAgente`: o pedido, senão o gravado (a descoberta refeita por endereço novo não o apaga), senão 10. Diferente da tela, que encosta o número na faixa (`prazoDoLinkEmMinutos`), o pedido fora de 10 a 1440 é recusado com a faixa. O mesmo prazo responde `ja_estava`; sem o campo, nada muda. O retrato do servidor (resposta e `plataforma_ver_agentes`) devolve `oauth.prazo_do_link_minutos`, e o passo do contato diz por quantos minutos o link pode ser aberto. Prova: `tests/unit/mcp-de-implantacao-campos-1127-1129.test.ts`, com o servidor da Academia Beta, de mesmo nome, que a Academia Alfa não muda nem lê | `implantar_configuracao` |

Falta no MCP (cada item com o motivo):

- os responsáveis adicionais da consulta (9494, 9498, 9500, `calendar_appointment_responsibles`):
  só a API de agendamentos define a lista, e o upstream ainda não tem tela. Não é configuração da
  implantação (é registro de cada consulta); entra no MCP da empresa se o agente passar a escolher
  adicionais;
- o chat no site agora pode ser ligado (`canal_webchat` saiu de `MODULOS_AINDA_NAO_LIGAVEIS`) e
  ganhou o teto de respostas da IA para visitante anônimo (1 a 200, padrão 20, em
  `channel_sessions.metadata`, aba Conexões › Chat no site): o módulo continua desligado no fork até
  alguém ligá-lo, e o MCP de plataforma não cadastra o canal (as origens permitidas e a chave do
  chat são acesso). Quando o canal entrar na implantação, o teto entra junto.

### O que chegou do upstream 1.126 (fusão de 26/11, MIA-290)

A fusão entra sem ferramenta nova e sem campo novo no MCP de plataforma. Nenhuma rota espelhada
(seção 5) mudou nesta faixa. O `crm_count_conversations` (#4996) e a sala/mesa em
`crm_book_appointment` e `crm_find_and_book_appointment` (#5225) são do MCP da EMPRESA e vêm
prontos do upstream.

| novidade do upstream | versão | como o MCP alcança | operação |
|---|---|---|---|
| O tipo de agendamento nasce e acompanha o fuso da empresa (9477, `calendar_event_types.service_timezone`) | 1.126 | já alcançava: `plataforma_configurar_empresa` grava `organizations.timezone`, e o gatilho da 9477 leva o fuso novo aos tipos que estavam no antigo. `plataforma_garantir_tipos_de_agendamento` cria o tipo já no fuso da empresa | `implantar_configuracao` |
| A devolução automática ao agente confere o sinal humano antes de soltar o dono (9472) | 1.126 | nada a configurar: regra do cron `handoff-devolucao` | |
| Mensagens agendadas com repetição e data de término (9473) | 1.126 | nada a configurar: é registro do dia a dia no Inbox. O MCP de plataforma não agenda mensagem | |
| AI/ML API como provedor de IA (9475, catálogo em `ai_models`) | 1.126 | nada a fazer por empresa: no fork a IA de toda empresa segue a da plataforma (9172, `docs/fork/ia-da-plataforma.md`). O provedor aparece na lista de /admin/modelo-de-ia, que é da plataforma | |
| Contato do negócio escolhido no "Editar negócio" (#852 S3) e o painel de vendas com período num campo e coluna Vendedor | 1.126 | nada a configurar: tela do dia a dia | |

Falta no MCP (cada item com o motivo):

- a sala/mesa do serviço (módulo opcional `reservas_de_lugar`, lugares do serviço em
  `/api/v1/agenda/servicos`): o MCP de plataforma não configura o serviço com lugares (nem o
  serviço em si, só o tipo de agendamento). Nasce desligado; entra junto quando a implantação
  passar a montar serviço;
- o chat no site (canal novo, 9471, aba em Conexões, `channel_sessions` com as origens permitidas
  e a chave do chat): o módulo nasce travado no upstream e continua travado no fork. Fica fora até
  alguém liberar o canal. Na catraca das rotas (`lib/mcp-plataforma/cobertura-das-rotas.ts`,
  MIA-497): `channels/webchat` (criar a conexão e mudar domínios, aparência, textos, coleta e pausa)
  é `pendente` da MIA-498, que decide se vira ferramenta; `channels/webchat/girar` é credencial (troca
  a chave); e `webchat/*` (sessão e mensagens do visitante, sem login) é prefixo de infraestrutura,
  como o webhook;
- as conversões de etapa do Google Ads com várias contas (`google_customer_id` no modelo de
  rastreamento de cada conta, CHANGELOG 1.126 "Requer atenção"): é configuração na conta do Google
  Ads do cliente, feita pelo administrador dele, não no CRM. A implantação precisa avisar quem tem
  mais de uma conta.

Nada a configurar pela implantação: a leitura da agenda que não trava com evento cancelado, o
segundo "Levar" que não duplica, o viewer sem "Outro funil", o custo do Haiku 5.5 por passo
(#5017, tabela de preço do motor), o `change-email.sh` do kit da HostGator (o fork implanta pelo
EasyPanel) e a identidade do build no `docker-compose.prod.yml` (o fork usa o
`docker-compose.easypanel.yml`, que é nosso).

### O que chegou do upstream 1.125 (fusão de 24/11, MIA-227)

A fusão entra sem ferramenta nova e sem campo novo no MCP de plataforma. Nenhuma rota espelhada
(seção 5) mudou nesta faixa. O `crm_count_leads` com `por_etapa` (#4996) é do MCP da EMPRESA e
vem pronto do upstream.

| novidade do upstream | versão | como o MCP alcança | operação |
|---|---|---|---|
| Transferir os negócios em andamento de um funil para outro ao arquivar ou excluir (9466, `POST /api/v1/pipelines/[id]/negocios`) | 1.125 | nada a configurar: é operação do dia a dia na tela do funil | |
| A regra com gatilho "Negócio ganho" ou "Negócio perdido" inicia o follow-up (9470, #5077) | 1.125 | nada a gravar: a regra já existia e falhava calada; `plataforma_garantir_automacao` não muda | |
| Preço do Gemini 3.5 Flash (9462) | 1.125 | nada a fazer: tabela de preço da plataforma | |
| Os tipos de link do contato por empresa (`organizations.settings.links_de_contato`, tela Configurações › Tipos de link do contato, #5128) | 1.125 | desde a MIA-410, campo `links_de_contato` em `plataforma_configurar_empresa` (a lista inteira, ex.: `["instagram", "site"]`). Espelho de `PATCH /api/v1/settings/links-de-contato` (`lib/implantacao/links-de-contato.ts`): a mescla e a leitura são as da tela (`settingsComTiposDeLink`, `tiposDeLinkHabilitados`), a régua do corpo é a da rota (ao menos um, sem repetição, só id do catálogo) e a trilha é `settings.links_de_contato_updated`. Diferente da rota: a recusa diz qual tipo está fora do catálogo e lista o catálogo; `null` tira a escolha e volta ao catálogo inteiro (inclusive tipo que o upstream acrescentar depois); a mesma escolha responde `ja_estava`. A leitura é a área `empresa` de `plataforma_ver_implantacao` (`links_de_contato: { tipos, padrao }`). Só muda o que a ficha e o funil mostram: link gravado num contato não se apaga. Prova: `tests/unit/mcp-de-implantacao-negocio-da-conversa-e-links.test.ts`, com a Academia Alfa que não toca a configuração da Academia Beta | `implantar_configuracao` |
| "Continuar a conversa quando a equipe devolver ao automático" por agente (`trigger_config.resume_on_handback`, `lib/escalacao/retomada-ao-devolver.ts`) | 1.125 | só leitura; gravar espera decisão. Desde a MIA-414, `plataforma_ver_agentes` devolve `continuar_quando_a_equipe_devolver` de cada agente, da versão PUBLICADA (a que o worker lê), e o da versão vigente em `versao_vigente`, pela régua do worker (`lerRetomarAoDevolver`: só o booleano `true` liga). Gravar fica de fora: nasce desligado e, ligado, a IA fala com o cliente na hora da devolução, então muda o envio e pede decisão antes de a implantação ligar sozinha. Convive com a resposta da mensagem pendente do fork (.107), ver `docs/fork/CATALOGO.md`, função 12. Prova: `tests/unit/mcp-de-implantacao-escolhas-so-leitura.test.ts`, com o agente da Academia Beta que não aparece para a Academia Alfa | leitura |

Falta no MCP (cada item com o motivo):

- o App ID e o Configuration ID do Embedded Signup do upstream (`platform_meta_app.app_id` e
  `config_id`, 9463, Admin › API Oficial): configuração da PLATAFORMA, não da empresa. Preenchidos,
  a tela do canal oficial ganha um segundo botão de conexão pelo Facebook, ao lado do "Conectar pelo
  app" da coexistência do fork. Ficam vazios até o Gabriel decidir (PR da fusão, decisão 1).

Nada a configurar pela implantação: a IA que não fala depois que uma pessoa assume, a resposta do
responsável que cala a IA, a distribuição automática que não interrompe a IA devolvida, as
anotações do cliente no Inbox, a ordem da Fila e os tetos de CPU e memória do `docker-compose.prod.yml`
(o fork implanta pelo `docker-compose.easypanel.yml`, que é nosso e não os recebe).

### O que chegou do upstream 1.124 (fusão de 23/11, MIA-127)

A fusão entra sem ferramenta nova e sem campo novo no MCP de plataforma. Uma rota espelhada
(seção 5) mudou: o GET de `app/api/v1/ai/pacing/route.ts` lê e devolve `teto_so_abordagem`.
O espelho (`lib/implantacao/canal.ts`) não grava a coluna, e nula ela é a régua de sempre, então
o número montado pela implantação continua igual (impressão relida em
`tests/unit/mcp-de-implantacao-espelhos.test.ts`).

| novidade do upstream | versão | como o MCP alcança | operação |
|---|---|---|---|
| Registrar venda no negócio e o painel Análise › Vendas (9449, 9450) | 1.124 | nada a configurar: é registro do dia a dia. No fork, negócio com item do bloco continua com o valor dos itens (9167, `docs/fork/produto-no-negocio.md` 2.3); `plataforma_configurar_produto_no_negocio` não muda | |
| O MCP da EMPRESA edita a ficha do cliente e comanda a conversa por token (`crm_update_contact`, `crm_pause_ai`, `crm_resume_ai`, `crm_close_conversation`, `crm_reopen_conversation`, #4517) | 1.124 | nada a fazer: são ferramentas do MCP da empresa. No fork o fechamento por token passa pela mesma devolução sem responder a pendente (`responderPendente: false`, `conversations/[id]/_handler.ts`) | |
| "Conversas novas criam negócio no funil" por conexão (`channel_sessions.conversa_nova_cria_negocio`, 9459, #4670): desligada, a conversa nova do número não vira card (o contato nasce, a conversa entra no Inbox e o agente atende) | 1.124 | desde a MIA-410, campo `conversa_nova_cria_negocio` (booleano) em `plataforma_configurar_canal`, ao lado do `funil_de_entrada`. Espelho de `PATCH /api/v1/channel-sessions/[id]/negocio-da-conversa` (`lib/implantacao/negocio-da-conversa.ts`): a leitura e a gravação são as funções da rota (`lerNegocioDoCanal`, `salvarNegocioDoCanal`, com a organização no filtro) e a trilha é a dela, `channel.negocio_da_conversa_updated`. O número é achado dentro da empresa pedida: o de outra empresa é recusado. O mesmo valor responde `ja_estava`. A seção `canais` de `plataforma_ver_configuracao` devolve `conversa_nova_cria_negocio` de cada número (`true` no que ninguém mexeu). Prova: `tests/unit/mcp-de-implantacao-negocio-da-conversa-e-links.test.ts`, com a Academia Alfa recusada no número da Academia Beta | `implantar_configuracao` |
| "Teto do dia só na abordagem" e o teto próprio do follow-up por número (`channel_knobs.teto_so_abordagem` e `followup_daily_cap`, 9455 e 9456) | 1.124 | só leitura; gravar espera decisão. Desde a MIA-414, a seção `canais` de `plataforma_ver_configuracao` devolve `teto_so_abordagem` de cada número: `{ ligado, followup_por_dia, followup_por_dia_proprio }`, como o motor lê (`lib/agent-engine/pacing/store.ts`: coluna nula é o padrão de `PACING_DEFAULTS`, e teto do follow-up que não é inteiro positivo também). A leitura é à parte (`lib/implantacao/escolhas-so-leitura.ts`), fora de `COLUNAS_DOS_AJUSTES`, para a gravação dos dias da prospecção e da janela de resposta continuar igual. Gravar fica de fora: ligado, o follow-up de quem já foi abordado sai sem gastar nem esperar o teto de aquecimento, então muda o envio e pede decisão antes de a implantação ligar sozinha. Nasce desligado. Prova: `tests/unit/mcp-de-implantacao-escolhas-so-leitura.test.ts`, com o número da Academia Beta que não aparece para a Academia Alfa | leitura |
| O menu de atendimento sem IA (módulo opcional, `settings.menu_de_atendimento`) | 1.124 | só leitura; gravar espera decisão. Desde a MIA-414, a seção `atendimento` de `plataforma_ver_configuracao` devolve `menu_de_atendimento`: `{ ligado_na_empresa, modulo_da_instalacao, responde_a_primeira_mensagem, opcoes }`, pelas duas portas que a ingestão confere (`menuDeclarado`, menu torto é desligado, e o módulo `menu_de_atendimento` da instalação); o texto das boas-vindas e das opções não sai, só quantas são. Gravar fica de fora: o módulo nasce desligado e muda quem responde a primeira mensagem do cliente final, até alguém decidir que a implantação monta menu. Prova: `tests/unit/mcp-de-implantacao-escolhas-so-leitura.test.ts` | leitura |

Falta no MCP (cada item com o motivo):

- a janela própria da campanha de prospecção (9454) e o arquivo da primeira abordagem enviado pela
  tela: o MCP não monta campanha de prospecção;
- as contas de relatório do Google Ads (9448): autorização com o login Google de quem tem acesso à
  conta, feita pelo administrador do cliente;
- o negócio não comercial (9414, 9451): classificação do dia a dia, sem configuração.

Nada a configurar pela implantação: a rajada de mensagens que vira uma resposta (#196, teto de
45 s da instalação), o agente que só se reapresenta quando o roteador troca de agente, o rascunho
assistido que chama a passagem, a atualização pela janela de manutenção (`SYSTEM_UPDATE_WINDOW`,
do instalador do upstream; o fork implanta pelo EasyPanel) e o catálogo por feed por empresa (o liga
e desliga já passa por `plataforma_definir_modulo_da_empresa`).

### O que chegou do upstream 1.123 (fusão de 21/11, MIA-122)

A fusão entra sem ferramenta nova e sem ajuste no MCP de plataforma.

| novidade do upstream | versão | como o MCP alcança | operação |
|---|---|---|---|
| Na véspera e no dia do feriado nacional, o agente marca pelos horários livres da Agenda quando "Não atender em feriado nacional" está desligada (#5039) | 1.123 | nada a gravar: no fork a opção não tem efeito (ver "Falta no MCP" da 1.108 a 1.116: o horário da IA zera o `business_hours`). O que a implantação faz para fechar no feriado é bloquear o dia na Agenda: desde a MIA-607, `plataforma_garantir_dias_fora_da_rotina` com `toda_a_equipe: true` | |
| A tarefa recorrente concluída pelo MCP gera a próxima (#5058, `lib/mcp/tools/tarefas.ts`) | 1.123 | nada a fazer: é ferramenta do MCP da EMPRESA | |
| O "Não enviar aviso de caso" por pessoa da equipe (#4989, `settings.aviso_de_caso_nao_avisar`): no destino `responsavel` a cadeia para em quem está marcado e o caso vai ao número da empresa | 1.123 | (MIA-469) ferramenta nova `plataforma_configurar_avisos_da_equipe`, seção `aviso_de_caso`: `conexao`, `telefone`, `destino` ("fixo" ou "responsavel"), `ligado`, `rotulo`, `responder_pelo_whatsapp`, `modelo_id`, `whatsapp_da_equipe` (por e-mail; quem não vem fica como está, #3935) e `nao_avisar` (por e-mail). A porta do upstream (`fn_definir_aviso_de_caso`) exige sessão de admin com MFA; o MCP grava pela cópia do fork, `fn_mia_aviso_de_caso_pela_plataforma` (migration `9180`), com o token como ator, as mesmas recusas e a mesma trilha `ai.case_alert_settings_changed`. A marca vai pela MESMA `gravarMembrosSemAviso` da tela (só a marca não passa pelo RPC, como o `PATCH`), com a trilha `ai.case_alert_nao_avisar_changed`. Só o que vem muda; sem `ligado`, nada liga. Número que já é de cliente é recusado até `confirma_numero_de_cliente: true`; na demonstração, ligar é recusado. A leitura é a seção `avisos_da_equipe` de `plataforma_ver_configuracao` (telefone só com os 4 últimos dígitos). Remover o destinatário e enviar o teste ficam na tela. Desde a MIA-414, a seção `equipe` de `plataforma_ver_configuracao` também devolve `sem_aviso_de_caso`: a lista de quem está marcado e ativo na equipe, só com `user_id` e `nome` (`membrosSemAvisoDeclarados`, jsonb torto vale ninguém marcado). Prova da leitura: `tests/unit/mcp-de-implantacao-escolhas-so-leitura.test.ts`, com a marca da Academia Beta que não aparece para a Academia Alfa | `implantar_configuracao` |

Falta no MCP (cada item com o motivo):

- o módulo conectado na tela (grupo Módulos, rota `/app/m/[modulo]`, eventos 9445 e 9446):
  segue fora pelo mesmo motivo da 1.122 (decidido na MIA-605: as rotas `extensions/*` ficam na tela). As rotas do fork entraram no mapa de áreas do
  token de módulo (`lib/auth/portas-de-token/areas.ts`, trechos `FORK MIA`) para o dia em
  que alguém ligar um módulo;
- os agentes de voz pela aba Telefone (#5066): a voz não tem fiação no fork
  (docs/FORK-MIA.md, "A voz precisa de fiação"). Desde a MIA-616 os números de voz
  (`phone-numbers`, `phone-numbers/[id]`) ficam na tela na catraca, pelo mesmo motivo.

Nada a configurar pela implantação: a importação com "Conferir arquivo" (#4899), a borda
arrastável do card da Agenda (#4450), os modelos Gemini aposentados escondidos do seletor e
os crons que varrem só organizações elegíveis são regra da tela, do agente ou do worker.

### O que chegou do upstream 1.122 (fusão de 21/11, MIA-118)

A fusão entra com um ajuste e sem ferramenta nova.

| novidade do upstream | versão | como o MCP alcança | operação |
|---|---|---|---|
| O funil aceita 100 campos do negócio, não mais 50 (#4780, `MAX_CAMPOS_DO_NEGOCIO`) | 1.122 | `plataforma_garantir_funil` passa a aceitar a lista `campos` até o mesmo teto, lido da constante do upstream (antes cortava em 50 por conta própria). A cota do negócio continua conferida por `gravarConfiguracaoDoFunil`, a gravação da tela | `implantar_configuracao` |
| O módulo desligado por empresa passa a valer também em Propostas, Empresas, setores, avisos e nos crons de proposta (#4960, #4963, #4971) | 1.122 | já alcançava: `plataforma_definir_modulo_da_empresa` grava a mesma linha de `organization_modules`. O efeito dela fica maior. No fork a TELA de Empresas continua aberta sem o módulo (docs/fork/empresa-unica.md, seção 4); fecham as rotas do módulo | `gerir_modulo_opcional` |
| `crm_send_whatsapp_message` aceita `media_storage_path` e `media_filename` (#5034) | 1.122 | nada a fazer: é ferramenta do MCP da EMPRESA, e o MCP de plataforma não envia mensagem | |
| O "Bloquear chamadas recebidas" (Configurações › Segurança, `organizations.settings.calls.block_incoming`, evento `call.received` do WAHA) | 1.122 | só leitura; gravar espera decisão. Desde a MIA-414, a seção `atendimento` de `plataforma_ver_configuracao` devolve `bloquear_chamadas_recebidas`, pela régua da ingestão (`bloqueioDeChamadasLigado`, `lib/organizacao/bloqueio-de-chamadas.ts`: só o booleano `true` liga). Gravar fica de fora: ligado, a ligação de voz do cliente final é recusada na hora, então pede decisão antes de a implantação ligar sozinha. Nasce desligado. Prova: `tests/unit/mcp-de-implantacao-escolhas-so-leitura.test.ts`, com o bloqueio da Academia Beta que não aparece para a Academia Alfa | leitura |
| O resumo das 7h só nos dias com agendamento (`config_aviso_de_agendamento.resumo_so_com_agendamento`, 9434, #4988) | 1.122 | (MIA-469) `plataforma_configurar_avisos_da_equipe`, seção `aviso_de_agendamento`: `usar_numero_do_aviso_de_caso` ou `conexao` e `telefone` próprios, `grupo` (conferido no canal, como a tela), `ligado`, `lembrar_antes` (9326) e `resumo_so_com_agendamento`. As três portas do upstream (0753/9060, 9326, 9434) exigem sessão de admin com MFA; o MCP grava pela cópia do fork, `fn_mia_aviso_de_agendamento_pela_plataforma` (migration `9180`), as três numa transação só, com a trilha `agenda.aviso_whatsapp_configurado`. Ausente não mexe no lembrete nem no resumo, e o aviso novo nasce desligado. A leitura é a seção `avisos_da_equipe` de `plataforma_ver_configuracao` | `implantar_configuracao` |

Falta no MCP (cada item com o motivo):

- o módulo conectado (9436 a 9442: pacote, interruptor, consentimento por área, token de uma
  hora, rotas `/api/v1/extensions/*`): superfície nova de autorização, instalada pelo
  administrador da instalação. Decidido na MIA-605: fica na tela (ver "A fatia configuração da
  empresa da catraca do MCP").

Nada a configurar pela implantação: a foto do contato no card, "Suas campanhas" por nicho,
o contador de Tarefas no menu, a lista de horários livres como evidência da conferência de
promessa (#4933), o aviso do funil de entrada por número na tela do agente (#4940) e o
preço novo do Gemini 3.5 Flash são regra da tela, do agente ou do catálogo de modelos.

### O que chegou do upstream 1.121 (fusão de 20/11, MIA-113)

A fusão entra sem ferramenta nem campo novo no MCP de plataforma. Nenhuma rota espelhada da
seção 5 mudou de regra: as rotas que o MCP espelha e que a faixa tocou (`pipelines`,
`pipelines/[id]`, `pipelines/[id]/agent-mapping`, `ai/knowledge/sources`) só trocaram a
porta (sessão ou token `dsk_`, `resolveAuthDual`) e chamam as mesmas funções compartilhadas
(`criarFunil`, `atualizarFunil`, `gravarMapeamentoDoAgente`, `criarMaterial`). Duas mudanças
nelas, que valem também para o MCP: o audit leva `actor_api_token_id` quando a escrita veio
por token, e o `criarMaterial` recusa `source_metadata.blob_path` fora da pasta da empresa
(`caminhoDaOrganizacao`, regra nova do upstream).

Falta no MCP (cada item com o motivo):

- as ~130 rotas `/api/v1/*` de configuração que passaram a aceitar token `dsk_` com
  `config:read`/`config:write` e papel admin: o MCP de plataforma pode, depois, trocar
  caminhos próprios por elas. Não é campo nem ferramenta nova; é decisão de desenho, e fica
  para um PR próprio depois da revisão das sobreposições abaixo;
- o MCP da EMPRESA ganhou 7 ferramentas para ver, corrigir, testar, publicar e reverter
  assistentes pelo ChatGPT (`lib/mcp/tools/agentes.ts`, #4805). A conferência da sobreposição
  com o MCP de plataforma está logo abaixo (MIA-115); o que sobrou dela para o MCP de
  plataforma está na lista do fim da conferência.

#### O MCP de agentes da empresa e o MCP de plataforma (MIA-115, 23/11)

Os dois editam o mesmo agente, por caminhos diferentes, e convivem:

- o do upstream é do **admin da empresa** pelo ChatGPT (token da conexão de aplicativo, papel
  admin, `mcp:read`/`mcp:write`, `apenasHumano`: nunca entra no turno do agente) e passa por
  `lib/ai/agents/edicao.ts`, o mesmo código da tela do agente;
- o nosso é da **implantação** (token de plataforma, operações `implantar_configuracao` e
  `colocar_no_ar`) e passa por `lib/implantacao/agente.ts`.

Os dois aplicam a trava da IA (`lib/ai/trava-da-ia.ts`), cada um no seu caminho. No caminho do
upstream o ator do token não traz `quemPede` e vale `TOKEN_NAO_ESCOLHE_IA`: provedor, modelo e
chave nunca mudam pelo token. A cerca é o `describe` "edição pelo token do MCP" em
`tests/unit/trava-da-ia-portas.test.ts` (rascunho novo, rascunho existente, publicar versão de
modelo antigo, reverter, cada um com o controle da plataforma, e o esquema).

| Do upstream (MCP da empresa) | O que faz | No MCP de plataforma | Conclusão |
|---|---|---|---|
| `crm_list_ai_agents` | lista os assistentes com a versão publicada (voz), o rascunho e o número | `plataforma_ver_agentes` (mais: situação no ar, o que falta para publicar, pacotes, funis, horário da IA) | conviver; nada a trazer |
| `crm_get_ai_agent_version` | as instruções inteiras e as configurações de uma versão (publicada, rascunho ou por número) | `plataforma_ver_agentes` com `agente` (prompt e configuração da versão vigente) | conviver. O nosso não lê versão antiga por número; a implantação não precisou até hoje |
| `crm_get_ai_agent_turn` | por que o assistente respondeu assim numa conversa: a versão que respondeu, as ferramentas chamadas, o turno abortado e o motivo | não tem | falta (lista abaixo) |
| `crm_save_ai_agent_draft` | rascunho por troca exata, anexar ao fim ou texto inteiro, em 1 a 5 assistentes, e as configurações (voz, ferramentas, passar para pessoa, dividir mensagens, ver imagens) | `plataforma_garantir_agente` (rascunho com o pedido inteiro, idempotente) | conviver. **No fork o esquema não tem `provedor` nem `modelo`** (MIA-115): o ChatGPT não promete uma troca que a trava ignoraria, e quem manda recebe a recusa do esquema (`.strict()`) |
| `crm_test_ai_agent_version` | simula uma mensagem contra uma versão; nada é enviado, gasta crédito de IA | não tem | falta (lista abaixo) |
| `crm_publish_ai_agent_version` | publica uma versão, com as checagens da tela | `plataforma_publicar_agente` (lista todas as pendências e quem resolve cada uma) | conviver |
| `crm_rollback_ai_agent` | copia uma versão antiga numa versão nova e a publica | `plataforma_reverter_agente` (MIA-358), com `plataforma_ver_versoes_do_agente` para escolher o número | conviver |

Cuidados para quem implanta, agora que o dono também edita:

- **O rascunho é um só.** Os dois caminhos partem do rascunho vigente do agente: o que o dono
  deixou no rascunho pelo ChatGPT vai junto quando a implantação publica, e vice-versa. Antes de
  `plataforma_publicar_agente` num cliente que já está no ar, leia o rascunho com
  `plataforma_ver_agentes` (`agente`).
- **`prompt` substitui o texto inteiro.** `plataforma_garantir_agente` com `prompt` regrava as
  instruções inteiras, inclusive uma correção que o dono fez pelo ChatGPT. Num cliente no ar,
  leia a versão vigente antes e parta dela.
- **Ferramenta solta.** `ferramentas_adicionar` do dono não passa pelos pacotes: ele pode dar
  uma capacidade avulsa (as do administrador a ferramenta recusa). Uma
  `plataforma_garantir_agente` com `pacotes` monta a lista de novo pelos pacotes.
- **O dono não vê o modelo.** Desde a MIA-304, `crm_list_ai_agents`, `crm_get_ai_agent_version`
  e `crm_get_ai_agent_turn` não devolvem modelo nem provedor (a IA é da plataforma,
  `docs/fork/ia-da-plataforma.md`, seção 7). Cerca: `tests/unit/mcp-do-crm-sem-modelo-ao-cliente.test.ts`.
- **O teste gasta a IA da plataforma.** `crm_test_ai_agent_version` é o mesmo botão "Testar" da
  tela e roda com a IA da plataforma, como pela tela. Não é envio a ninguém.

Falta no MCP de plataforma, da conferência (cada item com o motivo; nenhum entra na MIA-115, que
não cria ferramenta de edição de assistente):

- ler o porquê de uma resposta numa conversa (o equivalente de `crm_get_ai_agent_turn`): é o
  diagnóstico de suporte que mais falta, mas lê conversa de cliente, e o MCP de plataforma até
  hoje só lê contagem de conversa (`plataforma_ver_conversas_do_mes`). Pede decisão sobre o que
  pode voltar (sem texto da mensagem do cliente) e ferramenta própria;
- testar um rascunho com uma mensagem antes de publicar (o equivalente de
  `crm_test_ai_agent_version`): gasta IA da plataforma por chamada; pede decisão de teto antes
  de virar ferramenta.

Voltar um agente para uma versão anterior saiu desta lista na MIA-358: `plataforma_reverter_agente`
e `plataforma_ver_versoes_do_agente` (tabelas acima).

Nada a configurar pela implantação: o motivo real do adiamento do follow-up, o visto azul do
WAHA sem "Guardar histórico" (#5015), o aviso crítico quando a IA não responde nem após a
correção, o PDF escaneado que deixa de ser falha crítica, os ganhos do Desempenho por funil
(#4931) e o custo da IA somado no banco são regra do worker, da tela ou do relatório.

### O que chegou do upstream 1.120 e 1.120.1 (fusão de 20/11)

A fusão (MIA-101) entra sem ferramenta nem campo novo. Nenhuma rota espelhada (seção 5)
mudou na faixa. Duas peças que o MCP usa mudaram por baixo e continuam servindo sem ajuste:
o passo do plano de tarefas (`lib/tarefas/plano.ts`) passou a aceitar só `"dono_do_lead"` ou
`{ usuario_id }` (`AtribuicaoDoPasso`), que é o que `lib/implantacao/planos-de-tarefa.ts` já
gravava; e `camposDaRecusa` do catálogo de serviços devolve código da regra em vez de frase,
fora do caminho de `lib/implantacao/produtos.ts` (que só usa `sinaisFixosQueTravamPreco`).

Falta no MCP (cada item com o motivo):

- as duas opções novas da campanha de prospecção: "Aprovar a prévia de cada empresa antes do
  primeiro contato" (#3630, desligada por padrão) e "De onde vem a primeira mensagem", pela
  estratégia do site ou pelo prompt do agente (#4315). Campo novo, só se o MCP passar a montar
  campanha de prospecção, o que hoje ele não faz;
- o setor da tarefa (`lib/tarefas/setores-da-tarefa.ts`, #4883) e a tarefa que se repete todo
  dia ou todo mês (#4595): o plano de tarefas da implantação não tem recorrência nem setor.
  Campo novo de `plataforma_garantir_planos_de_tarefa`, se a implantação quiser montar tarefa
  recorrente para a equipe do cliente.

Nada a configurar pela implantação: as ferramentas de tarefa `crm_create_task`,
`crm_list_tasks` e `crm_update_task` (#4838) são do MCP da empresa e chegam com a fusão; as
abas do Inbox por pessoa (#3313) são preferência de cada usuário; a distribuição que reabre
quando o horário do atendente ou da fila abre (#3916) é passo do `routing-worker`; a falha
permanente de envio (#4723), a voz em WAV no Instagram (#4719) e as linhas "Responsável" e
"Funil" no aviso de negócio para a equipe são regra do worker ou da automação.

### O que chegou do upstream 1.119 (fusão de 19/11)

A fusão (MIA-91, PR #119) entrou sem ferramenta nem campo novo, como na 1.117 e na 1.118.
Uma rota espelhada (seção 5) mudou na faixa: o PATCH de `app/api/v1/products/[id]/route.ts`
ganhou a porta do catálogo de serviços (#3480), e `lib/implantacao/produtos.ts` levou a mesma
regra (com o módulo ligado, o preço de um produto que já existe não fica abaixo do sinal fixo
do serviço; o item sai recusado com o motivo).

O que faltava veio em seguida, num PR próprio (MIA-96): **três campos** em ferramentas que já
existiam, nenhuma ferramenta nova (a contagem não muda) e nenhuma operação nova. Nenhum padrão
mudou, e nada liga sozinho: cada campo só grava quando vem no pedido. A prova está em
`tests/unit/mcp-de-implantacao-novidades-do-upstream-1119.test.ts`, e os três espelhos novos em
`tests/unit/mcp-de-implantacao-espelhos.test.ts`.

| novidade do upstream | versão | como o MCP alcança | operação |
|---|---|---|---|
| O funil de entrada por número (`channel_sessions.entry_pipeline_id` e `entry_stage_id`, 9430): a conversa nova de um número vira negócio no funil e na etapa escolhidos | 1.119 | campo `funil_de_entrada: { funil, etapa? }` em `plataforma_configurar_canal`, funil e etapa pelo nome ou id. Espelho de `PATCH /api/v1/channel-sessions/[id]/entrada` (`lib/implantacao/funil-de-entrada.ts`), com as conferências da rota: funil vivo da organização, etapa aberta (nem ganho nem perdido) desse funil, etapa nula sem funil; a trilha é `channel.entry_pipeline_changed`. `funil: null` volta ao funil padrão. Diferente da rota: etapa sem funil é recusada (a rota zera calada). A seção `canais` de `plataforma_ver_configuracao` devolve `funil_de_entrada` de cada número (`padrao`, `funil`, `etapa`). Muda onde nasce o card NOVO; os que existem não mudam, e a campanha com funil próprio e quem já é cliente seguem a regra deles (`lib/leads/nascimento-do-lead.ts`) | `implantar_configuracao` |
| A Operação do dia (`settings.operacao_do_dia`): as etiquetas de conversa de cada seção da tela, os pedaços de nome de etapa que contam como proposta e o relatório diário (ligado e hora) | 1.119 | campo `operacao_do_dia: { etiquetas?, etapas_de_proposta?, relatorio? }` em `plataforma_configurar_atendimento`. A régua é a de `PATCH /api/v1/operacao/configuracao`: `configuracaoSchema.strict()`, a leitura com padrão `lerConfiguracao` e a mescla da rota (etiquetas e relatório chave a chave, a lista de etapas substituída); a trilha é `settings.operacao_do_dia_updated` com o antes e o depois. Diferente da rota: pedido igual ao lido (inclusive o padrão) não escreve. A seção `atendimento` devolve `operacao_do_dia`. O relatório fica guardado na tela, para a equipe: não é enviado a ninguém | `implantar_configuracao` |
| O primeiro nome do cliente no aviso de transferência à equipe (`settings.crm.aviso_transferencia_com_nome`, a ação `definirNomeNaTransferencia`) | 1.119 | campo `aviso_de_transferencia_com_nome` em `plataforma_configurar_atendimento`, pela mescla da ação (o resto de `settings.crm` fica), com a trilha dela (`crm.aviso_nome_na_transferencia_alterado`). Ausente no banco continua DESLIGADO (o aviso padrão leva só o link, por privacidade), e pedir `false` numa empresa que nunca mexeu não grava a chave. A seção `atendimento` devolve `aviso_de_transferencia: { avisar_nas_transferencias, com_o_primeiro_nome_do_cliente }`. ATENÇÃO: a lista da fusão dizia "nome do atendente" e "o texto que o cliente final recebe"; no código é o primeiro nome do CLIENTE, no aviso que vai ao número de avisos da EQUIPE. O cliente final não recebe nada diferente; o que muda é dado pessoal saindo para um WhatsApp fora do sistema, e a descrição do campo manda ligar só a pedido da empresa | `implantar_configuracao` |
| A meta de vendas por vendedor (`crm_metas.vendedor_id`, 9410) e a meta em valor (`valor_vendido`, em centavos), a tela Configurações › Metas (`definirMetaMensal`) | 1.119 | campo `metas_por_vendedor: [{ vendedor, indicador, alvo, mes? }]` em `plataforma_configurar_empresa` (MIA-442). ESPELHO da ação, que é presa à sessão (`lib/implantacao/metas-por-vendedor.ts`, impressão na cerca dos espelhos): os mesmos tetos (1 milhão de vendas, R$ 20 milhões em centavos), o vendedor membro ativo da empresa, a linha buscada pela chave do índice parcial (mês, indicador, sem funil, vendedor) e atualizada ou inserida, a mesma trilha (`crm_meta.created` ou `crm_meta.updated`, com `alvo_anterior`). Diferente da tela: o vendedor é dito pelo nome completo ou pelo e-mail (nome de duas pessoas é recusado, e quem não está na equipe ou saiu também, com a lista de quem existe); o `indicador` é obrigatório (a unidade do alvo muda entre os dois); `mes` ausente é o mês corrente no fuso da empresa; meta igual à gravada responde `ja_estava` e não escreve; o lote inteiro é conferido antes da primeira escrita. A leitura é a seção `metas` de `plataforma_ver_configuracao`. O upstream não tem meta por agente de IA em `crm_metas` (só empresa, funil e vendedor), então não há o que levar. Não muda nada do que o cliente final vê | `implantar_configuracao` |

Falta no MCP (cada item com o motivo):

- ~~o teto de respostas da IA por conversa por empresa (#4590)~~: entrou na MIA-602, com
  `plataforma_configurar_respostas_da_ia` e `plataforma_ver_respostas_da_ia` (seção 3, "A fatia
  IA da catraca do MCP"). A decisão do teto duplo (seção 3.1 do PR #119: conviver ou encaixar o
  nosso no dele) continua aberta e não muda com isso: os dois tetos convivem como antes, e a
  leitura mostra os dois lado a lado;
- ~~o catálogo de serviços (9432)~~: entrou na MIA-536, com `plataforma_garantir_servicos` e
  `plataforma_ver_servicos` (seção 3). O módulo é da INSTALAÇÃO (módulo de tabela, ADR-0002), e
  não por empresa: com ele desligado, as duas ferramentas recusam e dizem o caminho;
- o modelo do decisor do Jev escolhido na tela (`lib/ai/decisao/`), com aceite novo a cada
  troca: muda quem recebe a mensagem do cliente e o aceite de privacidade, então pede decisão
  do Gabriel antes.

Entrou na MIA-96 (ver a tabela): o funil de entrada por número, a Operação do dia e o primeiro
nome do cliente no aviso de transferência. Entrou na MIA-442: a meta de vendas por vendedor e em
valor (prova em `tests/unit/mcp-de-implantacao-meta-por-vendedor-e-cor-por-canal.test.ts`).

Nada a configurar pela implantação: o fim do envio no ledger (9407), o propósito da leitura do
CPF (9423), a religação da conexão presa em "Conectando…" e o texto de `crm_list_pipelines` com
os campos do funil (#4667, o MCP da empresa) são regra do banco, do worker ou da ferramenta.

### O que chegou do upstream 1.118 (fusão de 18/11, segunda do dia)

A fusão (MIA-73, PR #113) entrou sem ferramenta nem campo novo, como na 1.117. O que
faltava veio em seguida, num PR próprio (MIA-79): **duas ferramentas novas** (a lista vai de
122 a 124), uma operação nova, `gerir_modulo_opcional`, e três campos em ferramentas que
já existiam. A prova está em
`tests/unit/mcp-de-implantacao-novidades-do-upstream-1118.test.ts`, e os três espelhos
novos em `tests/unit/mcp-de-implantacao-espelhos.test.ts`.

| novidade do upstream | versão | como o MCP alcança | operação |
|---|---|---|---|
| Módulos opcionais por empresa (`organization_modules`, 9416, #3868) | 1.118 | ferramenta nova `plataforma_definir_modulo_da_empresa` (descrita em "O módulo opcional por empresa", nesta seção), e `plataforma_ver_cliente` devolve `modulos_opcionais` (a leitura do upstream, `lerModulosDaEmpresa`). `capacidadesOferecidas` (`lib/implantacao/capacidades.ts`) continua perguntando só pela instalação, como `GET /api/v1/mcp/tools` (F2 do #3868): as duas mudam juntas quando ele mudar a rota | `gerir_modulo_opcional` |
| A marca "A IA pode ler este campo" (`ia_pode_ler`, #4684): campo sem ela fica no card e não vai ao modelo | 1.118 | campo `ia_pode_ler` em cada campo de `plataforma_garantir_funil`: `true` grava a marca, `false` a apaga (como a tela), ausente não mexe, e o campo novo nasce desmarcado. Só no campo do NEGÓCIO (no do contato, recusa). A ferramenta nunca marca sozinha. `plataforma_ver_funis` devolve `ia_pode_ler` por extenso em cada campo | `implantar_configuracao` |
| A cor da etapa ganhou tela e régua (#4802) | 1.118 | `cor` já existia em `plataforma_garantir_funil`; agora vai por `atualizarEtapa` (`normalizarCorDaEtapa`, auditoria `pipeline.stage_updated`), como a tela, e não mais por escrita direta | `implantar_configuracao` |
| O critério da etapa (`crm_stages.description`, #4836): o texto que o agente lê em `crm_list_stages` para decidir mover o card | 1.118 | campo `criterio` em cada etapa de `plataforma_garantir_funil`, pela mesma `atualizarEtapa` (teto de 500 de `validarDescricaoDeEtapa`; vazio vira `null`). `plataforma_ver_funis` devolve `criterio`. Escrever o critério muda para onde o agente move os cards | `implantar_configuracao` |
| A tela inicial por empresa e por pessoa (`interface_settings.inicio`, #4864) | 1.118 | ferramenta nova `plataforma_definir_tela_inicial` (na tabela da Montagem). A seção `equipe` de `plataforma_ver_configuracao` devolve a tela inicial da empresa, as opções e a de cada pessoa. Dois espelhos: `atualizarInterfaceDaEmpresa` e `PATCH /api/v1/team/[user_id]/interface` | `implantar_configuracao` |
| As ferramentas do MCP da empresa que mudaram: `crm_update_lead` com `tags_adicionar` e `tags_remover` (#4666), a idempotência de envio (#4850) e `crm_update_stage` gravando o critério (#4843) | 1.118 | já alcançava: nenhuma ferramenta nova no catálogo, e `plataforma_garantir_agente` e `plataforma_listar_modelos` leem o catálogo servido (`catalogoServido`), sem cópia. O MCP de plataforma não envia mensagem nem atualiza negócio, então a idempotência e as etiquetas não têm par aqui. A cerca da faixa reprova se as três sumirem do catálogo ou dos pacotes | |
| A cor e o critério na leitura do mapeamento do agente (#4802, #4836) | 1.118 | a rota do mapeamento continua chamando `gravarMapeamentoDoAgente` (`lib/leads/agent-mapping-operations.ts`), a gravação que o MCP compartilha | `implantar_configuracao` |

Falta no MCP (cada item com o motivo):

- a Efi como provedor da cobrança do dono (9418, #4095): só se a cobrança do upstream
  um dia for ligada no fork, que hoje cobra pela jornada de assinatura (Asaas). Decisão
  que não foi tomada (MIA-79).

Nada a configurar pela implantação: a comanda que não atravessa a empresa (9413), a
busca de contatos pelo índice (9421) e a carência de 10 s antes do modelo pago (#4835,
variável `FOLLOWUP_CARENCIA_DO_MODELO_MS` do worker) são regra do banco ou do ambiente.

### O que chegou do upstream 1.117 (fusão de 18/11)

A fusão (MIA-62) entrou sem ferramenta nem campo novo: só o ajuste para nada quebrar (o
`prazo` do passo do plano de tarefas). O que faltava veio em seguida, num PR próprio
(MIA-67): **três ferramentas novas** (a lista vai de 119 a 122, com a do consumo de IA da MIA-44 já dentro) e uma operação nova,
`revogar_conexao_do_mcp`. A prova está em
`tests/unit/mcp-de-implantacao-novidades-do-upstream-1117.test.ts`.

| novidade do upstream | versão | como o MCP alcança | operação |
|---|---|---|---|
| A ferramenta `crm_count_leads` do MCP da empresa: conta negócios por funil, etapa e situação sem listar nenhum (`countLeadsHandler`) | 1.117 | como capacidade do agente, já alcançava: o catálogo da instalação a traz no pacote "reter", que `plataforma_garantir_agente` liga (`pacotes: ["reter"]` grava `crm_count_leads` no rascunho) e `plataforma_listar_modelos` (seção `capacidades_do_agente`) ensina. ATENÇÃO: o agente que já tinha o pacote "reter" inteiro passa a aparecer sem ele em `plataforma_ver_agentes` (`pacotes_ligados`) até o pacote ser ligado de novo, porque o pacote ganhou uma capacidade; é a régua do upstream, a mesma da tela. Para a implantação, a ferramenta nova `plataforma_contar_negocios` conta pela MESMA porta (o total e o total por situação, com funil e etapa pelo nome) | leitura |
| O token de integração `dsk_` nas rotas de leads e de propostas (`requireRole` virou `resolveAuthDual`, #4390) | 1.117 | nada a configurar: o MCP de plataforma não passa por rota nenhuma delas, só pelos handlers compartilhados (`app/api/v1/leads/_handler.ts`), que ganharam o filtro de organização em mais leituras e o `actorApiTokenId` na trilha. A cerca do arquivo de prova reprova se um arquivo de `lib/mcp-plataforma` importar uma dessas rotas | |
| O OAuth do MCP (9390): o aplicativo conecta ao `/api/mcp` pelo consentimento do administrador da empresa, com um token `dsk_` marcado `aud:mcp` | 1.117 | duas ferramentas novas: `plataforma_ver_conexoes_do_mcp` (leitura) e `plataforma_revogar_conexao_do_mcp` (operação `revogar_conexao_do_mcp`), descritas em "As conexões de aplicativo ao MCP da empresa", nesta seção. Criar conexão fica de fora: o consentimento é da pessoa | `revogar_conexao_do_mcp` |
| O prazo do passo do plano de tarefas pode contar de um campo de data do negócio (`prazo`, 9404, #4717) | 1.117 | `plataforma_garantir_planos_de_tarefa` grava o passo com `prazo` no modo de sempre (`dias_a_partir_de_hoje`) e mantém `vence_em_dias`; `plataforma_ver_configuracao` (seção `planos_de_tarefa`) passa a devolver o `prazo`, inclusive o de campo de data feito na tela | `implantar_configuracao` |
| Os prazos dos fluxos de negócio parado, etapa por etapa (tela Follow-up por etapa) | 1.117 | já alcançava: o prazo é o `trigger_config.dias` do próprio fluxo, o mesmo que `plataforma_garantir_automacao` grava | `implantar_configuracao` |
| A cor por canal no aviso de mensagem nova da equipe (`settings.notificacoes.cor_por_canal`, a ação `definirCorPorCanal`, #4094) | 1.117 | campo `cor_por_canal_no_aviso` em `plataforma_configurar_atendimento` (MIA-442), pela mescla da ação (o resto de `settings.notificacoes`, como o conteúdo na tela bloqueada, fica), lida pela mesma régua (`corPorCanalLigada`), com a trilha dela (`notificacoes.cor_por_canal_alterada`, com `anterior` e `novo`). Espelho conferido pela impressão da ação. Ausente no banco é LIGADA (o padrão da tela), e pedir `true` numa empresa que nunca mexeu não grava a chave. A seção `atendimento` de `plataforma_ver_configuracao` devolve `aviso_de_mensagem: { cor_por_canal, cores, demais_canais }`: cada canal da paleta da tela com o rótulo e a cor (o token do tema, `var(--color-canal-…)`; desligada, todos no neutro). Só visual, para a equipe; o cliente final não vê nada diferente | `implantar_configuracao` |

Falta no MCP (cada item com o motivo):

- o manual "MCP da MIA" do assistente (`lib/assistente/manuais-das-telas.ts`) ainda só
  ensina o token colado à mão, e o ChatGPT, que está nas palavras dele, conecta pelo
  OAuth. Mudar o manual muda o que a equipe do cliente lê no assistente: fica para o
  Chefe decidir (MIA-67);
- o prazo por campo de data em `plataforma_garantir_planos_de_tarefa` (hoje só o modo de
  sempre): campo novo de uma ferramenta que já existe, fora do recorte da MIA-67;
- o agente da campanha de entrada (`campaign_entry_agent_id`, 9415) e a troca silenciosa
  do roteador: campos novos de campanha e de roteador, e os dois mudam quem responde ao
  cliente final (ligados, falam com ele), então pedem decisão antes.

A cor por canal no aviso de mensagem saiu desta lista na MIA-442 (ver a tabela).

Nada a configurar pela implantação: as identidades de rede social do contato (9419) são
gravadas pela ingestão, e o compromisso cancelado que deixa excluir o contato (9405) é
regra do banco.

### A Análise do funil e as conversas do mês (MIA-103)

Duas leituras, sem operação, para quem atende a Time responder sobre um cliente sem abrir a
conta dele (mapa do sistema, 2.2 e 2.3):

- `plataforma_ver_analise_do_funil` devolve o mesmo corpo da rota `/api/v1/metrics/funil`
  (a tela Painéis > Análise do funil), com `empresa`, `fuso` e `periodo` na frente. A rota faz
  as leituras dentro dela, então a ferramenta é um ESPELHO (`lib/implantacao/analise-do-funil.ts`):
  as mesmas seis leituras paginadas, cada uma com `organization_id` da empresa conferida, as
  duas grafias de `stage_changed` e as mesmas funções de conta. A rota está na lista da seção 5
  (`tests/unit/mcp-de-implantacao-espelhos.test.ts`), e o teste da ferramenta chama a rota sobre
  o mesmo banco e exige os mesmos números. `mes` é o mês do calendário no fuso da empresa (de
  00h do dia 1º a 00h do dia 1º seguinte; o corrente, até agora); sem `mes`, os 7, 30 ou 90 dias
  da tela.
- `plataforma_ver_conversas_do_mes` pergunta ao motor dos relatórios (`fn_mia_relatorio`) a
  fonte "conversas" agrupada por "quem", com as medidas `qtd`, `resolv`, `tresp` e `tresp90`: os
  pedidos dos painéis "Atendimento" e "Tempo de resposta" juntos, e o do relatório montado na tela. O mês corrente é o
  "Este mês" do motor (até hoje); um mês anterior vai como período personalizado do dia 1º ao
  último dia. O motor decide quem respondeu: `equipe` quando uma pessoa respondeu (mesmo depois
  do agente), `agente` quando só a IA respondeu, `sem_resposta` quando ninguém respondeu. Os
  três vêm sempre, com zero quando o motor não devolve o grupo.

As duas recusam mês que ainda não começou no fuso da empresa (o zero pareceria medição) e não
devolvem nome de pessoa, contato nem conversa: só números somados. Fuso vazio ou que não existe
vale Brasília (`fusoUtilizavel`), como no resto dos relatórios.

### O horário de atendimento da IA (.85)

Função do fork, não do upstream, e entra no MCP na mesma versão. A prova está em
`tests/unit/mcp-de-implantacao-horario-da-ia.test.ts` (a contagem segue 69:
nenhuma ferramenta nova).

A regra: dentro das faixas a IA está ATIVA e responde; fora delas está INATIVA,
não responde a mensagem que chegou, nem depois, e a conversa fica com a equipe
(sem aviso automático). Os toques de follow-up que caem com ela inativa esperam
a próxima abertura. O dado mora na versão (`trigger_config.filters.horario_da_ia`)
e vale ao publicar; a régua está em `lib/agent-engine/agent/horario-da-ia.ts`.

| o que | como o MCP alcança | operação |
|---|---|---|
| As faixas | `horario_de_atendimento` de `plataforma_garantir_agente` passa a aceitar `{ faixas: [{ dias, inicio, fim }], fuso? }`: até 6 faixas por dia, `"24:00"` como fim do dia, faixas que se cruzam são unidas, a que passa da meia-noite é recusada (são duas). Sem `fuso`, o da empresa. Grava na forma canônica (o pedido repetido responde `ja_estava`) e zera o `business_hours` do upstream. `null` tira o horário | `implantar_configuracao` |
| O formato antigo | `{ inicio, fim, dias, fuso? }` continua aceito e vira UMA faixa, com a regra nova | `implantar_configuracao` |
| As recusas | zero faixas ("Sem nenhuma faixa a IA nunca responde. Para parar o agente, use Pausar."), a faixa que passa da meia-noite, mais de 6 faixas num dia, e `aviso_fora_do_horario` junto com o horário da IA (inativa quer dizer que a equipe atende) | |
| A leitura | `plataforma_ver_agentes` devolve, por agente, `horario_de_atendimento` da versão PUBLICADA: `faixas`, `fuso`, `ativa_agora`, `proxima_troca` (`em`, `texto` como "hoje às 17:30", `fica`), `janela_de_resposta_do_numero` e `fora_da_janela_de_resposta_do_numero`. Com `agente`, a versão vigente traz o horário dela (o rascunho, se houver) | |
| A janela de RESPOSTA do número | campo novo `janela_de_resposta: { inicio_hora, fim_hora }` (0 a 24; `null` volta a seguir a janela de disparo) em `plataforma_configurar_canal`, pela régua de `PUT /api/v1/ai/pacing`: grava só `resposta_start_hour`/`resposta_end_hour`, reprograma os turnos que esperavam a janela e audita `ai.pacing_knobs_updated`. Disparo, retomada e prospecção não mudam. `plataforma_ver_configuracao`, seção `canais`, devolve a janela | `implantar_configuracao` |

### O assistente da MIA (.88)

Função do fork ([`assistente.md`](assistente.md)), e entra no MCP na mesma versão. A
prova está em `tests/unit/mcp-de-implantacao-assistente.test.ts`, que guarda a
CONTAGEM da lista (74). Uma operação nova, `responder_chamados`: responder FALA, em nome
da Time Company, com a equipe do cliente (no assistente, no sino e por e-mail), e isso
não é montagem. O token que já existe não a tem: para usar
`plataforma_responder_chamado`, marque a caixinha nova em Admin › Tokens de plataforma.

| ferramenta | o que faz | operação | reexecução |
|---|---|---|---|
| `plataforma_configurar_assistente` | liga e desliga o assistente na empresa (`ligado`), diz quais papéis usam (`papeis`), o limite de perguntas por pessoa por dia (padrão 50, até 1000) e se o resumo da manhã nasce ligado (`resumo_da_manha_padrao`, padrão desligado). Só o que vier no pedido muda; devolve o antes e o depois | `implantar_configuracao` | mesma resposta, sem efeito novo |
| `plataforma_garantir_conhecimento_do_assistente` | a base própria da empresa ("como trabalhamos aqui"), por TÍTULO (sem diferença de maiúscula): cria, atualiza ou tira (`remover`). Até 30 itens, texto de até 2000 caracteres | `implantar_configuracao` | o título repetido atualiza em vez de duplicar (`iguais` quando nada mudou) |
| `plataforma_ver_assistente` | a configuração, o uso dos últimos 30 dias por papel (perguntas e pessoas), as perguntas sem resposta (o texto e quantas vezes, nunca a conversa), os itens da base própria e o custo do mês (chamadas e centavos, de `llm_calls` com `purpose = 'assistente'`) | leitura | |
| `plataforma_ver_chamados` | os chamados de uma empresa ou de todas (sem `organization_id`), com o contexto que o assistente juntou; por padrão só os abertos. Os da empresa de demonstração não entram | leitura | |
| `plataforma_responder_chamado` | responde e muda a situação de um chamado pelo NÚMERO; com resposta nova ou ao resolver, quem abriu recebe no assistente, no sino e no e-mail. Recusa o chamado da demonstração | `responder_chamados` | a mesma resposta não entrega de novo |

### Os primeiros passos e as propostas do assistente (.91)

Função do fork ([`primeiros-passos.md`](primeiros-passos.md)), e entra no MCP na mesma
versão. A prova está em `tests/unit/mcp-de-implantacao-primeiros-passos.test.ts` (o
caminho inteiro de uma proposta no banco em memória) e a CONTAGEM (94, com as nove da
cobrança da .90) no teste da cobrança. Nenhuma operação nova: decidir uma proposta cria configuração em rascunho,
como `plataforma_garantir_agente`, e usa `implantar_configuracao`.

| ferramenta | o que faz | operação | reexecução |
|---|---|---|---|
| `plataforma_ver_implantacao` (cresce) | duas áreas novas: `primeiros_passos` (os passos do `/onboarding` do upstream, feito, pulado ou pendente; o segmento confirmado; e, quando o cliente entrou com o Facebook e o número não chegou, o item "com o humano" de quem faz: a plataforma, em Admin › Cadastro incorporado) e `plano_e_cobranca` (assinou ou não, lido de `cobranca_assinaturas`; cobrança desligada, empresa isenta ou demonstração = não se aplica). E o `rotulo_do_cliente`: os mesmos itens nas colunas preenchido / posso completar / preciso confirmar, com quem faz, do que depende, o que não se aplica, se aparece no Início (`aparece_no_inicio`, e por quê) e a evolução dos retratos | leitura | não grava nada, nem retrato |
| `plataforma_ver_propostas_do_assistente` | as propostas que o assistente preparou numa empresa (agente do modelo, funil do quadro pronto, follow-up do modelo): o que muda, a situação, quando foi decidida, a peça criada e se o follow-up já saiu com o agente; e a evolução do "o que falta" | leitura | |
| `plataforma_decidir_proposta_do_assistente` | aplica ou recusa uma proposta pelo MESMO caminho do cartão: pendente vira aprovada e só então aplicada (a ordem é do banco, 9080); a peça nasce em rascunho e nada é publicado. Se a peça falhar, a proposta fica aprovada com o erro | `implantar_configuracao` | aplicada de novo devolve `ja_estava`; recusar a aplicada é recusado |

O MCP não PROPÕE: propor é do assistente, na conversa de quem administra ou gere a
empresa.

### O assistente ensina (.93)

Função do fork ([`assistente.md`](assistente.md), seção 11), e entra no MCP na mesma versão. A
prova está em `tests/unit/mcp-de-implantacao-trilhas.test.ts` e a CONTAGEM (98 na .93, 99 com a .94) no teste da
cobrança. Nenhuma operação nova: configurar trilhas é montagem (`implantar_configuracao`), e anotar
uma melhoria do produto é a Time falando do produto (`responder_chamados`, a mesma caixinha de
responder chamado).

| ferramenta | o que faz | operação | reexecução |
|---|---|---|---|
| `plataforma_ver_trilhas` | o catálogo das trilhas (passos, o que cada passo confere, o papel) e o progresso de uma empresa por pessoa: nome, feita ou pausada em qual passo, desde quando; as da empresa com `feita_na_empresa` lida agora; a configuração e a recomendada no Início. Sem conversa nenhuma | leitura | |
| `plataforma_configurar_trilhas` | `desligar` e `ligar` trilhas, `recomendada` (ou `null` para a régua padrão) e `recomecar_progresso` (`"todas"` ou o e-mail de uma pessoa: útil na demonstração). Recusa recomendar a desligada | `implantar_configuracao` | o mesmo pedido responde `desfecho: "ja_estava"`, sem gravar nem auditar; quando muda ou recomeça algum progresso, `"atualizou"` |
| `plataforma_ver_onde_os_clientes_travam` | o painel de `/admin/assistente`, de todas as empresas: temas mais perguntados (pelo manual que responderia, e se já há trilha ou guia curto), em que passo cada trilha para (% por passo, a maior queda, perguntas e "Já fiz" que não conferiram por passo), trilhas abandonadas, propostas desfeitas por tipo, perguntas sem resposta (só o texto, mascarado) e a lista de melhorias. Por `periodo_dias` (7, 30, 90) e `segmento`. A demonstração não entra | leitura | |
| `plataforma_anotar_melhoria_do_produto` | anota ou atualiza uma melhoria (`titulo`, `evidencia`, `situacao`: anotada, em_desenvolvimento, no_ar; `origem`). O título é a chave, sem diferença de maiúscula | `responder_chamados` | o mesmo título atualiza (`igual` quando nada mudou) |
| `plataforma_ver_assistente` (cresce) | `trilhas`: começadas, feitas, pausadas e abandonadas (pausadas há mais de 7 dias), no total e por trilha | leitura | |
| `plataforma_ver_implantacao` (cresce) | `rotulo_do_cliente.trilhas_que_ensinam`: a trilha que ensina cada item "preciso confirmar" (o número, o agente, a equipe) | leitura | |
| `plataforma_configurar_assistente` (cresce) | `me_mostra_como`: liga ou desliga a guia na tela; devolve o antes e o depois, sem mexer nas trilhas desligadas | `implantar_configuracao` | |

O MCP não marca trilha como feita (feita vem do estado do sistema), não lê a conversa de ninguém com
o assistente e não toca em nada da lista do "nunca".
### O assistente faz com aprovação (.94)

Função do fork ([`assistente.md`](assistente.md), seção 12; protótipo "ensina e faz"
aprovado em 26/10/2026, tela 7), e entra no MCP na mesma versão. A prova está em
`tests/unit/mcp-de-implantacao-assistente-faz.test.ts` (o caminho de uma peça do dia a dia
no banco em memória: preparar, aplicar pelo MCP, travar, desfazer e "já estava") e a
CONTAGEM (99, com a .93) no teste da cobrança. Nenhuma operação nova: desfazer tira configuração que a
própria proposta criou, como o decidir, e usa `implantar_configuracao`.

| ferramenta | o que faz | operação | reexecução |
|---|---|---|---|
| `plataforma_desfazer_proposta_do_assistente` (nova) | desfaz uma proposta APLICADA pelo MESMO caminho do botão Desfazer do cartão, com as mesmas travas de uso (a etapa com negócio, a etiqueta em uso, a resposta editada, a tarefa concluída, o rascunho publicado, o relatório em painel, a meta mudada, o agente já publicado, o funil com negócio, o follow-up que saiu com o agente). Travada devolve `ok: false`, `desfecho: "travada"` e a frase do porquê, sem mexer em nada. Quem pediu recebe o aviso | `implantar_configuracao` | desfeita de novo devolve `ja_estava`; pendente ou recusada devolve `nao_aplicada` |
| `plataforma_ver_propostas_do_assistente` (cresce) | as nove peças do dia a dia, `tipo` como filtro, quem pediu, a quem foi pedida, quem aprovou e quem desfez (pelo nome), quem aprova aquele tipo, `pedidos_esperando` e, na aplicada, `da_para_desfazer` e `trava_do_desfazer` | leitura | |
| `plataforma_decidir_proposta_do_assistente` (cresce) | aceita as nove peças: a etapa, a resposta rápida, a etiqueta, a tarefa, o rascunho de follow-up, o item de conhecimento, o relatório e a meta nascem pela função da tela, com o cliente de serviço e quem criou o token como ator; a peça "só de quem pediu" continua dela | `implantar_configuracao` | aplicada de novo devolve `ja_estava` |
| `plataforma_configurar_assistente` (cresce) | `tipos_de_proposta` (os tipos que o assistente prepara na empresa; `null` = todos) e `pode_pedir` (quem não aprova manda o cartão pronto a quem aprova; padrão ligado) | `implantar_configuracao` | mesma resposta, sem efeito novo |
| `plataforma_ver_assistente` (cresce) | `propostas_30_dias`: por tipo, preparadas, pedidas, aplicadas, desfeitas, recusadas, vencidas e pendentes | leitura | |

O MCP continua sem propor, sem publicar e sem nada da lista do "nunca" (número, cobrança,
convite, usuários e papéis, chaves, apagar, publicar agente, mensagem a cliente).

### O pagamento no início (.96)

Função do fork ([`pagamento-no-inicio.md`](pagamento-no-inicio.md), seção 8; protótipo "Pagamento
no início" aprovado em 27/10/2026), e entra no MCP na mesma versão, **sem ferramenta nova** (a lista
segue com 99): pagar, escolher a forma e cadastrar o cartão são sempre do cliente, e apagar um
cadastro sem pagamento fica na tela, com a verificação em duas etapas. A prova está em
`tests/unit/mcp-de-implantacao-pagamento-inicial.test.ts`.

| ferramenta | o que muda | operação |
|---|---|---|
| `plataforma_listar_clientes` (cresce) | `situacao_do_pagamento: "aguardando_primeiro_pagamento"`: só as empresas que esperam o primeiro pagamento (a entrada paga, ou o teste que acabou sem a primeira mensalidade), cada uma com `pagamento_inicial`: `forma` escolhida, `situacao` (`sem_cobranca`, `aguardando`, `em_analise`, `recusado`), `modo`, `desde` (a cobrança gerada, ou o cadastro) e `fim_do_teste` | leitura |
| `plataforma_ver_cliente` (cresce) | `pagamento_inicial`: o modo (`entrada_paga` ou `teste`), se espera o primeiro pagamento, a situação (Pix gerado, boleto, cartão recusado, pago, forma escolhida no teste), a forma, o plano, o valor, a cobrança no Asaas (`pay_...`), o vencimento, quando foi gerada, quantas vezes foi refeita, do cartão só o final e a bandeira, se as próximas mensalidades caem nele, o fim do teste e a primeira cobrança, quando pagou e como, o lembrete e os dados fiscais RESUMIDOS (tipo, documento mascarado, razão social, cidade, se o Asaas já os tem). `null` = a empresa não tem o passo; `"nao_lido"` = a leitura falhou | leitura |

O MCP não paga, não gera cobrança, não cadastra cartão, não muda os dados fiscais e não lê o
cartão (o número nunca é gravado).

Falta no MCP: nada que seja montagem. Conferir o pagamento, pôr o cupom e escolher o plano
(`cobranca/pagamento-inicial/conferir`, `.../cupom` e `.../plano`) são do cliente, no passo do
pagamento, e ficam na tela (classe `fica_na_tela` na catraca desde a MIA-665), como as irmãs
`cartao`, `gerar`, `setup` e `dados-fiscais`. A Time troca o plano por `plataforma_atribuir_plano`.

### Cupons, parceiros e comissão (.98)

Função do fork ([`cupons-e-parceiros.md`](cupons-e-parceiros.md); protótipo aprovado em 27/10/2026), e entra no MCP na
mesma versão: **seis ferramentas novas** (com a de etiquetar da .97, a lista vai de 100 a 106). A prova está em
`tests/unit/mcp-de-implantacao-cupons-e-parceiros.test.ts`, e a CONTAGEM no teste da cobrança. Desde a MIA-256 o cupom tem
operação própria, `gerir_cupons` (até ali era `gerir_planos`: um token que só ajustava plano podia dar desconto); o parceiro e o
repasse são da cobrança (`gerir_cobranca`).

| ferramenta | o que faz | operação |
|---|---|---|
| `plataforma_garantir_parceiro` | cria ou muda pelo CPF ou CNPJ: nome, e-mail do extrato, chave Pix, comissão da mensalidade (% e meses: 6, 12, 24 ou `null` = enquanto pagar) e do setup (%). Mudar a comissão vale só para os clientes novos. A mesma entrada não regrava | `gerir_cobranca` |
| `plataforma_ver_parceiros` | as comissões, os cupons, quantos clientes, o que pagaram no mês, o que entra no próximo fechamento; com `parceiro_id`, os clientes com a comissão fixada. Documento e Pix mascarados | leitura |
| `plataforma_garantir_cupom` | cria, muda ou pausa pelo código: desconto em % ou R$ por 1, 3, 6, 12 ou todas as mensalidades, ou dias grátis; desconto no setup; planos (nome ou id); validade; limite; parceiro; comissão própria; `ativo`. Devolve o link que o parceiro divulga | `gerir_cupons` |
| `plataforma_ver_cupons` | o que dá, o setup, os planos, a validade, os usos, a situação (`ativo`, `pausado`, `vencido`, `esgotado`), o parceiro e o link | leitura |
| `plataforma_ver_repasses` | o mês (`competencia: "AAAA-MM"`; sem ela, o último fechado), por parceiro: mensalidades e setups separados (pago, imposto, taxa, líquido, comissão), estornos, total, extrato, anexo e o que já foi pago; `situacao` é `aguardando_nota`, `pronto_para_pagar` ou `pago` | leitura |
| `plataforma_marcar_repasse_pago` | marca o Pix feito por fora, com a data e o autor do token. Sem a nota ou o recibo anexado, recusa. Repetir não muda | `gerir_cobranca` |
| `plataforma_ver_cliente` (cresce) | `cupom_e_parceiro`: o cupom (o que dá, desde quando, se o desconto acabou), o parceiro e a comissão fixada, o setup vendido e o total das comissões. Sem documento nem Pix | leitura |

O MCP não manda dinheiro, não anexa a nota ou o recibo (só pela tela, com o arquivo), não põe nem troca o cupom ou o parceiro de
um cliente (na ficha da empresa, com a verificação em duas etapas) e não anonimiza parceiro.

### A área de cobrança (.96, segunda frente)

Função do fork ([`area-de-cobranca.md`](area-de-cobranca.md); protótipo "Pagamento no início",
telas 3 e 4), e entra no MCP na mesma versão, **sem ferramenta nova** (a lista segue com 99): baixar
a nota, trocar o cartão e corrigir os dados fiscais são do cliente, na tela; apagar um cadastro sem
pagamento é da Time, na tela, com a verificação em duas etapas. A prova está em
`tests/unit/mcp-de-implantacao-area-de-cobranca.test.ts`.

| ferramenta | o que muda | operação |
|---|---|---|
| `plataforma_ver_cliente` (cresce) | `cobrancas`: as cobranças da empresa no Asaas (as 24 mais novas), cada uma com `cobranca` (`pay_...`), `vencimento`, `valor_cents`, `forma`, `situacao` (`paga`, `aberta`, `vencida`, `cancelada`...), `paga_em`, se é mensalidade, o **número da nota fiscal** (`nota_numero`), a situação dela e o **link do PDF** (`nota_pdf_url`), para mandar a nota a quem pedir, e `correcao_pedida` (o chamado "A nota saiu errada" e a situação dele). `null` = a empresa não tem cobrança pelo Asaas; `"nao_lido"` = o Asaas não respondeu (o resto do retrato sai igual) | leitura |

O pedido "A nota saiu errada" chega como chamado (tipo pedido, com a cobrança, a nota e o motivo no
texto) e se responde com `plataforma_responder_chamado`, que já existe. O MCP não troca cartão,
não muda dados fiscais, não cancela nota e não apaga cadastro.

**A cópia dos dados de cobrança (LGPD, .99) fica fora do MCP, de propósito** (a lista segue com
106). Ela leva o CPF ou CNPJ inteiro, o endereço e o WhatsApp de quem assina, e por isso sai só
em Admin › Tenants › a empresa, com a verificação em duas etapas e o Audit Log
(`GET /api/v1/admin/tenants/[id]/dados-de-cobranca`, [`pagamento-no-inicio.md`](pagamento-no-inicio.md),
seção 2). O MCP mostra os dados fiscais só resumidos e com o documento mascarado
(`plataforma_ver_cliente`, `pagamento_inicial.dados_fiscais`). É a mesma regra da cópia do
parceiro (.98), que também não tem ferramenta.

### O raio-X do atendimento (.101)

Função do fork ([`raio-x-do-atendimento.md`](raio-x-do-atendimento.md); protótipo aprovado em 04/11/2026), e entra no MCP na
mesma versão: **quatro ferramentas novas** (a lista vai de 106 a 110). A prova está em
`tests/unit/mcp-de-implantacao-raio-x.test.ts`, e a CONTAGEM no teste da cobrança. Operação nova, `gerir_raio_x`: o raio-X
não mexe em cliente nenhum da MIA, mas gera o link que conecta o WhatsApp de uma empresa à leitura da Time e publica o
relatório para o dono. As ferramentas passam pelo mesmo caminho da tela (`lib/raio-x/acoes.ts`).

| ferramenta | o que faz | operação |
|---|---|---|
| `plataforma_criar_raio_x` | cadastra o raio-X (empresa, segmento, WhatsApp comercial, quem autoriza, período 30/60/90, único ou mensal, horário comercial, empresa da MIA opcional, teto de custo) e devolve o link de conexão (48 h) e a mensagem pronta. Desde a .102, `fonte: "conversas_da_mia"` com `organization_id` e `numeros` (os `channel_session_id` da conta) cria o raio-X do CLIENTE ATIVO, sem conexão: o link é só de autorização | `gerir_raio_x` |
| `plataforma_ver_raio_x` | sem `raio_x_id`, a lista; com ele, a situação, o andamento da leitura, o aceite, o link vigente, o custo e o teto, os relatórios com os números, a evolução desde o anterior da mesma empresa e os links do dono. Desde a .102, a fonte e o aceite (nome completo, e-mail mascarado, data, versão do termo), o bloco do cliente ativo no relatório e, com `organization_id` sem `raio_x_id`, o que dá para ler da conta (números com o id, período, estimativa, se é cliente ativo). Desde a .107, a `origem` (time, cadastro_gratis, avulsa, mensal), a `conta` de quem se cadastrou (nome, e-mail e WhatsApp da pessoa MASCARADOS, e se o lead entrou no CRM da Time), quando o relatório foi entregue, se fechou sem histórico, os `pedidos` de nova análise e, na lista, os preços. Sem telefone de cliente nem trechos de conversa | leitura |
| `plataforma_publicar_raio_x` | marca o rascunho como revisado (com as anotações da Time) e gera o link do dono (7, 30 ou 90 dias); com `revogar_link_id`, revoga um link | `gerir_raio_x` |
| `plataforma_encerrar_raio_x` | derruba a conexão, para a leitura e a análise e agenda a exclusão das conversas (30 dias). O relatório fica | `gerir_raio_x` |
| `plataforma_reler_raio_x` | (.105) lê de novo um raio-X pronto cujo WhatsApp segue conectado: o rascunho do período sai e a leitura recomeça, esperando o histórico. Recusa cliente ativo, desconectado, encerrado, em andamento e período com relatório revisado. Antes, ver `aparelho.conversas_agora` no `plataforma_ver_raio_x` (também da .105) | `gerir_raio_x` |
| `plataforma_precos_do_raio_x` | (.107) vê e define o preço da NOVA ANÁLISE do raio-X por cadastro (avulsa e mensal; a primeira é sempre grátis). Sem `tipo`, só mostra; com `tipo` e `valor_centavos` (500 a 1000000) define, `ativo: false` guarda sem vender, `valor_centavos: null` tira. Sem preço ativo, o pedido na área vira interesse. Não cria cobrança nem muda pedido que já existe. Audita `raio_x.precos_alterados` | `gerir_raio_x` |
| `plataforma_ajustar_raio_x` | (MIA-546) o que se muda depois de criado, como o detalhe da tela (`PATCH /api/v1/admin/raio-x/[id]`, `acaoAlterar`): `organization_id` liga ou, com `null`, desliga a empresa da MIA; `teto_centavos` (500 a 50000) muda o teto de custo da análise. Manda só o que muda; o mesmo valor responde `ja_estava` sem gravar nem auditar. No cliente ativo (`conversas_da_mia`) a empresa é de onde as conversas são lidas e não muda (a recusa manda encerrar e criar outro; a rota não tem essa trava). Não muda o relatório publicado nem os links do dono. Audita `raio_x.alterado` | `gerir_raio_x` |

A quarta (publicar) existe porque a revisão (decisão 10) e o link do dono não cabem nas três do protótipo: ver é leitura, e
criar e encerrar são as pontas do ciclo. O nome tem o verbo "publicar", que a cerca do MCP amarra a `colocar_no_ar`; a
exceção está nomeada no teste: publicar o relatório ao dono não põe no ar nada que fale com cliente final. O MCP não manda
a mensagem nem o link a ninguém (quem manda é a Time) e não mostra os trechos de conversa (ficam na tela de Admin).

### A trava de robô (.108)

Função do fork ([`trava-de-robo.md`](trava-de-robo.md)), e entra no MCP na mesma versão: **três ferramentas novas** (a lista
vai de 112 a 115). A prova está em `tests/unit/mcp-de-implantacao-trava-de-robo.test.ts`, e a CONTAGEM no teste da cobrança.
Nenhuma operação nova: configurar é montagem (`implantar_configuracao`, vale na hora para todo contato do cliente) e desfazer
põe a IA de volta no ar para um contato (`colocar_no_ar`). Toda a regra mora em `lib/trava-de-robo/`.

O sinal D, o ritmo de máquina (MIA-210, migration 9171), não trouxe ferramenta nova: a lista continua
igual. A configuração dele entra pela mesma `plataforma_configurar_trava_de_robo` (o `pedidoDeConfigDaTravaSchema`
ganhou os quatro campos) e o registro dele sai pela mesma `plataforma_ver_travas_de_robo`.

| ferramenta | o que faz | operação |
|---|---|---|
| `plataforma_ver_travas_de_robo` | com `organization_id`, a configuração do cliente (o padrão quando não há linha) e os registros do período; sem ele, os registros de todos os clientes. `periodo_dias` (padrão 7, até 90), `motivo` (`robo` ou `teto`) e `limite`. Cada registro traz a conversa com o link do Inbox, os 4 últimos dígitos do telefone, os sinais (só o nome do sinal e o id da mensagem), as respostas da IA na janela, os negócios perdidos, o que falhou e se foi desfeito. Sem texto de mensagem. O ritmo de máquina (MIA-210) aparece como `motivo` `teto` com o sinal `ritmo` em `sinais` | leitura |
| `plataforma_configurar_trava_de_robo` | liga, desliga ou ajusta os limites; só o que vier muda; o mesmo pedido responde `ja_estava`. Audita `ai.trava_de_robo_configurada` com o antes e o depois. Desde a MIA-210, também os quatro campos do ritmo de máquina (`ritmo_ligado`, que desliga só ele, `ritmo_giros` 4 a 30, `ritmo_latencia_maxima_segundos` 10 a 300, `ritmo_variacao_segundos` 2 a 60), com a recusa que diz o campo fora da faixa | `implantar_configuracao` |
| `plataforma_desfazer_trava_de_robo` | a mesma devolução do "Devolver ao automático" para a conversa, mais tirar a etiqueta "robô" e marcar o registro como desfeito. Não reabre negócio nem conversa, e não responde a mensagem pendente. Recusa conversa sem trava de pé e contato "sempre atendimento humano". Audita `ai.trava_de_robo_desfeita` | `colocar_no_ar` |

### A coexistência do WhatsApp (MIA-28)

Função do fork ([`coexistencia.md`](coexistencia.md)), e entra no MCP na mesma versão: **três ferramentas novas** (a lista
vai de 124 a 127). A prova está em `tests/unit/mcp-de-implantacao-coexistencia.test.ts`, e a CONTAGEM nos testes da lista.
Nenhuma operação nova: ligar a chave exige `colocar_no_ar` (o desenho dizia `implantar_configuracao`, mas a cerca do MCP
amarra o verbo "ligar" a `colocar_no_ar`, e com a chave a empresa passa a conectar pela API o número do app, por onde a IA
atende). A regra mora em `lib/channels/meta/coexistencia/` (`ligar.ts`, `leitura.ts`), a mesma da tela de /admin/meta.

| ferramenta | o que faz | operação |
|---|---|---|
| `plataforma_ver_coexistencia` | a chave da empresa (`ligada`, quem mudou e quando), se a instalação tem o app da Meta configurado para a janela (`janela_configurada`, `falta_no_ambiente`) e os números conectados pelo app, com estado, data da conexão e motivo de estar fora do ar. S4: a `situacao` (`no_ar`, `de_volta`, `fora_do_ar`, `encerrada`), o motivo da Meta e quem iniciou (`fora_do_ar_iniciado_por`), quando saiu, quando voltou e o último aviso da Meta aplicado | leitura |
| `plataforma_ligar_coexistencia` | liga ou desliga a chave; o mesmo pedido responde `ja_estava`. Recusa empresa que não opera (`ehOperante`) e empresa de demonstração (a 9010 não deixa nascer canal vivo nela). Desligar com número conectado responde os números que continuam. Audita `platform.coexistencia_alterada` | `colocar_no_ar` |
| `plataforma_ver_sincronizacao_do_app` | por número: os dois pedidos (`contatos` e `historico`) com estado, datas, `request_id` da Meta, erro, progresso, fase e contagens; o prazo de 24 h. Só contagens | leitura |

Fora, de propósito: conectar o número (é credencial e acesso: só a janela da Meta, no navegador do cliente, faz) e pedir a
sincronização de novo (não existe por desenho: a Meta aceita cada pedido uma vez só por conexão). A área "coexistência" no
checklist do `plataforma_ver_implantacao` ainda não entrou (fica para a S5, com o roteiro do teste real).

### Setores de atendimento e grupos de respostas prontas (MIA-535)

Seis rotas que a catraca das rotas (`lib/mcp-plataforma/cobertura-das-rotas.ts`) marcava como lacuna: quem implanta
um cliente cria e arruma os setores, põe cada atendente nos seus e organiza as respostas prontas em grupos, sem abrir a
tela. **Uma ferramenta nova** (a lista vai de 139 a 140) e campos novos numa que já existia. Nenhuma operação nova:
as duas são `implantar_configuracao`. Nenhuma migration e nenhuma rota nova: a escrita é a mesma das rotas, pelo
cliente de serviço e com o filtro de organização à mão, com as mesmas auditorias (`attendant.sector_*`,
`template_group.*`) e `via: "mcp_plataforma"`. Prova em `tests/unit/mcp-de-implantacao-setores-e-grupos.test.ts`.

| rota | ferramenta | o que muda |
|---|---|---|
| `attendants/sectors` (POST), `attendants/sectors/[id]` (PATCH, DELETE) | `plataforma_garantir_setores` | `setores`: cria e ajusta pelo NOME (sem diferenciar caixa nem acento), com `novo_nome`, `descricao`, `cor` (`#rrggbb`) e o horário (`fuso` e `janelas`, a lista inteira; `[]` é 24 horas), conferidos por `sectorCreateSchema` e `sectorPatchSchema`. `apagar` só com `confirmar_apagar: true`: sem ela, a recusa diz quantas pessoas cada setor soltaria; setor que já não existe volta `nao_existia` |
| `attendants/sector/[user_id]` (PUT) | `plataforma_garantir_setores` | `atendentes`: a lista INTEIRA de setores de cada pessoa da equipe (pelo e-mail), que substitui a dela; insere antes de apagar, como a rota, para a pessoa nunca ficar sem fila no meio. O setor pode ser um criado na mesma chamada. Papel `viewer` entra, com aviso de que não conta na fila |
| `message-template-groups` (POST), `message-template-groups/[id]` (PATCH, DELETE) | `plataforma_garantir_respostas_prontas` | `respostas[].grupo` liga a resposta ao grupo pelo nome (o grupo que não existe nasce no fim, como na rota; `null` tira do grupo); `grupos` cria e renomeia (`novo_nome`); `apagar_grupos` só com `confirmar_apagar_grupos: true`, e as respostas do grupo voltam para a lista sem grupo |
| `message-template-groups/[id]/ordem` (PUT) | `plataforma_garantir_respostas_prontas` | `na_ordem: true` põe os grupos na ordem de `grupos` (os da lista primeiro, os outros depois, na ordem em que estavam), renumerando com a conta da rota (`ordemDaRenumeracao`); grupo que já está no lugar não é escrito |

Repetir qualquer pedido responde `ja_estava` e não escreve. Toda recusa vem antes de gravar e diz o que mandar (o setor
ou o grupo que não existe, com a lista dos que existem; a pessoa fora da equipe, com a equipe; criar e apagar o mesmo
nome na mesma chamada). Os setores são módulo opcional (`setores`, desligado por padrão): desligado na instalação, a
recusa manda a quem opera a plataforma (/admin/sistema); desligado só na empresa, aponta
`plataforma_definir_modulo_da_empresa`. As duas funcionam na empresa de demonstração: são configuração e não falam
com ninguém de fora. A leitura é `plataforma_ver_configuracao`: seção `equipe` (`setores_em_detalhe`, com
`modulo_ligado`) e seção `mensagens` (`grupo` de cada resposta e `grupos_de_respostas` na ordem da tela, com quantas
respostas cada um tem).

Falta no MCP: nada destas seis rotas. Continuam fora, por decisão já registrada na catraca: a fila de UMA conversa
(`conversations/[id]/sector`, dia a dia do Inbox) e mudar de lugar uma resposta pronta que já existe
(`message-templates/[id]/ordem`, fica na tela).

### O que chegou do upstream 1.85 (.83)

Mesma regra, na fusão da v1.85. A prova de cada linha está em
`tests/unit/mcp-de-implantacao-novidades-do-upstream-185.test.ts` (que agora
guarda a contagem: 68, nenhuma ferramenta nova) e, para a função do banco, em
`tests/invariants/distribuicao-do-numero-pela-plataforma.test.ts`.

| novidade do upstream | versão | como o MCP alcança | operação |
|---|---|---|---|
| Regras de atendimento por número: modo próprio e atendente de destino padrão, na mesma gravação dos responsáveis (`channel_routing_policies.distribution_mode` e `default_assignee_user_id`, 0663, #2331) | 1.85 | campo novo `distribuicao` em `plataforma_configurar_canal` (`responsaveis` por e-mail, `modo`, `atendente_padrao`, `voltar_ao_padrao_da_organizacao`). A porta do upstream (`fn_set_channel_routing`) exige sessão de gerente membro com MFA; o MCP grava pela cópia do fork, `fn_mia_distribuicao_do_numero_pela_plataforma` (migration `9045`), com o token como ator e a mesma auditoria `routing.config_changed`. Criar a regra de um número sem regra pede `responsaveis` por extenso (`[]` = a fila); quem só lê é recusado; destino sem modo próprio é recusado. A leitura (`plataforma_ver_configuracao`, seção `canais`) e o checklist mostram a regra. Não há recusa na demonstração: decidir de quem é a conversa não manda nada para fora | `implantar_configuracao` |
| Imagem ou PDF com legenda na ação "Enviar mensagem de WhatsApp" das automações (`send_whatsapp_message.config.media_url`, #2734) | 1.85 | já alcançava pelo esquema do upstream; o espelho passou a conferir a URL ANTES de gravar com a régua do envio (`classificarMidiaComLegenda`: imagem ou PDF, pela extensão), e `plataforma_listar_modelos` ensina o campo | `implantar_configuracao` |
| Imagem ou PDF com legenda no passo de texto fixo do follow-up (`config.media_url` do nó `action`/`text`, #2734) | 1.85 | campo novo `midia` em cada item de `textos` de `plataforma_garantir_followup` (`null` tira; recusado em passo escrito pela IA); `plataforma_ver_followup` devolve a mídia do nó | `implantar_configuracao` |
| O "contém" das condições ignora acento e pontuação | 1.85 | já alcançava: a descrição de `condicoes[].op` em `plataforma_garantir_automacao` ensina o efeito novo | `implantar_configuracao` |
| Publicar follow-up com "Repetir" conta as voltas contra o teto de 80 passos (#2977) | 1.85 | já alcançava: `plataforma_publicar_followup` publica pela régua do upstream (`validateFlowForPublish`) e a recusa chega com o motivo | `colocar_no_ar` |
| A chance de fechamento da etapa volta na leitura (#2999) | 1.85 | já alcançava: `plataforma_garantir_funil` grava `probabilidade` e `plataforma_ver_funis` lê a coluna direto | `implantar_configuracao` |
| Visibilidade da conversa na atribuição e no registro de eventos (0685) | 1.85 | nada a configurar: é a `visibilidade` de `plataforma_configurar_atendimento`, que já ensina que o atendente não assume nem transfere o que não vê | |
| Desmarcar a conversa como exemplo tira os trechos do RAG (0688) | 1.85 | nada a configurar: é ação do dia a dia na conversa | |
| O agente deixa de repetir a mesma mensagem (#2996) e o custo do provedor personalizado pelo catálogo (#3013) | 1.85 | nada a configurar: automáticos | |

Ficou de fora desta fusão, por decisão: de onde o Jev responde (TypeSafe direto ou
pela OpenRouter, com a chave OpenRouter da empresa): é escolha de IA e pede o aceite
de mandar a mensagem a um fornecedor de fora, como as tarefas do Jev (não há
ferramenta nenhuma do Jev); e o export de contatos em CSV e vCard, a listagem de
instalações com suspender e reativar, o aviso de SMTP no admin e o ponto de extensão
do Caddy (`caddy-sites/`): são operação ou instalação, não montagem de cliente.

Ficaram de fora da fusão da .76, por decisão: o plano de cobrança e a assinatura do
revendedor (a cobrança do upstream fica desligada no fork), excluir organização,
trocar o e-mail de login de alguém e marcar contato como pessoal (é decisão do
gerente, na tela). Também o modo "o Jev escolhe o agente sozinho" do roteador
(depende da chave do Jev e do aceite de mandar a conversa a um fornecedor de fora,
como as tarefas do Jev) e as camadas de segurança que custam IA por mensagem
(promessa semântica e tentativa de burlar o agente): é custo na conta da plataforma,
e fica com quem opera, na tela de Segurança do agente.

### Duplicar agente, corrigir memória, ajustar raio-X e dar baixa em incidente (MIA-546)

As quatro rotas que a catraca (`lib/mcp-plataforma/cobertura-das-rotas.ts`) marcava como "lacuna" na dívida 25,
agora com classe `ferramenta`. Duas viraram CAMPO de uma ferramenta que já existia e duas são ferramentas novas
(a lista vai de 139 a 141). A prova está em `tests/unit/mcp-de-implantacao-duplicar-memoria-raio-x-incidente.test.ts`:
o que foi gravado, a reexecução que não escreve, a recusa que ensina sem gravar, o filtro pela empresa e a empresa
de demonstração.

| rota | no MCP | operação |
|---|---|---|
| `ai/agents/[id]/duplicate` (POST) | `copiar_de` em `plataforma_garantir_agente` | `implantar_configuracao` |
| `ai/memory/entries/[id]` (PATCH) | `ajustar_anotacoes` em `plataforma_gravar_memoria`; ids e validade em `plataforma_ver_configuracao` (`memoria`) | `implantar_configuracao` |
| `admin/raio-x/[id]` (PATCH; o GET já era `plataforma_ver_raio_x`) | `plataforma_ajustar_raio_x` | `gerir_raio_x` |
| `admin/incidents/[id]/resolve` (POST) | `plataforma_resolver_incidente`; a leitura em `plataforma_ver_saude` (`incidentes_abertos`) | `resolver_incidentes` (nova) |

O que muda em relação à tela, porque o MCP chega sem ela na frente:

- **Duplicar é pelo nome de destino.** A rota cria "X (cópia)", "X (cópia 2)"… a cada chamada; pelo MCP a chamada
  repetida acharia dois agentes iguais. `duplicateAgentWithVersion` ganhou o `nome` opcional (sem ele, o de antes).
  A cópia nasce primeiro e o resto do pedido é aplicado depois: se o resto for recusado (um funil que não existe,
  por exemplo), a cópia fica e a próxima chamada a acha pelo nome e aplica o que faltou.
- **A anotação proposta não é tocada** (o aprendizado esperando aprovação em IA › Evolução): reativar pelo MCP
  pularia a aprovação. E reativar um título que já está ativo em outra é recusado, porque o título é a chave de
  `anotacoes`.
- **A empresa do raio-X do cliente ativo não muda**: ali ela é de onde as conversas são lidas
  (`lib/raio-x/mensagens-da-conta.ts`). A rota ainda aceita a troca: vale uma tarefa própria para a tela ter a mesma trava.
- **A empresa do incidente filtra a baixa**, e a baixa repetida é `ja_estava` em vez de 409.

Falta no MCP: nada destas quatro rotas. O corpo de uma anotação continua sem edição no lugar (a tela também não
edita; corpo novo é `anotacoes` com o mesmo título). Reconhecer um incidente (`acknowledged`) não tem rota de
escrita e segue fora. Nenhuma área nova no checklist `plataforma_ver_implantacao`: nenhuma das quatro trava o
`pode_atender`.

### A agenda da empresa: prazos, endereços e dias fora da rotina (MIA-607)

A catraca das rotas (`lib/mcp-plataforma/cobertura-das-rotas.ts`) congelou em 01/12 as 25 rotas de
escrita `agenda/*` sem classe. A MIA-607 deu classe a todas e fez ferramenta do que a implantação
precisava e só saía pela tela. As duas novas são de montagem (`implantar_configuracao`) e espelhos de
rotas finas do upstream, em `lib/implantacao/agenda-da-empresa.ts`, com a impressão de cada rota em
`tests/unit/mcp-de-implantacao-espelhos.test.ts`:

- `plataforma_garantir_enderecos_da_agenda`: os endereços salvos.
- `plataforma_garantir_dias_fora_da_rotina`: o feriado da empresa (`toda_a_equipe: true`), a folga de
  uma pessoa e o sábado excepcional (`abre: true`). É o "bloquear o dia na Agenda" que a 1.123 pedia.

A leitura é a seção `agenda` de `plataforma_ver_configuracao`: `prazos` (o que vale, gravado ou
padrão), `enderecos_salvos` e `dias_fora_da_rotina` (de hoje em diante, a pessoa pelo e-mail, horas em
"HH:MM"). Os prazos só se LEEM pelo MCP: a gravação continua na tela (veja "Falta no MCP", abaixo).

A classe das outras 23 rotas `agenda/*`:

| rota | classe |
|---|---|
| `agenda/tipos` | ferramenta: `plataforma_garantir_tipos_de_agendamento` |
| `agenda/lista-de-espera` | ferramenta: `plataforma_configurar_lista_de_espera` (o PATCH; o POST, que inscreve um contato com o aceite dele, é dia a dia) |
| `agenda/aviso` | ferramenta: `plataforma_configurar_avisos_da_equipe` (MIA-469) |
| `agenda/agendamentos`, `agenda/lista-de-espera/[id]` | dia a dia: marcar, remarcar, cancelar, a resposta à oferta da vaga |
| `agenda/agendamentos/[id]/google/*` (cinco) e `.../microsoft/resolver` | dia a dia: a sincronia de UM compromisso, decidida por quem o atende |
| `agenda/google/*` e `agenda/microsoft/*` (calendários, atualizar, desconectar, notificações) | credencial: a conta de cada pessoa, e a entrada da Graph provada pelo segredo da assinatura |
| `agenda/configuracao` | fica na tela: a gravação exige sessão com MFA (`fn_agenda_settings`). MIA-610 |
| `agenda/aviso/teste` | fica na tela: manda WhatsApp de verdade |
| `agenda/servicos`, `agenda/servicos/atualizar` | fica na tela: a programação do serviço (a porta confere gerente membro ou token da empresa; o lugar é o módulo `reservas_de_lugar`, desligado) |
| `agenda/tipos/reativar` | fica na tela: desativar e reativar têm rota e trilha próprias |

Falta no MCP (cada item com o motivo):

- os PRAZOS da agenda (confirmação, proteção, validade do pedido): a gravação exige sessão com MFA
  (`fn_agenda_settings`), e o token de plataforma não tem sessão. Uma ferramenta gravaria
  `settings.agenda` pelo servidor, pulando essa trava; isso pede decisão do Gabriel e, se vier, entra
  num PR próprio (MIA-610). Os padrões valem até alguém mexer na tela, e a leitura mostra o que vale;
- ficam de fora também, com a classe acima, a conta Google ou Microsoft de cada pessoa, o teste do
  aviso, a programação do serviço e reativar tipo.

### A catraca do e-mail marketing (MIA-609)

A catraca das rotas congelou em 01/12 as 19 rotas de escrita `email-marketing/*` sem classe, mais as duas
de campanha de WhatsApp que a MIA-547 deixou em "pede decisão". A MIA-609 deu classe às 21. Quase tudo
o que é montagem já tinha ferramenta desde a .89; o que faltava eram as versões do texto de
consentimento, que ganharam `plataforma_garantir_textos_de_consentimento` (na tabela de "O disparo de
e-mail marketing", acima). A rota `email-marketing/textos` passou a gravar pela mesma
`salvarVersaoDoTexto`, sem mudar o que responde.

| rota | classe |
|---|---|
| `email-marketing/configuracao`, `email-marketing/remetentes` | ferramenta: `plataforma_configurar_email_marketing` |
| `email-marketing/dominio` | ferramenta: `plataforma_verificar_dominio_de_email` (a chave da Amazon é do servidor e fica fora) |
| `email-marketing/segmentos` | ferramenta: `plataforma_garantir_segmentos` |
| `email-marketing/textos` | ferramenta: `plataforma_garantir_textos_de_consentimento` (MIA-609) |
| `email-marketing/supressao/importar` | ferramenta: `plataforma_importar_supressao` |
| `email-marketing/consentimentos/importar` | ferramenta: `plataforma_importar_consentimentos` (operação própria, `importar_consentimentos`) |
| `email-marketing/campanhas`, `.../campanhas/[id]`, `.../[id]/conferencia`, `.../[id]/teste` | ferramenta: `plataforma_criar_campanha_de_email` (só o RASCUNHO, a conferência e o teste só para a equipe, desde a .89) |
| `email-marketing/campanhas/[id]/confirmar`, `.../[id]/controle` | dia a dia: o disparo e pausar, retomar e cancelar são de uma pessoa da empresa. O MCP nunca dispara |
| `email-marketing/campanhas/[id]/acoes` | dia a dia: segmento, tarefa ou negócio para quem clicou numa campanha enviada |
| `email-marketing/imagens` | dia a dia: o arquivo da imagem de um bloco de campanha (o bloco do MCP leva o endereço) |
| `email-marketing/publico` | dia a dia: a contagem ao montar a campanha, com nomes de contato; a contagem sem nomes vem na conferência da ferramenta |
| `email-marketing/supressao` | dia a dia: o pedido de uma pessoa para não receber mais, registrado por quem atende |
| `email-marketing/remetentes/[id]`, `email-marketing/segmentos/[id]` | fica na tela: arquivar; a implantação cria e ajusta, não desfaz |
| `campaigns/[id]/[acao]` | dia a dia: preparar, iniciar, agendar, pausar, retomar, cancelar, duplicar e testar a campanha de WhatsApp |
| `campaign-suppressions/[id]` | fica na tela: tirar um número da lista de exclusão; quem pediu para sair não volta pelo MCP |

Falta no MCP: nada do e-mail marketing que seja montagem. Ficam de fora, com a classe acima, o envio
(confirmar, pausar, retomar, cancelar), o que se faz com quem clicou, a imagem do bloco, a supressão à
mão e arquivar remetente ou segmento.

### A catraca do financeiro e dos honorários (MIA-613)

A catraca das rotas congelou em 01/12 as 13 rotas de escrita da comanda, dos lançamentos, da
fidelidade e dos honorários sem classe. A MIA-613 leu cada uma e deu `dia_a_dia` às 13: todas mexem no
dinheiro ou no ponto do cliente, de uma pessoa da empresa (as funções do banco que finalizam, estornam e
pagam parcela recusam sem a sessão dela). Nenhuma é configuração de implantação, então não houve
ferramenta nova. O que a implantação monta no financeiro já é ferramenta desde a MIA-539 (contas,
formas de pagamento e plano de contas, `plataforma_garantir_catalogo_financeiro`).

| rota | classe |
|---|---|
| `financeiro/comandas`, `.../comandas/[id]`, `.../[id]/itens`, `.../[id]/itens/[itemId]` | dia a dia: abrir a comanda, dar desconto, cancelar, pôr e tirar item, no balcão |
| `financeiro/comandas/[id]/finalizar` | dia a dia: lança a entrada, gera comissão e ponto e conclui o agendamento |
| `financeiro/comandas/[id]/estornar` | dia a dia: desfazer dinheiro que já entrou, com papel de gestor |
| `financeiro/comandas/faturar-lote` | dia a dia: transformar em dinheiro os atendimentos sem comanda |
| `financeiro/lancamentos`, `financeiro/lancamentos/[id]` | dia a dia: lançar à mão, marcar como pago, apagar pendente |
| `financeiro/fidelidade` | dia a dia: dar ou resgatar pontos de um cliente. Não há regra de programa para configurar: o ponto da comanda vem de cada finalização |
| `honorarios/contratos`, `honorarios/contratos/[id]/parcelas` | dia a dia: o contrato de um caso e o calendário de pagamento dele |
| `honorarios/parcelas/[id]/pagar` | dia a dia: a parcela paga cria a entrada no caixa |

A cerca `tests/unit/mcp-nao-mexe-no-dinheiro-do-cliente.test.ts` segura a decisão: nenhum arquivo de
`lib/mcp-plataforma` chama `fn_finalizar_comanda`, `fn_estornar_comanda` ou
`fn_honorarios_parcela_pagar`, nem escreve em `financial_entries`, `loyalty_ledger`, `sales`,
`sale_items` ou nas tabelas dos honorários, e nenhuma ferramenta tem nome de comanda, estorno,
faturamento, parcela, fidelidade ou honorário.

Falta no MCP: nada do financeiro que seja montagem. Ficam de fora, com a classe acima, abrir,
finalizar, estornar e faturar comanda, lançar e pagar, dar ponto e os contratos e parcelas de
honorários.

### As que tinham regra escrita (MIA-665)

Na .127 sobravam 60 rotas em `AINDA_SEM_CLASSE`, e o #270 (MIA-642) tira as 2 do cadastro
incorporado. Das 58, 27 diziam "pede decisão", mas a decisão já estava escrita: neste documento, no
[`pagamento-no-inicio.md`](pagamento-no-inicio.md) ou numa irmã já classificada. A MIA-665 deu a
classe a elas, com a fonte no motivo (item D3 do documento da dívida técnica, dívida 25). Nenhuma
ferramenta nova.

| rota | classe |
|---|---|
| `broadcasts/[id]/disparar` | dia a dia: disparar e agendar são de uma pessoa da empresa, na tela; o MCP monta o rascunho e nunca dispara nem cobra (MIA-552). A irmã `campaigns/[id]/[acao]` já é dia a dia |
| `automation-rules/runs/[runId]/disparar`, `.../resend` | dia a dia: o botão do aviso na Central (as ações que a automação segurou no modo assistido) e a repetição do webhook de um run. Operação, não configuração; a regra é `plataforma_garantir_automacao` |
| `mensagens-agendadas`, `mensagens-agendadas/[id]` | dia a dia: mandar mensagem numa conversa, o exemplo do próprio tipo `dia_a_dia` |
| `leads/bulk` | dia a dia: mover, atribuir, etiquetar e apagar cards em lote (o exemplo do tipo é "mover card") |
| `contacts/merge`, `empresas/mesclar` | dia a dia: a irmã `contacts/[id]/mesma-pessoa` já é dia a dia |
| `carteira/compras`, `carteira/compras/[id]/conferir` | fica na tela: comprar créditos gera o Pix, e o MCP nunca dispara nem cobra (MIA-552) nem gera cobrança ("O pagamento no início") |
| `cobranca/assinatura/sincronizar` | fica na tela: o "Já paguei" do cliente. As irmãs `cobranca/assinatura/cancelar` e `.../gerenciar` já ficam na tela |
| `cobranca/pagamento-inicial/conferir`, `.../cupom`, `.../plano` | fica na tela: pagar é sempre do cliente (`pagamento-no-inicio.md`, seção 8), como as irmãs `cartao`, `gerar`, `setup` e `dados-fiscais`. O MCP não põe nem troca o cupom de um cliente ("Cupons, parceiros e comissão"); a Time troca o plano por `plataforma_atribuir_plano` |
| `lgpd/anonymize`, `lgpd/requests/[id]/approve`, `.../art12` | fica na tela: ato sobre o titular, irreversível ou com prazo legal. O MCP não anonimiza parceiro, e a cópia LGPD dos dados de cobrança fica fora do MCP, de propósito |
| `relatorios/exportar`, `relatorios/lista` | fica na tela: devolvem linha a linha, com nome e telefone de cliente, como `external-db/connections/[id]/recipes/preview` (MIA-616). O relatório em si é `plataforma_garantir_relatorios` e `plataforma_ver_relatorios` |
| `marca/logo` | fica na tela: arquivo binário, como `broadcasts/midia` (MIA-552 e MIA-616) |
| `modulos/instalar` | fica na tela: mesmo contrato e mesma guarda (`requireExtensionPlatform`) de `extensions/install`, que já fica na tela; nenhuma implantação instala módulo |
| `system/update` | fica na tela: o clique do dono para atualizar a instalação. Na MIA, a versão sai pela implantação da noite (`mia-implantacao`) |
| `system/agent`, `system/relogio/tick` | infraestrutura (`PREFIXOS_DE_INFRAESTRUTURA`): rota de máquina (o agente do host, e o relógio com `INTERNAL_SECRET`), como cron e webhook. Cada uma pelo prefixo exato, para não abrir `system/update` |
| `tenants/provision` | credencial: um sistema de fora cria a organização e recebe a chave `dsk_`, e chave é credencial |
| `admin/tenants/[id]/impersonate`, `admin/impersonate/end` | credencial: o acompanhamento é acesso à conta do cliente por uma pessoa da Time, com a verificação em duas etapas, e o MCP tem token próprio |

Ficaram em `AINDA_SEM_CLASSE` as 26 que pediam decisão de verdade (dinheiro, suspensão ou acesso da
plataforma, ou mudam o envio) e as 5 que esperam PR ou tarefa (`channel-sessions/[id]/negocio-da-conversa`
no #202, `tabelas-de-valores` e `.../[id]/importar` no #209, `leads-da-meta` e `.../formularios` na
MIA-481), cada uma com o mesmo comentário de antes. Das 26, 25 ganharam classe na MIA-692 (seção
"As 25 decididas pelo Diretor (MIA-692)", abaixo); `channel-sessions/[id]/ai-access` espera o Gabriel.

A prova está em `tests/unit/mcp-cobertura-das-rotas-com-regra-escrita.test.ts`.

Falta no MCP: nada destas 27 que seja montagem.

### As 13 que sobravam sem decisão (MIA-616)

Depois da MIA-613, sobravam em `AINDA_SEM_CLASSE` 13 rotas que não pediam decisão de ninguém nem
esperavam outro PR. Três delas chegaram classificadas pela .126 e ficam com a classe que receberam lá
(tabelas da MIA-602 e da MIA-605, acima): `ai/knowledge/busca` é dia a dia e `ai/voz/preview` fica na
tela (#258, fatia IA); `settings/sons` fica na tela (#259, configuração). A MIA-616 leu as outras 10 e
deu a classe. Nenhuma ferramenta nova: 8 ficam na tela, com o motivo, e as duas das cadências ficam
`pendente` da MIA-20.

| rota | classe |
|---|---|
| `external-db/connections/[id]/recipes/preview` | fica na tela: roda a consulta no banco do cliente, com a credencial dele, e devolve linhas. Linha do banco do cliente não passa pelo MCP de plataforma |
| `relatorios/valores` | fica na tela: só lê os valores de um filtro do editor de relatórios. O relatório é `plataforma_garantir_relatorios` |
| `metrics/atrito` | fica na tela: o PATCH troca a régua do abandono do Índice de Atrito (padrão 72 h) e muda a leitura de todos os períodos. É decisão do gestor, e a implantação não precisa mexer |
| `contacts/import/agenda` | fica na tela: lê a agenda do celular pareado por QR Code, em passadas com cursor, e depende da opção do acervo no número. A base da implantação entra por `plataforma_importar_contatos` e `plataforma_importar_planilha` |
| `broadcasts/midia`, `products/[id]/ai-presentation/audio` | fica na tela: arquivo binário de até 16 MB, que não cabe no JSON do MCP (MIA-552) |
| `phone-numbers`, `phone-numbers/[id]` | fica na tela: sem fiação no fork (docs/FORK-MIA.md, "A voz precisa de fiação") |
| `cadencias`, `cadencias/configuracao` | `pendente` da MIA-20: as cadências de e-mail encostam no e-mail marketing e na marca travada, e esperam a decisão do Gabriel. `cadencias/[id]` e `cadencias/[id]/inscricoes` ganharam classe na MIA-692 (seção "As 25 decididas pelo Diretor (MIA-692)", abaixo) |

`contacts/import/agenda` não é passo da implantação de um cliente novo: a agenda do celular é
importação feita pela pessoa, com o número dela (o mesmo vale para `settings/sons`, que tem o bipe do
produto como padrão). Por isso não houve tarefa nova de ferramenta.

A prova está em `tests/unit/mcp-cobertura-das-rotas-sem-decisao.test.ts`.

Falta no MCP: nada destas 10 que seja montagem. As cadências entram quando a MIA-20 decidir.

### As duas do cadastro incorporado (MIA-642)

`admin/cadastro-incorporado` e `admin/cadastro-incorporado/numeros` estavam em `AINDA_SEM_CLASSE`
esperando a MIA-402, que fechou em 02/12. As duas viram `credencial`: o POST da primeira amarra uma
conta da Meta que chegou pelo cadastro incorporado a um cliente e cria o canal oficial (o PUT grava o
link do login da Meta), e a `/numeros` só pergunta à Meta os números daquela conta para escolher qual
amarrar. É conectar número, que fica de fora (seção 4). A amarração continua em Admin › Cadastro
incorporado até a MIA-481 tirar a tela do caminho. Nenhuma ferramenta nova. A prova está em
`tests/unit/mcp-cobertura-cadastro-incorporado.test.ts`.

### As 25 decididas pelo Diretor (MIA-692)

Das 26 rotas que pediam decisão de verdade, o pacote da MIA-687 (documento da dívida técnica, "Pacote
de decisão: as 26 rotas da catraca do MCP", dívida 25) separou as 25 em que a classe deixa o MCP longe
de dinheiro, suspensão, acesso da plataforma e envio. O Diretor de Desenvolvimento decidiu todas com
a classe do pacote, e a MIA-692 as tirou de `AINDA_SEM_CLASSE`, com a fonte no motivo. Nada muda para
o cliente nem para a Time: a tela continua fazendo o que faz hoje, e a catraca só para de dizer "pede
decisão". Nenhuma ferramenta nova: 20 ficam na tela, 3 são credencial, 1 é dia a dia e 1 espera a
MIA-20.

| rota | classe |
|---|---|
| `admin/ai-saldo`, `admin/ai-saldo/[id]` | fica na tela: o lançamento do saldo de IA (saldo lido na conta do provedor, recarga paga, cotação do dólar) vem de quem olhou a conta ou pagou, e o MCP não tem essa fonte. Escrita de dono com MFA, como a irmã `admin/modelo-de-ia`; apagar é o par |
| `admin/cobranca/comissao` | fica na tela: a alíquota e o calendário do repasse valem para todo parceiro, e o MCP não manda dinheiro ("Cupons, parceiros e comissão"); como `admin/planos-mia/[id]/setup` |
| `admin/cobranca/nota-fiscal` | fica na tela: o serviço municipal e os impostos da nota que a Time emite; um valor errado sai em toda assinatura na rodada seguinte ([`pagamento-no-inicio.md`](pagamento-no-inicio.md), decisão 8; "O pagamento no início": o MCP não muda dados fiscais) |
| `admin/cobranca/regua` | fica na tela: quantos dias de atraso até suspender é a régua de todos os clientes, escrita de dono com MFA. O caso de um cliente já sai por `plataforma_ajustar_cobranca` (dar prazo, isentar) |
| `admin/fila-morta` | fica na tela: devolver jobs à fila faz o agente responder agora mensagens de horas atrás, em várias empresas; o MCP de plataforma não envia mensagem (seção 4) |
| `admin/numero-de-avisos`, `.../origem` | fica na tela: o número que avisa todos os clientes e por qual número sai o aviso de um cliente, na mesma tela e lista das irmãs `.../grupo` e `.../report` (seção 4) |
| `admin/platform-admins` | credencial: quem é admin da plataforma é acesso, e a rota nem escreve (POST, PATCH e DELETE respondem 405, T-04: só por SQL) |
| `admin/repasses/extratos` | fica na tela: reenvia por e-mail o extrato a todos os parceiros do mês, mensagem para fora que o fechamento já manda sozinho; como `admin/repasses/[id]/anexo` |
| `admin/tenants/[id]/suspend`, `.../reactivate` | fica na tela: a suspensão administrativa derruba, numa transação, os jobs pendentes e as mensagens na fila do cliente. Ato de pessoa da Time com MFA, como `admin/tenants/[id]/delete` (fora do MCP desde a .76). A suspensão por cobrança não sai por aqui (409) e já tem saída por `plataforma_ajustar_cobranca` |
| `admin/tenants/[id]/agencia` | fica na tela: dá a uma organização o poder de criar e abrir outras, acesso de pessoa da Time com MFA. O módulo `agencias` está desligado |
| `agencia/clientes` | fica na tela: é a agência, pela sessão dela, criando o cliente dela; a Time cria cliente por `plataforma_criar_cliente` |
| `agencia/clientes/[id]/abrir`, `agencia/sessao/encerrar` | credencial: a agência entra na conta do cliente e sai dela, acesso à conta como `admin/tenants/[id]/impersonate` e `admin/impersonate/end` (MIA-665) |
| `cadencias/[id]` | `pendente` da MIA-20: editar e apagar a cadência têm a mesma espera de `cadencias` e `cadencias/configuracao` (MIA-616) |
| `cadencias/[id]/inscricoes` | dia a dia: pôr um negócio na cadência é o vendedor decidindo que o lead entra (papel `agent`); a irmã `.../inscricoes/[inscricaoId]` (tirar) já é dia a dia |
| `channel-sessions/[id]/groups` | fica na tela: qual grupo do número entra na Inbox e onde a IA responde; um id errado põe a IA falando no grupo errado (o motivo de `admin/numero-de-avisos/grupo`, seção 4) |
| `channel-sessions/[id]/historico` | fica na tela: a importação pode criar fichas em volume e a análise gasta IA da plataforma contra o teto do mês, com a prévia do custo na tela. Guardar o histórico já é `plataforma_configurar_canal` (`guardar_historico`), e o andamento é `plataforma_ver_sincronizacao_do_app` |
| `channels/templates/[id]` | fica na tela: editar modelo aprovado o devolve à análise da Meta e ele para de disparar; apagar tira de uso. A implantação monta, desfazer é de uma pessoa (seção 4). Criar já é `plataforma_submeter_modelo_whatsapp` |
| `channels/partner/templates`, `channels/graph-partner/templates` | fica na tela: modelos no provedor intermediado e no canal parceiro, onde não há número da produção; a imagem do cabeçalho (`channels/partner/templates/media`) já fica na tela. Volta se um cliente usar, com o submeter ganhando o adaptador |
| `products/feed` | fica na tela: escreve o preço que a IA responde; o módulo `catalogo_por_feed` está desligado e entra se for ligado, com a régua feed contra `plataforma_garantir_produtos` em aberto ("O que chegou do upstream 1.108 a 1.116") |
| `voice/opt-in` | fica na tela: ligar a voz é a empresa aceitar o risco de bloqueio da conta do WhatsApp, consentimento dado por um gerente dela; a rota usa o cliente da sessão de propósito, para o RLS segurar papel e empresa |

A 26ª, `channel-sessions/[id]/ai-access`, segue em `AINDA_SEM_CLASSE`: abrir a IA do número para
todos muda o envio, e o pacote a leva ao Gabriel recomendando ferramenta (`acesso_da_ia` em
`plataforma_configurar_canal`). Com ela, sobram 6 na lista: `ai-access` e as 5 que esperam PR ou
tarefa.

A prova está em `tests/unit/mcp-cobertura-das-rotas-decididas.test.ts`.

Falta no MCP: nada destas 25 que seja montagem. `ai-access` entra se o Gabriel aprovar.

---

## Migração de outro CRM

Trazer a base que o cliente já tinha (empresas, contatos, os vínculos entre eles, negócios e materiais) é feito por outras oito ferramentas do mesmo servidor, com duas caixinhas próprias no token ("Importar base" e "Importar materiais"). A ordem, o formato de cada lista e os cuidados estão em [`mcp-de-migracao.md`](mcp-de-migracao.md). No roteiro acima, a migração entra depois da equipe e dos funis, e antes de pôr o agente no ar. Importar não envia nada a ninguém. No checklist (`plataforma_ver_implantacao`) ela aparece como a área "Base importada", que é opcional e nunca conta como pendência.

## 4. O que fica de fora, e por quê

O checklist (`plataforma_ver_implantacao`) lista cada item abaixo em
`com_o_humano`, com a tela e o caminho.

| o que | onde se faz | por que não é ferramenta |
|---|---|---|
| Conectar o número de WhatsApp | Conexões · `/app/connections` | é acesso do cliente: o QR Code é lido no celular dele, e a conta oficial pede o login dele na Meta |
| Chave do provedor de IA e modelo padrão | Admin › IA · `/admin` | a IA dos agentes é da plataforma; chave é credencial e não entra por ferramenta |
| Envio de e-mail da instalação (SMTP) | Admin › E-mail · `/admin` | servidor e senha são credenciais |
| Identificador do destino e token de conversões da Meta, e a autorização do Google | Configurações › Conversões · `/app/settings/conversoes` | credencial da conta de anúncios do cliente. As regras por etapa e a chave dos leads de formulário entram por ferramenta; a credencial, não |
| Criar a ação de conversão na conta do Google Ads | Configurações › Conversões · `/app/settings/conversoes` | escreve na conta de anúncios do cliente; a ferramenta recebe o id de uma ação que já existe |
| Agenda do Google ou do Outlook | Agenda · `/app/agenda` | é a conta pessoal de cada pessoa: o login é dela |
| Prazos da agenda (confirmação, proteção, validade do pedido) | Configurações › Agenda · `/app/settings/tenant/agenda` | a gravação exige uma pessoa logada com verificação em duas etapas; os padrões valem até alguém mexer |
| Amarrar um roteiro de atendimento a uma intenção do roteador, e testar a classificação | IA › Roteadores · `/app/ai/routers` | roteiro de atendimento é outra superfície, sem ferramenta de montagem; o teste chama o classificador com a mensagem digitada na tela. O roteador em si é montado por ferramenta |
| Exigir a verificação em duas etapas da equipe (a partir de qual papel, com quantos dias de carência) | Configurações › Segurança · `/app/settings/security` | é regra de acesso: a tela pede o código do segundo fator de quem muda a regra, e um token não apresenta segundo fator. Exigir sem carência tranca a equipe para fora |
| ID da Página do Facebook (ou da conta do WhatsApp Business) das conversões da Meta | Configurações › Conversões · `/app/settings/conversoes` | é a identidade da conta de anúncios do cliente, preenchida junto da credencial; um id errado vincula a venda a outra conta. A leitura diz se está preenchido |
| Reprocessar uma conversão que ficou pendente | Configurações › Conversões · `/app/settings/conversoes` | é operação do dia a dia sobre uma venda, e envia dado do cliente final para a plataforma de anúncio: não é montagem |
| Ligar tarefas do Jev (por exemplo "Conferir o campo antes de a IA gravar") e, desde a v1.85, de onde o Jev responde (TypeSafe ou OpenRouter) | IA › Provedores · `/app/ai/providers` | depende da chave do Jev e do aceite de mandar a conversa a um fornecedor de fora: os dois são atos de pessoa. Não há ferramenta nenhuma do Jev |
| Assinatura (HMAC) de uma fonte de formulário | Automações › Fontes · `/app/webhooks` | o segredo aparece uma vez na tela: é credencial. A fonte em si (destino, perguntas, autorização de IA, atualização do card no reenvio) entra por `plataforma_garantir_fonte_de_formulario`; as duas opções só ligam depois da assinatura |
| Ligar, desligar ou apagar uma fonte de formulário | Automações › Fontes · `/app/webhooks` | desligar faz o formulário que já está no site parar de virar contato na hora, sem ninguém ver do outro lado |
| Criar, testar ou apagar a conexão com o banco externo do cliente | Dados externos · `/app/integracao-dados` | endereço, usuário e senha são credencial do cliente. A coluna do cliente nas conversas entra por `plataforma_configurar_banco_externo` |
| Pausar um número AGORA, e o ritmo de envio (intervalos, janela de disparo, teto diário, aquecimento) | Conexões · `/app/connections` | a pausa imediata é operação do dia; a pausa AGENDADA (janela de manutenção), os dias da prospecção e, desde a .85, a janela de RESPOSTA entram por `plataforma_configurar_canal` |
| Plano e cobrança do cliente | Configurações › Plano e cobrança | a cobrança do revendedor do upstream fica desligada no fork |
| Marcar um contato como pessoal | a ficha do contato | é decisão do gerente sobre um contato, não montagem |
| CSS personalizado da marca | Admin › Marca · `/admin/marca` | é da instalação inteira, e não de um cliente; e é cosmético |
| Renomear, juntar ou excluir etiqueta | Configurações › Etiquetas · `/app/settings/tags` | mexe em todos os contatos, negócios e conversas que carregam o nome: é operação, não montagem |
| Enviar arquivo (PDF, planilha) ou site como conhecimento | IA › Conhecimento · `/app/ai/knowledge/sources` | upload não cabe numa chamada de ferramenta; por aqui entra o que é texto |
| Modelo oficial com cabeçalho de imagem, vídeo ou documento | Configurações › Modelos · `/app/settings/templates` | a amostra de mídia é enviada por upload |
| Segredo de webhook numa automação | Automações · `/app/webhooks` | segredo é credencial |
| Remover o destinatário do aviso de caso e mandar o aviso de TESTE (o aviso em si e o de agendamento entram por `plataforma_configurar_avisos_da_equipe` desde a MIA-469) | Casos › Avisos · `/app/ai/cases/avisos` | remover devolve o número ao Inbox na hora; o teste manda WhatsApp, e o MCP de plataforma não envia mensagem |
| Grupo de WhatsApp que recebe os avisos de passagem para humano, e (desde a MIA-562, na mesma conta) o grupo INTERNO da plataforma que recebe crédito de IA acabando, número caído e resumo do dia | Admin › Número de avisos · `/admin` | o grupo é escolhido de uma lista; um id errado manda nome e resumo de lead (ou, no interno, saldo, cliente com número caído e resumo do dia da plataforma) para o lugar errado |
| Apagar ou arquivar agente, funil e material | a tela de cada um | a implantação monta; desfazer é decisão de uma pessoa |

Também ficaram de fora, por desenho:

- **Trocar o modelo de IA de um agente.** A escolha é da plataforma.
- **A coluna `requires_human` da etapa.** Só o motor antigo, desligado, a lia. O
  que faz o agente parar e chamar uma pessoa hoje são as palavras de passagem e
  a capacidade de passagem, que `plataforma_garantir_agente` configura.
- **Importar contatos, empresas e negócios de outro CRM.** É outra entrega, com
  ferramentas próprias.
- **Login por OAuth no MCP.** O acesso é pelo token de plataforma.
- **Relatórios de operação** que o upstream trouxe na 1.71 à 1.73: o relatório
  por etiqueta e a taxa histórica e o tempo por etapa. São leitura de operação,
  não configuração de implantação, e a conta de cada um está montada dentro da
  rota. Os números que a implantação confere saem de `plataforma_ver_paineis` e,
  desde a .80, de `plataforma_ver_relatorios` (o montador de relatórios). A
  análise do funil (`GET /api/v1/metrics/funil`, tela `/app/paineis/funil`)
  saiu desta lista na MIA-103: `plataforma_ver_analise_do_funil` a lê (veja
  "A Análise do funil e as conversas do mês", na seção 3).
- **A consulta de CNPJ na Receita.** Desde a .79 (empresa única,
  [`empresa-unica.md`](empresa-unica.md)) o cadastro de empresa é um só,
  `companies`, e `plataforma_importar_empresas` grava nele. A consulta à Receita
  fica só na tela, por uma pessoa (decisão do protótipo de 15/10/2026): nenhuma
  ferramenta consulta.
- **Prospecção.** As novidades da 1.70 (escolher as empresas da fila, ajustar o
  ritmo de campanha pausada) são operação de campanha, e o MCP de plataforma não
  tem ferramenta de prospecção.

---

## 5. Para quem mexe no código

- As ferramentas moram em `lib/mcp-plataforma/ferramentas/`, uma área por
  arquivo, e entram no servidor por **um** ponto: o array `FERRAMENTAS` de
  `lib/mcp-plataforma/ferramentas.ts`.
- As operações moram em **um** array, `OPERACOES`, em
  `lib/mcp-plataforma/operacoes.ts`. A tela de tokens lista o array: chave nova
  aparece sozinha, sem migration (a coluna `operacoes` não tem lista fechada no
  banco).
- O checklist é uma lista de **áreas** (`AREAS_DO_CHECKLIST`, em
  `lib/mcp-plataforma/checklist/areas.ts`). Cada área é uma função que recebe o
  contexto e a organização e devolve o que está pronto, o que falta e o que é só
  pela tela. Área nova entra com uma linha.
- O que cada ferramenta faz no banco está em `lib/implantacao/`. Onde a lógica
  estava presa numa rota, ela foi tirada para uma função que a rota e a
  ferramenta chamam (funil, mapeamento do agente, configuração do funil,
  material de conhecimento, contrato dos tipos de agendamento). Onde a rota é
  fina, a operação monta a mesma sequência com as mesmas funções de biblioteca,
  e `tests/unit/mcp-de-implantacao-espelhos.test.ts` reprova quando o código da
  rota muda, para alguém reler o espelho.
- Duas migrations só para as ferramentas: a `9022`
  (`fn_mia_definir_dono_do_contato_pela_plataforma`), porque a porta do dono do
  contato do upstream exige um gerente membro da empresa como ator, e o token de
  plataforma não é membro. Ela copia o corpo de `fn_definir_carteira_do_cliente`,
  e a cerca dos espelhos guarda a impressão da função do upstream: mudou lá,
  reprova aqui. E a `9045` (.83,
  `fn_mia_distribuicao_do_numero_pela_plataforma`), pelo mesmo motivo e no mesmo
  molde: a porta das regras por número (`fn_set_channel_routing`, 0663) exige
  sessão de gerente membro com MFA; a cópia leva o token como ator, e a cerca guarda
  a impressão da função do upstream. E a `9180` (MIA-469,
  `fn_mia_aviso_de_caso_pela_plataforma` e `fn_mia_aviso_de_agendamento_pela_plataforma`),
  no mesmo molde: as portas do aviso de caso e do aviso de agendamento (com o lembrete e
  o resumo das 7h) exigem sessão de admin com MFA, e a cerca guarda a impressão das quatro. O resto cabe nas tabelas que existem. Desde
  a .72 as de conversões da Meta gravam na régua do UPSTREAM
  (`meta_ads_conversion_rules`, 0524), pela gravação da tela dele, e a volta dos
  leads de formulário na chave da 9017
  ([`conversoes-da-meta.md`](conversoes-da-meta.md)).
- Os painéis prontos e o link para o dono (.79) moram em `lib/paineis/`: o
  catálogo (`catalogo.ts`, espelho de `fn_mia_relatorio_catalogo`), a porta do
  motor (`motor.ts`), os doze painéis (`calcular.ts`) e o link (`link.ts`). A
  conta é do banco (migration `9030`); a tabela do link é a `9031`. A tela, a
  página pública e as ferramentas chamam as MESMAS funções.
- O token `dsk_` do upstream (1.70, #2028) passou a administrar agentes, fluxos de
  follow-up, prospecção e tipos de agendamento pelas MESMAS rotas da tela, só
  trocando a autenticação (`resolveAuthDual`). Não nasceu handler reutilizável
  novo: as funções compartilhadas de cima continuam sendo o caminho do MCP, e as
  rotas relidas tiveram a impressão regravada na cerca dos espelhos. A trava da IA
  vale também para o token (`lib/ai/trava-da-ia-na-rota.ts`: o token nunca
  escolhe IA).

Pontos de ligação no código do upstream (a lista fechada, para a sincronização):

| arquivo do upstream | o que mudou |
|---|---|
| `app/api/v1/pipelines/route.ts` | o `POST` chama `criarFunil` (`lib/pipelines/pipeline-operations.ts`) |
| `app/api/v1/pipelines/[id]/route.ts` | o `PATCH` chama `atualizarFunil` (mesmo arquivo) |
| `app/api/v1/pipelines/[id]/agent-mapping/route.ts` | o `PUT` chama `gravarMapeamentoDoAgente` (`lib/leads/agent-mapping-operations.ts`) |
| `app/actions/settings/updatePipelineConfig.ts` | chama `gravarConfiguracaoDoFunil` (`lib/pipelines/pipeline-config.ts`) |
| `app/api/v1/ai/knowledge/sources/route.ts` | o `POST` chama `criarMaterial` (`lib/ai/rag/criar-material.ts`) |
| `app/api/v1/agenda/tipos/route.ts` | importa o contrato de `lib/agenda/tipos-de-agendamento.ts` |
| `app/actions/settings/salvarRegrasDeConversaoGoogle.ts` | chama `gravarRegrasDeConversaoGoogle` (`lib/conversoes/gravar-regras-google.ts`) |
| `app/actions/settings/salvarRegrasDeConversaoMeta.ts` | chama `gravarRegrasDeConversaoMeta` (`lib/conversoes/gravar-regras-meta.ts`) |
| `tests/unit/identificadores-que-cruzam-fronteira.test.ts` | o registro do upload aponta para `lib/ai/rag/criar-material.ts` |
| `tests/unit/agenda-reativar-tipo.test.ts` | lê o contrato no arquivo novo, com um controle de que a rota o importa |
| `lib/catalogo/edicao-do-produto.ts` | a lista de origens que o CRM escreve soma as do fork (`lib/catalogo/origens-do-fork.ts`): sem isso, a tela de edição do upstream 1.73 abria somente leitura todo produto que entrou por `plataforma_garantir_produtos` ou pela semente de demonstração, como se viesse de uma integração |

Em cada rota a mudança é a mesma: o miolo saiu para uma função com o comentário
`FORK MIA`, e a rota ficou com a autenticação, a leitura do pedido e a resposta.
Se o upstream mexer no miolo de uma delas, o conflito aparece na fusão, e a
mudança dele entra na função compartilhada.

Testes:

| arquivo | o que mede |
|---|---|
| `tests/unit/mcp-de-implantacao-assistente.test.ts` | as cinco ferramentas do assistente da MIA (.88): o que gravam, a reexecução, a operação própria do responder, a entrega da resposta no assistente, no sino e no e-mail, a recusa do chamado da demonstração, e as cinco dele (a CONTAGEM da lista mora no teste do e-mail marketing) |
| `tests/unit/mcp-de-implantacao-cobranca.test.ts` | as nove ferramentas da cobrança da jornada de assinatura (.90) e a CONTAGEM da lista (106 desde a .98): as três caixinhas novas e o raio de cada uma, os exemplos que passam no esquema, o que o MCP
| `tests/unit/mcp-de-implantacao-email-marketing.test.ts` | as nove ferramentas do e-mail marketing (.89): leitura livre e as duas caixinhas novas, o MCP que nunca dispara (pelo código-fonte e pelo banco: rascunho, ninguém na fila), o teste só para a equipe, a demonstração e o módulo que recusam o teste, a configuração que não duplica, a supressão que só acrescenta, o preço por e-mail que não mexe no da mensagem e a área nova do checklist |
| `tests/unit/mcp-de-implantacao-primeiros-passos.test.ts` | as duas ferramentas das propostas do assistente (.91) e o rótulo do cliente em `plataforma_ver_implantacao`: a empresa nova com as três colunas e o que não se aplica, o número oficial que espera a Time, a empresa que já roda que não aparece no Início, e o caminho inteiro de uma proposta (preparar não grava a peça, aplicar adota o quadro e cria em rascunho, recusar não cria nada, o token sem a operação não decide, e o follow-up sai junto com o agente publicado) |
| `tests/unit/mcp-de-implantacao-trilhas.test.ts` | as quatro ferramentas do "Me mostra como" e de onde os clientes travam (.93) e as três que crescem: o progresso por pessoa sem conversa, desligar e recomendar com a recusa da desligada, recomeçar o progresso por e-mail, o painel sem quem perguntou, a melhoria que não duplica pelo título, e as caixinhas de cada escrita |
| `tests/invariants/email-marketing.test.ts` | as tabelas do e-mail (9060 a 9065) no Postgres de verdade: isolamento por empresa e papel, só o servidor grava, a demonstração que não envia, a supressão que só acrescenta, a anonimização que apaga o legível e mantém o veto, o débito por lote e a fila do worker |
| `tests/unit/mcp-de-implantacao-ferramentas.test.ts` | o catálogo: descrições, exemplos que passam no próprio esquema, a guarda da operação, organização inexistente, recusa que ensina, auditoria |
| `tests/unit/mcp-de-implantacao-operacoes.test.ts` | cada ferramenta: o que grava, a reexecução, as recusas e a empresa de demonstração |
| `tests/unit/mcp-de-implantacao-conversoes.test.ts` | as seis ferramentas de conversões: o que gravam, que montar não liga, a reexecução, as recusas, a resposta sem segredo e a empresa de demonstração |
| `tests/unit/mcp-de-implantacao-conversoes-do-site.test.ts` | (MIA-169) as conversões do site: garantir (várias por etapa, desligadas, reexecução, recusas, só na empresa da fonte), ligar com `plataforma: "site"`, testar (Ana Exemplo, recusa sem o código, nada no livro-razão), a demonstração e a seção `site` sem segredo |
| `tests/unit/mcp-de-implantacao-novidades-do-upstream.test.ts` | cada novidade do upstream 1.70 a 1.73: o campo ou a caixa nova passa pela ferramenta (o que grava, a reexecução, a recusa que ensina, a leitura), e as duas ferramentas do roteador |
| `tests/unit/mcp-de-implantacao-novidades-do-upstream-180.test.ts` | cada novidade do upstream 1.74 a 1.80, no mesmo molde, as quatro ferramentas novas e a prova de que os tipos de ação da ferramenta são exatamente os do upstream |
| `tests/unit/mcp-de-implantacao-novidades-do-upstream-183.test.ts` | cada novidade do upstream 1.81 a 1.83 (.81), no mesmo molde, a ferramenta nova do servidor MCP externo (a chave nunca volta nem vai para a trilha) e a empresa de demonstração |
| `tests/unit/mcp-de-implantacao-servidores-mcp-do-agente.test.ts` | os servidores MCP por agente (9095) pelo campo `servidores_mcp`: ligar, trocar e tirar pelo nome, o `ja_estava` sem escrita, a chave e o segredo que não voltam nem vão para a trilha, o servidor da empresa que não apaga as ferramentas do servidor do agente, o OAuth com registro automático e o sem (o passo `com_o_humano` e o mesmo endereço de retorno), o módulo desligado e a demonstração |
| `tests/unit/mcp-de-implantacao-novidades-do-upstream-184.test.ts` | cada novidade do upstream 1.84 (.82), no mesmo molde: a atualização do card no reenvio da fonte de formulário, o fuso que acompanha o país e as descrições que ensinam o efeito novo |
| `tests/unit/mcp-de-implantacao-novidades-do-upstream-185.test.ts` | cada novidade do upstream 1.85 (.83), no mesmo molde: a distribuição do número (o que a função grava, a reexecução, as recusas, a leitura, o checklist e a demonstração), a mídia na automação e no follow-up, as descrições que ensinam o efeito novo, e a CONTAGEM da lista (68) |
| `tests/invariants/distribuicao-do-numero-pela-plataforma.test.ts` | a função da 9045 no Postgres de verdade: o controle negativo (a porta do upstream recusa o ator da plataforma), o mesmo efeito da porta do upstream, as recusas copiadas, o gatilho do upstream que solta o destino de quem sai, o `reset`, as recusas do ator e que só o `service_role` executa |
| `tests/unit/mcp-de-implantacao-relatorios.test.ts` | as duas ferramentas do montador de relatórios (.80), a operação `implantar_configuracao`, o que o garantir grava (prontos ligados ao funil, relatórios do segmento e painel, compartilhados), que rodar de novo não duplica e só completa o painel, a meta do mês, o funil de outra empresa, e a leitura sem o "só para mim" de ninguém |
| `tests/invariants/montador-de-relatorios.test.ts` | as tabelas do montador (9040) e o motor estendido (9041) no Postgres de verdade: quem vê, cria, compartilha, edita e exporta, com controle positivo e negativo; produto, filtro de vários valores, meta por grupo de tempo, funil com soma, responsável no follow-up, agente nas conversas; a lista por trás do número com a mesma conta; e o link do painel (9042) |
| `tests/unit/mcp-de-implantacao-novidades-do-upstream-1117.test.ts` | as novidades do upstream 1.117 (MIA-67): `crm_count_leads` no pacote "reter" (catálogo, `plataforma_listar_modelos` e o rascunho do agente), `plataforma_contar_negocios` (o total, por situação, os filtros pelo nome, a outra empresa que não entra, a recusa que ensina, a leitura livre), a cerca de que o MCP de plataforma não importa rota de leads nem de propostas, e as conexões OAuth: a leitura sem nada do token nem dos tokens à mão, a revogada na tela, revogar o token e a concessão com a trilha da tela, o `ja_estava` sem escrita, a outra empresa, o token sem `aud:mcp` e a operação própria |
| `tests/unit/mcp-de-implantacao-paineis.test.ts` | as quatro ferramentas dos painéis e do link para o dono (.78): a caixinha `compartilhar_paineis`, que o garantir não duplica e ajusta no mesmo endereço, a revogação, a leitura e a demonstração; e a meta do mês em `plataforma_configurar_empresa` |
| `tests/invariants/motor-de-conta-dos-relatorios.test.ts` | o motor de conta (9030) no Postgres de verdade: a regra de data e o fuso, sem o teto de 1000 linhas, as etiquetas, o "Sem …" e o "Outros", a meta, quem vê o quê (atendente, gestor, outra empresa, anon, plataforma) e a situação da obrigação igual à de `lib/obrigacoes/situacao.ts` |
| `tests/invariants/link-dos-paineis-para-o-dono.test.ts` | a tabela do link (9031): só o servidor lê e escreve, as constraints, o funil de outra empresa e a contagem de acesso só em link vivo |
| `tests/unit/relatorios-planilha-conferida.test.ts` | a planilha do montador conferida (MIA-106): o escape de cada célula (vírgula, aspas, quebra de linha, fórmula), o número que não parte a coluna com o separador vírgula, o total igual ao da tela, a empresa da sessão no motor, na lista e no registro, e o fuso da planilha igual ao do motor |
| `tests/invariants/anuncios-e-sem-valores-no-montador.test.ts` | a fonte de anúncios no Postgres de verdade (MIA-106): a empresa em todo join (o envio que aponta para o negócio e a etapa de outra empresa), gestor mesmo chamada direto, o período no fuso da empresa; e o motor sem valores sem dinheiro em lugar nenhum do jsonb |
| `tests/unit/link-do-dono-sem-valores-e-teto.test.ts` | a página do link do dono (MIA-106): o teto de 30 aberturas por minuto por IP com o limitador de verdade, "mostrar valores" desligado em toda chamada ao motor, e a página como único caminho que resolve o token |
| `tests/invariants/link-do-dono-sem-valores-de-ponta-a-ponta.test.ts` | o link do dono sem valores de ponta a ponta (MIA-361): os doze prontos (`calcularPaineis`) e o painel do montador (`calcularPainelDoDono`: o funil com a soma, a meta de cada mês, a média, o previsto, o período anterior) contra o motor de verdade, com varredura de todo número da resposta e o controle com valores |
| `tests/unit/link-do-dono-nao-alcanca-a-analise-do-funil.test.ts` | nenhum arquivo alcançável a partir de `/painel/<token>` importa `lib/metrics/` (as duas parcelas do período, que não passam pelo `p_valores`), com o controle a partir da rota da Análise do funil (MIA-361) |
| `tests/unit/link-do-dono-teto-e-resposta-neutra.test.ts` | o teto do link do dono é por IP, não por link (MIA-361): passado o teto, token bom, ruim, vencido e revogado recebem a mesma resposta sem ir ao banco; vencido, revogado, inexistente, de outra linha e de empresa parada dão o mesmo 404 pelo `resolverLink` de verdade; o contador não barra; a prévia não conta; cada troca de período conta |
| `tests/invariants/desempenho-por-atendente-isola-a-empresa.test.ts` | `fn_attendant_metrics` sem RLS (o caminho do token): a Ana Exemplo em duas empresas, e a conta de uma não traz nada da outra em nenhuma das seis leituras; a janela meia-aberta `[de, até)` (MIA-361) |
| `tests/unit/periodo-do-desempenho-e-da-evolucao.test.ts` | o período que a tela diz é o que a conta usa (MIA-361): Desempenho pede `[agora − 30 dias, agora)` na organização da sessão; na Evolução da IA, os dias dos campos são os dias que a rota lê e devolve, e o padrão da rota é o da página |
| `tests/invariants/avisos-da-equipe-pela-plataforma.test.ts` | (MIA-469) as duas funções da 9180 no Postgres de verdade: o controle negativo (as portas do upstream recusam o ator da plataforma), o autor das colunas, a chave `whatsapp` ausente que não mexe, as recusas copiadas, o resumo e o lembrete na mesma gravação com o `null` que não mexe, as recusas do ator e que só o `service_role` executa |
| `tests/unit/mcp-de-implantacao-avisos-da-equipe.test.ts` | (MIA-469) `plataforma_configurar_avisos_da_equipe` e a seção `avisos_da_equipe`: o que grava, a reexecução, sem o campo nada muda (nasce desligado), a pergunta do número de cliente, a marca que não regrava a configuração, a trava da demonstração, as trilhas da tela e o telefone só com o final |
| `tests/unit/mcp-de-implantacao-cold-call.test.ts` | (MIA-562) `plataforma_garantir_cold_call` e `cold_call` em `plataforma_ver_funis`: o funil com as etapas e os motivos da régua, o roteiro do pedido gravado como veio, a reexecução sem escrita (funil e roteiro), o resto do `settings` preservado, o arquivado e o nome em uso, o filtro por empresa, as duas recusas do módulo, a trava da demonstração |
| `tests/invariants/dono-do-contato-pela-plataforma.test.ts` | a função da 9022 no Postgres de verdade: o controle negativo (a porta do upstream recusa o ator da plataforma), o mesmo efeito da porta do upstream, as recusas do ator e que só o `service_role` executa |
| `tests/unit/produto-da-implantacao-se-edita-na-tela.test.ts` | o produto que entrou pela implantação ou pela demonstração abre editável na tela do upstream, e a lista de origens do fork não envelhece |
| `tests/unit/mcp-de-implantacao-meta-por-vendedor-e-cor-por-canal.test.ts` | (MIA-442) a meta por vendedor (o vendedor pelo nome e pelo e-mail, a linha e a trilha da tela, o `ja_estava` sem escrita, a correção com o alvo anterior, a meta da empresa que fica, o mês no fuso da empresa, as recusas do nome ambíguo, de quem não está ou saiu da equipe, do teto e da meta repetida, o lote conferido antes, a operação, a leitura) e a cor por canal no aviso (o padrão ligado, a mescla que guarda a opção vizinha, a trilha, o `ja_estava`, a chave que não nasce sem mudança) |
| `tests/unit/mcp-de-implantacao-espelhos.test.ts` | as rotas espelhadas não mudaram sem alguém reler o espelho, e a função do upstream que a 9022 copia também não |
| `tests/unit/mcp-de-implantacao-pela-porta-http.test.ts` | o mesmo servidor pela rota HTTP de verdade, com o cabeçalho `Authorization` |
| `tests/invariants/mcp-de-implantacao-ponta-a-ponta.test.ts` | o roteiro inteiro no Postgres de verdade, e que rodar de novo não muda uma linha |
| `tests/unit/mcp-de-demonstracao.test.ts` | as ferramentas das demonstrações sem banco: a operação de cada uma e a recusa que ensina o `--sql` quando o app não tem `SUPABASE_DB_URL` |
| `tests/invariants/mcp-de-demonstracao.test.ts` | criar, criar de novo e reaplicar uma demonstração no Postgres de verdade: a guarda da operação, a trava de pé, nada em fila, e as recusas do slug de outra empresa e da demonstração desmarcada |
| `tests/invariants/pg-como-supabase-mia.test.ts` | o adaptador de teste que o invariante acima usa (`tests/pg-como-supabase-mia.ts`, um embrulho ao lado do adaptador do upstream) |

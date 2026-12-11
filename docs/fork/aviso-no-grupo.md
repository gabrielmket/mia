# Aviso no grupo: a fronteira com o aviso de caso do upstream (MIA-480, MIA-487)

## A decisão

O fork e o upstream construíram, na mesma semana de setembro, um aviso no WhatsApp para o time do cliente.
A decisão (proposta da MIA-401, seção 2, opção A, aprovada na MIA-480) foi a mesma do disparo em massa na .58:
**os dois ficam, com fronteira**.

| | O aviso de caso (upstream) | O "Aviso no grupo" (fork) |
|---|---|---|
| O que é | O aviso do caso que a IA abre, da proposta, do agendamento e da ação `notify_team` | Só a ação de automação `notify_group` |
| Para onde vai | Um **número**: o da equipe da empresa, ou o do responsável pela conversa | Um **grupo** do WhatsApp, cujo id está escrito na regra |
| Por qual número sai | O da própria empresa (no canal oficial, por modelo aprovado) | O da própria empresa, conectado por QR Code (a API oficial não manda para grupo) |
| Onde mora | `lib/escalacao/`, `lib/automation/actions/notify-team.ts`, `config_aviso_de_caso`, Configurações › Avisos | `lib/automation/actions/notify-group.ts`, `lib/avisos/registro-do-aviso.ts` |
| Nome na tela | "Mensagem para a equipe (resumo do negócio ganho)" e a tela de Avisos | **"Aviso no grupo"** (editor de automação, paleta do desenho, MCP) |

**Por que o nosso continua.** O upstream recusa de propósito o destino livre na regra (`notify_team` não deixa
escolher número nem texto, para não abrir porta de spam), e por isso não manda para grupo. O grupo é onde o
time comercial do cliente trabalha. A única empresa que usa o nosso usa exatamente isso.

**Por que o aviso de caso é o do upstream.** Ele faz mais (a equipe responde ao caso pelo WhatsApp, teste do
aviso, histórico de entregas, o número vira interno) e é dele: entra em toda fusão. Ter dois caminhos para o
mesmo caso deixava quem atende sem saber qual aviso vale.

## O que saiu na MIA-487

1. **A passagem de bastão não avisa mais o grupo.** Os dois motores da passagem
   (`lib/agent-engine/agent/human-handoff.ts` e `lib/ai/handoff/orchestrator.ts`, arquivos do upstream) voltaram
   a ser **byte a byte os do upstream**: saíram o `avisarGrupoDaPassagemPg`, o `avisarGrupoDaPassagem` e o
   `returning` que o primeiro usava. `lib/avisos/aviso-da-passagem.ts` e o teste dele foram apagados. O caso que a
   IA abre avisa pelo caminho do upstream.
2. **O modo "padrão" do `notify_group` saiu.** Antes, a regra salva só com o texto mandava pelo número da
   plataforma, no grupo escolhido para o cliente no painel do admin. Agora o schema (`lib/schemas/webhooks.ts`)
   exige `channel_session_id` e `chat_id`, o editor não tem mais a chave "Usar o número e o grupo do painel", e o
   executor recusa com `canal_e_grupo_obrigatorios` a regra antiga que chegue sem os dois. Ele nunca cai calado
   no número da plataforma.
3. **O nome.** A ação aparece como "Aviso no grupo" (`app/app/webhooks/_components/labels.ts`), igual à paleta
   do desenho, que já usava o nome. O `type` continua `notify_group`: nenhum dado muda.

## O que fica

- **O número da plataforma** (`channel_sessions.e_numero_de_avisos`) segue levando o **report interno**
  (`lib/avisos/report-da-plataforma.ts`) e o **aviso da queda** do número ([`aviso-da-queda.md`](aviso-da-queda.md)).
  Os dois não estão em disputa: não têm par no upstream.
- **`organizations.settings.grupo_de_avisos`** continua na tela Admin › Número de avisos, porque é o destino do
  aviso da queda. Ele só deixou de servir à passagem de bastão. `settings.numero_de_avisos` (o número próprio
  da empresa, com reserva) também fica, pela mesma razão. Nenhuma chave foi apagada e não há migration.
- **As regras que já estavam no ar** não mudam (o teste abaixo reproduz o formato delas).

## Uso medido antes da mudança (02/12/2026, produção, só leitura)

2 regras `notify_group` ativas, numa empresa só, as duas com canal e grupo escritos; 0 empresas com
`grupo_de_avisos`; 0 com `numero_de_avisos` próprio. Nenhum cliente perdeu nada.

## Onde mora

- `lib/automation/actions/notify-group.ts`: o executor (destino só pelo canal da empresa e o grupo da regra).
- `lib/avisos/registro-do-aviso.ts`: a ficha no texto e a linha no histórico do negócio, inclusive quando não sai.
- `lib/avisos/destino-do-aviso.ts`: só `pareceGrupo` serve à ação. `destinoDoAviso` e `lib/avisos/origem-do-aviso.ts`
  ficam para o aviso da queda e para a tela do admin.

**Pontos de encaixe no código do upstream** (trechos `FORK MIA`): `lib/schemas/webhooks.ts` (o ramo
`notify_group` da união das ações), `app/app/webhooks/_components/labels.ts` (o rótulo),
`app/app/webhooks/_components/ActionConfigForm.tsx` (o `NotifyGroupForm` e o valor inicial),
`app/app/webhooks/automacoes/[id]/_components/visual.ts` (a caixa), `lib/automation/desenho-da-regra.ts` (a frase
do campo `chat_id`). Os motores da passagem **não têm mais** trecho nosso.

**MCP de plataforma.** `plataforma_listar_modelos` (seção automações) mostra o formato com número e grupo;
`plataforma_garantir_automacao` recusa a ação sem os dois, com a frase do schema; o checklist da área de
atendimento diz que o grupo de avisos é o do aviso da queda.

## O que protege

- `tests/unit/aviso-no-grupo-as-regras-de-hoje-seguem-iguais.test.ts`: o formato das 2 regras de produção, com
  dado fictício. O schema (criação e edição) e o editor devolvem as condições e a ação sem mudar nada, as
  condições casam com o evento, e o executor manda ao grupo da regra pelo canal da regra com `{{nome}}`,
  `{{telefone}}`, `{{lead.description}}` e `{{event.service_origin.boundary.conversation_id}}` preenchidos.
- `lib/automation/actions/notify-group.test.ts`: sem canal ou sem grupo não sai, nem com o número da plataforma de
  pé e o grupo do painel gravado.
- `lib/avisos/registro-do-aviso.test.ts`, `tests/unit/designer-de-automacoes-conhece-o-fork.test.ts`,
  `tests/unit/mcp-de-implantacao-aviso-no-grupo.test.ts`.

## Conferir depois de uma fusão

1. `git diff upstream/main -- lib/agent-engine/agent/human-handoff.ts lib/ai/handoff/orchestrator.ts` não traz
   nada de aviso no grupo (se a fusão trouxe de volta, foi o lado errado do conflito).
2. `git grep -n "notify_group" -- lib/schemas/webhooks.ts app/app/webhooks/_components/labels.ts` (o ramo e o rótulo existem).
3. `npx vitest run tests/unit/aviso-no-grupo-as-regras-de-hoje-seguem-iguais.test.ts lib/automation/actions/notify-group.test.ts`.
4. Se o upstream passar a aceitar grupo no `notify_team`, a fronteira volta à mesa: leve ao Gabriel antes de mexer.

import { readFileSync } from "node:fs";

import ts from "typescript";
import { describe, expect, it } from "vitest";

import { arquivosDeCodigo, caminhoRelativo } from "./helpers/varrer-codigo";

/**
 * FORK MIA (MIA-340) — WORKER E CRON NÃO LEEM SEM TETO.
 *
 * ## O defeito
 *
 * O PostgREST devolve no máximo 1000 linhas por pedido (`supabase/config.toml`,
 * `max_rows`) e não avisa. Uma leitura `.from(...).select(...)` sem `.range()`
 * funciona em teste e em cliente pequeno, e quebra calada quando o cliente
 * cresce. Em worker e cron isso é pior do que numa tela, porque ninguém olha o
 * resultado: o observador de risco gravou "Negócio esfriou" mais de 20 mil vezes
 * por dia numa empresa (MIA-267) porque metade dos estados gravados ficava fora
 * da página, e a lista de empresas do mesmo cron só via quem caía nas primeiras
 * 1000 linhas (MIA-320).
 *
 * ## A régua
 *
 * Em `lib/**\/*worker*`, `lib/**\/*sweep*`, `app/api/v1/cron/**`, nas
 * sincronizações de `PASTAS_DE_SINCRONIZACAO` e `ARQUIVOS_DE_SINCRONIZACAO`
 * (MIA-385), nos arquivos de público de campanha (MIA-394) e em
 * `lib/email-marketing/` inteira (MIA-416), toda cadeia
 * que começa em `.from(...).select(...)` tem de ter teto ou paginar:
 * `.range()`, `.limit()`, `.single()`, `.maybeSingle()` ou `head: true` no
 * `select`. Contam também, por serem a mesma cadeia escrita em dois passos:
 *
 *   · o construtor guardado numa variável (`let q = db.from(…).select(…)`, ou a
 *     função `const base = () => db.from(…).select(…)`) que recebe o teto depois
 *     (`q.range(…)`, `base().limit(…)`);
 *   · a cadeia embrulhada numa chamada que devolve a mesma cadeia
 *     (`filtro(db.from(…).select(…), …).limit(…)`);
 *   · a consulta de lote entregue a `buscaEmLotesSemTeto`, que põe a ordem e o
 *     `range` ele mesmo (`lib/leitura/em-lotes-sem-teto.ts`).
 *
 * Para ler tudo, o auxiliar é `lerTodasAsPaginas` (`lib/leitura/todas-as-paginas.ts`):
 * ordem estável numa chave única, contagem na primeira página, e `truncado`
 * quando o teto de páginas acaba antes do fim.
 *
 * ## A lista
 *
 * As leituras sem teto que existiam em 27/11/2026 estão em `CONHECIDAS`, por
 * arquivo e tabela, com quantas são e a classe:
 *
 *   · `teto natural`: o conjunto é pequeno por construção (uma linha por id de
 *     uma lista que já veio com teto, os números de UMA empresa, um aviso por
 *     contato e ano num lote de 100). O motivo diz qual é o teto;
 *   · `resolvido`: já trocado num PR que ainda não entrou na `main`. A entrada
 *     some quando ele entrar (a régua aceita zero para esta classe).
 *
 * Havia uma terceira, `a trocar`: o conjunto que cresce com a empresa ou com a
 * instalação e cabia em 1000 linhas por sorte do tamanho. Eram 25 quando a
 * régua nasceu (#174); foram trocadas pelo auxiliar em #184, #185, #187 e #188,
 * e as últimas 6 na MIA-383, quando a classe saiu do tipo.
 *
 * DAQUI EM DIANTE, leitura nova sem teto num worker ou cron só entra na lista
 * como `teto natural`, com o motivo que diz qual é o teto. Conjunto que cresce
 * lê com `lerTodasAsPaginas` e falha fechado quando a leitura vem cortada; não
 * há mais vaga "para trocar depois".
 *
 * Leitura sem teto FORA da lista derruba a CI. A lista só encolhe: se uma
 * leitura da lista foi trocada, a régua pede para baixar o número (ou apagar a
 * entrada), senão a vaga ficaria aberta para a próxima leitura sem teto do
 * mesmo arquivo.
 *
 * ## O que esta régua NÃO vê (declarado)
 *
 *   · `rpc(...)`: a função do banco pode devolver lista grande, e o teto de
 *     1000 vale para ela também. Fica para a régua seguinte;
 *   · o `workers/` da raiz (agente, voz, sentimento): fora do escopo da
 *     MIA-340, que é `lib/` de worker e sweep e as rotas de cron;
 *   · o resto de `lib/agenda` e de `lib/channels` (MIA-385 e MIA-389): quase tudo é de
 *     tela ou lê por id de UMA empresa, e classificar as 50 leituras de lá
 *     uma a uma é trabalho de uma parte própria. As que liam a empresa ou a
 *     instalação inteira no caminho de um cron foram trocadas e entraram aqui
 *     por arquivo;
 *   · se o teto que existe é o CERTO: um `.limit(5000)` passa aqui e devolve
 *     1000. Isso é matéria de revisão e de `curso-tetos-do-supabase`;
 *   · se a ordem da paginação é estável: o auxiliar documenta, a revisão confere.
 */

const TETOS = new Set(["range", "limit", "single", "maybeSingle"]);

/** Quem recebe a consulta SEM `range` e pagina ela mesmo. */
const PAGINADORES = new Set(["buscaEmLotesSemTeto"]);

type Classe = "teto natural" | "resolvido";

interface Conhecida {
  arquivo: string;
  tabela: string;
  /** Quantas leituras sem teto desta tabela este arquivo tem hoje. */
  quantas: number;
  classe: Classe;
  motivo: string;
}

const CRON = "app/api/v1/cron";

/** As leituras sem teto de 27/11/2026. Só encolhe. */
const CONHECIDAS: readonly Conhecida[] = [
  // ── MIA-385: as sincronizações fora de worker e cron (28/11/2026) ──────────
  {
    arquivo: "lib/agenda/google/calendar-executor.ts",
    tabela: "calendar_appointments",
    quantas: 1,
    classe: "teto natural",
    motivo: "Lote de `IDS_POR_CONSULTA` (50) ids de evento de uma página do Google, um compromisso por evento.",
  },
  {
    arquivo: "lib/agenda/google/contexto-do-negocio.ts",
    tabela: "crm_proposals",
    quantas: 1,
    classe: "teto natural",
    motivo: "As propostas aceitas ou enviadas de UM negócio.",
  },
  {
    arquivo: "lib/agenda/google/contexto-do-negocio.ts",
    tabela: "crm_proposal_items",
    quantas: 1,
    classe: "teto natural",
    motivo: "Os itens de UMA proposta, a vigente do negócio.",
  },
  {
    arquivo: "lib/agenda/google/convidados-da-equipe.ts",
    tabela: "user_organizations",
    quantas: 2,
    classe: "teto natural",
    motivo: "Os vínculos, numa empresa, dos convidados de UM evento: no máximo `MAXIMO_DE_CONVIDADOS_DA_EQUIPE` (20).",
  },
  {
    arquivo: "lib/agenda/google/convidados-da-equipe.ts",
    tabela: "calendar_connections",
    quantas: 2,
    classe: "teto natural",
    motivo: "As conexões, numa empresa, dos convidados de UM evento: no máximo 20 pessoas.",
  },
  {
    arquivo: "lib/agenda/google/mudanca-vinda-do-google.ts",
    tabela: "crm_lead_links",
    quantas: 1,
    classe: "teto natural",
    motivo: "Os negócios ligados a UM compromisso.",
  },
  {
    // FORK MIA (MIA-391): a agenda do Outlook do upstream (v1.128, #1754), no caminho dele.
    arquivo: "lib/agenda/microsoft/sync.ts",
    tabela: "calendar_connection_calendars",
    quantas: 3,
    classe: "teto natural",
    motivo: "As agendas de UMA conexão do Outlook (`connection_id`): o catálogo de uma conta.",
  },
  {
    // FORK MIA (MIA-391): a nossa agenda do Outlook mudou para `lib/agenda-mia/microsoft/`
    // (modo conviver com a do upstream, que ficou em `lib/agenda/microsoft/`).
    arquivo: "lib/agenda-mia/microsoft/notificacoes.ts",
    tabela: "mia_agenda_microsoft_calendarios",
    quantas: 2,
    classe: "teto natural",
    motivo: "As agendas de UMA conexão do Outlook (o catálogo de uma conta).",
  },
  {
    arquivo: "lib/channels/historico/quedas.ts",
    tabela: "channel_sessions",
    quantas: 2,
    classe: "teto natural",
    motivo:
      "Os números de UMA empresa, pelos ids das quedas lidas ou das importações lidas com `.limit(LOTE_DE_PREPARO)` (50).",
  },
  // ── MIA-389: coexistência, histórico e avisos dos leads da Meta (28/11/2026) ─
  // As três leituras de `messages` e as duas de pedidos da coexistência têm o
  // teto numa trava ÚNICA do banco, e `sincronizacoes-leem-tudo-parte-8.test.ts`
  // reprova se a trava ou o tamanho do lote mudarem.
  {
    arquivo: "lib/channels/historico/rodada.ts",
    tabela: "messages",
    quantas: 2,
    classe: "teto natural",
    motivo:
      "Lote de no máximo `IDS_POR_LOTE` (100) `external_id` de UMA empresa por `buscaEmLotes`, e a unique `messages_org_external_id_unique` (organization_id, external_id) dá no máximo uma mensagem por id. `buscaEmLotesSemTeto` não serve: não tem o `bytesPorLote` que o `external_id` pede (414 do Kong).",
  },
  {
    arquivo: "lib/channels/meta/coexistencia/gravar-lote.ts",
    tabela: "messages",
    quantas: 1,
    classe: "teto natural",
    motivo:
      "Lote de no máximo `IDS_POR_LOTE` (100) `external_id` de UMA empresa por `buscaEmLotes`, e a unique `messages_org_external_id_unique` dá no máximo uma mensagem por id.",
  },
  {
    arquivo: "lib/channels/meta/coexistencia/leitura.ts",
    tabela: "mia_coexistencia_sincronizacoes",
    quantas: 1,
    classe: "teto natural",
    motivo:
      "Fatia de `IDS_POR_CONSULTA` (100) ciclos, e a unique `mia_coexistencia_sincronizacoes_um_por_tipo` (conexao_id, tipo) com o tipo em contatos ou histórico: no máximo 200 pedidos.",
  },
  {
    arquivo: "lib/channels/meta/coexistencia/leitura.ts",
    tabela: "channel_sessions",
    quantas: 1,
    classe: "teto natural",
    motivo: "Fatia de `IDS_POR_CONSULTA` (100) ids de número, uma linha por id.",
  },
  {
    arquivo: "lib/channels/meta/coexistencia/varredura.ts",
    tabela: "mia_coexistencia_sincronizacoes",
    quantas: 1,
    classe: "teto natural",
    motivo:
      "Os pedidos dos ciclos lidos com `.limit(LIMITE)` (200), e a unique (conexao_id, tipo) dá no máximo dois por ciclo: 400 linhas.",
  },
  {
    arquivo: "lib/leads-da-meta/aviso-de-falha.ts",
    tabela: "user_organizations",
    quantas: 1,
    classe: "teto natural",
    motivo: "Os administradores de UMA empresa, para o push do aviso de falha.",
  },
  {
    arquivo: "lib/leads-da-meta/rodada.ts",
    tabela: "mia_leads_da_meta_formularios",
    quantas: 1,
    classe: "teto natural",
    motivo: "Os formulários ligados de UMA empresa, um por formulário da Meta que ela escolheu ler.",
  },
  {
    arquivo: `${CRON}/agenda-expira-pendentes/route.ts`,
    tabela: "organizations",
    quantas: 1,
    classe: "teto natural",
    motivo: "Uma linha por empresa das pendências lidas com `.limit(LIMITE_DA_VARREDURA)` (500).",
  },
  {
    arquivo: `${CRON}/contact-avatars/route.ts`,
    tabela: "channel_sessions",
    quantas: 1,
    classe: "teto natural",
    motivo: "Os números conectados de UMA empresa.",
  },
  {
    arquivo: `${CRON}/contact-birthdays/route.ts`,
    tabela: "organizations",
    quantas: 1,
    classe: "teto natural",
    motivo: "Lotes de `TAMANHO_DO_LOTE` (100) ids de empresa, uma linha por id (MIA-369).",
  },
  {
    arquivo: `${CRON}/contact-birthdays/route.ts`,
    tabela: "event_log",
    quantas: 2,
    classe: "teto natural",
    motivo:
      "Lote de 100 contatos: um aviso por contato, regra e ano, e os da janela recente da mesma regra.",
  },
  {
    arquivo: `${CRON}/followup-sem-agente/route.ts`,
    tabela: "followup_flow_versions",
    quantas: 1,
    classe: "teto natural",
    motivo: "Uma linha por id, e os ids vêm de leitura com `.limit(LIMITE_DA_VARREDURA)` (500).",
  },
  {
    arquivo: `${CRON}/lead-date-field-due/route.ts`,
    tabela: "organizations",
    quantas: 1,
    classe: "teto natural",
    motivo: "Lotes de `TAMANHO_DO_LOTE` (100) ids de empresa, uma linha por id (MIA-369).",
  },
  {
    arquivo: `${CRON}/lead-time-triggers/route.ts`,
    tabela: "organizations",
    quantas: 1,
    classe: "teto natural",
    motivo: "Lotes de `TAMANHO_DO_LOTE` (100) ids de empresa, uma linha por id (MIA-369).",
  },
  {
    arquivo: `${CRON}/proposta-travada/route.ts`,
    tabela: "messages",
    quantas: 1,
    classe: "teto natural",
    motivo: "Uma linha por id, e os ids vêm de leitura com `.limit(SCAN_LIMIT)` (500).",
  },
  {
    arquivo: `${CRON}/relatorio-operacao-diario/route.ts`,
    tabela: "TABELA_DOS_RELATORIOS",
    quantas: 1,
    classe: "teto natural",
    motivo: "Lote de 200 empresas, um relatório por empresa e dia, só hoje e ontem.",
  },
  {
    arquivo: `${CRON}/risk-watcher/route.ts`,
    tabela: "crm_leads",
    quantas: 1,
    classe: "resolvido",
    motivo: "Trocada por `lerTodasAsPaginas` no PR #168 (MIA-320), que entra na .120.",
  },
  {
    arquivo: `${CRON}/task-reminder/route.ts`,
    tabela: "user_organizations",
    quantas: 1,
    classe: "teto natural",
    motivo: "Os vínculos dos responsáveis de até 200 tarefas (`LIMITE_DA_VARREDURA`).",
  },
  {
    arquivo: `${CRON}/varredura-de-avisos/route.ts`,
    tabela: "conversations",
    quantas: 1,
    classe: "teto natural",
    motivo: "Uma linha por id, e os ids vêm de leitura com `.limit(LIMITE)` (500).",
  },
  {
    arquivo: `${CRON}/varredura-de-avisos/route.ts`,
    tabela: "job_queue",
    quantas: 1,
    classe: "teto natural",
    motivo: "Uma linha por id, e os ids vêm de leitura com `.limit(LIMITE)` (500).",
  },
  {
    arquivo: `${CRON}/varredura-de-avisos/route.ts`,
    tabela: "crm_tasks",
    quantas: 1,
    classe: "teto natural",
    motivo: "Uma linha por id, e os ids vêm de leitura com `.limit(LIMITE)` (500).",
  },
  // ── MIA-394: os públicos de campanha (28/11/2026) ──────────────────────────
  {
    arquivo: "lib/campanhas/consulta-de-audiencia.ts",
    tabela: "contacts",
    quantas: 1,
    classe: "teto natural",
    motivo:
      "Os incluídos à mão por `buscaEmLotes`: lotes de 100 ids de contato, uma linha por id. (A consulta do recorte, `consultaDeContatos`, pagina por keyset com `.limit(PAGINA_DO_POSTGREST)`, e no caminho de negócio também lê por lote de 100 ids.)",
  },
  {
    arquivo: "lib/email-marketing/publico.ts",
    tabela: "contacts",
    quantas: 1,
    classe: "teto natural",
    motivo: "`lerContatosDoEmail`: lotes de `LOTE` (150) ids de contato, uma linha por id.",
  },
  // ── MIA-416: o resto de lib/email-marketing (29/11/2026) ──────────────────
  {
    arquivo: "lib/email-marketing/banco.ts",
    tabela: "mia_email_remetentes",
    quantas: 1,
    classe: "teto natural",
    motivo:
      "`lerRemetentes`: os remetentes ativos de UMA empresa, cadastrados à mão, um por parte local do único domínio (`uq_mia_email_remetentes_local`).",
  },
  {
    arquivo: "lib/email-marketing/configuracao.ts",
    tabela: "mia_email_remetentes",
    quantas: 1,
    classe: "teto natural",
    motivo:
      "`garantirRemetente`: os remetentes ativos de UMA empresa, cadastrados à mão, um por parte local do único domínio.",
  },
  {
    arquivo: "lib/email-marketing/campanhas.ts",
    tabela: "companies",
    quantas: 1,
    classe: "teto natural",
    motivo: "`nomesDasEmpresas`: lotes de 150 ids de empresa, uma linha por id.",
  },
  {
    arquivo: "lib/email-marketing/consentimentos.ts",
    tabela: "mia_email_textos_de_consentimento",
    quantas: 1,
    classe: "teto natural",
    motivo:
      "`versoesDoTexto`: as versões do texto de consentimento de UMA empresa, uma por versão (`unique (organization_id, versao)`), escritas à mão.",
  },
  {
    arquivo: "lib/email-marketing/motor.ts",
    tabela: "mia_email_links",
    quantas: 1,
    classe: "teto natural",
    motivo: "Os links de UMA campanha: um por botão, e o e-mail tem no máximo 40 blocos (`blocosSchema`).",
  },
  {
    arquivo: "lib/email-marketing/resultados.ts",
    tabela: "mia_email_links",
    quantas: 2,
    classe: "teto natural",
    motivo:
      "Os links de UMA campanha (`resultadosDaCampanha`, `tarefasParaQuemClicou`): um por botão, no máximo 40 blocos (`blocosSchema`).",
  },
  {
    arquivo: "lib/email-marketing/resultados.ts",
    tabela: "mia_email_cliques",
    quantas: 1,
    classe: "teto natural",
    motivo:
      "`registrarClique`: os cliques de UM destinatário num e-mail, para a regra do robô do primeiro minuto. (Os cliques por link e por lote de quem clicou leem tudo, MIA-416.)",
  },
  {
    arquivo: "lib/email-marketing/resultados.ts",
    tabela: "contacts",
    quantas: 1,
    classe: "teto natural",
    motivo: "`quemClicou`: lotes de 150 ids de contato, uma linha por id.",
  },
  {
    arquivo: "lib/email-marketing/segmentos-e-modelos.ts",
    tabela: "mia_segmentos",
    quantas: 1,
    classe: "teto natural",
    motivo: "`listarSegmentos`: os segmentos salvos de UMA empresa, criados à mão, um por nome (`uq_mia_segmentos_nome`).",
  },
  {
    arquivo: "lib/email-marketing/segmentos-e-modelos.ts",
    tabela: "mia_email_modelos",
    quantas: 2,
    classe: "teto natural",
    motivo:
      "Os modelos de e-mail de UMA empresa: os do catálogo e os escritos à mão, um por chave (`mia_email_modelos_unico`).",
  },
];

interface LeituraSemTeto {
  arquivo: string;
  linha: number;
  tabela: string;
}

/** Sobe por `await`, parênteses e `as`, que não mudam a cadeia. */
function semEmbrulho(no: ts.Node): ts.Node {
  let atual = no;
  while (
    atual.parent &&
    (ts.isAwaitExpression(atual.parent) ||
      ts.isParenthesizedExpression(atual.parent) ||
      ts.isAsExpression(atual.parent) ||
      ts.isNonNullExpression(atual.parent) ||
      ts.isSatisfiesExpression(atual.parent))
  ) {
    atual = atual.parent;
  }
  return atual;
}

/**
 * Sobe a cadeia a partir do `.from(...)`: cada `.metodo(...)` seguinte, e a
 * chamada que EMBRULHA a cadeia (`f(cadeia, …).limit()`), devolvendo os nomes
 * dos métodos e o topo.
 */
function subirCadeia(from: ts.CallExpression): { metodos: { nome: string; chamada: ts.CallExpression }[]; topo: ts.Expression } {
  const metodos: { nome: string; chamada: ts.CallExpression }[] = [];
  let topo: ts.Expression = from;
  for (;;) {
    const pai = topo.parent;
    if (ts.isPropertyAccessExpression(pai) && pai.expression === topo && ts.isCallExpression(pai.parent) && pai.parent.expression === pai) {
      metodos.push({ nome: pai.name.text, chamada: pai.parent });
      topo = pai.parent;
      continue;
    }
    // A cadeia como ARGUMENTO de uma chamada que é, ela mesma, o começo de
    // outra cadeia (`filtro(cadeia, …).eq(…).limit(…)`): segue pela chamada.
    if (
      metodos.length > 0 &&
      ts.isCallExpression(pai) &&
      pai.arguments.includes(topo) &&
      ts.isPropertyAccessExpression(pai.parent) &&
      pai.parent.expression === pai
    ) {
      topo = pai;
      continue;
    }
    return { metodos, topo };
  }
}

function selectTemHead(chamada: ts.CallExpression): boolean {
  const opcoes = chamada.arguments[1];
  return (
    opcoes !== undefined &&
    ts.isObjectLiteralExpression(opcoes) &&
    opcoes.properties.some(
      (p) =>
        ts.isPropertyAssignment(p) &&
        p.name.getText() === "head" &&
        p.initializer.kind === ts.SyntaxKind.TrueKeyword,
    )
  );
}

/** O nome que guarda a cadeia (`q = cadeia`) ou a função que a devolve (`base = () => cadeia`). */
function nomeQueGuarda(topo: ts.Expression): string | null {
  let no = semEmbrulho(topo);
  // `const base = () => cadeia`
  if (ts.isArrowFunction(no.parent) && no.parent.body === no) no = no.parent;
  const pai = no.parent;
  if (ts.isVariableDeclaration(pai) && pai.initializer === no && ts.isIdentifier(pai.name)) return pai.name.text;
  if (
    ts.isBinaryExpression(pai) &&
    pai.right === no &&
    pai.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
    ts.isIdentifier(pai.left)
  ) {
    return pai.left.text;
  }
  return null;
}

/** No escopo da cadeia, alguém faz `nome.range(…)` ou `nome().limit(…)`? */
function tetoPeloNome(topo: ts.Expression, nome: string): boolean {
  let escopo: ts.Node = topo;
  while (!ts.isSourceFile(escopo) && !(ts.isFunctionLike(escopo) && !ts.isArrowFunction(escopo))) {
    escopo = escopo.parent;
  }
  let achou = false;
  const visitar = (no: ts.Node): void => {
    if (achou) return;
    if (ts.isPropertyAccessExpression(no) && TETOS.has(no.name.text)) {
      const alvo = no.expression;
      if (ts.isIdentifier(alvo) && alvo.text === nome) achou = true;
      if (ts.isCallExpression(alvo) && ts.isIdentifier(alvo.expression) && alvo.expression.text === nome) achou = true;
    }
    ts.forEachChild(no, visitar);
  };
  visitar(escopo);
  return achou;
}

/**
 * FORK MIA (MIA-394) — a função de corpo em bloco que monta a cadeia e a
 * devolve pelo nome (`const base = () => { let q = cadeia; …; return q; }`):
 * o nome da FUNÇÃO, para procurar `base().limit(…)` como no caso de expressão.
 */
function funcaoQueDevolve(topo: ts.Expression, nome: string): string | null {
  const declaracao = semEmbrulho(topo).parent;
  if (!ts.isVariableDeclaration(declaracao)) return null;
  let bloco: ts.Node = declaracao;
  while (!ts.isBlock(bloco)) {
    if (ts.isSourceFile(bloco) || ts.isFunctionLike(bloco)) return null;
    bloco = bloco.parent;
  }
  const funcao = bloco.parent;
  if (!ts.isArrowFunction(funcao) || funcao.body !== bloco) return null;
  const devolve = bloco.statements.some(
    (st) => ts.isReturnStatement(st) && st.expression !== undefined && ts.isIdentifier(st.expression) && st.expression.text === nome,
  );
  if (!devolve) return null;
  const guarda = semEmbrulho(funcao).parent;
  return ts.isVariableDeclaration(guarda) && ts.isIdentifier(guarda.name) ? guarda.name.text : null;
}

/** A cadeia é o corpo de uma função entregue a um paginador conhecido? */
function entregueAoPaginador(topo: ts.Expression): boolean {
  for (let no: ts.Node = topo; !ts.isSourceFile(no); no = no.parent) {
    if (ts.isArrowFunction(no) || ts.isFunctionExpression(no)) {
      const chamada = no.parent;
      return (
        ts.isCallExpression(chamada) &&
        chamada.arguments.includes(no) &&
        ts.isIdentifier(chamada.expression) &&
        PAGINADORES.has(chamada.expression.text)
      );
    }
  }
  return false;
}

/** `const base = () => { let q = cadeia; return q; }` e, fora dela, `base().limit(…)`. */
function tetoPelaFuncao(topo: ts.Expression, nome: string): boolean {
  const funcao = funcaoQueDevolve(topo, nome);
  if (funcao === null) return false;
  const declaracao = semEmbrulho(topo).parent;
  // A busca parte de FORA da função que devolve a cadeia: é lá que `base()` é chamada.
  let fora: ts.Node = declaracao;
  while (!ts.isArrowFunction(fora)) fora = fora.parent;
  return tetoPeloNome(fora as unknown as ts.Expression, funcao);
}

/** As leituras `.from(...).select(...)` sem teto de um texto de código. */
function leiturasSemTeto(texto: string, arquivo: string): LeituraSemTeto[] {
  const fonte = ts.createSourceFile(arquivo, texto, ts.ScriptTarget.Latest, true);
  const achadas: LeituraSemTeto[] = [];
  const visitar = (no: ts.Node): void => {
    if (
      ts.isCallExpression(no) &&
      ts.isPropertyAccessExpression(no.expression) &&
      no.expression.name.text === "from" &&
      no.arguments.length > 0
    ) {
      const { metodos, topo } = subirCadeia(no);
      const primeiro = metodos[0];
      // Só LEITURA: `.from().insert().select()` devolve o que escreveu.
      if (primeiro?.nome === "select") {
        const nome = nomeQueGuarda(topo);
        const temTeto =
          metodos.some((m) => TETOS.has(m.nome)) ||
          selectTemHead(primeiro.chamada) ||
          entregueAoPaginador(topo) ||
          (nome !== null && tetoPeloNome(topo, nome)) ||
          (nome !== null && tetoPelaFuncao(topo, nome));
        if (!temTeto) {
          const arg = no.arguments[0];
          achadas.push({
            arquivo,
            linha: fonte.getLineAndCharacterOfPosition(no.getStart(fonte)).line + 1,
            tabela: arg === undefined ? "?" : ts.isStringLiteralLike(arg) ? arg.text : arg.getText(fonte),
          });
        }
      }
    }
    ts.forEachChild(no, visitar);
  };
  visitar(fonte);
  return achadas;
}

/**
 * FORK MIA (MIA-385) — as sincronizações que rodam sem tela fora de `*worker*`
 * e `*sweep*`: a agenda do Google e a do Outlook inteiras, e os quatro arquivos
 * que liam a empresa ou a instalação inteira no caminho de um cron.
 *
 * FORK MIA (MIA-389) — e mais cinco, por arquivo e não por pasta: a varredura,
 * a leitura e a gravação dos lotes da coexistência, a rodada do histórico de
 * conversas e o aviso de falha dos leads da Meta.
 *
 * FORK MIA (MIA-391) — a pasta `lib/agenda/microsoft/` agora é a agenda do
 * Outlook do upstream (só lê o ocupado); a nossa foi para `lib/agenda-mia/microsoft/`.
 * As duas ficam no escopo.
 */
const PASTAS_DE_SINCRONIZACAO = ["lib/agenda/google/", "lib/agenda/microsoft/", "lib/agenda-mia/microsoft/"];
const ARQUIVOS_DE_SINCRONIZACAO = new Set([
  "lib/channels/aviso-do-agendador.ts",
  "lib/channels/historico/quedas.ts",
  "lib/channels/meta/template-sync.ts",
  "lib/leads-da-meta/rodada.ts",
  "lib/channels/meta/coexistencia/varredura.ts",
  "lib/channels/meta/coexistencia/leitura.ts",
  "lib/channels/meta/coexistencia/gravar-lote.ts",
  "lib/channels/historico/rodada.ts",
  "lib/leads-da-meta/aviso-de-falha.ts",
]);

/**
 * FORK MIA (MIA-394) — os públicos de campanha (WhatsApp e e-mail). Não são
 * worker nem cron pelo nome, mas o snapshot da campanha roda no worker e decide
 * a quem mandar: leitura cortada aqui é mensagem repetida ou para quem recusou.
 * Só estes arquivos, não `lib/campanhas` inteira.
 */
const ARQUIVOS_DE_PUBLICO = new Set([
  "lib/campanhas/consulta-de-audiencia.ts",
  "lib/campanhas/exclusoes.ts",
  "lib/email-marketing/publico.ts",
]);

/**
 * FORK MIA (MIA-416) — o e-mail marketing INTEIRO: o motor roda no cron e lê a
 * supressão e o público de quem vai receber, e os resultados contam o que a
 * campanha fez e o que foi cobrado. Leitura cortada aqui é e-mail para quem
 * saiu da lista ou número errado na tela e no MCP.
 */
const PASTAS_NO_ESCOPO = ["lib/email-marketing/"];

function noEscopo(relativo: string): boolean {
  if (relativo.startsWith(`${CRON}/`)) return true;
  if (ARQUIVOS_DE_PUBLICO.has(relativo)) return true;
  if (PASTAS_NO_ESCOPO.some((pasta) => relativo.startsWith(pasta))) return true;
  if (!relativo.startsWith("lib/")) return false;
  if (ARQUIVOS_DE_SINCRONIZACAO.has(relativo)) return true;
  if (PASTAS_DE_SINCRONIZACAO.some((pasta) => relativo.startsWith(pasta))) return true;
  const nome = relativo.slice(relativo.lastIndexOf("/") + 1);
  return /worker|sweep/.test(nome);
}

const ARQUIVOS = arquivosDeCodigo(["lib", CRON])
  .map((abs) => ({ abs, relativo: caminhoRelativo(abs) }))
  .filter(({ relativo }) => noEscopo(relativo));

const ACHADAS = ARQUIVOS.flatMap(({ abs, relativo }) => leiturasSemTeto(readFileSync(abs, "utf8"), relativo));

const chave = (arquivo: string, tabela: string) => `${arquivo} :: ${tabela}`;

describe("worker e cron não leem sem teto (MIA-340)", () => {
  it("controle positivo: a varredura alcança os workers, o sweep e as rotas de cron", () => {
    const relativos = ARQUIVOS.map((a) => a.relativo);
    expect(relativos).toContain("lib/leads/risk-worker.ts");
    expect(relativos).toContain("lib/followup/silence-sweep.ts");
    expect(relativos).toContain(`${CRON}/risk-watcher/route.ts`);
    // MIA-385: e as sincronizações fora de worker e cron.
    expect(relativos).toContain("lib/agenda/google/membros.ts");
    expect(relativos).toContain("lib/agenda-mia/microsoft/notificacoes.ts");
    // MIA-391: e a agenda do Outlook do upstream, no caminho dele.
    expect(relativos).toContain("lib/agenda/microsoft/sync.ts");
    for (const arquivo of ARQUIVOS_DE_SINCRONIZACAO) expect(relativos).toContain(arquivo);
    // MIA-394: e os públicos de campanha.
    for (const arquivo of ARQUIVOS_DE_PUBLICO) expect(relativos).toContain(arquivo);
    // MIA-416: e o e-mail marketing inteiro.
    expect(relativos).toContain("lib/email-marketing/banco.ts");
    expect(relativos).toContain("lib/email-marketing/resultados.ts");
    expect(relativos).toContain("lib/email-marketing/motor.ts");
    expect(relativos.filter((r) => r.startsWith(`${CRON}/`)).length).toBeGreaterThan(40);
    // E ACHA alguma coisa: zero achados seria indistinguível de varredura quebrada.
    expect(ACHADAS.length).toBeGreaterThan(10);
  });

  it("a régua, em código de mentira", () => {
    const achar = (codigo: string) => leiturasSemTeto(codigo, "x.ts").map((a) => a.tabela);

    // Sem teto: acusa.
    expect(achar(`async function f(db) { const { data } = await db.from("a").select("id").eq("x", 1); }`)).toEqual(["a"]);
    expect(achar(`async function f(db) { let q = db.from("b").select("id"); q = q.eq("x", 1); await q; }`)).toEqual(["b"]);
    // `.order()` não é teto.
    expect(achar(`async function f(db) { await db.from("c").select("id").order("id"); }`)).toEqual(["c"]);

    // Com teto: passa.
    expect(achar(`async function f(db) { await db.from("a").select("id").range(0, 999); }`)).toEqual([]);
    expect(achar(`async function f(db) { await db.from("a").select("id").limit(10); }`)).toEqual([]);
    expect(achar(`async function f(db) { await db.from("a").select("id").eq("id", 1).single(); }`)).toEqual([]);
    expect(achar(`async function f(db) { await db.from("a").select("id").eq("id", 1).maybeSingle(); }`)).toEqual([]);
    expect(achar(`async function f(db) { await db.from("a").select("id", { count: "exact", head: true }); }`)).toEqual([]);
    expect(achar(`async function f(db) { let q = db.from("a").select("id"); q = q.eq("x", 1); await q.range(0, 9); }`)).toEqual([]);
    expect(achar(`async function f(db) { const base = () => db.from("a").select("id"); await base().limit(5); }`)).toEqual([]);
    expect(achar(`async function f(db) { await filtro(db.from("a").select("id"), 1).eq("y", 2).limit(5); }`)).toEqual([]);
    // MIA-394: a função de corpo em bloco que devolve a cadeia pelo nome.
    expect(
      achar(`async function f(db) { const base = () => { let q = db.from("a").select("id"); if (x) q = q.eq("x", 1); return q; }; await base().limit(5); }`),
    ).toEqual([]);
    expect(
      achar(`async function f(db) { const base = () => { let q = db.from("a").select("id"); return q; }; await base().eq("y", 1); }`),
    ).toEqual(["a"]);
    expect(
      achar(`async function f(db, ids) { await buscaEmLotesSemTeto(ids, (lote, c) => db.from("a").select("id", c).in("id", lote)); }`),
    ).toEqual([]);
    expect(
      achar(`async function f(db) { await lerTodasAsPaginas((de, ate) => db.from("a").select("id").order("id").range(de, ate), { paginasMaximas: 5 }); }`),
    ).toEqual([]);

    // Escrita que devolve o que escreveu não é leitura.
    expect(achar(`async function f(db) { await db.from("a").insert({ x: 1 }).select("id"); }`)).toEqual([]);
    expect(achar(`async function f(db) { await db.from("a").update({ x: 1 }).eq("id", 1).select("id"); }`)).toEqual([]);
  });

  it("nenhuma leitura sem teto fora da lista CONHECIDAS", () => {
    const permitidas = new Map(CONHECIDAS.map((c) => [chave(c.arquivo, c.tabela), c.quantas]));
    const porChave = new Map<string, LeituraSemTeto[]>();
    for (const a of ACHADAS) {
      const k = chave(a.arquivo, a.tabela);
      porChave.set(k, [...(porChave.get(k) ?? []), a]);
    }
    const novas = [...porChave].flatMap(([k, lidas]) =>
      lidas.length > (permitidas.get(k) ?? 0) ? lidas.map((l) => `${l.arquivo}:${l.linha} (${l.tabela})`) : [],
    );
    expect(
      novas,
      "Leitura `.from(...).select(...)` sem `.range()`, `.limit()`, `.single()`, `.maybeSingle()` ou " +
        "`head: true` num worker ou cron. O PostgREST corta em 1000 linhas sem avisar. Leia com " +
        "`lerTodasAsPaginas` (lib/leitura/todas-as-paginas.ts), ordenando por uma chave única, ou ponha " +
        "o teto que o conjunto tem de verdade. Se o conjunto é pequeno por construção, declare em " +
        "CONHECIDAS com a classe \"teto natural\" e o motivo.",
    ).toEqual([]);
  });

  it("a lista só encolhe: entrada trocada baixa o número ou sai", () => {
    const contagem = new Map<string, number>();
    for (const a of ACHADAS) contagem.set(chave(a.arquivo, a.tabela), (contagem.get(chave(a.arquivo, a.tabela)) ?? 0) + 1);
    const sobrando = CONHECIDAS.filter((c) => {
      const hoje = contagem.get(chave(c.arquivo, c.tabela)) ?? 0;
      return c.classe === "resolvido" ? hoje > c.quantas : hoje !== c.quantas;
    }).map((c) => `${chave(c.arquivo, c.tabela)}: a lista diz ${c.quantas}, o código tem ${contagem.get(chave(c.arquivo, c.tabela)) ?? 0}`);
    expect(sobrando, "Ajuste `quantas` (ou apague a entrada) em CONHECIDAS.").toEqual([]);
  });

  it("toda entrada tem classe e motivo, e não se repete", () => {
    const chaves = CONHECIDAS.map((c) => chave(c.arquivo, c.tabela));
    expect(new Set(chaves).size).toBe(chaves.length);
    for (const c of CONHECIDAS) {
      expect(["teto natural", "resolvido"]).toContain(c.classe);
      expect(c.motivo.length, chave(c.arquivo, c.tabela)).toBeGreaterThan(20);
      expect(c.quantas).toBeGreaterThan(0);
    }
  });
});

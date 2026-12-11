import { readFileSync } from "node:fs";
import path from "node:path";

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
 *   · `rpc(...)`: tem régua própria, no fim deste arquivo (MIA-422);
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
    quantas: 2,
    classe: "teto natural",
    motivo:
      "`versoesDoTexto` e `garantirVersoesDoTexto` (MIA-609, as arquivadas também): as versões do texto de consentimento de UMA empresa, uma por versão (`unique (organization_id, versao)`), escritas à mão.",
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

/**
 * FORK MIA (MIA-422) — A FUNÇÃO DO BANCO (`rpc`) TAMBÉM TEM TETO.
 *
 * ## O defeito
 *
 * O `max_rows` do PostgREST vale para a função que devolve conjunto
 * (`returns setof …` ou `returns table (…)`) do mesmo jeito que vale para o
 * `.from(...).select(...)`: passou de 1000 linhas, corta calado. A função que
 * devolve UM valor (inteiro, texto, `uuid`, `void` ou um `jsonb`, mesmo que o
 * `jsonb` seja uma lista agregada) volta inteira, porque é uma linha só.
 *
 * ## A régua
 *
 * No mesmo escopo da régua de cima, toda chamada `.rpc(...)` está paginada
 * (`.range()`, `.limit()`, `.single()`, `.maybeSingle()` na cadeia ou no nome
 * que a guarda, ou entregue a um paginador) ou está em `RPC_CONHECIDAS`, por
 * arquivo e função, com quantas são e a classe:
 *
 *   · `escalar`: a função devolve UM valor. A régua confere na definição
 *     vigente (`supabase/baseline-mia.sql`, depois `supabase/baseline.sql`) que
 *     ela não é `setof` nem `table`;
 *   · `uma linha`: a função devolve conjunto, mas uma linha por construção (a
 *     conversa atribuída por id, o estado do último backup);
 *   · `teto natural`: a função devolve conjunto com teto ABAIXO de 1000 dentro
 *     dela, e o motivo diz qual é.
 *
 * Nas duas últimas, `prova` é o trecho da função que garante o teto (o
 * `limit`, o `returning … into`). A régua confere que a definição vigente é
 * conjunto e que o trecho está lá: se uma fusão do upstream trocar a função por
 * outra sem o teto, a CI cai aqui, e não na empresa que cresceu.
 *
 * Quando o nome da função vem numa variável (`db.rpc(nome, …)`), a régua lê as
 * funções possíveis e confere cada uma, nesta ordem:
 *
 *   · no tipo do parâmetro (`nome: "fn_a" | "fn_b"`);
 *   · no método da interface, quando o parâmetro é de um método de objeto
 *     tipado (`const db: PodaDb = { async rpc(nome) { … } }`);
 *   · nos chamadores do envoltório (`googleRpc(db, name, …)`): no próprio
 *     arquivo e em todo arquivo de `lib/` e `app/` que o importa, seguindo um
 *     envoltório que chama outro (`rpcDoServico` → `googleRpc`). De cada
 *     chamada vale o literal ou os dois ramos de um ternário.
 *
 * Chamada que a régua não consegue ler (nome montado, envoltório passado como
 * valor, reexportado ou importado com `* as`) derruba a CI: a lista não aceita
 * "fica só o motivo". A classe vale para todas as funções que a chamada
 * alcança; a que for diferente vai em `porFuncao`.
 *
 * Função de conjunto que cresce com a empresa não entra como `teto natural`:
 * lê paginada, com ordem estável numa chave única, e falha fechado quando vem
 * cortada, como nas partes 8 a 10 (`lerTodasAsPaginas`). Função do upstream
 * com defeito de verdade não vira código nosso: vira uma linha para a lista de
 * contribuições do Vigia (MIA-2).
 *
 * Em 29/11/2026, já com a .121 (que trouxe a agenda do Google e do Outlook, a
 * coexistência e a rodada do histórico para o escopo), eram 34 chamadas: 8 no
 * código nosso (o motor e a supressão do e-mail marketing, o estado do backup
 * no relatório da plataforma, a agenda do Outlook e a coexistência) e 26 no
 * código do upstream. Os três envoltórios alcançam 30 funções. Nenhuma devolvia
 * conjunto que cresce sem teto.
 *
 * ## O que esta régua NÃO vê (declarado)
 *
 *   · `rpc` chamada fora de `objeto.rpc(...)` (desestruturada, por `call`);
 *   · o chamador do envoltório fora de `lib/` e `app/`, por `import()` dinâmico
 *     ou por `export *`; e o nome sombreado por outra variável de mesmo nome
 *     (esse acusa a mais, não a menos);
 *   · a função que o banco chama por dentro: a régua olha a que o código chama;
 *   · o `jsonb` agregado grande: o PostgREST não corta, mas a memória do worker
 *     sente. Isso é matéria de revisão.
 */

type ClasseDaRpc = "escalar" | "uma linha" | "teto natural";

interface RpcConhecida {
  arquivo: string;
  /** O nome da função, ou o texto do argumento quando ele não é literal (`nome`). */
  funcao: string;
  quantas: number;
  classe: ClasseDaRpc;
  motivo: string;
  /** `uma linha` e `teto natural`: o trecho da função que garante o teto. */
  prova?: string;
  /**
   * Nome em variável que alcança funções de classes diferentes: a função cuja
   * classe não é a de cima, com o motivo e a prova dela.
   */
  porFuncao?: Readonly<Record<string, { classe: ClasseDaRpc; motivo: string; prova?: string }>>;
}

/** As chamadas `rpc` de 29/11/2026. Só encolhe. */
const RPC_CONHECIDAS: readonly RpcConhecida[] = [
  {
    arquivo: `${CRON}/agenda-reminder/route.ts`,
    funcao: "fn_resolver_avisos_de_lembrete_expirados",
    quantas: 1,
    classe: "escalar",
    motivo: "Devolve quantos avisos resolveu (`returns integer`).",
  },
  {
    arquivo: `${CRON}/case-stale-watcher/route.ts`,
    funcao: "fn_casos_parados_para_lembrar",
    quantas: 1,
    classe: "teto natural",
    motivo:
      "Até `p_limite` casos vencidos: o cron pede `LIMITE_DA_VARREDURA` (200) e a função corta em 1000 no máximo, dentro do `max_rows`.",
    prova: "limit greatest(1, least(coalesce(p_limite, 200), 1000))",
  },
  {
    arquivo: `${CRON}/channel-pause-scheduler/route.ts`,
    funcao: "fn_definir_pausa_de_canal",
    quantas: 2,
    classe: "escalar",
    motivo: "Liga e desliga a pausa de UM número e devolve quantos mudaram (`returns integer`).",
  },
  {
    arquivo: `${CRON}/contact-birthdays/route.ts`,
    funcao: "emit_event",
    quantas: 1,
    classe: "escalar",
    motivo: "Grava UM evento e devolve o id dele (`returns uuid`).",
  },
  {
    arquivo: `${CRON}/data-retention/route.ts`,
    funcao: "nome",
    quantas: 2,
    classe: "escalar",
    motivo:
      "As podas de `PodaDb.rpc` (`fn_podar_fila_de_jobs`, `fn_expurgar_*`): cada lote de `p_limite` devolve quantas linhas apagou (`returns int`), e o adaptador só aceita número.",
  },
  {
    arquivo: `${CRON}/data-retention/route.ts`,
    funcao: "fn_enfileirar_midia_vencida",
    quantas: 1,
    classe: "escalar",
    motivo: "Devolve o resumo da tanda enfileirada num `jsonb` só.",
  },
  {
    arquivo: `${CRON}/data-retention/route.ts`,
    funcao: "fn_mcp_oauth_podar",
    quantas: 1,
    classe: "escalar",
    motivo: "Devolve quantas linhas de OAuth apagou (`returns integer`).",
  },
  {
    arquivo: `${CRON}/followup-flow-worker/route.ts`,
    funcao: "fn_appointment_confirmation_sweep",
    quantas: 1,
    classe: "escalar",
    motivo: "Devolve quantas confirmações de agendamento enfileirou (`returns int`).",
  },
  {
    arquivo: `${CRON}/lead-date-field-due/route.ts`,
    funcao: "emit_event",
    quantas: 1,
    classe: "escalar",
    motivo: "Grava UM evento e devolve o id dele (`returns uuid`).",
  },
  {
    arquivo: `${CRON}/lead-time-triggers/route.ts`,
    funcao: "emit_event",
    quantas: 1,
    classe: "escalar",
    motivo: "Grava UM evento e devolve o id dele (`returns uuid`).",
  },
  {
    arquivo: `${CRON}/media-retention/route.ts`,
    funcao: "fn_enfileirar_midia_vencida",
    quantas: 1,
    classe: "escalar",
    motivo: "Devolve o resumo da tanda de `TANDA` (500) arquivos num `jsonb` só.",
  },
  {
    arquivo: `${CRON}/report-da-plataforma/route.ts`,
    funcao: "fn_mia_estado_do_backup",
    quantas: 1,
    classe: "uma linha",
    motivo:
      "O estado do ÚLTIMO backup completo: uma linha por caminho (ok, sem cópia, sem tabela, sem permissão), e a cópia vem com `limit 1`.",
    prova: "order by b.terminado_em desc limit 1",
  },
  {
    arquivo: `${CRON}/rodizio-devolucao/route.ts`,
    funcao: "fn_conversation_assign",
    quantas: 1,
    classe: "uma linha",
    motivo: "Atribui UMA conversa (`p_conversation_id`) e devolve a linha dela, ou nenhuma quando o dono mudou.",
    prova: "where id = p_conversation_id returning * into v_conv",
  },
  {
    arquivo: `${CRON}/rodizio-devolucao/route.ts`,
    funcao: "fn_request_channel_routing",
    quantas: 1,
    classe: "escalar",
    motivo: "Pede o rodízio de UMA conversa e não devolve nada (`returns void`).",
  },
  {
    arquivo: "lib/agenda/google/mudanca-vinda-do-google.ts",
    funcao: "emit_event",
    quantas: 1,
    classe: "escalar",
    motivo: "Grava UM evento do agendamento que mudou no Google e devolve o id dele (`returns uuid`).",
  },
  {
    arquivo: "lib/agenda/google/sync-store.ts",
    funcao: "name",
    quantas: 1,
    classe: "escalar",
    motivo:
      "O `googleRpc` e o `rpcDoServico` por cima dele alcançam 20 funções da agenda do Google e dos serviços, e todas devolvem UM valor: `jsonb` (o compromisso, o calendário, o catálogo e as fontes a atualizar num `jsonb` só), `boolean` ou `void`.",
  },
  {
    // FORK MIA (MIA-391): a nossa agenda do Outlook mudou para `lib/agenda-mia/microsoft/`;
    // `lib/agenda/microsoft/` ficou com a do upstream (entrada logo abaixo).
    arquivo: "lib/agenda-mia/microsoft/calendar-executor.ts",
    funcao: "nome",
    quantas: 1,
    classe: "escalar",
    motivo:
      "O `rpcMicrosoft` alcança 6 funções da agenda do Outlook. Cinco devolvem UM valor (`jsonb`, `integer` ou `void`); a fila do cron é a exceção abaixo.",
    porFuncao: {
      fn_mia_agenda_microsoft_a_publicar: {
        classe: "teto natural",
        motivo:
          "Os compromissos a publicar no Outlook: o cron pede 50 (`p_limite`) e a função corta em 200 no máximo, abaixo do `max_rows`.",
        prova: "limit greatest(1, least(coalesce(p_limite, 50), 200))",
      },
    },
  },
  {
    // FORK MIA (MIA-391): a agenda do Outlook do upstream (#1754, fatia 1, migration 9511).
    arquivo: "lib/agenda/microsoft/sync.ts",
    funcao: "fn_microsoft_calendar_save",
    quantas: 1,
    classe: "escalar",
    motivo:
      "Troca o espelho de ocupação de UMA agenda numa transação e devolve quantas linhas gravou (`returns integer`).",
  },
  {
    arquivo: "lib/cadencias/worker.ts",
    funcao: "fn_cadencia_reservar_destinatario",
    quantas: 1,
    classe: "escalar",
    motivo: "Reserva UM destinatário e devolve a reserva num `jsonb` só.",
  },
  {
    arquivo: "lib/cadencias/worker.ts",
    funcao: "fn_cadencia_criar_tarefa",
    quantas: 1,
    classe: "escalar",
    motivo: "Cria UMA tarefa e devolve o resultado num `jsonb` só.",
  },
  {
    arquivo: "lib/cadencias/worker.ts",
    funcao: "fn_cadencias_reivindicar",
    quantas: 1,
    classe: "escalar",
    motivo:
      "Devolve o lote reivindicado num `jsonb` só (`jsonb_agg`), que o `max_rows` não corta; o lote é de 50 inscrições (`limit 50`).",
  },
  {
    arquivo: "lib/channels/historico/rodada.ts",
    funcao: "fn_titular_apagado_a_pedido",
    quantas: 1,
    classe: "escalar",
    motivo: "Diz se UM telefone ou lid foi apagado a pedido do titular (`returns boolean`).",
  },
  {
    arquivo: "lib/channels/historico/rodada.ts",
    funcao: "fn_upsert_wa_contact",
    quantas: 1,
    classe: "escalar",
    motivo: "Grava UM contato do histórico e devolve o id dele (`returns uuid`).",
  },
  {
    arquivo: "lib/channels/historico/rodada.ts",
    funcao: "fn_upsert_wa_conversation_importada",
    quantas: 1,
    classe: "escalar",
    motivo: "Grava UMA conversa importada do contato e devolve o id dela (`returns uuid`).",
  },
  {
    arquivo: "lib/channels/historico/rodada.ts",
    funcao: "emit_event",
    quantas: 1,
    classe: "escalar",
    motivo: "Pede a mídia de UMA mensagem importada e devolve o id do evento (`returns uuid`).",
  },
  {
    arquivo: "lib/channels/meta/coexistencia/gravar-lote.ts",
    funcao: "nome",
    quantas: 1,
    classe: "escalar",
    motivo:
      "O `rpc` local do lote alcança 4 funções e todas devolvem UM valor: o contato e a conversa (`returns uuid`), o evento (`returns uuid`) e a recontagem do pedido (`returns text`).",
  },
  {
    arquivo: "lib/channels/meta/coexistencia/varredura.ts",
    funcao: "emit_event",
    quantas: 1,
    classe: "escalar",
    motivo: "Retoma UM lote esquecido e devolve o id do evento (`returns uuid`); os lotes vêm de leitura com `.limit(LIMITE)`.",
  },
  {
    arquivo: "lib/channels/meta/coexistencia/varredura.ts",
    funcao: "fn_mia_coexistencia_recontar",
    quantas: 1,
    classe: "escalar",
    motivo: "Reconta UM pedido de sincronização e devolve o estado dele (`returns text`).",
  },
  {
    arquivo: "lib/email-marketing/motor.ts",
    funcao: "fn_mia_email_reivindicar",
    quantas: 1,
    classe: "teto natural",
    motivo:
      "Até `p_limite` destinatários pendentes de UMA campanha, e a função corta em 500 (`least(p_limite, 500)`), abaixo do `max_rows`.",
    prova: "limit least(p_limite, 500)",
  },
  {
    arquivo: "lib/email-marketing/motor.ts",
    funcao: "fn_mia_email_cobrar",
    quantas: 1,
    classe: "escalar",
    motivo: "Cobra os lotes fechados de UMA campanha e devolve o total cobrado (`returns bigint`).",
  },
  {
    arquivo: "lib/email-marketing/supressao.ts",
    funcao: "fn_mia_email_voltar_a_receber",
    quantas: 1,
    classe: "escalar",
    motivo: "Tira UM endereço da supressão e devolve quantas linhas saíram (`returns integer`).",
  },
  {
    arquivo: "lib/routing/worker.ts",
    funcao: "fn_channel_routing_claim",
    quantas: 1,
    classe: "escalar",
    motivo: "Atribui UMA conversa pelo rodízio e devolve o desfecho (`returns text`).",
  },
  {
    arquivo: "lib/routing/worker.ts",
    funcao: "fn_routing_unassigned_notice",
    quantas: 1,
    classe: "escalar",
    motivo: "Avisa da conversa sem dono e não devolve nada (`returns void`).",
  },
];

interface RpcSemTeto {
  arquivo: string;
  linha: number;
  funcao: string;
  /** As funções que a chamada pode alcançar: o literal, o tipo ou os chamadores. */
  possiveis: string[];
  /** Onde o nome não deu para ler (`arquivo:linha o que estava lá`). */
  abertas: string[];
}

/** O código onde mora quem chama o envoltório, lido sob demanda. */
interface Projeto {
  arquivos: readonly string[];
  texto(relativo: string): string;
  fonte(relativo: string): ts.SourceFile;
}

function projetoDeTextos(textos: Readonly<Record<string, string>>): Projeto {
  const fontes = new Map<string, ts.SourceFile>();
  const texto = (relativo: string) => textos[relativo] ?? "";
  return {
    arquivos: Object.keys(textos),
    texto,
    fonte(relativo) {
      let f = fontes.get(relativo);
      if (f === undefined) {
        f = ts.createSourceFile(relativo, texto(relativo), ts.ScriptTarget.Latest, true);
        fontes.set(relativo, f);
      }
      return f;
    },
  };
}

/** O código de produção de `lib/` e `app/`. */
function projetoDoRepo(): Projeto {
  const textos: Record<string, string> = {};
  for (const abs of arquivosDeCodigo(["lib", "app"])) textos[caminhoRelativo(abs)] = readFileSync(abs, "utf8");
  return projetoDeTextos(textos);
}

interface Alcance {
  funcoes: string[];
  abertas: string[];
}

const juntar = (alcances: readonly Alcance[]): Alcance => ({
  funcoes: [...new Set(alcances.flatMap((a) => a.funcoes))].sort(),
  abertas: alcances.flatMap((a) => a.abertas),
});

const ondeEsta = (no: ts.Node, fonte: ts.SourceFile, arquivo: string, oQue = no.getText(fonte)) =>
  `${arquivo}:${fonte.getLineAndCharacterOfPosition(no.getStart(fonte)).line + 1} ${oQue}`;

/** `"fn_a" | "fn_b"`: os nomes, ou `null` quando o tipo não é só de literais. */
function literaisDoTipo(tipo: ts.TypeNode | undefined): string[] | null {
  if (tipo === undefined) return null;
  const membros = ts.isUnionTypeNode(tipo) ? tipo.types : [tipo];
  const nomes = membros.flatMap((m) => (ts.isLiteralTypeNode(m) && ts.isStringLiteral(m.literal) ? [m.literal.text] : []));
  return nomes.length === membros.length ? nomes : null;
}

/** `const db: PodaDb = { async rpc(nome) {…} }`: o tipo do parâmetro no método da interface. */
function literaisDaInterface(funcao: ts.SignatureDeclaration, indice: number, fonte: ts.SourceFile): string[] | null {
  if (!ts.isMethodDeclaration(funcao) || !ts.isIdentifier(funcao.name) || !ts.isObjectLiteralExpression(funcao.parent)) return null;
  const declaracao = funcao.parent.parent;
  if (!ts.isVariableDeclaration(declaracao) || declaracao.type === undefined) return null;
  if (!ts.isTypeReferenceNode(declaracao.type) || !ts.isIdentifier(declaracao.type.typeName)) return null;
  const tipo = declaracao.type.typeName.text;
  const metodo = funcao.name.text;
  for (const st of fonte.statements) {
    if (!ts.isInterfaceDeclaration(st) || st.name.text !== tipo) continue;
    for (const m of st.members) {
      if (ts.isMethodSignature(m) && ts.isIdentifier(m.name) && m.name.text === metodo) {
        return literaisDoTipo(m.parameters[indice]?.type);
      }
    }
  }
  return null;
}

/** O nome com que a função é chamada: `function f`, `const f = () =>`. */
function nomeDaFuncao(funcao: ts.SignatureDeclaration): string | null {
  if (ts.isFunctionDeclaration(funcao)) return funcao.name?.text ?? null;
  if ((ts.isArrowFunction(funcao) || ts.isFunctionExpression(funcao)) && ts.isVariableDeclaration(funcao.parent)) {
    return ts.isIdentifier(funcao.parent.name) ? funcao.parent.name.text : null;
  }
  return null;
}

/** O arquivo para onde aponta o import (`@/lib/x`, `../x`), sem extensão. */
function alvoDoImport(importador: string, especificador: string): string | null {
  if (especificador.startsWith("@/")) return especificador.slice(2);
  if (especificador.startsWith(".")) return path.posix.normalize(path.posix.join(path.posix.dirname(importador), especificador));
  return null;
}

const apontaPara = (importador: string, especificador: ts.Expression | undefined, alvo: string): boolean => {
  if (especificador === undefined || !ts.isStringLiteral(especificador)) return false;
  const destino = alvoDoImport(importador, especificador.text);
  const semExtensao = alvo.replace(/\.tsx?$/, "");
  return destino === semExtensao || `${destino}/index` === semExtensao;
};

/** Os nomes locais com que `arquivo` importa `nome` de `alvo`; o que não dá para seguir vai para `abertas`. */
function nomesImportados(fonte: ts.SourceFile, arquivo: string, alvo: string, nome: string, abertas: string[]): string[] {
  const locais: string[] = [];
  for (const st of fonte.statements) {
    if (ts.isImportDeclaration(st) && apontaPara(arquivo, st.moduleSpecifier, alvo)) {
      const ligacoes = st.importClause?.namedBindings;
      if (ligacoes !== undefined && ts.isNamespaceImport(ligacoes)) {
        abertas.push(ondeEsta(st, fonte, arquivo, `importa o envoltório ${nome} com \`* as\``));
      } else if (ligacoes !== undefined) {
        for (const e of ligacoes.elements) if ((e.propertyName ?? e.name).text === nome) locais.push(e.name.text);
      }
    }
    if (ts.isExportDeclaration(st) && apontaPara(arquivo, st.moduleSpecifier, alvo)) {
      const reexporta =
        st.exportClause === undefined ||
        (ts.isNamedExports(st.exportClause) && st.exportClause.elements.some((e) => (e.propertyName ?? e.name).text === nome));
      if (reexporta) abertas.push(ondeEsta(st, fonte, arquivo, `reexporta o envoltório ${nome}`));
    }
  }
  return locais;
}

/** O identificador é o nome sendo declarado, ou o nome de uma propriedade: não é uso da função. */
function naoEUso(id: ts.Identifier): boolean {
  const pai = id.parent;
  if (ts.isPropertyAccessExpression(pai) && pai.name === id) return true;
  if (ts.isQualifiedName(pai) && pai.right === id) return true;
  if (
    (ts.isFunctionDeclaration(pai) ||
      ts.isVariableDeclaration(pai) ||
      ts.isParameter(pai) ||
      ts.isPropertyAssignment(pai) ||
      ts.isMethodDeclaration(pai) ||
      ts.isMethodSignature(pai) ||
      ts.isPropertySignature(pai) ||
      ts.isPropertyDeclaration(pai)) &&
    pai.name === id
  ) {
    return true;
  }
  if (ts.isBindingElement(pai) && pai.propertyName === id) return true;
  if (ts.isImportSpecifier(pai) || ts.isImportClause(pai) || ts.isExportSpecifier(pai) || ts.isTypeQueryNode(pai)) return true;
  return false;
}

/** As funções que as chamadas de `nome` (declarada em `alvo`) passam na posição `indice`. */
function alcanceDosChamadores(alvo: string, nome: string, indice: number, projeto: Projeto, vistos: Set<string>): Alcance {
  const chaveDoEnvoltorio = `${alvo}#${nome}#${indice}`;
  if (vistos.has(chaveDoEnvoltorio)) return { funcoes: [], abertas: [] };
  vistos.add(chaveDoEnvoltorio);
  const alcances: Alcance[] = [];
  const abertas: string[] = [];
  for (const arquivo of projeto.arquivos) {
    if (!projeto.texto(arquivo).includes(nome)) continue;
    const fonte = projeto.fonte(arquivo);
    const locais = arquivo === alvo ? [nome] : nomesImportados(fonte, arquivo, alvo, nome, abertas);
    if (locais.length === 0) continue;
    const visitar = (no: ts.Node): void => {
      if (ts.isIdentifier(no) && locais.includes(no.text) && !naoEUso(no)) {
        const pai = no.parent;
        if (ts.isCallExpression(pai) && pai.expression === no) {
          const arg = pai.arguments[indice];
          alcances.push(
            arg === undefined
              ? { funcoes: [], abertas: [ondeEsta(pai, fonte, arquivo, `chama ${nome} sem o nome da função`)] }
              : alcanceDoArgumento(arg, fonte, arquivo, projeto, vistos),
          );
        } else {
          abertas.push(ondeEsta(no, fonte, arquivo, `passa o envoltório ${nome} como valor`));
        }
      }
      ts.forEachChild(no, visitar);
    };
    visitar(fonte);
  }
  return juntar([...alcances, { funcoes: [], abertas }]);
}

/** O identificador é parâmetro de uma função: o tipo dele, a interface ou quem chama a função. */
function alcanceDoParametro(id: ts.Identifier, fonte: ts.SourceFile, arquivo: string, projeto: Projeto, vistos: Set<string>): Alcance {
  for (let no: ts.Node = id; !ts.isSourceFile(no); no = no.parent) {
    if (!ts.isFunctionLike(no)) continue;
    const indice = no.parameters.findIndex((p) => ts.isIdentifier(p.name) && p.name.text === id.text);
    if (indice < 0) continue;
    const literais = literaisDoTipo(no.parameters[indice]?.type) ?? literaisDaInterface(no, indice, fonte);
    if (literais !== null) return { funcoes: literais, abertas: [] };
    const nome = nomeDaFuncao(no);
    if (nome === null) return { funcoes: [], abertas: [ondeEsta(id, fonte, arquivo, `${id.text}: parâmetro de função sem nome`)] };
    return alcanceDosChamadores(arquivo, nome, indice, projeto, vistos);
  }
  return { funcoes: [], abertas: [ondeEsta(id, fonte, arquivo, `${id.text}: não é parâmetro`)] };
}

/** O literal, os dois ramos do ternário, ou o parâmetro de que o nome vem. */
function alcanceDoArgumento(expr: ts.Expression, fonte: ts.SourceFile, arquivo: string, projeto: Projeto, vistos: Set<string>): Alcance {
  const arg = semTipo(expr);
  if (ts.isStringLiteralLike(arg)) return { funcoes: [arg.text], abertas: [] };
  if (ts.isConditionalExpression(arg)) {
    return juntar([
      alcanceDoArgumento(arg.whenTrue, fonte, arquivo, projeto, vistos),
      alcanceDoArgumento(arg.whenFalse, fonte, arquivo, projeto, vistos),
    ]);
  }
  if (ts.isIdentifier(arg)) return alcanceDoParametro(arg, fonte, arquivo, projeto, vistos);
  return { funcoes: [], abertas: [ondeEsta(arg, fonte, arquivo)] };
}

/** Tira `as`, `!`, `satisfies` e parênteses do argumento (`"emit_event" as never`). */
function semTipo(expr: ts.Expression): ts.Expression {
  let atual = expr;
  while (
    ts.isAsExpression(atual) ||
    ts.isParenthesizedExpression(atual) ||
    ts.isNonNullExpression(atual) ||
    ts.isSatisfiesExpression(atual)
  ) {
    atual = atual.expression;
  }
  return atual;
}

/**
 * As chamadas `.rpc(...)` sem teto de um texto de código. `projeto` é onde
 * procurar quem chama o envoltório; sem ele, só o próprio texto.
 */
function rpcsSemTeto(texto: string, arquivo: string, projeto: Projeto = projetoDeTextos({ [arquivo]: texto })): RpcSemTeto[] {
  const fonte = ts.createSourceFile(arquivo, texto, ts.ScriptTarget.Latest, true);
  const achadas: RpcSemTeto[] = [];
  const visitar = (no: ts.Node): void => {
    if (
      ts.isCallExpression(no) &&
      ts.isPropertyAccessExpression(no.expression) &&
      no.expression.name.text === "rpc" &&
      no.arguments.length > 0
    ) {
      const { metodos, topo } = subirCadeia(no);
      const nome = nomeQueGuarda(topo);
      const temTeto =
        metodos.some((m) => TETOS.has(m.nome)) ||
        entregueAoPaginador(topo) ||
        (nome !== null && tetoPeloNome(topo, nome)) ||
        (nome !== null && tetoPelaFuncao(topo, nome));
      const primeiroArg = no.arguments[0];
      if (!temTeto && primeiroArg !== undefined) {
        const arg = semTipo(primeiroArg);
        const alcance = alcanceDoArgumento(arg, fonte, arquivo, projeto, new Set());
        achadas.push({
          arquivo,
          linha: fonte.getLineAndCharacterOfPosition(no.getStart(fonte)).line + 1,
          funcao: ts.isStringLiteralLike(arg) ? arg.text : arg.getText(fonte),
          possiveis: alcance.funcoes,
          abertas: alcance.abertas,
        });
      }
    }
    ts.forEachChild(no, visitar);
  };
  visitar(fonte);
  return achadas;
}

/** A definição vigente de uma função no schema: a nossa por cima da do upstream. */
const SCHEMAS = ["supabase/baseline-mia.sql", "supabase/baseline.sql"].map((p) => readFileSync(p, "utf8"));

interface Definicao {
  conjunto: boolean;
  /** O corpo, com os espaços juntados num só. */
  corpo: string;
}

const soUmEspaco = (s: string) => s.replace(/\s+/g, " ").trim();

function definicaoVigente(funcao: string, schemas: readonly string[] = SCHEMAS): Definicao | null {
  const cabeca = new RegExp(`create\\s+or\\s+replace\\s+function\\s+"?public"?\\."?${funcao}"?\\s*\\(`, "gi");
  for (const texto of schemas) {
    const inicios = [...texto.matchAll(cabeca)].map((m) => m.index);
    const inicio = inicios.at(-1);
    if (inicio === undefined) continue;
    const resto = texto.slice(inicio);
    const retorno = /\)\s*returns\s+(setof\b|table\b)?/i.exec(resto);
    if (retorno === null) return null;
    const depois = resto.slice(retorno.index);
    const abre = /\bas\s+(\$[A-Za-z_]*\$)/i.exec(depois);
    const delimitador = abre?.[1];
    if (abre === null || delimitador === undefined) return null;
    const corpoComeca = abre.index + abre[0].length;
    const corpoAcaba = depois.indexOf(delimitador, corpoComeca);
    return {
      conjunto: retorno[1] !== undefined,
      corpo: soUmEspaco(depois.slice(corpoComeca, corpoAcaba < 0 ? undefined : corpoAcaba)),
    };
  }
  return null;
}

const PROJETO = projetoDoRepo();

const RPCS = ARQUIVOS.flatMap(({ relativo }) => rpcsSemTeto(PROJETO.texto(relativo), relativo, PROJETO));

const chaveDaRpc = (arquivo: string, funcao: string) => `${arquivo} :: ${funcao}`;

describe("a função do banco (rpc) em worker e cron também tem teto (MIA-422)", () => {
  it("controle positivo: acha as rpc do upstream e as nossas, e lê o schema", () => {
    const vistas = new Set(RPCS.map((r) => chaveDaRpc(r.arquivo, r.funcao)));
    expect(vistas).toContain(chaveDaRpc("lib/email-marketing/motor.ts", "fn_mia_email_reivindicar"));
    expect(vistas).toContain(chaveDaRpc("lib/email-marketing/supressao.ts", "fn_mia_email_voltar_a_receber"));
    expect(vistas).toContain(chaveDaRpc(`${CRON}/report-da-plataforma/route.ts`, "fn_mia_estado_do_backup"));
    expect(vistas).toContain(chaveDaRpc("lib/routing/worker.ts", "fn_channel_routing_claim"));
    // O `"emit_event" as never` é lido pelo literal, não pelo texto do `as`.
    expect(vistas).toContain(chaveDaRpc(`${CRON}/contact-birthdays/route.ts`, "emit_event"));
    // O `nome` da poda é lido pelo tipo do parâmetro.
    const poda = RPCS.find((r) => r.arquivo === `${CRON}/data-retention/route.ts` && r.funcao === "nome" && r.possiveis.length > 0);
    expect(poda?.possiveis).toContain("fn_podar_fila_de_jobs");
    // O adaptador da poda (`async rpc(nome)` num objeto `PodaDb`) é lido pela interface.
    const adaptador = RPCS.filter((r) => r.arquivo === `${CRON}/data-retention/route.ts` && r.funcao === "nome");
    expect(adaptador).toHaveLength(2);
    for (const r of adaptador) expect(r.possiveis).toContain("fn_podar_fila_de_jobs");
    // Os envoltórios são lidos pelos chamadores: o `googleRpc` alcança o que o
    // `rpcDoServico` recebe (com o ternário), e o `rpcMicrosoft` alcança o cron.
    const google = RPCS.find((r) => r.arquivo === "lib/agenda/google/sync-store.ts" && r.funcao === "name");
    expect(google?.possiveis).toEqual(expect.arrayContaining(["fn_google_calendar", "fn_appointment_change", "fn_calendar_service_book_group", "fn_calendar_service_book"]));
    const microsoft = RPCS.find((r) => r.arquivo === "lib/agenda-mia/microsoft/calendar-executor.ts" && r.funcao === "nome");
    expect(microsoft?.possiveis).toContain("fn_mia_agenda_microsoft_a_publicar");
    const coexistencia = RPCS.find((r) => r.arquivo === "lib/channels/meta/coexistencia/gravar-lote.ts" && r.funcao === "nome");
    expect(coexistencia?.possiveis).toEqual(["emit_event", "fn_mia_coexistencia_recontar", "fn_upsert_wa_contact", "fn_upsert_wa_conversation_importada"]);
    expect(RPCS.length).toBeGreaterThan(30);
    // O schema foi lido: uma escalar, uma de conjunto, uma nossa.
    expect(definicaoVigente("emit_event")?.conjunto).toBe(false);
    expect(definicaoVigente("fn_conversation_assign")?.conjunto).toBe(true);
    expect(definicaoVigente("fn_mia_email_reivindicar")?.conjunto).toBe(true);
  });

  it("a régua, em código de mentira", () => {
    const achar = (codigo: string) => rpcsSemTeto(codigo, "x.ts").map((r) => r.funcao);

    // Sem teto: acusa, e lê o nome por baixo do `as`.
    expect(achar(`async function f(db) { await db.rpc("fn_a", { p: 1 }); }`)).toEqual(["fn_a"]);
    expect(achar(`async function f(db) { await db.rpc("fn_a" as never, {} as never); }`)).toEqual(["fn_a"]);
    expect(achar(`async function f(db) { await db.rpc("fn_a").order("id"); }`)).toEqual(["fn_a"]);
    expect(achar(`async function f(db, nome) { await db.rpc(nome); }`)).toEqual(["nome"]);
    expect(
      rpcsSemTeto(`async function f(db, nome: "fn_a" | "fn_b") { await db.rpc(nome); }`, "x.ts").map((r) => r.possiveis),
    ).toEqual([["fn_a", "fn_b"]]);
    expect(rpcsSemTeto(`async function f(db, nome: string) { await db.rpc(nome); }`, "x.ts")[0]?.possiveis).toEqual([]);

    // Nome em variável: o envoltório é lido pelos chamadores.
    const alcance = (textos: Record<string, string>, arquivo = "lib/x.ts") => {
      const r = rpcsSemTeto(textos[arquivo] ?? "", arquivo, projetoDeTextos(textos));
      return { possiveis: r[0]?.possiveis, abertas: r[0]?.abertas.length };
    };
    const envoltorio = `export async function chamar(db, nome: string) { return db.rpc(nome); }`;
    // No mesmo arquivo, com ternário.
    expect(alcance({ "lib/x.ts": `${envoltorio} chamar(db, "fn_b"); chamar(db, ok ? "fn_a" : "fn_c");` })).toEqual({
      possiveis: ["fn_a", "fn_b", "fn_c"],
      abertas: 0,
    });
    // Em outro arquivo, por `@/`, por caminho relativo e com outro nome local.
    expect(
      alcance({
        "lib/x.ts": envoltorio,
        "app/r.ts": `import { chamar } from "@/lib/x"; chamar(db, "fn_a");`,
        "lib/y/z.ts": `import { chamar as c } from "../x"; c(db, "fn_b");`,
        "lib/w.ts": `import { chamar } from "./outro"; chamar(db, "fn_nao_conta");`,
      }),
    ).toEqual({ possiveis: ["fn_a", "fn_b"], abertas: 0 });
    // Um envoltório por cima do outro.
    expect(
      alcance({
        "lib/x.ts": envoltorio,
        "lib/y.ts": `import { chamar } from "./x"; export const servico = (db, n: string) => chamar(db, n); servico(db, "fn_d");`,
      }),
    ).toEqual({ possiveis: ["fn_d"], abertas: 0 });
    // O método de objeto tipado pela interface.
    expect(
      alcance({
        "lib/x.ts": `interface D { rpc(nome: "fn_a" | "fn_b"): Promise<number>; } const d: D = { async rpc(nome) { return db.rpc(nome); } };`,
      }),
    ).toEqual({ possiveis: ["fn_a", "fn_b"], abertas: 0 });
    // O que não dá para ler fica aberto: nome montado, envoltório como valor, `* as`, reexportado.
    expect(alcance({ "lib/x.ts": `${envoltorio} chamar(db, "fn_" + tipo);` }).abertas).toBe(1);
    expect(alcance({ "lib/x.ts": `${envoltorio} const f = chamar;` }).abertas).toBe(1);
    expect(alcance({ "lib/x.ts": envoltorio, "app/r.ts": `import * as x from "@/lib/x"; x.chamar(db, "fn_a");` }).abertas).toBe(1);
    expect(alcance({ "lib/x.ts": envoltorio, "lib/i.ts": `export { chamar } from "./x";` }).abertas).toBe(1);
    expect(alcance({ "lib/x.ts": `async function f(db) { const nome = pegar(); await db.rpc(nome); }` }).abertas).toBe(1);

    // Paginada: passa.
    expect(achar(`async function f(db) { await db.rpc("fn_a").order("id").range(0, 999); }`)).toEqual([]);
    expect(achar(`async function f(db) { await db.rpc("fn_a").limit(10); }`)).toEqual([]);
    expect(achar(`async function f(db) { await db.rpc("fn_a").maybeSingle(); }`)).toEqual([]);
    expect(achar(`async function f(db) { let q = db.rpc("fn_a"); await q.range(0, 9); }`)).toEqual([]);
    expect(
      achar(`async function f(db) { await lerTodasAsPaginas((de, ate) => db.rpc("fn_a").order("id").range(de, ate), { paginasMaximas: 5 }); }`),
    ).toEqual([]);

    // Não é chamada: a assinatura e o método do adaptador.
    expect(achar(`interface D { rpc(nome: string): Promise<number>; }`)).toEqual([]);
    expect(achar(`const d = { async rpc(nome) { return 1; } };`)).toEqual([]);
  });

  it("a definição da função, em schema de mentira", () => {
    const schema = [
      `create or replace function public.fn_a(p int default 1) returns int language sql as $$ select 1 $$;`,
      `create or replace function public.fn_b(p_now timestamptz default now()) returns setof public.t language sql as $f$ select * from t limit   500 $f$;`,
      `CREATE OR REPLACE FUNCTION "public"."fn_c"("p" "uuid") RETURNS TABLE("x" int) LANGUAGE "sql" AS $$ select 1 $$;`,
      // A última definição é a que vale.
      `create or replace function public.fn_a(p int default 1) returns table (x int) language sql as $$ select 2 $$;`,
    ].join("\n");
    expect(definicaoVigente("fn_a", [schema])).toEqual({ conjunto: true, corpo: "select 2" });
    expect(definicaoVigente("fn_b", [schema])).toEqual({ conjunto: true, corpo: "select * from t limit 500" });
    expect(definicaoVigente("fn_c", [schema])?.conjunto).toBe(true);
    expect(definicaoVigente("fn_d", [schema])).toBeNull();
    // A nossa (primeiro schema) vence a do upstream.
    const nossa = `create or replace function public.fn_c() returns int language sql as $$ select 3 $$;`;
    expect(definicaoVigente("fn_c", [nossa, schema])?.conjunto).toBe(false);
  });

  it("nenhuma rpc sem teto fora da lista RPC_CONHECIDAS", () => {
    const permitidas = new Map(RPC_CONHECIDAS.map((c) => [chaveDaRpc(c.arquivo, c.funcao), c.quantas]));
    const porChave = new Map<string, RpcSemTeto[]>();
    for (const r of RPCS) {
      const k = chaveDaRpc(r.arquivo, r.funcao);
      porChave.set(k, [...(porChave.get(k) ?? []), r]);
    }
    const novas = [...porChave].flatMap(([k, chamadas]) =>
      chamadas.length > (permitidas.get(k) ?? 0) ? chamadas.map((r) => `${r.arquivo}:${r.linha} (${r.funcao})`) : [],
    );
    expect(
      novas,
      "Chamada `rpc(...)` sem `.range()`, `.limit()`, `.single()` ou `.maybeSingle()` num worker ou cron. " +
        "O PostgREST corta em 1000 linhas a função que devolve conjunto. Se ela devolve UM valor, declare " +
        "em RPC_CONHECIDAS como \"escalar\". Se devolve conjunto com teto por construção, declare como " +
        "\"uma linha\" ou \"teto natural\", com o motivo e a `prova` (o trecho da função que garante o teto). " +
        "Conjunto que cresce: pagine com ordem estável (`lerTodasAsPaginas`) e falhe fechado quando vier cortado.",
    ).toEqual([]);
  });

  it("o nome em variável chega a funções conhecidas, sem chamada que a régua não lê", () => {
    const semAlcance = RPCS.filter((r) => r.abertas.length > 0 || r.possiveis.length === 0).map(
      (r) => `${r.arquivo}:${r.linha} (${r.funcao}): ${r.abertas.length > 0 ? r.abertas.join("; ") : "nenhum chamador"}`,
    );
    expect(
      semAlcance,
      "A régua não sabe que funções esta `rpc` alcança. Passe o nome como literal (ou ternário de literais), " +
        "tipe o parâmetro com a união dos nomes (`nome: \"fn_a\" | \"fn_b\"`), ou apague o envoltório sem chamador.",
    ).toEqual([]);
  });

  it("a lista só encolhe: chamada trocada baixa o número ou sai", () => {
    const contagem = new Map<string, number>();
    for (const r of RPCS) contagem.set(chaveDaRpc(r.arquivo, r.funcao), (contagem.get(chaveDaRpc(r.arquivo, r.funcao)) ?? 0) + 1);
    const sobrando = RPC_CONHECIDAS.filter((c) => (contagem.get(chaveDaRpc(c.arquivo, c.funcao)) ?? 0) !== c.quantas).map(
      (c) => `${chaveDaRpc(c.arquivo, c.funcao)}: a lista diz ${c.quantas}, o código tem ${contagem.get(chaveDaRpc(c.arquivo, c.funcao)) ?? 0}`,
    );
    expect(sobrando, "Ajuste `quantas` (ou apague a entrada) em RPC_CONHECIDAS.").toEqual([]);
  });

  it("toda entrada tem classe e motivo, não se repete, e a de conjunto traz a prova", () => {
    const chaves = RPC_CONHECIDAS.map((c) => chaveDaRpc(c.arquivo, c.funcao));
    expect(new Set(chaves).size).toBe(chaves.length);
    for (const c of RPC_CONHECIDAS) {
      const k = chaveDaRpc(c.arquivo, c.funcao);
      expect(["escalar", "uma linha", "teto natural"], k).toContain(c.classe);
      expect(c.motivo.length, k).toBeGreaterThan(20);
      expect(c.quantas, k).toBeGreaterThan(0);
      if (c.classe === "escalar") expect(c.prova, k).toBeUndefined();
      else expect(c.prova?.length ?? 0, k).toBeGreaterThan(5);
      // `porFuncao` só para função que a chamada alcança, e com classe diferente da de cima.
      const alcancadas = new Set(RPCS.filter((r) => chaveDaRpc(r.arquivo, r.funcao) === k).flatMap((r) => r.possiveis));
      for (const [funcao, p] of Object.entries(c.porFuncao ?? {})) {
        const kf = `${k} → ${funcao}`;
        expect(alcancadas.has(funcao), `${kf}: a chamada não alcança esta função`).toBe(true);
        expect(p.classe, kf).not.toBe(c.classe);
        expect(p.motivo.length, kf).toBeGreaterThan(20);
        if (p.classe === "escalar") expect(p.prova, kf).toBeUndefined();
        else expect(p.prova?.length ?? 0, kf).toBeGreaterThan(5);
      }
    }
  });

  it("a classe bate com a definição vigente da função no schema", () => {
    const porChave = new Map(RPC_CONHECIDAS.map((c) => [chaveDaRpc(c.arquivo, c.funcao), c]));
    const erradas: string[] = [];
    for (const r of RPCS) {
      const c = porChave.get(chaveDaRpc(r.arquivo, r.funcao));
      if (c === undefined) continue; // a régua de cima já acusa
      for (const funcao of r.possiveis) {
        const { classe, prova } = c.porFuncao?.[funcao] ?? c;
        const def = definicaoVigente(funcao);
        const onde = `${r.arquivo}:${r.linha} ${funcao}`;
        if (def === null) {
          erradas.push(`${onde}: a função não está em supabase/baseline-mia.sql nem em supabase/baseline.sql`);
        } else if (classe === "escalar" && def.conjunto) {
          erradas.push(`${onde}: está como "escalar", mas a função devolve conjunto (setof ou table)`);
        } else if (classe !== "escalar" && !def.conjunto) {
          erradas.push(`${onde}: está como "${classe}", mas a função devolve um valor só: é "escalar"`);
        } else if (prova !== undefined && !def.corpo.includes(soUmEspaco(prova))) {
          erradas.push(`${onde}: a prova do teto ("${prova}") não está mais na função`);
        }
      }
    }
    expect(erradas, "A função mudou no schema: reclassifique em RPC_CONHECIDAS ou pagine a chamada.").toEqual([]);
  });
});

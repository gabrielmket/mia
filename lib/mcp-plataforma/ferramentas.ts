/**
 * As ferramentas do MCP de PLATAFORMA (item E6) — a LISTA.
 *
 * ── O desenho em uma frase ────────────────────────────────────────────────
 *
 * LER é livre; ESCREVER é nomeado. Toda ferramenta de escrita declara a chave
 * da operação que o token precisa carregar (`lib/mcp-plataforma/operacoes.ts`),
 * e o servidor recusa antes de tocar no banco.
 *
 * ── Este arquivo é o ÚNICO ponto de registro ──────────────────────────────
 *
 * As ferramentas moram em arquivos por área, em `lib/mcp-plataforma/ferramentas/`.
 * `FERRAMENTAS` é a concatenação deles, e é a única coisa que o servidor lê.
 * Área nova entra aqui: um `import` e uma linha na lista.
 *
 * ── Por que cada escrita reusa o caminho que a TELA já usa ────────────────
 *
 * Um segundo jeito de criar funil, produto ou agente divergiria do da tela no
 * primeiro conserto, e o sintoma seria um cliente implantado por ferramenta
 * nascendo diferente de um implantado por clique. Por isso as ferramentas de
 * implantação chamam `lib/implantacao/`, que chama a mesma função de domínio,
 * o mesmo schema e a mesma função do banco que a tela chama.
 *
 * ── O ATOR ────────────────────────────────────────────────────────────────
 *
 * As colunas de autoria (`created_by`) são FK para `auth.users`: um token não é
 * usuário e não cabe ali. O ator gravado é QUEM CRIOU O TOKEN — a pessoa que
 * respondeu por ele existir. A auditoria carrega o token junto, então "quem
 * fez" tem as duas metades: a pessoa responsável e a chave usada.
 */
import { FERRAMENTAS_DE_AGENTE } from "./ferramentas/agente";
// FORK MIA (.88): o assistente da MIA (docs/fork/assistente.md).
import { FERRAMENTAS_DO_ASSISTENTE } from "./ferramentas/assistente";
// FORK MIA (.91): as propostas do assistente (docs/fork/primeiros-passos.md).
import { FERRAMENTAS_DAS_PROPOSTAS_DO_ASSISTENTE } from "./ferramentas/propostas-do-assistente";
// FORK MIA (.93): o "Me mostra como" e onde os clientes travam (docs/fork/assistente.md, seção 11).
import { FERRAMENTAS_DAS_TRILHAS_DO_ASSISTENTE } from "./ferramentas/trilhas-do-assistente";
import { FERRAMENTAS_DE_AUTOMACAO_E_AGENDA } from "./ferramentas/automacoes-e-agenda";
import { FERRAMENTAS_DE_CANAIS_E_INTEGRACOES } from "./ferramentas/canais-e-integracoes";
// FORK MIA (.90): a jornada de assinatura, a cobrança (docs/fork/jornada-de-assinatura.md).
import { FERRAMENTAS_DE_COBRANCA } from "./ferramentas/cobranca";
// FORK MIA (.98): cupons, parceiros e repasses (docs/fork/cupons-e-parceiros.md).
import { FERRAMENTAS_DE_CUPONS_E_PARCEIROS } from "./ferramentas/cupons-e-parceiros";
// FORK MIA (.101): o raio-X do atendimento (docs/fork/raio-x-do-atendimento.md).
import { FERRAMENTAS_DO_RAIO_X } from "./ferramentas/raio-x";
import { FERRAMENTAS_DE_INCIDENTES } from "./ferramentas/incidentes";
// FORK MIA (.108): a trava de robô (docs/fork/trava-de-robo.md).
import { FERRAMENTAS_DA_TRAVA_DE_ROBO } from "./ferramentas/trava-de-robo";
import { FERRAMENTAS_DA_COEXISTENCIA } from "./ferramentas/coexistencia";
import { FERRAMENTAS_DO_PRODUTO_NO_NEGOCIO } from "./ferramentas/produto-no-negocio";
// FORK MIA (MIA-44): o consumo de IA por mês e por agente (docs/fork/consumo-de-ia.md).
import { FERRAMENTAS_DE_CONSUMO_DE_IA } from "./ferramentas/consumo-de-ia";
import { FERRAMENTAS_DO_CHECKLIST } from "./ferramentas/checklist";
// FORK MIA (upstream 1.117, MIA-67): a contagem dos negócios e as conexões OAuth do MCP da empresa.
import { FERRAMENTAS_DAS_CONEXOES_DO_MCP } from "./ferramentas/conexoes-do-mcp";
import { FERRAMENTAS_DA_CONTAGEM_DE_NEGOCIOS } from "./ferramentas/contagem-de-negocios";
// FORK MIA (upstream 1.118, MIA-79): o módulo opcional por empresa e a tela inicial.
import { FERRAMENTAS_DA_FAIXA_1118 } from "./ferramentas/novidades-1118";
// FORK MIA (MIA-99): o preço que a Meta cobra por mensagem, com vigência.
import { FERRAMENTAS_DE_PRECOS_DA_META } from "./ferramentas/precos-da-meta";
// FORK MIA (MIA-103): a Análise do funil e as conversas do mês de um cliente, só leitura.
import { FERRAMENTAS_DA_ANALISE_E_DAS_CONVERSAS } from "./ferramentas/analise-e-conversas";
import { FERRAMENTAS_DE_CONHECIMENTO_E_FOLLOWUP } from "./ferramentas/conhecimento-e-followup";
import { FERRAMENTAS_DE_CONVERSOES } from "./ferramentas/conversoes";
import { FERRAMENTAS_DE_DEMONSTRACAO } from "./ferramentas/demonstracao";
import { FERRAMENTAS_DE_EMAIL_MARKETING } from "./ferramentas/email-marketing";
import { FERRAMENTAS_DE_EMPRESA } from "./ferramentas/empresa";
import { FERRAMENTAS_DE_EQUIPE_E_MENSAGENS } from "./ferramentas/equipe-e-mensagens";
import { FERRAMENTAS_DE_ETIQUETAS_E_MEMORIA } from "./ferramentas/etiquetas-e-memoria";
import { FERRAMENTAS_DE_FUNIL } from "./ferramentas/funil";
import { FERRAMENTAS_DE_LEITURA } from "./ferramentas/leituras";
import { FERRAMENTAS_DE_OBRIGACOES } from "./ferramentas/obrigacoes";
import { FERRAMENTAS_DE_PAINEIS } from "./ferramentas/paineis";
import { FERRAMENTAS_DA_PLATAFORMA } from "./ferramentas/plataforma";
import { FERRAMENTAS_DE_PRODUTOS } from "./ferramentas/produtos";
// FORK MIA (MIA-536): o catálogo de serviços (módulo `catalogo_servicos`, upstream #3372).
import { FERRAMENTAS_DE_SERVICOS } from "./ferramentas/servicos";
import { FERRAMENTAS_DE_RELATORIOS } from "./ferramentas/relatorios";
import { FERRAMENTAS_DE_ROTEADOR } from "./ferramentas/roteador";
// As ferramentas de importação (docs/fork/mcp-de-migracao.md).
import { FERRAMENTAS_DE_IMPORTACAO } from "./importacao";
// FORK MIA (MIA-218): a IA de cada empresa: segue a plataforma ou tem escolha própria, o par e a chave; só lê (docs/fork/ia-da-plataforma.md).
import { FERRAMENTAS_DA_IA_DAS_EMPRESAS } from "./ferramentas/ia-das-empresas";
// FORK MIA (MIA-309): o teto de IA de uma empresa (`ai_budgets`).
import { FERRAMENTAS_DO_TETO_DE_IA } from "./ferramentas/teto-de-ia";
// FORK MIA (MIA-469): os avisos da equipe do cliente, o de caso e o de agendamento (docs/fork/mcp-de-implantacao.md).
import { FERRAMENTAS_DOS_AVISOS_DA_EQUIPE } from "./ferramentas/avisos-da-equipe";
// FORK MIA (MIA-539): o catálogo financeiro (contas, formas de pagamento, plano de contas).
import { FERRAMENTAS_DO_FINANCEIRO } from "./ferramentas/financeiro";
// FORK MIA (MIA-539): ver e ajustar um modelo de proposta, ao lado da importação dele.
import { FERRAMENTAS_DE_MODELO_DE_PROPOSTA } from "./importacao/modelos-de-proposta";
// FORK MIA (MIA-547): as campanhas de WhatsApp em rascunho, os textos salvos, a prévia e a lista de exclusão.
import { FERRAMENTAS_DE_CAMPANHAS } from "./ferramentas/campanhas";
// FORK MIA (MIA-552): o Broadcast pelo número oficial, em rascunho.
import { FERRAMENTAS_DE_BROADCASTS } from "./ferramentas/broadcasts";
// FORK MIA (MIA-602, dívida 25): o teto de respostas, o estilo e a voz da empresa, o teste do agente e a skill da plataforma.
import { FERRAMENTAS_DA_CONFIGURACAO_DA_IA } from "./ferramentas/configuracao-da-ia";
// FORK MIA (MIA-605, dívida 25): ajustar a equipe depois do convite, ligar as Propostas e as opções do catálogo.
import { FERRAMENTAS_DA_CONFIGURACAO_DA_EMPRESA } from "./ferramentas/configuracao-da-empresa";
// FORK MIA (MIA-424): a tabela de valores de negociação do upstream (9386).
import { FERRAMENTAS_DA_TABELA_DE_VALORES } from "./ferramentas/tabela-de-valores";
import type { FerramentaDePlataforma } from "./tipos";

export type { ContextoDaFerramenta, FerramentaDePlataforma } from "./tipos";

export const FERRAMENTAS: readonly FerramentaDePlataforma[] = [
  // a instalação: clientes, módulos, preço, crédito, saúde
  ...FERRAMENTAS_DA_PLATAFORMA,
  // a implantação de um cliente, na ordem do roteiro (docs/fork/mcp-de-implantacao.md)
  ...FERRAMENTAS_DO_CHECKLIST,
  ...FERRAMENTAS_DE_LEITURA,
  ...FERRAMENTAS_DE_EMPRESA,
  ...FERRAMENTAS_DE_FUNIL,
  ...FERRAMENTAS_DE_PRODUTOS,
  ...FERRAMENTAS_DE_SERVICOS,
  ...FERRAMENTAS_DE_ETIQUETAS_E_MEMORIA,
  ...FERRAMENTAS_DE_CONHECIMENTO_E_FOLLOWUP,
  ...FERRAMENTAS_DE_AGENTE,
  // FORK MIA (MIA-602): como a IA responde na empresa inteira, o Testar do agente e instalar skill da plataforma
  ...FERRAMENTAS_DA_CONFIGURACAO_DA_IA,
  // FORK MIA (MIA-605): a equipe depois do convite, as Propostas e as opções do catálogo
  ...FERRAMENTAS_DA_CONFIGURACAO_DA_EMPRESA,
  // o roteador de intenção entre dois agentes do mesmo número (upstream 1.73: destino de funil por intenção)
  ...FERRAMENTAS_DE_ROTEADOR,
  ...FERRAMENTAS_DE_AUTOMACAO_E_AGENDA,
  // os ajustes da conexão, a fonte de formulário e o banco externo (upstream 1.74 a 1.80)
  ...FERRAMENTAS_DE_CANAIS_E_INTEGRACOES,
  ...FERRAMENTAS_DE_CONVERSOES,
  ...FERRAMENTAS_DE_EQUIPE_E_MENSAGENS,
  // documentos e obrigações com vencimento: catálogo, itens e leitura (docs/fork/obrigacoes.md)
  ...FERRAMENTAS_DE_OBRIGACOES,
  // FORK MIA (MIA-539): o catálogo financeiro de um cliente, garantir e ver
  ...FERRAMENTAS_DO_FINANCEIRO,
  // os painéis prontos e o link para o dono do negócio (item 8, migrations 9030 e 9031)
  ...FERRAMENTAS_DE_PAINEIS,
  // o montador de relatórios: os relatórios e o painel do segmento (item 9, migrations 9040 a 9042)
  ...FERRAMENTAS_DE_RELATORIOS,
  // a migração de outro CRM: empresas, contatos, negócios e materiais (docs/fork/mcp-de-migracao.md)
  ...FERRAMENTAS_DE_IMPORTACAO,
  // FORK MIA (MIA-539): ver e ajustar o modelo de proposta (a importação dele está na lista acima)
  ...FERRAMENTAS_DE_MODELO_DE_PROPOSTA,
  // as empresas de demonstração por segmento (docs/fork/cliente-modelo.md)
  ...FERRAMENTAS_DE_DEMONSTRACAO,
  ...FERRAMENTAS_DO_ASSISTENTE,
  // FORK MIA (.91): ver e decidir as propostas do assistente de uma empresa
  ...FERRAMENTAS_DAS_PROPOSTAS_DO_ASSISTENTE,
  // FORK MIA (.93): as trilhas do "Me mostra como", onde os clientes travam e a lista de melhorias do produto
  ...FERRAMENTAS_DAS_TRILHAS_DO_ASSISTENTE,
  // FORK MIA (.89): o disparo de e-mail marketing, do domínio ao rascunho; o MCP nunca dispara (docs/fork/email-marketing.md)
  ...FERRAMENTAS_DE_EMAIL_MARKETING,
  // FORK MIA (MIA-547): as campanhas de WhatsApp em RASCUNHO, os textos salvos, a prévia do público e a lista de exclusão; o MCP nunca dispara (docs/fork/mcp-de-implantacao.md)
  ...FERRAMENTAS_DE_CAMPANHAS,
  // FORK MIA (MIA-552): o Broadcast pelo número oficial em RASCUNHO; o MCP nunca dispara nem cobra (docs/fork/mcp-de-implantacao.md)
  ...FERRAMENTAS_DE_BROADCASTS,
  // FORK MIA (.90): a cobrança da jornada de assinatura: planos, assinaturas, link, prazo, isenção e os pedidos de cadastro (docs/fork/jornada-de-assinatura.md)
  ...FERRAMENTAS_DE_COBRANCA,
  // FORK MIA (.98): os cupons, os parceiros e os repasses do mês; o MCP nunca manda dinheiro (docs/fork/cupons-e-parceiros.md)
  ...FERRAMENTAS_DE_CUPONS_E_PARCEIROS,
  // FORK MIA (.101): o raio-X do atendimento: criar, ver, publicar para o dono e encerrar (docs/fork/raio-x-do-atendimento.md)
  ...FERRAMENTAS_DO_RAIO_X,
  // FORK MIA (MIA-546): dar baixa num incidente de Admin › Incidentes (a leitura está em plataforma_ver_saude)
  ...FERRAMENTAS_DE_INCIDENTES,
  // FORK MIA (.108): a trava de robô: ver os registros, configurar e desfazer (docs/fork/trava-de-robo.md)
  ...FERRAMENTAS_DA_TRAVA_DE_ROBO,
  // FORK MIA (.109): o produto no negócio: a palavra e as duas opções de um funil, e a palavra do segmento na implantação (docs/fork/produto-no-negocio.md)
  ...FERRAMENTAS_DO_PRODUTO_NO_NEGOCIO,
  // FORK MIA (MIA-44): o consumo de IA de um cliente num mês, por agente, "Sistema" e finalidade; MIA-136: e o ranking das empresas da plataforma; só leem (docs/fork/consumo-de-ia.md)
  ...FERRAMENTAS_DE_CONSUMO_DE_IA,
  // FORK MIA (upstream 1.117, MIA-67): contar os negócios pela porta do `crm_count_leads`, e ver e revogar as conexões OAuth ao MCP da empresa (docs/fork/mcp-de-implantacao.md)
  ...FERRAMENTAS_DA_CONTAGEM_DE_NEGOCIOS,
  ...FERRAMENTAS_DAS_CONEXOES_DO_MCP,
  // FORK MIA (upstream 1.118, MIA-79): o módulo opcional por empresa (9416) e a tela inicial da empresa e da pessoa (#4864) (docs/fork/mcp-de-implantacao.md)
  ...FERRAMENTAS_DA_FAIXA_1118,
  // FORK MIA (S3 da coexistência): ver e ligar a chave da empresa, ver a sincronização do app (docs/fork/coexistencia.md)
  ...FERRAMENTAS_DA_COEXISTENCIA,
  // FORK MIA (MIA-99): ver e mudar o preço que a Meta cobra por mensagem; o preço novo vale a partir de agora e o mês fechado não muda (docs/fork/consumo-de-ia.md)
  ...FERRAMENTAS_DE_PRECOS_DA_META,
  // FORK MIA (MIA-103): a Análise do funil (lib/metrics/funil.ts) e as conversas do mês por quem respondeu (fn_mia_relatorio, fonte "conversas"); só leem (docs/fork/mcp-de-implantacao.md)
  ...FERRAMENTAS_DA_ANALISE_E_DAS_CONVERSAS,
  // FORK MIA (MIA-218): a IA de cada empresa e quantas estão sem chave; sem ferramenta de troca, que é ato de pessoa com MFA (docs/fork/ia-da-plataforma.md)
  ...FERRAMENTAS_DA_IA_DAS_EMPRESAS,
  // FORK MIA (MIA-309): o teto de IA de uma empresa, com a regra do PATCH de /api/v1/ai/budget; só no token do Gabriel (docs/fork/mcp-de-implantacao.md)
  ...FERRAMENTAS_DO_TETO_DE_IA,
  // FORK MIA (MIA-469): o aviso de caso (destino, WhatsApp da equipe, "Não enviar aviso de caso") e o aviso de agendamento (resumo das 7h só com agenda), pelas cópias do fork das portas do upstream (9180)
  ...FERRAMENTAS_DOS_AVISOS_DA_EQUIPE,
  // FORK MIA (MIA-424): a tabela de valores de negociação (9386): ver, criar pelo nome e importar as linhas com a prévia, pela porta do upstream (docs/fork/mcp-de-implantacao.md)
  ...FERRAMENTAS_DA_TABELA_DE_VALORES,
];

export const FERRAMENTA_POR_NOME = new Map(FERRAMENTAS.map((f) => [f.name, f]));

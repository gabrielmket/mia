/**
 * FORK MIA (MIA-602, dívida 25) · O "TESTAR" DO AGENTE PELO MCP DE PLATAFORMA.
 *
 * Antes de publicar (passo 15 do roteiro), quem implanta simula a mensagem de um
 * cliente contra o RASCUNHO e lê o que a IA responderia. A execução é a MESMA da
 * tela e do MCP do CRM (`crm_test_ai_agent_version`): `testarVersaoDoAgente`
 * (`lib/ai/agents/teste-da-versao.ts`), que abre a linha de `ai_agent_runs` com
 * `is_dry_run = true`, roda o motor do turno em modo prévia (não chama o
 * provedor do canal, não cria mensagem, não toca contato nem conversa) e audita
 * `ai_agent.tested`. Não é espelho: é a mesma função, então não há impressão de
 * rota a vigiar.
 *
 * O que fica aqui é só achar o agente e a versão pelo jeito da implantação (nome
 * ou id; "rascunho", "publicada" ou o número) e conferir o pedido com os limites
 * da rota antes de gastar IA: o histórico até 30 mensagens e 20.000 caracteres
 * (`LIMITE_DO_HISTORICO_EM_*`, #4424), e o resto pelo `testRunSchema`.
 *
 * Gasta IA, como o botão da tela. Repetir roda outro teste (não há reexecução
 * "segura": cada chamada é uma prévia nova).
 */
import {
  LIMITE_DO_HISTORICO_EM_CARACTERES,
  LIMITE_DO_HISTORICO_EM_MENSAGENS,
  testRunSchema,
} from "@/lib/ai/agents/validation";
import { Recusa } from "@/lib/mcp-plataforma/recusa";

import { acharPorNomeOuId, type Implantacao } from "./base";
import { lerAgentes, lerVersoes } from "./agente";

/** Carregado só na chamada: o motor do turno é pesado e o resto do MCP não precisa dele. */
const carregarTeste = () => import("@/lib/ai/agents/teste-da-versao");

/** O estado de uma versão nas palavras da tela: no ar, rascunho ou anterior. */
function estadoDa(v: { id: string; status: string }, publicada: string | null): string {
  if (v.id === publicada) return "publicada";
  return v.status === "draft" ? "rascunho" : "anterior";
}

export interface PedidoDeTeste {
  agente: string;
  /** "rascunho" (o padrão), "publicada" ou o número da versão. */
  versao?: "rascunho" | "publicada" | number;
  mensagem: string;
  historico?: Array<{ direcao: "cliente" | "agente"; texto: string }>;
  etiquetas?: string[];
}

export async function testarAgente(c: Implantacao, pedido: PedidoDeTeste) {
  const agente = acharPorNomeOuId(
    (await lerAgentes(c.admin, c.orgId)).filter((a) => !a.archived_at),
    pedido.agente,
    (a) => a.name,
    { singular: "o agente", comoListar: "Crie o agente com plataforma_garantir_agente, ou veja os que existem em plataforma_ver_agentes." },
  );
  const versoes = await lerVersoes(c.admin, c.orgId, agente.id);
  const qual = pedido.versao ?? "rascunho";
  const alvo =
    qual === "rascunho"
      ? versoes.find((v) => v.status === "draft")
      : qual === "publicada"
        ? versoes.find((v) => v.id === agente.published_version_id)
        : versoes.find((v) => v.version_number === qual);
  if (!alvo) {
    const numeros = [...versoes]
      .sort((a, b) => a.version_number - b.version_number)
      .map((v) => `${v.version_number} (${estadoDa(v, agente.published_version_id)})`)
      .join(", ");
    throw new Recusa(
      qual === "rascunho"
        ? `«${agente.name}» não tem rascunho. Grave um com plataforma_garantir_agente, ou teste \`versao: "publicada"\`.`
        : qual === "publicada"
          ? `«${agente.name}» ainda não tem versão publicada. Teste o rascunho (\`versao: "rascunho"\`).`
          : `«${agente.name}» não tem a versão ${qual}. ${numeros ? `As que existem: ${numeros}.` : "Ele ainda não tem versão."}`,
    );
  }

  // Os limites do histórico ANTES de gastar IA, com a frase da rota.
  const historico = (pedido.historico ?? []).map((m) => ({
    direction: m.direcao === "cliente" ? ("inbound" as const) : ("outbound" as const),
    body: m.texto,
  }));
  const caracteres = historico.reduce((total, m) => total + m.body.trim().length, 0);
  if (historico.length > LIMITE_DO_HISTORICO_EM_MENSAGENS || caracteres > LIMITE_DO_HISTORICO_EM_CARACTERES) {
    throw new Recusa(
      `O histórico da conversa passou do limite: até ${LIMITE_DO_HISTORICO_EM_MENSAGENS} mensagens e ` +
        `${LIMITE_DO_HISTORICO_EM_CARACTERES.toLocaleString("pt-BR")} caracteres. Mande só as últimas mensagens.`,
    );
  }
  const corpo = testRunSchema.safeParse({
    sample_message: pedido.mensagem,
    ...(historico.length > 0 ? { history: historico } : {}),
    ...(pedido.etiquetas && pedido.etiquetas.length > 0 ? { sample_tags: pedido.etiquetas } : {}),
  });
  if (!corpo.success) {
    throw new Recusa(`Pedido inválido: ${corpo.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}.`);
  }

  const r = await (await carregarTeste()).testarVersaoDoAgente(c.admin, {
    orgId: c.orgId,
    agentId: agente.id,
    versionId: alvo.id,
    pedido: corpo.data,
    // O token de plataforma não é linha de `api_tokens`: a autoria é de quem o criou.
    ator: { userId: c.autorUserId, apiTokenId: null, requestId: c.requestId },
  });
  if (!r.ok) throw new Recusa(`O teste não rodou (${r.codigo}): ${r.mensagem}`);

  const d = r.data as {
    status?: string;
    final_text?: string;
    tool_calls?: unknown;
    ferramentas?: unknown;
    guardrails?: unknown;
    latency_ms?: number;
    run_id?: string;
  };
  return {
    agente: { id: agente.id, nome: agente.name },
    versao: { numero: alvo.version_number, estado: estadoDa(alvo, agente.published_version_id) },
    estado: d.status ?? null,
    resposta: d.final_text ?? "",
    ferramentas_chamadas: d.ferramentas ?? [],
    acoes_propostas: d.tool_calls ?? [],
    avaliacao_da_resposta: d.guardrails ?? null,
    duracao_ms: d.latency_ms ?? null,
    teste_id: d.run_id ?? null,
    aviso: "Só simulação: nada foi enviado a ninguém. O teste gastou IA, como o botão Testar da tela.",
  };
}

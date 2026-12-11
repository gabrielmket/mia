/**
 * FORK MIA — GARANTIR um material de conhecimento que entra por TEXTO:
 * perguntas e respostas (FAQ) ou um documento colado.
 *
 * ── O caminho da tela que isto reusa ──────────────────────────────────────
 *
 *   material novo      `criarMaterial` (`lib/ai/rag/criar-material.ts`), a
 *                      mesma função de `POST /api/v1/ai/knowledge/sources`:
 *                      grava a fonte, os itens (ou o texto como arquivo no
 *                      bucket) e emite o evento que dispara a indexação
 *   trocar o FAQ       apagar e regravar os itens da fonte e emitir o mesmo
 *                      evento, como `PATCH /api/v1/ai/knowledge/sources/[id]`
 *
 * ── O que fica na tela ────────────────────────────────────────────────────
 *
 * Arquivo (PDF, planilha, áudio) entra por upload, e upload de binário não cabe
 * numa chamada de ferramenta. Site e arquivo ficam em IA › Conhecimento.
 *
 * ── Repetir sem duplicar ──────────────────────────────────────────────────
 *
 * A chave é o NOME do material (único entre os ativos da organização).
 *  - FAQ: os itens são comparados com os gravados; iguais, nada acontece;
 *    diferentes, os itens são trocados NO MESMO material (o id não muda, e os
 *    agentes que o consultam continuam consultando).
 *  - Documento: o texto é guardado como arquivo. A ferramenta guarda a
 *    impressão digital do texto no próprio material; texto igual responde "já
 *    estava". Texto diferente REGRAVA o mesmo arquivo e pede a reindexação,
 *    como `PUT /api/v1/ai/knowledge/sources/[id]/texto` (upstream #4596): o id
 *    não muda e os agentes continuam consultando. Só vale para o documento que
 *    nasceu de texto colado (pela tela ou por aqui); arquivo enviado (PDF,
 *    planilha) é recusado, porque regravar Markdown por cima trocaria o
 *    arquivo da pessoa por outra coisa.
 *
 * ── Reindexar ─────────────────────────────────────────────────────────────
 *
 * `reindexarConhecimento` é o "Preparar de novo" de UM material
 * (`POST /api/v1/ai/knowledge/sources/[id]/reindex`) e o "Preparar tudo"
 * (`POST /api/v1/ai/knowledge/reindex-all`, pela mesma
 * `enfileirarTodosOsMateriais`). Nenhuma das duas rotas tem teto nem trava: o
 * que segura o gasto é o indexador, que pula o material cujo conteúdo e modelo
 * não mudaram (`content_hash`). Repetir o pedido só põe na fila de novo.
 */
import { createHash } from "node:crypto";

import { temChaveDeEmbedding } from "@/lib/ai/embeddings/chave";
import { caminhoDaOrganizacao } from "@/lib/ai/knowledge/caminho-do-arquivo";
import { enfileirarTodosOsMateriais } from "@/lib/ai/knowledge/reprepara-tudo";
import { criarMaterial, type ItemDeFaq } from "@/lib/ai/rag/criar-material";
import { BUCKET_DE_CONHECIMENTO } from "@/lib/ai/rag/ingest/documento";
import { canonizarTipoDeFonte, veioDeTextoColado } from "@/lib/ai/rag/tipos-de-fonte";
import { audit } from "@/lib/audit";
import { Recusa } from "@/lib/mcp-plataforma/recusa";

import { chaveDoNome, mesmoConteudo, type Desfecho, type Implantacao } from "./base";

/** Quantos pares de pergunta e resposta um material aceita numa chamada. */
export const TETO_DE_PERGUNTAS = 200;
/** Tamanho máximo do texto de um documento colado, em caracteres. */
export const TETO_DO_DOCUMENTO = 200_000;

export interface PedidoDeConhecimento {
  nome: string;
  tipo: "faq" | "documento";
  perguntas?: Array<{ pergunta: string; resposta: string; etiquetas?: string[] }>;
  texto?: string;
}

export interface ConhecimentoGarantido {
  material: { id: string; nome: string; tipo: string; desfecho: Desfecho };
  itens: number;
  /** A indexação vai acontecer? Falso = a plataforma está sem chave para indexar. */
  indexacao_habilitada: boolean;
  avisos: string[];
}

function digital(texto: string): string {
  return createHash("sha256").update(texto.trim()).digest("hex");
}

interface MaterialGravado {
  id: string;
  name: string;
  source_type: string;
  agent_id: string | null;
  status: string | null;
  is_active: boolean;
  source_metadata: Record<string, unknown> | null;
}

/** O evento que o indexador escuta: relê o material (o arquivo, ou os pares do FAQ). */
async function pedirIndexacao(
  c: Implantacao,
  m: Pick<MaterialGravado, "id" | "agent_id" | "source_type">,
  motivo?: string,
): Promise<boolean> {
  const { error } = await c.admin.rpc("emit_event", {
    p_event_type: "knowledge_source.updated",
    p_entity_kind: "ai_knowledge_source",
    p_entity_id: m.id,
    p_payload: {
      knowledge_source_id: m.id,
      agent_id: m.agent_id,
      source_type: m.source_type,
      ...(motivo ? { triggered_by: motivo } : {}),
    },
    p_organization_id: c.orgId,
  });
  return !error;
}

/**
 * Regrava o texto de um documento colado, no MESMO arquivo, como
 * `PUT /api/v1/ai/knowledge/sources/[id]/texto`. As recusas são as da rota:
 * só documento de texto colado, só o arquivo da pasta desta organização, nunca
 * material arquivado. A diferença é a impressão digital do texto, gravada no
 * material para a próxima chamada igual responder `ja_estava`.
 */
async function trocarTextoDoDocumento(
  c: Implantacao,
  existente: MaterialGravado,
  texto: string,
  avisos: string[],
): Promise<ConhecimentoGarantido> {
  const caminho = existente.source_metadata?.blob_path;
  if (!veioDeTextoColado(existente.source_type, existente.source_metadata) || !caminhoDaOrganizacao(caminho, c.orgId)) {
    throw new Recusa(
      `O documento «${existente.name}» veio de um ARQUIVO enviado (PDF, planilha, áudio), e o texto de um arquivo não é trocado por aqui: ` +
        "regravar texto por cima trocaria o arquivo da pessoa por outra coisa. Envie o arquivo novo pela tela (IA › Conhecimento), " +
        `ou grave o texto com outro nome (ex.: «${existente.name} (texto)») e troque o nome em \`materiais\` do agente.`,
    );
  }
  if (existente.status === "archived") {
    throw new Recusa(
      `O documento «${existente.name}» está arquivado: o agente não o consulta e a troca do texto não seria indexada. ` +
        "Grave o texto com outro nome, ou desarquive o material pela tela (IA › Conhecimento) e chame de novo.",
    );
  }

  const { error: upErr } = await c.admin.storage
    .from(BUCKET_DE_CONHECIMENTO)
    .upload(caminho, Buffer.from(texto, "utf8"), { contentType: "text/markdown", upsert: true });
  if (upErr) throw new Error(`não consegui guardar o texto novo do documento (nada mudou): ${upErr.message}`);

  // A impressão digital, para a reexecução igual não regravar. Mescla: o resto
  // do `source_metadata` (o caminho, a origem) é o que o indexador lê.
  const { error: metaErr } = await c.admin
    .from("ai_knowledge_sources")
    .update({ source_metadata: { ...(existente.source_metadata ?? {}), conteudo_sha256: digital(texto) } })
    .eq("id", existente.id)
    .eq("organization_id", c.orgId);
  if (metaErr) {
    avisos.push("O texto foi trocado, mas a impressão dele não foi guardada: a próxima chamada com o mesmo texto regrava em vez de responder `ja_estava`.");
  }

  if (!(await pedirIndexacao(c, existente))) {
    avisos.push("O texto foi trocado, mas o pedido de reindexação falhou. Chame plataforma_reindexar_conhecimento com este material.");
  }

  // A mesma ação da rota. Só o nome do campo, nunca o texto: a trilha é
  // append-only e a cascata da LGPD não a alcança.
  void audit({
    action: "ai.knowledge_source_updated",
    actorUserId: c.autorUserId,
    organizationId: c.orgId,
    resourceType: "ai_knowledge_source",
    resourceId: existente.id,
    requestId: c.requestId,
    metadata: { source_type: existente.source_type, campos: ["texto"] },
  });

  return {
    material: { id: existente.id, nome: existente.name, tipo: "documento", desfecho: "atualizou" },
    itens: 0,
    indexacao_habilitada: true,
    avisos,
  };
}

export async function garantirConhecimento(c: Implantacao, pedido: PedidoDeConhecimento): Promise<ConhecimentoGarantido> {
  const nome = pedido.nome.trim();
  const avisos: string[] = [];

  if (pedido.tipo === "faq") {
    if (!pedido.perguntas || pedido.perguntas.length === 0) {
      throw new Recusa(
        'Um material de FAQ precisa de `perguntas`: uma lista de { "pergunta": "...", "resposta": "..." }.',
      );
    }
    if (pedido.texto !== undefined) {
      throw new Recusa("`texto` é do material de tipo documento. Para FAQ, use `perguntas`.");
    }
  } else {
    if (!pedido.texto || pedido.texto.trim() === "") {
      throw new Recusa("Um material de documento precisa de `texto`: o conteúdo corrido (pode ser Markdown).");
    }
    if (pedido.perguntas !== undefined) {
      throw new Recusa("`perguntas` é do material de tipo faq. Para documento, use `texto`.");
    }
  }

  const { data, error } = await c.admin
    .from("ai_knowledge_sources")
    .select("id, name, source_type, agent_id, status, is_active, source_metadata")
    .eq("organization_id", c.orgId)
    .eq("is_active", true);
  if (error) throw new Error(`não consegui ler os materiais: ${error.message}`);
  const ativos = (data ?? []) as MaterialGravado[];
  const existente = ativos.find((m) => chaveDoNome(m.name) === chaveDoNome(nome));

  const itens: ItemDeFaq[] = (pedido.perguntas ?? []).map((p) => ({
    question: p.pergunta.trim(),
    answer: p.resposta.trim(),
    tags: p.etiquetas ?? [],
    locale: "pt-BR",
  }));

  // ── material novo ─────────────────────────────────────────────────────────
  if (!existente) {
    const criado = await criarMaterial(
      { admin: c.admin, leitura: c.admin, organizationId: c.orgId },
      pedido.tipo === "faq"
        ? { source_type: "faq", name: nome, items: itens, source_metadata: { origem_da_gravacao: "mcp_plataforma" } }
        : {
            source_type: "documento",
            name: nome,
            markdown_blob: pedido.texto,
            source_metadata: { origem_da_gravacao: "mcp_plataforma", conteudo_sha256: digital(pedido.texto ?? "") },
          },
    );
    if (!criado.ok) {
      if (criado.status >= 500) throw new Error(criado.message);
      throw new Recusa(criado.message);
    }
    if (!criado.indexacao_habilitada) {
      avisos.push(
        "O material foi gravado, mas a instalação está sem chave para INDEXAR: o agente não vai achá-lo na busca até a plataforma configurar a chave (IA › Conhecimento mostra a situação).",
      );
    }
    return {
      material: { id: criado.id, nome, tipo: pedido.tipo, desfecho: "criou" },
      itens: criado.items_count,
      indexacao_habilitada: criado.indexacao_habilitada,
      avisos,
    };
  }

  // ── material que já existe ────────────────────────────────────────────────
  const tipoAtual = canonizarTipoDeFonte(existente.source_type);
  if (tipoAtual !== pedido.tipo) {
    throw new Recusa(
      `Já existe um material chamado «${existente.name}» do tipo ${tipoAtual ?? existente.source_type}, e o pedido é do tipo ${pedido.tipo}. ` +
        "O tipo de um material não muda: use outro nome.",
    );
  }

  if (pedido.tipo === "documento") {
    const gravada = existente.source_metadata?.conteudo_sha256;
    if (gravada === digital(pedido.texto ?? "")) {
      return {
        material: { id: existente.id, nome: existente.name, tipo: "documento", desfecho: "ja_estava" },
        itens: 0,
        indexacao_habilitada: true,
        avisos,
      };
    }
    return trocarTextoDoDocumento(c, existente, pedido.texto ?? "", avisos);
  }

  const { data: gravados, error: itensErr } = await c.admin
    .from("ai_faq_items")
    .select("question, answer, tags, locale, position")
    .eq("organization_id", c.orgId)
    .eq("knowledge_source_id", existente.id)
    .order("position", { ascending: true });
  if (itensErr) throw new Error(`não consegui ler as perguntas do material: ${itensErr.message}`);
  const atuais = ((gravados ?? []) as Array<ItemDeFaq & { position: number }>).map((g) => ({
    question: g.question,
    answer: g.answer,
    tags: g.tags ?? [],
    locale: g.locale,
  }));

  if (mesmoConteudo(atuais, itens)) {
    return {
      material: { id: existente.id, nome: existente.name, tipo: "faq", desfecho: "ja_estava" },
      itens: atuais.length,
      indexacao_habilitada: true,
      avisos,
    };
  }

  // Troca os itens, como o PATCH da tela: apaga os antigos, grava os novos e
  // emite o evento que dispara a reindexação.
  const { error: delErr } = await c.admin
    .from("ai_faq_items")
    .delete()
    .eq("knowledge_source_id", existente.id)
    .eq("organization_id", c.orgId);
  if (delErr) throw new Error(`não consegui remover as perguntas antigas: ${delErr.message}`);

  const { error: insErr } = await c.admin.from("ai_faq_items").insert(
    itens.map((item, idx) => ({
      organization_id: c.orgId,
      knowledge_source_id: existente.id,
      question: item.question,
      answer: item.answer,
      tags: item.tags,
      locale: item.locale,
      position: idx,
    })),
  );
  if (insErr) {
    throw new Error(
      `as perguntas antigas saíram e as novas não entraram (${insErr.message}). Chame de novo com a mesma lista para regravar.`,
    );
  }

  if (!(await pedirIndexacao(c, { id: existente.id, agent_id: null, source_type: existente.source_type }))) {
    avisos.push("As perguntas foram gravadas, mas o pedido de reindexação falhou. Chame plataforma_reindexar_conhecimento com este material.");
  }

  return {
    material: { id: existente.id, nome: existente.name, tipo: "faq", desfecho: "atualizou" },
    itens: itens.length,
    indexacao_habilitada: true,
    avisos,
  };
}

// ── Reindexar ───────────────────────────────────────────────────────────────

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Quantos nomes a recusa de "material não encontrado" lista. */
const NOMES_NA_RECUSA = 15;

export interface PedidoDeReindexacao {
  /** Nome (sem diferença de maiúscula e acento) ou id de UM material. */
  material?: string;
  /** `true` põe TODOS os materiais não arquivados na fila. */
  todos?: boolean;
}

export interface ReindexacaoPedida {
  pedido: "material" | "todos";
  material?: { id: string; nome: string; tipo: string | null };
  /** Quantos materiais entraram na fila do indexador. */
  na_fila: number;
  /** Só em `todos`: quantos materiais havia, os que ainda não estavam prontos (vão primeiro) e os já prontos. */
  total?: number;
  ainda_nao_prontos?: number;
  ja_prontos?: number;
  /** A indexação vai acontecer? Falso = a empresa está sem chave para indexar. */
  indexacao_habilitada: boolean;
  avisos: string[];
}

export async function reindexarConhecimento(c: Implantacao, pedido: PedidoDeReindexacao): Promise<ReindexacaoPedida> {
  const material = pedido.material?.trim();
  if (material && pedido.todos) {
    throw new Recusa("Use `material` (um só) OU `todos: true` (todos os materiais da empresa), não os dois.");
  }
  if (!material && pedido.todos !== true) {
    throw new Recusa(
      'Diga o que reindexar: `material` com o nome (ou o id) de um material, ou `todos: true`. Ex.: { "material": "Perguntas frequentes" }.',
    );
  }

  const indexacaoHabilitada = await temChaveDeEmbedding(c.orgId);
  const avisos: string[] = [];
  if (!indexacaoHabilitada) {
    avisos.push(
      "A empresa está sem chave para INDEXAR: o pedido entrou na fila, mas o material não fica pronto até a plataforma configurar a chave (IA › Conhecimento mostra a situação).",
    );
  }

  if (pedido.todos === true) {
    const fila = await enfileirarTodosOsMateriais({
      leitura: c.admin,
      admin: c.admin,
      organizationId: c.orgId,
      requestId: c.requestId,
      motivo: "manual_reindex_all",
    });
    if (fila.total === 0) {
      avisos.push("A empresa não tem material de conhecimento (fora os arquivados): nada entrou na fila. Cadastre com plataforma_garantir_conhecimento.");
    } else {
      // Sem material não houve mutação, e a rota também não audita.
      void audit({
        action: "ai.knowledge_reindex_all",
        actorUserId: c.autorUserId,
        organizationId: c.orgId,
        resourceType: "ai_knowledge_source",
        requestId: c.requestId,
        metadata: { ...fila },
      });
    }
    if (fila.emitidos < fila.total) {
      avisos.push(
        `${fila.total - fila.emitidos} de ${fila.total} materiais não entraram na fila (o pedido falhou). Chame de novo: o que já está pronto e não mudou não é preparado outra vez.`,
      );
    }
    return {
      pedido: "todos",
      na_fila: fila.emitidos,
      total: fila.total,
      ainda_nao_prontos: fila.prioridade1,
      ja_prontos: fila.prioridade2,
      indexacao_habilitada: indexacaoHabilitada,
      avisos,
    };
  }

  const { data, error } = await c.admin
    .from("ai_knowledge_sources")
    .select("id, name, source_type, agent_id, status, is_active")
    .eq("organization_id", c.orgId);
  if (error) throw new Error(`não consegui ler os materiais: ${error.message}`);
  const todos = (data ?? []) as Array<Omit<MaterialGravado, "source_metadata">>;
  const chave = chaveDoNome(material!);
  const casados = UUID.test(material!)
    ? todos.filter((m) => m.id.toLowerCase() === material!.toLowerCase())
    : todos.filter((m) => chaveDoNome(m.name) === chave);
  // O mesmo nome num arquivado e num ativo: vale o ativo.
  const vivo = casados.find((m) => m.is_active && m.status !== "archived");
  const alvo = vivo ?? casados[0];

  if (!alvo) {
    const nomes = todos.filter((m) => m.is_active && m.status !== "archived").map((m) => `«${m.name}»`);
    throw new Recusa(
      nomes.length === 0
        ? `Não achei o material «${material}»: a empresa não tem material de conhecimento. Cadastre com plataforma_garantir_conhecimento.`
        : `Não achei o material «${material}». Os materiais desta empresa: ${nomes.slice(0, NOMES_NA_RECUSA).join(", ")}` +
            (nomes.length > NOMES_NA_RECUSA ? ` e mais ${nomes.length - NOMES_NA_RECUSA}` : "") +
            ". Use o nome como está, ou `todos: true`.",
    );
  }
  if (!vivo) {
    throw new Recusa(
      `O material «${alvo.name}» está arquivado: o indexador ignora material arquivado, e o agente não o consulta. ` +
        "Desarquive pela tela (IA › Conhecimento) antes de reindexar.",
    );
  }

  // Limpa só o erro anterior, como a rota: `last_index_status` não tem estado
  // de "na fila", e o indexador reescreve o resto.
  await c.admin
    .from("ai_knowledge_sources")
    .update({ last_index_error: null })
    .eq("id", vivo.id)
    .eq("organization_id", c.orgId);

  if (!(await pedirIndexacao(c, vivo, "manual_reindex"))) {
    throw new Error("não consegui pedir a reindexação do material. Chame de novo.");
  }

  void audit({
    action: "ai.knowledge_source_reindexed",
    actorUserId: c.autorUserId,
    organizationId: c.orgId,
    resourceType: "ai_knowledge_source",
    resourceId: vivo.id,
    requestId: c.requestId,
    metadata: { source_type: vivo.source_type },
  });

  return {
    pedido: "material",
    material: { id: vivo.id, nome: vivo.name, tipo: canonizarTipoDeFonte(vivo.source_type) ?? vivo.source_type },
    na_fila: 1,
    indexacao_habilitada: indexacaoHabilitada,
    avisos,
  };
}

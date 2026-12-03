/**
 * FORK MIA — GRAVAR a memória da empresa de um cliente: as regras da casa que
 * TODOS os agentes seguem (o documento) e as anotações avulsas.
 *
 * ── O caminho da tela que isto reusa ──────────────────────────────────────
 *
 *   documento   `publicarMemoriaDaOrg` (`lib/ai/memoria-da-org.ts`), a mesma
 *               função da tela de Memória e do passo de treinamento do
 *               onboarding: cada publicação é uma versão nova e move o ponteiro
 *   anotação    a linha em `org_memory_entries` com origem `manual` e situação
 *               `active`, como `POST /api/v1/ai/memory/entries`
 *
 * ── Repetir sem empilhar ──────────────────────────────────────────────────
 *
 * O documento é versionado: publicar o mesmo texto de novo criaria uma versão
 * idêntica a cada rodada da implantação. Aqui o texto é comparado com o que
 * está em vigor, e só publica se mudou. A anotação casa pelo TÍTULO: título
 * novo nasce, título igual com corpo igual não mexe, e corpo diferente arquiva
 * a antiga e cria a nova (a tela não edita o corpo de uma anotação, só a
 * arquiva; o histórico fica).
 */
import { publicarMemoriaDaOrg } from "@/lib/ai/memoria-da-org";
import { audit } from "@/lib/audit";

import { Recusa } from "@/lib/mcp-plataforma/recusa";

import { chaveDoNome, type Desfecho, type Implantacao } from "./base";

/** Quantas anotações uma chamada aceita. */
export const TETO_DE_ANOTACOES = 50;

export interface PedidoDeMemoria {
  documento?: string;
  anotacoes?: Array<{ titulo: string; corpo: string }>;
}

export interface MemoriaGravada {
  documento: { desfecho: Desfecho | "nao_pedido"; versao: number | null };
  anotacoes: Array<{ titulo: string; desfecho: Desfecho }>;
}

export async function lerDocumentoDaMemoria(
  c: Pick<Implantacao, "admin" | "orgId">,
): Promise<{ versao: number; conteudo: string; criado_em: string } | null> {
  // Upstream 1.11x: leitura que falha não é "sem memória" (a rota responde 500);
  // aqui também não, senão a gravação abriria uma versão por cima da que existe.
  const { data: ponteiro, error: erroDoPonteiro } = await c.admin
    .from("org_memory_pointers")
    .select("version_id")
    .eq("organization_id", c.orgId)
    .maybeSingle();
  if (erroDoPonteiro) throw new Error(`não consegui ler a memória: ${erroDoPonteiro.message}`);
  const versionId = (ponteiro as { version_id?: string | null } | null)?.version_id;
  if (!versionId) return null;
  const { data: versao, error: erroDaVersao } = await c.admin
    .from("org_memory_versions")
    .select("version_number, content, created_at")
    .eq("id", versionId)
    .eq("organization_id", c.orgId)
    .maybeSingle();
  if (erroDaVersao) throw new Error(`não consegui ler a versão ativa da memória: ${erroDaVersao.message}`);
  if (!versao) return null;
  const linha = versao as { version_number: number; content: string; created_at: string };
  return { versao: linha.version_number, conteudo: linha.content, criado_em: linha.created_at };
}

export async function gravarMemoria(c: Implantacao, pedido: PedidoDeMemoria): Promise<MemoriaGravada> {
  const resultado: MemoriaGravada = { documento: { desfecho: "nao_pedido", versao: null }, anotacoes: [] };

  if (pedido.documento !== undefined) {
    const conteudo = pedido.documento.trim();
    const emVigor = await lerDocumentoDaMemoria(c);
    if (emVigor && emVigor.conteudo.trim() === conteudo) {
      resultado.documento = { desfecho: "ja_estava", versao: emVigor.versao };
    } else {
      const publicado = await publicarMemoriaDaOrg(c.admin, c.orgId, c.autorUserId, conteudo);
      if (!publicado.ok) {
        throw new Error(
          publicado.erro === "versao"
            ? `não consegui gravar a versão da memória: ${publicado.mensagem}`
            : `a versão da memória foi gravada, mas não entrou em vigor (o agente segue lendo a anterior): ${publicado.mensagem}`,
        );
      }
      void audit({
        action: "ai.org_memory_published",
        actorUserId: c.autorUserId,
        organizationId: c.orgId,
        resourceType: "org_memory_versions",
        resourceId: publicado.versionId,
        requestId: c.requestId,
        metadata: { version_number: publicado.versionNumber, via: "mcp_plataforma" },
      });
      resultado.documento = { desfecho: emVigor ? "atualizou" : "criou", versao: publicado.versionNumber };
    }
  }

  if (pedido.anotacoes && pedido.anotacoes.length > 0) {
    const { data, error } = await c.admin
      .from("org_memory_entries")
      .select("id, title, body, status")
      .eq("organization_id", c.orgId)
      .eq("status", "active");
    if (error) throw new Error(`não consegui ler as anotações da memória: ${error.message}`);
    const ativas = (data ?? []) as Array<{ id: string; title: string; body: string }>;

    for (const pedida of pedido.anotacoes) {
      const titulo = pedida.titulo.trim();
      const corpo = pedida.corpo.trim();
      const existente = ativas.find((a) => chaveDoNome(a.title) === chaveDoNome(titulo));
      if (existente && existente.body.trim() === corpo) {
        resultado.anotacoes.push({ titulo, desfecho: "ja_estava" });
        continue;
      }
      if (existente) {
        const { error: arqErr } = await c.admin
          .from("org_memory_entries")
          .update({ status: "archived", updated_at: new Date().toISOString() })
          .eq("id", existente.id)
          .eq("organization_id", c.orgId);
        if (arqErr) throw new Error(`não consegui arquivar a anotação antiga «${titulo}»: ${arqErr.message}`);
      }
      const { data: criada, error: insErr } = await c.admin
        .from("org_memory_entries")
        .insert({
          organization_id: c.orgId,
          title: titulo,
          body: corpo,
          source: "manual",
          status: "active",
          created_by: c.autorUserId,
        })
        .select("id")
        .single();
      if (insErr || !criada) throw new Error(`não consegui gravar a anotação «${titulo}»: ${insErr?.message ?? "sem linha"}`);
      void audit({
        action: "ai.org_memory_entry_created",
        actorUserId: c.autorUserId,
        organizationId: c.orgId,
        resourceType: "org_memory_entries",
        resourceId: (criada as { id: string }).id,
        requestId: c.requestId,
        metadata: { via: "mcp_plataforma" },
      });
      resultado.anotacoes.push({ titulo, desfecho: existente ? "atualizou" : "criou" });
    }
  }

  return resultado;
}

// ---------------------------------------------------------------------------
// FORK MIA (MIA-546) · AJUSTAR uma anotação que já existe
// ---------------------------------------------------------------------------
//
// O `PATCH /api/v1/ai/memory/entries/[id]` da tela: arquivar ou reativar uma
// anotação (inclusive a que o agente aprendeu sozinho e ensinou errado) e mudar
// a validade (`valid_until`, o último dia em que ela vale, no fuso da empresa;
// `null` tira o prazo). O corpo de uma anotação a tela não edita, e aqui também
// não: corpo novo é `anotacoes` com o mesmo título (arquiva a antiga e cria a
// nova, com o histórico).
//
// Duas travas que a rota não tem, porque o MCP chega sem a tela na frente:
//   - a anotação PROPOSTA (o aprendizado esperando aprovação na tela Evolução)
//     não é tocada: reativar por aqui pularia a aprovação;
//   - reativar uma anotação cujo título já está ativo em outra é recusado, para
//     não haver duas regras com o mesmo título (é a chave de `anotacoes`).

/** Quantos ajustes uma chamada aceita. */
export const TETO_DE_AJUSTES = 50;

export interface AjusteDeAnotacao {
  /** O id da anotação, ou o título de uma ATIVA. */
  anotacao: string;
  /** `true` arquiva (o agente para de seguir); `false` reativa. */
  arquivar?: boolean;
  /** `YYYY-MM-DD`, no fuso da empresa: o último dia em que ela vale. `null` tira o prazo. */
  valido_ate?: string | null;
}

export interface AnotacaoAjustada {
  id: string;
  titulo: string;
  desfecho: "atualizou" | "ja_estava";
  situacao: "ativa" | "arquivada";
  valido_ate: string | null;
}

interface LinhaDaAnotacao {
  id: string;
  title: string;
  status: string;
  valid_until: string | null;
}

const PARECE_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function ajustarAnotacoes(c: Implantacao, ajustes: readonly AjusteDeAnotacao[]): Promise<AnotacaoAjustada[]> {
  const { data, error } = await c.admin
    .from("org_memory_entries")
    .select("id, title, status, valid_until")
    .eq("organization_id", c.orgId);
  if (error) throw new Error(`não consegui ler as anotações da memória: ${error.message}`);
  const todas = (data ?? []) as LinhaDaAnotacao[];
  const ativas = () => todas.filter((a) => a.status === "active");

  // Tudo é conferido ANTES da primeira escrita: uma recusa no 3º ajuste não deixa os dois primeiros gravados.
  // Os títulos reativados por este mesmo pedido entram na conferência: duas arquivadas de mesmo título no mesmo pedido não voltam as duas.
  const reativadasNoPedido = new Map<string, LinhaDaAnotacao>();
  const planos = ajustes.map((pedido) => {
    if (pedido.arquivar === undefined && pedido.valido_ate === undefined) {
      throw new Recusa(`Para ajustar «${pedido.anotacao}», mande \`arquivar\` (true ou false), \`valido_ate\` ("AAAA-MM-DD" ou null), ou os dois.`);
    }
    const ref = pedido.anotacao.trim();
    const linha = PARECE_UUID.test(ref)
      ? todas.find((a) => a.id === ref)
      : ativas().find((a) => chaveDoNome(a.title) === chaveDoNome(ref));
    if (!linha) {
      const titulos = ativas().map((a) => `«${a.title}»`).slice(0, 30);
      throw new Recusa(
        `Não achei a anotação «${ref}» nesta organização. Pelo título, só as ATIVAS; a arquivada, pelo id. ` +
          (titulos.length > 0 ? `As ativas: ${titulos.join(", ")}. ` : "Não há anotação ativa. ") +
          "Os ids saem em plataforma_ver_configuracao, seção memoria.",
      );
    }
    if (linha.status === "proposed") {
      throw new Recusa(
        `A anotação «${linha.title}» é um aprendizado PROPOSTO, esperando aprovação na tela IA › Evolução: por aqui ela não é ativada nem arquivada.`,
      );
    }
    const status = pedido.arquivar === undefined ? linha.status : pedido.arquivar ? "archived" : "active";
    if (status === "active" && linha.status !== "active") {
      const outra = ativas().find((a) => a.id !== linha.id && chaveDoNome(a.title) === chaveDoNome(linha.title));
      if (outra) {
        throw new Recusa(
          `Já há uma anotação ATIVA com o título «${outra.title}» (id ${outra.id}). Arquive ela antes, ou mande o corpo novo em \`anotacoes\` com esse título.`,
        );
      }
      const doPedido = reativadasNoPedido.get(chaveDoNome(linha.title));
      if (doPedido && doPedido.id !== linha.id) {
        throw new Recusa(
          `Este pedido reativa duas anotações com o título «${linha.title}» (ids ${doPedido.id} e ${linha.id}). Reative só uma.`,
        );
      }
      reativadasNoPedido.set(chaveDoNome(linha.title), linha);
    }
    const validoAte = pedido.valido_ate === undefined ? linha.valid_until : pedido.valido_ate;
    return { linha, status, validoAte, pedido };
  });

  const resultado: AnotacaoAjustada[] = [];
  for (const { linha, status, validoAte, pedido } of planos) {
    const mudou = status !== linha.status || (validoAte ?? null) !== (linha.valid_until ?? null);
    if (mudou) {
      // Só o que veio no pedido é gravado, como na rota.
      const alteracoes: { status?: string; valid_until?: string | null; updated_at: string } = { updated_at: new Date().toISOString() };
      if (pedido.arquivar !== undefined) alteracoes.status = status;
      if (pedido.valido_ate !== undefined) alteracoes.valid_until = pedido.valido_ate;
      const { error: erro } = await c.admin
        .from("org_memory_entries")
        .update(alteracoes)
        .eq("id", linha.id)
        .eq("organization_id", c.orgId);
      if (erro) throw new Error(`não consegui ajustar a anotação «${linha.title}»: ${erro.message}`);
      linha.status = status;
      linha.valid_until = validoAte ?? null;
      void audit({
        action: "ai.org_memory_entry_updated",
        actorUserId: c.autorUserId,
        organizationId: c.orgId,
        resourceType: "org_memory_entries",
        resourceId: linha.id,
        requestId: c.requestId,
        metadata: {
          status: alteracoes.status ?? null,
          valid_until: pedido.valido_ate ?? null,
          via: "mcp_plataforma",
        },
      });
    }
    resultado.push({
      id: linha.id,
      titulo: linha.title,
      desfecho: mudou ? "atualizou" : "ja_estava",
      situacao: linha.status === "active" ? "ativa" : "arquivada",
      valido_ate: linha.valid_until ?? null,
    });
  }
  return resultado;
}

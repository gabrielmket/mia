/**
 * FORK MIA (MIA-552) · A APRESENTAÇÃO DO PRODUTO PELA IA, pelo MCP de
 * plataforma: o texto (e as escolhas) com que o agente apresenta um produto do
 * catálogo na conversa. Entra como o campo `apresentacao` de cada item de
 * plataforma_garantir_produtos, e a leitura como `com_apresentacao` de
 * plataforma_ver_catalogo.
 *
 * ── O caminho da tela que isto espelha ────────────────────────────────────
 *
 * `app/api/v1/products/[id]/ai-presentation/route.ts` (PATCH, do upstream):
 *  - a capacidade `apresentacao_do_catalogo` ligada na empresa
 *    (`apresentacaoDoCatalogoLigada`); desligada, recusa. LIGAR a capacidade é
 *    `settings/catalogo`, desde a MIA-605 pela plataforma_configurar_catalogo;
 *  - o contrato `catalogProductPresentationPatchSchema` (o mesmo da rota),
 *    com o `expected_updated_at` lido aqui: o comparar-e-trocar da rota;
 *  - ligar com `audio` sem o áudio subido, ou com as fotos do catálogo sem foto
 *    no produto, recusa;
 *  - grava em `catalog_product_presentations` (update com o `updated_at` lido,
 *    ou insert), e audita `catalog_product.ai_presentation_updated`.
 *
 * O que muda: a rota recebe o objeto INTEIRO; aqui vem só o que muda, e o
 * resto é o que está gravado (ou o vazio da tela, `emptyCatalogProductPresentation`).
 * Igual ao gravado é `ja_estava`, sem escrever.
 *
 * O ÁUDIO (`ai-presentation/audio`) fica de fora: é arquivo binário de até
 * 16 MB, que a rota converte para nota de voz. Sobe pela tela.
 */
import { audit } from "@/lib/audit";
import {
  catalogProductPresentationPatchSchema,
  emptyCatalogProductPresentation,
  publicCatalogProductPresentation,
  type CatalogProductPresentationRow,
} from "@/lib/catalogo/apresentacao";
import { apresentacaoDoCatalogoLigada } from "@/lib/catalogo/apresentacao-ligada";

import type { Implantacao } from "./base";

const COLUNAS =
  "id, organization_id, catalog_product_id, enabled, kind, title, text_content, " +
  "use_catalog_photos, show_price, audio_storage_path, audio_mime, audio_size_bytes, created_at, updated_at";

/** O que o item de plataforma_garantir_produtos pede, em português. Ausente = fica como está. */
export interface ApresentacaoPedida {
  ligada?: boolean;
  tipo?: "texto" | "audio";
  titulo?: string | null;
  texto?: string | null;
  usar_fotos?: boolean;
  mostrar_preco?: boolean;
}

export interface ApresentacaoGarantida {
  desfecho: "criou" | "atualizou" | "ja_estava" | "recusado";
  mudancas?: string[];
  motivo?: string;
}

const TIPO = { texto: "text", audio: "audio" } as const;
const TIPO_LIDO: Record<string, string> = { text: "texto", audio: "audio" };

const ROTULO: Record<string, string> = {
  enabled: "ligada",
  kind: "tipo",
  title: "titulo",
  text_content: "texto",
  use_catalog_photos: "usar_fotos",
  show_price: "mostrar_preco",
};

// FORK MIA (MIA-605): ligar ganhou ferramenta, plataforma_configurar_catalogo.
export const FRASE_DA_CAPACIDADE_DESLIGADA =
  "a apresentação de produtos pela IA está desligada nesta empresa, e a tela também recusa. Ligar é decisão da empresa: com o ok dela, " +
  "ligue com plataforma_configurar_catalogo (`apresentacao_pela_ia: true`) e chame de novo; a IA passa a apresentar o catálogo nas conversas. " +
  "O produto foi gravado; a apresentação, não.";

/** A capacidade, lida uma vez por chamada por quem chama. */
export async function capacidadeDaApresentacao(c: Implantacao): Promise<boolean> {
  return apresentacaoDoCatalogoLigada(c.admin, c.orgId);
}

async function lerApresentacao(c: Implantacao, produtoId: string): Promise<CatalogProductPresentationRow | null> {
  const { data, error } = await c.admin
    .from("catalog_product_presentations")
    .select(COLUNAS)
    .eq("organization_id", c.orgId)
    .eq("catalog_product_id", produtoId)
    .maybeSingle();
  if (error) throw new Error(`não consegui ler a apresentação: ${error.message}`);
  return (data ?? null) as unknown as CatalogProductPresentationRow | null;
}

/**
 * Garante a apresentação de UM produto (já conferido na organização por quem
 * chama, com as fotos que ele tem). Nunca lança por recusa: devolve `recusado`.
 */
export async function garantirApresentacaoDoProduto(
  c: Implantacao,
  produto: { id: string; fotos: readonly unknown[] },
  pedido: ApresentacaoPedida,
): Promise<ApresentacaoGarantida> {
  const atual = await lerApresentacao(c, produto.id);
  const base = atual ?? { ...emptyCatalogProductPresentation(), audio_storage_path: null };

  const corpo = {
    enabled: pedido.ligada ?? base.enabled,
    kind: pedido.tipo !== undefined ? TIPO[pedido.tipo] : base.kind,
    title: pedido.titulo !== undefined ? pedido.titulo : base.title,
    text_content: pedido.texto !== undefined ? pedido.texto : base.text_content,
    use_catalog_photos: pedido.usar_fotos ?? base.use_catalog_photos,
    show_price: pedido.mostrar_preco ?? base.show_price,
    expected_updated_at: atual?.updated_at ?? null,
  };
  const lido = catalogProductPresentationPatchSchema.safeParse(corpo);
  if (!lido.success) {
    const i = lido.error.issues[0];
    const campo = ROTULO[String(i?.path[0] ?? "")] ?? String(i?.path[0] ?? "");
    return { desfecho: "recusado", motivo: `apresentação${campo ? `, \`${campo}\`` : ""}: ${i?.message ?? "não passou no contrato da tela."}` };
  }
  const dados = lido.data;
  if (dados.enabled && dados.kind === "audio" && !atual?.audio_storage_path) {
    return {
      desfecho: "recusado",
      motivo: "apresentação: ligar com `tipo: audio` pede o áudio, e o áudio sobe pela tela (Produtos › o produto › Apresentação pela IA). Ligue com `tipo: texto`, ou suba o áudio antes.",
    };
  }
  if (dados.enabled && dados.use_catalog_photos && produto.fotos.length === 0) {
    return {
      desfecho: "recusado",
      motivo: "apresentação: o produto não tem foto, e `usar_fotos` liga as fotos do catálogo. Mande `usar_fotos: false`, ou cadastre as fotos antes.",
    };
  }

  // Os mesmos valores que a rota grava (o texto aparado, vazio vira nulo).
  const valores = {
    enabled: dados.enabled,
    kind: dados.kind,
    title: dados.title?.trim() || null,
    text_content: dados.text_content?.trim() || null,
    use_catalog_photos: dados.use_catalog_photos,
    show_price: dados.show_price,
  };
  const mudancas = Object.entries(valores)
    .filter(([k, v]) => !atual || (atual as unknown as Record<string, unknown>)[k] !== v)
    .map(([k]) => ROTULO[k] ?? k);
  if (atual && mudancas.length === 0) return { desfecho: "ja_estava" };

  const r = atual
    ? await c.admin
        .from("catalog_product_presentations")
        .update(valores)
        .eq("organization_id", c.orgId)
        .eq("catalog_product_id", produto.id)
        .eq("updated_at", atual.updated_at)
        .select(COLUNAS)
        .maybeSingle()
    : await c.admin
        .from("catalog_product_presentations")
        .insert({ organization_id: c.orgId, catalog_product_id: produto.id, ...valores })
        .select(COLUNAS)
        .maybeSingle();
  if (r.error?.code === "23505" || (!r.error && !r.data)) {
    return { desfecho: "recusado", motivo: "apresentação: alguém gravou a apresentação deste produto ao mesmo tempo. Chame de novo." };
  }
  if (r.error) throw new Error(`não consegui gravar a apresentação: ${r.error.message}`);

  const salva = r.data as unknown as CatalogProductPresentationRow;
  await audit({
    organizationId: c.orgId,
    actorUserId: c.autorUserId,
    action: "catalog_product.ai_presentation_updated",
    resourceType: "catalog_products",
    resourceId: produto.id,
    requestId: c.requestId,
    metadata: { enabled: salva.enabled, kind: salva.kind, via: "mcp_plataforma" },
  });
  return atual ? { desfecho: "atualizou", mudancas } : { desfecho: "criou" };
}

/** As apresentações dos produtos pedidos, em português, para a leitura do catálogo. Sem o endereço do áudio. */
export async function lerApresentacoes(
  c: Implantacao,
  produtoIds: readonly string[],
): Promise<Map<string, Record<string, unknown>>> {
  const porProduto = new Map<string, Record<string, unknown>>();
  for (let i = 0; i < produtoIds.length; i += 100) {
    const { data, error } = await c.admin
      .from("catalog_product_presentations")
      .select(COLUNAS)
      .eq("organization_id", c.orgId)
      .in("catalog_product_id", produtoIds.slice(i, i + 100));
    if (error) throw new Error(`não consegui ler as apresentações: ${error.message}`);
    for (const linha of (data ?? []) as unknown as CatalogProductPresentationRow[]) {
      const p = publicCatalogProductPresentation(linha);
      porProduto.set(linha.catalog_product_id, {
        ligada: p.enabled,
        tipo: TIPO_LIDO[p.kind] ?? p.kind,
        titulo: p.title,
        texto: p.text_content,
        usar_fotos: p.use_catalog_photos,
        mostrar_preco: p.show_price,
        tem_audio: p.has_audio,
      });
    }
  }
  return porProduto;
}

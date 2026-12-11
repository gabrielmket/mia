/**
 * FORK MIA (upstream 1.125, #5128, MIA-410) — os TIPOS DE LINK DO CONTATO que a
 * empresa mostra na ficha e no funil (`organizations.settings.links_de_contato`
 * = `{ "tipos": [...] }`). Sem escolha, vale o catálogo inteiro, que é o de antes.
 *
 * ── O caminho da tela que isto espelha ────────────────────────────────────
 *
 * `PATCH /api/v1/settings/links-de-contato` (Configurações › Tipos de link do
 * contato). A mescla e a leitura moram em `lib/leads/tipos-por-organizacao.ts`
 * (`settingsComTiposDeLink`, `tiposDeLinkHabilitados`) e são chamadas aqui. Da
 * rota ficam a régua do corpo (pelo menos um, sem repetição, só id do catálogo,
 * no máximo o tamanho do catálogo) e a trilha `settings.links_de_contato_updated`
 * com os tipos: por isso ela está na lista de espelhos
 * (`tests/unit/mcp-de-implantacao-espelhos.test.ts`). A rota grava com CAS do
 * documento inteiro; aqui a gravação vai por `mudarSettingsDaOrganizacao`, que
 * relê e não pisa em quem gravou no meio (o mesmo cuidado, com nova tentativa).
 *
 * ── O que é diferente da tela, e por quê ──────────────────────────────────
 *
 * 1. A recusa diz QUAL tipo está fora do catálogo (ou repetido) e lista o
 *    catálogo; a rota responde só "escolha ao menos um tipo válido".
 * 2. `null` volta ao padrão: tira a escolha (`tipos`) e a empresa volta a ver o
 *    catálogo inteiro, inclusive um tipo que o upstream acrescentar depois. A
 *    tela não tem esse botão: o mais perto é marcar todos.
 * 3. A escolha igual à gravada responde `ja_estava` e não escreve nem audita.
 */
import { audit } from "@/lib/audit";
import { TIPOS_DE_LINK, type TipoDeLink } from "@/lib/leads/links-de-contato";
import {
  CHAVE_DOS_TIPOS_DE_LINK,
  normalizarTiposDeLink,
  settingsComTiposDeLink,
  TODOS_OS_TIPOS_DE_LINK,
  tiposDeLinkHabilitados,
} from "@/lib/leads/tipos-por-organizacao";
import { Recusa } from "@/lib/mcp-plataforma/recusa";

import { mudarSettingsDaOrganizacao, type Implantacao } from "./base";

/** O retrato que a leitura e a resposta devolvem. */
export interface LinksDeContatoLidos {
  /** Os tipos que a ficha e o funil mostram, na ordem do catálogo. */
  tipos: TipoDeLink[];
  /** `true` = nada escolhido: vale o catálogo inteiro. */
  padrao: boolean;
}

export function retratoDosLinksDeContato(settings: unknown): LinksDeContatoLidos {
  const bloco = (settings as Record<string, unknown> | null | undefined)?.[CHAVE_DOS_TIPOS_DE_LINK];
  return { tipos: tiposDeLinkHabilitados(settings), padrao: normalizarTiposDeLink(bloco) === null };
}

const CATALOGO = TIPOS_DE_LINK.map((t) => `"${t.id}" (${t.rotulo})`).join(", ");

/** A régua do PATCH da rota, com a recusa que diz o que está errado. */
function conferir(tipos: readonly string[]): TipoDeLink[] {
  if (tipos.length === 0) {
    throw new Recusa(
      `\`links_de_contato\` precisa de ao menos um tipo (a ficha não fica sem link). Para voltar ao catálogo inteiro, mande null. O catálogo: ${CATALOGO}.`,
    );
  }
  const fora = tipos.filter((id) => !TODOS_OS_TIPOS_DE_LINK.includes(id as TipoDeLink));
  if (fora.length > 0) {
    throw new Recusa(
      `\`links_de_contato\`: ${fora.map((id) => `"${id}"`).join(", ")} ${fora.length === 1 ? "não é um tipo" : "não são tipos"} do catálogo. ` +
        `Os que valem: ${CATALOGO}.`,
    );
  }
  const repetidos = [...new Set(tipos.filter((id, i) => tipos.indexOf(id) !== i))];
  if (repetidos.length > 0) {
    throw new Recusa(`\`links_de_contato\`: tipo repetido (${repetidos.map((id) => `"${id}"`).join(", ")}). Mande cada tipo uma vez só.`);
  }
  // Na ordem do catálogo, como `settingsComTiposDeLink` grava.
  return TODOS_OS_TIPOS_DE_LINK.filter((id) => tipos.includes(id));
}

/**
 * Grava (ou tira, com `null`) a escolha da organização. A lista inteira vem a
 * cada chamada: é o que a tela manda.
 */
export async function definirLinksDeContato(
  c: Implantacao,
  pedido: readonly string[] | null,
): Promise<LinksDeContatoLidos & { desfecho: "atualizou" | "ja_estava" }> {
  const escolhidos = pedido === null ? null : conferir(pedido);

  const { mudou, settings } = await mudarSettingsDaOrganizacao(
    c.admin,
    c.orgId,
    (atual) => {
      const bloco = atual[CHAVE_DOS_TIPOS_DE_LINK];
      const gravados = normalizarTiposDeLink(bloco);
      if (escolhidos === null) {
        if (gravados === null) return null;
        // Tira só `tipos`; uma chave irmã dentro do bloco (se um dia existir) fica.
        const { tipos: _tipos, ...irmas } = (bloco ?? {}) as Record<string, unknown>;
        const novo = { ...atual };
        if (Object.keys(irmas).length > 0) novo[CHAVE_DOS_TIPOS_DE_LINK] = irmas;
        else delete novo[CHAVE_DOS_TIPOS_DE_LINK];
        return novo;
      }
      if (gravados !== null && gravados.join(",") === escolhidos.join(",")) return null;
      return settingsComTiposDeLink(atual, escolhidos);
    },
  );

  const retrato = retratoDosLinksDeContato(settings);
  if (!mudou) return { ...retrato, desfecho: "ja_estava" };

  void audit({
    action: "settings.links_de_contato_updated",
    actorUserId: c.autorUserId,
    organizationId: c.orgId,
    resourceType: "organization",
    resourceId: c.orgId,
    requestId: c.requestId,
    // `tipos: null` = voltou ao catálogo inteiro (a escolha saiu).
    metadata: { tipos: escolhidos, via: "mcp_plataforma" },
  });
  return { ...retrato, desfecho: "atualizou" };
}

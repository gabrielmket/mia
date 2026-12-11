/**
 * FORK MIA (dívida 1, MIA-582) — o que a MIA soma à rota de provedores de IA
 * do upstream (`app/api/v1/ai/providers/route.ts`).
 *
 * A rota é do upstream e ele continua mexendo nela. Para a fusão resolver
 * conflito numa linha só por verbo, a regra mora aqui e a rota tem quatro
 * pontos de ligação, todos com `FORK MIA`:
 *
 *   1. o import: `requireRole` vem daqui (`requireRoleQueEscolheIa`), o que
 *      põe o portão da IA da plataforma nos três verbos sem tocar neles;
 *   2. GET: `oQueAMiaMudaNoPainel` no fim do `ok({...})`;
 *   3. PUT: `recusaDaFuncaoSemChave` antes do upsert;
 *   4. PATCH: `padraoDaEmpresaNaMia` antes do update de `organizations`.
 *
 * As regras são as de antes, sem mudar mensagem nem ordem das recusas:
 *   - escolher provedor e modelo é da plataforma (MIA-262, `lib/ai/trava-da-ia.ts`);
 *   - o preço por milhão é o nosso custo, e quem não vê custo não vê o preço;
 *   - a tela recebe de onde vem o padrão (`origem` "plataforma" | "propria") e
 *     a chave que ele usa (9172, MIA-217, `lib/ai/ia-da-empresa.ts`);
 *   - salvar o padrão, ou uma função ligada sem credencial nem endereço, num
 *     provedor sem chave utilizável recusa com 422 `ia_sem_chave`;
 *   - salvar o padrão é a escolha própria: `ia_segue_a_plataforma = false`.
 */
import { fail } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import type { AuthUser } from "@/lib/auth/types";
import { CAMPOS_DO_PRECO, podeVerCusto, semIaDaPlataforma } from "@/lib/ai/custo-e-da-plataforma";
import {
  chaveUtilizavel,
  credenciaisValidadas,
  iaDaEmpresa,
  recusaDoPadraoSemChave,
  type ChaveDaIa,
  type OrigemDaIa,
} from "@/lib/ai/ia-da-empresa";
import { ehProvedorSuportado } from "@/lib/ai/pontos/provedores";
import { escolheIa, MENSAGEM_IA_DA_PLATAFORMA } from "@/lib/ai/trava-da-ia";
import { traduzir } from "@/lib/i18n/dicionario";
import { createAdminClient } from "@/lib/supabase/admin";

type ClienteAdmin = ReturnType<typeof createAdminClient>;

/**
 * O `requireRole` da rota, com o portão da IA da plataforma depois dele.
 *
 * A tela inteira é escolha de IA, e escolher é da plataforma (MIA-262): quem
 * passa no papel mas não escolhe IA recebe 403 `ia_da_plataforma`, com a frase
 * no idioma de quem pede. O portão vem logo depois do papel, como antes: no PUT
 * e no PATCH depois de `requireSupportWrite`, e sempre antes de ler o corpo ou
 * o banco.
 */
export async function requireRoleQueEscolheIa(
  ...args: Parameters<typeof requireRole>
): ReturnType<typeof requireRole> {
  const authz = await requireRole(...args);
  if (!authz.ok) return authz;
  if (!escolheIa(authz.user)) {
    return {
      ok: false,
      response: fail("ia_da_plataforma", traduzir(MENSAGEM_IA_DA_PLATAFORMA, authz.user.idioma), 403),
    };
  }
  return authz;
}

/** O que a MIA põe na resposta do GET por cima do que o upstream monta. */
export interface OQueAMiaMudaNoPainel<M> {
  /** Sem o preço por milhão para quem não vê custo (a sessão de suporte). */
  modelos?: M[];
  /** Só de leitura para quem não escolhe IA. */
  podeEditar?: boolean;
  /**
   * `origem` = "plataforma" | "propria"; `chave` = "propria" | "instalacao" |
   * null (null = a empresa está sem IA). `null` quando a leitura falhou: a tela
   * não mostra o aviso.
   */
  ia: { origem: OrigemDaIa; chave: ChaveDaIa } | null;
}

/**
 * Espalhado no fim do `ok({...})` do GET: troca `modelos` e `podeEditar` (que
 * ficam no lugar deles na resposta) e acrescenta `ia`. Os campos trocados são
 * opcionais no tipo para o TypeScript aceitar o espalhamento depois deles.
 */
export async function oQueAMiaMudaNoPainel<M extends object>(p: {
  user: AuthUser;
  orgId: string;
  modelos: readonly M[];
  podeEditar: boolean;
}): Promise<OQueAMiaMudaNoPainel<M>> {
  const ia = await iaDaEmpresa(createAdminClient(), p.orgId).catch(() => null);
  return {
    modelos: semIaDaPlataforma(p.modelos, podeVerCusto(p.user), CAMPOS_DO_PRECO),
    podeEditar: p.podeEditar && escolheIa(p.user),
    ia: ia ? { origem: ia.origem, chave: ia.chave } : null,
  };
}

/**
 * PUT de uma função: ligada, sem credencial escolhida e sem endereço próprio,
 * ela roda com a chave da empresa ou a da instalação. Sem nenhuma das duas
 * ficaria sem IA: recusa aqui, onde alguém lê o motivo. Provedor de serviço
 * (voz) tem régua própria e fica de fora. `null` quando pode gravar.
 */
export async function recusaDaFuncaoSemChave(
  orgId: string,
  corpo: { provider: string; credential_id?: string | null; base_url?: string | null; is_enabled?: boolean },
): Promise<Response | null> {
  if (corpo.credential_id || corpo.base_url || corpo.is_enabled === false || !ehProvedorSuportado(corpo.provider)) {
    return null;
  }
  const recusa = recusaDoPadraoSemChave({
    provider: corpo.provider,
    chave: chaveUtilizavel(corpo.provider, await credenciaisValidadas(createAdminClient(), orgId)),
    alvo: "funcao",
  });
  return recusa ? fail("ia_sem_chave", recusa, 422) : null;
}

/**
 * PATCH do padrão da empresa. Salvar num provedor sem chave utilizável (própria,
 * ativa e validada, ou da instalação) deixaria a empresa sem IA: recusa com 422.
 * Quando pode gravar, devolve as colunas que a MIA soma ao update: salvar o
 * padrão neste cartão é a escolha própria, e a empresa deixa de seguir a IA da
 * plataforma (`trg_ia_segue_a_plataforma` devolveria o par da plataforma se a
 * coluna ficasse `true`).
 */
export async function padraoDaEmpresaNaMia(
  admin: ClienteAdmin,
  orgId: string,
  provider: string,
): Promise<{ ok: false; resposta: Response } | { ok: true; colunas: { ia_segue_a_plataforma: false } }> {
  const recusa = recusaDoPadraoSemChave({
    provider,
    chave: chaveUtilizavel(provider, await credenciaisValidadas(admin, orgId)),
    alvo: "empresa",
  });
  if (recusa) return { ok: false, resposta: fail("ia_sem_chave", recusa, 422) };
  return { ok: true, colunas: { ia_segue_a_plataforma: false } };
}

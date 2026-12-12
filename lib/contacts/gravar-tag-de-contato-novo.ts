/**
 * FORK MIA (MIA-898) · A VALIDAÇÃO E A MESCLA DA TAG DE CONTATO NOVO, NUM LUGAR SÓ.
 *
 * A opção é do upstream (doc 436, opção B; ideia do #5441; migration 9611):
 * `organizations.settings.crm.tag_de_contato_novo`, que `fn_upsert_wa_contact`
 * lê só ao CRIAR a ficha. Quem grava pela tela é a ação
 * `app/actions/settings/definirTagDeContatoNovo.ts` (Configurações › Tags); quem
 * grava pela implantação é `configurarAtendimento` (`lib/implantacao/empresa.ts`,
 * campo `tag_de_contato_novo` de `plataforma_configurar_atendimento`). As duas
 * chamam daqui: a entrada, a normalização e a mescla de `settings.crm` são as
 * mesmas, e a ação do upstream só mudou de endereço (o mesmo caminho da MIA-889,
 * `lib/conversoes/gravar-destino-venda-google.ts`).
 *
 * Função pura: não lê nem grava o banco, não audita. A leitura de `settings`, a
 * gravação e a trilha (`crm.tag_de_contato_novo_alterada`) ficam com quem chama.
 */
import { z } from "zod";

import { normalizarTag, TAMANHO_MAXIMO_DA_TAG } from "@/lib/contacts/tag-normalizada";
import { tagDeContatoNovoDaOrg } from "@/lib/schemas/settings";

/** A entrada da tela: texto de até 40 caracteres. Vazio desliga. */
export const entradaDaTagDeContatoNovo = z.object({
  tag: z.string().max(TAMANHO_MAXIMO_DA_TAG),
});

export interface TagDeContatoNovoMesclada {
  /** A tag que fica gravada, já normalizada; `null` = desligada (a chave sai). */
  tag: string | null;
  /** O texto que estava gravado na chave, cru, para a trilha; `null` se não havia texto. */
  anterior: string | null;
  /**
   * A tag que o banco APLICA muda? Compara o que `fn_upsert_wa_contact` lê antes
   * e depois (a régua de `tagDeContatoNovoDaOrg`), não o texto cru.
   */
  mudou: boolean;
  /** `settings` inteiro, com o resto de `settings` e de `settings.crm` preservados. */
  settings: Record<string, unknown>;
}

/**
 * Mescla a tag pedida em `settings`. A mesma régua que o banco repete ao ler: a
 * tag gravada é a tag aplicada. Desligar TIRA a chave, e o banco volta a ler
 * "ausente".
 */
export function mesclarTagDeContatoNovo(settings: Record<string, unknown>, cru: string): TagDeContatoNovoMesclada {
  const tag = normalizarTag(cru) || null;
  // `settings` é jsonb compartilhado: ler, mesclar e gravar preserva o que não é nosso.
  const { tag_de_contato_novo: anterior, ...crm } = (settings.crm ?? {}) as Record<string, unknown>;
  const novo = { ...settings, crm: tag ? { ...crm, tag_de_contato_novo: tag } : crm };
  return {
    tag,
    anterior: typeof anterior === "string" ? anterior : null,
    mudou: tagDeContatoNovoDaOrg(settings) !== tag,
    settings: novo,
  };
}

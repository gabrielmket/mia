/**
 * O CONTRATO DO DISPARO OFICIAL — criar e editar o rascunho.
 *
 * Moravam dentro das rotas (`app/api/v1/broadcasts/route.ts` e
 * `broadcasts/[id]/route.ts`). Saíram para cá na MIA-552 porque o MCP de
 * plataforma (`lib/implantacao/broadcasts-oficiais.ts`) monta o mesmo rascunho
 * e precisa recusar EXATAMENTE o que a tela recusa: duas cópias do contrato
 * divergem na primeira correção. O texto de cada campo continua o da rota.
 */
import { z } from "zod";

export const criarBroadcastSchema = z.object({
  nome: z.string().trim().min(1).max(120),
  template_name: z.string().min(1).max(512),
  template_language: z.string().min(2).max(10),
  /** Valores iguais para todo mundo, por posição: {"2": "Rafa"}. */
  valores_padrao: z.record(z.string(), z.string().max(500)).default({}),
  /** Quem recebe: por tag do contato. Vazio = todos os contatos com telefone. */
  tags: z.array(z.string().min(1).max(60)).max(10).default([]),
  /**
   * As ETAPAS do funil cujos negócios abertos entram na lista.
   *
   * Tag do contato responde "quem é essa pessoa"; etapa responde "onde essa
   * negociação está" — e é a segunda que se quer segmentar numa campanha
   * ("todo mundo que pediu orçamento e não fechou"). A primeira exige que
   * alguém tenha marcado a tag à mão, o que quase nunca acontece.
   *
   * Vazio = não filtra por etapa. Combinado com `tags`, os dois se somam como
   * E: contato COM a tag E COM negócio aberto naquela etapa. É o que a tela
   * mostra, e o que responde "os que pediram orçamento E são VIP".
   */
  etapas: z.array(z.string().uuid()).max(20).default([]),
  /** FORK MIA (.97): o funil, quando a etapa é "Qualquer etapa". */
  funil: z.string().uuid().nullish(),
  /**
   * A variável que recebe o nome do contato. `null` = nenhuma.
   * É a única personalização por pessoa da primeira versão — e é a que importa.
   */
  variavel_do_nome: z.string().regex(/^\d+$/).nullable().default("1"),
});

export const edicaoDoBroadcastSchema = z
  .object({
    nome: z.string().min(1).max(120).optional(),
    template_name: z.string().min(1).max(512).optional(),
    template_language: z.string().min(2).max(10).optional(),
    /** Presente = remontar a lista com este filtro. Lista vazia = todos. */
    tags: z.array(z.string().min(1).max(60)).max(20).optional(),
    /**
     * As etapas do funil. Presente = remontar com este filtro.
     *
     * Precisa existir aqui, e não só na criação: sem isto, editar uma campanha
     * segmentada por etapa remontaria a lista IGNORANDO a etapa, em silêncio —
     * e a mensagem sairia para quem não deveria recebê-la.
     */
    etapas: z.array(z.string().uuid()).max(20).optional(),
    /** FORK MIA (.97): o funil, quando a etapa é "Qualquer etapa". */
    funil: z.string().uuid().nullish(),
    variavel_do_nome: z.string().min(1).max(10).nullish(),
  })
  .refine((v) => Object.keys(v).length > 0, { message: "Nada para mudar." })
  .refine((v) => !(v.template_name && !v.template_language), {
    message: "Trocar de template exige nome E idioma: o par é o que identifica o template na Meta.",
  });

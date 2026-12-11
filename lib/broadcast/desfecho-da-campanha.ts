import type { SupabaseClient } from "@supabase/supabase-js";

import { estornar } from "@/lib/broadcast/motor";
import { desfechoDaMeta, proximoDesfecho, type StatusDoDestinatario } from "@/lib/broadcast/desfecho";
import { logger } from "@/lib/logger";

/**
 * O webhook da Meta chegando na CAMPANHA.
 *
 * Sem isto, `broadcast_recipients` parava em `enviada` para sempre: a tela
 * mostrava a campanha inteira como enviada e nunca como entregue, o `estornar`
 * ficava sem quem o chamasse, e o índice por `external_id` que existe
 * justamente para esta consulta nunca era usado.
 *
 * ── O estorno acontece AQUI, e não no motor ─────────────────────────────────
 *
 * O motor cobra quando a Meta ACEITA — é o que ela fatura. A recusa definitiva
 * vem depois, por webhook, e às vezes minutos depois. Quem devolve o dinheiro é
 * quem recebe essa notícia; deixar o motor esperando por ela o transformaria
 * num processo que segura a fila para saber o desfecho de uma mensagem que já
 * saiu.
 *
 * ── Só se devolve o que foi cobrado ─────────────────────────────────────────
 *
 * `preco_cents` diz quanto a mensagem custou; o débito na carteira diz se ela
 * foi cobrada. Só se devolve o que foi cobrado (`estornarSeCobrada`).
 *
 * ── O banco que falha no meio vira `"erro"`, nunca outra coisa ──────────────
 *
 * Leitura ou escrita que falha não se passa por "não é disparo" (o webhook
 * responderia 200 e a Meta não mandaria de novo, sem rastro) nem estorna às
 * cegas. Se a leitura ou a escrita do estado falha, a linha fica onde estava e
 * o caso vai ao log com `broadcast:erro`; se a falha é depois do `falhou`, a
 * linha fica `falhou` com o preço, que é o que a varredura de estornos
 * pendentes procura.
 */
export async function aplicarDesfechoNaCampanha(
  admin: SupabaseClient,
  input: { organizationId: string; externalId: string; statusDaMeta: string },
): Promise<"nao_e_disparo" | "sem_mudanca" | "atualizado" | "estornado" | "erro"> {
  const chegou = desfechoDaMeta(input.statusDaMeta);
  if (!chegou) return "nao_e_disparo";

  const { data: linha, error: erroDaLeitura } = await admin
    .from("broadcast_recipients")
    .select("id, status, preco_cents")
    .eq("organization_id", input.organizationId)
    .eq("external_id", input.externalId)
    .maybeSingle();
  if (erroDaLeitura) {
    // Sem isto, a linha vinha nula e a resposta era "não é disparo": o webhook
    // respondia 200, a Meta não mandava de novo, e o desfecho sumia sem rastro.
    logger.error("[broadcast] não consegui ler o destinatário do desfecho", {
      organization_id: input.organizationId,
      external_id: input.externalId,
      status_da_meta: input.statusDaMeta,
      error: erroDaLeitura.message,
    });
    return "erro";
  }
  // Mensagem que não é de campanha (conversa normal do inbox) passa reto — este
  // caminho é um a mais, não o único.
  if (!linha) return "nao_e_disparo";

  const atual = linha.status as StatusDoDestinatario;
  const novo = proximoDesfecho(atual, chegou);
  if (!novo) return "sem_mudanca";

  const agora = new Date().toISOString();
  const { error: erroDaEscrita } = await admin
    .from("broadcast_recipients")
    .update({ status: novo, atualizado_em: agora })
    .eq("id", linha.id);
  if (erroDaEscrita) {
    // Estorno só com a linha dizendo `falhou`: é por esse estado que a
    // varredura acha o que ficou para trás. Devolver com a linha em `enviada`
    // deixaria um crédito que nenhum estado explica.
    logger.error("[broadcast] não consegui gravar o desfecho do destinatário", {
      recipient_id: linha.id,
      status: novo,
      error: erroDaEscrita.message,
    });
    return "erro";
  }

  if (novo !== "falhou") return "atualizado";

  /**
   * Falhou DEPOIS de cobrada → devolve.
   *
   * A cobrança acontece no aceite; a recusa definitiva vem por webhook. Sem o
   * estorno, o cliente pagaria por mensagem que a Meta admitiu não ter
   * entregue — e é o tipo de erro que ele descobre conferindo o extrato, que é
   * o pior lugar para se descobrir qualquer coisa.
   */
  const preco = Number(linha.preco_cents ?? 0);
  if (preco <= 0) return "atualizado";

  const resultado = await estornarSeCobrada(admin, {
    organizationId: input.organizationId,
    recipientId: linha.id as string,
    precoCents: preco,
  });
  // `sem_debito` e `erro` já foram para o log dentro da função.
  return resultado === "estornado" ? "estornado" : "atualizado";
}

/**
 * Quanto tempo depois do envio o débito do motor já não pode mais chegar.
 *
 * O motor marca a linha `enviada` (com o preço e o `enviado_em`) e só depois
 * debita, na mesma volta, milissegundos depois. Um `failed` que chega nessa
 * janela não acha débito ainda; anular o preço ali deixaria a linha "não
 * cobrada" com o débito entrando logo em seguida, e a varredura (que procura
 * `falhou` com preço) nunca mais acharia o caso. Quinze minutos é folga de
 * sobra: passado isso, sem débito é porque o débito não vem.
 */
const DEBITO_JA_NAO_CHEGA_MS = 15 * 60 * 1000;

/**
 * Devolve o valor de UMA mensagem do disparo, só se ela foi debitada.
 *
 * O motor grava `preco_cents` antes de cobrar. Se o débito falhou, a linha tem
 * preço e a carteira não tem débito: estornar pelo preço daria ao cliente um
 * crédito que ele nunca pagou. Por isso a pergunta "foi cobrada?" vai à
 * carteira, e não à linha, e o que volta é o valor do débito, não o preço.
 *
 * Um caminho só para devolver: o desfecho do webhook chama esta, e quem refaz
 * os estornos que ficaram para trás chama a mesma.
 *
 * - `"estornado"`: o crédito voltou (ou já tinha voltado; o índice único da
 *   carteira segura o repetido). Se a marcação `estornada` falhou, a resposta
 *   continua `"estornado"`: o dinheiro voltou, e a linha se acerta depois.
 * - `"sem_debito"`: não havia o que devolver. Se o envio tem mais de 15
 *   minutos (ou não tem `enviado_em`), o débito já não vem e a linha passa a
 *   dizer "não cobrada" (`preco_cents` nulo), como manda a coluna. Se é
 *   recente, o débito do motor pode estar a caminho: a linha fica `falhou` com
 *   o preço, e a varredura chama esta mesma função de novo mais tarde.
 * - `"erro"`: o banco falhou antes de o dinheiro voltar. A linha fica como
 *   estava (`falhou` com o preço), e o caso vai ao log.
 */
export async function estornarSeCobrada(
  db: SupabaseClient,
  input: { organizationId: string; recipientId: string; precoCents: number },
): Promise<"estornado" | "sem_debito" | "erro"> {
  // Cortesia (preço zero) nunca gera débito: não há o que conferir nem limpar.
  if (input.precoCents <= 0) return "sem_debito";

  const { data: debito, error: erroDoDebito } = await db
    .from("tenant_wallet_ledger")
    .select("id, amount_cents")
    .eq("organization_id", input.organizationId)
    .eq("ref_kind", "broadcast_message")
    .eq("ref_id", input.recipientId)
    .eq("tipo", "debito")
    .maybeSingle();
  if (erroDoDebito) {
    logger.error("[broadcast] não consegui conferir o débito antes do estorno", {
      recipient_id: input.recipientId,
      error: erroDoDebito.message,
    });
    return "erro";
  }

  const agora = new Date().toISOString();

  if (!debito) {
    // Anula o preço só quando o débito já não pode chegar: linha em `falhou`,
    // enviada há mais de 15 minutos ou sem `enviado_em` (o motor grava os dois
    // juntos; sem `enviado_em`, nenhum débito vem). A condição vai no próprio
    // `update` para não decidir em cima de uma leitura que já envelheceu.
    const limite = new Date(Date.now() - DEBITO_JA_NAO_CHEGA_MS).toISOString();
    const { data: anuladas, error: erroDaLimpeza } = await db
      .from("broadcast_recipients")
      .update({ preco_cents: null, atualizado_em: agora })
      .eq("id", input.recipientId)
      .eq("status", "falhou")
      .or(`enviado_em.is.null,enviado_em.lt."${limite}"`)
      .select("id");
    if (erroDaLimpeza) {
      logger.error("[broadcast] falhou sem débito e não consegui limpar o preço", {
        recipient_id: input.recipientId,
        error: erroDaLimpeza.message,
      });
      return "erro";
    }
    if (!anuladas || anuladas.length === 0) {
      logger.warn("[broadcast] falhou sem débito ainda: a varredura confere de novo", {
        recipient_id: input.recipientId,
      });
      return "sem_debito";
    }
    logger.warn("[broadcast] falhou sem débito: nada a devolver", {
      recipient_id: input.recipientId,
    });
    return "sem_debito";
  }

  // Devolve o que foi debitado, não o preço da linha: hoje são o mesmo número
  // (saem do mesmo `preco ?? 0` na mesma volta do motor), mas a regra é "só
  // volta o que foi cobrado", e o débito é o que foi cobrado.
  const devolvido = await estornar(db, { ...input, precoCents: Number(debito.amount_cents) });
  if (!devolvido) {
    logger.error("[broadcast] falhou e NÃO estornou", {
      recipient_id: input.recipientId,
      preco_cents: input.precoCents,
    });
    return "erro";
  }

  // `estornada` é o estado FINAL: diz que falhou E que o dinheiro voltou. Parar
  // em `falhou` deixaria indistinguível "falhou e devolvemos" de "falhou e o
  // cliente pagou" — que é a pergunta que ele faz ao ver o extrato.
  const { error: erroDaMarca } = await db
    .from("broadcast_recipients")
    .update({ status: "estornada", atualizado_em: agora })
    .eq("id", input.recipientId)
    .eq("status", "falhou");
  if (erroDaMarca) {
    logger.error("[broadcast] estornou e não consegui marcar a linha como estornada", {
      recipient_id: input.recipientId,
      error: erroDaMarca.message,
    });
  }
  return "estornado";
}

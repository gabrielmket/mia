import type { SupabaseClient } from "@supabase/supabase-js";

import { lerSaldoDaCarteira, type SaldoLido } from "@/lib/carteira/ler-saldo";
import { deveParar, type QualidadeDoNumero } from "@/lib/broadcast/plano";
import { logger } from "@/lib/logger";

/**
 * O MOTOR DO MIA BROADCAST — manda, cobra, e para quando tem de parar.
 *
 * ── A ordem dos quatro atos, e por que ela não pode trocar ──────────────────
 *
 *   1. RESERVA a linha do destinatário: `pendente` → `enviada`, só se ainda
 *      estiver `pendente` (o `update` filtra pelo estado e devolve a linha)
 *   2. ENVIA (a Meta aceita e devolve um id)
 *   3. COMPLETA a linha com o id da Meta e o preço
 *   4. DEBITA a carteira, apontando para essa linha. Se falhar, a linha volta
 *      a "não cobrada" (`preco_cents` nulo) e a rodada para
 *
 * O porquê da reserva: a pessoa recebe a mensagem NO MÁXIMO uma vez. Antes, o
 * laço lia o próximo `pendente`, enviava e só depois marcava. Se a marca
 * falhasse, a linha continuava `pendente` e a volta seguinte mandava de novo
 * (até 50 vezes na rodada); e duas rodadas ao mesmo tempo liam o mesmo
 * `pendente` e mandavam as duas. Com a reserva, quem não conseguiu reservar
 * não envia: outra rodada pegou a linha antes.
 *
 * O pior caso agora é o processo morrer entre reservar e enviar: uma linha
 * `enviada`, sem `external_id` e sem débito. Uma mensagem a menos, sem
 * cobrança, é melhor que a mesma mensagem repetida para o cliente do cliente.
 *
 * Debitar ANTES de enviar cobraria pelo que não saiu quando a Meta recusasse.
 * Debitar sem marcar a linha deixaria um débito sem a que mensagem ele se
 * refere. E o débito aponta para o id da LINHA (`ref_id`), não para o id da
 * Meta: a linha existe antes do envio, e é o que permite a retentativa saber
 * que aquela mensagem já foi cobrada.
 *
 * ── A idempotência não é do código, é do banco ──────────────────────────────
 *
 * Se o processo morrer entre 1 e 3, a retentativa tenta debitar de novo — e o
 * índice único `(organization_id, ref_kind, ref_id)` da 0244 recusa. O código
 * TRATA essa recusa como sucesso, porque é o que ela significa: já foi cobrada.
 * Um `try/catch` que engolisse tudo cobriria também os erros de verdade; por
 * isso só o código de violação de unicidade passa.
 *
 * ── Uma mensagem por vez, e não um lote grande ──────────────────────────────
 *
 * Cada volta do laço confere se ainda pode continuar. Um lote de 500 enviado
 * antes de reconferir gastaria crédito que acabou na mensagem 30 — e "parou
 * depois de estourar" é pior que devagar.
 */

/** Violação de unicidade no Postgres. É "já foi cobrada", não erro. */
const JA_COBRADA = "23505";

export interface DestinatarioNaFila {
  id: string;
  phone_e164: string;
  valores: Record<string, string>;
  contact_id: string | null;
}

export interface CampanhaEmCurso {
  id: string;
  organization_id: string;
  template_name: string;
  template_language: string;
  valores_padrao: Record<string, string>;
  preco_cents: number | null;
}

export interface DependenciasDoMotor {
  /** Manda de fato. Devolve o id da Meta, ou LANÇA com o motivo. */
  enviar: (input: {
    organizationId: string;
    to: string;
    name: string;
    language: string;
    values: Record<string, string>;
  }) => Promise<string | null>;
  /**
   * Grava o envio na CONVERSA do contato. Opcional na interface, obrigatório na
   * prática: sem ela o disparo sai, cobra e não existe no inbox — e o agente
   * responde a réplica do cliente sem ver o que a provocou.
   *
   * Recebe os VALORES, não o texto pronto: renderizar exige os componentes do
   * template, e o motor não os conhece — nem deve. Quem os tem é o worker, que
   * já os carregou para enviar. Manter a renderização lá evita que o motor
   * ganhe uma segunda régua de template, que divergiria da Meta na primeira
   * mudança.
   *
   * Nunca lança: quando ela roda, a Meta já aceitou e a carteira já debitou —
   * falhar aqui e marcar `falhou` faria a campanha reenviar e cobrar de novo.
   */
  registrar?: (input: {
    contactId: string | null;
    values: Record<string, string>;
    externalId: string | null;
  }) => Promise<void>;
  /** A nota do número agora. Lida uma vez por rodada, não por mensagem. */
  qualidade: () => Promise<QualidadeDoNumero>;
  /** Espaço entre envios, em ms. */
  espacar?: (ms: number) => Promise<void>;
}

export interface ResultadoDaRodada {
  enviadas: number;
  falhas: number;
  cobradoCents: number;
  parou: "saldo_acabou" | "numero_em_risco" | null;
  /**
   * Sobrou alguém na fila? É o que diz se o cron precisa voltar.
   * null = não consegui contar; a rota não conclui.
   */
  restam: number | null;
}

/**
 * O saldo sai do extrato INTEIRO (`lerSaldoDaCarteira`, paginado). O
 * `.limit(100_000)` que estava aqui trazia no máximo 1000 linhas, o teto do
 * PostgREST: a partir da milésima mensagem cobrada, o motor via saldo que não
 * existia e continuava enviando.
 */
async function saldoAtual(db: SupabaseClient, organizationId: string): Promise<SaldoLido> {
  return lerSaldoDaCarteira(db, organizationId);
}

/**
 * O débito de UMA mensagem do disparo, lido na carteira pelo `ref_id`.
 *
 * Quem responde "foi cobrada?" é a carteira, não a linha nem a resposta do
 * `insert` (D23). Uma consulta só para as duas perguntas: o motor, quando o
 * débito volta com erro, e o `estornarSeCobrada`, antes de devolver.
 */
export async function lerDebitoDaMensagem(
  db: SupabaseClient,
  input: { organizationId: string; recipientId: string },
): Promise<{ data: { id: string; amount_cents: number } | null; error: { message: string } | null }> {
  const { data, error } = await db
    .from("tenant_wallet_ledger")
    .select("id, amount_cents")
    .eq("organization_id", input.organizationId)
    .eq("ref_kind", "broadcast_message")
    .eq("ref_id", input.recipientId)
    .eq("tipo", "debito")
    .maybeSingle();
  return {
    data: (data as { id: string; amount_cents: number } | null) ?? null,
    error: error ? { message: error.message } : null,
  };
}

/**
 * Cobra UMA mensagem. Devolve `true` quando o débito ficou de pé (inclusive
 * quando já estava, pela retentativa).
 *
 * O `insert` que volta com erro não prova que o débito não gravou (a resposta
 * pode se perder depois da escrita). Antes de dizer `false`, confere na
 * carteira: se o débito está lá, a mensagem foi cobrada. Só é `false` quando a
 * carteira diz que não tem, ou quando nem a conferência funcionou.
 */
async function cobrar(
  db: SupabaseClient,
  input: { organizationId: string; recipientId: string; precoCents: number; nome: string },
): Promise<boolean> {
  // Cortesia declarada (preço zero) não gera lançamento: uma linha de R$ 0,00
  // por mensagem encheria o extrato do cliente de ruído sem dizer nada.
  if (input.precoCents <= 0) return true;

  const { error } = await db.from("tenant_wallet_ledger").insert({
    organization_id: input.organizationId,
    tipo: "debito",
    amount_cents: input.precoCents,
    ref_kind: "broadcast_message",
    ref_id: input.recipientId,
    note: input.nome,
  });
  if (!error) return true;
  if ((error as { code?: string }).code === JA_COBRADA) return true;

  const { data: debito, error: erroAoConferir } = await lerDebitoDaMensagem(db, input);
  if (debito) {
    logger.warn("[broadcast] o débito voltou com erro, mas está na carteira: conta como cobrada", {
      recipient_id: input.recipientId,
      error: error.message,
    });
    return true;
  }

  logger.error("[broadcast] débito falhou", {
    recipient_id: input.recipientId,
    error: error.message,
    // Duas falhas seguidas (o débito e a conferência): se o débito gravou, a
    // linha fica "não cobrada" com o débito na carteira. Dívida anotada.
    erro_ao_conferir: erroAoConferir?.message ?? null,
  });
  return false;
}

/**
 * Manda o que der desta campanha, até o limite da rodada.
 *
 * O limite existe para o cron não segurar o processo por meia hora — a próxima
 * rodada continua de onde parou, e o estado está todo no banco.
 */
export async function rodarCampanha(
  db: SupabaseClient,
  campanha: CampanhaEmCurso,
  deps: DependenciasDoMotor,
  limiteDaRodada = 50,
): Promise<ResultadoDaRodada> {
  const preco = campanha.preco_cents ?? null;
  const qualidade = await deps.qualidade();

  let enviadas = 0;
  let falhas = 0;
  let cobradoCents = 0;
  let parou: ResultadoDaRodada["parou"] = null;

  /**
   * O saldo é lido UMA vez por rodada, e a rodada desconta dele o que ela mesma
   * cobra.
   *
   * Ele era relido a cada mensagem. Enquanto a leitura trazia no máximo 1000
   * linhas isso custava uma ida ao banco; com o extrato lido INTEIRO
   * (`lerSaldoDaCarteira`), uma carteira de 30 mil lançamentos custaria 30 idas
   * por mensagem, 1.500 por rodada, e a rodada passaria do minuto do cron.
   *
   * O desconto local erra para o lado seguro: crédito ou estorno que entre no
   * meio da rodada só é visto na próxima (um minuto depois), e a rodada nunca
   * enxerga MAIS saldo do que havia quando começou.
   */
  const saldo = await saldoAtual(db, campanha.organization_id);
  if (saldo.erro) {
    // `lerSaldoDaCarteira` não lança: com erro devolve ZERO, e o `deveParar`
    // responderia "saldo_acabou". A rota pausaria a campanha dizendo ao
    // cliente que o saldo acabou, tendo saldo. Não consegui ler não é zero:
    // a rodada sai sem enviar e sem pausar, e o cron volta em um minuto.
    logger.error("[broadcast] não consegui ler o saldo; a rodada não envia", {
      broadcast_id: campanha.id,
      error: saldo.erro,
    });
    return { enviadas: 0, falhas: 0, cobradoCents: 0, parou: null, restam: null };
  }
  let saldoCents = saldo.saldo_cents;

  for (let i = 0; i < limiteDaRodada; i += 1) {
    const motivo = deveParar({
      saldoCents,
      precoPorMensagemCents: preco,
      qualidade,
    });
    if (motivo) {
      parou = motivo;
      break;
    }

    const { data: proximo, error: erroDoProximo } = await db
      .from("broadcast_recipients")
      .select("id, phone_e164, valores, contact_id")
      .eq("broadcast_id", campanha.id)
      .eq("status", "pendente")
      .limit(1)
      .maybeSingle();
    if (erroDoProximo) {
      // A leitura que falha não é "fila vazia": a rodada para, e a contagem
      // abaixo diz se ainda há gente.
      logger.error("[broadcast] não consegui ler o próximo destinatário", {
        broadcast_id: campanha.id,
        error: erroDoProximo.message,
      });
      break;
    }
    if (!proximo) break;

    const alvo = proximo as unknown as DestinatarioNaFila;

    // 1. RESERVA. Só passa a linha que AINDA está `pendente`: se outra rodada
    // reservou entre a leitura e aqui, o `update` não acha nada e esta não envia.
    const agora = new Date().toISOString();
    const { data: reservada, error: erroDaReserva } = await db
      .from("broadcast_recipients")
      .update({ status: "enviada", enviado_em: agora, atualizado_em: agora })
      .eq("id", alvo.id)
      .eq("status", "pendente")
      .select("id")
      .maybeSingle();
    if (erroDaReserva) {
      logger.error("[broadcast] não consegui reservar o destinatário", {
        broadcast_id: campanha.id,
        recipient_id: alvo.id,
        error: erroDaReserva.message,
      });
      break;
    }
    if (!reservada) continue;

    // Os valores do destinatário mandam sobre os da campanha: o nome é dele, o
    // resto (empresa, assunto) costuma ser igual para todo mundo.
    const valores = { ...campanha.valores_padrao, ...(alvo.valores ?? {}) };

    try {
      // 2. ENVIA.
      const externalId = await deps.enviar({
        organizationId: campanha.organization_id,
        to: alvo.phone_e164,
        name: campanha.template_name,
        language: campanha.template_language,
        values: valores,
      });

      // 3. COMPLETA. Se falhar, a mensagem saiu do mesmo jeito e a linha já não
      // é `pendente`: registra, cobra e conta como enviada. Falta só o id.
      const completouEm = new Date().toISOString();
      const { error: erroAoCompletar } = await db
        .from("broadcast_recipients")
        .update({
          external_id: externalId,
          preco_cents: preco ?? 0,
          enviado_em: completouEm,
          atualizado_em: completouEm,
        })
        .eq("id", alvo.id);
      if (erroAoCompletar) {
        logger.error("[broadcast] enviada sem o id da Meta", {
          broadcast_id: campanha.id,
          recipient_id: alvo.id,
          external_id: externalId,
          error: erroAoCompletar.message,
        });
      }

      /**
       * A conversa recebe o envio DEPOIS de marcado e ANTES de cobrar.
       *
       * Depois de marcado porque `enviada` é o fato que o resto deriva; antes de
       * cobrar não importa para o dinheiro (o `cobrar` é idempotente pelo
       * `ref_id`), mas importa para quem olha: se o processo morrer no meio, é
       * melhor existir a mensagem sem a linha de débito do que o contrário —
       * débito sem mensagem é o extrato que ninguém consegue explicar.
       */
      if (deps.registrar) {
        await deps.registrar({
          contactId: alvo.contact_id ?? null,
          values: valores,
          externalId,
        });
      }

      // 4. DEBITA.
      const ok = await cobrar(db, {
        organizationId: campanha.organization_id,
        recipientId: alvo.id,
        precoCents: preco ?? 0,
        nome: `Disparo: ${campanha.template_name}`,
      });
      if (!ok) {
        /**
         * O débito que falha PARA a rodada, e a linha passa a dizer a verdade.
         *
         * Chega aqui só quando a carteira não tem o débito (o `cobrar` confere
         * antes de dizer `false`) ou quando nem a conferência funcionou.
         *
         * A mensagem saiu (a Meta aceitou), então conta como enviada. Mas se a
         * escrita na carteira está falhando, seguir mandaria as outras 49 da
         * rodada sem cobrança: a plataforma paga a Meta e o cliente não paga.
         * E o preço gravado no "completa" diria "cobrada" a quem lê a linha;
         * nulo é "não cobrada", que é o que ela é. Sai com `parou: null`: a
         * rota não pausa, quem resta continua `pendente`, e o cron volta em um
         * minuto (D24).
         */
        const { error: erroAoAnular } = await db
          .from("broadcast_recipients")
          .update({ preco_cents: null, atualizado_em: new Date().toISOString() })
          .eq("id", alvo.id);
        if (erroAoAnular) {
          logger.error("[broadcast] o débito falhou e não consegui anular o preço da linha", {
            broadcast_id: campanha.id,
            recipient_id: alvo.id,
            error: erroAoAnular.message,
          });
        }
        enviadas += 1;
        logger.error("[broadcast] o débito falhou: a rodada para", {
          broadcast_id: campanha.id,
          recipient_id: alvo.id,
        });
        break;
      }
      if (preco && preco > 0) {
        cobradoCents += preco;
        saldoCents -= preco;
      }
      enviadas += 1;
    } catch (err) {
      // Falha NÃO cobra: o débito só acontece depois do aceite da Meta, e este
      // caminho é justamente o de quem não foi aceito.
      const { error: erroAoMarcarFalha } = await db
        .from("broadcast_recipients")
        .update({
          status: "falhou",
          erro: err instanceof Error ? err.message.slice(0, 500) : String(err).slice(0, 500),
          // A reserva gravou a hora; a recusa não foi enviada, então não tem hora.
          enviado_em: null,
          atualizado_em: new Date().toISOString(),
        })
        .eq("id", alvo.id);
      if (erroAoMarcarFalha) {
        // A linha fica `enviada`, sem `external_id` e sem débito: não volta à
        // fila, e ninguém é cobrado pelo que a Meta recusou.
        logger.error("[broadcast] não consegui marcar a recusa da Meta", {
          broadcast_id: campanha.id,
          recipient_id: alvo.id,
          error: erroAoMarcarFalha.message,
        });
      }
      falhas += 1;
    }

    if (deps.espacar) await deps.espacar(200);
  }

  const { count, error: erroDaContagem } = await db
    .from("broadcast_recipients")
    .select("id", { count: "exact", head: true })
    .eq("broadcast_id", campanha.id)
    .eq("status", "pendente");
  if (erroDaContagem) {
    // Contagem que falha não é fila vazia: `restam: 0` faria a rota concluir a
    // campanha com gente pendente, e ninguém retomaria.
    logger.error("[broadcast] não consegui contar quem resta na fila", {
      broadcast_id: campanha.id,
      error: erroDaContagem.message,
    });
  }

  return {
    enviadas,
    falhas,
    cobradoCents,
    parou,
    restam: erroDaContagem ? null : (count ?? 0),
  };
}

/**
 * Devolve o crédito de uma mensagem que foi cobrada e depois falhou.
 *
 * É lançamento novo, e não apagar o débito: extrato que se edita não é extrato,
 * e o cliente precisa VER que cobramos e devolvemos. `ref_id` diferente do
 * débito (sufixo `:estorno`) para os dois caberem no índice único — sem isso o
 * estorno colidiria com o débito que ele está desfazendo.
 */
export async function estornar(
  db: SupabaseClient,
  input: { organizationId: string; recipientId: string; precoCents: number },
): Promise<boolean> {
  if (input.precoCents <= 0) return true;
  const { error } = await db.from("tenant_wallet_ledger").insert({
    organization_id: input.organizationId,
    tipo: "estorno",
    amount_cents: input.precoCents,
    ref_kind: "broadcast_message",
    ref_id: `${input.recipientId}:estorno`,
    note: "Estorno de mensagem que não foi entregue",
  });
  if (!error) return true;
  if ((error as { code?: string }).code === JA_COBRADA) return true;
  logger.error("[broadcast] estorno falhou", {
    recipient_id: input.recipientId,
    error: error.message,
  });
  return false;
}

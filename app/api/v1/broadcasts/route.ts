/**
 * /api/v1/broadcasts — as campanhas do MIA Broadcast.
 *
 * GET  → lista, com o andamento de cada uma somado das LINHAS (nunca de um
 *        contador próprio, que divergiria da soma no primeiro erro).
 * POST → cria a campanha já com a lista montada, peneirada e conferida contra
 *        o saldo. Nasce em `rascunho`: criar não dispara, e essa separação é o
 *        que permite ver quantos ficaram de fora antes de gastar.
 *
 * Atrás do módulo MIA Broadcast: crédito só existe para gastar aqui, e a rota
 * recusa para quem não contratou — o menu esconde, mas esconder não é recusar.
 */
import { randomUUID } from "node:crypto";

import { type NextRequest } from "next/server";
import { ok, fail } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { contarAndamento } from "@/lib/broadcast/andamento";
import { criarBroadcastSchema } from "@/lib/broadcast/esquemas";
import { peneirar, podeComecar, type ContatoParaDisparo } from "@/lib/broadcast/plano";
import { lerSaldoDaCarteira } from "@/lib/carteira/ler-saldo";
import { nomeDoContato } from "@/lib/contacts/rotulo-do-contato";
import { quemEntraNaLista } from "@/lib/broadcast/quem-entra-na-lista";
import { traduzir } from "@/lib/i18n/dicionario";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { logger } from "@/lib/logger";
import { moduloLiberado } from "@/lib/modulos/liberacao";
import { createAdminClient } from "@/lib/supabase/admin";
// FORK MIA (.90): o preço por mensagem do plano (docs/fork/jornada-de-assinatura.md).
import { precoPorMensagemDaEmpresa } from "@/lib/planos-mia/preco-por-mensagem";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

// MIA-552: o contrato mora em lib/broadcast/esquemas.ts, o mesmo que o MCP de plataforma usa.
const criarSchema = criarBroadcastSchema;

export async function GET(_req: NextRequest): Promise<Response> {
  const requestId = randomUUID();
  const authz = await requireRole("agent", { requestId, resource: "broadcasts" });
  if (!authz.ok) return authz.response;
  const db = await createClient();

  if (!(await moduloLiberado(db, authz.org.orgId, "disparador"))) {
    return fail("forbidden", "Módulo não contratado.", 403, { requestId });
  }

  const { data: campanhas, error } = await db
    .from("broadcasts")
    .select(
      "id, nome, template_name, template_language, status, preco_cents, agendado_para, iniciado_em, concluido_em, motivo_da_parada, created_at",
    )
    .eq("organization_id", authz.org.orgId)
    .order("created_at", { ascending: false })
    .limit(100);
  if (error) return fail("query_failed", error.message, 500, { requestId });

  // O andamento sai das LINHAS, e não de um contador na campanha (que divergiria
  // da realidade no primeiro envio que falhasse fora do caminho feliz). Mas as
  // linhas são CONTADAS no banco, por campanha e por estado: trazê-las com
  // `.limit(200_000)` e contar aqui devolvia no máximo 1000 (o teto do
  // PostgREST), e uma campanha de 3.000 aparecia com "1.000 na lista".
  const ids = (campanhas ?? []).map((c) => c.id as string);
  const andamento = await contarAndamento(db, authz.org.orgId, ids);
  if (!andamento.ok) return fail("query_failed", andamento.erro, 500, { requestId });
  const porCampanha = andamento.porCampanha;

  return ok(
    {
      campanhas: (campanhas ?? []).map((c) => ({
        ...c,
        andamento: porCampanha.get(c.id as string) ?? { total: 0 },
      })),
    },
    { requestId },
  );
}

/**
 * FORK MIA (D25, MIA-845): a leitura que falhou responde 500 e não cria nada.
 *
 * Sem isto, o banco que falha virava veredicto no rascunho: o saldo não lido vinha
 * zero e a resposta dizia `saldo_insuficiente` (a pessoa ia comprar um crédito que
 * não falta); o preço combinado não lido caía no do plano ou em "sem preço"; o
 * modelo não lido virava "não aprovado". A frase é a de hoje.
 */
function leituraFalhou(
  requestId: string,
  leitura: "saldo" | "preco" | "modelo",
  error: { message?: string; code?: string } | string,
): Response {
  logger.error("[broadcast] leitura falhou ao criar", {
    request_id: requestId,
    leitura,
    error:
      typeof error === "string"
        ? error.slice(0, 300)
        : `${error.code ?? "sem_codigo"}: ${(error.message ?? "").slice(0, 300)}`,
  });
  return fail("db_error", "Falha ao criar a campanha.", 500, { requestId });
}

export async function POST(req: NextRequest): Promise<Response> {
  const bloqueioDeSuporte = await requireSupportWrite();
  if (bloqueioDeSuporte) return bloqueioDeSuporte;

  const requestId = randomUUID();
  // `manager`: cada mensagem custa dinheiro do cliente, e quem atende não
  // decide gastar.
  const authz = await requireRole("manager", { requestId, resource: "broadcasts" });
  if (!authz.ok) return authz.response;

  const db = await createClient();
  if (!(await moduloLiberado(db, authz.org.orgId, "disparador"))) {
    return fail("forbidden", "Módulo não contratado.", 403, { requestId });
  }

  let corpo: unknown;
  try {
    corpo = await req.json();
  } catch {
    return fail("validation_failed", "Corpo inválido.", 422, { requestId });
  }
  const parsed = criarSchema.safeParse(corpo);
  if (!parsed.success) {
    return fail("validation_failed", "Campanha inválida.", 422, {
      requestId,
      details: parsed.error.flatten(),
    });
  }
  const dados = parsed.data;

  // ---- o template precisa estar APROVADO -----------------------------------
  const { data: template, error: erroDoModelo } = await db
    .from("meta_templates")
    .select("status")
    .eq("organization_id", authz.org.orgId)
    .eq("name", dados.template_name)
    .eq("language", dados.template_language)
    .maybeSingle();
  // FORK MIA (D25, MIA-845): o modelo não lido não é "modelo não aprovado".
  if (erroDoModelo) return leituraFalhou(requestId, "modelo", erroDoModelo);

  // ---- a lista -------------------------------------------------------------
  const lista = await quemEntraNaLista(db, authz.org.orgId, {
    tags: dados.tags,
    etapas: dados.etapas,
    funil: dados.funil,
  });
  if (!lista.ok) {
    // Lista acima do teto não é falha do banco: é pedido que tem de ser
    // dividido. Recusa AQUI, antes de existir disparo, com a frase que a tela
    // mostra como veio. O que não pode é a lista sair cortada e a tela dizer
    // que foi tudo.
    if (lista.acimaDoTeto) {
      return fail("validation_failed", traduzir(lista.erro, authz.user.idioma), 422, { requestId });
    }
    return fail("query_failed", lista.erro, 500, { requestId });
  }
  const contatos = lista.contatos;

  // O nome que vai na mensagem é o de `nomeDoContato`: o que o operador
  // escolheu antes do perfil do WhatsApp, e nunca um identificador técnico
  // (`Contato 5431@lid`) — este texto chega ao CLIENTE.
  const peneira = peneirar((contatos ?? []) as ContatoParaDisparo[], (c) =>
    dados.variavel_do_nome
      ? { [dados.variavel_do_nome]: nomeDoContato(c) ?? "tudo bem" }
      : {},
  );

  // ---- cabe no saldo? ------------------------------------------------------
  // FORK MIA: o saldo sai do extrato INTEIRO (`lerSaldoDaCarteira`, paginado).
  // O `.limit(100_000)` que estava aqui trazia no máximo 1000 linhas.
  const [saldoLido, { data: preco, error: erroDoPreco }] = await Promise.all([
    lerSaldoDaCarteira(db, authz.org.orgId),
    db
      .from("tenant_broadcast_pricing")
      .select("preco_por_mensagem_cents")
      .eq("organization_id", authz.org.orgId)
      .maybeSingle(),
  ]);
  // FORK MIA (D25, MIA-845): antes do veredicto e do `insert`. O saldo não lido vem zero, e
  // no lugar do 500 o rascunho diria "saldo insuficiente": a pessoa compraria um crédito que
  // não falta. `saldoLido.truncado` segue como está, só com o log da carteira.
  if (saldoLido.erro) return leituraFalhou(requestId, "saldo", saldoLido.erro);
  if (erroDoPreco) return leituraFalhou(requestId, "preco", erroDoPreco);
  const saldo = saldoLido.saldo_cents;
  // FORK MIA (.90): sem preço combinado com a empresa, vale o do plano dela
  // (lib/planos-mia/preco-por-mensagem.ts). Sem nenhum dos dois, recusa, como sempre.
  const precoCents = (
    await precoPorMensagemDaEmpresa(
      createAdminClient(),
      authz.org.orgId,
      preco?.preco_por_mensagem_cents === null || preco?.preco_por_mensagem_cents === undefined
        ? null
        : Number(preco.preco_por_mensagem_cents),
    )
  ).cents;

  const veredicto = podeComecar({
    destinatarios: peneira.enviar.length,
    saldoCents: saldo,
    precoPorMensagemCents: precoCents,
    templateAprovado: template?.status === "APPROVED",
    temCanal: true, // o motor confere de novo na hora; aqui é só o aviso cedo
    qualidade: "UNKNOWN",
  });

  // ---- grava ---------------------------------------------------------------
  const admin = createAdminClient();
  const { data: campanha, error: erroCampanha } = await admin
    .from("broadcasts")
    .insert({
      organization_id: authz.org.orgId,
      nome: dados.nome,
      template_name: dados.template_name,
      template_language: dados.template_language,
      valores_padrao: dados.valores_padrao,
      status: "rascunho",
      preco_cents: precoCents,
      created_by: authz.user.id,
    })
    .select("id")
    .single();
  if (erroCampanha || !campanha) {
    return fail("db_error", "Falha ao criar a campanha.", 500, { requestId });
  }

  if (peneira.enviar.length > 0) {
    // Em blocos: uma lista de 50 mil numa tacada estoura o limite do PostgREST.
    for (let i = 0; i < peneira.enviar.length; i += 500) {
      const bloco = peneira.enviar.slice(i, i + 500).map((d) => ({
        organization_id: authz.org.orgId,
        broadcast_id: campanha.id,
        contact_id: d.contactId,
        phone_e164: d.phoneE164,
        valores: d.valores,
      }));
      const { error: erroDoBloco } = await admin.from("broadcast_recipients").insert(bloco);
      if (erroDoBloco) {
        // Um bloco que não entra deixaria o disparo com MENOS gente do que a
        // resposta diz, e ninguém perceberia. Desfaz o que entrou e o próprio
        // disparo (é rascunho, nada saiu), e diz que não criou.
        logger.error("[broadcast] bloco de destinatários recusado: disparo desfeito", {
          request_id: requestId,
          broadcast_id: campanha.id,
          bloco: i,
          detalhe: erroDoBloco.message?.slice(0, 300) ?? null,
        });
        await admin.from("broadcast_recipients").delete().eq("broadcast_id", campanha.id);
        await admin.from("broadcasts").delete().eq("id", campanha.id);
        return fail(
          "db_error",
          traduzir("Não consegui gravar a lista de destinatários, e o disparo não foi criado. Tente de novo.", authz.user.idioma),
          500,
          { requestId },
        );
      }
    }
  }

  void audit({
    action: "broadcast.criado",
    actorUserId: authz.user.id,
    organizationId: authz.org.orgId,
    requestId,
    metadata: {
      broadcast_id: campanha.id,
      destinatarios: peneira.enviar.length,
      template: dados.template_name,
      // FORK MIA (.97): a pergunta que produziu a lista e quem ficou de fora. Sem
      // isto, um "0 destinatários" de ontem não tem como ser explicado hoje.
      filtro: { etiquetas: dados.tags, etapas: dados.etapas, ...(dados.funil ? { funil: dados.funil } : {}) },
      fora: {
        sem_telefone: peneira.semTelefone,
        repetidos: peneira.repetidos,
        pediram_para_sair: peneira.semConsentimento,
        pessoais: peneira.pessoais,
        sem_negocio_na_etapa: lista.semNegocioNaEtapa ?? 0,
      },
    },
  });

  return ok(
    {
      id: campanha.id,
      destinatarios: peneira.enviar.length,
      // A peneira vai INTEIRA para a tela: lista que encolhe sem explicação
      // parece defeito do sistema, e cada número aqui é informação sobre a base.
      fora: {
        sem_telefone: peneira.semTelefone,
        repetidos: peneira.repetidos,
        pediram_para_sair: peneira.semConsentimento,
        pessoais: peneira.pessoais,
        // FORK MIA (.97): a etiqueta achou a pessoa, e a etapa a tirou.
        sem_negocio_na_etapa: lista.semNegocioNaEtapa ?? 0,
      },
      pode_disparar: veredicto.pode,
      motivo: veredicto.motivo,
      falta_cents: veredicto.trava?.falta_cents ?? null,
      custo_estimado_cents: precoCents === null ? null : precoCents * peneira.enviar.length,
    },
    { requestId },
  );
}

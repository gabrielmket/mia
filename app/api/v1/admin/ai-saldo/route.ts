/**
 * SALDO DO PROVEDOR DE IA — quanto ainda tem, e até quando dura.
 *
 * O painel de plataforma respondia "quanto foi consumido" e deixava sem resposta
 * a pergunta que para a operação: quando o crédito acaba, a chave continua
 * válida e a chamada volta recusada — o sintoma chega como "a IA parou de
 * responder", sem dizer por quê.
 *
 * O saldo nunca é gravado. Ele é DERIVADO, e por isso não envelhece:
 *
 *   saldo = última LEITURA + RECARGAS depois dela − consumo de `llm_calls` desde a leitura
 *
 * `leitura` é "fui na conta do provedor e o saldo era este". Ela reancora tudo e
 * absorve a diferença acumulada (uso fora do CRM, a aproximação da tarifa de
 * cache, arredondamento). A diferença entre o que o painel calculava e o que a
 * leitura encontrou é, ela mesma, a medida de quanto a nossa medição erra.
 *
 * Sem nenhuma leitura registrada não há saldo — e a resposta diz isso em vez de
 * chutar zero, que se leria como "acabou".
 *
 * Auth: admin de plataforma. Dinheiro do provedor é da instalação, nunca do
 * tenant (ver `lib/ai/custo-e-da-plataforma.ts`).
 */
import { randomUUID } from "node:crypto";

import { type NextRequest } from "next/server";
import { z } from "zod";

import { ok, fail } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { falhaDaEscritaDePlatformAdmin, requirePlatformAdminEscrita, requirePlatformAdmin } from "@/lib/auth/requirePlatformAdmin";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { createAdminClient } from "@/lib/supabase/admin";
import { lerConsumoDeIa } from "@/lib/ai/custo/consumo-de-ia";
import { derivarSaldo } from "@/lib/ai/custo/saldo";
import { instanteNaoEstaNoFuturo } from "@/lib/ai/custo/dia-do-lancamento";
import { diaDaCotacao, FONTE_MANUAL, PISO_DA_COTACAO, TETO_DA_COTACAO } from "@/lib/ai/custo/cotacao";

export const dynamic = "force-dynamic";

const DIAS_DA_MEDIA = 30;

const lancamentoSchema = z.object({
  tipo: z.enum(["recarga", "leitura"]),
  // Em DÓLAR, que é a moeda em que o provedor cobra. O real aparece na tela
  // pela cotação declarada, e nunca é gravado aqui.
  amount_usd: z.number().finite().min(0).max(1_000_000),
  // Quanto saiu em REAIS: com o valor em dólar, dá a taxa efetiva paga — IOF e
  // spread do banco dentro, medidos em vez de estimados. Só faz sentido em recarga.
  amount_brl: z.number().finite().min(0).max(10_000_000).optional(),
  occurred_at: z
    .string()
    .datetime()
    .refine((v) => instanteNaoEstaNoFuturo(v), {
      message: "A data do lançamento não pode estar no futuro.",
    })
    .optional(),
  note: z.string().trim().max(200).optional(),
});

// A faixa é a do banco (`platform_fx_rates_valor_check`): fora dela, a recusa é
// o 422 desta rota, e não o 500 do CHECK.
const cotacaoSchema = z.object({
  usd_brl: z.number().finite().gt(PISO_DA_COTACAO).lt(TETO_DA_COTACAO),
  cotado_em: z
    .string()
    .datetime()
    .refine((v) => instanteNaoEstaNoFuturo(v), {
      message: "A data da cotação não pode estar no futuro.",
    })
    .optional(),
});

interface Lancamento {
  id: string;
  tipo: "recarga" | "leitura";
  amount_usd: number;
  /** Só em recarga, e só quando informado: é o que revela IOF e spread. */
  amount_brl: number | null;
  occurred_at: string;
  note: string | null;
}

async function exigirPlataforma(requestId: string) {
  try {
    return { ok: true as const, ctx: await requirePlatformAdmin() };
  } catch (err) {
    // v1.88 (#3207): a recusa nomeada do guarda (`mfa_required`) chega como ela é; o
    // resto (quem não é da plataforma) segue no 403 `forbidden` de antes.
    return { ok: false as const, resposta: falhaDaEscritaDePlatformAdmin(err, requestId) };
  }
}

/**
 * FORK MIA — a ESCRITA desta rota exige scope `full` e MFA em dia (upstream
 * 1.70, `requirePlatformAdminEscrita`): o acesso só de leitura ao painel de
 * plataforma (`support_readonly`) lê e não muda nada.
 */
async function exigirPlataformaParaEscrever(requestId: string) {
  try {
    return { ok: true as const, ctx: await requirePlatformAdminEscrita() };
  } catch (err) {
    return { ok: false as const, resposta: falhaDaEscritaDePlatformAdmin(err, requestId) };
  }
}

export async function GET(_req: NextRequest) {
  const requestId = randomUUID();
  const acessoDaPlataforma = await exigirPlataforma(requestId);
  if (!acessoDaPlataforma.ok) return acessoDaPlataforma.resposta;

  const admin = createAdminClient();

  const { data: linhas, error } = await admin
    .from("platform_ai_ledger")
    .select("id, tipo, amount_usd, amount_brl, occurred_at, note")
    .order("occurred_at", { ascending: false })
    .limit(100);
  if (error) return fail("db_error", "Falha ao ler os lançamentos.", 500, { requestId });

  const lancamentos: Lancamento[] = (linhas ?? []).map((l) => ({
    id: l.id as string,
    tipo: l.tipo as "recarga" | "leitura",
    amount_usd: Number(l.amount_usd),
    amount_brl: l.amount_brl === null || l.amount_brl === undefined ? null : Number(l.amount_brl),
    occurred_at: l.occurred_at as string,
    note: (l.note as string | null) ?? null,
  }));

  // A leitura mais recente é a âncora; só o intervalo dela precisa de consulta.
  const leituraMaisNova = lancamentos.find((l) => l.tipo === "leitura") ?? null;

  // Consumo desde a leitura: a mesma fonte das telas (`llm_calls`), em centavos
  // de dólar. Sem leitura não há intervalo — e não há saldo.
  //
  // Ritmo dos últimos 30 dias, para dizer "dura até". Média sobre o período
  // inteiro, e não sobre os dias COM uso: o crédito acaba por calendário.
  //
  // As duas somas saem de UMA leitura paginada (`lerConsumoDeIa`). Os dois
  // `.limit(100_000)` que estavam aqui traziam no máximo 1000 linhas cada, o
  // teto do PostgREST, e o consumo saía de um recorte.
  const desde = new Date(Date.now() - DIAS_DA_MEDIA * 24 * 60 * 60 * 1000).toISOString();
  const consumo = await lerConsumoDeIa(admin, {
    desdeLeitura: leituraMaisNova?.occurred_at ?? null,
    desdeJanela: desde,
  });
  const consumoDesdeLeituraUsd = consumo.consumoDesdeLeituraUsd;
  const consumo30dUsd = consumo.consumoDaJanelaUsd;
  const mediaDiariaUsd = consumo30dUsd / DIAS_DA_MEDIA;

  const derivado = derivarSaldo({ lancamentos, consumoDesdeLeituraUsd, mediaDiariaUsd });

  const { data: cotacaoRow } = await admin
    .from("platform_ai_custo")
    .select("usd_brl, cotado_em")
    .eq("id", 1)
    .maybeSingle();

  // Quantas linhas do período ainda estão sem preço: é o que diz se este número
  // pode ser lido como a conta inteira ou só como um piso dela.
  const { count: semPreco } = await admin
    .from("llm_calls")
    .select("id", { count: "exact", head: true })
    .is("cost_cents", null)
    .gte("created_at", desde);

  return ok(
    {
      saldo_usd: derivado.saldoUsd,
      leitura: derivado.leitura,
      recargas_desde_leitura_usd: derivado.recargasDesdeLeituraUsd,
      consumo_desde_leitura_usd: consumoDesdeLeituraUsd,
      media_diaria_usd: mediaDiariaUsd,
      consumo_30d_usd: consumo30dUsd,
      dias_restantes: derivado.diasRestantes,
      dura_ate: derivado.duraAte,
      lancamentos,
      cotacao: cotacaoRow?.usd_brl
        ? { usd_brl: Number(cotacaoRow.usd_brl), cotado_em: (cotacaoRow.cotado_em as string) ?? null }
        : null,
      chamadas_sem_preco: semPreco ?? 0,
      // O consumo desde a leitura não cobre o intervalo inteiro (teto de
      // leitura, ou falha): o saldo real é menor que o mostrado, e a tela avisa.
      consumo_parcial: consumo.desdeLeituraParcial,
      // O consumo dos 30 dias não coube: a média diária está subestimada e o
      // crédito acaba antes do "dura até" mostrado.
      ritmo_parcial: consumo.janelaParcial,
    },
    { requestId },
  );
}

export async function POST(req: NextRequest) {
  const bloqueioDeSuporte = await requireSupportWrite();
  if (bloqueioDeSuporte) return bloqueioDeSuporte;

  const requestId = randomUUID();
  const escrita = await exigirPlataformaParaEscrever(requestId);
  if (!escrita.ok) return escrita.resposta;
  const ctx = escrita.ctx;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return fail("validation_failed", "Corpo inválido.", 422, { requestId });
  }
  const parsed = lancamentoSchema.safeParse(body);
  if (!parsed.success) {
    return fail("validation_failed", "Lançamento inválido.", 422, {
      requestId,
      details: parsed.error.flatten(),
    });
  }

  const admin = createAdminClient();
  const { data, error } = await admin
    .from("platform_ai_ledger")
    .insert({
      tipo: parsed.data.tipo,
      amount_usd: parsed.data.amount_usd,
      amount_brl: parsed.data.tipo === "recarga" ? (parsed.data.amount_brl ?? null) : null,
      occurred_at: parsed.data.occurred_at ?? new Date().toISOString(),
      note: parsed.data.note ?? null,
      created_by: ctx.user.id,
    })
    .select("id, tipo, amount_usd, amount_brl, occurred_at, note")
    .single();
  if (error || !data) return fail("db_error", "Falha ao registrar o lançamento.", 500, { requestId });

  void audit({
    action: "platform_admin.ai_saldo_lancado",
    actorUserId: ctx.user.id,
    actingAsPlatformAdmin: true,
    bypassedRls: true,
    requestId,
    // Valor entra no audit de propósito: é dinheiro, e quem confere a conta
    // depois precisa saber o que foi lançado, por quem e quando.
    metadata: { tipo: parsed.data.tipo, amount_usd: parsed.data.amount_usd, id: data.id },
  });

  return ok(data, { requestId });
}

export async function PATCH(req: NextRequest) {
  const bloqueioDeSuporte = await requireSupportWrite();
  if (bloqueioDeSuporte) return bloqueioDeSuporte;

  const requestId = randomUUID();
  const escrita = await exigirPlataformaParaEscrever(requestId);
  if (!escrita.ok) return escrita.resposta;
  const ctx = escrita.ctx;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return fail("validation_failed", "Corpo inválido.", 422, { requestId });
  }
  const parsed = cotacaoSchema.safeParse(body);
  if (!parsed.success) {
    return fail("validation_failed", "Cotação inválida.", 422, {
      requestId,
      details: parsed.error.flatten(),
    });
  }

  const admin = createAdminClient();
  const agora = new Date();
  const cotadoEm = parsed.data.cotado_em ?? agora.toISOString();
  const dia = diaDaCotacao(new Date(cotadoEm));

  // 1. O DIA, que é o que toda conversão em real lê (`platform_fx_rates`, cada dia
  //    pela cotação dele). Com `fonte: manual`, o cron não o desfaz; no dia
  //    seguinte, a linha é outra e a automática volta. Gravar só o espelho, como
  //    era, mudava o "Em uso" da tela e nenhum total, e o cron o apagava em até 6 h.
  const { error: erroDoDia } = await admin
    .from("platform_fx_rates")
    .upsert(
      { dia, usd_brl: parsed.data.usd_brl, fonte: FONTE_MANUAL, capturado_em: agora.toISOString() },
      { onConflict: "dia" },
    );
  if (erroDoDia) return fail("db_error", "Falha ao gravar a cotação.", 500, { requestId });

  // 2. O ESPELHO (`platform_ai_custo`), que é o que a tela mostra como "a mais
  //    recente". Só anda para a frente: a correção de um dia passado vale para
  //    aquele dia, e não troca a cotação de hoje.
  const { data: espelho, error: erroDoEspelho } = await admin
    .from("platform_ai_custo")
    .select("cotado_em")
    .eq("id", 1)
    .maybeSingle();
  if (erroDoEspelho) return fail("db_error", "Falha ao gravar a cotação.", 500, { requestId });
  const cotadoDoEspelho = espelho?.cotado_em ? Date.parse(espelho.cotado_em as string) : NaN;
  const espelhoAnda = !Number.isFinite(cotadoDoEspelho) || Date.parse(cotadoEm) >= cotadoDoEspelho;
  if (espelhoAnda) {
    const { error } = await admin.from("platform_ai_custo").upsert(
      {
        id: 1,
        usd_brl: parsed.data.usd_brl,
        cotado_em: cotadoEm,
        updated_by: ctx.user.id,
      },
      { onConflict: "id" },
    );
    if (error) return fail("db_error", "Falha ao gravar a cotação.", 500, { requestId });
  }

  void audit({
    action: "platform_admin.ai_cotacao_definida",
    actorUserId: ctx.user.id,
    actingAsPlatformAdmin: true,
    bypassedRls: true,
    requestId,
    metadata: { usd_brl: parsed.data.usd_brl, dia },
  });

  return ok({ usd_brl: parsed.data.usd_brl, dia }, { requestId });
}

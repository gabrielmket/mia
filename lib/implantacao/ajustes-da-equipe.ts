/**
 * FORK MIA (MIA-605, dívida 25) · AJUSTAR A EQUIPE DE UM CLIENTE DEPOIS DO
 * CONVITE: trocar o papel de quem já é membro, cancelar um convite pendente,
 * revogar o acesso de uma pessoa e devolver o acesso de quem foi revogado.
 *
 * ── Por que entrou no MCP ─────────────────────────────────────────────────
 *
 * O convite já era ferramenta (`plataforma_convidar_pessoas`), e o primeiro dia
 * de uma implantação erra nele: e-mail com letra trocada, o dono convidado como
 * atendente, a recepcionista que não fica. A descrição do convite mandava uma
 * pessoa consertar na tela Equipe. Agora o conserto anda no mesmo token.
 *
 * ── As rotas que isto espelha ─────────────────────────────────────────────
 *
 *  - `PATCH /api/v1/team/[user_id]` (e o apelido `.../role`), lógica em
 *    `app/api/v1/team/[user_id]/_shared.ts`: membro revogado não troca de papel,
 *    o último admin não é rebaixado, `invalidarUsuario` antes e depois do
 *    update, trilha `team.role_changed`;
 *  - `POST /api/v1/team/invites/[id]/revoke`: convite aceito é recusado,
 *    revogado de novo responde "já estava", trilha `member.invite_revoked`;
 *  - `POST /api/v1/team/[user_id]/revoke`: não revoga quem age (aqui, o autor
 *    do token), não revoga o último admin, lista as conversas abertas da pessoa
 *    (o gatilho do banco as devolve à fila), apaga as inscrições de push dela
 *    na empresa, grava `conversation.released` e a linha do tempo de cada
 *    conversa e a trilha `member.revoked`;
 *  - `POST /api/v1/team/[user_id]/reactivate`: só desfaz a revogação, com o
 *    papel que a pessoa tinha; o limite de assentos do plano (PT402) volta como
 *    recusa com a frase da rota; trilha `member.reactivated`.
 *
 * As quatro estão na cerca dos espelhos (`mcp-de-implantacao-espelhos.test.ts`):
 * mudou a rota, alguém relê isto.
 *
 * ── O que o MCP acrescenta ────────────────────────────────────────────────
 *
 *  - TIRAR ACESSO PEDE CONFIRMAÇÃO na entrada (`confirmar_tirar_acesso: true`),
 *    como apagar setor e grupo de respostas: sem ela, nada é gravado e a recusa
 *    diz quem perderia o acesso e quantas conversas voltariam para a fila.
 *  - A pessoa é achada pelo e-mail (ou pelo id), como em todo o MCP; o convite,
 *    pelo e-mail.
 *  - Pedido igual ao estado responde `ja_estava` sem escrever nem auditar.
 *  - Tudo é conferido antes da primeira escrita: uma recusa não deixa metade do
 *    pedido gravado. A exceção é o limite de assentos do plano, que o banco
 *    confere a cada acesso devolvido: por isso `reativar` grava primeiro, e a
 *    recusa dele para o resto do pedido.
 *  - As trilhas levam `via: "mcp_plataforma"`.
 *
 * A empresa de demonstração vale como qualquer outra: nada aqui manda mensagem.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { audit } from "@/lib/audit";
import { invalidarUsuario } from "@/lib/auth/cache-curto";
import { traduzirLimiteDoPlano } from "@/lib/cobranca/limites";
import { registrarTrocaDeComando } from "@/lib/inbox/atividade-de-comando";
import { logger } from "@/lib/logger";
import { Recusa } from "@/lib/mcp-plataforma/recusa";
import { ROLES } from "@/lib/schemas/team";
import { statusConvite, type ConviteDeTime } from "@/lib/team/convites";

import type { Implantacao } from "./base";

/** Quantas pessoas (ou convites) cada lista do pedido aceita. O mesmo teto do convite. */
export const TETO_DE_AJUSTES = 20;

/** Os estados de conversa que a rota de revogar devolve à fila. */
const CONVERSA_ABERTA = ["open", "pending", "claimed", "ai_handling"] as const;

export interface PedidoDeAjusteDaEquipe {
  papeis?: Array<{ pessoa: string; papel: string }>;
  cancelar_convites?: string[];
  revogar?: string[];
  reativar?: string[];
  confirmar_tirar_acesso?: boolean;
}

export type DesfechoDoAjuste =
  | "trocou_papel"
  | "cancelou_convite"
  | "revogou"
  | "reativou"
  | "ja_estava";

export interface AjusteFeito {
  acao: "papel" | "cancelar_convite" | "revogar" | "reativar";
  pessoa: string;
  desfecho: DesfechoDoAjuste;
  papel?: string;
  papel_anterior?: string;
  conversas_devolvidas_a_fila?: number;
}

interface Vinculo {
  id: string;
  user_id: string;
  role: string;
  revoked_at: string | null;
  email: string | null;
}

async function lerVinculos(admin: SupabaseClient, orgId: string): Promise<Vinculo[]> {
  const { data, error } = await admin
    .from("user_organizations")
    .select("id, user_id, role, revoked_at")
    .eq("organization_id", orgId);
  if (error) throw new Error(`não consegui ler a equipe: ${error.message}`);
  const linhas = (data ?? []) as Array<Omit<Vinculo, "email">>;
  return Promise.all(
    linhas.map(async (v) => {
      let email: string | null = null;
      try {
        const { data: usuario } = await admin.auth.admin.getUserById(v.user_id);
        email = usuario?.user?.email?.trim().toLowerCase() ?? null;
      } catch {
        // Sem o e-mail, a pessoa ainda é achada pelo id.
      }
      return { ...v, email };
    }),
  );
}

function acharVinculo(vinculos: Vinculo[], referencia: string, campo: string): Vinculo {
  const ref = referencia.trim().toLowerCase();
  const achado = vinculos.find((v) => v.user_id === ref || v.email === ref);
  if (achado) return achado;
  const lista = vinculos.map((v) => `${v.email ?? v.user_id}${v.revoked_at ? " (revogado)" : ""}`);
  throw new Recusa(
    `${campo}: «${referencia}» não faz parte da equipe desta organização. ` +
      (lista.length > 0 ? `A equipe é: ${lista.join(", ")}. ` : "") +
      "Quem ainda não aceitou o convite não é membro: o convite pendente se cancela em `cancelar_convites`. Nada foi gravado.",
  );
}

function nomeDe(v: Vinculo): string {
  return v.email ?? v.user_id;
}

/** Quantos admins ativos sobram se `saem` deixarem de ser admin ativo. */
function adminsQueSobram(vinculos: Vinculo[], saem: ReadonlySet<string>): number {
  return vinculos.filter((v) => v.role === "admin" && !v.revoked_at && !saem.has(v.user_id)).length;
}

async function conversasAbertasDe(c: Implantacao, userId: string): Promise<Array<{ id: string; contact_id: string | null }>> {
  const { data, error } = await c.admin
    .from("conversations")
    .select("id, contact_id")
    .eq("organization_id", c.orgId)
    .eq("assigned_to_user_id", userId)
    .in("status", [...CONVERSA_ABERTA]);
  if (error) throw new Error(`não consegui ler as conversas da pessoa: ${error.message}`);
  return (data ?? []) as Array<{ id: string; contact_id: string | null }>;
}

async function lerConvites(c: Implantacao): Promise<ConviteDeTime[]> {
  const { data, error } = await c.admin
    .from("team_invites")
    .select(
      "id, organization_id, email, role, interface_settings, invited_by, inviter_name, email_dispatched, created_at, last_sent_at, resend_count, expires_at, accepted_at, revoked_at",
    )
    .eq("organization_id", c.orgId)
    .order("created_at", { ascending: false });
  if (error) throw new Error(`não consegui ler os convites: ${error.message}`);
  return (data ?? []) as ConviteDeTime[];
}

function listaSemRepeticao(lista: string[] | undefined, campo: string): string[] {
  const vistos = new Set<string>();
  for (const item of lista ?? []) {
    const chave = item.trim().toLowerCase();
    if (vistos.has(chave)) throw new Recusa(`${campo}: «${item}» aparece duas vezes. Nada foi gravado.`);
    vistos.add(chave);
  }
  return [...vistos];
}

export async function ajustarEquipe(
  c: Implantacao,
  pedido: PedidoDeAjusteDaEquipe,
): Promise<{ ajustes: AjusteFeito[]; avisos: string[] }> {
  const papeis = pedido.papeis ?? [];
  const cancelar = listaSemRepeticao(pedido.cancelar_convites, "cancelar_convites");
  const revogar = listaSemRepeticao(pedido.revogar, "revogar");
  const reativar = listaSemRepeticao(pedido.reativar, "reativar");
  listaSemRepeticao(
    papeis.map((p) => p.pessoa),
    "papeis",
  );
  if (papeis.length + cancelar.length + revogar.length + reativar.length === 0) {
    throw new Recusa(
      "Informe ao menos um ajuste: `papeis`, `cancelar_convites`, `revogar` ou `reativar`. " +
        "Para ver a equipe e os convites, use plataforma_ver_configuracao com a seção equipe.",
    );
  }
  for (const [i, p] of papeis.entries()) {
    if (!(ROLES as readonly string[]).includes(p.papel)) {
      throw new Recusa(`papeis[${i}].papel: «${p.papel}» não é um papel. Use um de: ${ROLES.join(", ")}. Nada foi gravado.`);
    }
  }

  // ── Tudo conferido antes da primeira escrita ──────────────────────────────
  const vinculos = await lerVinculos(c.admin, c.orgId);
  const trocas = papeis.map((p, i) => ({ alvo: acharVinculo(vinculos, p.pessoa, `papeis[${i}].pessoa`), papel: p.papel }));
  const aRevogar = revogar.map((r, i) => acharVinculo(vinculos, r, `revogar[${i}]`));
  const aReativar = reativar.map((r, i) => acharVinculo(vinculos, r, `reativar[${i}]`));

  const mesmaPessoa = new Map<string, string>();
  for (const [lista, alvos] of [
    ["papeis", trocas.map((t) => t.alvo)],
    ["revogar", aRevogar],
    ["reativar", aReativar],
  ] as const) {
    for (const v of alvos) {
      const outra = mesmaPessoa.get(v.user_id);
      if (outra && outra !== lista) {
        throw new Recusa(`«${nomeDe(v)}» está em \`${outra}\` e em \`${lista}\` no mesmo pedido. Faça um ajuste por pessoa em cada chamada. Nada foi gravado.`);
      }
      mesmaPessoa.set(v.user_id, lista);
    }
  }

  for (const t of trocas) {
    // A régua da rota: membro revogado não troca de papel.
    if (t.alvo.revoked_at) {
      throw new Recusa(
        `«${nomeDe(t.alvo)}» está com o acesso revogado: devolva o acesso em \`reativar\` (volta com o papel ${t.alvo.role}) e troque o papel numa segunda chamada. Nada foi gravado.`,
      );
    }
  }
  for (const v of aRevogar) {
    // A régua da rota: quem age não revoga o próprio acesso. Aqui quem age é o autor do token.
    if (v.user_id === c.autorUserId) {
      throw new Recusa(
        `«${nomeDe(v)}» é quem criou este token: o próprio acesso não se revoga por aqui, como na tela. Nada foi gravado.`,
      );
    }
  }

  // O último admin: nem rebaixado, nem revogado (conta o pedido inteiro junto).
  const deixamDeSerAdmin = new Set<string>([
    ...trocas.filter((t) => t.alvo.role === "admin" && !t.alvo.revoked_at && t.papel !== "admin").map((t) => t.alvo.user_id),
    ...aRevogar.filter((v) => v.role === "admin" && !v.revoked_at).map((v) => v.user_id),
  ]);
  const viramAdmin = trocas.filter((t) => t.papel === "admin" && t.alvo.role !== "admin" && !t.alvo.revoked_at).length;
  if (deixamDeSerAdmin.size > 0 && adminsQueSobram(vinculos, deixamDeSerAdmin) + viramAdmin < 1) {
    throw new Recusa(
      "Este pedido deixaria a empresa sem nenhum admin ativo: o último admin não é rebaixado nem revogado, como na tela. " +
        "Promova outra pessoa a admin primeiro (`papeis`). Nada foi gravado.",
    );
  }

  const convites = cancelar.length > 0 ? await lerConvites(c) : [];
  const agora = Date.now();
  const aCancelar = cancelar.map((email, i) => {
    const doEmail = convites.filter((x) => x.email.trim().toLowerCase() === email);
    // A régua da rota: o convite que não foi aceito nem revogado (vencido também) se cancela.
    const vivo = doEmail.find((x) => !x.accepted_at && !x.revoked_at);
    if (vivo) return { email, convite: vivo as ConviteDeTime | null };
    if (doEmail.some((x) => x.revoked_at)) return { email, convite: null };
    if (doEmail.some((x) => x.accepted_at)) {
      throw new Recusa(
        `cancelar_convites[${i}]: o convite de ${email} já foi aceito, e a pessoa é membro. Para tirar o acesso dela, use \`revogar\`. Nada foi gravado.`,
      );
    }
    const pendentes = convites.filter((x) => statusConvite(x, agora) === "pendente").map((x) => x.email);
    throw new Recusa(
      `cancelar_convites[${i}]: não há convite para ${email} nesta organização. ` +
        (pendentes.length > 0 ? `Os convites pendentes são: ${pendentes.join(", ")}. ` : "Não há convite pendente. ") +
        "Nada foi gravado.",
    );
  });

  // Tirar acesso pede confirmação na entrada: sem ela, só a conta do que mudaria.
  const revogacoesDeVerdade = aRevogar.filter((v) => !v.revoked_at);
  const cancelamentosDeVerdade = aCancelar.filter((x) => x.convite !== null);
  if ((revogacoesDeVerdade.length > 0 || cancelamentosDeVerdade.length > 0) && pedido.confirmar_tirar_acesso !== true) {
    const partes: string[] = [];
    for (const v of revogacoesDeVerdade) {
      const abertas = (await conversasAbertasDe(c, v.user_id)).length;
      partes.push(`${nomeDe(v)} (${v.role}) perde o acesso agora, e ${abertas} conversa(s) aberta(s) dela volta(m) para a fila`);
    }
    for (const x of cancelamentosDeVerdade) partes.push(`o convite de ${x.email} deixa de valer, inclusive o link curto`);
    throw new Recusa(
      `Tirar acesso pede \`confirmar_tirar_acesso: true\`. Confirme com o humano antes: ${partes.join("; ")}. ` +
        "Desfazer: a revogação se desfaz em `reativar`; o convite cancelado, com um convite novo (plataforma_convidar_pessoas). Nada foi gravado.",
    );
  }

  // ── As escritas, na ordem: devolver acesso, trocar papel, cancelar, revogar ──
  const ajustes: AjusteFeito[] = [];
  const avisos: string[] = [];

  for (const v of aReativar) ajustes.push(await reativar1(c, v));
  for (const t of trocas) ajustes.push(await trocarPapel(c, t.alvo, t.papel));
  for (const x of aCancelar) ajustes.push(await cancelarConvite(c, x.email, x.convite));
  for (const v of aRevogar) {
    const feito = await revogar1(c, v);
    ajustes.push(feito);
    if (feito.desfecho === "revogou") {
      avisos.push(
        `${nomeDe(v)} perdeu o acesso agora: a próxima tela que ela abrir já nega. ` +
          `${feito.conversas_devolvidas_a_fila ?? 0} conversa(s) aberta(s) dela voltaram para a fila. Desfazer: \`reativar\`.`,
      );
    }
  }
  return { ajustes, avisos };
}

async function trocarPapel(c: Implantacao, alvo: Vinculo, papel: string): Promise<AjusteFeito> {
  if (alvo.role === papel) return { acao: "papel", pessoa: nomeDe(alvo), desfecho: "ja_estava", papel };
  // #3696 (a régua da rota): derrubar o cache curto antes e depois da escrita.
  invalidarUsuario(alvo.user_id);
  const { error } = await c.admin
    .from("user_organizations")
    .update({ role: papel, updated_at: new Date().toISOString() })
    .eq("organization_id", c.orgId)
    .eq("id", alvo.id);
  if (error) throw new Error(`não consegui trocar o papel de ${nomeDe(alvo)}: ${error.message}`);
  invalidarUsuario(alvo.user_id);
  await audit({
    action: "team.role_changed",
    actorUserId: c.autorUserId,
    organizationId: c.orgId,
    resourceType: "membership",
    resourceId: alvo.id,
    requestId: c.requestId,
    metadata: { target_user_id: alvo.user_id, old_role: alvo.role, new_role: papel, via: "mcp_plataforma" },
  });
  return { acao: "papel", pessoa: nomeDe(alvo), desfecho: "trocou_papel", papel, papel_anterior: alvo.role };
}

async function cancelarConvite(c: Implantacao, email: string, convite: ConviteDeTime | null): Promise<AjusteFeito> {
  if (!convite) return { acao: "cancelar_convite", pessoa: email, desfecho: "ja_estava" };
  const nowIso = new Date().toISOString();
  const { error } = await c.admin
    .from("team_invites")
    .update({ revoked_at: nowIso, revoked_by: c.autorUserId })
    .eq("organization_id", c.orgId)
    .eq("id", convite.id)
    .is("accepted_at", null)
    .is("revoked_at", null);
  if (error) throw new Error(`não consegui cancelar o convite de ${email}: ${error.message}`);
  await audit({
    action: "member.invite_revoked",
    actorUserId: c.autorUserId,
    organizationId: c.orgId,
    resourceType: "membership",
    resourceId: convite.id,
    requestId: c.requestId,
    metadata: { email: convite.email, role: convite.role, via: "mcp_plataforma" },
  });
  return { acao: "cancelar_convite", pessoa: email, desfecho: "cancelou_convite", papel: convite.role };
}

async function revogar1(c: Implantacao, alvo: Vinculo): Promise<AjusteFeito> {
  if (alvo.revoked_at) return { acao: "revogar", pessoa: nomeDe(alvo), desfecho: "ja_estava" };
  // As conversas abertas de quem sai: o gatilho do banco desatribui para a fila,
  // e a trilha e a linha do tempo de cada uma saem daqui, como na rota (#1562).
  const abertas = await conversasAbertasDe(c, alvo.user_id);

  invalidarUsuario(alvo.user_id);
  const nowIso = new Date().toISOString();
  const { error } = await c.admin
    .from("user_organizations")
    .update({ revoked_at: nowIso, updated_at: nowIso })
    .eq("organization_id", c.orgId)
    .eq("id", alvo.id);
  if (error) throw new Error(`não consegui revogar o acesso de ${nomeDe(alvo)}: ${error.message}`);
  invalidarUsuario(alvo.user_id);

  // A inscrição de push é do membro, presa à organização. Falhar aqui não desfaz
  // a revogação: o envio já exige vínculo ativo (a régua da rota).
  const { count: pushRemovidos, error: pushErr } = await c.admin
    .from("push_subscriptions")
    .delete({ count: "exact" })
    .eq("organization_id", c.orgId)
    .eq("user_id", alvo.user_id);
  if (pushErr) logger.warn("member_revoke_push_cleanup_failed", { detail: pushErr.message, via: "mcp_plataforma" });

  for (const conv of abertas) {
    await audit({
      action: "conversation.released",
      actorUserId: c.autorUserId,
      organizationId: c.orgId,
      resourceType: "conversation",
      resourceId: conv.id,
      requestId: c.requestId,
      metadata: { reason: "member_revoked", target_user_id: alvo.user_id, via: "mcp_plataforma" },
    });
    await registrarTrocaDeComando({
      supabase: c.admin,
      organizationId: c.orgId,
      conversationId: conv.id,
      contactId: conv.contact_id,
      tipo: "conversation_released",
      actor: { type: "user", id: c.autorUserId, role: "admin" },
      motivo: "Atendente revogado da organização",
    });
  }

  await audit({
    action: "member.revoked",
    actorUserId: c.autorUserId,
    organizationId: c.orgId,
    resourceType: "membership",
    resourceId: alvo.id,
    requestId: c.requestId,
    metadata: {
      target_user_id: alvo.user_id,
      revoked_role: alvo.role,
      released_conversations_count: abertas.length,
      removed_push_subscriptions_count: pushErr ? null : (pushRemovidos ?? 0),
      via: "mcp_plataforma",
    },
  });
  return { acao: "revogar", pessoa: nomeDe(alvo), desfecho: "revogou", papel_anterior: alvo.role, conversas_devolvidas_a_fila: abertas.length };
}

async function reativar1(c: Implantacao, alvo: Vinculo): Promise<AjusteFeito> {
  if (!alvo.revoked_at) return { acao: "reativar", pessoa: nomeDe(alvo), desfecho: "ja_estava", papel: alvo.role };
  invalidarUsuario(alvo.user_id);
  const { error } = await c.admin
    .from("user_organizations")
    .update({ revoked_at: null, updated_at: new Date().toISOString() })
    .eq("organization_id", c.orgId)
    .eq("id", alvo.id);
  if (error) {
    // O gatilho de assentos do plano recusa com PT402 quando devolver esta pessoa
    // passaria do teto: a frase da rota, mais o caminho pela plataforma.
    const limite = traduzirLimiteDoPlano(error, "pt-BR");
    if (limite) {
      throw new Recusa(
        `${limite.message} O acesso de ${nomeDe(alvo)} não foi devolvido. Pela plataforma, o plano se troca em Admin › Cobrança; ou libere uma vaga e chame de novo.`,
      );
    }
    throw new Error(`não consegui devolver o acesso de ${nomeDe(alvo)}: ${error.message}`);
  }
  invalidarUsuario(alvo.user_id);
  await audit({
    action: "member.reactivated",
    actorUserId: c.autorUserId,
    organizationId: c.orgId,
    resourceType: "membership",
    resourceId: alvo.id,
    requestId: c.requestId,
    metadata: { target_user_id: alvo.user_id, restored_role: alvo.role, via: "mcp_plataforma" },
  });
  return { acao: "reativar", pessoa: nomeDe(alvo), desfecho: "reativou", papel: alvo.role };
}

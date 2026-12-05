/**
 * FORK MIA (MIA-535) — os GRUPOS das respostas prontas de um cliente pelo MCP de
 * plataforma (`message_template_groups`, upstream #3245): criar, renomear, pôr
 * na ordem e apagar. São campos de `plataforma_garantir_respostas_prontas`, porque
 * o grupo só existe para organizar as respostas.
 *
 * ── O caminho da tela que isto espelha ────────────────────────────────────
 *
 * As rotas de `app/api/v1/message-template-groups/`:
 *  - `POST`: o grupo novo nasce no FIM da lista (`posicaoEntre(maior, null)`);
 *  - `PATCH [id]`: só o nome (`updateGrupoSchema`, de 1 a 60 caracteres);
 *  - `PUT [id]/ordem`: a posição. A tela manda o vizinho; aqui o pedido é a
 *    ORDEM INTEIRA (`na_ordem: true`), e a lista é renumerada com
 *    `ordemDaRenumeracao`, a mesma conta que a rota usa quando a média não cabe;
 *  - `DELETE [id]`: as respostas do grupo voltam a "sem grupo" (FK `on delete set
 *    null`, migration 0808) e nenhuma resposta é apagada.
 * As mesmas auditorias (`template_group.*`), com `via: "mcp_plataforma"`.
 *
 * ── Garantir, não criar ───────────────────────────────────────────────────
 *
 * A chave é o NOME do grupo (sem diferenciar caixa nem acento, como o índice
 * único do banco, que também ignora caixa e espaço). Repetir responde `ja_estava`
 * e não escreve; renomear com `novo_nome` também é seguro de repetir. O grupo
 * citado numa resposta (`respostas[].grupo`) é garantido do mesmo jeito: nasce
 * no fim, se ainda não existe.
 *
 * Apagar grupo só com `confirmar_apagar_grupos: true`; sem ela, a recusa diz
 * quantas respostas cada grupo tem, e nada é gravado.
 */
import { audit } from "@/lib/audit";
import { Recusa } from "@/lib/mcp-plataforma/recusa";
import { createGrupoSchema } from "@/lib/schemas/templates";
import { ordemDaRenumeracao, posicaoEntre } from "@/lib/templates/ordem";

import { chaveDoNome, type Desfecho, type Implantacao } from "./base";

/** Quantos grupos uma chamada garante ou apaga. */
export const TETO_DE_GRUPOS = 30;

export interface GrupoPedido {
  nome: string;
  novo_nome?: string;
}

export interface PedidoDeGrupos {
  grupos?: GrupoPedido[];
  /** A ordem de `grupos` vira a ordem da tela: os da lista primeiro, os outros depois, na ordem em que estavam. */
  na_ordem?: boolean;
  apagar_grupos?: string[];
  confirmar_apagar_grupos?: boolean;
  /** Os grupos que as respostas do pedido citam (`respostas[].grupo`). */
  das_respostas?: string[];
}

interface GrupoNoBanco {
  id: string;
  name: string;
  ordem: number;
}

const COMO_LISTAR = "Os grupos voltam em plataforma_ver_configuracao, seção mensagens (`grupos_de_respostas`).";

export async function lerGruposDeRespostas(admin: Implantacao["admin"], orgId: string): Promise<GrupoNoBanco[]> {
  // `id` no fim é o desempate, como a rota: a lista não troca de ordem entre duas leituras.
  const { data, error } = await admin
    .from("message_template_groups")
    .select("id, name, ordem")
    .eq("organization_id", orgId)
    .order("ordem", { ascending: true })
    .order("name", { ascending: true })
    .order("id", { ascending: true });
  if (error) throw new Error(`não consegui ler os grupos das respostas prontas: ${error.message}`);
  return ((data ?? []) as Array<{ id: string; name: string; ordem: number | string }>).map((g) => ({ ...g, ordem: Number(g.ordem) }));
}

function achar(grupos: readonly GrupoNoBanco[], nome: string): GrupoNoBanco | undefined {
  const chave = chaveDoNome(nome);
  return grupos.find((g) => g.id === nome.trim() || chaveDoNome(g.name) === chave);
}

function nomeConferido(nome: string, onde: string): string {
  const lido = createGrupoSchema.safeParse({ name: nome });
  if (!lido.success) throw new Recusa(`${onde}: o nome do grupo tem de 1 a 60 caracteres.`);
  return lido.data.name;
}

export interface ResultadoDosGrupos {
  grupos: Array<{ id: string; nome: string; desfecho: Desfecho; mudancas?: string[] }>;
  apagados: Array<{ nome: string; desfecho: "apagou" | "nao_existia"; respostas_sem_grupo?: number }>;
  /** O id do grupo pelo nome citado numa resposta (ou num item de `grupos`). */
  idDoGrupo: (nome: string) => string;
}

export async function garantirGruposDeRespostas(c: Implantacao, pedido: PedidoDeGrupos): Promise<ResultadoDosGrupos> {
  const pedidos = pedido.grupos ?? [];
  const apagar = pedido.apagar_grupos ?? [];
  const dasRespostas = pedido.das_respostas ?? [];
  const existentes = await lerGruposDeRespostas(c.admin, c.orgId);

  // ── 1. Conferir o pedido inteiro antes de gravar ─────────────────────────
  const planos: Array<{ alvo: GrupoNoBanco | undefined; nomeFinal: string }> = [];
  const chaves = new Set<string>();
  const planejar = (nome: string, novoNome: string | undefined, onde: string) => {
    let alvo = achar(existentes, nome);
    let nomeFinal = nomeConferido(alvo?.name ?? nome, onde);
    if (novoNome !== undefined) {
      const peloNovo = achar(existentes, novoNome);
      if (alvo && peloNovo && peloNovo.id !== alvo.id) {
        throw new Recusa(`${onde}: já existe um grupo «${peloNovo.name}». Escolha outro \`novo_nome\` ou apague aquele antes.`);
      }
      if (!alvo && !peloNovo) {
        throw new Recusa(`${onde}: não achei o grupo «${nome}» para renomear, nem um «${novoNome}». Para CRIAR, mande só \`nome: "${novoNome}"\`. ${COMO_LISTAR}`);
      }
      alvo = alvo ?? peloNovo;
      nomeFinal = nomeConferido(novoNome, onde);
    }
    return { alvo, nomeFinal };
  };
  for (const [i, g] of pedidos.entries()) {
    const plano = planejar(g.nome, g.novo_nome, `grupos[${i}]`);
    const chave = chaveDoNome(plano.nomeFinal);
    if (chaves.has(chave)) throw new Recusa(`grupos[${i}]: o grupo «${plano.nomeFinal}» aparece duas vezes. Mande cada grupo uma vez só.`);
    chaves.add(chave);
    planos.push(plano);
  }
  // O grupo citado só numa resposta entra no fim, depois dos de `grupos`.
  for (const nome of dasRespostas) {
    const chave = chaveDoNome(nome);
    if (chaves.has(chave) || planos.some((p) => p.alvo?.id === nome.trim())) continue;
    chaves.add(chave);
    planos.push(planejar(nome, undefined, `o grupo «${nome}» de uma resposta`));
  }

  const aApagar: GrupoNoBanco[] = [];
  const naoExistiam: string[] = [];
  for (const nome of apagar) {
    const g = achar(existentes, nome);
    if (chaves.has(chaveDoNome(nome)) || (g && (planos.some((p) => p.alvo?.id === g.id) || chaves.has(chaveDoNome(g.name))))) {
      throw new Recusa(`O grupo «${g?.name ?? nome.trim()}» está em \`apagar_grupos\` e também em \`grupos\` ou numa resposta do pedido. Tire de um dos lados.`);
    }
    if (!g) {
      naoExistiam.push(nome.trim());
      continue;
    }
    if (!aApagar.some((x) => x.id === g.id)) aApagar.push(g);
  }
  if (aApagar.length > 0 && pedido.confirmar_apagar_grupos !== true) {
    const { data, error } = await c.admin
      .from("message_templates")
      .select("grupo_id")
      .eq("organization_id", c.orgId)
      .in("grupo_id", aApagar.map((g) => g.id));
    if (error) throw new Error(`não consegui contar as respostas dos grupos: ${error.message}`);
    const linhas = (data ?? []) as Array<{ grupo_id: string }>;
    const quantos = aApagar.map((g) => `«${g.name}» (${linhas.filter((l) => l.grupo_id === g.id).length} resposta(s))`);
    throw new Recusa(
      `Apagar grupo pede confirmação: chame de novo com \`confirmar_apagar_grupos: true\`. Seriam apagados: ${quantos.join(", ")}. ` +
        "Nenhuma resposta é apagada: as do grupo voltam para a lista sem grupo. Nada foi gravado.",
    );
  }

  // ── 2. Gravar: criar e renomear, apagar, depois a ordem ──────────────────
  const resultado: ResultadoDosGrupos["grupos"] = [];
  const idPorChave = new Map<string, string>();
  let maior = existentes.filter((g) => !aApagar.includes(g)).reduce<number | null>((m, g) => (m === null || g.ordem > m ? g.ordem : m), null);
  const criados: GrupoNoBanco[] = [];
  for (const { alvo, nomeFinal } of planos) {
    if (!alvo) {
      const ordem = posicaoEntre(maior, null) as number;
      const { data, error } = await c.admin
        .from("message_template_groups")
        .insert({ organization_id: c.orgId, name: nomeFinal, ordem })
        .select("id, name, ordem")
        .single();
      if (error || !data) {
        if (error?.code === "23505") throw new Recusa(`Já existe um grupo com o nome «${nomeFinal}» (o banco não diferencia caixa nem espaço). ${COMO_LISTAR}`);
        throw new Error(`não consegui criar o grupo «${nomeFinal}»: ${error?.message ?? "sem linha"}`);
      }
      const criado = { ...(data as GrupoNoBanco), ordem: Number((data as GrupoNoBanco).ordem) };
      maior = criado.ordem;
      criados.push(criado);
      void audit({
        action: "template_group.created",
        actorUserId: c.autorUserId,
        organizationId: c.orgId,
        resourceType: "message_template_group",
        resourceId: criado.id,
        requestId: c.requestId,
        metadata: { name: nomeFinal, via: "mcp_plataforma" },
      });
      idPorChave.set(chaveDoNome(nomeFinal), criado.id);
      resultado.push({ id: criado.id, nome: nomeFinal, desfecho: "criou" });
      continue;
    }
    idPorChave.set(chaveDoNome(nomeFinal), alvo.id);
    idPorChave.set(chaveDoNome(alvo.name), alvo.id);
    if (alvo.name === nomeFinal) {
      resultado.push({ id: alvo.id, nome: alvo.name, desfecho: "ja_estava" });
      continue;
    }
    const { data, error } = await c.admin
      .from("message_template_groups")
      .update({ name: nomeFinal, updated_at: new Date().toISOString() })
      .eq("id", alvo.id)
      .eq("organization_id", c.orgId)
      .select("id")
      .maybeSingle();
    if (error) {
      if (error.code === "23505") throw new Recusa(`Já existe um grupo com o nome «${nomeFinal}» (o banco não diferencia caixa nem espaço). ${COMO_LISTAR}`);
      throw new Error(`não consegui renomear o grupo «${alvo.name}»: ${error.message}`);
    }
    if (!data) throw new Recusa(`O grupo «${alvo.name}» sumiu enquanto era renomeado. Chame de novo.`);
    void audit({
      action: "template_group.updated",
      actorUserId: c.autorUserId,
      organizationId: c.orgId,
      resourceType: "message_template_group",
      resourceId: alvo.id,
      requestId: c.requestId,
      metadata: { name: nomeFinal, via: "mcp_plataforma" },
    });
    resultado.push({ id: alvo.id, nome: nomeFinal, desfecho: "atualizou", mudancas: ["nome"] });
  }

  const apagados: ResultadoDosGrupos["apagados"] = naoExistiam.map((nome) => ({ nome, desfecho: "nao_existia" as const }));
  for (const g of aApagar) {
    const { count } = await c.admin
      .from("message_templates")
      .select("id", { count: "exact", head: true })
      .eq("organization_id", c.orgId)
      .eq("grupo_id", g.id);
    // O `.select()` do delete é a prova de que algo saiu (a régua da rota).
    const { data, error } = await c.admin
      .from("message_template_groups")
      .delete()
      .eq("id", g.id)
      .eq("organization_id", c.orgId)
      .select("id, name")
      .maybeSingle();
    if (error) throw new Error(`não consegui apagar o grupo «${g.name}»: ${error.message}`);
    if (!data) {
      apagados.push({ nome: g.name, desfecho: "nao_existia" });
      continue;
    }
    void audit({
      action: "template_group.deleted",
      actorUserId: c.autorUserId,
      organizationId: c.orgId,
      resourceType: "message_template_group",
      resourceId: g.id,
      requestId: c.requestId,
      metadata: { name: g.name, via: "mcp_plataforma" },
    });
    apagados.push({ nome: g.name, desfecho: "apagou", respostas_sem_grupo: count ?? 0 });
  }

  if (pedido.na_ordem === true && pedidos.length > 0) {
    const lista = [...existentes.filter((g) => !aApagar.includes(g)), ...criados];
    const primeiros = pedidos.map((_, i) => idPorChave.get(chaveDoNome(planos[i]!.nomeFinal))!);
    const ordemPedida = [...primeiros, ...lista.map((g) => g.id).filter((id) => !primeiros.includes(id))];
    const atual = new Map(lista.map((g) => [g.id, g.ordem]));
    const movidos = new Set<string>();
    for (const [i, id] of ordemPedida.entries()) {
      const nova = ordemDaRenumeracao(i);
      if (atual.get(id) === nova) continue;
      const { error } = await c.admin
        .from("message_template_groups")
        .update({ ordem: nova })
        .eq("id", id)
        .eq("organization_id", c.orgId);
      if (error) throw new Error(`não consegui pôr os grupos na ordem: ${error.message}`);
      void audit({
        action: "template_group.reordered",
        actorUserId: c.autorUserId,
        organizationId: c.orgId,
        resourceType: "message_template_group",
        resourceId: id,
        requestId: c.requestId,
        metadata: { ordem: nova, renumerada: true, via: "mcp_plataforma" },
      });
      movidos.add(id);
    }
    for (const r of resultado) {
      if (!movidos.has(r.id)) continue;
      if (r.desfecho === "ja_estava") r.desfecho = "atualizou";
      if (r.desfecho === "atualizou") r.mudancas = [...(r.mudancas ?? []), "ordem"];
    }
  }

  return {
    grupos: resultado,
    apagados,
    idDoGrupo: (nome: string) => {
      const id = idPorChave.get(chaveDoNome(nome)) ?? (planos.some((p) => p.alvo?.id === nome.trim()) ? nome.trim() : undefined);
      if (!id) throw new Error(`o grupo «${nome}» não foi garantido antes da resposta`);
      return id;
    },
  };
}

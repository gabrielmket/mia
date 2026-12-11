/**
 * FORK MIA (MIA-442) — a META DE VENDAS POR VENDEDOR pelo MCP de plataforma
 * (upstream 1.119, migration 9410: `crm_metas.vendedor_id` e o indicador
 * `valor_vendido`).
 *
 * ── A porta da tela que isto espelha ──────────────────────────────────────
 *
 * Configurações › Metas grava pela Server Action `definirMetaMensal`
 * (`app/actions/settings/definirMetaMensal.ts`). Ela é presa à sessão (a
 * organização vem do cookie, o cliente é o da sessão), então o MCP não pode
 * chamá-la: esta operação é um ESPELHO dela, conferido pela impressão em
 * `tests/unit/mcp-de-implantacao-espelhos.test.ts`. A mesma sequência:
 *
 *   1. o alvo é inteiro, maior que zero e cabe no teto do indicador
 *      (quantidade até 1 milhão; valor em centavos até R$ 20 milhões);
 *   2. o vendedor é MEMBRO ATIVO da organização (`user_organizations` sem
 *      `revoked_at`), a mesma conferência da ação;
 *   3. a linha do mês é buscada pela chave do índice parcial (mês, indicador,
 *      `pipeline_id` nulo, `vendedor_id`): existe, atualiza `alvo` e
 *      `updated_at`; não existe, insere com `created_by`;
 *   4. a auditoria é a da ação (`crm_meta.created` ou `crm_meta.updated`,
 *      com `alvo_anterior` e `pipeline_id` nulo), com `via: "mcp_plataforma"`.
 *
 * Relido na fusão da 1.127 a 1.129 (#4796 e as correções das metas, MIA-550):
 * a ação passou a gravar também a meta do FUNIL e trata a corrida do índice
 * único (duas pessoas criando a primeira meta da mesma chave: o insert da
 * segunda volta 23505, ela relê a linha que acabou de nascer e a corrige,
 * auditando `crm_meta.updated` com o alvo dela como anterior). Levado: a corrida,
 * com a mesma releitura e a mesma trilha (e `pipeline_id` na trilha). Não
 * levado: a meta do funil, que a tabela da cobertura deixou fora da implantação
 * (1.128, "meta é do dia a dia do gestor"); a do vendedor segue sem funil, a
 * mesma recusa da ação (`crm_metas_dono_ou_funil`).
 *
 * ── O que é diferente da tela, e por quê ──────────────────────────────────
 *
 * - O vendedor é dito pelo NOME ou pelo E-MAIL (a tela escolhe numa lista). Nome
 *   que casa com mais de uma pessoa é recusado (ambíguo), e o que não casa com
 *   ninguém da equipe ativa também, sempre com a lista de quem existe.
 * - O mês ausente é o mês corrente no FUSO DA EMPRESA (a tela usa o do
 *   navegador de quem cadastra).
 * - O indicador é OBRIGATÓRIO (a ação cai em `vendas_ganhas`): o alvo muda de
 *   unidade entre os dois, e adivinhar a unidade é como 50 vendas viram R$ 0,50.
 * - Pedido igual ao que está gravado responde `ja_estava` e não escreve (a
 *   ação regrava sempre).
 * - O lote inteiro é conferido antes da primeira escrita: uma recusa no item 3
 *   não deixa os itens 1 e 2 gravados.
 *
 * O upstream NÃO tem meta por agente de IA em `crm_metas` (só empresa, funil e
 * vendedor). A meta do mês do painel (`meta_do_mes`, `sales_targets`) é do fork
 * e segue em `garantirMetaDoMes` (`./empresa.ts`).
 */
import { audit } from "@/lib/audit";
import { Recusa } from "@/lib/mcp-plataforma/recusa";

import type { Implantacao } from "./base";
import { lerMembros, type Membro } from "./equipe";

/** Os indicadores que a 9410 aceita (`crm_metas_indicador_conhecido`). */
export const INDICADORES_DA_META = ["vendas_ganhas", "valor_vendido"] as const;
export type IndicadorDaMeta = (typeof INDICADORES_DA_META)[number];

/** Os tetos de `definirMetaMensal`: quantidade é venda contada; valor é centavo e cabe no `integer` da coluna. */
export const TETO_DA_QUANTIDADE = 1_000_000;
export const TETO_DO_VALOR_EM_CENTAVOS = 2_000_000_000;

/** Quantas metas uma chamada grava. Uma por vendedor e indicador de uma equipe pequena cabe com folga. */
export const TETO_DE_METAS_POR_CHAMADA = 50;

const MES = /^\d{4}-(0[1-9]|1[0-2])$/;

export interface PedidoDeMetaDoVendedor {
  /** O nome completo ou o e-mail de quem está na equipe (o id também serve). */
  vendedor: string;
  indicador: IndicadorDaMeta;
  /** Quantidade de vendas em `vendas_ganhas`; CENTAVOS em `valor_vendido`. */
  alvo: number;
  /** AAAA-MM. Ausente: o mês corrente no fuso da empresa. */
  mes?: string;
}

export interface MetaDoVendedorConferida {
  vendedor: Membro;
  indicador: IndicadorDaMeta;
  alvo: number;
  mes: string;
}

export interface MetaDoVendedorGravada {
  vendedor: { user_id: string; email: string | null; nome: string | null };
  mes: string;
  indicador: IndicadorDaMeta;
  alvo: number;
  alvo_anterior: number | null;
  desfecho: "criou" | "atualizou" | "ja_estava";
}

function semAcento(texto: string): string {
  return texto
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .trim()
    .replace(/\s+/g, " ")
    .toLowerCase();
}

function rotuloDoMembro(m: Membro): string {
  return m.nome ? `${m.nome} <${m.email ?? m.user_id}>` : (m.email ?? m.user_id);
}

/**
 * A pessoa da equipe ATIVA pelo e-mail, pelo id ou pelo NOME COMPLETO (sem
 * diferença de acento e de caixa). Nome de duas pessoas é ambíguo; quem saiu da
 * equipe ou nunca esteve nela é recusado. Toda recusa diz quem existe.
 */
export function acharVendedor(membros: Membro[], referencia: string): Membro {
  const ativos = membros.filter((m) => m.ativo);
  const ref = referencia.trim().toLowerCase();
  const nome = semAcento(referencia);
  const equipe =
    ativos.length > 0 ? ` A equipe ativa é: ${ativos.map(rotuloDoMembro).join("; ")}.` : " A organização ainda não tem ninguém na equipe.";

  const direto = ativos.find((m) => m.user_id === ref || (m.email !== null && m.email === ref));
  if (direto) return direto;

  const porNome = nome === "" ? [] : ativos.filter((m) => m.nome !== null && semAcento(m.nome) === nome);
  if (porNome.length === 1) return porNome[0]!;
  if (porNome.length > 1) {
    throw new Recusa(
      `«${referencia}» é o nome de ${porNome.length} pessoas da equipe (${porNome.map(rotuloDoMembro).join("; ")}). ` +
        "Diga o E-MAIL de quem é a meta.",
    );
  }

  const saiu = membros.find(
    (m) =>
      !m.ativo &&
      (m.user_id === ref || (m.email !== null && m.email === ref) || (m.nome !== null && nome !== "" && semAcento(m.nome) === nome)),
  );
  if (saiu) {
    throw new Recusa(
      `«${referencia}» não faz mais parte da equipe desta organização: meta individual só para quem está nela (a mesma regra da tela Metas).${equipe}`,
    );
  }

  const parecidos = nome === "" ? [] : ativos.filter((m) => m.nome !== null && semAcento(m.nome).split(" ").includes(nome.split(" ")[0]!));
  throw new Recusa(
    `«${referencia}» não é ninguém da equipe desta organização (o vendedor é dito pelo nome completo ou pelo e-mail).` +
      (parecidos.length > 0 ? ` Quis dizer ${parecidos.map(rotuloDoMembro).join(" ou ")}?` : "") +
      equipe +
      " Quem ainda não aceitou o convite não aparece: a pessoa entra na equipe quando aceita, pelo link do e-mail.",
  );
}

/**
 * Confere o LOTE inteiro antes de qualquer escrita: o mês, o indicador, o alvo
 * no teto do indicador, o vendedor na equipe ativa e a mesma meta pedida duas
 * vezes. `mesPadrao` é o mês corrente no fuso da empresa (quem chama sabe o fuso).
 */
export async function conferirMetasPorVendedor(
  c: Implantacao,
  pedidos: PedidoDeMetaDoVendedor[],
  mesPadrao: string,
): Promise<MetaDoVendedorConferida[]> {
  if (pedidos.length === 0) {
    throw new Recusa('`metas_por_vendedor` veio vazia. Ex.: [{ "vendedor": "ana@exemplo.invalid", "indicador": "valor_vendido", "alvo": 5000000 }].');
  }
  if (pedidos.length > TETO_DE_METAS_POR_CHAMADA) {
    throw new Recusa(`Até ${TETO_DE_METAS_POR_CHAMADA} metas por chamada; vieram ${pedidos.length}. Divida em mais de uma chamada.`);
  }
  const membros = await lerMembros(c.admin, c.orgId);
  const vistas = new Set<string>();
  return pedidos.map((p, i) => {
    const onde = `metas_por_vendedor[${i}]`;
    if (!(INDICADORES_DA_META as readonly string[]).includes(p.indicador)) {
      throw new Recusa(`\`${onde}.indicador\` é "vendas_ganhas" (quantidade de vendas) ou "valor_vendido" (valor em centavos).`);
    }
    const teto = p.indicador === "valor_vendido" ? TETO_DO_VALOR_EM_CENTAVOS : TETO_DA_QUANTIDADE;
    if (!Number.isInteger(p.alvo) || p.alvo < 1 || p.alvo > teto) {
      throw new Recusa(
        p.indicador === "valor_vendido"
          ? `\`${onde}.alvo\` é o valor em CENTAVOS, inteiro, de 1 a ${teto} (R$ 20 milhões). Ex.: 5000000 = R$ 50.000,00.`
          : `\`${onde}.alvo\` é a QUANTIDADE de vendas ganhas no mês, inteira, de 1 a ${teto}.`,
      );
    }
    const mes = p.mes ?? mesPadrao;
    if (!MES.test(mes)) throw new Recusa(`\`${onde}.mes\` usa AAAA-MM (ex.: "2026-12"); veio "${mes}".`);
    const vendedor = acharVendedor(membros, p.vendedor);
    const chave = `${vendedor.user_id}|${p.indicador}|${mes}`;
    if (vistas.has(chave)) {
      throw new Recusa(
        `A meta de ${rotuloDoMembro(vendedor)} em "${p.indicador}" para ${mes} veio mais de uma vez no pedido. Mande uma só, com o alvo certo.`,
      );
    }
    vistas.add(chave);
    return { vendedor, indicador: p.indicador, alvo: p.alvo, mes };
  });
}

/** Grava cada meta conferida pela sequência de `definirMetaMensal`. Igual ao gravado não escreve. */
export async function gravarMetasPorVendedor(c: Implantacao, metas: MetaDoVendedorConferida[]): Promise<MetaDoVendedorGravada[]> {
  const gravadas: MetaDoVendedorGravada[] = [];
  for (const meta of metas) {
    const primeiroDia = `${meta.mes}-01`;
    const vendedorId = meta.vendedor.user_id;
    // A MESMA chave do índice único parcial da 9410: mês + indicador + dono, sem funil.
    const lerMeta = () =>
      c.admin
        .from("crm_metas")
        .select("id, alvo")
        .eq("organization_id", c.orgId)
        .eq("periodo", primeiroDia)
        .eq("indicador", meta.indicador)
        .is("pipeline_id", null)
        .eq("vendedor_id", vendedorId)
        .maybeSingle();
    const { data: existente, error: erroLeitura } = await lerMeta();
    if (erroLeitura) throw new Error(`não consegui ler a meta do vendedor: ${erroLeitura.message}`);
    // A linha que a gravação corrige: a lida, ou a que nasceu na corrida do índice.
    let linha = existente as { id: string; alvo: number | string } | null;
    let alvoAnterior = linha ? Number(linha.alvo) : null;
    const quem = { user_id: vendedorId, email: meta.vendedor.email, nome: meta.vendedor.nome };

    if (alvoAnterior === meta.alvo) {
      gravadas.push({ vendedor: quem, mes: meta.mes, indicador: meta.indicador, alvo: meta.alvo, alvo_anterior: alvoAnterior, desfecho: "ja_estava" });
      continue;
    }

    const corrigir = async (id: string) => {
      const { error } = await c.admin
        .from("crm_metas")
        .update({ alvo: meta.alvo, updated_at: new Date().toISOString() })
        .eq("id", id)
        .eq("organization_id", c.orgId);
      if (error) throw new Error(`não consegui atualizar a meta do vendedor: ${error.message}`);
    };

    let metaId: string | null = linha?.id ?? null;
    if (linha) {
      await corrigir(linha.id);
    } else {
      const { data: criada, error } = await c.admin
        .from("crm_metas")
        .insert({
          organization_id: c.orgId,
          periodo: primeiroDia,
          indicador: meta.indicador,
          pipeline_id: null,
          vendedor_id: vendedorId,
          alvo: meta.alvo,
          created_by: c.autorUserId,
        })
        .select("id")
        .single();
      if (error && (error as { code?: string }).code === "23505") {
        // A corrida da ação: alguém criou a mesma meta entre a leitura e o insert.
        // Não é erro; é a correção da meta que acabou de nascer.
        const { data: nascida, error: erroReleitura } = await lerMeta();
        if (erroReleitura || !nascida) {
          throw new Error(`não consegui gravar a meta do vendedor: ${erroReleitura?.message ?? error.message}`);
        }
        linha = nascida as { id: string; alvo: number | string };
        alvoAnterior = Number(linha.alvo);
        metaId = linha.id;
        if (alvoAnterior === meta.alvo) {
          gravadas.push({ vendedor: quem, mes: meta.mes, indicador: meta.indicador, alvo: meta.alvo, alvo_anterior: alvoAnterior, desfecho: "ja_estava" });
          continue;
        }
        await corrigir(linha.id);
      } else if (error) {
        throw new Error(`não consegui gravar a meta do vendedor: ${error.message}`);
      } else {
        metaId = (criada as { id: string } | null)?.id ?? null;
      }
    }

    // A mesma linha de `definirMetaMensal`, com o alvo anterior.
    void audit({
      action: linha ? "crm_meta.updated" : "crm_meta.created",
      actorUserId: c.autorUserId,
      organizationId: c.orgId,
      resourceType: "crm_meta",
      resourceId: metaId,
      requestId: c.requestId,
      metadata: {
        periodo: primeiroDia,
        indicador: meta.indicador,
        alvo: meta.alvo,
        vendedor_id: vendedorId,
        pipeline_id: null,
        alvo_anterior: alvoAnterior,
        via: "mcp_plataforma",
      },
    });
    gravadas.push({
      vendedor: quem,
      mes: meta.mes,
      indicador: meta.indicador,
      alvo: meta.alvo,
      alvo_anterior: alvoAnterior,
      desfecho: linha ? "atualizou" : "criou",
    });
  }
  return gravadas;
}

export interface MetasDoMesLidas {
  mes: string;
  /** A meta da EMPRESA na tela Metas (`crm_metas` sem vendedor e sem funil), por indicador. */
  da_empresa: Array<{ indicador: IndicadorDaMeta; alvo: number }>;
  /** A meta de cada vendedor no mês, por indicador. `na_equipe: false` = a pessoa saiu depois. */
  por_vendedor: Array<{
    vendedor: { user_id: string; email: string | null; nome: string | null; na_equipe: boolean };
    indicador: IndicadorDaMeta;
    alvo: number;
  }>;
}

/** As metas de `crm_metas` de um mês, como a tela Metas lê (sem funil, só os indicadores conhecidos). */
export async function lerMetasDoMes(c: Implantacao, mes: string): Promise<MetasDoMesLidas> {
  if (!MES.test(mes)) throw new Recusa(`\`mes\` usa AAAA-MM (ex.: "2026-12"); veio "${mes}".`);
  const { data, error } = await c.admin
    .from("crm_metas")
    .select("indicador, vendedor_id, alvo")
    .eq("organization_id", c.orgId)
    .eq("periodo", `${mes}-01`)
    .is("pipeline_id", null);
  if (error) throw new Error(`não consegui ler as metas: ${error.message}`);
  const linhas = ((data ?? []) as Array<{ indicador: string; vendedor_id: string | null; alvo: number | string }>).filter(
    (m): m is { indicador: IndicadorDaMeta; vendedor_id: string | null; alvo: number | string } =>
      (INDICADORES_DA_META as readonly string[]).includes(m.indicador),
  );
  const membros = linhas.some((m) => m.vendedor_id !== null) ? await lerMembros(c.admin, c.orgId) : [];
  const ordem = (i: IndicadorDaMeta) => INDICADORES_DA_META.indexOf(i);
  return {
    mes,
    da_empresa: linhas
      .filter((m) => m.vendedor_id === null)
      .map((m) => ({ indicador: m.indicador, alvo: Number(m.alvo) }))
      .sort((a, b) => ordem(a.indicador) - ordem(b.indicador)),
    por_vendedor: linhas
      .filter((m): m is typeof m & { vendedor_id: string } => m.vendedor_id !== null)
      .map((m) => {
        const membro = membros.find((x) => x.user_id === m.vendedor_id);
        return {
          vendedor: {
            user_id: m.vendedor_id,
            email: membro?.email ?? null,
            nome: membro?.nome ?? null,
            na_equipe: membro?.ativo === true,
          },
          indicador: m.indicador,
          alvo: Number(m.alvo),
        };
      })
      .sort(
        (a, b) =>
          (a.vendedor.nome ?? a.vendedor.email ?? a.vendedor.user_id).localeCompare(b.vendedor.nome ?? b.vendedor.email ?? b.vendedor.user_id) ||
          ordem(a.indicador) - ordem(b.indicador),
      ),
  };
}

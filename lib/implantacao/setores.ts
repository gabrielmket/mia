/**
 * FORK MIA (MIA-535) — os SETORES de atendimento de um cliente pelo MCP de
 * plataforma: criar e arrumar os setores, pôr cada atendente nos seus e apagar
 * o que sobrou.
 *
 * ── O caminho da tela que isto espelha ────────────────────────────────────
 *
 * As quatro rotas de escrita de `app/api/v1/attendants/`:
 *  - `POST sectors` e `PATCH sectors/[id]`: nome, descrição, horário e cor, com
 *    `sectorCreateSchema` e `sectorPatchSchema` (os CHECKs da tabela);
 *  - `DELETE sectors/[id]`: o banco solta os atendentes do setor (FK `on delete
 *    cascade` no vínculo, migration 0801), e a trilha guarda quem estava lá;
 *  - `PUT sector/[user_id]`: o CONJUNTO de setores da pessoa (N por pessoa desde
 *    a 9062), inserindo antes de apagar para a pessoa nunca ficar sem fila no
 *    meio do caminho, que é quando o roteamento poderia distribuir.
 * As rotas são só de sessão (o token de empresa ainda não escreve setor, Spec
 * 33), então aqui não há função para chamar: a escrita é a mesma das rotas, pelo
 * cliente de serviço, com o filtro de organização à mão, e as auditorias são as
 * mesmas (`attendant.sector_*`), com `via: "mcp_plataforma"`.
 *
 * ── Garantir, não criar ───────────────────────────────────────────────────
 *
 * A chave é o NOME do setor (sem diferenciar caixa nem acento). Repetir a
 * chamada responde `ja_estava` e não escreve. Renomear é `novo_nome`: na segunda
 * vez, o nome antigo não existe mais e o novo sim, e isso também é `ja_estava`.
 * Nada do que não foi mencionado muda.
 *
 * ── O módulo ──────────────────────────────────────────────────────────────
 *
 * Os setores são módulo OPCIONAL (`setores`, desligado por padrão). Desligado,
 * as rotas respondem 404; aqui a ferramenta recusa ANTES de ler ou gravar, e diz
 * quem liga: a instalação (quem opera a plataforma) ou a empresa
 * (`plataforma_definir_modulo_da_empresa`).
 *
 * ── Apagar ────────────────────────────────────────────────────────────────
 *
 * Só com `confirmar_apagar: true`. Sem ela, a recusa diz quantos atendentes
 * cada setor soltaria, e nada é gravado. Setor que já não existe responde
 * `nao_existia` (repetir não falha).
 *
 * ── A empresa de demonstração ─────────────────────────────────────────────
 *
 * Funciona nela como em qualquer empresa: setor é configuração, não fala com
 * ninguém de fora. A trava da demonstração existe para nada sair dela.
 */
import { audit } from "@/lib/audit";
import { moduloLigado } from "@/lib/instalacao/modulos";
import { Recusa } from "@/lib/mcp-plataforma/recusa";
import { roleAtLeast, type Role } from "@/lib/auth/types";
import { sectorCreateSchema, sectorPatchSchema } from "@/lib/schemas/routing";

import { acharPorNomeOuId, chaveDoNome, mesmoConteudo, type Desfecho, type Implantacao } from "./base";
import { acharMembro, lerMembros } from "./equipe";

/** Quantos setores uma chamada garante. */
export const TETO_DE_SETORES = 30;
/** Quantas pessoas uma chamada põe nos setores. */
export const TETO_DE_ATENDENTES = 50;

export interface JanelaPedida {
  dia: number;
  inicio: string;
  fim: string;
}

export interface SetorPedido {
  nome: string;
  novo_nome?: string;
  descricao?: string | null;
  cor?: string | null;
  fuso?: string;
  janelas?: JanelaPedida[];
}

export interface AtendentePedido {
  pessoa: string;
  setores: string[];
}

export interface PedidoDeSetores {
  setores?: SetorPedido[];
  atendentes?: AtendentePedido[];
  apagar?: string[];
  confirmar_apagar?: boolean;
}

interface Horario {
  timezone?: string;
  windows?: Array<{ dow: number; start: string; end: string }>;
}

interface SetorNoBanco {
  id: string;
  name: string;
  description: string | null;
  color: string | null;
  schedule: Horario | null;
}

const COLUNAS = "id, name, description, color, schedule";

const COMO_LISTAR = "Os setores e quem é de cada um voltam em plataforma_ver_configuracao, seção equipe (`setores_em_detalhe`).";

/** Recusa antes de tudo quando o módulo está desligado, dizendo quem liga. */
export async function exigirModuloDeSetores(c: Implantacao): Promise<void> {
  if (await moduloLigado(c.admin, "setores", c.orgId)) return;
  const naInstalacao = await moduloLigado(c.admin, "setores");
  throw new Recusa(
    naInstalacao
      ? "Os setores de atendimento estão DESLIGADOS para esta empresa (módulo opcional `setores`). " +
          'Ligue com plataforma_definir_modulo_da_empresa (`modulo: "setores"`, `estado: "herda"` ou `"ligado"`), combinado com a empresa, e chame de novo. Nada foi gravado.'
      : "Os setores de atendimento são um módulo OPCIONAL e estão desligados nesta INSTALAÇÃO (`MODULO_SETORES`). " +
          "Ligar é de quem opera a plataforma, em /admin/sistema; não é configuração do cliente. Nada foi gravado.",
  );
}

async function lerSetoresDoBanco(c: Implantacao): Promise<SetorNoBanco[]> {
  const { data, error } = await c.admin
    .from("attendant_sectors")
    .select(COLUNAS)
    .eq("organization_id", c.orgId)
    .order("name", { ascending: true });
  if (error) throw new Error(`não consegui ler os setores: ${error.message}`);
  return (data ?? []) as SetorNoBanco[];
}

async function lerVinculos(c: Implantacao): Promise<Array<{ sector_id: string; user_id: string }>> {
  const { data, error } = await c.admin
    .from("attendant_sector_members")
    .select("sector_id, user_id")
    .eq("organization_id", c.orgId);
  if (error) throw new Error(`não consegui ler quem é de cada setor: ${error.message}`);
  return (data ?? []) as Array<{ sector_id: string; user_id: string }>;
}

/** Sem janela, o horário é 24 horas e o fuso não muda nada: `{}` e `{ windows: [] }` são o mesmo horário. */
function mesmoHorario(a: Horario | null, b: Horario | null): boolean {
  const ja = a?.windows ?? [];
  const jb = b?.windows ?? [];
  if (ja.length === 0 && jb.length === 0) return true;
  return (a?.timezone ?? null) === (b?.timezone ?? null) && mesmoConteudo(ja, jb);
}

function achar(setores: readonly SetorNoBanco[], nome: string): SetorNoBanco | undefined {
  const chave = chaveDoNome(nome);
  return setores.find((s) => s.id === nome.trim() || chaveDoNome(s.name) === chave);
}

/**
 * Os setores da organização com descrição, cor, horário e quem é de cada um
 * (o e-mail de quem tem vínculo ativo). É a leitura que acompanha a escrita.
 * Com o módulo desligado, `modulo_ligado: false` e a lista vazia (as rotas nem existem).
 */
export async function lerSetoresEmDetalhe(c: Implantacao): Promise<{
  modulo_ligado: boolean;
  setores: Array<{ id: string; nome: string; descricao: string | null; cor: string | null; horario: Horario | null; atendentes: string[] }>;
}> {
  if (!(await moduloLigado(c.admin, "setores", c.orgId))) return { modulo_ligado: false, setores: [] };
  const [setores, vinculos, membros] = await Promise.all([lerSetoresDoBanco(c), lerVinculos(c), lerMembros(c.admin, c.orgId)]);
  const ativos = new Map(membros.filter((m) => m.ativo).map((m) => [m.user_id, m.email ?? m.user_id]));
  return {
    modulo_ligado: true,
    setores: setores.map((s) => ({
      id: s.id,
      nome: s.name,
      descricao: s.description,
      cor: s.color,
      horario: (s.schedule?.windows ?? []).length > 0 ? s.schedule : null,
      atendentes: vinculos
        .filter((v) => v.sector_id === s.id && ativos.has(v.user_id))
        .map((v) => ativos.get(v.user_id) as string)
        .sort(),
    })),
  };
}

export async function garantirSetores(
  c: Implantacao,
  fusoDaEmpresa: string,
  pedido: PedidoDeSetores,
): Promise<Record<string, unknown>> {
  const pedidos = pedido.setores ?? [];
  const atendentes = pedido.atendentes ?? [];
  const apagar = pedido.apagar ?? [];
  if (pedidos.length === 0 && atendentes.length === 0 && apagar.length === 0) {
    throw new Recusa("Nada a fazer: mande ao menos um de `setores` (criar ou ajustar), `atendentes` (quem é de cada setor) ou `apagar`.");
  }
  await exigirModuloDeSetores(c);

  const existentes = await lerSetoresDoBanco(c);

  // ── 1. Conferir o pedido INTEIRO antes de gravar qualquer coisa ──────────
  const planos: Array<{ pedido: SetorPedido; alvo: SetorNoBanco | undefined; nomeFinal: string; campos: Record<string, unknown> }> = [];
  const nomesFinais = new Set<string>();
  for (const [i, s] of pedidos.entries()) {
    let alvo = achar(existentes, s.nome);
    let nomeFinal = alvo?.name ?? s.nome.trim();
    if (s.novo_nome !== undefined) {
      const peloNovo = achar(existentes, s.novo_nome);
      if (alvo && peloNovo && peloNovo.id !== alvo.id) {
        throw new Recusa(`setores[${i}]: já existe um setor «${peloNovo.name}». Escolha outro \`novo_nome\` ou apague aquele antes.`);
      }
      if (!alvo && !peloNovo) {
        throw new Recusa(
          `setores[${i}]: não achei o setor «${s.nome}» para renomear, nem um «${s.novo_nome}». ` +
            `Para CRIAR, mande só \`nome: "${s.novo_nome}"\`. ${COMO_LISTAR}`,
        );
      }
      alvo = alvo ?? peloNovo;
      nomeFinal = s.novo_nome.trim();
    }
    const chave = chaveDoNome(nomeFinal);
    if (nomesFinais.has(chave)) throw new Recusa(`setores[${i}]: o setor «${nomeFinal}» aparece duas vezes no pedido. Mande cada setor uma vez só.`);
    nomesFinais.add(chave);

    // O horário: `janelas` é a lista INTEIRA; `fuso` sozinho troca o fuso e mantém as janelas.
    const campos: Record<string, unknown> = {};
    if (!alvo || (s.novo_nome !== undefined && alvo.name !== nomeFinal)) campos.name = nomeFinal;
    if (s.descricao !== undefined) campos.description = s.descricao;
    if (s.cor !== undefined) campos.color = s.cor;
    if (s.janelas !== undefined || s.fuso !== undefined) {
      campos.schedule = {
        timezone: s.fuso ?? alvo?.schedule?.timezone ?? fusoDaEmpresa,
        windows: s.janelas !== undefined ? s.janelas.map((j) => ({ dow: j.dia, start: j.inicio, end: j.fim })) : (alvo?.schedule?.windows ?? []),
      };
    }
    const lido = sectorPatchSchema.safeParse(Object.keys(campos).length > 0 ? campos : { name: nomeFinal });
    if (!lido.success) {
      throw new Recusa(
        `setores[${i}] não passou na conferência: o nome tem de 1 a 60 caracteres, a descrição até 280, a cor é hexadecimal de seis dígitos ("#1a2b3c") ou null, ` +
          'cada janela é { "dia": 1, "inicio": "08:00", "fim": "18:00" } (dia de 0, domingo, a 6, sábado; o fim depois do início) e o fuso é o nome da região sem acento ("America/Sao_Paulo").',
      );
    }
    planos.push({ pedido: s, alvo, nomeFinal, campos: Object.keys(campos).length > 0 ? (lido.data as Record<string, unknown>) : {} });
  }

  // Os setores a apagar: o que não existe é `nao_existia`; o que o pedido ainda usa é conflito.
  const aApagar: SetorNoBanco[] = [];
  const naoExistiam: string[] = [];
  for (const nome of apagar) {
    const s = achar(existentes, nome);
    if (nomesFinais.has(chaveDoNome(nome)) || (s && (planos.some((p) => p.alvo?.id === s.id) || nomesFinais.has(chaveDoNome(s.name))))) {
      throw new Recusa(`O setor «${s?.name ?? nome.trim()}» está em \`apagar\` e em \`setores\` ao mesmo tempo. Tire de um dos dois.`);
    }
    if (!s) {
      naoExistiam.push(nome.trim());
      continue;
    }
    if (atendentes.some((a) => a.setores.some((n) => chaveDoNome(n) === chaveDoNome(s.name) || n.trim() === s.id))) {
      throw new Recusa(`O setor «${s.name}» está em \`apagar\` e no pedido de \`atendentes\` ao mesmo tempo. Tire de um dos dois.`);
    }
    if (!aApagar.some((x) => x.id === s.id)) aApagar.push(s);
  }

  const vinculos = aApagar.length > 0 || atendentes.length > 0 ? await lerVinculos(c) : [];
  if (aApagar.length > 0 && pedido.confirmar_apagar !== true) {
    const quantos = aApagar.map((s) => `«${s.name}» (${vinculos.filter((v) => v.sector_id === s.id).length} atendente(s))`);
    throw new Recusa(
      `Apagar setor pede confirmação: chame de novo com \`confirmar_apagar: true\`. Seriam apagados: ${quantos.join(", ")}. ` +
        "Quem estava no setor fica sem ele (a jornada, a carga e as conversas da pessoa não mudam). Nada foi gravado.",
    );
  }

  // As pessoas: só quem já faz parte da equipe (aceitou o convite).
  const membros = atendentes.length > 0 ? await lerMembros(c.admin, c.orgId) : [];
  const pessoas = atendentes.map((a, i) => {
    const membro = acharMembro(membros, a.pessoa);
    if (atendentes.findIndex((b) => acharMembro(membros, b.pessoa).user_id === membro.user_id) !== i) {
      throw new Recusa(`atendentes[${i}]: a pessoa «${a.pessoa}» aparece duas vezes. Mande a lista INTEIRA de setores dela numa entrada só.`);
    }
    return { pedido: a, membro };
  });

  // Os setores de cada pessoa: existentes, ou criados neste mesmo pedido.
  const restantes = existentes.filter((e) => !aApagar.includes(e));
  const setorDoAtendente = (nome: string): string | { criarDoPlano: number } => {
    const plano = planos.findIndex((p) => chaveDoNome(p.nomeFinal) === chaveDoNome(nome) || p.alvo?.id === nome.trim());
    if (plano >= 0) return planos[plano]!.alvo?.id ?? { criarDoPlano: plano };
    return acharPorNomeOuId(restantes, nome, (e) => e.name, {
      singular: "setor",
      comoListar: `Crie-o em \`setores\` nesta mesma chamada. ${COMO_LISTAR}`,
    }).id;
  };
  const pedidosDosAtendentes = pessoas.map((p) => ({ ...p, alvos: p.pedido.setores.map(setorDoAtendente) }));

  // ── 2. Gravar: setores, depois quem é de cada um, depois o que sai ───────
  const resultadoDosSetores: Array<{ id: string; nome: string; desfecho: Desfecho; mudancas?: string[] }> = [];
  const idDoPlano: string[] = [];
  for (const plano of planos) {
    const { alvo, nomeFinal, campos } = plano;
    if (!alvo) {
      const novo = sectorCreateSchema.safeParse({
        name: nomeFinal,
        ...(campos.description !== undefined ? { description: campos.description } : {}),
        ...(campos.schedule !== undefined ? { schedule: campos.schedule } : {}),
      });
      if (!novo.success) throw new Recusa(`O setor «${nomeFinal}» não passou na conferência da criação.`);
      const { data, error } = await c.admin
        .from("attendant_sectors")
        .insert({
          organization_id: c.orgId,
          name: novo.data.name,
          description: novo.data.description,
          // Omitir o horário = `{}` no banco = 24 horas (o padrão da coluna), como a rota.
          ...(novo.data.schedule ? { schedule: novo.data.schedule } : {}),
          ...(campos.color !== undefined ? { color: campos.color } : {}),
        })
        .select("id, name")
        .single();
      if (error || !data) {
        if (error?.code === "23505") throw new Recusa(`Já existe um setor «${nomeFinal}» nesta empresa (o banco recusou o nome repetido). ${COMO_LISTAR}`);
        throw new Error(`não consegui criar o setor «${nomeFinal}»: ${error?.message ?? "sem linha"}`);
      }
      const criado = data as { id: string; name: string };
      void audit({
        action: "attendant.sector_created",
        actorUserId: c.autorUserId,
        organizationId: c.orgId,
        resourceType: "attendant_sectors",
        resourceId: criado.id,
        requestId: c.requestId,
        bypassedRls: true,
        metadata: { name: criado.name, via: "mcp_plataforma" },
      });
      idDoPlano.push(criado.id);
      resultadoDosSetores.push({ id: criado.id, nome: criado.name, desfecho: "criou" });
      continue;
    }

    idDoPlano.push(alvo.id);
    const mudou: Record<string, unknown> = {};
    if (campos.name !== undefined && campos.name !== alvo.name) mudou.name = campos.name;
    if (campos.description !== undefined && (campos.description ?? null) !== (alvo.description ?? null)) mudou.description = campos.description;
    if (campos.color !== undefined && (campos.color ?? null) !== (alvo.color ?? null)) mudou.color = campos.color;
    if (campos.schedule !== undefined && !mesmoHorario(alvo.schedule, campos.schedule as Horario)) mudou.schedule = campos.schedule;
    if (Object.keys(mudou).length === 0) {
      resultadoDosSetores.push({ id: alvo.id, nome: alvo.name, desfecho: "ja_estava" });
      continue;
    }
    const { data, error } = await c.admin
      .from("attendant_sectors")
      .update({ ...mudou, updated_at: new Date().toISOString() })
      .eq("organization_id", c.orgId)
      .eq("id", alvo.id)
      .select("id, name, color")
      .maybeSingle();
    if (error) {
      if (error.code === "23505") throw new Recusa(`Já existe um setor «${nomeFinal}» nesta empresa (o banco recusou o nome repetido). ${COMO_LISTAR}`);
      throw new Error(`não consegui ajustar o setor «${alvo.name}»: ${error.message}`);
    }
    if (!data) throw new Recusa(`O setor «${alvo.name}» sumiu enquanto era ajustado. Chame de novo.`);
    void audit({
      action: "attendant.sector_updated",
      actorUserId: c.autorUserId,
      organizationId: c.orgId,
      resourceType: "attendant_sectors",
      resourceId: alvo.id,
      requestId: c.requestId,
      bypassedRls: true,
      metadata: {
        fields_changed: Object.keys(mudou),
        name: (data as { name: string }).name,
        ...("color" in mudou ? { color_from: alvo.color, color_to: (data as { color: string | null }).color } : {}),
        via: "mcp_plataforma",
      },
    });
    const rotulo: Record<string, string> = { name: "nome", description: "descrição", color: "cor", schedule: "horário" };
    resultadoDosSetores.push({ id: alvo.id, nome: nomeFinal, desfecho: "atualizou", mudancas: Object.keys(mudou).map((k) => rotulo[k] ?? k) });
  }

  // Quem é de cada setor: a lista de cada pessoa SUBSTITUI a dela. Insere antes de apagar.
  const resultadoDosAtendentes: Array<{ pessoa: string; setores: string[]; desfecho: Desfecho }> = [];
  const avisos: string[] = [];
  const nomeDoId = new Map<string, string>([
    ...existentes.map((s) => [s.id, s.name] as [string, string]),
    ...resultadoDosSetores.map((s) => [s.id, s.nome] as [string, string]),
  ]);
  for (const { membro, alvos } of pedidosDosAtendentes) {
    const desejadas = [...new Set(alvos.map((a) => (typeof a === "string" ? a : idDoPlano[a.criarDoPlano]!)))].sort();
    const antes = vinculos.filter((v) => v.user_id === membro.user_id).map((v) => v.sector_id).sort();
    const quem = membro.email ?? membro.user_id;
    const nomes = desejadas.map((id) => nomeDoId.get(id) ?? id);
    const papel = membro.papel as Role;
    if (desejadas.length > 0 && !roleAtLeast(papel, "agent")) {
      avisos.push(`${quem} tem o papel «${papel}», que não atende: fica no setor, mas não conta na fila nem aparece na aba Atendimento. Para atender, o papel precisa ser agent ou acima (tela Equipe).`);
    }
    if (antes.join(",") === desejadas.join(",")) {
      resultadoDosAtendentes.push({ pessoa: quem, setores: nomes, desfecho: "ja_estava" });
      continue;
    }
    if (desejadas.length > 0) {
      const agora = new Date().toISOString();
      const { error } = await c.admin.from("attendant_sector_members").upsert(
        desejadas.map((sectorId) => ({ organization_id: c.orgId, user_id: membro.user_id, sector_id: sectorId, updated_at: agora })),
        { onConflict: "organization_id,user_id,sector_id" },
      );
      if (error) throw new Error(`não consegui pôr ${quem} nos setores: ${error.message}`);
    }
    const sobrando = antes.filter((id) => !desejadas.includes(id));
    if (sobrando.length > 0) {
      const { error } = await c.admin
        .from("attendant_sector_members")
        .delete()
        .eq("organization_id", c.orgId)
        .eq("user_id", membro.user_id)
        .in("sector_id", sobrando);
      if (error) throw new Error(`não consegui tirar ${quem} dos setores antigos: ${error.message}`);
    }
    void audit({
      action: "attendant.sector_assigned",
      actorUserId: c.autorUserId,
      organizationId: c.orgId,
      resourceType: "attendant_sector_members",
      resourceId: membro.user_id,
      requestId: c.requestId,
      bypassedRls: true,
      metadata: { target_user_id: membro.user_id, from_sector_ids: antes, to_sector_ids: desejadas, via: "mcp_plataforma" },
    });
    resultadoDosAtendentes.push({ pessoa: quem, setores: nomes, desfecho: "atualizou" });
  }

  const apagados: Array<{ id?: string; nome: string; desfecho: "apagou" | "nao_existia"; atendentes_soltos?: number }> = naoExistiam.map(
    (nome) => ({ nome, desfecho: "nao_existia" as const }),
  );
  for (const s of aApagar) {
    const soltos = vinculos.filter((v) => v.sector_id === s.id).map((v) => v.user_id);
    const { data, error } = await c.admin
      .from("attendant_sectors")
      .delete()
      .eq("organization_id", c.orgId)
      .eq("id", s.id)
      .select("id, name")
      .maybeSingle();
    if (error) throw new Error(`não consegui apagar o setor «${s.name}»: ${error.message}`);
    if (!data) {
      apagados.push({ id: s.id, nome: s.name, desfecho: "nao_existia" });
      continue;
    }
    void audit({
      action: "attendant.sector_deleted",
      actorUserId: c.autorUserId,
      organizationId: c.orgId,
      resourceType: "attendant_sectors",
      resourceId: s.id,
      requestId: c.requestId,
      bypassedRls: true,
      metadata: { name: s.name, released_user_ids: soltos, via: "mcp_plataforma" },
    });
    apagados.push({ id: s.id, nome: s.name, desfecho: "apagou", atendentes_soltos: soltos.length });
  }

  return {
    ...(resultadoDosSetores.length > 0 ? { setores: resultadoDosSetores } : {}),
    ...(resultadoDosAtendentes.length > 0 ? { atendentes: resultadoDosAtendentes } : {}),
    ...(apagados.length > 0 ? { apagados } : {}),
    ...(avisos.length > 0 ? { avisos } : {}),
  };
}

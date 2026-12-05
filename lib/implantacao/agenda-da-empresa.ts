/**
 * FORK MIA (MIA-607) — o que a AGENDA de um cliente ainda só fazia pela tela:
 * os PRAZOS, os ENDEREÇOS salvos e os DIAS FORA DA ROTINA (o feriado, a folga,
 * o sábado excepcional).
 *
 * São três espelhos de rotas finas do upstream. A impressão de cada rota mora
 * em `tests/unit/mcp-de-implantacao-espelhos.test.ts`: mudou a rota, o teste
 * reprova e manda reler a operação daqui.
 *
 * ── Os prazos (`PATCH /api/v1/agenda/configuracao`) ──────────────────────
 *
 * A rota valida com `agendaSettingsWriteSchema` e grava pela
 * `fn_agenda_settings`, que confere de novo os mesmos limites e exige uma
 * PESSOA logada, gerente, com a verificação em duas etapas provada na sessão.
 * O token de plataforma não tem sessão. A saída é a das duas opções vizinhas da
 * agenda (`colegas_podem_mexer_na_agenda` e o Meet aberto, .81): o mesmo
 * schema, a mesma chave (`settings.agenda`, que a função SUBSTITUI inteira, com
 * só as três chaves) e a mesma trilha (`agenda.settings_updated`), gravados
 * pelo servidor com comparar-e-trocar. A impressão da função do banco também
 * fica no teste dos espelhos: regra nova lá, o teste manda trazer para cá.
 *
 * ── Os endereços (`POST /api/v1/agenda/enderecos`) ───────────────────────
 *
 * A mesma normalização (`normalizarEndereco`) e o mesmo teto
 * (`TETO_DE_ENDERECO`), a mesma chave de repetição do índice único (o endereço
 * sem caixa, sem espaço nas pontas), o 23505 como "já estava" e a mesma trilha
 * (`agenda.endereco_salvo`). A rota não apaga endereço, e aqui também não.
 *
 * ── Os dias fora da rotina (`POST` e `DELETE /api/v1/agenda/excecoes`) ───
 *
 * O mesmo contrato do corpo (`criarSchema` da rota: data AAAA-MM-DD, faixa em
 * minutos de 0 a 1440, fim depois do começo, motivo até 200), a mesma chave de
 * repetição do índice único (pessoa, dia, minuto do começo), o DELETE de
 * verdade (a exceção consciente da rota: um bloqueio é regra que vale enquanto
 * está lá) e as mesmas trilhas (`agenda.dia_bloqueado`, `agenda.dia_aberto`,
 * `agenda.bloqueio_removido`). Na rota, quem decide de quem é a agenda é a RLS
 * (a pessoa, ou gerente); aqui a pessoa tem de ser da equipe ativa do cliente.
 *
 * A mais que a rota, nas três: o pedido igual ao gravado responde `ja_estava`
 * e não grava, e cada item recusado não derruba os outros.
 */
import { z } from "zod";

import { normalizarEndereco, TETO_DE_ENDERECO } from "@/lib/agenda/enderecos";
import { audit } from "@/lib/audit";
import { Recusa } from "@/lib/mcp-plataforma/recusa";
import { agendaSettingsSchema, agendaSettingsWriteSchema } from "@/lib/schemas/settings";

import { mesmoConteudo, mudarSettingsDaOrganizacao, type Desfecho, type Implantacao } from "./base";
import { acharMembro, lerMembros, type Membro } from "./equipe";

// ── Os prazos ────────────────────────────────────────────────────────────

export type PrazosDaAgenda = z.infer<typeof agendaSettingsWriteSchema>;

export interface PedidoDePrazos {
  /** Quantos minutos depois do FIM do horário o sistema pede a confirmação de presença. */
  confirmacao_minutos?: number;
  /** Quantos minutos depois do fim o contato fica protegido das cobranças por silêncio. */
  protecao_minutos?: number;
  /** Quantos minutos um pedido não confirmado segura o horário antes de soltá-lo. */
  validade_do_pedido_minutos?: number;
}

/** O que vale hoje: o gravado, ou os padrões que a rota e o motor usam quando nada foi gravado. */
export function prazosEmVigor(settings: Record<string, unknown>): PrazosDaAgenda {
  return agendaSettingsSchema.parse(settings.agenda);
}

/** Os prazos em português, para a resposta e a leitura. */
export function prazosLidos(p: PrazosDaAgenda): Required<PedidoDePrazos> {
  return {
    confirmacao_minutos: p.confirmation_delay_minutes,
    protecao_minutos: p.unknown_protection_minutes,
    validade_do_pedido_minutos: p.pending_expires_after_minutes,
  };
}

export async function definirPrazosDaAgenda(
  c: Implantacao,
  pedido: PedidoDePrazos,
): Promise<{ desfecho: Desfecho; prazos: Required<PedidoDePrazos>; mudancas: string[] }> {
  if (
    pedido.confirmacao_minutos === undefined &&
    pedido.protecao_minutos === undefined &&
    pedido.validade_do_pedido_minutos === undefined
  ) {
    throw new Recusa(
      "Informe ao menos um prazo: `confirmacao_minutos`, `protecao_minutos` ou `validade_do_pedido_minutos`. " +
        "Os que não vierem ficam como estão (veja os atuais em plataforma_ver_configuracao, seção agenda).",
    );
  }

  let gravados: PrazosDaAgenda | null = null;
  let mudancas: string[] = [];
  const { mudou } = await mudarSettingsDaOrganizacao(c.admin, c.orgId, (settings) => {
    const atual = prazosEmVigor(settings);
    const candidato = {
      confirmation_delay_minutes: pedido.confirmacao_minutos ?? atual.confirmation_delay_minutes,
      unknown_protection_minutes: pedido.protecao_minutos ?? atual.unknown_protection_minutes,
      pending_expires_after_minutes: pedido.validade_do_pedido_minutos ?? atual.pending_expires_after_minutes,
    };
    // A régua da rota (e a da função do banco, que confere os mesmos limites).
    const lido = agendaSettingsWriteSchema.safeParse(candidato);
    if (!lido.success) {
      throw new Recusa(
        "Os prazos não fecham: " +
          lido.error.issues.map((i) => i.message).join("; ") +
          ". Confirmação e proteção vão de 1 a 10080 minutos (7 dias), a proteção não pode ser menor que a confirmação, " +
          "e a validade do pedido vai de 15 a 10080. Nada foi gravado.",
      );
    }
    gravados = lido.data;
    mudancas = (
      [
        ["confirmation_delay_minutes", "confirmação"],
        ["unknown_protection_minutes", "proteção"],
        ["pending_expires_after_minutes", "validade do pedido"],
      ] as const
    )
      .filter(([k]) => lido.data[k] !== atual[k])
      .map(([, rotulo]) => rotulo);
    // Igual ao que vale (gravado ou padrão): nada a gravar.
    if (mesmoConteudo(atual, lido.data)) return null;
    return { ...settings, agenda: lido.data };
  });

  const prazos = (gravados ?? prazosEmVigor({})) as PrazosDaAgenda;
  if (mudou) {
    // A mesma linha de `PATCH /api/v1/agenda/configuracao`.
    void audit({
      action: "agenda.settings_updated",
      organizationId: c.orgId,
      actorUserId: c.autorUserId,
      requestId: c.requestId,
      resourceType: "organization",
      resourceId: c.orgId,
      metadata: { ...prazos, via: "mcp_plataforma" },
    });
  }
  return { desfecho: mudou ? "atualizou" : "ja_estava", prazos: prazosLidos(prazos), mudancas: mudou ? mudancas : [] };
}

// ── Os endereços ─────────────────────────────────────────────────────────

/** Quantos endereços uma chamada aceita. */
export const TETO_DE_ENDERECOS_POR_CHAMADA = 30;

export interface EnderecoGarantido {
  posicao: number;
  endereco: string;
  desfecho: "criou" | "ja_estava" | "recusado";
  motivo?: string;
}

/** A chave do índice único `calendar_locations_org_endereco_key`: `lower(btrim(address))`. */
const chaveDoEndereco = (e: string) => normalizarEndereco(e).toLowerCase();

/** Os endereços salvos de propósito (não os usados em tipo ou compromisso), em ordem. */
export async function lerEnderecosSalvos(admin: Implantacao["admin"], orgId: string): Promise<string[]> {
  const { data, error } = await admin
    .from("calendar_locations")
    .select("address")
    .eq("organization_id", orgId)
    .order("address", { ascending: true })
    .limit(500);
  if (error) throw new Error(`não consegui ler os endereços da agenda: ${error.message}`);
  return ((data ?? []) as Array<{ address: string }>).map((l) => l.address);
}

export async function garantirEnderecosDaAgenda(
  c: Implantacao,
  enderecos: readonly string[],
): Promise<{ criados: number; ja_estavam: number; recusados: number; enderecos: EnderecoGarantido[] }> {
  if (enderecos.length === 0) throw new Recusa("Informe ao menos um endereço em `enderecos`.");
  if (enderecos.length > TETO_DE_ENDERECOS_POR_CHAMADA) {
    throw new Recusa(`\`enderecos\` aceita até ${TETO_DE_ENDERECOS_POR_CHAMADA} por chamada. Divida em mais chamadas. Nada foi gravado.`);
  }
  const conhecidos = new Set((await lerEnderecosSalvos(c.admin, c.orgId)).map(chaveDoEndereco));
  const saida: EnderecoGarantido[] = [];

  for (const [i, bruto] of enderecos.entries()) {
    const address = normalizarEndereco(String(bruto ?? ""));
    const base = { posicao: i + 1, endereco: address };
    // O corpo da rota: 1 a TETO_DE_ENDERECO caracteres depois do trim.
    if (address.length === 0 || address.length > TETO_DE_ENDERECO) {
      saida.push({ ...base, desfecho: "recusado", motivo: `endereço ${i + 1}: o endereço vai de 1 a ${TETO_DE_ENDERECO} caracteres.` });
      continue;
    }
    if (conhecidos.has(chaveDoEndereco(address))) {
      saida.push({ ...base, desfecho: "ja_estava" });
      continue;
    }
    const { error } = await c.admin
      .from("calendar_locations")
      .insert({ organization_id: c.orgId, address, created_by: c.autorUserId })
      .select("address")
      .single();
    // 23505: o índice único achou o mesmo endereço (salvo no meio desta chamada). A rota responde `already_saved`.
    if (error?.code === "23505") {
      conhecidos.add(chaveDoEndereco(address));
      saida.push({ ...base, desfecho: "ja_estava" });
      continue;
    }
    if (error) throw new Error(`não consegui salvar o endereço ${i + 1}: ${error.message}`);
    conhecidos.add(chaveDoEndereco(address));
    void audit({
      action: "agenda.endereco_salvo",
      organizationId: c.orgId,
      actorUserId: c.autorUserId,
      requestId: c.requestId,
      resourceType: "calendar_location",
      metadata: { address, via: "mcp_plataforma" },
    });
    saida.push({ ...base, desfecho: "criou" });
  }

  return {
    criados: saida.filter((x) => x.desfecho === "criou").length,
    ja_estavam: saida.filter((x) => x.desfecho === "ja_estava").length,
    recusados: saida.filter((x) => x.desfecho === "recusado").length,
    enderecos: saida,
  };
}

// ── Os dias fora da rotina ───────────────────────────────────────────────

/** Quantos dias uma chamada aceita (cada dia pode valer para a equipe inteira). */
export const TETO_DE_DIAS_POR_CHAMADA = 60;

/**
 * O corpo do `POST /api/v1/agenda/excecoes`, campo a campo (o schema da rota
 * não é exportado; a impressão dela, no teste dos espelhos, guarda a cópia).
 */
export const excecaoSchema = z
  .object({
    exception_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use uma data em AAAA-MM-DD"),
    is_unavailable: z.boolean().default(true),
    start_minute: z.number().int().min(0).max(1440).default(0),
    end_minute: z.number().int().min(0).max(1440).default(1440),
    reason: z.string().trim().max(200).optional(),
  })
  .refine((v) => v.end_minute > v.start_minute, {
    message: "O fim precisa ser depois do começo.",
    path: ["end_minute"],
  });

export interface DiaPedido {
  /** AAAA-MM-DD. */
  data: string;
  /** E-mails (ou ids) de pessoas da equipe. Sem isto, `toda_a_equipe` tem de vir. */
  pessoas?: string[];
  /** true: vale para cada pessoa ATIVA da equipe hoje. */
  toda_a_equipe?: boolean;
  /** "HH:MM". Sem `inicio` e `fim`, o dia inteiro. */
  inicio?: string;
  /** "HH:MM", ou "24:00" para o fim do dia. */
  fim?: string;
  /** true ABRE uma faixa que a jornada não tem (o sábado excepcional). Padrão: false, fecha. */
  abre?: boolean;
  motivo?: string | null;
  /** true tira o bloqueio (ou a abertura) desta pessoa, deste dia, que começa neste horário. */
  remover?: boolean;
}

export interface DiaGarantido {
  posicao: number;
  data: string;
  pessoa: string;
  desfecho: "criou" | "removeu" | "ja_estava" | "recusado";
  id?: string;
  motivo?: string;
}

const COLUNAS = "id, user_id, exception_date, is_unavailable, start_minute, end_minute, reason";

type Excecao = {
  id: string;
  user_id: string;
  exception_date: string;
  is_unavailable: boolean;
  start_minute: number;
  end_minute: number;
  reason: string | null;
};

/** "HH:MM" (ou "24:00") em minutos desde 00:00, no fuso da jornada da pessoa, como a tabela guarda. */
export function minutosDaHora(hora: string): number | null {
  const m = /^(\d{2}):(\d{2})$/.exec(hora.trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h === 24 && min === 0) return 1440;
  if (h > 23 || min > 59) return null;
  return h * 60 + min;
}

const horaDosMinutos = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;

/** Data de calendário que existe (o regex da rota aceita 2026-02-31; o banco, não). */
function dataExiste(texto: string): boolean {
  const d = new Date(`${texto}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === texto;
}

/** Os dias fora da rotina de hoje em diante (a mesma janela padrão da lista da rota). */
export async function lerDiasForaDaRotina(
  admin: Implantacao["admin"],
  orgId: string,
  membros: readonly Membro[],
  hoje = new Date().toISOString().slice(0, 10),
): Promise<Array<Record<string, unknown>>> {
  const { data, error } = await admin
    .from("calendar_availability_exceptions")
    .select(COLUNAS)
    .eq("organization_id", orgId)
    .gte("exception_date", hoje)
    .order("exception_date", { ascending: true })
    .limit(500);
  if (error) throw new Error(`não consegui ler os dias fora da rotina: ${error.message}`);
  return ((data ?? []) as Excecao[]).map((e) => ({
    id: e.id,
    data: e.exception_date,
    pessoa: membros.find((m) => m.user_id === e.user_id)?.email ?? e.user_id,
    abre: !e.is_unavailable,
    dia_inteiro: e.start_minute === 0 && e.end_minute === 1440,
    inicio: horaDosMinutos(e.start_minute),
    fim: horaDosMinutos(e.end_minute),
    motivo: e.reason,
  }));
}

export async function garantirDiasForaDaRotina(
  c: Implantacao,
  dias: readonly DiaPedido[],
): Promise<{ criados: number; removidos: number; ja_estavam: number; recusados: number; dias: DiaGarantido[] }> {
  if (dias.length === 0) throw new Recusa("Informe ao menos um dia em `dias`.");
  if (dias.length > TETO_DE_DIAS_POR_CHAMADA) {
    throw new Recusa(`\`dias\` aceita até ${TETO_DE_DIAS_POR_CHAMADA} por chamada. Divida em mais chamadas. Nada foi gravado.`);
  }
  const membros = await lerMembros(c.admin, c.orgId);
  const ativos = membros.filter((m) => m.ativo);
  const saida: DiaGarantido[] = [];

  for (const [i, dia] of dias.entries()) {
    const posicao = i + 1;
    const recusar = (pessoa: string, motivo: string) =>
      saida.push({ posicao, data: String(dia.data ?? ""), pessoa, desfecho: "recusado", motivo: `dia ${posicao}: ${motivo}` });

    // Quem: a lista nomeada OU a equipe inteira, nunca os dois nem nenhum.
    const nomeadas = dia.pessoas ?? [];
    if ((nomeadas.length > 0) === (dia.toda_a_equipe === true)) {
      recusar("", "informe `pessoas` (os e-mails) OU `toda_a_equipe: true`, um dos dois.");
      continue;
    }

    // A faixa: sem início e fim, o dia inteiro (0..1440, nunca nulo: a UNIQUE não colide nulo com nulo).
    const inicio = dia.inicio === undefined ? 0 : minutosDaHora(dia.inicio);
    const fim = dia.fim === undefined ? 1440 : minutosDaHora(dia.fim);
    if (inicio === null || fim === null) {
      recusar("", 'use "HH:MM" de 24 horas em `inicio` e `fim` (o fim pode ser "24:00").');
      continue;
    }
    const lido = excecaoSchema.safeParse({
      exception_date: dia.data,
      is_unavailable: dia.abre !== true,
      start_minute: inicio,
      end_minute: fim,
      reason: dia.motivo ?? undefined,
    });
    if (!lido.success) {
      recusar("", `${lido.error.issues[0]?.message ?? "o dia não passou na conferência"}. O motivo vai até 200 caracteres.`);
      continue;
    }
    if (!dataExiste(lido.data.exception_date)) {
      recusar("", `${lido.data.exception_date} não é uma data do calendário.`);
      continue;
    }
    const pedido = lido.data;
    const motivo = pedido.reason ? pedido.reason : null;

    let alvos: Membro[];
    if (dia.toda_a_equipe === true) {
      alvos = ativos;
      if (alvos.length === 0) {
        recusar("", "a equipe deste cliente não tem ninguém ativo.");
        continue;
      }
    } else {
      alvos = [];
      for (const ref of nomeadas) {
        try {
          const m = acharMembro(membros, ref);
          if (!alvos.some((a) => a.user_id === m.user_id)) alvos.push(m);
        } catch (err) {
          if (!(err instanceof Recusa)) throw err;
          recusar(ref, err.message);
        }
      }
    }

    for (const membro of alvos) {
      const pessoa = membro.email ?? membro.user_id;
      const base = { posicao, data: pedido.exception_date, pessoa };
      // A chave do índice único `calendar_exceptions_pessoa_dia_faixa_key`.
      const { data: achada, error: erroLeitura } = await c.admin
        .from("calendar_availability_exceptions")
        .select(COLUNAS)
        .eq("organization_id", c.orgId)
        .eq("user_id", membro.user_id)
        .eq("exception_date", pedido.exception_date)
        .eq("start_minute", pedido.start_minute)
        .maybeSingle();
      if (erroLeitura) throw new Error(`não consegui ler os dias fora da rotina: ${erroLeitura.message}`);
      const atual = achada as Excecao | null;

      if (dia.remover === true) {
        if (!atual) {
          saida.push({ ...base, desfecho: "ja_estava" });
          continue;
        }
        const { data: apagada, error } = await c.admin
          .from("calendar_availability_exceptions")
          .delete()
          .eq("id", atual.id)
          .eq("organization_id", c.orgId)
          .select("id, exception_date")
          .maybeSingle();
        if (error) throw new Error(`não consegui tirar o dia ${posicao}: ${error.message}`);
        if (!apagada) {
          saida.push({ ...base, desfecho: "ja_estava" });
          continue;
        }
        // A mesma linha do `DELETE` da rota.
        void audit({
          action: "agenda.bloqueio_removido",
          organizationId: c.orgId,
          actorUserId: c.autorUserId,
          requestId: c.requestId,
          resourceType: "calendar_availability_exception",
          resourceId: atual.id,
          metadata: { exception_date: atual.exception_date, via: "mcp_plataforma" },
        });
        saida.push({ ...base, desfecho: "removeu", id: atual.id });
        continue;
      }

      if (atual) {
        const igual =
          atual.end_minute === pedido.end_minute &&
          atual.is_unavailable === pedido.is_unavailable &&
          (atual.reason ?? null) === motivo;
        if (igual) {
          saida.push({ ...base, desfecho: "ja_estava", id: atual.id });
        } else {
          // A rota responde 409 e não sobrescreve. Aqui também: a recusa diz como trocar.
          saida.push({
            ...base,
            desfecho: "recusado",
            id: atual.id,
            motivo:
              `dia ${posicao}: ${pessoa} já tem ${atual.is_unavailable ? "um bloqueio" : "uma abertura"} neste dia começando às ${horaDosMinutos(atual.start_minute)} ` +
              `(até ${horaDosMinutos(atual.end_minute)}${atual.reason ? `, «${atual.reason}»` : ""}). Para trocar, mande o mesmo dia com \`remover: true\` e depois o novo.`,
          });
        }
        continue;
      }

      const { data: criada, error } = await c.admin
        .from("calendar_availability_exceptions")
        .insert({
          organization_id: c.orgId,
          user_id: membro.user_id,
          exception_date: pedido.exception_date,
          is_unavailable: pedido.is_unavailable,
          start_minute: pedido.start_minute,
          end_minute: pedido.end_minute,
          reason: motivo,
        })
        .select(COLUNAS)
        .single();
      if (error?.code === "23505") {
        // Gravado no meio desta chamada: a próxima chamada compara e responde.
        saida.push({ ...base, desfecho: "recusado", motivo: `dia ${posicao}: ${pessoa} ganhou um registro neste dia e horário enquanto esta chamada rodava. Chame de novo.` });
        continue;
      }
      if (error) throw new Error(`não consegui gravar o dia ${posicao}: ${error.message}`);
      const linha = criada as Excecao;
      // A mesma linha do `POST` da rota.
      void audit({
        action: pedido.is_unavailable ? "agenda.dia_bloqueado" : "agenda.dia_aberto",
        organizationId: c.orgId,
        actorUserId: c.autorUserId,
        requestId: c.requestId,
        resourceType: "calendar_availability_exception",
        resourceId: linha.id,
        metadata: {
          exception_date: pedido.exception_date,
          dono: membro.user_id,
          dia_inteiro: pedido.start_minute === 0 && pedido.end_minute === 1440,
          via: "mcp_plataforma",
        },
      });
      saida.push({ ...base, desfecho: "criou", id: linha.id });
    }
  }

  return {
    criados: saida.filter((x) => x.desfecho === "criou").length,
    removidos: saida.filter((x) => x.desfecho === "removeu").length,
    ja_estavam: saida.filter((x) => x.desfecho === "ja_estava").length,
    recusados: saida.filter((x) => x.desfecho === "recusado").length,
    dias: saida,
  };
}

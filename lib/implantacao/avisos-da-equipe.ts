/**
 * FORK MIA (MIA-469) — OS DOIS AVISOS DA EQUIPE DO CLIENTE pelo MCP de plataforma.
 *
 * ── O que são ─────────────────────────────────────────────────────────────
 *
 *   aviso de caso         o WhatsApp da equipe recebe o caso que a IA abre (e a
 *                         proposta). Destino `fixo` (o número da empresa) ou
 *                         `responsavel` (a cadeia conversa → negócio → carteira →
 *                         número da empresa, pelo WhatsApp de cada pessoa da
 *                         equipe, #3803), com a marca "Não enviar aviso de caso"
 *                         por pessoa (#4989). Tela: Casos › Avisos.
 *   aviso de agendamento  o WhatsApp do dono recebe cada horário marcado,
 *                         remarcado e cancelado, e o resumo das 7h (0753); pode ir
 *                         também a um grupo (9060), lembrar antes do horário
 *                         (9326) e calar o resumo no dia sem agenda (9434). Tela:
 *                         Agenda › Avisos.
 *
 * ── O caminho da tela que isto espelha ────────────────────────────────────
 *
 * `PUT`/`PATCH /api/v1/ai/cases/alerta` e `PUT /api/v1/agenda/aviso`. As portas
 * do banco (`fn_definir_aviso_de_caso`, `fn_definir_aviso_de_agendamento`, a do
 * lembrete e a do resumo) exigem SESSÃO de admin com as duas etapas provadas, e
 * o token de plataforma não tem sessão. A gravação vai pelas cópias do fork,
 * `fn_mia_aviso_de_caso_pela_plataforma` e `fn_mia_aviso_de_agendamento_pela_plataforma`
 * (migration 9180), com o mesmo corpo e o token como ator: o molde da 9022 e da
 * 9045. A marca "Não enviar aviso de caso" vai pela MESMA função da tela
 * (`gravarMembrosSemAviso`), e o modelo e o grupo pelas mesmas conferências
 * (`carregarModeloDoAviso`, `confereGrupoDaConexao`). As auditorias são as da
 * tela. As duas rotas e as quatro funções do banco estão na cerca
 * `tests/unit/mcp-de-implantacao-espelhos.test.ts`.
 *
 * ── O que é diferente da tela, e por quê ──────────────────────────────────
 *
 * 1. Só o que VEIO muda: o resto fica como está gravado (a tela manda o
 *    formulário inteiro porque o tem na mão). Sem `ligado`, nada liga: o aviso
 *    novo nasce DESLIGADO, como na tela.
 * 2. A pessoa chega pelo e-mail (ou id), e o telefone só sai com os 4 últimos
 *    dígitos, na resposta e na trilha.
 * 3. "Esse número já é de um cliente" é a mesma pergunta da tela, feita como
 *    recusa que ensina: chame de novo com `confirma_numero_de_cliente: true`.
 * 4. Na empresa de demonstração, gravar é livre, LIGAR é recusado: o aviso é
 *    uma mensagem de WhatsApp.
 *
 * Nada aqui manda mensagem: não há "enviar teste" (é da tela) e nenhum número é
 * criado ou trocado na conexão.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { confereGrupoDaConexao } from "@/lib/agenda/grupo-do-aviso-de-agendamento";
import { audit } from "@/lib/audit";
import { transportaMensagem } from "@/lib/channels/capabilities";
import { nomeDoCanal } from "@/lib/channels/estado";
import { FRASE_DA_DEMONSTRACAO } from "@/lib/demonstracao/trava";
import { mascara } from "@/lib/escalacao/aviso-ao-suporte";
import { carregarModeloDoAviso, type MotivoDoModeloRecusado } from "@/lib/escalacao/modelo-do-aviso";
import { gravarMembrosSemAviso, membrosSemAvisoDeclarados, type MudancaDaMarca } from "@/lib/escalacao/membros-sem-aviso";
import { limparCacheDoNumeroInterno } from "@/lib/escalacao/numero-interno-de-aviso";
import { criarDepsDeGrupos } from "@/lib/grupos/servico";
import { Recusa } from "@/lib/mcp-plataforma/recusa";
import type { createAdminClient } from "@/lib/supabase/admin";

import type { Desfecho, Implantacao, OrganizacaoDaImplantacao } from "./base";
import { acharCanal, lerCanais, type CanalDaEmpresa } from "./canal";
import { acharMembro, lerMembros, type Membro } from "./equipe";

/** As cópias do fork das portas do upstream, com o token como ator (9180). */
export const FUNCAO_DO_AVISO_DE_CASO = "fn_mia_aviso_de_caso_pela_plataforma";
export const FUNCAO_DO_AVISO_DE_AGENDAMENTO = "fn_mia_aviso_de_agendamento_pela_plataforma";

/** O teto das listas da tela (`.max(200)` no corpo da rota). */
export const TETO_DA_EQUIPE_NO_AVISO = 200;

/** A forma E.164 que o banco aceita (o CHECK da 0292 e da 0753). */
export const E164 = /^\+[1-9][0-9]{7,14}$/;

export type ModoDoDestino = "fixo" | "responsavel";

export interface AvisoDeCasoPedido {
  /** Id, nome ou telefone da conexão que MANDA o aviso. */
  conexao?: string;
  /** O número que RECEBE (o da empresa, no modo `fixo`; o de reserva, no `responsavel`). */
  telefone?: string;
  rotulo?: string | null;
  ligado?: boolean;
  destino?: ModoDoDestino;
  responder_pelo_whatsapp?: boolean;
  modelo_id?: string | null;
  confirma_numero_de_cliente?: boolean;
  /** O WhatsApp pessoal de cada pessoa da equipe; `null` apaga. Quem não vem fica como está. */
  whatsapp_da_equipe?: Array<{ pessoa: string; whatsapp: string | null }>;
  /** "Não enviar aviso de caso" por pessoa. Quem não vem fica como está. */
  nao_avisar?: Array<{ pessoa: string; nao_avisar: boolean }>;
}

export interface AvisoDeAgendamentoPedido {
  usar_numero_do_aviso_de_caso?: boolean;
  conexao?: string;
  telefone?: string;
  /** Um grupo da mesma conexão (`...@g.us`), destino EXTRA; `null` tira. */
  grupo?: string | null;
  ligado?: boolean;
  lembrar_antes?: boolean;
  resumo_so_com_agendamento?: boolean;
  confirma_numero_de_cliente?: boolean;
}

interface LinhaDoAvisoDeCaso {
  channel_session_id: string | null;
  telefone_destino: string;
  rotulo: string | null;
  ligado: boolean;
  resposta_whatsapp_habilitada: boolean;
  destino_modo: string | null;
  modelo_id: string | null;
}

interface LinhaDoAvisoDeAgendamento {
  usa_numero_do_aviso_de_caso: boolean;
  channel_session_id: string | null;
  telefone_destino: string | null;
  grupo_destino: string | null;
  ligado: boolean;
  lembrar_antes: boolean | null;
  resumo_so_com_agendamento: boolean | null;
}

/** Os 4 últimos dígitos, e nada mais (a regra do Paperclip e da trilha append-only). */
function finalDo(telefone: string | null | undefined): string | null {
  return telefone ? mascara(telefone) : null;
}

/** O que a tela normaliza no WhatsApp da pessoa: dígitos com `+` na frente. */
function normalizar(numero: string): string {
  return `+${numero.replace(/\D/g, "")}`;
}

async function lerAvisoDeCaso(admin: SupabaseClient, orgId: string): Promise<LinhaDoAvisoDeCaso | null> {
  const { data, error } = await admin
    .from("config_aviso_de_caso")
    .select("channel_session_id, telefone_destino, rotulo, ligado, resposta_whatsapp_habilitada, destino_modo, modelo_id")
    .eq("organization_id", orgId)
    .maybeSingle();
  if (error) throw new Error(`não consegui ler o aviso de caso: ${error.message}`);
  return (data ?? null) as LinhaDoAvisoDeCaso | null;
}

async function lerAvisoDeAgendamento(admin: SupabaseClient, orgId: string): Promise<LinhaDoAvisoDeAgendamento | null> {
  const { data, error } = await admin
    .from("config_aviso_de_agendamento")
    .select("usa_numero_do_aviso_de_caso, channel_session_id, telefone_destino, grupo_destino, ligado, lembrar_antes, resumo_so_com_agendamento")
    .eq("organization_id", orgId)
    .maybeSingle();
  if (error) throw new Error(`não consegui ler o aviso de agendamento: ${error.message}`);
  return (data ?? null) as LinhaDoAvisoDeAgendamento | null;
}

/** O WhatsApp pessoal de cada membro ATIVO (`user_organizations.whatsapp_e164`). */
async function lerWhatsappsDaEquipe(admin: SupabaseClient, orgId: string): Promise<Map<string, string | null>> {
  const { data, error } = await admin
    .from("user_organizations")
    .select("user_id, whatsapp_e164")
    .eq("organization_id", orgId)
    .is("revoked_at", null);
  if (error) throw new Error(`não consegui ler o WhatsApp da equipe: ${error.message}`);
  return new Map(
    ((data ?? []) as Array<{ user_id: string; whatsapp_e164: string | null }>).map((l) => [String(l.user_id), l.whatsapp_e164 ?? null]),
  );
}

function canalLido(canais: CanalDaEmpresa[], id: string | null): { id: string; nome: string } | null {
  if (!id) return null;
  const canal = canais.find((x) => x.id === id);
  return { id, nome: canal ? nomeDoCanal(canal) : "conexão arquivada" };
}

/** A leitura dos dois avisos: a seção `avisos_da_equipe` de `plataforma_ver_configuracao` e a volta da escrita. */
export interface AvisosDaEquipeLidos {
  aviso_de_caso: null | {
    ligado: boolean;
    conexao: { id: string; nome: string } | null;
    telefone_final: string | null;
    rotulo: string | null;
    destino: ModoDoDestino;
    responder_pelo_whatsapp: boolean;
    modelo_id: string | null;
  };
  /** Cada pessoa ativa: o final do WhatsApp dela e a marca "Não enviar aviso de caso". */
  equipe: Array<{ pessoa: string; user_id: string; whatsapp_final: string | null; nao_avisar: boolean }>;
  aviso_de_agendamento: null | {
    ligado: boolean;
    usa_numero_do_aviso_de_caso: boolean;
    conexao: { id: string; nome: string } | null;
    telefone_final: string | null;
    grupo_final: string | null;
    lembrar_antes: boolean;
    resumo_so_com_agendamento: boolean;
  };
  onde_na_tela: string;
}

export async function lerAvisosDaEquipe(
  admin: SupabaseClient,
  orgId: string,
  settings: Record<string, unknown>,
): Promise<AvisosDaEquipeLidos> {
  const [caso, agenda, membros, whatsapps, canais] = await Promise.all([
    lerAvisoDeCaso(admin, orgId),
    lerAvisoDeAgendamento(admin, orgId),
    lerMembros(admin, orgId),
    lerWhatsappsDaEquipe(admin, orgId),
    lerCanais(admin, orgId),
  ]);
  return retratoDosAvisos(caso, agenda, membros, whatsapps, membrosSemAvisoDeclarados(settings), canais);
}

function retratoDosAvisos(
  caso: LinhaDoAvisoDeCaso | null,
  agenda: LinhaDoAvisoDeAgendamento | null,
  membros: Membro[],
  whatsapps: Map<string, string | null>,
  marcados: Set<string>,
  canais: CanalDaEmpresa[],
): AvisosDaEquipeLidos {
  return {
    aviso_de_caso: caso
      ? {
          ligado: caso.ligado === true,
          conexao: canalLido(canais, caso.channel_session_id),
          telefone_final: finalDo(caso.telefone_destino),
          rotulo: caso.rotulo ?? null,
          destino: caso.destino_modo === "responsavel" ? "responsavel" : "fixo",
          responder_pelo_whatsapp: caso.resposta_whatsapp_habilitada === true,
          modelo_id: caso.modelo_id ?? null,
        }
      : null,
    equipe: membros
      .filter((m) => m.ativo)
      .map((m) => ({
        pessoa: m.email ?? m.user_id,
        user_id: m.user_id,
        whatsapp_final: finalDo(whatsapps.get(m.user_id)),
        nao_avisar: marcados.has(m.user_id),
      })),
    aviso_de_agendamento: agenda
      ? {
          ligado: agenda.ligado === true,
          usa_numero_do_aviso_de_caso: agenda.usa_numero_do_aviso_de_caso === true,
          conexao: canalLido(canais, agenda.channel_session_id),
          telefone_final: finalDo(agenda.telefone_destino),
          grupo_final: agenda.grupo_destino ? mascara(agenda.grupo_destino) : null,
          lembrar_antes: agenda.lembrar_antes === true,
          resumo_so_com_agendamento: agenda.resumo_so_com_agendamento === true,
        }
      : null,
    onde_na_tela: "Casos › Avisos (/app/ai/cases/avisos) e Agenda › Avisos (/app/agenda/avisos)",
  };
}

/** A conexão que manda o aviso: da empresa, não arquivada, de mensagem. */
function conexaoQueManda(canais: CanalDaEmpresa[], referencia: string, campo: string): CanalDaEmpresa {
  const canal = acharCanal(canais, referencia);
  if (!transportaMensagem(canal.provider)) {
    throw new Recusa(`\`${campo}\`: a conexão «${nomeDoCanal(canal)}» não é um número de mensagem, e o aviso sai por WhatsApp.`);
  }
  return canal;
}

const FRASE_DO_ATOR =
  "O token desta chamada não pode gravar os avisos: ele precisa estar vivo, ter a caixinha \"Montar a implantação\" e ter sido criado por um admin de plataforma de escopo cheio.";

/** A frase de cada recusa da cópia do aviso de caso (as mensagens são as da porta do upstream). */
function fraseDoAvisoDeCaso(mensagem: string): string | null {
  const tabela: Array<[string, string]> = [
    ["aviso_de_caso_sem_token_de_plataforma", FRASE_DO_ATOR],
    ["aviso_de_caso_sem_admin_de_plataforma", FRASE_DO_ATOR],
    ["aviso_de_caso_telefone_invalido", "`aviso_de_caso.telefone` não é válido. Use o código do país, só dígitos com + na frente. Ex.: +5531999998888."],
    ["aviso_de_caso_destino_invalido", "`aviso_de_caso.destino` é \"fixo\" (o número da empresa) ou \"responsavel\" (quem atende a conversa)."],
    ["aviso_de_caso_canal_invalido", "A conexão do aviso de caso foi arquivada ou não é desta organização. Veja as conexões em plataforma_ver_configuracao, seção canais."],
    ["aviso_de_caso_modelo_invalido", "`aviso_de_caso.modelo_id` não é um modelo da conexão escolhida. Veja os modelos de cada número em plataforma_ver_configuracao, seção modelos_aprovados."],
    [
      "aviso_de_caso_numero_da_propria_org",
      "Esse é um dos números conectados desta empresa. Ele não pode receber os avisos, senão um responde ao outro sem parar. Use o WhatsApp de uma pessoa ou outro número.",
    ],
    ["aviso_de_caso_whatsapp_invalido", "Um dos números em `aviso_de_caso.whatsapp_da_equipe` não é válido. Use o código do país, ex.: +5531999998888 (ou null para apagar)."],
    [
      "aviso_de_caso_numero_de_cliente",
      "Esse número já é de um CLIENTE desta empresa. O número do aviso vira interno: se você continuar, as mensagens dessa pessoa param de chegar ao CRM. " +
        "Confirme com o cliente e, se for isso mesmo, chame de novo com `aviso_de_caso.confirma_numero_de_cliente: true`.",
    ],
  ];
  return tabela.find(([nome]) => mensagem.includes(nome))?.[1] ?? null;
}

function fraseDoAvisoDeAgendamento(mensagem: string): string | null {
  const tabela: Array<[string, string]> = [
    ["aviso_de_agendamento_sem_token_de_plataforma", FRASE_DO_ATOR],
    ["aviso_de_agendamento_sem_admin_de_plataforma", FRASE_DO_ATOR],
    [
      "aviso_de_agendamento_sem_aviso_de_caso",
      "O aviso de caso ainda não tem número, então não dá para usar o número dele. Configure `aviso_de_caso` (pode ser na mesma chamada) ou informe `conexao` e `telefone` próprios da agenda.",
    ],
    ["aviso_de_agendamento_telefone_invalido", "`aviso_de_agendamento.telefone` não é válido. Use o código do país, ex.: +5531999998888."],
    ["aviso_de_agendamento_canal_invalido", "A conexão do aviso de agendamento foi arquivada ou não é desta organização. Veja as conexões em plataforma_ver_configuracao, seção canais."],
    [
      "aviso_de_agendamento_numero_da_propria_org",
      "Esse é um dos números conectados desta empresa. Ele não pode receber os avisos, senão um responde ao outro sem parar.",
    ],
    ["aviso_de_agendamento_grupo_invalido", "`aviso_de_agendamento.grupo` não é um grupo válido: é o id do grupo, terminado em @g.us."],
    [
      "aviso_de_agendamento_numero_de_cliente",
      "Esse número já é de um CLIENTE desta empresa. O número do aviso vira interno: se você continuar, as mensagens dessa pessoa param de chegar ao CRM. " +
        "Confirme com o cliente e, se for isso mesmo, chame de novo com `aviso_de_agendamento.confirma_numero_de_cliente: true`.",
    ],
  ];
  return tabela.find(([nome]) => mensagem.includes(nome))?.[1] ?? null;
}

/** Por que o modelo escolhido não serve: as frases da rota (`RECUSAS_DO_MODELO`). */
const MODELO_RECUSADO: Record<MotivoDoModeloRecusado, string> = {
  inexistente: "Esse modelo não existe mais nesta conta. Escolha outro modelo aprovado (plataforma_ver_configuracao, seção modelos_aprovados).",
  outra_conexao: "Esse modelo não é da conexão escolhida. Escolha um dos modelos aprovados dela (plataforma_ver_configuracao, seção modelos_aprovados).",
  nao_aprovado: "Esse modelo ainda não está aprovado. Escolha um modelo aprovado.",
  variaveis: "O modelo precisa ter uma variável só, no texto: é nela que o aviso entra.",
  indeterminado: "Não foi possível conferir o modelo agora. Tente de novo em instantes.",
};

export interface AvisoConfigurado {
  desfecho: Desfecho;
  mudancas: string[];
}

export interface AvisosConfigurados {
  aviso_de_caso?: AvisoConfigurado;
  aviso_de_agendamento?: AvisoConfigurado;
  avisos_da_equipe: AvisosDaEquipeLidos;
}

/**
 * Grava os dois avisos. `tokenId` é o ator das cópias do fork. O aviso de caso
 * vem antes: o de agendamento pode usar o número dele.
 */
export async function configurarAvisosDaEquipe(
  c: Implantacao,
  org: OrganizacaoDaImplantacao,
  tokenId: string,
  pedido: { aviso_de_caso?: AvisoDeCasoPedido; aviso_de_agendamento?: AvisoDeAgendamentoPedido },
  avisos: string[],
): Promise<AvisosConfigurados> {
  if (!pedido.aviso_de_caso && !pedido.aviso_de_agendamento) {
    throw new Recusa(
      "Informe ao menos uma seção: `aviso_de_caso` ou `aviso_de_agendamento`. Para só ver o que está gravado, use plataforma_ver_configuracao, seção avisos_da_equipe.",
    );
  }
  const [membros, canais] = await Promise.all([lerMembros(c.admin, c.orgId), lerCanais(c.admin, c.orgId)]);
  const saida: Omit<AvisosConfigurados, "avisos_da_equipe"> = {};
  if (pedido.aviso_de_caso) saida.aviso_de_caso = await configurarAvisoDeCaso(c, org, tokenId, pedido.aviso_de_caso, membros, canais, avisos);
  if (pedido.aviso_de_agendamento) {
    saida.aviso_de_agendamento = await configurarAvisoDeAgendamento(c, org, tokenId, pedido.aviso_de_agendamento, canais, avisos);
  }
  // Relida DEPOIS das escritas: a marca vive em `settings`, que a gravação mudou.
  const { data, error } = await c.admin.from("organizations").select("settings").eq("id", c.orgId).maybeSingle();
  if (error) throw new Error(`não consegui reler a organização: ${error.message}`);
  const settings = ((data as { settings?: Record<string, unknown> | null } | null)?.settings ?? {}) as Record<string, unknown>;
  return { ...saida, avisos_da_equipe: await lerAvisosDaEquipe(c.admin, c.orgId, settings) };
}

async function configurarAvisoDeCaso(
  c: Implantacao,
  org: OrganizacaoDaImplantacao,
  tokenId: string,
  p: AvisoDeCasoPedido,
  membros: Membro[],
  canais: CanalDaEmpresa[],
  avisos: string[],
): Promise<AvisoConfigurado> {
  if ((p.whatsapp_da_equipe?.length ?? 0) > TETO_DA_EQUIPE_NO_AVISO || (p.nao_avisar?.length ?? 0) > TETO_DA_EQUIPE_NO_AVISO) {
    throw new Recusa(`Até ${TETO_DA_EQUIPE_NO_AVISO} pessoas por chamada em \`whatsapp_da_equipe\` e em \`nao_avisar\`.`);
  }
  const mexeNaConfiguracao =
    p.conexao !== undefined ||
    p.telefone !== undefined ||
    p.rotulo !== undefined ||
    p.ligado !== undefined ||
    p.destino !== undefined ||
    p.responder_pelo_whatsapp !== undefined ||
    p.modelo_id !== undefined ||
    p.whatsapp_da_equipe !== undefined;
  if (!mexeNaConfiguracao && p.nao_avisar === undefined) {
    throw new Recusa(
      "`aviso_de_caso` veio sem nenhum ajuste. Informe ao menos um: `conexao`, `telefone`, `destino`, `ligado`, `rotulo`, `responder_pelo_whatsapp`, `modelo_id`, `whatsapp_da_equipe` ou `nao_avisar`.",
    );
  }

  const atual = await lerAvisoDeCaso(c.admin, c.orgId);
  const mudancas: string[] = [];
  let modo: ModoDoDestino = atual?.destino_modo === "responsavel" ? "responsavel" : "fixo";

  if (mexeNaConfiguracao) {
    if (!atual && (p.conexao === undefined || p.telefone === undefined)) {
      throw new Recusa(
        "Esta empresa ainda não tem aviso de caso. Para criar, informe `conexao` (a conexão que MANDA o aviso) e `telefone` (o número que RECEBE, com o código do país). " +
          'Ex.: { "conexao": "Recepção", "telefone": "+5531999998888", "destino": "fixo" }. Ele nasce desligado; para ligar, `ligado: true`.',
      );
    }
    const canal = p.conexao !== undefined ? conexaoQueManda(canais, p.conexao, "aviso_de_caso.conexao") : null;
    const canalId = canal?.id ?? atual?.channel_session_id ?? null;
    if (!canalId) {
      throw new Recusa("A conexão que mandava o aviso de caso foi apagada. Informe `aviso_de_caso.conexao`.");
    }
    const telefone = p.telefone ?? atual!.telefone_destino;
    modo = p.destino ?? modo;
    const ligado = p.ligado ?? atual?.ligado ?? false;
    const responder = p.responder_pelo_whatsapp ?? atual?.resposta_whatsapp_habilitada ?? false;
    const rotulo = p.rotulo !== undefined ? (p.rotulo?.trim() || null) : (atual?.rotulo ?? null);
    const trocouConexao = canalId !== (atual?.channel_session_id ?? null);
    let modelo: string | null;
    if (p.modelo_id !== undefined) modelo = p.modelo_id;
    else if (trocouConexao && atual?.modelo_id) {
      // O modelo é DA conexão: trocar de número sem escolher outro deixa sem modelo (a tela faz o mesmo ao trocar).
      modelo = null;
      avisos.push("A conexão do aviso de caso mudou e o modelo escolhido era da anterior: o aviso ficou sem modelo. Se a conexão nova só manda modelo, informe `modelo_id`.");
    } else modelo = atual?.modelo_id ?? null;

    if (org.demonstracao && ligado && atual?.ligado !== true) {
      throw new Recusa(`${FRASE_DA_DEMONSTRACAO} Ligar o aviso de caso é mandar WhatsApp à equipe, então não acontece aqui. Grave com \`ligado: false\`.`);
    }

    // O WhatsApp de cada pessoa: chave AUSENTE para quem não veio (#3935).
    const whatsapps = await lerWhatsappsDaEquipe(c.admin, c.orgId);
    const responsaveis = p.whatsapp_da_equipe?.map((w, i) => {
      const membro = acharMembro(membros, w.pessoa);
      if (w.whatsapp !== null && !E164.test(normalizar(w.whatsapp))) {
        throw new Recusa(`\`aviso_de_caso.whatsapp_da_equipe[${i}].whatsapp\` não é válido. Use o código do país, ex.: +5531999998888 (ou null para apagar).`);
      }
      return { user_id: membro.user_id, whatsapp: w.whatsapp };
    });
    const mudouWhatsapp = (responsaveis ?? []).filter((r) => {
      const antes = whatsapps.get(r.user_id) ?? null;
      const depois = r.whatsapp === null ? null : normalizar(r.whatsapp);
      return antes !== depois;
    });

    if (modelo) {
      const avaliacao = await carregarModeloDoAviso(c.admin, { organizationId: c.orgId, channelSessionId: canalId, modeloId: modelo });
      if (!avaliacao.ok) throw new Recusa(MODELO_RECUSADO[avaliacao.motivo]);
    }

    if (!atual) mudancas.push("aviso de caso criado");
    else {
      if (trocouConexao) mudancas.push("conexão");
      if (telefone !== atual.telefone_destino) mudancas.push("número que recebe");
      if (rotulo !== (atual.rotulo ?? null)) mudancas.push("rótulo");
      if (ligado !== atual.ligado) mudancas.push(ligado ? "ligado" : "desligado");
      if (modo !== (atual.destino_modo === "responsavel" ? "responsavel" : "fixo")) mudancas.push("destino");
      if (responder !== atual.resposta_whatsapp_habilitada) mudancas.push("responder pelo WhatsApp");
      if (modelo !== (atual.modelo_id ?? null)) mudancas.push("modelo");
    }
    if (mudouWhatsapp.length > 0) mudancas.push("WhatsApp da equipe");

    if (mudancas.length > 0) {
      const { data, error } = await c.admin.rpc(FUNCAO_DO_AVISO_DE_CASO, {
        p_org: c.orgId,
        p_token: tokenId,
        p_channel: canalId,
        p_telefone: telefone,
        p_rotulo: rotulo,
        p_ligado: ligado,
        p_confirma_contato: p.confirma_numero_de_cliente === true,
        p_resposta_whatsapp_habilitada: responder,
        p_destino_modo: modo,
        // Só quem MUDOU vai com a chave `whatsapp`: o resto fica fora da lista (não mexe).
        p_responsaveis: responsaveis === undefined ? null : mudouWhatsapp,
        p_modelo: modelo,
      });
      if (error) {
        const frase = fraseDoAvisoDeCaso(error.message ?? "");
        if (frase) throw new Recusa(frase);
        throw new Error(`não consegui gravar o aviso de caso: ${error.message}`);
      }
      const resultado = (data ?? {}) as { trocou_numero?: boolean; antes_ligado?: boolean; destino_e_de_membro?: boolean };
      // O número novo é interno NESTE processo já (a tela da agenda faz o mesmo).
      limparCacheDoNumeroInterno();
      // A mesma linha do `PUT /api/v1/ai/cases/alerta`, com o número mascarado.
      void audit({
        action: "ai.case_alert_settings_changed",
        organizationId: c.orgId,
        actorUserId: c.autorUserId,
        resourceType: "config_aviso_de_caso",
        resourceId: c.orgId,
        requestId: c.requestId,
        metadata: {
          destino_mascarado: mascara(telefone),
          trocou_numero: Boolean(resultado.trocou_numero),
          antes_ligado: Boolean(resultado.antes_ligado),
          depois_ligado: ligado,
          resposta_whatsapp_habilitada: responder,
          canal: canalId,
          modelo,
          confirmou_contato: p.confirma_numero_de_cliente === true,
          autorizacao_do_destino: resultado.destino_e_de_membro
            ? "membro_da_equipe"
            : p.confirma_numero_de_cliente === true
              ? "confirmacao_explicita"
              : "sem_confirmacao",
          destino_modo: modo,
          membros_com_whatsapp: mudouWhatsapp.filter((r) => typeof r.whatsapp === "string" && r.whatsapp !== "").length,
          via: "mcp_plataforma",
        },
      });
      if (resultado.trocou_numero) {
        avisos.push(
          resultado.destino_e_de_membro
            ? `O aviso de caso vai para ${mascara(telefone)}, o WhatsApp de uma pessoa da equipe: ele continua chegando ao CRM como cliente.`
            : `O número ${mascara(telefone)} passa a ser INTERNO: o que chegar dele deixa de virar contato, conversa e atendimento.`,
        );
      }
      if (!ligado) avisos.push("O aviso de caso está DESLIGADO: nada sai até alguém ligar (`ligado: true`, ou o interruptor da tela).");
      if (modo === "responsavel") {
        avisos.push(
          "No modo responsável o aviso vai ao WhatsApp de quem atende a conversa (depois do negócio e da carteira); quem não tem WhatsApp na equipe é pulado e o caso cai no número da empresa.",
        );
      }
    }
  }

  if (p.nao_avisar !== undefined) {
    const marcados = membrosSemAvisoDeclarados(org.settings);
    const pedidas: MudancaDaMarca[] = p.nao_avisar.map((m) => ({ user_id: acharMembro(membros, m.pessoa).user_id, nao_avisar: m.nao_avisar }));
    const mudancasDaMarca = pedidas.filter((m) => m.nao_avisar !== marcados.has(m.user_id));
    if (mudancasDaMarca.length > 0) {
      const r = await gravarMembrosSemAviso(c.admin as ReturnType<typeof createAdminClient>, c.orgId, mudancasDaMarca);
      if (!r.ok) {
        throw new Recusa(
          mudancas.length > 0
            ? "O resto do aviso de caso foi salvo, mas a marca \"Não enviar aviso de caso\" não (outra gravação chegou no meio). Chame de novo só com `nao_avisar`."
            : "Não consegui salvar \"Não enviar aviso de caso\" (outra gravação chegou no meio). Chame de novo.",
        );
      }
      // A mesma linha da tela (`gravarMarca` da rota), com as contagens do que gravou.
      void audit({
        action: "ai.case_alert_nao_avisar_changed",
        organizationId: c.orgId,
        actorUserId: c.autorUserId,
        resourceType: "config_aviso_de_caso",
        resourceId: c.orgId,
        requestId: c.requestId,
        metadata: { ligados: r.ligados, desligados: r.desligados, ignorados: r.ignorados, via: "mcp_plataforma" },
      });
      mudancas.push("não enviar aviso de caso");
    }
    if (modo !== "responsavel") {
      avisos.push("\"Não enviar aviso de caso\" só vale no destino `responsavel`: no `fixo` o aviso vai sempre ao número da empresa.");
    }
  }

  return { desfecho: mudancas.length === 0 ? "ja_estava" : mudancas.includes("aviso de caso criado") ? "criou" : "atualizou", mudancas };
}

async function configurarAvisoDeAgendamento(
  c: Implantacao,
  org: OrganizacaoDaImplantacao,
  tokenId: string,
  p: AvisoDeAgendamentoPedido,
  canais: CanalDaEmpresa[],
  avisos: string[],
): Promise<AvisoConfigurado> {
  const algumAjuste =
    p.usar_numero_do_aviso_de_caso !== undefined ||
    p.conexao !== undefined ||
    p.telefone !== undefined ||
    p.grupo !== undefined ||
    p.ligado !== undefined ||
    p.lembrar_antes !== undefined ||
    p.resumo_so_com_agendamento !== undefined;
  if (!algumAjuste) {
    throw new Recusa(
      "`aviso_de_agendamento` veio sem nenhum ajuste. Informe ao menos um: `usar_numero_do_aviso_de_caso`, `conexao` e `telefone`, `grupo`, `ligado`, `lembrar_antes` ou `resumo_so_com_agendamento`.",
    );
  }
  const proprio = p.conexao !== undefined || p.telefone !== undefined;
  if (p.usar_numero_do_aviso_de_caso === true && proprio) {
    throw new Recusa("`usar_numero_do_aviso_de_caso: true` e `conexao`/`telefone` não andam juntos: ou a agenda usa o número do aviso de caso, ou um número próprio.");
  }

  const atual = await lerAvisoDeAgendamento(c.admin, c.orgId);
  const usa = p.usar_numero_do_aviso_de_caso ?? (proprio ? false : atual?.usa_numero_do_aviso_de_caso);
  if (usa === undefined) {
    throw new Recusa(
      "Esta empresa ainda não tem aviso de agendamento. Para criar, diga para onde ele vai: `usar_numero_do_aviso_de_caso: true` (o mesmo número e conexão do aviso de caso) " +
        'ou `conexao` e `telefone` próprios. Ex.: { "usar_numero_do_aviso_de_caso": true, "resumo_so_com_agendamento": true }. Ele nasce desligado; para ligar, `ligado: true`.',
    );
  }
  let canalId: string | null = null;
  let telefone: string | null = null;
  if (!usa) {
    const canal = p.conexao !== undefined ? conexaoQueManda(canais, p.conexao, "aviso_de_agendamento.conexao") : null;
    canalId = canal?.id ?? (atual && !atual.usa_numero_do_aviso_de_caso ? atual.channel_session_id : null);
    telefone = p.telefone ?? (atual && !atual.usa_numero_do_aviso_de_caso ? atual.telefone_destino : null);
    if (!canalId || !telefone) {
      throw new Recusa("Com número próprio, a agenda precisa de `aviso_de_agendamento.conexao` (a conexão que manda) e `aviso_de_agendamento.telefone` (o número que recebe).");
    }
  }
  const grupo = p.grupo !== undefined ? (p.grupo?.trim() || null) : (atual?.grupo_destino ?? null);
  const ligado = p.ligado ?? atual?.ligado ?? false;

  if (org.demonstracao && ligado && atual?.ligado !== true) {
    throw new Recusa(`${FRASE_DA_DEMONSTRACAO} Ligar o aviso de agendamento é mandar WhatsApp ao dono, então não acontece aqui. Grave com \`ligado: false\`.`);
  }

  // O grupo é desta conexão? A mesma conferência da rota (só o canal sabe). Roda
  // também quando só a conexão mudou: o grupo da conexão antiga não serve à nova.
  // Mesmo grupo na mesma conexão não pergunta nada ao canal.
  if (grupo) {
    const caso = usa || atual?.usa_numero_do_aviso_de_caso ? await lerAvisoDeCaso(c.admin, c.orgId) : null;
    const conferencia = await confereGrupoDaConexao(criarDepsDeGrupos(c.admin), {
      organizationId: c.orgId,
      channelSessionId: usa ? (caso?.channel_session_id ?? null) : canalId,
      grupo,
      grupoAtual: atual?.grupo_destino ?? null,
      // A conexão EFETIVA de quando o grupo foi salvo (com o número do aviso de caso, a dele).
      conexaoAtual: atual ? (atual.usa_numero_do_aviso_de_caso ? (caso?.channel_session_id ?? null) : atual.channel_session_id) : null,
    });
    if (conferencia === "fora_da_conexao") {
      throw new Recusa("`aviso_de_agendamento.grupo` não é um grupo em que o número da conexão do aviso está. Escolha um grupo dessa conexão (o id termina em @g.us).");
    }
    if (conferencia === "sem_resposta") {
      throw new Recusa("O WhatsApp desta conexão não respondeu, e o grupo não pôde ser conferido. Tente de novo em instantes.");
    }
  }

  const mudancas: string[] = [];
  if (!atual) mudancas.push("aviso de agendamento criado");
  else {
    if (usa !== atual.usa_numero_do_aviso_de_caso) mudancas.push(usa ? "usa o número do aviso de caso" : "número próprio");
    if (!usa && canalId !== atual.channel_session_id) mudancas.push("conexão");
    if (!usa && telefone !== atual.telefone_destino) mudancas.push("número que recebe");
    if (grupo !== (atual.grupo_destino ?? null)) mudancas.push(grupo ? "grupo" : "sem grupo");
    if (ligado !== atual.ligado) mudancas.push(ligado ? "ligado" : "desligado");
  }
  if (p.lembrar_antes !== undefined && p.lembrar_antes !== (atual?.lembrar_antes === true)) mudancas.push("lembrar antes do horário");
  if (p.resumo_so_com_agendamento !== undefined && p.resumo_so_com_agendamento !== (atual?.resumo_so_com_agendamento === true)) {
    mudancas.push("resumo das 7h só com agendamento");
  }
  if (mudancas.length === 0) return { desfecho: "ja_estava", mudancas };

  const { data, error } = await c.admin.rpc(FUNCAO_DO_AVISO_DE_AGENDAMENTO, {
    p_org: c.orgId,
    p_token: tokenId,
    p_usa_numero_do_aviso_de_caso: usa,
    p_channel: usa ? null : canalId,
    p_telefone: usa ? null : telefone,
    p_ligado: ligado,
    p_confirma_contato: p.confirma_numero_de_cliente === true,
    p_grupo: grupo,
    // `null` = não mexe na escolha gravada (o ausente do corpo da rota).
    p_lembrar_antes: p.lembrar_antes ?? null,
    p_resumo_so_com_agendamento: p.resumo_so_com_agendamento ?? null,
  });
  if (error) {
    const frase = fraseDoAvisoDeAgendamento(error.message ?? "");
    if (frase) throw new Recusa(frase);
    throw new Error(`não consegui gravar o aviso de agendamento: ${error.message}`);
  }
  limparCacheDoNumeroInterno();
  const resultado = (data ?? {}) as {
    trocou_numero?: boolean;
    antes_ligado?: boolean;
    antes_lembrava?: boolean;
    antes_resumo_so_com_agendamento?: boolean;
  };
  // A mesma linha do `PUT /api/v1/agenda/aviso`, com o número mascarado.
  void audit({
    action: "agenda.aviso_whatsapp_configurado",
    organizationId: c.orgId,
    actorUserId: c.autorUserId,
    resourceType: "config_aviso_de_agendamento",
    resourceId: c.orgId,
    requestId: c.requestId,
    metadata: {
      usa_numero_do_aviso_de_caso: usa,
      destino_mascarado: usa || !telefone ? null : mascara(telefone),
      canal: usa ? null : canalId,
      trocou_numero: Boolean(resultado.trocou_numero),
      antes_ligado: Boolean(resultado.antes_ligado),
      depois_ligado: ligado,
      confirmou_contato: p.confirma_numero_de_cliente === true,
      com_grupo: Boolean(grupo),
      ...(p.lembrar_antes !== undefined ? { antes_lembrava: Boolean(resultado.antes_lembrava), depois_lembra: p.lembrar_antes } : {}),
      ...(p.resumo_so_com_agendamento !== undefined
        ? {
            antes_resumo_so_com_agendamento: Boolean(resultado.antes_resumo_so_com_agendamento),
            depois_resumo_so_com_agendamento: p.resumo_so_com_agendamento,
          }
        : {}),
      via: "mcp_plataforma",
    },
  });
  if (resultado.trocou_numero && !usa && telefone) {
    avisos.push(`O número ${mascara(telefone)} passa a ser INTERNO: o que chegar dele deixa de virar contato, conversa e atendimento.`);
  }
  if (!ligado) avisos.push("O aviso de agendamento está DESLIGADO: nada sai até alguém ligar (`ligado: true`, ou o interruptor da tela).");
  if (p.resumo_so_com_agendamento === true) {
    avisos.push("O resumo das 7h passa a sair só no dia que tem agendamento; os avisos de marcado, remarcado e cancelado e o lembrete antes do horário não mudam.");
  }
  return { desfecho: atual ? "atualizou" : "criou", mudancas };
}

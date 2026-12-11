/**
 * FORK MIA (upstream 1.118, #4864, MIA-79) — a TELA INICIAL da empresa e de
 * cada pessoa: a porta que abre logo depois de entrar.
 *
 * É a chave `inicio` do mesmo jsonb do menu (`interface_settings`), na linha da
 * EMPRESA (`organizations`) e na do VÍNCULO (`user_organizations`). A do
 * vínculo vence a da empresa (`combinarInterfaces`), e nenhuma das duas abre
 * porta: `homeDaInterface` só obedece enquanto a porta estiver visível para a
 * pessoa; fora disso, a entrada volta à regra de sempre (Inbox, senão a
 * primeira área do menu).
 *
 * ── De onde vem cada regra (nenhuma é reescrita aqui) ─────────────────────
 *
 *   o formato e o vocabulário   `interfaceSettingsSchema` (só porta do catálogo)
 *   as opções oferecidas         as de `TelaInicialSelect`: o que a pessoa
 *                                enxerga, menos as portas essenciais. Na
 *                                empresa, o menu da própria empresa; na pessoa,
 *                                a interseção dela com a empresa
 *   a gravação da empresa        a de `atualizarInterfaceDaEmpresa`: troca só a
 *                                `inicio`, deixa o menu e a trava do Inbox
 *                                como estão, derruba o cache do menu de todos
 *                                (`invalidarOrg`), audita `org.interface_changed`
 *                                e publica `org.updated`
 *   a gravação da pessoa         a de `PATCH /api/v1/team/[user_id]/interface`:
 *                                só vínculo ativo e aceito, derruba o cache da
 *                                pessoa (`invalidarUsuario`) e audita
 *                                `team.interface_changed`
 *
 * ── O MENU da pessoa (MIA-553) ────────────────────────────────────────────
 *
 * O diálogo Equipe › Interface do membro grava, na mesma linha do vínculo, as
 * áreas do menu (`preset` e `destinos`) e a tela inicial. Pela mesma rota
 * (`PATCH /api/v1/team/[user_id]/interface`), a ferramenta aceita `menu` junto
 * com a `pessoa`: "completa", "simplificada" ou a lista de áreas, montado como o
 * `InterfaceEditor` monta (a lista guarda o `preset` que estava, e a `inicio`
 * sobrevive à troca de áreas), conferido pelo `interfaceSettingsSchema` e pela
 * regra da rota `interfaceTemDestino` (sobra ao menos uma área além das
 * essenciais). O menu da EMPRESA não tem rota (é a ação da tela de
 * Configurações) e fica de fora.
 *
 * O que NÃO faz: não muda papel nem permissão (o menu é apresentação, não
 * autorização), e não fala com ninguém de fora da empresa.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { audit } from "@/lib/audit";
import { invalidarOrg, invalidarUsuario } from "@/lib/auth/cache-curto";
import type { Role } from "@/lib/auth/types";
import { Recusa } from "@/lib/mcp-plataforma/recusa";
import {
  combinarInterfaces,
  destinosDaInterface,
  essencial,
  INTERFACE_COMPLETA,
  interfaceSettingsSchema,
  interfaceTemDestino,
  lerInterface,
  type InterfaceSettings,
} from "@/lib/navigation/interface";
import type { createAdminClient } from "@/lib/supabase/admin";

import { mesmoConteudo, type Desfecho, type Implantacao } from "./base";
import { acharMembro, lerMembros } from "./equipe";

/** O papel com que a tela da EMPRESA monta as opções: quem a edita é administrador. */
const PAPEL_DE_QUEM_ADMINISTRA: Role = "admin";

export interface OpcaoDeTelaInicial {
  tela: string;
  rotulo: string;
}

/** As portas que a tela ofereceria no seletor "Tela inicial" (as essenciais ficam de fora). */
export function opcoesDeTelaInicial(visiveis: unknown, papel: Role): OpcaoDeTelaInicial[] {
  return destinosDaInterface(visiveis, false, papel)
    .filter((d) => !essencial(d, papel))
    .map((d) => ({ tela: d.href, rotulo: d.label }));
}

function papelDoVinculo(role: string): Role {
  return (["viewer", "agent", "ai_operator", "manager", "admin"] as const).includes(role as Role)
    ? (role as Role)
    : "viewer";
}

function comInicio(settings: InterfaceSettings, tela: string | null): InterfaceSettings {
  const { inicio: _anterior, ...resto } = settings;
  const novo = tela ? { ...resto, inicio: tela } : resto;
  // O MESMO schema da tela e da rota confere o que vai ser gravado.
  const conferido = interfaceSettingsSchema.safeParse(novo);
  if (!conferido.success) {
    throw new Recusa(`«${tela}» não é uma tela do menu. Os valores aceitos saem de \`opcoes\` em plataforma_ver_configuracao, seção equipe.`);
  }
  return conferido.data;
}

function recusarForaDasOpcoes(tela: string, opcoes: OpcaoDeTelaInicial[], quem: string): never {
  throw new Recusa(
    `A tela «${tela}» não está no menu ${quem}, e a entrada nunca abre tela que a pessoa não enxerga (voltaria ao padrão). ` +
      (opcoes.length > 0
        ? `As opções são: ${opcoes.map((o) => `${o.tela} (${o.rotulo})`).join(", ")}. `
        : "") +
      "Para oferecer outra, primeiro a área precisa aparecer no menu (Configurações › Empresa › Menu lateral).",
  );
}

/** O menu de uma pessoa como a ferramenta o mostra: o preset e, se escolhidas uma a uma, as áreas. */
export interface MenuDaPessoa {
  preset: InterfaceSettings["preset"];
  areas: string[] | null;
}

function menuDe(settings: InterfaceSettings): MenuDaPessoa {
  return { preset: settings.preset, areas: settings.destinos ? [...settings.destinos] : null };
}

/** O que a leitura devolve: a tela da empresa, as opções e a escolha de cada pessoa. */
export interface TelasIniciais {
  da_empresa: string | null;
  opcoes_da_empresa: OpcaoDeTelaInicial[];
  por_pessoa: Map<string, string | null>;
  /** MIA-553: o menu de cada pessoa (Equipe › Interface do membro). */
  menu_por_pessoa: Map<string, MenuDaPessoa>;
}

export async function lerTelasIniciais(admin: SupabaseClient, orgId: string): Promise<TelasIniciais> {
  const [org, vinculos] = await Promise.all([
    admin.from("organizations").select("interface_settings").eq("id", orgId).maybeSingle(),
    admin.from("user_organizations").select("user_id, interface_settings").eq("organization_id", orgId),
  ]);
  if (org.error) throw new Error(`não consegui ler o menu da empresa: ${org.error.message}`);
  if (vinculos.error) throw new Error(`não consegui ler o menu da equipe: ${vinculos.error.message}`);
  const daEmpresa = (org.data as { interface_settings?: unknown } | null)?.interface_settings ?? null;
  const porPessoa = new Map<string, string | null>();
  const menuPorPessoa = new Map<string, MenuDaPessoa>();
  for (const v of (vinculos.data ?? []) as Array<{ user_id: string; interface_settings: unknown }>) {
    const settings = lerInterface(v.interface_settings).settings;
    porPessoa.set(v.user_id, settings.inicio ?? null);
    menuPorPessoa.set(v.user_id, menuDe(settings));
  }
  return {
    da_empresa: lerInterface(daEmpresa).settings.inicio ?? null,
    opcoes_da_empresa: opcoesDeTelaInicial(daEmpresa, PAPEL_DE_QUEM_ADMINISTRA),
    por_pessoa: porPessoa,
    menu_por_pessoa: menuPorPessoa,
  };
}

/** O menu pedido para uma pessoa: um dos dois presets, ou as áreas uma a uma (hrefs do catálogo). */
export type MenuPedido = "completa" | "simplificada" | readonly string[];

export interface PedidoDeTelaInicial {
  /** Um href do catálogo (ex.: "/app/kanban"), `null` para voltar ao padrão, ausente para não mexer. */
  tela?: string | null;
  /** E-mail ou id de uma pessoa da equipe. Ausente = a tela da EMPRESA. */
  pessoa?: string;
  /** MIA-553: as áreas do menu da PESSOA (exige `pessoa`). Ausente = não mexe. */
  menu?: MenuPedido;
}

export interface TelaInicialDefinida {
  desfecho: Desfecho;
  de: "empresa" | "pessoa";
  pessoa?: { user_id: string; email: string | null };
  tela_inicial: string | null;
  /** Só na da pessoa: o menu dela depois da chamada. */
  menu?: MenuDaPessoa;
  opcoes: OpcaoDeTelaInicial[];
  aviso?: string;
}

export async function definirTelaInicial(c: Implantacao, pedido: PedidoDeTelaInicial): Promise<TelaInicialDefinida> {
  const tela = pedido.tela === undefined ? undefined : pedido.tela?.trim() || null;
  const admin = c.admin as ReturnType<typeof createAdminClient>;
  if (pedido.pessoa === undefined) {
    if (pedido.menu !== undefined) {
      throw new Recusa(
        "`menu` vale só com `pessoa` (Equipe › Interface do membro). O menu da EMPRESA inteira é na tela Configurações › Empresa › Menu lateral, sem ferramenta.",
      );
    }
    if (tela === undefined) throw new Recusa('Informe `tela` (ex.: "/app/kanban", ou null para voltar ao padrão).');
    return definirDaEmpresa(admin, c, tela);
  }
  if (tela === undefined && pedido.menu === undefined) {
    throw new Recusa('Com `pessoa`, informe `tela`, `menu` ou os dois (ex.: { "pessoa": "vendedora@exemplo.invalid", "menu": "simplificada" }).');
  }
  return definirDaPessoa(admin, c, tela, pedido.pessoa, pedido.menu);
}

/** As áreas que o papel alcança e que contam para a regra "sobra ao menos uma" (sem as essenciais). */
function areasDoPapel(papel: Role): string[] {
  return destinosDaInterface(INTERFACE_COMPLETA, false, papel)
    .filter((d) => !essencial(d, papel))
    .map((d) => d.href);
}

/**
 * O menu novo do vínculo, montado como o `InterfaceEditor` monta: o preset
 * sozinho, ou as áreas com o preset que estava; a tela inicial sobrevive.
 */
function comMenu(atual: InterfaceSettings, menu: MenuPedido, papel: Role, quem: string): InterfaceSettings {
  const montado: Record<string, unknown> =
    menu === "completa" || menu === "simplificada" ? { preset: menu } : { preset: atual.preset, destinos: [...menu] };
  if (atual.inicio) montado.inicio = atual.inicio;
  const conferido = interfaceSettingsSchema.safeParse(montado);
  if (!conferido.success) {
    throw new Recusa(
      '`menu` aceita "completa", "simplificada" ou a lista de áreas pelo endereço, sem repetir (ex.: ["/app/inbox", "/app/kanban", "/app/agenda"]). ' +
        `As áreas do papel de ${quem}: ${areasDoPapel(papel).join(", ")}.`,
    );
  }
  // A regra da rota: o menu não pode deixar a pessoa só com as portas essenciais.
  if (!interfaceTemDestino(conferido.data, papel)) {
    throw new Recusa(
      `Com esse menu, ${quem} ficaria só com as áreas essenciais (perfil, segurança, notificações). ` +
        `Selecione ao menos uma área permitida ao papel (${papel}): ${areasDoPapel(papel).join(", ")}.`,
    );
  }
  return conferido.data;
}

async function definirDaEmpresa(
  // Tipado pela fábrica do cliente admin: a cerca `escrita-em-organizations-usa-cliente-admin`
  // só aceita escrita em `organizations` de um cliente que seja admin PELO TIPO.
  admin: ReturnType<typeof createAdminClient>,
  c: Implantacao,
  tela: string | null,
): Promise<TelaInicialDefinida> {
  // Comparar e trocar pelo `updated_at`, como `mudarSettingsDaOrganizacao`: o
  // menu e a trava do Inbox moram no mesmo jsonb, e outra escrita no meio não
  // pode ser desfeita por esta.
  for (let tentativa = 0; tentativa < 5; tentativa += 1) {
    const { data, error } = await admin
      .from("organizations")
      .select("interface_settings, updated_at")
      .eq("id", c.orgId)
      .maybeSingle();
    if (error) throw new Error(`não consegui ler o menu da empresa: ${error.message}`);
    if (!data) throw new Recusa(`Não existe organização com o id ${c.orgId}.`);
    const linha = data as { interface_settings: unknown; updated_at: string };
    const atual = lerInterface(linha.interface_settings).settings;
    const opcoes = opcoesDeTelaInicial(atual, PAPEL_DE_QUEM_ADMINISTRA);
    if (tela && !opcoes.some((o) => o.tela === tela)) recusarForaDasOpcoes(tela, opcoes, "da empresa");
    if ((atual.inicio ?? null) === tela) {
      return { desfecho: "ja_estava", de: "empresa", tela_inicial: tela, opcoes };
    }
    const novo = comInicio(atual, tela);

    invalidarOrg(c.orgId);
    const { data: gravado, error: erroDaEscrita } = await admin
      .from("organizations")
      .update({ interface_settings: novo })
      .eq("id", c.orgId)
      .eq("updated_at", linha.updated_at)
      .select("id");
    if (erroDaEscrita) throw new Error(`não consegui gravar a tela inicial da empresa: ${erroDaEscrita.message}`);
    if (((gravado ?? []) as unknown[]).length === 0) continue;
    invalidarOrg(c.orgId);

    await audit({
      action: "org.interface_changed",
      organizationId: c.orgId,
      actorUserId: c.autorUserId,
      resourceType: "organization",
      resourceId: c.orgId,
      requestId: c.requestId,
      metadata: { fields_changed: ["interface_settings"], interface_settings: novo, via: "mcp_plataforma" },
    });
    // O mesmo evento da tela: quem escuta "a empresa mudou" não descobre recarregando.
    const { error: erroDoEvento } = await admin.rpc("emit_event", {
      p_event_type: "org.updated",
      p_entity_kind: "organization",
      p_entity_id: c.orgId,
      p_payload: { organization_id: c.orgId },
      p_metadata: { request_id: c.requestId },
      p_organization_id: c.orgId,
    });
    if (erroDoEvento) console.error("[definirTelaInicial] emit_event failed", erroDoEvento.message);

    return {
      desfecho: "atualizou",
      de: "empresa",
      tela_inicial: tela,
      opcoes,
      aviso:
        "Vale para quem não escolheu a própria tela inicial (a da pessoa vence a da empresa) e a partir da próxima entrada. " +
        "Quem não enxerga a área continua entrando pelo padrão.",
    };
  }
  throw new Error("o menu da empresa mudou várias vezes seguidas enquanto eu gravava. Chame de novo.");
}

async function definirDaPessoa(
  admin: ReturnType<typeof createAdminClient>,
  c: Implantacao,
  tela: string | null | undefined,
  referencia: string,
  menu?: MenuPedido,
): Promise<TelaInicialDefinida> {
  const membro = acharMembro(await lerMembros(c.admin, c.orgId), referencia);
  if (!membro.entrou_em) {
    throw new Recusa(`«${referencia}» ainda não aceitou o convite: a tela inicial se escolhe depois que a pessoa entra na equipe.`);
  }
  const [{ data: org, error: erroDaEmpresa }, { data: vinculo, error: erroDoVinculo }] = await Promise.all([
    admin.from("organizations").select("interface_settings").eq("id", c.orgId).maybeSingle(),
    admin
      .from("user_organizations")
      .select("id, role, interface_settings")
      .eq("organization_id", c.orgId)
      .eq("user_id", membro.user_id)
      .is("revoked_at", null)
      .not("accepted_at", "is", null)
      .maybeSingle(),
  ]);
  if (erroDaEmpresa) throw new Error(`não consegui ler o menu da empresa: ${erroDaEmpresa.message}`);
  if (erroDoVinculo) throw new Error(`não consegui ler o vínculo da pessoa: ${erroDoVinculo.message}`);
  if (!vinculo) throw new Recusa(`«${referencia}» não tem vínculo ativo nesta empresa.`);
  const v = vinculo as { id: string; role: string; interface_settings: unknown };
  const papel = papelDoVinculo(v.role);
  const doVinculo = lerInterface(v.interface_settings).settings;
  const quem = membro.email ?? membro.user_id;
  // O menu vem antes: a tela inicial é escolhida entre as áreas do menu NOVO.
  const base = menu === undefined ? doVinculo : comMenu(doVinculo, menu, papel, quem);
  // As opções da pessoa são a INTERSEÇÃO com a empresa, como no diálogo da Equipe.
  const opcoes = opcoesDeTelaInicial(
    combinarInterfaces((org as { interface_settings?: unknown } | null)?.interface_settings ?? null, base),
    papel,
  );
  const pessoa = { user_id: membro.user_id, email: membro.email };
  if (tela && !opcoes.some((o) => o.tela === tela)) recusarForaDasOpcoes(tela, opcoes, `de ${quem}`);
  const novo = tela === undefined ? base : comInicio(base, tela);
  if (mesmoConteudo(doVinculo, novo)) {
    return { desfecho: "ja_estava", de: "pessoa", pessoa, tela_inicial: novo.inicio ?? null, menu: menuDe(novo), opcoes };
  }

  invalidarUsuario(membro.user_id);
  const { data: gravado, error } = await admin
    .from("user_organizations")
    .update({ interface_settings: novo })
    .eq("organization_id", c.orgId)
    .eq("user_id", membro.user_id)
    .eq("role", v.role)
    .is("revoked_at", null)
    .not("accepted_at", "is", null)
    .select("id");
  if (error) throw new Error(`não consegui gravar a tela inicial da pessoa: ${error.message}`);
  if (((gravado ?? []) as unknown[]).length === 0) {
    throw new Recusa("O vínculo da pessoa mudou enquanto eu gravava (papel ou acesso). Leia a equipe de novo e chame outra vez.");
  }
  invalidarUsuario(membro.user_id);

  await audit({
    action: "team.interface_changed",
    organizationId: c.orgId,
    actorUserId: c.autorUserId,
    resourceType: "membership",
    resourceId: v.id,
    requestId: c.requestId,
    metadata: { user_id: membro.user_id, interface_settings: novo, via: "mcp_plataforma" },
  });

  const telaFinal = novo.inicio ?? null;
  const avisos: string[] = [];
  if (menu !== undefined) {
    avisos.push("O menu da pessoa mudou sem ela sair da conta. É apresentação: o papel e as permissões não mudam.");
    if (tela === undefined && telaFinal && !opcoes.some((o) => o.tela === telaFinal)) {
      avisos.push(
        `A tela inicial escolhida (${telaFinal}) não está no menu novo: a pessoa passa a entrar pelo padrão até escolher outra (\`tela\`).`,
      );
    }
  }
  if (tela !== undefined) {
    avisos.push(
      tela
        ? "A tela inicial vale a partir da próxima entrada da pessoa e vence a tela inicial da empresa."
        : "A pessoa volta a entrar pela tela inicial da empresa (ou pelo padrão, se a empresa não escolheu).",
    );
  }
  return {
    desfecho: "atualizou",
    de: "pessoa",
    pessoa,
    tela_inicial: telaFinal,
    menu: menuDe(novo),
    opcoes,
    aviso: avisos.join(" "),
  };
}

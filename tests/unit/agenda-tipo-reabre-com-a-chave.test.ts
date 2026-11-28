import { Children, isValidElement, type ReactElement, type ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

/**
 * A CHAVE DO TIPO REABRE COMO FOI GRAVADA (#4006, doc 272).
 *
 * O formulário lê `defaultChecked` e o salvar manda o estado da caixa. Se a tela
 * de configuração não ler a coluna, a chave ligada reabre desmarcada e salvar sem
 * mexer DESLIGA, sem ninguém pedir. Este teste reabre a página com um banco de
 * mentira que só devolve as colunas pedidas no `select`, como o PostgREST.
 */

const TIPO_GRAVADO = {
  id: "tipo-1",
  name: "Reunião",
  levar_dados_do_negocio: true,
  buffer_before_minutes: 5,
};

/** Devolve de `linha` só o que o `select` pediu. */
function projetar(colunas: string, linha: Record<string, unknown>) {
  const pedidas = colunas.split(",").map((c) => c.trim());
  return Object.fromEntries(Object.entries(linha).filter(([k]) => pedidas.includes(k)));
}

function consulta(data: unknown) {
  const resposta = { data, error: null };
  const elo = {
    eq: () => elo,
    neq: () => elo,
    limit: () => elo,
    is: () => elo,
    order: () => elo,
    maybeSingle: () => Promise.resolve(resposta),
    then: (ok: (r: typeof resposta) => unknown) => Promise.resolve(resposta).then(ok),
  };
  return elo;
}

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from: (tabela: string) => ({
      select: (colunas: string) =>
        consulta(tabela === "calendar_event_types" ? [projetar(colunas, TIPO_GRAVADO)] : null),
    }),
  }),
}));
vi.mock("@/lib/auth/server", () => ({
  requireAuth: async () => ({ id: "u", is_platform_admin: false, idioma: "pt-BR" }),
  resolveActiveOrg: async () => ({ orgId: "org", role: "admin" }),
}));
vi.mock("@/lib/channels/selectable", () => ({ listSelectableChannels: async () => [] }));
vi.mock("@/lib/agenda/lembrete-por-modelo", () => ({ modelosQueOLembreteEnvia: async () => [] }));
vi.mock("@/lib/agenda/rotulos-dos-responsaveis", () => ({
  rotulosDosResponsaveisDaAgenda: async () => new Map(),
}));
// FORK MIA (9011, 9015): a página do fork também lê o Teams nos tipos, se a
// Microsoft está configurada e as agendas conectadas (Google e Outlook). Sem
// estes dublês elas iam ao banco e à configuração de verdade, e o teste morria
// por tempo (30 s) antes de chegar à pergunta dele.
vi.mock("@/lib/agenda-mia/tipos-com-teams", () => ({
  teamsNaTelaDeTipos: async () => ({
    disponivel: false,
    tiposComTeams: [],
    pessoasComDestinoNoOutlook: [],
    tiposTeamsDaPessoa: [],
  }),
}));
vi.mock("@/lib/agenda-mia/microsoft/config", () => ({ microsoftEstaConfigurada: async () => false }));
// A agenda do Outlook do upstream (v1.129) mora em `lib/agenda/microsoft`; a página lê as duas.
vi.mock("@/lib/agenda/microsoft/config", () => ({ microsoftEstaConfigurada: async () => false }));
vi.mock("@/components/agenda/microsoft/agendas-da-mia", () => ({
  agendasConectadasDaMia: async () => undefined,
}));
vi.mock("@/app/app/settings/tenant/agenda/_client", () => ({
  TiposDeAgendamentoClient: function TiposDeAgendamentoClient() {
    return null;
  },
}));

function acharOFormulario(no: ReactNode): ReactElement<{ tiposIniciais: unknown[] }> | null {
  for (const filho of Children.toArray(no)) {
    if (!isValidElement<{ children?: ReactNode; tiposIniciais?: unknown[] }>(filho)) continue;
    if (filho.props.tiposIniciais) return filho as ReactElement<{ tiposIniciais: unknown[] }>;
    const dentro = acharOFormulario(filho.props.children);
    if (dentro) return dentro;
  }
  return null;
}

describe("#4006 · a tela do tipo reabre com o que está no banco", () => {
  it("a chave ligada chega ligada ao formulário", async () => {
    const { default: Pagina } = await import("@/app/app/settings/tenant/agenda/page");

    const formulario = acharOFormulario(await Pagina());

    expect(formulario?.props.tiposIniciais).toEqual([
      expect.objectContaining({ id: "tipo-1", levar_dados_do_negocio: true }),
    ]);
  });
});

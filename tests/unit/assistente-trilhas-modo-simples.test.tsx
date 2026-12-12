/**
 * FORK MIA (MIA-892, revisão do #342) — O MARCADOR DA TRILHA NO MODO EM QUE O
 * EDITOR DO AGENTE ABRE.
 *
 * `assistente-trilhas-marcadores.test.ts` prova que todo `data-testid` de passo
 * existe em algum lugar do código. Não prova em qual modo do editor ele está
 * montado. O editor do agente abre na configuração SIMPLES (agente novo, ou sem
 * ajuste fora do simples), e o simples DESMONTA a grade avançada: um passo que
 * aponte para campo só do avançado deixa o destaque sem alvo e a guia esperando
 * para sempre, com a cerca estática verde. Foi o caso do `horario-da-ia` na
 * fusão v1.130 a v1.132 (MIA-537).
 *
 * Aqui o editor é montado de verdade (as abas inteiras: a aba Teste mora fora do
 * `AgentForm`), no modo simples, e para cada passo de trilha da tela
 * `/app/ai/agents/[id]` se exige:
 *
 *   - o `alvo` do passo à vista no modo simples; OU
 *   - um passo da trilha, este ou um anterior, que mande clicar no botão de
 *     abrir as configurações avançadas, com o nome que o botão tem na tela;
 *   - e, no modo avançado, o `alvo` de todo passo do editor existe (o passo
 *     "marcado" é clicado, como a pessoa faz, antes do seguinte).
 *
 * Dado fictício: Academia Alfa.
 *
 *     npx vitest run tests/unit/assistente-trilhas-modo-simples.test.tsx
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";

const ORG = "a1a1a1a1-0000-4000-8000-000000000001";
const AGENTE = "a9a9a9a9-0000-4000-8000-000000000009";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }),
  usePathname: () => `/app/ai/agents/${AGENTE}`,
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), message: vi.fn() } }));
vi.mock("@/app/app/ai/agents/[id]/_actions", () => ({
  saveAgentDraftAction: vi.fn(),
  publishAgentAction: vi.fn(),
  createMcpAgentAction: vi.fn(),
}));

import { AgentTabs } from "@/app/app/ai/agents/[id]/_components/AgentTabs";
import { TRILHAS, type Conferencia, type PassoDaTrilha, type Trilha } from "@/lib/assistente/trilhas/catalogo";

/** O nome do botão que troca para o avançado (o mesmo `t(...)` da tela). */
const BOTAO_DO_AVANCADO = "Abrir configurações avançadas";
const PREFERENCIA = "agente-configuracao-avancada";

/** `/app/ai/agents/[id]` e `/app/ai/agents/[agentId]` são a mesma forma. */
const forma = (rota: string) => rota.replace(/\[[^\]]+\]/g, "[*]");
const TELA_DO_EDITOR = "/app/ai/agents/[*]";
const ehDoEditor = (p: PassoDaTrilha) => !!p.tela && forma(p.tela) === TELA_DO_EDITOR && !!p.alvo;

const TRILHAS_DO_EDITOR = TRILHAS.filter((t) => t.passos.some(ehDoEditor));

const AGENTE_ROW = {
  id: AGENTE,
  organization_id: ORG,
  name: "Atendente da Academia Alfa",
  description: null,
  priority: 0,
  model: "claude-sonnet-5",
  system_prompt: "x",
  is_active: false,
  is_default: false,
  config: {},
  guardrails: [],
  active_kb_version_id: null,
  kind: "mcp_agent",
  published_version_id: null,
  archived_at: null,
  created_at: "2026-11-01T00:00:00Z",
  updated_at: "2026-11-01T00:00:00Z",
};

/** Rascunho sem nada fora do simples (os padrões do schema): o editor abre no simples. */
const RASCUNHO = {
  id: "v1",
  organization_id: ORG,
  agent_id: AGENTE,
  version_number: 1,
  status: "draft",
  system_prompt: "Você é o atendente da Academia Alfa. Explique os planos e marque a aula experimental.",
  provider: "anthropic",
  model: "claude-sonnet-5",
  credential_id: null,
  tool_ids: [],
  channel_session_id: null,
  max_steps: 10,
  token_budget: 50000,
  cost_budget_cents: 50,
  history_message_window: 20,
  history_token_window: 8000,
  handoff_keywords: ["falar com humano", "atendente", "pessoa real"],
  handoff_tool_enabled: true,
  cases_enabled: false,
  split_messages: false,
  split_max_chars: 600,
  followup: { enabled: false, flow_pointer_ids: [] },
  operator_enabled: false,
  operator_model: null,
  operator_tool_ids: [],
  pipeline_ids: [],
  knowledge_source_ids: [],
  trigger_config: null,
  published_at: null,
  superseded_at: null,
  created_at: "2026-11-01T00:00:00Z",
  created_by: null,
};

/** Um material no acervo: sem ele a lista de "o que ele consulta" não monta. */
const MATERIAIS = [
  { id: "m1", name: "Planos da Academia Alfa", source_type: "text", chunks_count: 3, last_index_status: "ready" },
];

function abrirEditor() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <AgentTabs
        agent={AGENTE_ROW as never}
        draft={RASCUNHO as never}
        published={null}
        base={RASCUNHO as never}
        draftObsoleto={null}
        versions={[RASCUNHO] as never}
        credentials={[]}
        provedoresDaInstalacao={["anthropic"]}
        channelSessions={[]}
        funilDeEntradaPorNumero={{}}
        numerosDoRoteador={[]}
        materiais={MATERIAIS as never}
      />
    </QueryClientProvider>,
  );
}

function elementoDoAlvo(alvo: string): HTMLElement | null {
  const seletor = alvo.endsWith("*") ? `[data-testid^="${alvo.slice(0, -1)}"]` : `[data-testid="${alvo}"]`;
  return document.querySelector<HTMLElement>(seletor);
}

function marcaOAlvo(c: Conferencia, alvo: string): boolean {
  if (c.ve === "algum") return c.de.some((d) => marcaOAlvo(d, alvo));
  return c.ve === "marcado" && c.alvo === alvo;
}

/**
 * Os passos do editor cujo `alvo` não está no modo simples e que nenhum passo
 * da trilha (este ou um anterior) manda abrir as configurações avançadas.
 */
function problemasNoSimples(t: Trilha, noSimples: (alvo: string) => boolean): string[] {
  const problemas: string[] = [];
  t.passos.forEach((p, i) => {
    if (!ehDoEditor(p) || noSimples(p.alvo!)) return;
    const mandaAbrir = t.passos.slice(0, i + 1).some((q) => q.texto.includes(BOTAO_DO_AVANCADO));
    if (!mandaAbrir) {
      problemas.push(
        `${t.id}, passo ${i + 1}: o marcador "${p.alvo}" não está no modo simples e a trilha não manda clicar em ${BOTAO_DO_AVANCADO}`,
      );
    }
  });
  return problemas;
}

/** No avançado, todo alvo do editor existe; o passo "marcado" é clicado antes do seguinte. */
function problemasNoAvancado(t: Trilha): string[] {
  const problemas: string[] = [];
  t.passos.forEach((p, i) => {
    if (!ehDoEditor(p)) return;
    const el = elementoDoAlvo(p.alvo!);
    if (!el) {
      problemas.push(`${t.id}, passo ${i + 1}: o marcador "${p.alvo}" não está nem no modo avançado`);
      return;
    }
    if (marcaOAlvo(p.conferencia, p.alvo!)) fireEvent.click(el);
  });
  return problemas;
}

beforeEach(() => {
  window.localStorage.removeItem(PREFERENCIA);
});

describe("as trilhas do editor do agente no modo em que ele abre", () => {
  it("o instrumento: há trilha no editor, e ele abre no simples, sem a grade avançada e com o botão de abrir", () => {
    expect(TRILHAS_DO_EDITOR.map((t) => t.id)).toEqual(expect.arrayContaining(["agente", "horario"]));
    abrirEditor();
    expect(screen.getByText("Configuração simples")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: BOTAO_DO_AVANCADO })).toBeInTheDocument();
    // O controle dos dois lados: um marcador do simples está, um do avançado não.
    expect(elementoDoAlvo("nome-do-agente")).not.toBeNull();
    expect(elementoDoAlvo("horario-da-ia")).toBeNull();
  });

  it.each(TRILHAS_DO_EDITOR.map((t) => [t.id, t] as const))(
    "%s: todo passo do editor tem o alvo no simples ou manda abrir as configurações avançadas",
    (_id, t) => {
      abrirEditor();
      expect(screen.getByText("Configuração simples")).toBeInTheDocument();
      expect(
        problemasNoSimples(t, (alvo) => elementoDoAlvo(alvo) !== null),
        "trilha que trava no modo simples: mande abrir as configurações avançadas no texto do passo, ou ponha o marcador no simples",
      ).toEqual([]);
    },
  );

  it.each(TRILHAS_DO_EDITOR.map((t) => [t.id, t] as const))(
    "%s: no modo avançado, todo alvo do editor existe",
    (_id, t) => {
      window.localStorage.setItem(PREFERENCIA, "true");
      abrirEditor();
      expect(screen.getByText("Configuração avançada")).toBeInTheDocument();
      expect(problemasNoAvancado(t)).toEqual([]);
    },
  );

  it("⭐ SABOTAGEM: o passo do horário sem o texto de abrir as avançadas é acusado", () => {
    const horario = TRILHAS.find((t) => t.id === "horario")!;
    const i = horario.passos.findIndex((p) => p.alvo === "horario-da-ia");
    const sabotada: Trilha = {
      ...horario,
      passos: horario.passos.map((p, k) =>
        k === i ? { ...p, texto: "Na aba Configuração, em Conversa com o cliente, desça até Horário de atendimento da IA." } : p,
      ),
    };
    abrirEditor();
    const problemas = problemasNoSimples(sabotada, (alvo) => elementoDoAlvo(alvo) !== null);
    expect(problemas[0]).toBe(
      `horario, passo ${i + 1}: o marcador "horario-da-ia" não está no modo simples e a trilha não manda clicar em ${BOTAO_DO_AVANCADO}`,
    );
  });
});

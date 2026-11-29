/**
 * "MARCAR COMO GANHO" DO MENU DO CARD PEDE O MOTIVO (issue #5181).
 *
 * O defeito medido na main: o item chamava `mutate({ leadId })` e o corpo ia
 * `{}`. A rota JÁ aceitava `won_reason`, e `encerraDemanda` já recusava sem
 * ele (`won_reason_required`) e fora do vocabulário (`settings.won_reasons`) —
 * ou seja, quem tinha lista cadastrada nunca acertava o motivo por este
 * caminho, e descobria no 422 depois de clicar.
 *
 * O que este teste mede, e como:
 *
 *   - a árvore é a de verdade (`KanbanCardActions` + `WinLeadDialog`), com o
 *     `useWinLead` REAL — porque o que se prova é o CORPO DO POST, e um dublê
 *     do hook provaria só que alguém chamou alguém;
 *   - o `apiClient` é dublê, então o que sai no fio é observável sem servidor;
 *   - o funil entra pelo cache do quadro (`["board", pipelineId]`), que é de
 *     onde o card lê `settings.won_reasons` e `settings.won_reason_required` —
 *     a mesma fonte do quadro de verdade, não uma prop inventada para o teste.
 *
 * FORK MIA (fusão v1.129, docs/fork/produto-no-negocio.md): no fork o item
 * "Marcar como ganho" abre a `JanelaDoGanho` (.109), que já perguntava o motivo
 * junto com os produtos do negócio. O `WinLeadDialog` dele seria uma segunda
 * janela no mesmo clique, então as regras do #5181 e do #5340 foram para a
 * `JanelaDoGanho`, e este teste mede ESSA janela, a que a pessoa usa: a lista do
 * funil (num `select`, não em rádios), o obrigatório, o texto livre, a recusa
 * `won_reason_invalid` dentro da janela e o corpo `{}` sem motivo. A árvore
 * continua a de verdade (`KanbanCardActions` + `JanelaDoGanho` + `useWinLead`
 * real); o `apiClient.get` passou a responder também o funil e os itens que a
 * janela lê. Mudou de propósito um caso só, o "NADA MUDOU": no fork a janela
 * sempre abre (ela confere os produtos), e o que segue igual é o corpo `{}`.
 */
import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "@/lib/api/types";
import type { BoardData } from "@/lib/kanban/types";
import type { Lead } from "@/lib/types/leads";

const post = vi.hoisted(() => vi.fn());
const get = vi.hoisted(() => vi.fn());
const toastDeErro = vi.hoisted(() => vi.fn());

vi.mock("@/lib/api/client", () => ({ apiClient: { post, get, patch: vi.fn() } }));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn() } }));
// O toast genérico é justamente o que a recusa de vocabulário NÃO pode virar.
vi.mock("@/components/feedback/ApiErrorToast", () => ({ showApiError: toastDeErro }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (texto: string) => texto }));
vi.mock("@/hooks/auth/AuthProvider", () => ({
  usePermission: () => false,
  useMoedaDaOrgAtiva: () => null,
}));
vi.mock("@/hooks/inbox/useAssignableMembers", () => ({ useAssignableMembers: () => ({ data: [] }) }));
vi.mock("@/hooks/kanban/useAssignableAgents", () => ({ useAssignableAgents: () => ({ data: [] }) }));
vi.mock("@/hooks/kanban/usePropostaEnviadaDoLead", () => ({
  usePropostaEnviadaDoLead: () => ({ data: undefined }),
}));
vi.mock("@/components/kanban/LoseLeadDialog", () => ({ LoseLeadDialog: () => null }));
vi.mock("@/components/kanban/MoveToOtherPipelineDialog", () => ({
  MoveToOtherPipelineDialog: () => null,
}));
vi.mock("@/components/kanban/EditLeadDialog", () => ({ EditLeadDialog: () => null }));

import { KanbanCardActions } from "@/components/kanban/KanbanCardActions";

const PIPELINE = "p-1";
const LEAD = { id: "l-1", title: "Proposta da ACME", owner_user_id: null, owner_agent_id: null } as unknown as Lead;

/** FORK MIA: o `settings` do funil que o servidor devolve AGORA (o #5340 troca no meio). */
const servidor = vi.hoisted(() => ({ settings: {} as Record<string, unknown> }));

const quadroCom = (settings: Record<string, unknown>) =>
  ({
    pipeline: { id: PIPELINE, settings },
    stages: [],
    leads: [LEAD],
  }) as unknown as BoardData;

/**
 * FORK MIA: o que a `JanelaDoGanho` lê, além do quadro. O funil sai do mesmo
 * `settings` (é o `funilDoProduto` da rota), e os itens do negócio vêm vazios
 * com "pedir o produto" desligado: a janela deixa confirmar sem produto.
 */
function responderLeitura(caminho: string) {
  if (caminho.endsWith("/board")) return { data: quadroCom(servidor.settings) };
  if (caminho.endsWith("/produto-no-negocio")) {
    const st = servidor.settings;
    return {
      data: {
        pipeline_id: PIPELINE,
        palavra: null,
        pedir_no_ganho: false,
        mostrar_valor_recorrente: false,
        ganho: null,
        motivos_de_ganho: Array.isArray(st.won_reasons) ? st.won_reasons : [],
        motivo_de_ganho_obrigatorio: st.won_reason_required === true,
      },
    };
  }
  if (caminho.endsWith("/itens")) {
    return {
      data: {
        lead_id: LEAD.id,
        pipeline_id: PIPELINE,
        updated_at: "2026-11-10T12:00:00.000Z",
        moeda: "BRL",
        itens: [],
        valor: { modo: "soma", antigo: false, somaCents: null, valorCents: null },
        funil: {},
      },
    };
  }
  return { data: [] };
}

/** O corpo de cada POST que saiu para `/win`, na ordem. */
function ganhosEnviados(): Array<Record<string, unknown>> {
  return post.mock.calls
    .filter(([url]) => String(url).endsWith("/win"))
    .map(([, corpo]) => corpo as Record<string, unknown>);
}

function montar(settings: Record<string, unknown>) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  servidor.settings = settings;
  client.setQueryData(["board", PIPELINE], quadroCom(settings));
  return render(
    <QueryClientProvider client={client}>
      <KanbanCardActions lead={LEAD} pipelineId={PIPELINE} />
    </QueryClientProvider>,
  );
}

/**
 * O QUADRO QUE RECARREGA (#5340).
 *
 * O card não lê `settings` por prop: ele lê o CACHE do quadro
 * (`useRegraDoMotivoDeGanho`), como o quadro de verdade. Sem ninguém observando
 * a chave, trocar o cache não re-renderiza nada — é o `KanbanBoard` quem faz
 * isso, e aqui é o dublê dele: a consulta busca o quadro pelo `apiClient`, e
 * `recarregar` troca o que vem na volta seguinte (o funil editado por fora).
 */
function QuadroQueRecarrega() {
  useQuery({
    queryKey: ["board", PIPELINE],
    queryFn: async () =>
      ((await get(`/api/v1/pipelines/${PIPELINE}/board`)) as { data: BoardData }).data,
  });
  return <KanbanCardActions lead={LEAD} pipelineId={PIPELINE} />;
}

function montarQuadroQueRecarrega(settings: Record<string, unknown>) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  servidor.settings = settings;
  client.setQueryData(["board", PIPELINE], quadroCom(settings));
  render(
    <QueryClientProvider client={client}>
      <QuadroQueRecarrega />
    </QueryClientProvider>,
  );
  /**
   * A próxima leitura já traz a lista NOVA do funil. FORK MIA: vale para o
   * quadro e para o funil que a `JanelaDoGanho` relê depois da recusa.
   */
  return (settingsNovos: Record<string, unknown>) => {
    servidor.settings = settingsNovos;
  };
}

/** FORK MIA: o campo do motivo da `JanelaDoGanho` (lista num `select`, ou texto livre). */
const MOTIVO_OBRIGATORIO = "Motivo do ganho";
const MOTIVO_OPCIONAL = "Motivo do ganho (opcional)";
const janela = () => screen.queryByTestId("janela-do-ganho");
const confirmar = () => screen.getByTestId("confirmar-ganho") as HTMLButtonElement;
/** As opções da lista, sem o "Selecione…" vazio. */
const opcoesDaLista = (campo: HTMLElement) =>
  Array.from((campo as HTMLSelectElement).options)
    .map((o) => o.value)
    .filter(Boolean);

/** Abre o menu do card e clica no item de ganho. */
async function abrirOGanho(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: "Ações do negócio" }));
  await user.click(await screen.findByRole("menuitem", { name: "Marcar como ganho" }));
}

beforeEach(() => {
  post.mockReset();
  post.mockResolvedValue({ data: { ...LEAD, status: "won" } });
  get.mockReset();
  get.mockImplementation(async (caminho: string) => responderLeitura(String(caminho)));
  toastDeErro.mockReset();
});

describe("#5181 — o ganho pelo menu do card pergunta o motivo", () => {
  it("funil COM lista: a caixa oferece as opções do funil e o POST leva a escolhida", async () => {
    const user = userEvent.setup();
    montar({ won_reasons: ["Renovação", "Expansão de contrato"], won_reason_required: true });

    await abrirOGanho(user);

    // A caixa aparece, com a LISTA do funil — não um campo de texto livre.
    const campo = await screen.findByLabelText(MOTIVO_OBRIGATORIO);
    expect(campo.tagName).toBe("SELECT");
    expect(opcoesDaLista(campo)).toEqual(["Renovação", "Expansão de contrato"]);
    // Nada foi enviado antes de a pessoa escolher: era exatamente o que a main
    // fazia errado (POST imediato, sem motivo).
    expect(ganhosEnviados()).toEqual([]);
    // Obrigatório e nada escolhido: não confirma.
    expect(confirmar().disabled).toBe(true);

    await user.selectOptions(campo, "Expansão de contrato");
    await waitFor(() => expect(confirmar().disabled).toBe(false));
    await user.click(confirmar());

    await waitFor(() => expect(ganhosEnviados()).toEqual([{ won_reason: "Expansão de contrato" }]));
    expect(post.mock.calls.at(-1)?.[0]).toBe(`/api/v1/leads/${LEAD.id}/win`);
    // A caixa fecha só depois de a rota responder.
    await waitFor(() => expect(janela()).toBeNull());
  });

  it("funil SEM lista, mas exigindo o motivo: texto livre, e o POST leva o texto digitado", async () => {
    const user = userEvent.setup();
    montar({ won_reason_required: true });

    await abrirOGanho(user);

    const campo = await screen.findByRole("textbox", { name: MOTIVO_OBRIGATORIO });
    // Sem lista não há opção para oferecer: o comportamento do servidor é texto livre.
    expect(screen.queryByRole("combobox", { name: MOTIVO_OBRIGATORIO })).toBeNull();

    // O botão não deixa fechar vazio quando o funil exige o motivo.
    await waitFor(() => expect(screen.getByTestId("confirmar-ganho")).toBeTruthy());
    expect(confirmar().disabled).toBe(true);

    await user.type(campo, "Cliente renovou no plano anual");
    await waitFor(() => expect(confirmar().disabled).toBe(false));
    await user.click(confirmar());

    await waitFor(() =>
      expect(ganhosEnviados()).toEqual([{ won_reason: "Cliente renovou no plano anual" }]),
    );
  });

  it("funil com lista e SEM obrigatoriedade: a caixa abre, e sair sem motivo continua possível", async () => {
    const user = userEvent.setup();
    montar({ won_reasons: ["Renovação"] });

    await abrirOGanho(user);
    const campo = await screen.findByLabelText(MOTIVO_OPCIONAL);
    expect(opcoesDaLista(campo)).toEqual(["Renovação"]);

    // FORK MIA: o "Fechar sem motivo" dele é o Confirmar sem escolher nada.
    await waitFor(() => expect(confirmar().disabled).toBe(false));
    await user.click(confirmar());

    // O caminho de antes: fecha sem motivo, e o corpo volta a ser o `{}` de sempre.
    await waitFor(() => expect(ganhosEnviados()).toEqual([{}]));
  });

  it("NADA MUDOU no corpo: funil sem lista e sem obrigatoriedade fecha sem won_reason (FORK MIA: pela JanelaDoGanho, que sempre abre)", async () => {
    const user = userEvent.setup();
    montar({});

    await abrirOGanho(user);

    // FORK MIA: a janela abre (ela confere os produtos do negócio, .109), mas o
    // motivo é opcional, texto livre, e não segura o Confirmar.
    const campo = await screen.findByRole("textbox", { name: MOTIVO_OPCIONAL });
    expect((campo as HTMLInputElement).value).toBe("");
    await waitFor(() => expect(confirmar().disabled).toBe(false));
    await user.click(confirmar());

    // O corpo é o de antes da #5181: `{}`, sem won_reason.
    await waitFor(() => expect(ganhosEnviados()).toEqual([{}]));
  });

  it("a recusa won_reason_invalid do servidor aparece NA CAIXA, e não como toast genérico", async () => {
    const user = userEvent.setup();
    montar({ won_reasons: ["Renovação"], won_reason_required: true });
    post.mockRejectedValueOnce(
      new ApiError(422, "won_reason_invalid", undefined, "req-1", "motivo fora do vocabulário"),
    );

    await abrirOGanho(user);
    const campo = await screen.findByLabelText(MOTIVO_OBRIGATORIO);
    await user.selectOptions(campo, "Renovação");
    await waitFor(() => expect(confirmar().disabled).toBe(false));
    await user.click(confirmar());

    const alerta = await screen.findByRole("alert");
    expect(alerta.textContent).toBe(
      "Este motivo de ganho não está na lista do funil. Escolha um dos motivos cadastrados.",
    );
    // A caixa NÃO some na recusa: é dentro dela que está a lista para reler.
    expect(janela()).toBeTruthy();
    expect(screen.getByLabelText(MOTIVO_OBRIGATORIO)).toBeTruthy();
    expect(toastDeErro).not.toHaveBeenCalled();
  });

  it("#5340 — depois da recusa, a escolha que saiu da lista não fica marcada e o botão volta a ficar desabilitado", async () => {
    const user = userEvent.setup();
    const recarregar = montarQuadroQueRecarrega({
      won_reasons: ["Renovação", "Expansão de contrato"],
      won_reason_required: true,
    });
    post.mockRejectedValueOnce(
      new ApiError(422, "won_reason_invalid", undefined, "req-1", "motivo fora do vocabulário"),
    );

    await abrirOGanho(user);
    await user.selectOptions(await screen.findByLabelText(MOTIVO_OBRIGATORIO), "Expansão de contrato");

    // O funil é editado por fora ANTES do clique: é o que o servidor vai recusar
    // e o que o funil devolve na releitura disparada pela recusa.
    recarregar({ won_reasons: ["Outro"], won_reason_required: true });
    await waitFor(() => expect(confirmar().disabled).toBe(false));
    await user.click(confirmar());

    await screen.findByRole("alert");
    // A lista que a caixa passa a mostrar é só a atual...
    await waitFor(() => expect(opcoesDaLista(screen.getByLabelText(MOTIVO_OBRIGATORIO))).toEqual(["Outro"]));
    // ...e a escolha antiga NÃO continua marcada: nada selecionado.
    expect((screen.getByLabelText(MOTIVO_OBRIGATORIO) as HTMLSelectElement).value).toBe("");
    // O botão só volta com uma escolha da lista ATUAL — era aqui que a caixa
    // deixava reenviar o valor que o servidor acabou de recusar.
    expect(confirmar().disabled).toBe(true);

    // E o caminho de volta continua inteiro: escolher da lista nova reabilita.
    await user.selectOptions(screen.getByLabelText(MOTIVO_OBRIGATORIO), "Outro");
    await waitFor(() => expect(confirmar().disabled).toBe(false));
    await user.click(confirmar());
    await waitFor(() => expect(ganhosEnviados()).toEqual([{ won_reason: "Expansão de contrato" }, { won_reason: "Outro" }]));
  });
});

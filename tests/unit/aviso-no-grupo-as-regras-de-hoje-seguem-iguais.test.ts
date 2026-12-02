/**
 * FORK MIA (MIA-487) — as regras de "Aviso no grupo" que estão no ar seguem
 * iguais depois da fronteira com o aviso de caso do upstream.
 *
 * A MIA-487 tirou o modo "padrão" do `notify_group` (sem canal e sem grupo, pelo
 * número da plataforma) e deu à ação o nome próprio "Aviso no grupo". A
 * condição da aprovação (MIA-480) é que nenhuma regra em uso mude. Em
 * 02/12/2026 havia 2 regras `notify_group` em produção, numa empresa só, com
 * este FORMATO (lido só para conferir a forma; todo valor aqui é fictício):
 *
 *  - gatilho `lead.stage_changed`, ativa;
 *  - 4 condições: `event.pipeline_id eq`, `event.to_stage_id eq`,
 *    `contact.tags contains` e `event.service_origin.kind eq continuation`;
 *  - 1 ação `notify_group` com `config` de 3 chaves: `chat_id`, `template` e
 *    `channel_session_id` (canal da própria empresa);
 *  - o texto usa `{{nome}}`, `{{telefone}}`, `{{lead.description}}` e
 *    `{{event.service_origin.boundary.conversation_id}}`.
 *
 * O que se prova, pela porta real de cada etapa:
 *  1. o schema da API aceita a regra e devolve as condições e a ação SEM
 *     mudar nada (nem chave a mais, nem a menos);
 *  2. o editor abre e salva a regra sem mexer nela, e o nome da ação na tela é
 *     "Aviso no grupo";
 *  3. as condições casam com um evento desse formato;
 *  4. o executor manda para o GRUPO da regra, pelo CANAL da regra (da própria
 *     empresa, conferido pela organização), e as quatro variáveis saem
 *     preenchidas.
 *
 *     npx vitest run tests/unit/aviso-no-grupo-as-regras-de-hoje-seguem-iguais.test.ts
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const envio = vi.hoisted(() => ({ enviados: [] as Array<Record<string, unknown>> }));
vi.mock("@/lib/channels", async (real) => ({
  ...((await real()) as Record<string, unknown>),
  getAdapter: () => ({
    send: async (envelope: Record<string, unknown>) => {
      envio.enviados.push(envelope);
      return { externalId: "msg-fict-1" };
    },
  }),
}));

import { ACTION_LABELS } from "@/app/app/webhooks/_components/labels";
import { getAction } from "@/lib/automation/actions";
import "@/lib/automation/actions/notify-group";
import { evaluateConditions } from "@/lib/automation/conditions";
import { desenhoDaRegra, validarDesenho, type RegraGravada } from "@/lib/automation/desenho-da-regra";
import type { ActionCtx } from "@/lib/automation/types";
import { PROVIDERS_QUE_ENTREGAM_EM_GRUPO } from "@/lib/channels/capabilities";
import { CHANNEL_SESSION_REF_COLUMNS } from "@/lib/channels/session-ref";
import { createAutomationRuleSchema, updateAutomationRuleSchema } from "@/lib/schemas/webhooks";

// ─── O formato das regras de hoje, com valores fictícios ───────────────────

const ORG = "0f0f0f0f-0000-4000-8000-000000000487";
const FUNIL = "f1f1f1f1-0000-4000-8000-000000000001";
const ETAPA = "e2e2e2e2-0000-4000-8000-000000000002";
const CANAL_DA_EMPRESA = "cacacaca-0000-4000-8000-000000000003";
const CONVERSA = "c3c3c3c3-0000-4000-8000-000000000004";
const CONTATO = "c4c4c4c4-0000-4000-8000-000000000005";
const NEGOCIO = "a5a5a5a5-0000-4000-8000-000000000006";
const GRUPO = "120363000000000487@g.us";
const ETIQUETA = "Lista de Outubro";

const TEMPLATE =
  "🔁 Retorno pela continuação\n" +
  "Nome: {{nome}}\n" +
  "Telefone: {{telefone}}\n" +
  "Resumo: {{lead.description}}\n" +
  "Conversa: {{event.service_origin.boundary.conversation_id}}";

const CONDICOES = [
  { field: "event.pipeline_id", op: "eq", value: FUNIL },
  { field: "event.to_stage_id", op: "eq", value: ETAPA },
  { field: "contact.tags", op: "contains", value: ETIQUETA },
  { field: "event.service_origin.kind", op: "eq", value: "continuation" },
];

const ACAO = {
  type: "notify_group",
  config: { chat_id: GRUPO, template: TEMPLATE, channel_session_id: CANAL_DA_EMPRESA },
};

const REGRA_GRAVADA: RegraGravada = {
  trigger_event: "lead.stage_changed",
  trigger_config: {},
  conditions: CONDICOES as RegraGravada["conditions"],
  actions: [ACAO] as RegraGravada["actions"],
};

const NOME = "Regra fictícia · retorno da lista";

// ─── 1 e 2: o schema e o editor ────────────────────────────────────────────

describe("as regras de hoje passam pelo schema e pelo editor sem mudar", () => {
  it("a criação aceita e devolve as 4 condições e a ação exatamente como vieram", () => {
    const r = createAutomationRuleSchema.safeParse({ name: NOME, ...REGRA_GRAVADA });
    expect(r.success, r.success ? "" : JSON.stringify(r.error.issues)).toBe(true);
    if (!r.success) return;
    expect(r.data.trigger_event).toBe("lead.stage_changed");
    expect(r.data.conditions, "o schema mudou uma condição das regras em uso").toEqual(CONDICOES);
    expect(r.data.actions, "o schema mudou a ação das regras em uso").toEqual([ACAO]);
    expect(Object.keys((r.data.actions[0] as { config: object }).config).sort(), "a config ganhou ou perdeu chave").toEqual(
      ["channel_session_id", "chat_id", "template"],
    );
  });

  it("a edição (PATCH, inclusive ligar e desligar) aceita a regra como está", () => {
    const r = updateAutomationRuleSchema.safeParse({ ...REGRA_GRAVADA, is_active: true });
    expect(r.success, r.success ? "" : JSON.stringify(r.error.issues)).toBe(true);
    if (!r.success) return;
    expect(r.data.conditions).toEqual(CONDICOES);
    expect(r.data.actions).toEqual([ACAO]);
    expect(r.data.is_active).toBe(true);
  });

  it("abrir e salvar no editor não mexe na regra; o nome da ação na tela é \"Aviso no grupo\"", () => {
    const resultado = validarDesenho({ nome: NOME, desenho: desenhoDaRegra(REGRA_GRAVADA), regraGravada: REGRA_GRAVADA });
    expect(resultado.problemas).toEqual([]);
    expect(resultado.ok).toBe(true);
    expect(resultado.corpo?.conditions).toEqual(CONDICOES);
    expect(resultado.corpo?.actions).toEqual([ACAO]);
    expect(ACTION_LABELS.notify_group).toBe("Aviso no grupo");
  });
});

// ─── 3 e 4: as condições e o executor ──────────────────────────────────────

/** O contexto que o motor monta num `lead.stage_changed` desse formato. */
const CONTEXTO = {
  event: {
    pipeline_id: FUNIL,
    to_stage_id: ETAPA,
    service_origin: { kind: "continuation", boundary: { conversation_id: CONVERSA } },
  },
  contact: {
    id: CONTATO,
    name: "Cliente Fictício",
    phone_number: "+5511900000487",
    tags: [ETIQUETA, "Outra etiqueta"],
  },
  lead: { id: NEGOCIO, contact_id: CONTATO, description: "Pediu retorno sobre a proposta enviada." },
};

const SESSAO_DA_EMPRESA = {
  ...Object.fromEntries(CHANNEL_SESSION_REF_COLUMNS.split(",").map((c) => [c.trim(), "sessao-da-empresa-fict"])),
  provider: PROVIDERS_QUE_ENTREGAM_EM_GRUPO[0],
};

/** O banco: guarda os filtros da leitura do canal para provar que ela é da empresa. */
function montar() {
  const leiturasDoCanal: Array<Array<[string, unknown]>> = [];
  const admin = {
    from(tabela: string) {
      const filtros: Array<[string, unknown]> = [];
      const q: Record<string, unknown> = {};
      for (const m of ["select", "in", "is", "order", "limit"]) q[m] = () => q;
      q.eq = (coluna: string, valor: unknown) => {
        filtros.push([coluna, valor]);
        return q;
      };
      q.insert = () => Promise.resolve({ data: null, error: null });
      q.maybeSingle = async () => {
        if (tabela === "channel_sessions") {
          leiturasDoCanal.push(filtros);
          return { data: SESSAO_DA_EMPRESA, error: null };
        }
        return { data: null, error: null };
      };
      q.then = (ok: (v: unknown) => unknown) =>
        Promise.resolve({
          data:
            tabela === "crm_leads"
              ? [{ id: NEGOCIO, organization_id: ORG, pipeline_id: FUNIL, status: "open", last_activity_at: null, created_at: "2026-10-01T00:00:00Z" }]
              : null,
          error: null,
        }).then(ok);
      return q;
    },
    rpc: async () => ({ data: null, error: null }),
  };
  return { admin, leiturasDoCanal };
}

function ctx(admin: unknown): ActionCtx {
  return {
    admin: admin as ActionCtx["admin"],
    organizationId: ORG,
    ruleId: "regra-fict-1",
    ruleName: NOME,
    event: {} as ActionCtx["event"],
    context: CONTEXTO,
    requestId: "evt-fict-1",
  };
}

beforeEach(() => {
  envio.enviados.length = 0;
});

describe("as regras de hoje continuam avisando o mesmo grupo, pelo mesmo canal", () => {
  it("as 4 condições casam com o evento desse formato (e a etiqueta errada não casa)", () => {
    expect(evaluateConditions(CONDICOES as RegraGravada["conditions"], CONTEXTO)).toBe(true);
    const semEtiqueta = { ...CONTEXTO, contact: { ...CONTEXTO.contact, tags: ["Outra etiqueta"] } };
    expect(evaluateConditions(CONDICOES as RegraGravada["conditions"], semEtiqueta)).toBe(false);
  });

  it("⭐ o executor manda para o grupo da regra, pelo canal da empresa, com as 4 variáveis preenchidas", async () => {
    const { admin, leiturasDoCanal } = montar();
    const r = await getAction("notify_group")!.execute(ctx(admin), ACAO.config);

    expect(r.status, JSON.stringify(r)).toBe("success");
    expect(envio.enviados, "nada chegou ao transporte").toHaveLength(1);
    expect(envio.enviados[0]!.to, "o aviso foi para outro destino que não o grupo da regra").toBe(GRUPO);
    expect(envio.enviados[0]!.sessionRef, "o aviso não saiu pelo canal escrito na regra").toBe("sessao-da-empresa-fict");
    expect(envio.enviados[0]!.organizationId).toBe(ORG);

    // A leitura do canal é a do canal da regra E da própria empresa: nunca o
    // número da plataforma (que é de outra organização).
    expect(leiturasDoCanal).toHaveLength(1);
    expect(leiturasDoCanal[0]).toEqual(
      expect.arrayContaining([
        ["id", CANAL_DA_EMPRESA],
        ["organization_id", ORG],
      ]),
    );
    expect(leiturasDoCanal[0]!.map(([coluna]) => coluna)).not.toContain("e_numero_de_avisos");

    expect(envio.enviados[0]!.body, "uma das 4 variáveis saiu vazia ou crua").toBe(
      "🔁 Retorno pela continuação\n" +
        "Nome: Cliente Fictício\n" +
        "Telefone: +5511900000487\n" +
        "Resumo: Pediu retorno sobre a proposta enviada.\n" +
        `Conversa: ${CONVERSA}`,
    );
  });
});

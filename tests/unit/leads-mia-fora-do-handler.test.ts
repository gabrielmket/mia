// @vitest-environment node
//
// FORK MIA — o nosso de `app/api/v1/leads/_handler.ts` mora em `lib/crm/leads-mia/`
// (dívida 1 da MIA-137). No arquivo do upstream fica só a chamada, com uma marca
// `FORK MIA` de uma linha. Estes casos provam, pelos handlers de verdade, que a
// regra ficou a mesma de antes da mudança, e reprovam se uma ligação se perder
// (o defeito mais comum aqui é código certo que ninguém chama).
//
// Dado fictício: ids de teste e nomes inventados.

import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const admin = vi.hoisted(() => ({
  rpcs: [] as { nome: string; args: Record<string, unknown> }[],
}));
// A origem do atendimento: sem contato, a de verdade responde `null` sem ir ao
// banco (provado abaixo pela função real); com contato, faz uma ida.
const origem = vi.hoisted(() => ({
  observeServiceOrigin: vi.fn(async (_admin: unknown, _org: string, contato: string | null) => (contato ? "humano" : null)),
}));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    rpc: async (nome: string, args: Record<string, unknown>) => {
      admin.rpcs.push({ nome, args });
      if (nome === "fn_lead_anotar_campos") {
        return { data: { ...(args.p_campos as Record<string, unknown>) }, error: null };
      }
      return { data: null, error: null };
    },
  }),
}));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/lib/atendimento/origem", () => origem);
vi.mock("@/lib/leads/activity-emitter", () => ({
  emitLeadActivity: vi.fn(async () => ({ ok: true })),
  stageChangeReason: () => "movido",
}));
vi.mock("@/lib/leads/activity-write-failure", () => ({
  registraFalhaDeAtividade: vi.fn(async () => undefined),
}));

import { createLeadHandler, updateLeadHandler } from "@/app/api/v1/leads/_handler";
import type { HandlerCtx } from "@/lib/api/handlers/types";
import { emitLeadActivity } from "@/lib/leads/activity-emitter";

const ORG = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const OUTRA_ORG = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const PIPELINE = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const ETAPA = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const LEAD = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const EMPRESA = "ffffffff-ffff-4fff-8fff-ffffffffffff";
const EMPRESA_DO_CARTAO = "99999999-9999-4999-8999-999999999999";
const SDR = "12121212-1212-4121-8121-121212121212";
const CONTATO = "34343434-3434-4343-8343-343434343434";

const ctx: HandlerCtx = {
  organization_id: ORG,
  actor: { type: "user", id: "11111111-1111-4111-8111-111111111111" },
  requestId: "req-mia-404",
  idioma: "pt-BR",
};

/**
 * Supabase de mentira para a CRIAÇÃO. `empresaDoGatilho` faz o papel do
 * `trg_mia_negocio_e_a_empresa`: o negócio inserido sem empresa volta com a do
 * cartão do contato.
 */
function bancoDaCriacao(empresaDoGatilho: string | null = null) {
  const inseridos: Record<string, unknown>[] = [];
  const atualizacoes: { valores: Record<string, unknown>; filtros: [string, unknown][] }[] = [];

  const cadeia = (tabela: string) => {
    const resposta = () => {
      if (tabela === "crm_stages") {
        return { data: { id: ETAPA, pipeline_id: PIPELINE, organization_id: ORG }, error: null };
      }
      if (tabela === "organizations") return { data: { currency: "BRL" }, error: null };
      if (tabela === "contacts") return { data: { id: CONTATO, is_personal: false }, error: null };
      return { data: null, error: null };
    };
    const q: Record<string, unknown> = {
      select: () => q,
      eq: () => q,
      is: () => q,
      order: () => q,
      limit: () => q,
      maybeSingle: async () => resposta(),
      single: async () => {
        const linha = inseridos.at(-1) ?? {};
        return {
          data: { ...linha, id: LEAD, empresa_id: linha.empresa_id ?? empresaDoGatilho },
          error: null,
        };
      },
      insert: (linha: Record<string, unknown>) => {
        inseridos.push(linha);
        return q;
      },
      update: (valores: Record<string, unknown>) => {
        const registro = { valores, filtros: [] as [string, unknown][] };
        atualizacoes.push(registro);
        const escrita: Record<string, unknown> = {
          eq: (coluna: string, valor: unknown) => {
            registro.filtros.push([coluna, valor]);
            return escrita;
          },
          then: (ok: (r: { error: null }) => unknown) => Promise.resolve({ error: null }).then(ok),
        };
        return escrita;
      },
    };
    return q;
  };

  return { cliente: { from: (t: string) => cadeia(t) } as never, inseridos, atualizacoes };
}

const NEGOCIO_NOVO = {
  pipeline_id: PIPELINE,
  stage_id: ETAPA,
  title: "Negócio da Empresa Modelo",
  tags: [] as string[],
  source: "manual" as const,
};

const leadCreated = () => admin.rpcs.filter((r) => r.nome === "emit_event" && r.args.p_event_type === "lead.created");

beforeEach(() => {
  vi.clearAllMocks();
  admin.rpcs.length = 0;
});

describe("criar — a empresa do negócio novo (empresa única, .79)", () => {
  it("a empresa do corpo vai para o insert", async () => {
    const db = bancoDaCriacao();
    const lead = await createLeadHandler(db.cliente, ctx, { ...NEGOCIO_NOVO, empresa_id: EMPRESA });

    expect(db.inseridos[0]).toMatchObject({ empresa_id: EMPRESA });
    expect(lead.empresa_id).toBe(EMPRESA);
    expect(db.atualizacoes).toHaveLength(0);
  });

  it("sem empresa no corpo, a herdada do cartão (gatilho do banco) fica", async () => {
    const db = bancoDaCriacao(EMPRESA_DO_CARTAO);
    const lead = await createLeadHandler(db.cliente, ctx, NEGOCIO_NOVO);

    expect(db.inseridos[0]).toMatchObject({ empresa_id: null });
    expect(lead.empresa_id).toBe(EMPRESA_DO_CARTAO);
    expect(db.atualizacoes).toHaveLength(0);
  });

  it("quem TIROU a empresa (`empresa_id: null`) fica sem ela, filtrado pela organização", async () => {
    const db = bancoDaCriacao(EMPRESA_DO_CARTAO);
    const lead = await createLeadHandler(db.cliente, ctx, { ...NEGOCIO_NOVO, empresa_id: null });

    expect(db.atualizacoes).toHaveLength(1);
    expect(db.atualizacoes[0]!.valores).toEqual({ empresa_id: null });
    expect(db.atualizacoes[0]!.filtros).toEqual([
      ["organization_id", ORG],
      ["id", LEAD],
    ]);
    expect(lead.empresa_id).toBeNull();
  });
});

describe("importar — a importação de base nasce com a história e sem evento", () => {
  it("leva só as quatro colunas da história, e não emite `lead.created`", async () => {
    const db = bancoDaCriacao();
    await createLeadHandler(db.cliente, ctx, {
      ...NEGOCIO_NOVO,
      importacao_silenciosa: {
        created_at: "2020-03-01T12:00:00.000Z",
        closed_at: "2020-04-01T12:00:00.000Z",
        lost_reason: "Preço",
        lost_from_stage_id: ETAPA,
        // Quem conseguisse preencher a opção não troca a organização do insert.
        ...({ organization_id: OUTRA_ORG } as object),
      },
    });

    expect(db.inseridos[0]).toMatchObject({
      organization_id: ORG,
      created_at: "2020-03-01T12:00:00.000Z",
      closed_at: "2020-04-01T12:00:00.000Z",
      lost_reason: "Preço",
      lost_from_stage_id: ETAPA,
    });
    expect(leadCreated()).toHaveLength(0);
  });

  it("controle: o negócio criado sem importação emite `lead.created` e não leva história", async () => {
    const db = bancoDaCriacao();
    await createLeadHandler(db.cliente, ctx, NEGOCIO_NOVO);

    expect(db.inseridos[0]).not.toHaveProperty("created_at");
    expect(db.inseridos[0]).not.toHaveProperty("closed_at");
    expect(leadCreated()).toHaveLength(1);
  });

  it("não consulta a origem do atendimento, que só iria no `lead.created` que ela não emite (MIA-509)", async () => {
    const db = bancoDaCriacao();
    await createLeadHandler(db.cliente, ctx, {
      ...NEGOCIO_NOVO,
      contact_id: CONTATO,
      importacao_silenciosa: { created_at: "2020-03-01T12:00:00.000Z" },
    });

    expect(db.inseridos[0]).toMatchObject({ contact_id: CONTATO });
    expect(origem.observeServiceOrigin.mock.calls.map((c) => c[2])).toEqual([null]);
    expect(leadCreated()).toHaveLength(0);
  });

  it("controle: o negócio com contato criado sem importação consulta a origem e a leva no `lead.created`", async () => {
    const db = bancoDaCriacao();
    await createLeadHandler(db.cliente, ctx, { ...NEGOCIO_NOVO, contact_id: CONTATO });

    expect(origem.observeServiceOrigin.mock.calls.map((c) => c[2])).toEqual([CONTATO]);
    expect(leadCreated()).toHaveLength(1);
    expect(leadCreated()[0]!.args.p_payload).toMatchObject({ service_origin: "humano" });
  });

  it("a origem de verdade, sem contato, responde `null` sem ir ao banco", async () => {
    const real = await vi.importActual<typeof import("@/lib/atendimento/origem")>("@/lib/atendimento/origem");
    const rpc = vi.fn();
    await expect(real.observeServiceOrigin({ rpc } as never, ORG, null)).resolves.toBeNull();
    expect(rpc).not.toHaveBeenCalled();
  });
});

/** Supabase de mentira para a EDIÇÃO: guarda cada corpo que chegou ao `update`. */
function bancoDaEdicao(estado: Record<string, unknown>) {
  const banco: Record<string, unknown> = { ...estado };
  const atualizacoes: Record<string, unknown>[] = [];
  const from = (tabela: string) => {
    if (tabela !== "crm_leads") throw new Error(`tabela inesperada: ${tabela}`);
    return {
      select: () => {
        const leitura: Record<string, unknown> = {};
        leitura.eq = () => leitura;
        leitura.maybeSingle = async () => ({ data: { ...banco }, error: null });
        return leitura;
      },
      update: (valores: Record<string, unknown>) => {
        atualizacoes.push(valores);
        const escrita: Record<string, unknown> = {};
        escrita.eq = () => escrita;
        escrita.select = () => escrita;
        escrita.maybeSingle = async () => {
          Object.assign(banco, valores);
          return { data: { ...banco }, error: null };
        };
        return escrita;
      },
    };
  };
  return {
    cliente: {
      from,
      rpc: () => ({ then: (fn: (r: { error: null }) => void) => Promise.resolve(fn({ error: null })) }),
    } as never,
    atualizacoes,
  };
}

const NEGOCIO_GRAVADO = {
  id: LEAD,
  organization_id: ORG,
  contact_id: null,
  empresa_id: EMPRESA_DO_CARTAO,
  pipeline_id: PIPELINE,
  stage_id: ETAPA,
  status: "open",
  title: "Negócio da Empresa Modelo",
  description: null,
  value_cents: null,
  currency: "BRL",
  expected_close_date: null,
  owner_user_id: null,
  owner_agent_id: null,
  owner_kind: null,
  originated_by_user_id: null,
  revenue_kind: null,
  tags: [],
  custom_fields: { empreendimento: "Torre A" },
  recurring_value_cents: null,
  recurring_period: null,
  recurring_months: null,
  updated_at: "2026-11-29T12:00:00.000Z",
};

describe("mudar — empresa e metas no patch, e as chaves do \"veio da conversa\"", () => {
  it("empresa, quem originou e o tipo de receita vão para o patch", async () => {
    const db = bancoDaEdicao(NEGOCIO_GRAVADO);
    await updateLeadHandler(db.cliente, ctx, LEAD, {
      empresa_id: EMPRESA,
      originated_by_user_id: SDR,
      revenue_kind: "recorrente",
    });

    expect(db.atualizacoes.at(-1)).toMatchObject({
      empresa_id: EMPRESA,
      originated_by_user_id: SDR,
      revenue_kind: "recorrente",
    });
  });

  it("tirar a empresa grava `null`; o que a requisição não menciona não entra no patch", async () => {
    const db = bancoDaEdicao(NEGOCIO_GRAVADO);
    await updateLeadHandler(db.cliente, ctx, LEAD, { empresa_id: null });

    const patch = db.atualizacoes.at(-1)!;
    expect(patch.empresa_id).toBeNull();
    expect(patch).not.toHaveProperty("originated_by_user_id");
    expect(patch).not.toHaveProperty("revenue_kind");
  });

  it("a atividade nomeia as chaves personalizadas que mudaram (só os nomes)", async () => {
    const db = bancoDaEdicao(NEGOCIO_GRAVADO);
    await updateLeadHandler(db.cliente, ctx, LEAD, {
      custom_fields: { empreendimento: "Torre B", unidade: "101" },
    });

    const atividade = vi.mocked(emitLeadActivity).mock.calls.find((c) => c[1].type === "lead_edited");
    expect(atividade?.[1].payload).toEqual({
      fields: ["custom_fields"],
      custom_field_keys: ["empreendimento", "unidade"],
    });
  });

  it("controle: sem campo personalizado mudado, o payload é só o do upstream", async () => {
    const db = bancoDaEdicao(NEGOCIO_GRAVADO);
    await updateLeadHandler(db.cliente, ctx, LEAD, { title: "Outro título" });

    const atividade = vi.mocked(emitLeadActivity).mock.calls.find((c) => c[1].type === "lead_edited");
    expect(atividade?.[1].payload).toEqual({ fields: ["title"] });
  });
});

describe("as ligações no arquivo do upstream", () => {
  const RAIZ = path.resolve(__dirname, "../..");
  const handler = fs.readFileSync(path.join(RAIZ, "app/api/v1/leads/_handler.ts"), "utf8");

  it("cada função do módulo é chamada pelo handler", () => {
    for (const chamada of [
      "colunasMiaDoNegocioNovo(input)",
      "respeitaEmpresaTirada(supabase, ctx.organization_id, input, lead)",
      "emiteLeadCreated(input)",
      "contatoDaOrigemDoAtendimento(input)",
      "patchMiaDaEdicao(input)",
      "chavesDaEdicaoMia(fields,",
    ]) {
      expect(handler, `o handler deixou de chamar ${chamada}`).toContain(chamada);
    }
  });

  it("o nosso não volta para dentro do arquivo do upstream", () => {
    expect(handler).not.toContain("importacao_silenciosa");
    expect(handler).not.toContain("chavesPersonalizadasAlteradas");
    expect(handler).not.toMatch(/patch\.(empresa_id|originated_by_user_id|revenue_kind)\s*=/);
    // Toda marca nossa no arquivo é de uma linha e aponta para o módulo.
    const marcas = handler.split("\n").filter((l) => l.includes("FORK MIA"));
    for (const marca of marcas) expect(marca, marca).toMatch(/lib\/crm\/leads-mia/);
  });

  it("na criação, a origem do atendimento só vai no `lead.created`, que a importação não emite", () => {
    // A importação deixa de consultar a origem (MIA-509) porque ninguém mais a
    // lê. Se o upstream passar a usá-la em outro lugar da criação (atividade,
    // auditoria), este caso reprova: aí a importação precisa voltar a consultar.
    const criacao = handler.slice(
      handler.indexOf("export async function createLeadHandler("),
      handler.indexOf("export async function updateLeadHandler("),
    );
    expect(criacao.length).toBeGreaterThan(0);
    const usos = criacao.match(/(?<![.\w])serviceOrigin\b/g) ?? [];
    expect(usos, "a criação passou a usar a origem do atendimento fora do `lead.created`").toHaveLength(2);
    const inicio = criacao.indexOf("if (emiteLeadCreated(input))");
    expect(inicio).toBeGreaterThan(0);
    const doEvento = criacao.slice(inicio, criacao.indexOf("await audit(", inicio));
    expect(doEvento).toContain("service_origin: serviceOrigin");
  });
});

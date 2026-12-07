/**
 * FORK MIA (MIA-652) — as ESCRITAS do montador de relatórios e dos painéis do
 * usuário, pela rota: quem pode gravar o quê.
 *
 * As nove rotas de escrita de `app/api/v1/relatorios/**` (as de leitura e as de
 * cálculo ficam de fora; o registro das exportações, `exportacoes`, só lê):
 *
 *   POST   /relatorios                              criar (ou copiar)
 *   PATCH  /relatorios/[id]                         nome, configuração, compartilhar
 *   DELETE /relatorios/[id]
 *   POST   /relatorios/paineis                      criar (já com um relatório, se vier)
 *   PATCH  /relatorios/paineis/[id]
 *   DELETE /relatorios/paineis/[id]
 *   POST   /relatorios/paineis/[id]/itens           pôr um relatório no painel
 *   PATCH  /relatorios/paineis/[id]/itens/[itemId]  tamanho, período próprio, posição
 *   DELETE /relatorios/paineis/[id]/itens/[itemId]
 *
 * A rota, o `contextoDaRota` e o `servidor.ts` são os de verdade; o banco é o
 * `banco-do-montador` (Academia Alfa e Academia Beta). A RLS e o gatilho da
 * 9040 são provados no banco (`tests/invariants/montador-de-relatorios.test.ts`);
 * aqui o teste diz quando o banco recusa e prova o que a rota faz com a recusa.
 *
 * Em cada rota:
 *  1. sem sessão → 401, nada gravado;
 *  2. acompanhamento só leitura do suporte → a recusa dele, nada gravado;
 *  3. corpo que não é JSON, corpo fora do schema e `organization_id` no corpo →
 *     422 (`validation_failed`, a convenção destas rotas), nada gravado;
 *  4. a outra empresa: o alvo da Beta não é alcançado, e toda escrita tentada
 *     leva a empresa da SESSÃO;
 *  5. o caminho feliz, gravando só na Alfa.
 * E o papel: compartilhar é de gestor e administrador (a rota recusa antes do
 * banco), e mexer no que é de outra pessoa a RLS esvazia (403, não 200).
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  ALFA,
  ANA,
  BETA,
  BRUNO,
  CONFIG_VALIDA,
  GIL,
  ITEM_ALFA,
  ITEM_BETA,
  PAINEL_ALFA,
  PAINEL_BETA,
  REL_ALFA,
  REL_BETA,
  bancoDoMontador,
  sessaoDeMentira,
  type BancoDoMontador,
  type SessaoDeMentira,
} from "../helpers/banco-do-montador";

const mocks = vi.hoisted(() => ({
  banco: null as unknown as { cliente: unknown },
  sessao: null as unknown as SessaoDeMentira,
  suporte: vi.fn(async (): Promise<Response | null> => null),
  audit: vi.fn(async () => undefined),
}));

vi.mock("@/lib/auth/require-role", () => ({
  requireRole: (...args: Parameters<typeof mocks.sessao.requireRole>) => mocks.sessao.requireRole(...args),
}));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: mocks.suporte }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => mocks.banco.cliente }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => mocks.banco.cliente }));
vi.mock("@/lib/audit", () => ({ audit: mocks.audit, isServiceRoleConfigured: () => true }));

import { POST as criarRelatorio } from "@/app/api/v1/relatorios/route";
import { DELETE as apagarRelatorio, PATCH as alterarRelatorio } from "@/app/api/v1/relatorios/[id]/route";
import { POST as criarPainel } from "@/app/api/v1/relatorios/paineis/route";
import { DELETE as apagarPainel, PATCH as alterarPainel } from "@/app/api/v1/relatorios/paineis/[id]/route";
import { POST as adicionarItem } from "@/app/api/v1/relatorios/paineis/[id]/itens/route";
import { DELETE as removerItem, PATCH as alterarItem } from "@/app/api/v1/relatorios/paineis/[id]/itens/[itemId]/route";
import { fail } from "@/lib/api/wrappers";

const URL_BASE = "http://localhost/api/v1/relatorios";

function pedido(metodo: string, corpo?: unknown): NextRequest {
  const init: { method: string; headers?: Record<string, string>; body?: string } = { method: metodo };
  if (corpo !== undefined) {
    init.headers = { "content-type": "application/json" };
    init.body = typeof corpo === "string" ? corpo : JSON.stringify(corpo);
  }
  return new NextRequest(URL_BASE, init);
}

const comId = (id: string) => ({ params: Promise.resolve({ id }) });
const comItem = (id: string, itemId: string) => ({ params: Promise.resolve({ id, itemId }) });

let banco: BancoDoMontador;

function entrar(userId: string, role: "viewer" | "agent" | "manager" | "admin", orgId = ALFA) {
  mocks.sessao.estado.atual = { userId, orgId, role };
}

beforeEach(() => {
  vi.clearAllMocks();
  banco = bancoDoMontador();
  mocks.banco = banco;
  mocks.sessao = sessaoDeMentira();
  mocks.suporte.mockResolvedValue(null);
  entrar(ANA, "admin");
});

async function corpoDe(r: Response): Promise<{ data?: Record<string, unknown>; error?: { code: string; message?: string } }> {
  return (await r.json()) as { data?: Record<string, unknown>; error?: { code: string; message?: string } };
}

function nadaGravado() {
  expect(banco.tentativas).toEqual([]);
  expect(banco.escritas).toEqual([]);
}

/** Toda linha criada ou alcançada, e todo payload tentado, é da Alfa. */
function soNaAlfa() {
  expect(banco.empresasAlcancadas()).toEqual([ALFA]);
}

/**
 * As nove rotas, cada uma com a chamada na Alfa, um corpo válido (ou nenhum,
 * no DELETE) e um corpo que o schema recusa.
 */
interface RotaDeEscrita {
  nome: string;
  chamar: (corpo?: unknown) => Promise<Response>;
  corpoValido?: unknown;
  corpoForaDoSchema?: unknown;
}

const ROTAS: RotaDeEscrita[] = [
  {
    nome: "POST /relatorios",
    chamar: (c) => criarRelatorio(pedido("POST", c)),
    corpoValido: { nome: "Matrículas do mês", config: CONFIG_VALIDA },
    corpoForaDoSchema: { nome: "", config: CONFIG_VALIDA },
  },
  {
    nome: "PATCH /relatorios/[id]",
    chamar: (c) => alterarRelatorio(pedido("PATCH", c), comId(REL_ALFA)),
    corpoValido: { nome: "Matrículas (novo nome)" },
    corpoForaDoSchema: { config: { ...CONFIG_VALIDA, medida: "nao_existe" } },
  },
  { nome: "DELETE /relatorios/[id]", chamar: () => apagarRelatorio(pedido("DELETE"), comId(REL_ALFA)) },
  {
    nome: "POST /relatorios/paineis",
    chamar: (c) => criarPainel(pedido("POST", c)),
    corpoValido: { nome: "Painel da recepção" },
    corpoForaDoSchema: { nome: "Painel", periodo: "365" },
  },
  {
    nome: "PATCH /relatorios/paineis/[id]",
    chamar: (c) => alterarPainel(pedido("PATCH", c), comId(PAINEL_ALFA)),
    corpoValido: { periodo: "90" },
    corpoForaDoSchema: { nome: "x".repeat(81) },
  },
  { nome: "DELETE /relatorios/paineis/[id]", chamar: () => apagarPainel(pedido("DELETE"), comId(PAINEL_ALFA)) },
  {
    nome: "POST /relatorios/paineis/[id]/itens",
    chamar: (c) => adicionarItem(pedido("POST", c), comId(PAINEL_ALFA)),
    corpoValido: { pronto: "funil", tamanho: "G" },
    // Um salvo E um pronto ao mesmo tempo: o schema pede um OU outro.
    corpoForaDoSchema: { pronto: "funil", relatorio_id: REL_ALFA },
  },
  {
    nome: "PATCH /relatorios/paineis/[id]/itens/[itemId]",
    chamar: (c) => alterarItem(pedido("PATCH", c), comItem(PAINEL_ALFA, ITEM_ALFA)),
    corpoValido: { tamanho: "P", posicao: 0.5 },
    corpoForaDoSchema: { tamanho: "XL" },
  },
  {
    nome: "DELETE /relatorios/paineis/[id]/itens/[itemId]",
    chamar: () => removerItem(pedido("DELETE"), comItem(PAINEL_ALFA, ITEM_ALFA)),
  },
];

describe.each(ROTAS)("$nome: a porta", (rota) => {
  it("sem sessão: 401 e nada gravado", async () => {
    mocks.sessao.estado.atual = null;
    const r = await rota.chamar(rota.corpoValido);
    expect(r.status).toBe(401);
    nadaGravado();
  });

  it("acompanhamento só leitura do suporte: a recusa dele, antes da sessão, e nada gravado", async () => {
    mocks.suporte.mockResolvedValue(fail("forbidden", "Acompanhamento somente leitura.", 403));
    const r = await rota.chamar(rota.corpoValido);
    expect(r.status).toBe(403);
    expect(mocks.sessao.estado.pedidos).toEqual([]);
    nadaGravado();
  });

  it("todo membro passa pela porta: a rota pede o papel de leitor, e o resto é do banco", async () => {
    await rota.chamar(rota.corpoValido);
    expect(mocks.sessao.estado.pedidos).toEqual(["viewer"]);
  });
});

describe.each(ROTAS.filter((r) => r.corpoValido !== undefined))("$nome: o corpo", (rota) => {
  it("corpo que não é JSON: 422, não 500, e nada gravado", async () => {
    const r = await rota.chamar("{isto não é json");
    expect(r.status).toBe(422);
    expect((await corpoDe(r)).error?.code).toBe("validation_failed");
    nadaGravado();
  });

  it("corpo fora do schema: 422 e nada gravado", async () => {
    const r = await rota.chamar(rota.corpoForaDoSchema);
    expect(r.status).toBe(422);
    expect((await corpoDe(r)).error?.code).toBe("validation_failed");
    nadaGravado();
  });

  it("organization_id no corpo não é aceito: 422 e nada gravado (a empresa é a da sessão)", async () => {
    const r = await rota.chamar({ ...(rota.corpoValido as object), organization_id: BETA });
    expect(r.status).toBe(422);
    nadaGravado();
  });
});

describe.each(ROTAS.filter((r) => r.corpoValido === undefined))("$nome: o id", (rota) => {
  it("id que não é uuid: 404 e nada gravado", async () => {
    const r =
      rota.nome === "DELETE /relatorios/[id]"
        ? await apagarRelatorio(pedido("DELETE"), comId("nao-e-uuid"))
        : rota.nome === "DELETE /relatorios/paineis/[id]"
          ? await apagarPainel(pedido("DELETE"), comId("nao-e-uuid"))
          : await removerItem(pedido("DELETE"), comItem(PAINEL_ALFA, "nao-e-uuid"));
    expect(r.status).toBe(404);
    nadaGravado();
  });
});

describe.each(ROTAS)("$nome: o caminho feliz", (rota) => {
  it("grava, e só na Alfa", async () => {
    const r = await rota.chamar(rota.corpoValido);
    expect([200, 201]).toContain(r.status);
    expect(banco.escritas.length).toBeGreaterThan(0);
    soNaAlfa();
  });
});

// ─── A outra empresa ────────────────────────────────────────────────────────

describe("a outra empresa não é alcançada", () => {
  it("POST /relatorios: o relatório nasce na empresa da sessão, com o dono da sessão", async () => {
    entrar(BRUNO, "agent");
    const r = await criarRelatorio(pedido("POST", { nome: "Meu relatório", config: CONFIG_VALIDA }));
    expect(r.status).toBe(201);
    expect(banco.tentativas).toEqual([
      expect.objectContaining({
        tabela: "mia_relatorios",
        op: "insert",
        payload: expect.objectContaining({ organization_id: ALFA, created_by: BRUNO, criado_via: "tela" }),
      }),
    ]);
    expect(mocks.audit).toHaveBeenCalledWith(expect.objectContaining({ action: "relatorios.criado", organizationId: ALFA }));
  });

  it("PATCH /relatorios/[id] com o id da Beta: 404 e o relatório da Beta fica como estava", async () => {
    const r = await alterarRelatorio(pedido("PATCH", { nome: "Invadido" }), comId(REL_BETA));
    expect(r.status).toBe(404);
    expect(banco.linha("mia_relatorios", REL_BETA)?.nome).toBe("Matrículas da Beta");
    nadaGravado();
  });

  it("DELETE /relatorios/[id] com o id da Beta: não apaga (zero linhas na Alfa) e responde 403", async () => {
    const r = await apagarRelatorio(pedido("DELETE"), comId(REL_BETA));
    expect(r.status).toBe(403);
    expect(banco.linha("mia_relatorios", REL_BETA)).toBeDefined();
    expect(banco.escritas.flatMap((e) => e.linhas)).toEqual([]);
  });

  it("POST /relatorios/paineis: o painel e o item nascem na Alfa", async () => {
    const r = await criarPainel(pedido("POST", { nome: "Painel novo", pronto: "resultado", tamanho: "P" }));
    expect(r.status).toBe(201);
    const inserts = banco.tentativas.filter((t) => t.op === "insert");
    expect(inserts.map((t) => t.tabela)).toEqual(["mia_paineis_usuario", "mia_paineis_usuario_itens"]);
    for (const t of inserts) expect(t.payload).toEqual(expect.objectContaining({ organization_id: ALFA }));
    const painel = (await corpoDe(r)).data?.painel as { id: string; itens: unknown[] };
    expect(painel.itens).toHaveLength(1);
  });

  it("PATCH /relatorios/paineis/[id] com o id da Beta: 403 e o painel da Beta fica como estava", async () => {
    const r = await alterarPainel(pedido("PATCH", { nome: "Invadido" }), comId(PAINEL_BETA));
    expect(r.status).toBe(403);
    expect(banco.linha("mia_paineis_usuario", PAINEL_BETA)?.nome).toBe("Painel da Beta");
    expect(banco.escritas.flatMap((e) => e.linhas)).toEqual([]);
  });

  it("DELETE /relatorios/paineis/[id] com o id da Beta: 403 e o painel da Beta continua lá", async () => {
    const r = await apagarPainel(pedido("DELETE"), comId(PAINEL_BETA));
    expect(r.status).toBe(403);
    expect(banco.linha("mia_paineis_usuario", PAINEL_BETA)).toBeDefined();
  });

  it("POST /relatorios/paineis/[id]/itens no painel da Beta: o banco recusa (RLS), 403, e a tentativa levava a Alfa", async () => {
    // A política `mia_paineis_usuario_itens_escrita` só deixa entrar item em
    // painel que a pessoa vê e edita; a FK composta (empresa, painel) também barra.
    banco.recusar("mia_paineis_usuario_itens", "insert", {
      code: "42501",
      message: 'new row violates row-level security policy for table "mia_paineis_usuario_itens"',
    });
    const r = await adicionarItem(pedido("POST", { pronto: "funil" }), comId(PAINEL_BETA));
    expect(r.status).toBe(403);
    expect(banco.tentativas).toEqual([
      expect.objectContaining({
        tabela: "mia_paineis_usuario_itens",
        op: "insert",
        recusada: true,
        payload: expect.objectContaining({ organization_id: ALFA, painel_id: PAINEL_BETA }),
      }),
    ]);
    expect(banco.escritas).toEqual([]);
  });

  it("PATCH /relatorios/paineis/[id]/itens/[itemId] com o item da Beta: 403 e o item fica como estava", async () => {
    const r = await alterarItem(pedido("PATCH", { tamanho: "G" }), comItem(PAINEL_BETA, ITEM_BETA));
    expect(r.status).toBe(403);
    expect(banco.linha("mia_paineis_usuario_itens", ITEM_BETA)?.tamanho).toBe("M");
  });

  it("PATCH do item da Beta pelo painel da Alfa: o par painel/item também filtra, 403", async () => {
    const r = await alterarItem(pedido("PATCH", { tamanho: "G" }), comItem(PAINEL_ALFA, ITEM_BETA));
    expect(r.status).toBe(403);
    expect(banco.linha("mia_paineis_usuario_itens", ITEM_BETA)?.tamanho).toBe("M");
  });

  it("DELETE /relatorios/paineis/[id]/itens/[itemId] com o item da Beta: 403 e o item continua lá", async () => {
    const r = await removerItem(pedido("DELETE"), comItem(PAINEL_BETA, ITEM_BETA));
    expect(r.status).toBe(403);
    expect(banco.linha("mia_paineis_usuario_itens", ITEM_BETA)).toBeDefined();
  });
});

// ─── O papel ────────────────────────────────────────────────────────────────

describe("compartilhar com a equipe é de gestor e administrador", () => {
  it("POST /relatorios compartilhado por quem atende: 403 antes do banco", async () => {
    entrar(BRUNO, "agent");
    const r = await criarRelatorio(pedido("POST", { nome: "Meu", config: CONFIG_VALIDA, compartilhado: true }));
    expect(r.status).toBe(403);
    nadaGravado();
  });

  it("POST /relatorios compartilhado pelo gestor: 201, compartilhado", async () => {
    entrar(GIL, "manager");
    const r = await criarRelatorio(pedido("POST", { nome: "Da equipe", config: CONFIG_VALIDA, compartilhado: true }));
    expect(r.status).toBe(201);
    expect(banco.tentativas[0]?.payload).toEqual(expect.objectContaining({ compartilhado: true, organization_id: ALFA }));
  });

  it("PATCH /relatorios/[id] compartilhando, por quem atende: 403 antes do banco", async () => {
    entrar(BRUNO, "agent");
    const r = await alterarRelatorio(pedido("PATCH", { compartilhado: true }), comId(REL_ALFA));
    expect(r.status).toBe(403);
    nadaGravado();
  });

  it("PATCH /relatorios/[id] deixando de compartilhar não pede papel na rota (o banco decide quem edita)", async () => {
    entrar(ANA, "admin");
    const r = await alterarRelatorio(pedido("PATCH", { compartilhado: false }), comId(REL_ALFA));
    expect(r.status).toBe(200);
    soNaAlfa();
  });

  it("POST /relatorios/paineis compartilhado por quem lê: 403 antes do banco", async () => {
    entrar(BRUNO, "viewer");
    const r = await criarPainel(pedido("POST", { nome: "Da equipe", compartilhado: true }));
    expect(r.status).toBe(403);
    nadaGravado();
  });

  it("PATCH /relatorios/paineis/[id] compartilhando, por quem atende: 403 antes do banco", async () => {
    entrar(BRUNO, "agent");
    const r = await alterarPainel(pedido("PATCH", { compartilhado: true }), comId(PAINEL_ALFA));
    expect(r.status).toBe(403);
    nadaGravado();
  });

  it("o gatilho da 9040 recusando o compartilhar (42501) vira 403 com a frase, não 500", async () => {
    entrar(GIL, "manager");
    banco.recusar("mia_relatorios", "insert", { code: "42501", message: "compartilhar_e_de_gestor_ou_administrador" });
    const r = await criarRelatorio(pedido("POST", { nome: "Da equipe", config: CONFIG_VALIDA, compartilhado: true }));
    expect(r.status).toBe(403);
    expect(banco.escritas).toEqual([]);
  });
});

describe("o que é de outra pessoa da mesma empresa: a RLS esvazia, a rota responde 403", () => {
  // Na Alfa, o relatório e o painel são da Ana. Bruno não é dono nem administrador:
  // a RLS da 9040 dá zero linhas no UPDATE e no DELETE dele.
  beforeEach(() => entrar(BRUNO, "agent"));

  it("PATCH /relatorios/[id]: 403 'copie para mexer', e o relatório fica como estava", async () => {
    banco.rlsSemLinhas("mia_relatorios", "update");
    const r = await alterarRelatorio(pedido("PATCH", { nome: "Do Bruno" }), comId(REL_ALFA));
    expect(r.status).toBe(403);
    expect(banco.linha("mia_relatorios", REL_ALFA)?.nome).toBe("Matrículas por etapa");
    expect(mocks.audit).not.toHaveBeenCalled();
  });

  it("DELETE /relatorios/[id]: 403 e o relatório continua lá", async () => {
    banco.rlsSemLinhas("mia_relatorios", "delete");
    const r = await apagarRelatorio(pedido("DELETE"), comId(REL_ALFA));
    expect(r.status).toBe(403);
    expect(banco.linha("mia_relatorios", REL_ALFA)).toBeDefined();
    expect(mocks.audit).not.toHaveBeenCalled();
  });

  it("PATCH /relatorios/paineis/[id]: 403", async () => {
    banco.rlsSemLinhas("mia_paineis_usuario", "update");
    const r = await alterarPainel(pedido("PATCH", { nome: "Do Bruno" }), comId(PAINEL_ALFA));
    expect(r.status).toBe(403);
    expect(banco.linha("mia_paineis_usuario", PAINEL_ALFA)?.nome).toBe("Painel da Alfa");
  });

  it("DELETE /relatorios/paineis/[id]: 403", async () => {
    banco.rlsSemLinhas("mia_paineis_usuario", "delete");
    const r = await apagarPainel(pedido("DELETE"), comId(PAINEL_ALFA));
    expect(r.status).toBe(403);
    expect(banco.linha("mia_paineis_usuario", PAINEL_ALFA)).toBeDefined();
  });

  it("POST /relatorios/paineis/[id]/itens: o banco recusa (42501), 403", async () => {
    banco.recusar("mia_paineis_usuario_itens", "insert", { code: "42501", message: "row-level security" });
    const r = await adicionarItem(pedido("POST", { relatorio_id: REL_ALFA }), comId(PAINEL_ALFA));
    expect(r.status).toBe(403);
    expect(banco.escritas).toEqual([]);
  });

  it("PATCH /relatorios/paineis/[id]/itens/[itemId]: 403", async () => {
    banco.rlsSemLinhas("mia_paineis_usuario_itens", "update");
    const r = await alterarItem(pedido("PATCH", { tamanho: "G" }), comItem(PAINEL_ALFA, ITEM_ALFA));
    expect(r.status).toBe(403);
    expect(banco.linha("mia_paineis_usuario_itens", ITEM_ALFA)?.tamanho).toBe("M");
  });

  it("DELETE /relatorios/paineis/[id]/itens/[itemId]: 403", async () => {
    banco.rlsSemLinhas("mia_paineis_usuario_itens", "delete");
    const r = await removerItem(pedido("DELETE"), comItem(PAINEL_ALFA, ITEM_ALFA));
    expect(r.status).toBe(403);
    expect(banco.linha("mia_paineis_usuario_itens", ITEM_ALFA)).toBeDefined();
  });
});

// ─── Os dois defeitos que estes testes acharam ──────────────────────────────

describe("a recusa chega inteira: nem 500, nem sobra gravada", () => {
  it("POST /relatorios copiando um relatório que não existe mais: 404 'Relatório não encontrado.', não 500", async () => {
    // O dono apagou o original no meio-tempo (ou o id é de outra empresa): a FK
    // composta (empresa, copiado_de) da 9040 recusa com 23503.
    banco.recusar("mia_relatorios", "insert", {
      code: "23503",
      message: 'insert or update on table "mia_relatorios" violates foreign key constraint "mia_relatorios_copiado_de_da_empresa"',
    });
    const r = await criarRelatorio(pedido("POST", { nome: "Cópia", config: CONFIG_VALIDA, copiado_de: REL_BETA }));
    expect(r.status).toBe(404);
    expect((await corpoDe(r)).error).toEqual(expect.objectContaining({ code: "not_found", message: "Relatório não encontrado." }));
    expect(banco.escritas).toEqual([]);
    expect(mocks.audit).not.toHaveBeenCalled();
  });

  it("POST /relatorios/paineis com um relatório que a pessoa não enxerga: 403 e nenhum painel novo na Alfa", async () => {
    // No banco de verdade, a política `mia_paineis_usuario_itens_escrita` só
    // deixa entrar no painel o relatório que a pessoa enxerga (42501).
    banco.recusar("mia_paineis_usuario_itens", "insert", { code: "42501", message: "row-level security" });
    const paineisDaAlfa = () => (banco.db.mia_paineis_usuario ?? []).filter((p) => p.organization_id === ALFA);
    const antes = paineisDaAlfa().length;
    const r = await criarPainel(pedido("POST", { nome: "Painel novo", relatorio_id: REL_BETA }));
    expect(r.status).toBe(403);
    expect((await corpoDe(r)).error).toEqual(expect.objectContaining({ code: "forbidden", message: "Você não pode mexer neste item." }));
    expect(paineisDaAlfa()).toHaveLength(antes);
    expect(banco.tentativas.filter((t) => t.op === "insert")).toEqual([]);
    expect(mocks.audit).not.toHaveBeenCalled();
  });

  it("POST /relatorios/paineis com um relatório que não existe: 403 e nenhum painel novo", async () => {
    const r = await criarPainel(pedido("POST", { nome: "Painel novo", relatorio_id: "11111111-aaaa-4aaa-8aaa-0000000000ff" }));
    expect(r.status).toBe(403);
    expect(banco.tentativas).toEqual([]);
  });

  it("POST /relatorios/paineis com um relatório que a pessoa enxerga continua criando painel e item (201)", async () => {
    const r = await criarPainel(pedido("POST", { nome: "Painel novo", relatorio_id: REL_ALFA }));
    expect(r.status).toBe(201);
    const painel = (await corpoDe(r)).data?.painel as { itens: Array<{ relatorioId: string }> };
    expect(painel.itens).toEqual([expect.objectContaining({ relatorioId: REL_ALFA })]);
    soNaAlfa();
  });
});

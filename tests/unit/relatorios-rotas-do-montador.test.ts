/**
 * FORK MIA (MIA-740) — as quatro rotas de LEITURA do montador de relatórios,
 * pela rota:
 *
 *   POST /api/v1/relatorios/calcular   os números de um relatório
 *   POST /api/v1/relatorios/lista      a lista por trás de um número
 *   POST /api/v1/relatorios/valores    os valores de um filtro
 *   POST /api/v1/relatorios/exportar   a planilha (leva nome e telefone de cliente)
 *
 * A conta tem teste (`relatorios-montador`, `relatorios-planilha-conferida` e o
 * invariante do link do dono); as portas não tinham. O que elas seguram, todas
 * por `lib/relatorios/rota.ts`, e que uma limpeza pode trocar sem vermelho:
 *  - a empresa vem do cookie (`requireRole`), nunca do corpo. Os schemas são
 *    `.strict()`: `organization_id` no corpo é RECUSADO (422), não ignorado;
 *  - o cliente é o da SESSÃO (RLS do motor `security invoker`), e o `admin`
 *    (os nomes da equipe) só existe com a chave de serviço configurada;
 *  - exportar é de gestor para cima (`podeExportar`), e o modo suporte não exporta;
 *  - a recusa do montador (`RelatorioRecusado`) e a do motor (`RecusaDoMotor`)
 *    viram 404, 403 ou 422 com a frase traduzida. O resto sobe.
 *
 * Sem rede e sem banco: `requireRole`, `requireSupportWrite`, os dois clientes,
 * `isServiceRoleConfigured` e as cinco funções do `servidor.ts` que tocam o
 * banco são de mentira. `RelatorioRecusado`, `RecusaDoMotor`, os schemas, o
 * catálogo, `normalizarConfig`, `podeExportar`, `fusoUtilizavel`, o dicionário e
 * os embrulhos `ok`/`fail` são os de verdade (a rota é a de verdade).
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { RoleCheck } from "@/lib/auth/require-role";

const mocks = vi.hoisted(() => ({
  requireRole: vi.fn(),
  requireSupportWrite: vi.fn(),
  createClient: vi.fn(),
  createAdminClient: vi.fn(),
  isServiceRoleConfigured: vi.fn(),
  audit: vi.fn(),
  calcularRelatorio: vi.fn(),
  listaPorTras: vi.fn(),
  valoresDoFiltro: vi.fn(),
  exportarPlanilha: vi.fn(),
  funisDosRelatorios: vi.fn(),
}));

vi.mock("@/lib/auth/require-role", () => ({ requireRole: mocks.requireRole }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: mocks.requireSupportWrite }));
vi.mock("@/lib/supabase/server", () => ({ createClient: mocks.createClient }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: mocks.createAdminClient }));
vi.mock("@/lib/audit", () => ({ audit: mocks.audit, isServiceRoleConfigured: mocks.isServiceRoleConfigured }));
vi.mock("@/lib/relatorios/servidor", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/relatorios/servidor")>();
  return {
    ...real,
    calcularRelatorio: mocks.calcularRelatorio,
    listaPorTras: mocks.listaPorTras,
    valoresDoFiltro: mocks.valoresDoFiltro,
    exportarPlanilha: mocks.exportarPlanilha,
    funisDosRelatorios: mocks.funisDosRelatorios,
  };
});

import { POST as calcular } from "@/app/api/v1/relatorios/calcular/route";
import { POST as exportar } from "@/app/api/v1/relatorios/exportar/route";
import { POST as lista } from "@/app/api/v1/relatorios/lista/route";
import { POST as valores } from "@/app/api/v1/relatorios/valores/route";
import { fail } from "@/lib/api/wrappers";
import { traduzir } from "@/lib/i18n/dicionario";
import { RecusaDoMotor } from "@/lib/paineis/motor";
import { PAGINA_DA_LISTA, filtrosDaFonte } from "@/lib/relatorios/catalogo";
import { RelatorioRecusado } from "@/lib/relatorios/servidor";
import { FUSO_PADRAO } from "@/lib/tempo/fusos";

// Academia Alfa (a empresa da sessão) e Academia Beta (a outra).
const ALFA = "00000000-0000-4000-8000-00000000a1fa";
const BETA = "00000000-0000-4000-8000-00000000be7a";
// Ana Exemplo, quem abre o relatório.
const ANA = "00000000-0000-4000-8000-0000000000a1";
const FUNIL = "00000000-0000-4000-8000-00000000f001";
const FUNIL_PADRAO = { id: FUNIL, nome: "Matrículas", compromissos: null };

const CONFIG = {
  fonte: "negocios",
  medida: "qtd",
  dim1: "etapa",
  dim2: null,
  filtros: {},
  periodo: "30",
  de: null,
  ate: null,
  comparar: false,
  visualizacao: "barras",
} as const;

const FRASE_DO_CORPO = "Corpo inválido.";
const FRASE_DOS_CAMPOS = "Confira os campos do relatório.";
const FRASE_DO_FILTRO = "Esse filtro não existe nesta fonte.";
const FRASE_DA_PLANILHA =
  "Exportar planilha é para gestor e administrador: a lista leva nome e telefone de cliente para fora do sistema.";
const FRASE_DO_MOTOR_SEM_ACESSO = "Este relatório não está disponível para o seu acesso.";
const FRASE_DO_MOTOR_INVALIDO = "Essa configuração não cabe no relatório.";

type Papel = "viewer" | "agent" | "manager" | "admin";

function sessao({ idioma = "pt-BR", orgId = ALFA, role = "manager" as Papel } = {}): RoleCheck {
  return {
    ok: true,
    user: { id: ANA, idioma } as never,
    org: { orgId, name: "Academia Alfa", role, org_status: "active" } as never,
  };
}

const admin = { cliente: "de serviço" } as unknown as SupabaseClient;

/** O cliente da sessão: só o exportar lê dele (a linha da empresa). */
let linhaDaEmpresa: Record<string, unknown> | null;
const leituraDaEmpresa = { tabela: "", colunas: "", filtro: [] as unknown[] };
const db = {
  cliente: "da sessão",
  from(tabela: string) {
    leituraDaEmpresa.tabela = tabela;
    const cadeia = {
      select(colunas: string) {
        leituraDaEmpresa.colunas = colunas;
        return cadeia;
      },
      eq(coluna: string, valor: unknown) {
        leituraDaEmpresa.filtro = [coluna, valor];
        return cadeia;
      },
      maybeSingle: async () => ({ data: linhaDaEmpresa, error: null }),
    };
    return cadeia;
  },
} as unknown as SupabaseClient;

const CALCULADO = {
  config: { ...CONFIG, filtros: { funil: FUNIL } },
  resposta: { grupos: [] },
  nomes: {},
  calculadoEm: "2026-12-08T12:00:00.000Z",
};
const LISTA = { linhas: [], total: 0 };
const VALORES = [{ valor: "x", rotulo: "Lista de Outubro", qtd: 3 }];
const PLANILHA = { arquivo: "academia-alfa-matriculas.csv", texto: "﻿Etapa;Negócios\r\nNovo;3\r\n", linhas: 1, cortada: false };

function pedido(caminho: string, corpo: unknown): NextRequest {
  return new NextRequest(`http://localhost/api/v1/relatorios/${caminho}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: typeof corpo === "string" ? corpo : JSON.stringify(corpo),
  });
}

async function corpoDe(r: Response): Promise<{ data?: Record<string, unknown>; error?: { code: string; message: string; details?: unknown } }> {
  return (await r.json()) as never;
}

/** O `requestId` que a rota gerou e passou a `requireRole`. */
function requestIdDaRota(): string {
  return (mocks.requireRole.mock.calls[0]![1] as { requestId: string }).requestId;
}

/**
 * As quatro, cada uma com o caminho, um corpo válido, a função da lib que ela
 * chama e onde ficam as opções na chamada (o exportar passa `quem` antes).
 */
interface RotaDeLeitura {
  nome: string;
  chamar: (corpo: unknown) => Promise<Response>;
  corpoValido: Record<string, unknown>;
  lib: ReturnType<typeof vi.fn>;
  indiceDasOpcoes: number;
}

const ROTAS: RotaDeLeitura[] = [
  {
    nome: "calcular",
    chamar: (c) => calcular(pedido("calcular", c)),
    corpoValido: { config: CONFIG, periodo: "90" },
    lib: mocks.calcularRelatorio,
    indiceDasOpcoes: 2,
  },
  {
    nome: "lista",
    chamar: (c) => lista(pedido("lista", c)),
    corpoValido: { config: CONFIG, chave1: "novo" },
    lib: mocks.listaPorTras,
    indiceDasOpcoes: 2,
  },
  {
    nome: "valores",
    chamar: (c) => valores(pedido("valores", c)),
    corpoValido: { config: CONFIG, filtro: "resp" },
    lib: mocks.valoresDoFiltro,
    indiceDasOpcoes: 2,
  },
  {
    nome: "exportar",
    chamar: (c) => exportar(pedido("exportar", c)),
    corpoValido: { tipo: "lista", nome: "Matrículas do mês", config: CONFIG, separador: ";", chave1: "novo" },
    lib: mocks.exportarPlanilha,
    indiceDasOpcoes: 3,
  },
];

function nadaLido(rota: RotaDeLeitura) {
  expect(rota.lib).not.toHaveBeenCalled();
}

function opcoesDe(rota: RotaDeLeitura): Record<string, unknown> {
  expect(rota.lib).toHaveBeenCalledTimes(1);
  return rota.lib.mock.calls[0]![rota.indiceDasOpcoes] as Record<string, unknown>;
}

beforeEach(() => {
  for (const m of Object.values(mocks)) m.mockReset();
  mocks.requireRole.mockResolvedValue(sessao());
  mocks.requireSupportWrite.mockResolvedValue(null);
  mocks.createClient.mockResolvedValue(db);
  mocks.createAdminClient.mockReturnValue(admin);
  mocks.isServiceRoleConfigured.mockReturnValue(true);
  mocks.funisDosRelatorios.mockResolvedValue({ funis: [FUNIL_PADRAO], padrao: FUNIL_PADRAO });
  mocks.calcularRelatorio.mockResolvedValue(CALCULADO);
  mocks.listaPorTras.mockResolvedValue(LISTA);
  mocks.valoresDoFiltro.mockResolvedValue(VALORES);
  mocks.exportarPlanilha.mockResolvedValue(PLANILHA);
  linhaDaEmpresa = { display_name: "Academia Alfa", timezone: "America/Sao_Paulo", currency: "BRL" };
  leituraDaEmpresa.tabela = "";
  leituraDaEmpresa.colunas = "";
  leituraDaEmpresa.filtro = [];
});

describe.each(ROTAS)("POST /relatorios/$nome — a porta", (rota) => {
  it('a guarda é de leitor: requireRole("viewer", { resource: "relatorios" })', async () => {
    await rota.chamar(rota.corpoValido);

    expect(mocks.requireRole).toHaveBeenCalledTimes(1);
    expect(mocks.requireRole).toHaveBeenCalledWith("viewer", { requestId: expect.any(String), resource: "relatorios" });
  });

  it.each([
    ["sem sessão", 401, "unauthenticated"],
    ["empresa suspensa", 403, "org_suspended"],
  ])("%s: a recusa de requireRole volta como está, e a lib não é chamada", async (_caso, status, codigo) => {
    const recusa = fail(codigo, "recusado", status);
    mocks.requireRole.mockResolvedValue({ ok: false, response: recusa });

    const r = await rota.chamar(rota.corpoValido);

    expect(r).toBe(recusa);
    expect(mocks.createClient).not.toHaveBeenCalled();
    nadaLido(rota);
  });

  it(`corpo que não é JSON: 422 "${FRASE_DO_CORPO}", e a lib não é chamada`, async () => {
    const r = await rota.chamar("{isto não é json");
    const corpo = await corpoDe(r);

    expect(r.status).toBe(422);
    expect(corpo.error).toEqual({ code: "validation_failed", message: FRASE_DO_CORPO });
    expect(r.headers.get("X-Request-Id")).toBe(requestIdDaRota());
    nadaLido(rota);
  });

  it(`organization_id no corpo é RECUSADO (schema .strict()): 422 "${FRASE_DOS_CAMPOS}" com details, e a lib não é chamada`, async () => {
    const r = await rota.chamar({ ...rota.corpoValido, organization_id: BETA });
    const corpo = await corpoDe(r);

    expect(r.status).toBe(422);
    expect(corpo.error?.code).toBe("validation_failed");
    expect(corpo.error?.message).toBe(FRASE_DOS_CAMPOS);
    expect(JSON.stringify(corpo.error?.details)).toContain("organization_id");
    nadaLido(rota);
  });

  it("a lib recebe o cliente da SESSÃO e a empresa da sessão", async () => {
    const r = await rota.chamar(rota.corpoValido);

    expect(r.status).toBe(200);
    expect(rota.lib).toHaveBeenCalledTimes(1);
    expect(rota.lib.mock.calls[0]![0]).toBe(db);
    expect(rota.lib.mock.calls[0]![1]).toBe(admin);
    expect(mocks.funisDosRelatorios).toHaveBeenCalledWith(db, ALFA);
    const empresa = rota.nome === "exportar" ? (rota.lib.mock.calls[0]![2] as { organizationId: string }).organizationId : opcoesDe(rota).organizationId;
    expect(empresa).toBe(ALFA);
  });

  it("a empresa segue a sessão: na Beta, lê a Beta", async () => {
    mocks.requireRole.mockResolvedValue(sessao({ orgId: BETA }));

    await rota.chamar(rota.corpoValido);

    const empresa = rota.nome === "exportar" ? (rota.lib.mock.calls[0]![2] as { organizationId: string }).organizationId : opcoesDe(rota).organizationId;
    expect(empresa).toBe(BETA);
  });

  it("sem a chave de serviço (isServiceRoleConfigured falso), admin vai null e o cliente de serviço nem é criado", async () => {
    mocks.isServiceRoleConfigured.mockReturnValue(false);

    await rota.chamar(rota.corpoValido);

    expect(rota.lib.mock.calls[0]![1]).toBeNull();
    expect(mocks.createAdminClient).not.toHaveBeenCalled();
  });

  it.each([
    ["nao_encontrado", 404, "not_found"],
    ["sem_permissao", 403, "forbidden"],
    ["invalido", 422, "validation_failed"],
  ] as const)("RelatorioRecusado %s: %i com a frase da recusa", async (motivo, status, codigo) => {
    rota.lib.mockRejectedValue(new RelatorioRecusado(motivo, "Relatório não encontrado."));

    const r = await rota.chamar(rota.corpoValido);
    const corpo = await corpoDe(r);

    expect(r.status).toBe(status);
    expect(corpo.error).toEqual({ code: codigo, message: "Relatório não encontrado." });
    expect(r.headers.get("X-Request-Id")).toBe(requestIdDaRota());
  });

  it(`RecusaDoMotor com semPermissao (42501): 403 "${FRASE_DO_MOTOR_SEM_ACESSO}"`, async () => {
    rota.lib.mockRejectedValue(new RecusaDoMotor("42501", "permission denied for table crm_deals"));

    const r = await rota.chamar(rota.corpoValido);
    const corpo = await corpoDe(r);

    expect(r.status).toBe(403);
    expect(corpo.error).toEqual({ code: "forbidden", message: FRASE_DO_MOTOR_SEM_ACESSO });
  });

  it(`RecusaDoMotor sem semPermissao: 422 "${FRASE_DO_MOTOR_INVALIDO}" com details.motor`, async () => {
    rota.lib.mockRejectedValue(new RecusaDoMotor("22023", "dimensão desconhecida"));

    const r = await rota.chamar(rota.corpoValido);
    const corpo = await corpoDe(r);

    expect(r.status).toBe(422);
    expect(corpo.error).toMatchObject({ code: "validation_failed", message: FRASE_DO_MOTOR_INVALIDO, details: { motor: "dimensão desconhecida" } });
  });

  // Registro, sem mudar a rota (MIA-740, a mesma observação da MIA-730 sobre a
  // rota dos painéis): `respostaDaRecusa` relança o que não é recusa do montador
  // nem do motor, e nenhuma das quatro tem `internal_error` próprio. O erro vira
  // o 500 genérico do Next. Se a rota passar a responder `internal_error`, este
  // caso muda para esperar o 500.
  it("outro erro sobe da rota, sem virar 200 nem 4xx", async () => {
    rota.lib.mockRejectedValue(new Error("conexão caiu"));

    await expect(rota.chamar(rota.corpoValido)).rejects.toThrow("conexão caiu");
  });

  it.each([
    ["corpo que não é JSON", FRASE_DO_CORPO, "{isto não é json"],
    ["organization_id no corpo", FRASE_DOS_CAMPOS, null],
  ])('com idioma "es", %s recusa com a frase traduzida', async (_caso, frase, bruto) => {
    mocks.requireRole.mockResolvedValue(sessao({ idioma: "es" }));

    const corpo = await corpoDe(await rota.chamar(bruto ?? { ...rota.corpoValido, organization_id: BETA }));

    const traduzida = traduzir(frase, "es");
    expect(traduzida).not.toBe(frase);
    expect(corpo.error?.message).toBe(traduzida);
  });

  it('com idioma "es", a recusa do motor sai traduzida', async () => {
    mocks.requireRole.mockResolvedValue(sessao({ idioma: "es" }));
    rota.lib.mockRejectedValue(new RecusaDoMotor("42501", "permission denied"));

    const corpo = await corpoDe(await rota.chamar(rota.corpoValido));

    const traduzida = traduzir(FRASE_DO_MOTOR_SEM_ACESSO, "es");
    expect(traduzida).not.toBe(FRASE_DO_MOTOR_SEM_ACESSO);
    expect(corpo.error?.message).toBe(traduzida);
  });
});

describe.each(ROTAS.filter((r) => r.nome !== "exportar"))("POST /relatorios/$nome — o resto", (rota) => {
  it("valores: true (veValores) e o funil dos relatórios da empresa vão para a lib", async () => {
    await rota.chamar(rota.corpoValido);

    const o = opcoesDe(rota);
    if (rota.nome !== "valores") expect(o.valores).toBe(true);
    expect(o.funilPadrao).toEqual(FUNIL_PADRAO);
  });

  it("todo papel lê: viewer passa e a lib é chamada", async () => {
    mocks.requireRole.mockResolvedValue(sessao({ role: "viewer" }));

    const r = await rota.chamar(rota.corpoValido);

    expect(r.status).toBe(200);
    expect(rota.lib).toHaveBeenCalledTimes(1);
  });

  it("não passa pelo bloqueio do modo suporte (só lê)", async () => {
    mocks.requireSupportWrite.mockResolvedValue(fail("forbidden", "Acompanhamento somente leitura.", 403));

    const r = await rota.chamar(rota.corpoValido);

    expect(r.status).toBe(200);
    expect(mocks.requireSupportWrite).not.toHaveBeenCalled();
  });
});

describe("POST /relatorios/calcular", () => {
  it("as avisos de normalizarConfig vão na resposta, junto do calculado; a lib recebe a configuração como veio", async () => {
    const r = await calcular(pedido("calcular", { config: CONFIG, periodo: "90" }));
    const corpo = await corpoDe(r);

    expect(r.status).toBe(200);
    expect(mocks.calcularRelatorio).toHaveBeenCalledWith(db, admin, {
      organizationId: ALFA,
      config: CONFIG,
      valores: true,
      funilPadrao: FUNIL_PADRAO,
      periodo: "90",
    });
    // Etapa sem filtro de funil: a regra automática põe o funil dos relatórios e avisa.
    expect(corpo.data).toEqual({
      ...CALCULADO,
      avisos: [{ texto: "Etapa depende do funil: o relatório passou a usar o funil abaixo. Troque no filtro Funil.", dado: "Matrículas" }],
    });
  });

  it("sem aviso, avisos vai vazio", async () => {
    const corpo = await corpoDe(await calcular(pedido("calcular", { config: { ...CONFIG, filtros: { funil: FUNIL } } })));

    expect(corpo.data?.avisos).toEqual([]);
  });

  it("sem periodo, vai null (vale o do relatório)", async () => {
    await calcular(pedido("calcular", { config: CONFIG }));

    expect((mocks.calcularRelatorio.mock.calls[0]![2] as { periodo: unknown }).periodo).toBeNull();
  });

  it('periodo: "hoje" passa (é período do montador)', async () => {
    const r = await calcular(pedido("calcular", { config: CONFIG, periodo: "hoje" }));

    expect(r.status).toBe(200);
    expect((mocks.calcularRelatorio.mock.calls[0]![2] as { periodo: unknown }).periodo).toBe("hoje");
  });

  it('periodo fora da lista ("365") dá 422, e a lib não é chamada', async () => {
    const r = await calcular(pedido("calcular", { config: CONFIG, periodo: "365" }));

    expect(r.status).toBe(422);
    expect(mocks.calcularRelatorio).not.toHaveBeenCalled();
  });
});

describe("POST /relatorios/lista", () => {
  it(`sem deslocamento vai 0, sem limite vai PAGINA_DA_LISTA (${PAGINA_DA_LISTA}), e o grupo vazio vai null`, async () => {
    const r = await lista(pedido("lista", { config: CONFIG }));
    const corpo = await corpoDe(r);

    expect(r.status).toBe(200);
    expect(mocks.listaPorTras).toHaveBeenCalledWith(db, admin, {
      organizationId: ALFA,
      config: CONFIG,
      valores: true,
      funilPadrao: FUNIL_PADRAO,
      periodo: null,
      chave1: null,
      chave2: null,
      dobrados1: null,
      dobrados2: null,
      funil: false,
      deslocamento: 0,
      limite: PAGINA_DA_LISTA,
    });
    expect(corpo.data).toEqual(LISTA);
  });

  it("o grupo, a página e o período passam como vieram", async () => {
    await lista(
      pedido("lista", {
        config: CONFIG,
        periodo: "mes",
        chave1: "novo",
        chave2: "ana",
        dobrados1: ["a", "b"],
        dobrados2: ["c"],
        funil: true,
        deslocamento: 100,
        limite: 200,
      }),
    );

    expect(mocks.listaPorTras.mock.calls[0]![2]).toMatchObject({
      periodo: "mes",
      chave1: "novo",
      chave2: "ana",
      dobrados1: ["a", "b"],
      dobrados2: ["c"],
      funil: true,
      deslocamento: 100,
      limite: 200,
    });
  });

  it.each([
    ["limite: 201", { limite: 201 }],
    ["limite: 0", { limite: 0 }],
    ["deslocamento: -1", { deslocamento: -1 }],
  ])("%s dá 422, e a lib não é chamada", async (_caso, extra) => {
    const r = await lista(pedido("lista", { config: CONFIG, ...extra }));

    expect(r.status).toBe(422);
    expect((await corpoDe(r)).error?.message).toBe(FRASE_DOS_CAMPOS);
    expect(mocks.listaPorTras).not.toHaveBeenCalled();
  });
});

describe("POST /relatorios/valores", () => {
  it("o filtro da fonte passa, e a resposta é { valores }", async () => {
    const r = await valores(pedido("valores", { config: CONFIG, filtro: "resp" }));
    const corpo = await corpoDe(r);

    expect(r.status).toBe(200);
    expect(mocks.valoresDoFiltro).toHaveBeenCalledWith(db, admin, {
      organizationId: ALFA,
      config: CONFIG,
      filtro: "resp",
      funilPadrao: FUNIL_PADRAO,
    });
    expect(corpo.data).toEqual({ valores: VALORES });
  });

  it(`um filtro que existe, mas não é da fonte, dá 422 "${FRASE_DO_FILTRO}", sem chamar a lib`, async () => {
    // "canal" é dimensão do montador, mas não filtra negócios.
    expect(filtrosDaFonte(CONFIG.fonte)).not.toContain("canal");

    const r = await valores(pedido("valores", { config: CONFIG, filtro: "canal" }));
    const corpo = await corpoDe(r);

    expect(r.status).toBe(422);
    expect(corpo.error).toEqual({ code: "validation_failed", message: FRASE_DO_FILTRO });
    expect(r.headers.get("X-Request-Id")).toBe(requestIdDaRota());
    expect(mocks.valoresDoFiltro).not.toHaveBeenCalled();
  });

  it('com idioma "es", a frase do filtro sai traduzida', async () => {
    mocks.requireRole.mockResolvedValue(sessao({ idioma: "es" }));

    const corpo = await corpoDe(await valores(pedido("valores", { config: CONFIG, filtro: "canal" })));

    const traduzida = traduzir(FRASE_DO_FILTRO, "es");
    expect(traduzida).not.toBe(FRASE_DO_FILTRO);
    expect(corpo.error?.message).toBe(traduzida);
  });

  it("filtro que não é dimensão nenhuma dá 422 pelo schema, sem chamar a lib", async () => {
    const r = await valores(pedido("valores", { config: CONFIG, filtro: "organization_id" }));

    expect(r.status).toBe(422);
    expect((await corpoDe(r)).error?.message).toBe(FRASE_DOS_CAMPOS);
    expect(mocks.valoresDoFiltro).not.toHaveBeenCalled();
  });
});

describe("POST /relatorios/exportar", () => {
  const CORPO = ROTAS.find((r) => r.nome === "exportar")!.corpoValido;

  it("o bloqueio do modo suporte vem antes de requireRole: a recusa volta como está, e nada é lido", async () => {
    const recusa = fail("forbidden", "Acompanhamento somente leitura.", 403);
    mocks.requireSupportWrite.mockResolvedValue(recusa);

    const r = await exportar(pedido("exportar", CORPO));

    expect(r).toBe(recusa);
    expect(mocks.requireRole).not.toHaveBeenCalled();
    expect(mocks.createClient).not.toHaveBeenCalled();
    expect(mocks.exportarPlanilha).not.toHaveBeenCalled();
  });

  it.each(["viewer", "agent"] as const)(`%s: 403 com a frase da planilha, sem ler a empresa nem chamar a lib`, async (role) => {
    mocks.requireRole.mockResolvedValue(sessao({ role }));

    const r = await exportar(pedido("exportar", CORPO));
    const corpo = await corpoDe(r);

    expect(r.status).toBe(403);
    expect(corpo.error).toEqual({ code: "forbidden", message: FRASE_DA_PLANILHA });
    expect(leituraDaEmpresa.tabela).toBe("");
    expect(mocks.exportarPlanilha).not.toHaveBeenCalled();
  });

  it("o papel é conferido antes do corpo: agent com corpo inválido leva o 403, não o 422", async () => {
    mocks.requireRole.mockResolvedValue(sessao({ role: "agent" }));

    const r = await exportar(pedido("exportar", "{isto não é json"));

    expect(r.status).toBe(403);
  });

  it('com idioma "es", a frase da planilha sai traduzida', async () => {
    mocks.requireRole.mockResolvedValue(sessao({ role: "viewer", idioma: "es" }));

    const corpo = await corpoDe(await exportar(pedido("exportar", CORPO)));

    const traduzida = traduzir(FRASE_DA_PLANILHA, "es");
    expect(traduzida).not.toBe(FRASE_DA_PLANILHA);
    expect(corpo.error?.message).toBe(traduzida);
  });

  it.each(["manager", "admin"] as const)("%s exporta: a lib recebe o cliente da sessão, quem age e o pedido", async (role) => {
    mocks.requireRole.mockResolvedValue(sessao({ role }));

    const r = await exportar(pedido("exportar", CORPO));

    expect(r.status).toBe(200);
    expect(mocks.exportarPlanilha).toHaveBeenCalledTimes(1);
    const [cliente, servico, quem, o] = mocks.exportarPlanilha.mock.calls[0]! as [unknown, unknown, Record<string, unknown>, Record<string, unknown>];
    expect(cliente).toBe(db);
    expect(servico).toBe(admin);
    expect(quem).toEqual({ organizationId: ALFA, userId: ANA, requestId: requestIdDaRota(), via: "tela" });
    expect(o).toMatchObject({
      tipo: "lista",
      nome: "Matrículas do mês",
      relatorioId: null,
      pronto: null,
      config: CONFIG,
      valores: true,
      funilPadrao: FUNIL_PADRAO,
      sep: ";",
      chave1: "novo",
      chave2: null,
      dobrados1: null,
      dobrados2: null,
      funil: false,
      grupo: null,
      empresa: "Academia Alfa",
      fuso: "America/Sao_Paulo",
    });
    expect((o.f as { moeda: string }).moeda).toBe("BRL");
  });

  it("a linha da empresa é lida pelo cliente da sessão, filtrada pela empresa da sessão", async () => {
    mocks.requireRole.mockResolvedValue(sessao({ orgId: BETA }));

    await exportar(pedido("exportar", { ...CORPO }));

    expect(leituraDaEmpresa).toEqual({ tabela: "organizations", colunas: "display_name, timezone, currency", filtro: ["id", BETA] });
  });

  it("fuso gravado inválido (America/Sao_Pualo) chega à lib como o de Brasília (MIA-102)", async () => {
    linhaDaEmpresa = { display_name: "Academia Alfa", timezone: "America/Sao_Pualo", currency: "BRL" };

    const r = await exportar(pedido("exportar", CORPO));

    expect(r.status).toBe(200);
    expect(FUSO_PADRAO).toBe("America/Sao_Paulo");
    expect((mocks.exportarPlanilha.mock.calls[0]![3] as { fuso: string }).fuso).toBe(FUSO_PADRAO);
  });

  it("fuso válido de outra região passa como está", async () => {
    linhaDaEmpresa = { display_name: "Academia Alfa", timezone: "America/Manaus", currency: "BRL" };

    await exportar(pedido("exportar", CORPO));

    expect((mocks.exportarPlanilha.mock.calls[0]![3] as { fuso: string }).fuso).toBe("America/Manaus");
  });

  it.each([
    ["display_name vazio", { display_name: "  ", timezone: null, currency: null }],
    ["sem a linha da empresa", null],
  ])('%s vira "empresa", sem fuso vale Brasília e sem moeda vai BRL', async (_caso, linha) => {
    linhaDaEmpresa = linha;

    await exportar(pedido("exportar", CORPO));

    const o = mocks.exportarPlanilha.mock.calls[0]![3] as { empresa: string; fuso: string; f: { moeda: string } };
    expect(o.empresa).toBe("empresa");
    expect(o.fuso).toBe(FUSO_PADRAO);
    expect(o.f.moeda).toBe("BRL");
  });

  it("a moeda gravada da empresa vai para a planilha", async () => {
    linhaDaEmpresa = { display_name: "Academia Alfa", timezone: "America/Sao_Paulo", currency: "USD" };

    await exportar(pedido("exportar", CORPO));

    expect((mocks.exportarPlanilha.mock.calls[0]![3] as { f: { moeda: string } }).f.moeda).toBe("USD");
  });

  it("a frase e a tag de data da planilha seguem o idioma da sessão", async () => {
    mocks.requireRole.mockResolvedValue(sessao({ idioma: "es" }));

    await exportar(pedido("exportar", CORPO));

    const f = (mocks.exportarPlanilha.mock.calls[0]![3] as { f: { t: (s: string) => string; tag: string } }).f;
    expect(f.tag.startsWith("es")).toBe(true);
    expect(f.t(FRASE_DA_PLANILHA)).toBe(traduzir(FRASE_DA_PLANILHA, "es"));
  });

  it("a resposta é o CSV como anexo: tipo, nome do arquivo, sem cache, linhas e X-Cortada 0", async () => {
    const r = await exportar(pedido("exportar", CORPO));

    expect(r.status).toBe(200);
    expect(r.headers.get("Content-Type")).toBe("text/csv; charset=utf-8");
    expect(r.headers.get("Content-Disposition")).toBe(`attachment; filename="${PLANILHA.arquivo}"`);
    expect(r.headers.get("Cache-Control")).toBe("no-store");
    expect(r.headers.get("X-Request-Id")).toBe(requestIdDaRota());
    expect(r.headers.get("X-Linhas")).toBe("1");
    expect(r.headers.get("X-Cortada")).toBe("0");
    expect(await r.text()).toBe(PLANILHA.texto.replace(/^﻿/, ""));
  });

  it('planilha cortada no teto: X-Cortada "1" e X-Linhas com o que saiu', async () => {
    mocks.exportarPlanilha.mockResolvedValue({ ...PLANILHA, linhas: 20_000, cortada: true });

    const r = await exportar(pedido("exportar", CORPO));

    expect(r.headers.get("X-Linhas")).toBe("20000");
    expect(r.headers.get("X-Cortada")).toBe("1");
  });

  it("o relatório salvo e o painel pronto passam pelo id; separador fora da lista dá 422", async () => {
    const REL = "00000000-0000-4000-8000-00000000e001";
    await exportar(pedido("exportar", { ...CORPO, tipo: "relatorio", relatorio_id: REL, separador: ",", grupo: "Novo" }));

    expect(mocks.exportarPlanilha.mock.calls[0]![3]).toMatchObject({ tipo: "relatorio", relatorioId: REL, sep: ",", grupo: "Novo" });

    mocks.exportarPlanilha.mockClear();
    const r = await exportar(pedido("exportar", { ...CORPO, separador: "|" }));
    expect(r.status).toBe(422);
    expect(mocks.exportarPlanilha).not.toHaveBeenCalled();
  });
});

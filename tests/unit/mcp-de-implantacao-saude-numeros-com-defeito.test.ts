/**
 * FORK MIA (MIA-839, M11 da dívida técnica) · o MCP de plataforma mostra o NÚMERO
 * CONECTADO COM DEFEITO, e a leitura que falha deixa de dizer "nenhum fora do ar".
 *
 *   numeros_com_defeito   em `plataforma_ver_saude`: `WORKING`, sem arquivar, com
 *                         um `status_reason` que `defeitoDoNumero` (a régua do
 *                         vigia) julga defeito; até 50, toda empresa; sem
 *                         telefone e sem o `status_reason` cru
 *   canais_fora_do_ar     `null` quando a leitura falha (antes: `[]`), e a lista
 *                         sai sempre na mesma ordem
 *   canais (do retrato)   em `plataforma_ver_cliente`: cada número com `defeito`
 *                         (`null` ou `{ tipo, codigo? }`); `null` quando a
 *                         leitura falha
 *
 * Tudo só leitura: as duas ferramentas seguem sem operação, e nada no banco muda.
 * Dados fictícios (Academia Alfa, Vita Odonto). O jeito de simular a falha é o de
 * `mcp-de-implantacao-saude-fila-morta-e-numeros-sem-ia.test.ts`: um proxy sobre
 * o cliente em memória que reconhece a leitura pelos filtros que ela pede e
 * devolve `{ data: null, error }`.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { cenarioDaImplantacao, clienteMcp, ORG, OUTRA_ORG } from "@/tests/helpers/implantacao-em-memoria";
import type { Linha } from "@/tests/helpers/banco-em-memoria";
import { DETALHE_NAO_RECEBE, PREFIXO_ENVIO_RESTRITO } from "@/lib/channels/health";

const estado = vi.hoisted(() => ({ cliente: null as unknown }));

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => estado.cliente }));
vi.mock("@/lib/audit", () => ({
  audit: vi.fn(async () => undefined),
  auditForOrganizations: vi.fn(async () => undefined),
  isServiceRoleConfigured: () => true,
  hashEmail: (e: string) => e,
}));

const { criarServidorDePlataforma } = await import("@/lib/mcp-plataforma/servidor");
const { FERRAMENTAS_DA_PLATAFORMA } = await import("@/lib/mcp-plataforma/ferramentas/plataforma");

/** As três leituras de `channel_sessions` que este PR muda, para provar o `null`. */
type Falha = "com_defeito" | "fora_do_ar" | "canais_do_cliente";

/**
 * Envolve o cliente em memória e faz falhar a leitura pedida. Cada leitura é
 * reconhecida pelo filtro que só ela usa: o `or(...)` do `status_reason` é a dos
 * números com defeito, `neq("status", ...)` a dos caídos, e `eq("organization_id")`
 * com `status_reason` no select a dos números do retrato.
 */
function comFalhas(cliente: { from: (t: string) => unknown }, falhas: Set<Falha>) {
  const from = cliente.from.bind(cliente);
  cliente.from = (tabela: string) => {
    const marcas = new Set<string>();
    const alvo = from(tabela) as Record<string, (...a: unknown[]) => unknown>;
    const proxy: Record<string, unknown> = new Proxy(alvo, {
      get(t, prop: string) {
        if (prop === "then") {
          return (ok: (r: unknown) => unknown, falha?: (e: unknown) => unknown) => {
            const falhou =
              tabela === "channel_sessions" &&
              ((marcas.has("or:status_reason") && falhas.has("com_defeito")) ||
                (marcas.has("neq:status") && falhas.has("fora_do_ar")) ||
                (marcas.has("eq:organization_id") && marcas.has("select:status_reason") && falhas.has("canais_do_cliente")));
            if (falhou) return Promise.resolve(ok({ data: null, error: { message: "falha simulada" }, count: null }));
            return (t.then as (o: (r: unknown) => unknown, f?: (e: unknown) => unknown) => unknown)(ok, falha);
          };
        }
        const valor = t[prop];
        if (typeof valor !== "function") return valor;
        return (...args: unknown[]) => {
          if (prop === "select" && String(args[0] ?? "").includes("status_reason")) marcas.add("select:status_reason");
          if (prop === "not" || prop === "neq" || prop === "eq") marcas.add(`${prop}:${String(args[0])}`);
          if (prop === "or" && String(args[0] ?? "").startsWith("status_reason.")) marcas.add("or:status_reason");
          const r = valor.apply(t, args);
          return r === t ? proxy : r;
        };
      },
    });
    return proxy;
  };
}

async function preparar(falhas: Falha[] = []) {
  const cenario = cenarioDaImplantacao();
  const orgs = cenario.banco.tabela("organizations");
  orgs[0]!.display_name = "Academia Alfa";
  orgs.push({ ...orgs[0]!, id: OUTRA_ORG, display_name: "Vita Odonto", slug: "vita-odonto" });
  comFalhas(cenario.cliente as never, new Set(falhas));
  estado.cliente = cenario.cliente;
  const mcp = await clienteMcp(criarServidorDePlataforma as never, []);
  return { ...cenario, mcp, tabela: (nome: string) => cenario.banco.tabela(nome) as Linha[] };
}
type Cenario = Awaited<ReturnType<typeof preparar>>;

const TELEFONE = "+5531900000002";
const MOTIVO_DE_OUTRO_DONO = "reparo_de_conexao_pedido";

const ID = {
  naoRecebe: "6f000000-0000-4000-8000-000000000001",
  envioRestrito: "6f000000-0000-4000-8000-000000000002",
  outroMotivo: "6f000000-0000-4000-8000-000000000003",
  semMotivo: "6f000000-0000-4000-8000-000000000004",
  caido: "6f000000-0000-4000-8000-000000000005",
  avisosComDefeito: "6f000000-0000-4000-8000-000000000006",
  arquivadoComDefeito: "6f000000-0000-4000-8000-000000000007",
};

const numero = (id: string, org: string, extra: Linha = {}): Linha => ({
  id,
  organization_id: org,
  display_name: `Número ${id.slice(-2)}`,
  phone_number: TELEFONE,
  provider: "provedor-ficticio",
  status: "WORKING",
  status_reason: null,
  archived_at: null,
  e_numero_de_avisos: false,
  created_at: "2026-11-01T00:00:00Z",
  ...extra,
});

function comNumeros(c: Cenario) {
  c.tabela("channel_sessions").push(
    // A ordem de entrada não é a da lista: a lista sai por empresa e id.
    numero(ID.envioRestrito, OUTRA_ORG, { display_name: "Comercial", status_reason: `${PREFIXO_ENVIO_RESTRITO}131042` }),
    numero(ID.naoRecebe, ORG, { display_name: "Recepção", status_reason: DETALHE_NAO_RECEBE }),
    numero(ID.outroMotivo, ORG, { status_reason: MOTIVO_DE_OUTRO_DONO }),
    numero(ID.semMotivo, ORG),
    numero(ID.caido, ORG, { status: "FAILED", status_reason: DETALHE_NAO_RECEBE }),
  );
}

beforeEach(() => {
  process.env.OPENAI_API_KEY = "chave-ficticia-de-teste";
});

// ---------------------------------------------------------------------------
// numeros_com_defeito
// ---------------------------------------------------------------------------

describe("plataforma_ver_saude · numeros_com_defeito", () => {
  it("entram só os conectados que o vigia marcou com defeito, com `defeito` e `codigo`; o caído segue só em canais_fora_do_ar", async () => {
    const c = await preparar();
    comNumeros(c);
    const r = await c.mcp.chamar("plataforma_ver_saude", {});
    expect(r.erro, r.texto).toBe(false);
    expect(r.dados.numeros_com_defeito).toEqual([
      { canal_id: ID.naoRecebe, organization_id: ORG, nome: "Recepção", defeito: "nao_recebe", e_o_numero_de_avisos: false },
      {
        canal_id: ID.envioRestrito,
        organization_id: OUTRA_ORG,
        nome: "Comercial",
        defeito: "envio_restrito",
        codigo: "131042",
        e_o_numero_de_avisos: false,
      },
    ]);
    const foraDoAr = (r.dados.canais_fora_do_ar as Linha[]).map((x) => x.id);
    expect(foraDoAr).toEqual([ID.caido]);
    // Nenhum número aparece nas duas listas.
    const comDefeito = (r.dados.numeros_com_defeito as Linha[]).map((x) => x.canal_id);
    expect(comDefeito.filter((id) => foraDoAr.includes(id))).toEqual([]);
  });

  it("o número de avisos com defeito sai marcado", async () => {
    const c = await preparar();
    c.tabela("channel_sessions").push(
      numero(ID.avisosComDefeito, ORG, { display_name: "Avisos", status_reason: DETALHE_NAO_RECEBE, e_numero_de_avisos: true }),
    );
    const r = await c.mcp.chamar("plataforma_ver_saude", {});
    expect(r.erro, r.texto).toBe(false);
    expect(r.dados.numeros_com_defeito).toEqual([
      { canal_id: ID.avisosComDefeito, organization_id: ORG, nome: "Avisos", defeito: "nao_recebe", e_o_numero_de_avisos: true },
    ]);
  });

  it("o arquivado com defeito não sai", async () => {
    const c = await preparar();
    c.tabela("channel_sessions").push(
      numero(ID.arquivadoComDefeito, ORG, { status_reason: DETALHE_NAO_RECEBE, archived_at: "2026-11-20T00:00:00Z" }),
    );
    const r = await c.mcp.chamar("plataforma_ver_saude", {});
    expect(r.erro, r.texto).toBe(false);
    expect(r.dados.numeros_com_defeito).toEqual([]);
  });

  it("nenhuma linha traz telefone nem `status_reason`", async () => {
    const c = await preparar();
    comNumeros(c);
    const r = await c.mcp.chamar("plataforma_ver_saude", {});
    expect(r.erro, r.texto).toBe(false);
    const lista = r.dados.numeros_com_defeito as Linha[];
    expect(lista).toHaveLength(2);
    for (const n of lista) {
      expect(Object.keys(n).every((k) => ["canal_id", "organization_id", "nome", "defeito", "codigo", "e_o_numero_de_avisos"].includes(k))).toBe(true);
    }
    const texto = JSON.stringify(lista);
    expect(texto).not.toContain("900000002");
    expect(texto).not.toContain("status_reason");
    expect(texto).not.toContain(DETALHE_NAO_RECEBE);
    expect(texto).not.toContain(PREFIXO_ENVIO_RESTRITO);
    expect(r.texto).not.toContain(MOTIVO_DE_OUTRO_DONO);
  });

  it("até 50", async () => {
    const c = await preparar();
    c.tabela("channel_sessions").push(
      ...Array.from({ length: 55 }, (_, i) =>
        numero(`7f000000-0000-4000-8000-0000000000${String(i).padStart(2, "0")}`, ORG, { status_reason: DETALHE_NAO_RECEBE }),
      ),
    );
    const r = await c.mcp.chamar("plataforma_ver_saude", {});
    expect(r.dados.numeros_com_defeito as Linha[]).toHaveLength(50);
  });

  it("o teto vem depois do julgamento: 51 motivos de outro dono antes na ordem não escondem o que não recebe", async () => {
    const c = await preparar();
    c.tabela("channel_sessions").push(
      ...Array.from({ length: 51 }, (_, i) =>
        numero(`10000000-0000-4000-8000-0000000000${String(i).padStart(2, "0")}`, ORG, { status_reason: MOTIVO_DE_OUTRO_DONO }),
      ),
      numero(ID.naoRecebe, ORG, { display_name: "Recepção", status_reason: DETALHE_NAO_RECEBE }),
    );
    const r = await c.mcp.chamar("plataforma_ver_saude", {});
    expect(r.dados.numeros_com_defeito).toEqual([
      expect.objectContaining({ canal_id: ID.naoRecebe, defeito: "nao_recebe" }),
    ]);
  });

  it("sem número com defeito, vem vazio (não null)", async () => {
    const c = await preparar();
    const r = await c.mcp.chamar("plataforma_ver_saude", {});
    expect(r.dados.numeros_com_defeito).toEqual([]);
    expect(r.dados.canais_fora_do_ar).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// canais_fora_do_ar
// ---------------------------------------------------------------------------

describe("plataforma_ver_saude · canais_fora_do_ar", () => {
  it("sai sempre na mesma ordem (empresa e id), qualquer que seja a ordem no banco", async () => {
    const c = await preparar();
    const a = "8f000000-0000-4000-8000-000000000001";
    const b = "8f000000-0000-4000-8000-000000000002";
    const d = "8f000000-0000-4000-8000-000000000003";
    c.tabela("channel_sessions").push(
      numero(d, OUTRA_ORG, { status: "STOPPED" }),
      numero(b, ORG, { status: "FAILED" }),
      numero(a, ORG, { status: "SCAN_QR_CODE" }),
    );
    const r = await c.mcp.chamar("plataforma_ver_saude", {});
    expect((r.dados.canais_fora_do_ar as Linha[]).map((x) => x.id)).toEqual([a, b, d]);
  });
});

// ---------------------------------------------------------------------------
// falha
// ---------------------------------------------------------------------------

describe("plataforma_ver_saude · a leitura que falha dá null, e o resto da saúde responde", () => {
  it("a leitura de numeros_com_defeito falha: null, e o resto responde", async () => {
    const c = await preparar(["com_defeito"]);
    comNumeros(c);
    const r = await c.mcp.chamar("plataforma_ver_saude", {});
    expect(r.erro, r.texto).toBe(false);
    expect(r.dados.numeros_com_defeito).toBeNull();
    expect(r.dados.schema).toBeTruthy();
    expect(r.dados.chave_do_cpf).toBeTruthy();
    expect(r.dados.numeros_sem_ia).toEqual([]);
    expect((r.dados.canais_fora_do_ar as Linha[]).map((x) => x.id)).toEqual([ID.caido]);
  });

  it("a leitura de canais_fora_do_ar falha: null, não []", async () => {
    const c = await preparar(["fora_do_ar"]);
    comNumeros(c);
    const r = await c.mcp.chamar("plataforma_ver_saude", {});
    expect(r.erro, r.texto).toBe(false);
    expect(r.dados.canais_fora_do_ar).toBeNull();
    // O resto responde, inclusive a lista nova.
    expect((r.dados.numeros_com_defeito as Linha[]).map((x) => x.canal_id)).toEqual([ID.naoRecebe, ID.envioRestrito]);
  });
});

// ---------------------------------------------------------------------------
// plataforma_ver_cliente
// ---------------------------------------------------------------------------

describe("plataforma_ver_cliente · canais com defeito", () => {
  it("o canal com defeito sai com `defeito`, o sem defeito com `defeito: null`, e o `status_reason` cru não sai", async () => {
    const c = await preparar();
    comNumeros(c);
    const r = await c.mcp.chamar("plataforma_ver_cliente", { organization_id: ORG });
    expect(r.erro, r.texto).toBe(false);
    const canais = r.dados.canais as Linha[];
    const por = new Map(canais.map((x) => [x.id as string, x]));
    expect([...por.keys()].sort()).toEqual([ID.naoRecebe, ID.outroMotivo, ID.semMotivo, ID.caido].sort());
    expect(por.get(ID.naoRecebe)!.defeito).toEqual({ tipo: "nao_recebe" });
    expect(por.get(ID.outroMotivo)!.defeito).toBeNull();
    expect(por.get(ID.semMotivo)!.defeito).toBeNull();
    // O caído não é "número de pé com defeito": o status já diz o que é.
    expect(por.get(ID.caido)!.defeito).toBeNull();
    expect(por.get(ID.caido)!.status).toBe("FAILED");
    for (const canal of canais) {
      expect(Object.keys(canal).sort()).toEqual(["defeito", "display_name", "id", "phone_number", "provider", "status"]);
    }
    expect(JSON.stringify(canais)).not.toContain(DETALHE_NAO_RECEBE);
    expect(JSON.stringify(canais)).not.toContain(MOTIVO_DE_OUTRO_DONO);

    const outra = await c.mcp.chamar("plataforma_ver_cliente", { organization_id: OUTRA_ORG });
    expect(outra.erro, outra.texto).toBe(false);
    expect(outra.dados.canais).toEqual([
      {
        id: ID.envioRestrito,
        display_name: "Comercial",
        phone_number: TELEFONE,
        provider: "provedor-ficticio",
        status: "WORKING",
        defeito: { tipo: "envio_restrito", codigo: "131042" },
      },
    ]);
  });

  it("a leitura dos canais falha: `canais: null`, e o resto do retrato responde", async () => {
    const c = await preparar(["canais_do_cliente"]);
    comNumeros(c);
    const r = await c.mcp.chamar("plataforma_ver_cliente", { organization_id: ORG });
    expect(r.erro, r.texto).toBe(false);
    expect(r.dados.canais).toBeNull();
    expect((r.dados.cliente as Linha).id).toBe(ORG);
    expect(r.dados.saldo_cents).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// só leitura
// ---------------------------------------------------------------------------

describe("as duas seguem só leitura", () => {
  it("operacao: null, e nada no banco muda", async () => {
    for (const nome of ["plataforma_ver_saude", "plataforma_ver_cliente"]) {
      expect(FERRAMENTAS_DA_PLATAFORMA.find((f) => f.name === nome)!.operacao, nome).toBeNull();
    }
    const c = await preparar();
    comNumeros(c);
    expect((await c.mcp.chamar("plataforma_ver_saude", {})).erro).toBe(false);
    expect((await c.mcp.chamar("plataforma_ver_cliente", { organization_id: ORG })).erro).toBe(false);
    expect(c.banco.escritas).toEqual([]);
  });

  it("a descrição da saúde fala de `numeros_com_defeito`, do null de canais_fora_do_ar e da tela de Conexões", async () => {
    const c = await preparar();
    const lista = await c.mcp.listar();
    const saude = lista.find((t) => t.name === "plataforma_ver_saude")!;
    expect(saude.description).toContain("`numeros_com_defeito`");
    expect(saude.description).toContain("`canais_fora_do_ar`, que é só do número caído (null = a leitura falhou)");
    expect(saude.description).toContain("na tela de Conexões");
    const cliente = lista.find((t) => t.name === "plataforma_ver_cliente")!;
    expect(cliente.description).toContain("`defeito`");
  });
});

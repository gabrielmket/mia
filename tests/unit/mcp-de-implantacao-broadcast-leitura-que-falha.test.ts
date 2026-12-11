/**
 * FORK MIA (M12, MIA-846) — O RASCUNHO DO BROADCAST OFICIAL PELO MCP DE
 * PLATAFORMA NÃO CONCLUI NADA DE UMA LEITURA QUE FALHOU.
 *
 * `plataforma_garantir_broadcasts_oficiais` monta o aviso de "pode disparar"
 * com o saldo da carteira (`lerSaldoDaCarteira`, que não lança e devolve
 * `erro` com o saldo zerado), o preço combinado (`tenant_broadcast_pricing`) e
 * o status do modelo (`meta_templates`). Antes, a leitura que falhava virava
 * "o saldo da carteira não cobre a lista. Crédito é com a empresa", "sem preço
 * acordado" ou "modelo não aprovado", e o rascunho era gravado com esse
 * conselho errado. Agora a chamada falha com "não consegui ler ...", sem
 * rascunho, sem lista e sem trilha; e a mesma chamada com o banco bom cria o
 * rascunho uma vez só.
 *
 * O cenário é o mesmo de `mcp-de-implantacao-broadcast-e-apresentacao.test.ts`
 * (que não muda); a falha é simulada embrulhando o cliente aqui mesmo, como em
 * `mcp-de-implantacao-saude-fila-morta-e-numeros-sem-ia.test.ts`.
 *
 * Nenhum dado daqui é de cliente real: a Academia Alfa, Ana Exemplo, Bruno
 * Teste, a Lista de Outubro e os telefones +55 31 90000000x são os fictícios
 * do time.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { cenarioDaImplantacao, clienteMcp, ORG, TODAS_AS_OPERACOES } from "@/tests/helpers/implantacao-em-memoria";
import type { Linha } from "@/tests/helpers/banco-em-memoria";

const estado = vi.hoisted(() => ({
  cliente: null as unknown,
  /** As tabelas cuja LEITURA falha agora (a escrita segue normal). */
  falhas: new Set<string>(),
  /** O modelo (`meta_templates.name`) cuja leitura falha agora; os outros leem normal. */
  modeloQueFalha: null as string | null,
}));

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => estado.cliente }));
vi.mock("@/lib/audit", () => ({
  audit: vi.fn(async () => undefined),
  auditForOrganizations: vi.fn(async () => undefined),
  isServiceRoleConfigured: () => true,
  hashEmail: (e: string) => e,
}));
// A conta de quem entra é de `quemEntraNaLista` (testada no próprio arquivo dela):
// o dublê devolve os contatos da organização com a etiqueta, como no teste irmão.
vi.mock("@/lib/broadcast/quem-entra-na-lista", () => ({
  quemEntraNaLista: vi.fn(async (db: { from: (t: string) => unknown }, org: string, filtro: { tags: string[] }) => {
    const { data } = await (db.from("contacts") as { eq: (c: string, v: string) => PromiseLike<{ data: Linha[] }> }).eq("organization_id", org);
    const tags = filtro.tags.map((t) => t.toLowerCase());
    const contatos = (data ?? []).filter(
      (c) => tags.length === 0 || ((c.tags as string[] | undefined) ?? []).some((t) => tags.includes(t.toLowerCase())),
    );
    return { ok: true, contatos };
  }),
}));

const { criarServidorDePlataforma } = await import("@/lib/mcp-plataforma/servidor");
const { audit } = await import("@/lib/audit");

const GARANTIR = "plataforma_garantir_broadcasts_oficiais";
const LISTA = "Lista de Outubro";
const ESCRITAS = new Set(["insert", "upsert", "update", "delete"]);

/**
 * Envolve o cliente em memória: a LEITURA (um `select` sem escrita na mesma
 * consulta) de uma tabela em `estado.falhas`, ou de `meta_templates` filtrada
 * pelo nome em `estado.modeloQueFalha`, responde o erro do banco, pelo
 * `then`, pelo `maybeSingle` e pelo `single`. O resto passa direto.
 */
function comLeituraQueFalha(cliente: { from: (t: string) => unknown }) {
  const from = cliente.from.bind(cliente);
  cliente.from = (tabela: string) => {
    let leu = false;
    let escreveu = false;
    let modeloMarcado = false;
    const falhou = () => leu && !escreveu && (estado.falhas.has(tabela) || modeloMarcado);
    const resposta = { data: null, error: { message: "falha simulada" }, count: null };
    const alvo = from(tabela) as Record<string, (...a: unknown[]) => unknown>;
    const proxy: Record<string, unknown> = new Proxy(alvo, {
      get(t, prop: string) {
        if (prop === "then") {
          return (ok: (r: unknown) => unknown, falha?: (e: unknown) => unknown) =>
            falhou() ? Promise.resolve(ok(resposta)) : (t.then as (o: typeof ok, f?: typeof falha) => unknown)(ok, falha);
        }
        if (prop === "maybeSingle" || prop === "single") {
          return async () => (falhou() ? resposta : t[prop]!());
        }
        const valor = t[prop];
        if (typeof valor !== "function") return valor;
        return (...args: unknown[]) => {
          if (prop === "select") leu = true;
          if (ESCRITAS.has(prop)) escreveu = true;
          if (tabela === "meta_templates" && prop === "eq" && args[0] === "name" && args[1] === estado.modeloQueFalha) {
            modeloMarcado = true;
          }
          const r = valor.apply(t, args);
          return r === t ? proxy : r;
        };
      },
    });
    return proxy;
  };
}

async function preparar() {
  const cenario = cenarioDaImplantacao();
  const tabela = (nome: string) => cenario.banco.tabela(nome) as Linha[];
  tabela("mia_modulos_contratados").push({ id: "m1", organization_id: ORG, modulo: "disparador", revoked_at: null });
  tabela("contacts").push(
    { id: "c-ana", organization_id: ORG, phone_number: "+5531900000001", name: "Ana Exemplo", tags: ["lista de outubro"] },
    { id: "c-bruno", organization_id: ORG, phone_number: "+5531900000002", display_name: "Bruno Teste", tags: ["lista de outubro"] },
  );
  tabela("meta_templates").push(
    { id: "t1", organization_id: ORG, name: "turmas_novas", language: "pt_BR", status: "APPROVED" },
    { id: "t3", organization_id: ORG, name: "lembrete", language: "pt_BR", status: "APPROVED" },
  );
  // Com preço e saldo que cobrem a lista: no banco bom, o rascunho pode disparar.
  tabela("tenant_broadcast_pricing").push({ organization_id: ORG, preco_por_mensagem_cents: 12 });
  tabela("tenant_wallet_ledger").push({
    id: "l1",
    organization_id: ORG,
    tipo: "credito",
    amount_cents: 1000,
    occurred_at: "2026-12-01T00:00:00Z",
  });
  comLeituraQueFalha(cenario.cliente as never);
  estado.cliente = cenario.cliente;
  const mcp = await clienteMcp(criarServidorDePlataforma as never, TODAS_AS_OPERACOES);
  return { ...cenario, mcp, tabela };
}
type Cenario = Awaited<ReturnType<typeof preparar>>;

const chamar = (c: Cenario, args: Record<string, unknown>) => c.mcp.chamar(GARANTIR, { organization_id: ORG, ...args });

/** A trilha da TELA; a do próprio servidor (`plataforma.mcp_executado`) fica de fora. */
const acoes = () =>
  vi
    .mocked(audit)
    .mock.calls.map((x) => (x[0] as { action: string }).action)
    .filter((a) => a !== "plataforma.mcp_executado");
const retrato = (c: Cenario) => JSON.stringify([c.tabela("broadcasts"), c.tabela("broadcast_recipients")]);

const RASCUNHO = {
  nome: "Turmas de dezembro",
  modelo: { nome: "turmas_novas", idioma: "pt_BR" },
  valores_fixos: { "2": "Academia Alfa" },
  etiquetas: [LISTA],
};

/** O que a falha de leitura NÃO pode dizer: os conselhos de quando a leitura deu certo. */
const CONSELHO_ERRADO = /Crédito é com a empresa|Preço é decisão da Time|não está APROVADO|está REJECTED|não está no espelho/;

beforeEach(() => {
  vi.mocked(audit).mockClear();
  estado.falhas.clear();
  estado.modeloQueFalha = null;
});

// ---------------------------------------------------------------------------

describe("plataforma_garantir_broadcasts_oficiais · a leitura que falha é erro, e nada é gravado", () => {
  it.each([
    ["tenant_wallet_ledger", /não consegui ler o saldo da carteira: falha simulada/],
    ["tenant_broadcast_pricing", /não consegui ler o preço combinado: falha simulada/],
    ["meta_templates", /não consegui ler o modelo «turmas_novas»: falha simulada/],
  ])("⭐ criar com a leitura de %s falhando: a chamada falha, sem rascunho, sem lista e sem trilha; de novo com o banco bom, cria uma vez só", async (tabela, frase) => {
    const c = await preparar();
    estado.falhas.add(tabela);
    const r = await chamar(c, { broadcasts: [RASCUNHO] });
    expect(r.erro, r.texto).toBe(true);
    expect(r.texto).toMatch(frase);
    expect(r.texto).not.toMatch(CONSELHO_ERRADO);
    expect(c.tabela("broadcasts")).toHaveLength(0);
    expect(c.tabela("broadcast_recipients")).toHaveLength(0);
    expect(acoes()).toEqual([]);

    // Reexecução segura: o banco volta e a MESMA chamada cria o rascunho uma vez.
    estado.falhas.clear();
    const boa = await chamar(c, { broadcasts: [RASCUNHO] });
    expect(boa.erro, boa.texto).toBe(false);
    expect(boa.dados).toMatchObject({ criados: 1, recusados: 0 });
    expect((boa.dados as { broadcasts: unknown[] }).broadcasts[0]).toMatchObject({
      desfecho: "criou",
      destinatarios: 2,
      pode_disparar: true,
      custo_estimado_cents: 24,
    });
    expect(c.tabela("broadcasts")).toHaveLength(1);
    expect(c.tabela("broadcasts")[0]).toMatchObject({ status: "rascunho", preco_cents: 12 });
    expect(c.tabela("broadcast_recipients")).toHaveLength(2);
    expect(acoes()).toEqual(["broadcast.criado"]);

    // E a terceira é `ja_estava`, sem escrita.
    const antes = retrato(c);
    const igual = await chamar(c, { broadcasts: [RASCUNHO] });
    expect(igual.dados).toMatchObject({ criados: 0, ja_estavam: 1 });
    expect(retrato(c)).toBe(antes);
  });

  it("a falha de leitura não vira recusa de item: mesmo com outro item recusado na mesma chamada, a chamada falha e nada é gravado", async () => {
    const c = await preparar();
    estado.falhas.add("tenant_wallet_ledger");
    const r = await chamar(c, {
      broadcasts: [{ nome: "Sem modelo", etiquetas: [LISTA] }, RASCUNHO],
    });
    expect(r.erro, r.texto).toBe(true);
    expect(r.texto).toMatch(/não consegui ler o saldo da carteira/);
    expect(c.tabela("broadcasts")).toHaveLength(0);
    expect(c.tabela("broadcast_recipients")).toHaveLength(0);
  });

  it("a falha no SEGUNDO item não desfaz o primeiro: a chamada falha, o primeiro rascunho fica gravado, e a reexecução o acha como `ja_estava` e cria o segundo", async () => {
    const c = await preparar();
    const SEGUNDO = { ...RASCUNHO, nome: "Lembrete de dezembro", modelo: { nome: "lembrete", idioma: "pt_BR" } };
    estado.modeloQueFalha = "lembrete";
    const r = await chamar(c, { broadcasts: [RASCUNHO, SEGUNDO] });
    expect(r.erro, r.texto).toBe(true);
    expect(r.texto).toMatch(/não consegui ler o modelo «lembrete»: falha simulada/);
    expect(r.texto).not.toMatch(CONSELHO_ERRADO);
    // Sem nada gravado PARA O ITEM que falhou; o anterior fica, com a lista e a trilha.
    expect(c.tabela("broadcasts")).toHaveLength(1);
    expect(c.tabela("broadcasts")[0]).toMatchObject({ nome: RASCUNHO.nome, template_name: "turmas_novas" });
    expect(c.tabela("broadcast_recipients")).toHaveLength(2);
    expect(acoes()).toEqual(["broadcast.criado"]);

    // O banco volta: a mesma chamada acha o primeiro e cria só o segundo.
    estado.modeloQueFalha = null;
    vi.mocked(audit).mockClear();
    const boa = await chamar(c, { broadcasts: [RASCUNHO, SEGUNDO] });
    expect(boa.erro, boa.texto).toBe(false);
    expect(boa.dados).toMatchObject({ ja_estavam: 1, criados: 1, recusados: 0 });
    expect(c.tabela("broadcasts")).toHaveLength(2);
    expect(c.tabela("broadcast_recipients")).toHaveLength(4);
    expect(acoes()).toEqual(["broadcast.criado"]);
  });

  it("⭐ editar a troca de modelo com `meta_templates` falhando: erro (não a recusa de reprovado), e o rascunho e a lista ficam como estavam", async () => {
    const c = await preparar();
    const criado = await chamar(c, { broadcasts: [RASCUNHO] });
    expect(criado.erro, criado.texto).toBe(false);
    const antes = retrato(c);
    vi.mocked(audit).mockClear();

    estado.falhas.add("meta_templates");
    const r = await chamar(c, { broadcasts: [{ nome: RASCUNHO.nome, modelo: { nome: "lembrete", idioma: "pt_BR" } }] });
    expect(r.erro, r.texto).toBe(true);
    expect(r.texto).toMatch(/não consegui ler o modelo «lembrete»: falha simulada/);
    expect(r.texto).not.toMatch(CONSELHO_ERRADO);
    expect(retrato(c)).toBe(antes);
    expect(acoes()).toEqual([]);

    // O banco volta: a mesma troca entra uma vez.
    estado.falhas.clear();
    const boa = await chamar(c, { broadcasts: [{ nome: RASCUNHO.nome, modelo: { nome: "lembrete", idioma: "pt_BR" } }] });
    expect(boa.erro, boa.texto).toBe(false);
    expect((boa.dados as { broadcasts: unknown[] }).broadcasts[0]).toMatchObject({ desfecho: "atualizou", mudancas: ["modelo"] });
    expect(c.tabela("broadcasts")).toHaveLength(1);
    expect(c.tabela("broadcasts")[0]).toMatchObject({ template_name: "lembrete" });
    expect(acoes()).toEqual(["broadcast.editado"]);
  });

  it("no banco bom, o saldo zerado de verdade continua sendo \"saldo insuficiente\" (a frase de hoje não muda)", async () => {
    const c = await preparar();
    c.tabela("tenant_wallet_ledger").length = 0;
    const r = await chamar(c, { broadcasts: [RASCUNHO] });
    expect(r.erro, r.texto).toBe(false);
    expect((r.dados as { broadcasts: Array<Record<string, unknown>> }).broadcasts[0]).toMatchObject({
      desfecho: "criou",
      pode_disparar: false,
      falta_cents: 24,
    });
    expect((r.dados as { broadcasts: Array<Record<string, unknown>> }).broadcasts[0]!.por_que_nao_pode).toMatch(
      /Crédito é com a empresa/,
    );
  });
});

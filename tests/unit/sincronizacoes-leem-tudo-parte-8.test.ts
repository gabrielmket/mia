/**
 * FORK MIA (MIA-389) — LEITURA SEM TETO, PARTE 8: COEXISTÊNCIA, HISTÓRICO E
 * AVISOS DOS LEADS DA META.
 *
 * Cinco arquivos entraram na cerca `leitura-sem-teto-em-worker-e-cron` por
 * arquivo (`ARQUIVOS_DE_SINCRONIZACAO`). Das oito leituras sem `range` que a
 * cerca achou neles:
 *
 *   · UMA foi trocada por `lerTodasAsPaginas`: `fecharAvisosSemLeitura` (o
 *     aviso de falha dos leads da Meta). Ela lia os avisos não resolvidos da
 *     empresa sem `range`, e o aviso órfão depois da linha 1000 nunca fechava;
 *   · SETE ficaram como `teto natural`, e cinco delas têm o teto numa trava única do
 *     banco: as três de `messages` por `external_id` (a unique
 *     `messages_org_external_id_unique` dá uma mensagem por id, num lote de no
 *     máximo 100), e as duas de `mia_coexistencia_sincronizacoes` (a unique
 *     `(conexao_id, tipo)` dá no máximo dois pedidos por ciclo). Este arquivo
 *     ancora essas travas: se uma delas sumir, o motivo do `teto natural`
 *     deixa de valer e o teste reprova.
 *
 * Os casos da leitura trocada foram rodados contra a forma antiga e
 * REPROVARAM; com a nova, passam. O banco é o dublê que corta em `max_rows`
 * como o de verdade (`tests/helpers/postgrest-com-teto.ts`). Dado fictício: ids
 * inventados.
 *
 *     npx vitest run tests/unit/sincronizacoes-leem-tudo-parte-8.test.ts
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { beforeEach, describe, expect, it, vi } from "vitest";

import { postgrestComTeto, type Linha, type PostgrestComTeto } from "@/tests/helpers/postgrest-com-teto";

const h = vi.hoisted(() => ({ warn: vi.fn() }));

vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: h.warn, error: vi.fn(), debug: vi.fn() },
}));
vi.mock("@/lib/notifications/web_push", () => ({
  enviarPushAoUsuario: vi.fn(async () => ({ sent: 0 })),
}));

import { IDS_POR_CONSULTA } from "@/lib/channels/meta/coexistencia/fatias";
import { fecharAvisosSemLeitura, REF_KIND_DO_AVISO } from "@/lib/leads-da-meta/aviso-de-falha";
import { buscaEmLotes, IDS_POR_LOTE } from "@/lib/supabase/em-lotes";

const pad = (n: number) => String(n).padStart(12, "0");
const EMPRESA = "0e000000-0000-4000-8000-000000000001";
const OUTRA = "0e000000-0000-4000-8000-000000000002";
const formulario = (n: number) => `0c000000-0000-4000-8000-${pad(n)}`;

type Cliente = Parameters<typeof fecharAvisosSemLeitura>[0];
const cliente = (b: PostgrestComTeto) => b.cliente as unknown as Cliente;

beforeEach(() => {
  h.warn.mockReset();
});

describe("fecharAvisosSemLeitura lê todos os avisos não resolvidos da empresa", () => {
  /** `n` avisos abertos, um por formulário (o índice único da 9005), em ordem de `id`. */
  function avisos(n: number, empresa = EMPRESA): Linha[] {
    return Array.from({ length: n }, (_, i) => ({
      id: `0f000000-0000-4000-8000-${empresa.slice(-1)}${pad(i + 1).slice(1)}`,
      organization_id: empresa,
      kind: "other",
      ref_kind: REF_KIND_DO_AVISO,
      ref_id: formulario(i + 1),
      status: "open",
    }));
  }
  const ativosAte = (n: number) => Array.from({ length: n }, (_, i) => formulario(i + 1));
  const abertos = (b: PostgrestComTeto, empresa = EMPRESA) =>
    b.tabelas.agent_inbox_items!.filter((l) => l.organization_id === empresa && l.status !== "resolved");

  it("1.200 avisos e o último formulário desligado: o aviso dele, depois da linha 1000, fecha", async () => {
    const banco = postgrestComTeto({ agent_inbox_items: avisos(1200) });

    await fecharAvisosSemLeitura(cliente(banco), EMPRESA, ativosAte(1199));

    const ultimo = banco.tabelas.agent_inbox_items!.find((l) => l.ref_id === formulario(1200));
    expect(ultimo?.status, "o aviso órfão depois da linha 1000 ficou aberto").toBe("resolved");
    expect(abertos(banco)).toHaveLength(1199);
    const pedidos = banco.pedidos.filter((p) => p.tabela === "agent_inbox_items");
    expect(pedidos.length).toBeGreaterThan(1);
    for (const p of pedidos) {
      expect(p.range).not.toBeNull();
      expect(p.ordem).toEqual([{ coluna: "id", ascendente: true }]);
    }
  });

  it("450 órfãos fecham em lotes de 100 (o `.in()` grande estoura o cabeçalho), e só os desta empresa", async () => {
    const banco = postgrestComTeto({ agent_inbox_items: [...avisos(450), ...avisos(3, OUTRA)] });

    await fecharAvisosSemLeitura(cliente(banco), EMPRESA, []);

    expect(abertos(banco)).toEqual([]);
    expect(abertos(banco, OUTRA)).toHaveLength(3);
    const fechamentos = banco.escritas.filter((e) => e.tabela === "agent_inbox_items" && e.op === "update");
    expect(fechamentos.map((e) => e.linhas)).toEqual([100, 100, 100, 100, 50]);
  });

  it("leitura cortada no teto de páginas não fecha nada, e avisa no log", async () => {
    // 20 páginas de 10 = 200 linhas, e há 250: a leitura sai `truncado`.
    const banco = postgrestComTeto({ agent_inbox_items: avisos(250) }, { maxRows: 10 });

    await fecharAvisosSemLeitura(cliente(banco), EMPRESA, []);

    expect(banco.escritas).toEqual([]);
    expect(h.warn).toHaveBeenCalledTimes(1);
  });

  it("erro do banco na segunda página não fecha nada, e avisa no log", async () => {
    const banco = postgrestComTeto(
      { agent_inbox_items: avisos(1200) },
      { falhaEm: (n) => (n === 2 ? "statement timeout" : null) },
    );

    await fecharAvisosSemLeitura(cliente(banco), EMPRESA, []);

    expect(banco.escritas).toEqual([]);
    expect(h.warn).toHaveBeenCalledTimes(1);
  });

  it("nenhum órfão: não escreve nada", async () => {
    const banco = postgrestComTeto({ agent_inbox_items: avisos(30) });

    await fecharAvisosSemLeitura(cliente(banco), EMPRESA, ativosAte(30));

    expect(banco.escritas).toEqual([]);
  });
});

describe("o teto natural das leituras de `messages` por `external_id`", () => {
  it("1.500 ids, uma mensagem cada: a consulta sem `range` em lotes não perde nenhuma", async () => {
    const messages = Array.from({ length: 1500 }, (_, i) => ({
      id: `0b000000-0000-4000-8000-${pad(i + 1)}`,
      organization_id: EMPRESA,
      external_id: `wamid.teste-${pad(i + 1)}`,
      metadata: {},
    }));
    const banco = postgrestComTeto({ messages });
    const db = banco.cliente;

    // A mesma cadeia de `historico/rodada.ts` e `coexistencia/gravar-lote.ts`.
    const { data, error } = await buscaEmLotes(
      messages.map((m) => m.external_id),
      (lote) => db.from("messages").select("external_id, metadata").eq("organization_id", EMPRESA).in("external_id", lote),
      { bytesPorLote: 4000 },
    );

    expect(error).toBeNull();
    expect(data).toHaveLength(1500);
    for (const p of banco.pedidos) expect(p.devolvidas).toBeLessThanOrEqual(IDS_POR_LOTE);
  });
});

describe("as travas do banco que sustentam o `teto natural`", () => {
  const raiz = join(__dirname, "..", "..");
  const upstream = readFileSync(join(raiz, "supabase", "baseline.sql"), "utf8");
  const nosso = readFileSync(join(raiz, "supabase", "baseline-mia.sql"), "utf8");

  it("`messages` tem uma linha por (empresa, external_id)", () => {
    expect(upstream).toMatch(
      /ADD CONSTRAINT "messages_org_external_id_unique" UNIQUE \("organization_id", "external_id"\)/,
    );
  });

  it("`mia_coexistencia_sincronizacoes` tem um pedido por ciclo e tipo, e só dois tipos", () => {
    expect(nosso).toMatch(/add constraint mia_coexistencia_sincronizacoes_um_por_tipo\s+unique \(conexao_id, tipo\)/);
    expect(nosso).toMatch(/add constraint mia_coexistencia_sincronizacoes_tipo\s+check \(tipo in \('contatos', 'historico'\)\)/);
  });

  it("o aviso de falha dos leads da Meta é um aberto por formulário", () => {
    expect(nosso).toMatch(
      /create unique index if not exists uq_mia_aviso_de_leitura_da_meta_aberto\s+on public\.agent_inbox_items \(organization_id, ref_id\)\s+where ref_kind = 'mia_leads_da_meta_formulario' and status <> 'resolved'/,
    );
  });

  it("os lotes de ids são de 100", () => {
    expect(IDS_POR_LOTE).toBe(100);
    expect(IDS_POR_CONSULTA).toBe(100);
  });
});

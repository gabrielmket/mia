/**
 * FORK MIA (MIA-394) — O PÚBLICO DE UMA CAMPANHA É MONTADO COM TODAS AS LINHAS.
 *
 * O PostgREST devolve no máximo 1000 linhas por pedido (`max_rows`) e não
 * avisa. Nas leituras que montam o público de uma campanha, isso chega à pessoa
 * do outro lado:
 *
 *   · "já em campanha" (`contatosJaEmCampanha`): quem passava da linha 1000 dos
 *     destinatários vivos entrava em OUTRA campanha ao mesmo tempo;
 *   · recusa do marketing na plataforma (erro 131050): o `.limit(10_000)`
 *     devolvia 1000, e a recusa depois disso sumia; a pessoa voltava à lista;
 *   · a lista de exclusão da operação (`hashesExcluidos`): o número excluído
 *     depois da linha 1000 voltava a receber;
 *   · no e-mail, "cliente nos últimos 24 meses" (`clientesRecentes`): quem tem
 *     muitos negócios ganhos ou pedidos estourava o lote, e o cliente depois do
 *     corte saía como "não é cliente";
 *   · a campanha anterior do e-mail: a guarda de páginas acabava calada.
 *
 * Tudo contra o dublê que corta em `max_rows` (`tests/helpers/postgrest-com-teto.ts`)
 * e só com dado fictício (Academia Alfa, Ana Exemplo). Leitura cortada ou com
 * erro numa página do meio LANÇA: a campanha não monta público pela metade.
 */
import { describe, expect, it } from "vitest";

import {
  campanhasQuePrendem,
  contatosJaEmCampanha,
  contatosQueRecusaramMarketingNaPlataforma,
} from "@/lib/campanhas/consulta-de-audiencia";
import { legendaDaCampanhaQuePrende } from "@/lib/campanhas/tipos";
import { hashesExcluidos } from "@/lib/campanhas/exclusoes";
import { clientesRecentes, montarPublico } from "@/lib/email-marketing/publico";
import { RECORTE_VAZIO } from "@/lib/email-marketing/recorte";
import { postgrestComTeto, type Linha } from "@/tests/helpers/postgrest-com-teto";

/** A Academia Alfa, empresa fictícia. */
const ORG = "a1a1a1a1-0000-4000-8000-000000000001";
const OUTRA_ORG = "b2b2b2b2-0000-4000-8000-000000000002";
const AGORA = new Date("2026-11-28T12:00:00.000Z");

const n = (i: number, largura = 6) => String(i).padStart(largura, "0");
const contato = (i: number) => `c0000000-0000-4000-8000-${n(i, 12)}`;
const campanha = (i: number) => `ca000000-0000-4000-8000-${n(i, 12)}`;

/** `quantos` destinatários de uma campanha, a partir do contato `de`. */
function destinatarios(campanhaId: string, quantos: number, de = 0, extra: Linha = {}): Linha[] {
  return Array.from({ length: quantos }, (_, i) => ({
    id: `dest-${campanhaId.slice(-6)}-${n(de + i)}`,
    organization_id: ORG,
    campaign_id: campanhaId,
    contact_id: contato(de + i),
    status: "pending",
    ...extra,
  }));
}

const db = (banco: ReturnType<typeof postgrestComTeto>) => banco.cliente as never;

describe("já em campanha: todos os destinatários das campanhas vivas", () => {
  it("1.500 destinatários vivos contam todos, e os de campanha encerrada ou de outra empresa não", async () => {
    const viva = campanha(1);
    const encerrada = campanha(2);
    const banco = postgrestComTeto({
      campaigns: [
        { id: viva, organization_id: ORG, status: "running" },
        { id: encerrada, organization_id: ORG, status: "completed" },
      ],
      campaign_recipients: [
        ...destinatarios(viva, 1_500),
        ...destinatarios(encerrada, 50, 5_000),
        ...destinatarios(viva, 30, 9_000).map((l) => ({ ...l, organization_id: OUTRA_ORG })),
      ],
    });

    const ja = await contatosJaEmCampanha(db(banco), ORG);

    // A forma antiga devolvia 1000: o contato 1.001 em diante entrava em outra campanha.
    expect(ja.size).toBe(1_500);
    expect(ja.has(contato(1_499))).toBe(true);
    expect(ja.has(contato(5_000))).toBe(false);
    expect(ja.has(contato(9_000))).toBe(false);
  });

  it("a campanha que está sendo preparada não conta (`exceto`), mesmo com muitas vivas", async () => {
    // 150 rascunhos com 10 destinatários cada (mais de um lote de 100 campanhas)
    // e a campanha preparada com 1.200.
    const rascunhos = Array.from({ length: 150 }, (_, i) => campanha(100 + i));
    const preparada = campanha(1);
    const banco = postgrestComTeto({
      campaigns: [
        { id: preparada, organization_id: ORG, status: "preparing" },
        ...rascunhos.map((id) => ({ id, organization_id: ORG, status: "draft" })),
      ],
      campaign_recipients: [
        ...destinatarios(preparada, 1_200, 50_000),
        ...rascunhos.flatMap((id, i) => destinatarios(id, 10, i * 10)),
      ],
    });

    const ja = await contatosJaEmCampanha(db(banco), ORG, preparada);

    expect(ja.size).toBe(1_500);
    expect(ja.has(contato(50_000))).toBe(false);
    // 150 campanhas viram 2 lotes de 100 no `in (...)`, cada um lido até o fim.
    expect(banco.pedidos.filter((p) => p.tabela === "campaign_recipients").length).toBeGreaterThanOrEqual(2);
  });

  it("erro na 2ª página dos destinatários: lança, e a preparação não segue", async () => {
    const viva = campanha(1);
    let pedidosDosDestinatarios = 0;
    const banco = postgrestComTeto(
      {
        campaigns: [{ id: viva, organization_id: ORG, status: "running" }],
        campaign_recipients: destinatarios(viva, 1_500),
      },
      {
        falhaEm: (_pedido, tabela) =>
          tabela === "campaign_recipients" && ++pedidosDosDestinatarios === 2 ? "statement timeout" : null,
      },
    );

    await expect(contatosJaEmCampanha(db(banco), ORG)).rejects.toThrow(/comprometidos — statement timeout/);
  });

  it("leitura cortada (o teto de páginas acaba antes do fim): lança", async () => {
    // Servidor que devolve 1 linha por pedido: as 50 páginas das campanhas vivas
    // não alcançam as 51.
    const banco = postgrestComTeto(
      {
        campaigns: Array.from({ length: 51 }, (_, i) => ({ id: campanha(i), organization_id: ORG, status: "draft" })),
        campaign_recipients: [],
      },
      { maxRows: 1 },
    );

    await expect(contatosJaEmCampanha(db(banco), ORG)).rejects.toThrow(/campanhas vivas — leitura cortada/);
  });
});

describe("quem prende: a campanha em que o contato entrou primeiro, mesmo em lotes diferentes", () => {
  // FORK MIA (MIA-892, revisão do #342): os destinatários vêm em lotes de 100
  // campanhas, na ordem do `id` da campanha, e não do `created_at`. Quem
  // escolhia "a primeira linha que chegou" nomeava a campanha do primeiro lote,
  // não a mais antiga do contato: a legenda mandava concluir a campanha errada.
  //
  // 150 campanhas vivas (dois lotes). Ana Exemplo entrou ANTES na do 2º lote;
  // o segundo contato, antes na do 1º. Os dois sentidos pegam tanto "a primeira
  // que chegou" quanto "a última que chegou".
  const doPrimeiroLote = campanha(10);
  const doSegundoLote = campanha(120);
  const anaExemplo = contato(1);
  const outroContato = contato(2);

  function banco() {
    return postgrestComTeto({
      campaigns: Array.from({ length: 150 }, (_, i) => ({
        id: campanha(i),
        organization_id: ORG,
        name: `Academia Alfa · rascunho ${i}`,
        status: "draft",
      })).map((c) =>
        c.id === doPrimeiroLote
          ? { ...c, name: "Academia Alfa · Renovação de novembro", status: "running" }
          : c.id === doSegundoLote
            ? { ...c, name: "Academia Alfa · Aula experimental", status: "paused" }
            : c,
      ),
      campaign_recipients: [
        { id: "dest-a", organization_id: ORG, campaign_id: doPrimeiroLote, contact_id: anaExemplo, created_at: "2026-11-25T10:00:00.000Z" },
        { id: "dest-b", organization_id: ORG, campaign_id: doSegundoLote, contact_id: anaExemplo, created_at: "2026-11-10T10:00:00.000Z" },
        { id: "dest-c", organization_id: ORG, campaign_id: doPrimeiroLote, contact_id: outroContato, created_at: "2026-11-05T10:00:00.000Z" },
        { id: "dest-d", organization_id: ORG, campaign_id: doSegundoLote, contact_id: outroContato, created_at: "2026-11-20T10:00:00.000Z" },
      ],
    });
  }

  it("o contato preso por duas campanhas vivas é preso pela de created_at mais antigo, e a legenda nomeia essa", async () => {
    const b = banco();
    const presos = await campanhasQuePrendem(db(b), ORG);

    // As duas campanhas caíram mesmo em lotes diferentes do `in (...)`.
    const lotes = b.pedidos.filter((p) => p.tabela === "campaign_recipients");
    expect(lotes.length).toBeGreaterThanOrEqual(2);

    expect(presos.get(anaExemplo)).toEqual({
      id: doSegundoLote,
      nome: "Academia Alfa · Aula experimental",
      status: "paused",
    });
    expect(presos.get(outroContato)?.id).toBe(doPrimeiroLote);

    const legenda = legendaDaCampanhaQuePrende(presos.get(anaExemplo)!);
    expect(legenda).toContain("“Academia Alfa · Aula experimental”");
    expect(legenda).not.toContain("Renovação de novembro");
  });

  it("a página da tela (`contactIds`) nomeia a MESMA campanha da organização inteira", async () => {
    const presos = await campanhasQuePrendem(db(banco()), ORG, { contactIds: [anaExemplo] });

    expect(presos.size).toBe(1);
    expect(presos.get(anaExemplo)?.id).toBe(doSegundoLote);
  });
});

describe("recusa do marketing na plataforma (131050): todas", () => {
  function recusas(quantas: number): Linha[] {
    return Array.from({ length: quantas }, (_, i) => ({
      id: `falha-${n(i)}`,
      organization_id: ORG,
      campaign_id: campanha(1),
      contact_id: contato(i),
      status: "failed",
      // Os dois formatos do rastro: o código no `last_error_code` (oficial
      // direto) ou no começo do detalhe (parceiro).
      last_error_code: i % 2 === 0 ? "131050" : "parceiro_recusou",
      last_error_detail: i % 2 === 0 ? null : "131050 — o usuário desligou o marketing",
    }));
  }

  it("1.300 recusas, nos dois formatos: todas saem da lista, e as outras falhas não", async () => {
    const banco = postgrestComTeto({
      campaign_recipients: [
        ...recusas(1_300),
        { id: "falha-x1", organization_id: ORG, contact_id: contato(8_000), status: "failed", last_error_code: "131026", last_error_detail: null },
        { id: "falha-x2", organization_id: OUTRA_ORG, contact_id: contato(8_001), status: "failed", last_error_code: "131050", last_error_detail: null },
      ],
    });

    const recusaram = await contatosQueRecusaramMarketingNaPlataforma(db(banco), ORG);

    // A forma antiga (`.limit(10_000)`) devolvia 1000: a recusa 1.001 voltava a receber.
    expect(recusaram.size).toBe(1_300);
    expect(recusaram.has(contato(1_299))).toBe(true);
    expect(recusaram.has(contato(8_000))).toBe(false);
    expect(recusaram.has(contato(8_001))).toBe(false);
  });

  it("erro na 2ª página: lança", async () => {
    const banco = postgrestComTeto(
      { campaign_recipients: recusas(1_300) },
      { falhaEm: (pedido) => (pedido === 2 ? "statement timeout" : null) },
    );

    await expect(contatosQueRecusaramMarketingNaPlataforma(db(banco), ORG)).rejects.toThrow(/statement timeout/);
  });

  it("leitura cortada: lança", async () => {
    const banco = postgrestComTeto({ campaign_recipients: recusas(1_001) }, { maxRows: 1 });

    await expect(contatosQueRecusaramMarketingNaPlataforma(db(banco), ORG)).rejects.toThrow(/leitura cortada/);
  });
});

describe("a lista de exclusão da operação: toda", () => {
  const exclusoes = (quantas: number): Linha[] =>
    Array.from({ length: quantas }, (_, i) => ({
      id: `exclusao-${n(i)}`,
      organization_id: ORG,
      recipient_address_hash: `hash-${n(i)}`,
    }));

  it("1.200 números excluídos: todos", async () => {
    const banco = postgrestComTeto({
      campaign_suppressions: [...exclusoes(1_200), { id: "outra", organization_id: OUTRA_ORG, recipient_address_hash: "hash-outra" }],
    });

    const hashes = await hashesExcluidos(db(banco), ORG);

    expect(hashes.size).toBe(1_200);
    expect(hashes.has("hash-001199")).toBe(true);
    expect(hashes.has("hash-outra")).toBe(false);
  });

  it("erro na 2ª página ou leitura cortada: lança", async () => {
    const comErro = postgrestComTeto(
      { campaign_suppressions: exclusoes(1_200) },
      { falhaEm: (pedido) => (pedido === 2 ? "statement timeout" : null) },
    );
    await expect(hashesExcluidos(db(comErro), ORG)).rejects.toThrow(/statement timeout/);

    const cortada = postgrestComTeto({ campaign_suppressions: exclusoes(1_001) }, { maxRows: 1 });
    await expect(hashesExcluidos(db(cortada), ORG)).rejects.toThrow(/leitura cortada/);
  });
});

describe("e-mail: cliente nos últimos 24 meses, com todos os negócios e pedidos", () => {
  // 100 pessoas (Ana Exemplo 0..99), 12 compras cada: 1.200 linhas num lote só.
  const pessoas = Array.from({ length: 100 }, (_, i) => contato(i));
  const ganhos = (porPessoa: number): Linha[] =>
    pessoas.flatMap((c, p) =>
      Array.from({ length: porPessoa }, (_, i) => ({
        id: `negocio-${n(p, 4)}-${n(i, 2)}`,
        organization_id: ORG,
        contact_id: c,
        status: "won",
        closed_at: "2026-06-01T00:00:00.000Z",
      })),
    );
  const pedidos = (porPessoa: number): Linha[] =>
    pessoas.flatMap((c, p) =>
      Array.from({ length: porPessoa }, (_, i) => ({
        id: `pedido-${n(p, 4)}-${n(i, 2)}`,
        organization_id: ORG,
        contact_id: c,
        status: "paid",
        ordered_at: "2026-06-01T00:00:00.000Z",
      })),
    );

  it("100 pessoas com 12 negócios ganhos cada: as 100 são clientes", async () => {
    const banco = postgrestComTeto({ crm_leads: ganhos(12), orders: [] });

    const clientes = await clientesRecentes(db(banco), ORG, pessoas, AGORA);

    // A forma antiga lia 1000 das 1.200 linhas: as últimas 16 pessoas saíam como "não é cliente".
    expect(clientes.size).toBe(100);
  });

  it("100 pessoas com 12 pedidos pagos cada: as 100 são clientes", async () => {
    const banco = postgrestComTeto({ crm_leads: [], orders: pedidos(12) });

    const clientes = await clientesRecentes(db(banco), ORG, pessoas, AGORA);

    expect(clientes.size).toBe(100);
  });

  it("erro na 2ª página ou leitura cortada: lança", async () => {
    const comErro = postgrestComTeto(
      { crm_leads: ganhos(12), orders: [] },
      { falhaEm: (pedido) => (pedido === 2 ? "statement timeout" : null) },
    );
    await expect(clientesRecentes(db(comErro), ORG, pessoas, AGORA)).rejects.toThrow(/statement timeout/);

    // 1 linha por pedido: as 20 páginas do lote não alcançam as 1.200 linhas.
    const cortada = postgrestComTeto({ crm_leads: ganhos(12), orders: [] }, { maxRows: 1 });
    await expect(clientesRecentes(db(cortada), ORG, pessoas, AGORA)).rejects.toThrow(/leitura cortada/);
  });
});

describe("e-mail: o público pela campanha anterior", () => {
  const anterior = "e0000000-0000-4000-8000-000000000001";
  const recorte = { ...RECORTE_VAZIO, campanha_anterior: { campanha_id: anterior, comportamento: "recebeu" as const } };

  function tabelas(quantos: number): Record<string, Linha[]> {
    return {
      mia_email_destinatarios: Array.from({ length: quantos }, (_, i) => ({
        id: `emaildest-${n(i)}`,
        organization_id: ORG,
        campanha_id: anterior,
        contact_id: contato(i),
        status: "entregue",
        primeira_abertura_em: null,
        primeiro_clique_em: null,
        medir_abertura: false,
      })),
      contacts: Array.from({ length: quantos }, (_, i) => ({
        id: contato(i),
        organization_id: ORG,
        kind: "person",
        is_merged_into: null,
        name: `Ana Exemplo ${i}`,
        display_name: null,
        email: `ana.exemplo.${i}@exemplo.com.br`,
        is_blocked: false,
        is_personal: false,
        is_anonymized: false,
        consent: null,
        empresa_id: null,
        carteira_user_id: null,
      })),
      campaign_suppressions: [],
    };
  }

  it("1.500 que receberam a anterior: os 1.500 entram no público", async () => {
    const banco = postgrestComTeto(tabelas(1_500));

    const publico = await montarPublico(
      db(banco),
      { organizationId: ORG, recorte, base: "consent", agora: AGORA },
      { semDns: true },
    );

    expect(publico.linhas).toHaveLength(1_500);
    expect(publico.truncado).toBe(false);
  });

  it("a guarda de páginas acaba sem a página vazia: lança, em vez de montar o público pela metade", async () => {
    // 1 linha por pedido: as 200 páginas da guarda leem 200 dos 201.
    const banco = postgrestComTeto(tabelas(201), { maxRows: 1 });

    await expect(
      montarPublico(db(banco), { organizationId: ORG, recorte, base: "consent", agora: AGORA }, { semDns: true }),
    ).rejects.toThrow(/campanha anterior: leitura cortada/);
  });
});

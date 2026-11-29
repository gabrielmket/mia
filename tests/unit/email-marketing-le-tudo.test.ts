/**
 * FORK MIA (MIA-416) — O E-MAIL MARKETING LÊ TUDO, e a campanha não sai com a
 * supressão pela metade.
 *
 * O PostgREST devolve no máximo 1000 linhas por pedido (`max_rows`) e não
 * avisa. No e-mail marketing isso chegava à pessoa do outro lado e à conta:
 *
 *   · a lista de supressão (`lerSupressoesDeEmail`) paginava por keyset, mas a
 *     guarda de 500 páginas acabava CALADA: quem ficava depois dela (descadastro,
 *     bounce, reclamação) voltava a receber;
 *   · o motor lia a supressão DEPOIS de reservar o lote: cortada ou com erro, o
 *     lote ficava "enviando" e virava falha, rodada após rodada;
 *   · os cliques de cada link pediam `.limit(50_000)` e recebiam 1000;
 *   · o cobrado da campanha paginava sem `order` e engolia o erro da página;
 *   · "quem clicou" pedia `.limit(5000)` e recebia 1000, e os cliques de um lote
 *     de 150 pessoas passavam de 1000 linhas: quem ficava depois saía sem link;
 *   · "negócio para quem clicou" lia os negócios abertos num lote de 150
 *     contatos, VÁRIOS por contato: quem ficava depois do corte ganhava negócio
 *     em dobro.
 *
 * Tudo contra o dublê que corta em `max_rows` (`tests/helpers/postgrest-com-teto.ts`)
 * e só com dado fictício (Academia Alfa, Ana Exemplo).
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/demonstracao/trava", () => ({ travaDaDemonstracao: async () => ({ travado: false }) }));
vi.mock("@/lib/planos-mia/modulos", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  moduloSaiuPeloPlano: async () => false,
}));
vi.mock("@/lib/email/ses", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  configuracaoDaAmazon: () => ({ configurado: true, falta: [] }),
}));
vi.mock("@/lib/carteira/ler-saldo", () => ({ lerSaldoDaCarteira: async () => ({ saldo_cents: 0 }) }));
vi.mock("@/lib/email-marketing/envio", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  contextoDeEnvio: async () => ({
    empresa: { id: ORG, fuso: "America/Sao_Paulo" },
    config: { ritmoPorHora: 100, janelaInicio: 8, janelaFim: 20, soDiasUteis: false },
    dominio: { verificado: true, degrau: 0, ultimoDiaDeEnvio: null },
    remetentes: [],
    nomesDaEquipe: new Map(),
  }),
}));
vi.mock("@/lib/email-marketing/campanhas", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  lerCampanha: async () => ({
    id: CAMPANHA,
    organization_id: ORG,
    status: "enviando",
    preco_cents: 0,
    ritmo_por_hora: 100,
    so_dias_uteis: false,
    agendada_para: null,
    base_legal: "consent",
    assunto: "Novidades da Academia Alfa",
    pre_cabecalho: "",
    blocos: [],
    reservas: {},
  }),
}));

import { lerSupressoesDeEmail } from "@/lib/email-marketing/banco";
import { rodarUmaCampanha } from "@/lib/email-marketing/motor";
import { negociosParaQuemClicou, quemClicou, resultadosDaCampanha } from "@/lib/email-marketing/resultados";
import { postgrestComTeto, type Linha } from "@/tests/helpers/postgrest-com-teto";

/** A Academia Alfa, empresa fictícia. */
const ORG = "a1a1a1a1-0000-4000-8000-000000000001";
const OUTRA_ORG = "b2b2b2b2-0000-4000-8000-000000000002";
const CAMPANHA = "ca000000-0000-4000-8000-000000000001";
const LINK = "1c000000-0000-4000-8000-000000000001";
const FUNIL = "f0000000-0000-4000-8000-000000000001";
const ETAPA = "e7000000-0000-4000-8000-000000000001";
const AUTOR = "a0000000-0000-4000-8000-000000000001";

const n = (i: number, largura = 6) => String(i).padStart(largura, "0");
const contato = (i: number) => `c0000000-0000-4000-8000-${n(i, 12)}`;
const destinatario = (i: number) => `d0000000-0000-4000-8000-${n(i, 12)}`;

const db = (banco: ReturnType<typeof postgrestComTeto>) => banco.cliente as never;

function supressoes(quantas: number, extra: Linha = {}, de = 0): Linha[] {
  return Array.from({ length: quantas }, (_, i) => ({
    id: `5u000000-0000-4000-8000-${n(de + i, 12)}`,
    organization_id: ORG,
    tipo_de_endereco: "email",
    recipient_address_hash: `hash-ana-exemplo-${n(de + i)}`,
    motivo: "descadastro",
    ...extra,
  }));
}

/** `quantos` destinatários que clicaram na campanha. */
function quemClicouNaCampanha(quantos: number, extra: Linha = {}): Linha[] {
  return Array.from({ length: quantos }, (_, i) => ({
    id: destinatario(i),
    organization_id: ORG,
    campanha_id: CAMPANHA,
    contact_id: contato(i),
    email: `ana.exemplo.${i}@exemplo.com.br`,
    status: "entregue",
    primeiro_clique_em: "2026-11-27T10:00:00.000Z",
    cobrado: false,
    ...extra,
  }));
}

function contatos(quantos: number): Linha[] {
  return Array.from({ length: quantos }, (_, i) => ({
    id: contato(i),
    organization_id: ORG,
    name: `Ana Exemplo ${i}`,
    display_name: null,
    carteira_user_id: null,
  }));
}

describe("a lista de supressão do e-mail: toda, ou a campanha não sai", () => {
  it("1.500 supressões: todas, e as de WhatsApp e de outra empresa não", async () => {
    const banco = postgrestComTeto({
      campaign_suppressions: [
        ...supressoes(1_500),
        ...supressoes(20, { tipo_de_endereco: "phone" }, 5_000),
        ...supressoes(20, { organization_id: OUTRA_ORG }, 6_000),
      ],
    });

    const mapa = await lerSupressoesDeEmail(db(banco), ORG);

    expect(mapa.size).toBe(1_500);
    expect(mapa.get("hash-ana-exemplo-001499")).toBe("descadastro");
    expect(mapa.has("hash-ana-exemplo-005000")).toBe(false);
    expect(mapa.has("hash-ana-exemplo-006000")).toBe(false);
  });

  it("a guarda de páginas acaba sem a página vazia: LANÇA, em vez de devolver a lista pela metade", async () => {
    // 1 linha por pedido: as 500 páginas da guarda leem 500 das 501. A forma
    // antiga devolvia as 500 calada, e a 501ª pessoa voltava a receber.
    const banco = postgrestComTeto({ campaign_suppressions: supressoes(501) }, { maxRows: 1 });

    await expect(lerSupressoesDeEmail(db(banco), ORG)).rejects.toThrow(/lista de supressão: leitura cortada/);
  });

  it("erro na 2ª página: lança", async () => {
    let pedidos = 0;
    const banco = postgrestComTeto(
      { campaign_suppressions: supressoes(1_500) },
      { falhaEm: (_p, tabela) => (tabela === "campaign_suppressions" && ++pedidos === 2 ? "statement timeout" : null) },
    );

    await expect(lerSupressoesDeEmail(db(banco), ORG)).rejects.toThrow(/lista de supressão: statement timeout/);
  });

  it("o motor: supressão cortada, a rodada lança ANTES de reservar o lote (ninguém vira falha)", async () => {
    const reservas: unknown[] = [];
    const banco = postgrestComTeto(
      {
        campaign_suppressions: supressoes(501),
        mia_email_destinatarios: quemClicouNaCampanha(3, { status: "pendente", primeiro_clique_em: null }),
      },
      {
        maxRows: 1,
        rpc: (nome, args) => {
          reservas.push({ nome, args });
          return { data: [], error: null };
        },
      },
    );

    await expect(
      rodarUmaCampanha(db(banco), CAMPANHA, ORG, {
        agora: () => new Date("2026-11-26T15:00:00.000Z"),
        cotaDaConta: 50_000,
        porSegundo: 10,
        fimDoPrazo: Date.now() + 60_000,
      }),
    ).rejects.toThrow(/lista de supressão: leitura cortada/);
    // A forma antiga reservava o lote (`fn_mia_email_reivindicar`) e só depois
    // lia a supressão: o lote ficava "enviando" e virava falha.
    expect(reservas).toEqual([]);
  });
});

describe("os resultados da campanha: todos os cliques e todo o cobrado", () => {
  function tabelas(): Record<string, Linha[]> {
    return {
      mia_email_destinatarios: quemClicouNaCampanha(1_500, { cobrado: true, cobrado_cents: 2 }),
      mia_email_links: [{ id: LINK, organization_id: ORG, campanha_id: CAMPANHA, ordem: 0, url: "https://exemplo.com.br/aula", rotulo: "Agendar aula" }],
      // 1.200 pessoas clicaram; 300 delas duas vezes: 1.500 cliques.
      mia_email_cliques: Array.from({ length: 1_500 }, (_, i) => ({
        id: `c1000000-0000-4000-8000-${n(i, 12)}`,
        organization_id: ORG,
        link_id: LINK,
        destinatario_id: destinatario(i % 1_200),
        robo: false,
        clicado_em: "2026-11-27T10:00:00.000Z",
      })),
    };
  }

  it("1.500 cliques de 1.200 pessoas num link, e 1.500 e-mails cobrados", async () => {
    const r = await resultadosDaCampanha(db(postgrestComTeto(tabelas())), ORG, CAMPANHA);

    // A forma antiga (`.limit(50_000)`) devolvia 1000 cliques.
    expect(r.links).toEqual([expect.objectContaining({ id: LINK, pessoas: 1_200, cliques: 1_500 })]);
    expect(r.cliquesTotais).toBe(1_500);
    expect(r.cobradoCents).toBe(3_000);
  });

  it("erro na 2ª página do cobrado: lança, em vez de mostrar o cobrado pela metade", async () => {
    let pedidos = 0;
    const banco = postgrestComTeto(tabelas(), {
      falhaEm: (_p, tabela) =>
        // Os 12 primeiros pedidos aos destinatários são as contagens (`head`).
        tabela === "mia_email_destinatarios" && ++pedidos === 14 ? "statement timeout" : null,
    });

    await expect(resultadosDaCampanha(db(banco), ORG, CAMPANHA)).rejects.toThrow(/cobrado da campanha: statement timeout/);
  });

  it("erro na 2ª página dos cliques: lança", async () => {
    let pedidos = 0;
    const banco = postgrestComTeto(tabelas(), {
      falhaEm: (_p, tabela) => (tabela === "mia_email_cliques" && ++pedidos === 2 ? "statement timeout" : null),
    });

    await expect(resultadosDaCampanha(db(banco), ORG, CAMPANHA)).rejects.toThrow(/cliques do link: statement timeout/);
  });
});

describe("quem clicou: todos, até o limite, com o primeiro link de cada um", () => {
  it("1.300 pessoas clicaram: as 1.300", async () => {
    const banco = postgrestComTeto({
      mia_email_destinatarios: quemClicouNaCampanha(1_300),
      contacts: contatos(1_300),
      mia_email_cliques: [],
    });

    const pessoas = await quemClicou(db(banco), ORG, CAMPANHA);

    // A forma antiga (`.limit(5000)`) devolvia 1000.
    expect(pessoas).toHaveLength(1_300);
    expect(pessoas.at(-1)).toMatchObject({ contactId: contato(1_299), nome: "Ana Exemplo 1299" });
  });

  it("o limite é o teto de propósito: 200 dos 1.300", async () => {
    const banco = postgrestComTeto({
      mia_email_destinatarios: quemClicouNaCampanha(1_300),
      contacts: contatos(1_300),
      mia_email_cliques: [],
    });

    expect(await quemClicou(db(banco), ORG, CAMPANHA, 200)).toHaveLength(200);
  });

  it("150 pessoas com 12 cliques cada: todas com o primeiro link", async () => {
    // 1.800 cliques num lote de 150 pessoas: a forma antiga cortava em 1000, e
    // quem clicou por último saía sem link.
    const links = ["1c000000-0000-4000-8000-00000000000a", "1c000000-0000-4000-8000-00000000000b"];
    const banco = postgrestComTeto({
      mia_email_destinatarios: quemClicouNaCampanha(150),
      contacts: contatos(150),
      mia_email_cliques: Array.from({ length: 150 * 12 }, (_, k) => {
        const pessoa = Math.floor(k / 12);
        const vez = k % 12;
        return {
          id: `c1000000-0000-4000-8000-${n(k, 12)}`,
          organization_id: ORG,
          destinatario_id: destinatario(pessoa),
          link_id: vez === 0 ? links[0] : links[1],
          robo: false,
          clicado_em: new Date(Date.parse("2026-11-27T10:00:00.000Z") + pessoa * 60_000 + vez * 1_000).toISOString(),
        };
      }),
    });

    const pessoas = await quemClicou(db(banco), ORG, CAMPANHA);

    expect(pessoas).toHaveLength(150);
    expect(pessoas.every((p) => p.link === links[0])).toBe(true);
  });

  it("erro na 2ª página de quem clicou: lança", async () => {
    let pedidos = 0;
    const banco = postgrestComTeto(
      { mia_email_destinatarios: quemClicouNaCampanha(1_300), contacts: contatos(1_300), mia_email_cliques: [] },
      { falhaEm: (_p, tabela) => (tabela === "mia_email_destinatarios" && ++pedidos === 2 ? "statement timeout" : null) },
    );

    await expect(quemClicou(db(banco), ORG, CAMPANHA)).rejects.toThrow(/quem clicou: statement timeout/);
  });
});

describe("negócio para quem clicou: quem já tem negócio aberto no funil fica de fora", () => {
  it("150 pessoas com 8 negócios abertos cada e 10 sem: só as 10 ganham negócio", async () => {
    const banco = postgrestComTeto({
      crm_stages: [{ id: ETAPA, organization_id: ORG, pipeline_id: FUNIL }],
      mia_email_destinatarios: quemClicouNaCampanha(160),
      contacts: contatos(160),
      mia_email_cliques: [],
      // 1.200 negócios abertos num lote de 150 contatos: a forma antiga cortava
      // em 1000, e os últimos 25 contatos ganhavam um negócio em dobro.
      crm_leads: Array.from({ length: 150 * 8 }, (_, k) => ({
        id: `1ead0000-0000-4000-8000-${n(k, 12)}`,
        organization_id: ORG,
        pipeline_id: FUNIL,
        status: "open",
        contact_id: contato(Math.floor(k / 8)),
      })),
    });

    const r = await negociosParaQuemClicou(db(banco), {
      organizationId: ORG,
      campanhaId: CAMPANHA,
      campanhaNome: "Novidades da Academia Alfa",
      pipelineId: FUNIL,
      stageId: ETAPA,
      autorId: AUTOR,
    });

    expect(r).toMatchObject({ criados: 10, pulados: 150 });
  });
});

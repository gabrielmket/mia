/**
 * IMPORTAR NEGÓCIOS: a leitura do LOTE responde igual à busca item a item (MIA-505).
 *
 * `plataforma_importar_negocios` passou a ler de uma vez o que o lote já tem na
 * base (os contatos pelos telefones, pelos números extras e pelos e-mails, e os
 * negócios pelos ids de origem) em vez de buscar o contato e o negócio de cada
 * item, e a ler a moeda do cliente uma vez por chamada em vez de uma por negócio
 * criado. A promessa é que NADA muda para quem chama: a mesma resposta, item
 * por item e na mesma ordem, as mesmas gravações na mesma ordem e o mesmo banco
 * no fim.
 *
 * A régua é a própria busca item a item (`importarNegociosItemAItem`, o caminho
 * de antes). Cada cenário abaixo roda nos DOIS caminhos, cada um num banco novo
 * com a mesma semente, e o teste compara a resposta de cada chamada, as
 * gravações, a auditoria, as funções chamadas e as tabelas no fim.
 *
 * Os cenários são os casos de `tests/unit/mcp-de-migracao-negocios.test.ts`
 * (caminho feliz, ganho, perdido, motivo de perda, reexecução, os dois modos,
 * etapa e dono que não mudam, o contato que chega depois, as recusas que
 * ensinam) e mais os que só a leitura do lote poderia errar: o negócio repetido
 * no mesmo lote, o contato achado pelo e-mail entre duas fichas, o número
 * extra de uma ficha, o anonimizado, a organização vizinha, a gravação que
 * falha no meio e a moeda do cliente.
 *
 * Tudo fictício: telefones +55 31 99000-0001 em diante, e-mails `@exemplo.com`
 * (os da equipe vêm do banco de teste), CNPJs que começam com 90000.
 */
import { describe, expect, it, vi } from "vitest";

import {
  AUTOR,
  ETAPA_GANHO,
  ORG,
  OUTRA_ORG,
  TOKEN,
  organizacaoDeTeste,
  type BancoDaMigracao,
  type Linha,
} from "../helpers/banco-da-migracao";

let banco: BancoDaMigracao;
const auditoria: unknown[] = [];

vi.mock("@/lib/audit", async (original) => ({
  ...(await original<typeof import("@/lib/audit")>()),
  audit: async (entrada: unknown) => {
    auditoria.push(entrada);
  },
}));
// O `createAdminClient()` de dentro do handler (dono, origem do atendimento)
// fala com o banco do caminho que está rodando.
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => banco.cliente }));

const { importarNegocios, importarNegociosItemAItem } = await import("@/lib/mcp-plataforma/importacao/negocios");

/** +55 31 99000-0001 em diante, na forma em que a ficha guarda. */
const tel = (n: number) => `+553199000${String(n).padStart(4, "0")}`;
/** O mesmo número como a planilha traz, com máscara. */
const telNaPlanilha = (n: number) => `(31) 99000-${String(n).padStart(4, "0")}`;
/** O mesmo número sem o nono dígito, como o WhatsApp antigo gravava. */
const telSemONove = (n: number) => `(31) 9000-${String(n).padStart(4, "0")}`;
const cnpj = (n: number) => `90000${String(n).padStart(5, "0")}0001`;

function contato(id: string, extra: Linha): Linha {
  return {
    id,
    organization_id: ORG,
    name: null,
    phone_number: null,
    email: null,
    email_normalized: null,
    is_anonymized: false,
    is_merged_into: null,
    is_personal: false,
    created_at: "2026-01-01T00:00:00.000Z",
    ...extra,
  };
}

function empresa(id: string, n: number, nome: string): Linha {
  return { id, organization_id: ORG, trade_name: nome, legal_name: null, normalized_cnpj: cnpj(n) };
}

const ANA = "00000000-0000-4000-8000-00000000f301";
const BRUNO = "00000000-0000-4000-8000-00000000f302";
const ACADEMIA = "00000000-0000-4000-8000-00000000f310";

const ABERTO = { id_de_origem: "n-1", titulo: "Plano mensal da Academia Alfa", funil: "Comercial", etapa: "Proposta enviada" };

interface Cenario {
  nome: string;
  semente?: Record<string, Linha[]>;
  /** Mexe no banco antes da primeira chamada (o mesmo nos dois caminhos). */
  preparar?: (banco: BancoDaMigracao) => void;
  chamadas: Array<{
    negocios: unknown[];
    origem?: string;
    quando_ja_existe?: string;
    antes?: (banco: BancoDaMigracao) => void;
  }>;
}

const CENARIOS: Cenario[] = [
  {
    nome: "o negócio completo: contato sem o nono dígito, empresa pelo CNPJ, dono em outra caixa, campos pelo nome, datas, canal e nota",
    semente: {
      contacts: [contato(ANA, { name: "Ana Souza", phone_number: tel(1) })],
      companies: [empresa(ACADEMIA, 1, "Academia Alfa LTDA")],
    },
    chamadas: [
      {
        negocios: [
          {
            ...ABERTO,
            valor: 12500.5,
            dono_email: "Vendedora@Exemplo.invalid",
            contato_telefone: telSemONove(1),
            empresa_cnpj: cnpj(1),
            etiquetas: ["quente"],
            campos: { "Prazo de entrega": "junho" },
            criado_em: "2026-03-14",
            previsao_de_fechamento: "30/11/2026",
            canal: "indicação",
            nota: "No sistema antigo: pediu três versões do plano.",
          },
        ],
      },
    ],
  },
  {
    nome: "ganho com as datas de origem, perdido com a etapa onde morreu, motivo desconhecido e motivo canônico",
    chamadas: [
      {
        negocios: [
          { id_de_origem: "n-2", titulo: "Plano anual", funil: "Comercial", situacao: "ganho", valor: "4.800,00", criado_em: "2026-02-01", fechado_em: "10/03/2026" },
          { id_de_origem: "n-3", titulo: "Plano trimestral", funil: "Comercial", etapa: "Proposta enviada", situacao: "perdido", motivo_de_perda: "foi para o concorrente", fechado_em: "2026-01-20" },
          { id_de_origem: "n-4", titulo: "Avaliação física", funil: "Comercial", situacao: "perdido", motivo_de_perda: "Sumiu depois da visita" },
          { id_de_origem: "n-5", titulo: "Pelo rótulo", funil: "Comercial", situacao: "perdido", motivo_de_perda: "Sem resposta do cliente" },
          { id_de_origem: "n-6", titulo: "Pela chave", funil: "Comercial", situacao: "perdido", motivo_de_perda: "other" },
          { id_de_origem: "n-7", titulo: "Ganho sem fechamento", funil: "Comercial", situacao: "ganho" },
          { id_de_origem: "n-8", titulo: "Aberto com fechamento", funil: "Comercial", etapa: "Novo", fechado_em: "2026-01-20" },
        ],
      },
    ],
  },
  {
    nome: "a segunda rodada da mesma lista não muda nada: contato pelo telefone e pelo e-mail, empresa e dono",
    semente: {
      contacts: [
        contato(ANA, { name: "Ana Souza", phone_number: tel(1) }),
        contato(BRUNO, { name: "Bruno Lima", email: "bruno.lima@exemplo.com", email_normalized: "bruno.lima@exemplo.com" }),
      ],
      companies: [empresa(ACADEMIA, 1, "Academia Alfa LTDA")],
    },
    chamadas: [
      {
        negocios: [
          { ...ABERTO, valor: 1500, contato_telefone: telNaPlanilha(1), empresa_cnpj: cnpj(1), dono_email: "vendedora@exemplo.invalid", nota: "Nota de histórico." },
          { id_de_origem: "n-2", titulo: "Plano anual", funil: "Comercial", situacao: "ganho", valor: 4800, contato_email: "BRUNO.LIMA@exemplo.com", fechado_em: "2026-03-10" },
        ],
      },
      {
        negocios: [
          { ...ABERTO, valor: 1500, contato_telefone: telNaPlanilha(1), empresa_cnpj: cnpj(1), dono_email: "vendedora@exemplo.invalid", nota: "Nota de histórico." },
          { id_de_origem: "n-2", titulo: "Plano anual", funil: "Comercial", situacao: "ganho", valor: 4800, contato_email: "BRUNO.LIMA@exemplo.com", fechado_em: "2026-03-10" },
        ],
      },
    ],
  },
  {
    nome: "o mesmo id_de_origem com outra origem é outro negócio; a origem é normalizada",
    chamadas: [
      { negocios: [ABERTO], origem: "CRM Antigo" },
      { negocios: [ABERTO], origem: "crm_antigo" },
      { negocios: [ABERTO], origem: "outro-crm" },
    ],
  },
  {
    nome: "'completar' só preenche o vazio, 'atualizar' substitui; etapa, situação e dono não são mexidos",
    chamadas: [
      { negocios: [{ ...ABERTO, valor: 1000 }] },
      { negocios: [{ ...ABERTO, titulo: "Plano mensal (revisado)", valor: 2000, descricao: "Começa em junho.", campos: { prazo: "julho" } }] },
      { quando_ja_existe: "atualizar", negocios: [{ ...ABERTO, titulo: "Plano mensal (revisado)", valor: 2000, campos: { prazo: "agosto" } }] },
      { quando_ja_existe: "atualizar", negocios: [{ ...ABERTO, situacao: "ganho", dono_email: "vendedora@exemplo.invalid" }] },
    ],
  },
  {
    nome: "o contato que faltava é ligado na segunda rodada, e o que já estava ligado não é trocado",
    chamadas: [
      { negocios: [{ ...ABERTO, contato_email: "ana.souza@exemplo.com", empresa_nome: "Academia Alfa" }] },
      {
        antes: (b) => {
          b.tabela("contacts").push(contato(ANA, { email: "ana.souza@exemplo.com", email_normalized: "ana.souza@exemplo.com" }));
          b.tabela("companies").push(empresa(ACADEMIA, 1, "Academia Alfa"));
        },
        negocios: [{ ...ABERTO, contato_email: "ANA.SOUZA@exemplo.com", empresa_nome: "Academia Alfa" }],
      },
      {
        antes: (b) => {
          b.tabela("contacts").push(contato(BRUNO, { phone_number: tel(2) }));
        },
        negocios: [{ ...ABERTO, contato_telefone: telNaPlanilha(2) }],
      },
    ],
  },
  {
    nome: "a recusa que ensina, no meio de um lote que segue",
    chamadas: [
      {
        negocios: [
          { ...ABERTO, id_de_origem: "a", funil: "Vendas B2B" },
          { ...ABERTO, id_de_origem: "b", etapa: "Em negociação" },
          { ...ABERTO, id_de_origem: "c", funil: "COMERCIAL", etapa: "proposta  enviada" },
          { ...ABERTO, id_de_origem: "d", etapa: "Ganho" },
          { ...ABERTO, id_de_origem: "e", etapa: "Ganho", situacao: "perdido" },
          { ...ABERTO, id_de_origem: "f", etapa: undefined },
          { id_de_origem: "g", titulo: "Sem funil" },
          { ...ABERTO, id_de_origem: undefined },
          { ...ABERTO, id_de_origem: "h", valor: "R$ 5.499,00 (promo)" },
          { ...ABERTO, id_de_origem: "i", dono_email: "fulano@exemplo.com" },
          { ...ABERTO, id_de_origem: "j", dono_email: "leitor@exemplo.invalid" },
          { ...ABERTO, id_de_origem: "k", campos: { prazo: "junho", cor_favorita: "azul" } },
          "negócio solto",
          { ...ABERTO, id_de_origem: "l", contato_telefone: "123", empresa_cnpj: "123" },
        ],
      },
    ],
  },
  {
    nome: "funil sem etapa de ganho: o negócio ganho é recusado, o aberto entra",
    preparar: (b) => {
      b.tabela("crm_stages").find((e) => e.id === ETAPA_GANHO)!.is_archived = true;
    },
    chamadas: [
      {
        negocios: [
          { id_de_origem: "n-9", titulo: "Plano anual", funil: "Comercial", situacao: "ganho" },
          { ...ABERTO, id_de_origem: "n-10" },
        ],
      },
    ],
  },
  {
    nome: "o mesmo negócio repetido no mesmo lote: criado no primeiro, reconhecido nos seguintes com o que mudou",
    semente: { contacts: [contato(ANA, { phone_number: tel(1) })] },
    chamadas: [
      {
        negocios: [
          ABERTO,
          { ...ABERTO, etiquetas: ["quente"] },
          { ...ABERTO, valor: 300, contato_telefone: telNaPlanilha(1) },
          { ...ABERTO, titulo: "Outro título" },
          ABERTO,
        ],
      },
      {
        quando_ja_existe: "atualizar",
        negocios: [
          { ...ABERTO, titulo: "Plano mensal (revisado)" },
          { ...ABERTO, titulo: "Plano mensal (de novo)", etiquetas: ["retorno"] },
          { ...ABERTO, id_de_origem: "n-2" },
          { ...ABERTO, id_de_origem: "n-2", valor: 99 },
        ],
      },
    ],
  },
  {
    nome: "o contato pelo e-mail é a ficha mais antiga; anonimizado não liga; a organização vizinha não conta; telefone que não acha cai no e-mail",
    semente: {
      contacts: [
        contato("00000000-0000-4000-8000-00000000f321", { email: "carla@exemplo.com", email_normalized: "carla@exemplo.com", created_at: "2026-03-01T00:00:00.000Z" }),
        contato("00000000-0000-4000-8000-00000000f322", { email: "Carla@Exemplo.com", email_normalized: "carla@exemplo.com", created_at: "2026-02-01T00:00:00.000Z" }),
        contato("00000000-0000-4000-8000-00000000f323", { phone_number: tel(3), is_anonymized: true }),
        contato("00000000-0000-4000-8000-00000000f324", { organization_id: OUTRA_ORG, phone_number: tel(4), email: "davi@exemplo.com", email_normalized: "davi@exemplo.com" }),
        contato("00000000-0000-4000-8000-00000000f325", { email: "eva@exemplo.com", email_normalized: "eva@exemplo.com" }),
        contato("00000000-0000-4000-8000-00000000f326", { phone_number: tel(6), email: "fabio@exemplo.com", email_normalized: "fabio@exemplo.com" }),
        contato("00000000-0000-4000-8000-00000000f327", { email: "fabio.outro@exemplo.com", email_normalized: "fabio.outro@exemplo.com" }),
      ],
    },
    chamadas: [
      {
        negocios: [
          { ...ABERTO, id_de_origem: "c-1", contato_email: "CARLA@exemplo.com" },
          { ...ABERTO, id_de_origem: "c-2", contato_telefone: telNaPlanilha(3) },
          { ...ABERTO, id_de_origem: "c-3", contato_telefone: telNaPlanilha(4), contato_email: "davi@exemplo.com" },
          { ...ABERTO, id_de_origem: "c-4", contato_telefone: telNaPlanilha(5), contato_email: "eva@exemplo.com" },
          { ...ABERTO, id_de_origem: "c-5", contato_telefone: "123", contato_email: "eva@exemplo.com" },
          // O telefone acha: o e-mail de outra ficha não é nem perguntado.
          { ...ABERTO, id_de_origem: "c-6", contato_telefone: telSemONove(6), contato_email: "fabio.outro@exemplo.com" },
        ],
      },
    ],
  },
  {
    nome: "o e-mail de duas fichas criadas no mesmo instante",
    semente: {
      contacts: [
        contato("00000000-0000-4000-8000-00000000f332", { email: "gil@exemplo.com", email_normalized: "gil@exemplo.com" }),
        contato("00000000-0000-4000-8000-00000000f331", { email: "gil@exemplo.com", email_normalized: "gil@exemplo.com" }),
      ],
    },
    chamadas: [{ negocios: [{ ...ABERTO, contato_email: "gil@exemplo.com" }] }],
  },
  {
    nome: "o número que é EXTRA de uma ficha viva liga o negócio a ela; o extra de uma ficha fundida não",
    semente: {
      contacts: [
        contato("00000000-0000-4000-8000-00000000f340", { name: "Bia", phone_number: tel(7) }),
        contato("00000000-0000-4000-8000-00000000f341", { name: "Fundida", phone_number: tel(9), is_merged_into: "00000000-0000-4000-8000-00000000f340" }),
      ],
      contact_phones: [
        { id: "00000000-0000-4000-8000-00000000f342", organization_id: ORG, contact_id: "00000000-0000-4000-8000-00000000f340", phone_number: tel(8) },
        { id: "00000000-0000-4000-8000-00000000f343", organization_id: ORG, contact_id: "00000000-0000-4000-8000-00000000f341", phone_number: tel(10) },
      ],
    },
    chamadas: [
      {
        negocios: [
          { ...ABERTO, id_de_origem: "x-1", contato_telefone: telSemONove(8) },
          { ...ABERTO, id_de_origem: "x-2", contato_telefone: telNaPlanilha(10) },
          { ...ABERTO, id_de_origem: "x-3", contato_telefone: telNaPlanilha(9) },
        ],
      },
    ],
  },
  {
    nome: "a gravação que falha no meio: o repetido seguinte pergunta ao banco e grava",
    chamadas: [
      {
        antes: (b) => b.falharNaProximaEscrita("crm_leads", { message: "falha simulada no negócio" }),
        negocios: [ABERTO, { ...ABERTO, etiquetas: ["retorno"] }, { ...ABERTO, id_de_origem: "n-2" }],
      },
      {
        quando_ja_existe: "atualizar",
        antes: (b) => b.falharNaProximaEscrita("crm_leads", { message: "falha simulada na atualização" }),
        negocios: [{ ...ABERTO, titulo: "Plano mensal (revisado)" }, { ...ABERTO, titulo: "Plano mensal (revisado)" }],
      },
    ],
  },
  {
    nome: "a moeda: a do cliente quando o negócio não traz, a do negócio quando traz",
    preparar: (b) => {
      b.tabela("organizations").find((o) => o.id === ORG)!.currency = "USD";
    },
    chamadas: [
      {
        negocios: [
          { ...ABERTO, id_de_origem: "m-1", valor: 10 },
          { ...ABERTO, id_de_origem: "m-2", valor: 20, moeda: "eur" },
          { ...ABERTO, id_de_origem: "m-3", valor: 30, situacao: "ganho", etapa: undefined },
        ],
      },
    ],
  },
];

type Importar = typeof importarNegocios;

/**
 * O que um caminho produziu: a resposta de cada chamada, as gravações em
 * ordem, a auditoria, as funções do banco chamadas e as tabelas no fim. Ids
 * gerados e carimbos de agora diferem entre dois bancos; o resto não pode.
 */
async function rodar(cenario: Cenario, importar: Importar): Promise<string> {
  banco = organizacaoDeTeste(cenario.semente ?? {});
  auditoria.length = 0;
  cenario.preparar?.(banco);
  const ctx = { admin: banco.cliente as never, autorUserId: AUTOR, tokenId: TOKEN, requestId: "req-equivalencia" };
  const respostas: unknown[] = [];
  for (const chamada of cenario.chamadas) {
    chamada.antes?.(banco);
    respostas.push(
      await importar(ctx, {
        organization_id: ORG,
        origem: chamada.origem ?? "crm-antigo",
        negocios: chamada.negocios,
        ...(chamada.quando_ja_existe ? { quando_ja_existe: chamada.quando_ja_existe } : {}),
      }),
    );
  }
  const tabelas = Object.fromEntries(["crm_leads", "crm_lead_activities", "contacts"].map((t) => [t, banco.tabela(t)]));
  const escritas = banco.escritas.map((e) => ({ tabela: e.tabela, op: e.op, id: e.linha.id }));
  return normalizar(JSON.stringify({ respostas, escritas, auditoria, rpc: banco.chamadasRpc, tabelas }));
}

/** Troca cada uuid por um rótulo na ordem em que aparece, e cada carimbo de data e hora por um só. */
function normalizar(texto: string): string {
  const rotulos = new Map<string, string>();
  return texto
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, (uuid) => {
      if (!rotulos.has(uuid)) rotulos.set(uuid, `<id ${rotulos.size + 1}>`);
      return rotulos.get(uuid)!;
    })
    .replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z/g, "<agora>");
}

describe("importar negócios: a leitura do lote responde igual à busca item a item", () => {
  for (const cenario of CENARIOS) {
    it(cenario.nome, async () => {
      const itemAItem = await rodar(cenario, importarNegociosItemAItem);
      const peloLote = await rodar(cenario, importarNegocios);
      expect(peloLote).toEqual(itemAItem);
    });
  }

  it("o instrumento mede: um cenário trocado dá resposta diferente", async () => {
    // Sem este caso, `normalizar` que apagasse tudo deixaria todo cenário igual.
    const [a, b] = [CENARIOS[0]!, CENARIOS[8]!];
    expect(await rodar(a, importarNegocios)).not.toEqual(await rodar(b, importarNegocios));
  });

  it("os cenários exercitam o que importa: negócio repetido, contato pelo e-mail e pelo extra, segunda rodada", async () => {
    // Sem este caso, um cenário que só recusasse tudo passaria igual nos dois caminhos.
    const desfechos = async (indice: number) =>
      (JSON.parse(await rodar(CENARIOS[indice]!, importarNegocios)) as { respostas: Array<{ itens: Array<{ desfecho: string }> }> })
        .respostas.map((r) => r.itens.map((i) => i.desfecho));
    expect(await desfechos(8)).toEqual([
      ["criou", "atualizou", "atualizou", "ja_estava", "ja_estava"],
      ["atualizou", "atualizou", "criou", "atualizou"],
    ]);
    expect(await desfechos(2)).toEqual([["criou", "criou"], ["ja_estava", "ja_estava"]]);
    await rodar(CENARIOS[9]!, importarNegocios);
    expect(banco.tabela("crm_leads").map((l) => l.contact_id)).toEqual([
      "00000000-0000-4000-8000-00000000f322",
      null,
      null,
      "00000000-0000-4000-8000-00000000f325",
      "00000000-0000-4000-8000-00000000f325",
      "00000000-0000-4000-8000-00000000f326",
    ]);
    await rodar(CENARIOS[11]!, importarNegocios);
    expect(banco.tabela("crm_leads").map((l) => l.contact_id)).toEqual(["00000000-0000-4000-8000-00000000f340", null, null]);
  });
});

describe("importar negócios: o que a leitura do lote economiza", () => {
  /** Conta as idas ao banco: cada `from()` e cada `rpc()` é uma requisição ao PostgREST. */
  function contando(b: BancoDaMigracao) {
    const conta = { idas: 0 };
    const { from, rpc } = b.cliente;
    const cliente = {
      ...b.cliente,
      from: (tabela: string) => {
        conta.idas += 1;
        return from(tabela);
      },
      rpc: (nome: string, args?: Record<string, unknown>) => {
        conta.idas += 1;
        return rpc(nome, args);
      },
    };
    return { conta, ctx: { admin: cliente as never, autorUserId: AUTOR, tokenId: TOKEN, requestId: "req-idas" } };
  }

  const PESSOAS = Array.from({ length: 100 }, (_, i) => contato(`00000000-0000-4000-8000-0000000${String(10000 + i)}`, { phone_number: tel(i + 1) }));
  const LOTE = Array.from({ length: 100 }, (_, i) => ({ ...ABERTO, id_de_origem: `v-${i + 1}`, contato_telefone: telNaPlanilha(i + 1) }));

  it("negócio NOVO: três idas a menos por item (as duas buscas e a moeda), divididas entre os 100", async () => {
    banco = organizacaoDeTeste({ contacts: PESSOAS });
    const lote = contando(banco);
    const r = await importarNegocios(lote.ctx, { organization_id: ORG, origem: "crm-antigo", negocios: LOTE });
    expect(r).toMatchObject({ criou: 100, recusou: 0 });

    banco = organizacaoDeTeste({ contacts: PESSOAS });
    const itemAItem = contando(banco);
    await importarNegociosItemAItem(itemAItem.ctx, { organization_id: ORG, origem: "crm-antigo", negocios: LOTE });

    // Medido em 02/12/2026 neste banco em memória (que não conta a auditoria
    // nem o que o handler pede pelo `createAdminClient()`): 4,08 contra 7,03
    // idas por item. A medida no Postgres é a do invariante de volume.
    expect(lote.conta.idas / LOTE.length, `lote: ${lote.conta.idas} idas`).toBeLessThanOrEqual(4.1);
    expect(itemAItem.conta.idas / LOTE.length, `item a item: ${itemAItem.conta.idas} idas`).toBeGreaterThanOrEqual(7);
  });

  it("a segunda rodada: nenhuma ida por item, só as do lote", async () => {
    banco = organizacaoDeTeste({ contacts: PESSOAS });
    await importarNegocios(contando(banco).ctx, { organization_id: ORG, origem: "crm-antigo", negocios: LOTE });
    const segunda = contando(banco);
    const r = await importarNegocios(segunda.ctx, { organization_id: ORG, origem: "crm-antigo", negocios: LOTE });
    expect(r).toMatchObject({ criou: 0, ja_estava: 100 });
    // Medido em 02/12/2026: 7 idas para os 100 (organização, funis, etapas e as leituras do lote).
    expect(segunda.conta.idas, `segunda rodada: ${segunda.conta.idas} idas`).toBeLessThanOrEqual(7);
  });

  it("a leitura do lote que falha não derruba nada: a chamada segue item a item, com a mesma resposta", async () => {
    const cenario = CENARIOS[2]!;
    const itemAItem = await rodar(cenario, importarNegociosItemAItem);

    // Só as leituras do lote pedem o carimbo do contato e o id de origem do
    // negócio numa LEITURA; os números extras, neste cenário, só elas pedem.
    // Todas falham.
    let leiturasQueFalharam = 0;
    const comFalha = (semente: Record<string, Linha[]>) => {
      const b = organizacaoDeTeste(semente);
      const { from } = b.cliente;
      b.cliente.from = ((tabela: string) => {
        const consulta = from(tabela);
        let escrevendo = false;
        for (const op of ["insert", "update"] as const) {
          const original = consulta[op].bind(consulta) as (linha: Linha) => typeof consulta;
          (consulta as Record<string, unknown>)[op] = (linha: Linha) => {
            escrevendo = true;
            return original(linha);
          };
        }
        const selectOriginal = consulta.select.bind(consulta);
        consulta.select = ((colunas?: string, opcoes?: { count?: string; head?: boolean }) => {
          const doLote =
            !escrevendo &&
            ((tabela === "contacts" && Boolean(colunas?.includes("created_at"))) ||
              (tabela === "crm_leads" && Boolean(colunas?.includes("external_id"))) ||
              tabela === "contact_phones");
          if (!doLote) return selectOriginal(colunas, opcoes);
          leiturasQueFalharam += 1;
          return Object.assign(selectOriginal(colunas, opcoes), {
            then: (ok: (v: unknown) => unknown) => Promise.resolve({ data: null, error: { message: "falha simulada" } }).then(ok),
          });
        }) as typeof consulta.select;
        return consulta;
      }) as typeof b.cliente.from;
      return b;
    };

    banco = comFalha(cenario.semente ?? {});
    auditoria.length = 0;
    const ctx = { admin: banco.cliente as never, autorUserId: AUTOR, tokenId: TOKEN, requestId: "req-equivalencia" };
    const respostas: unknown[] = [];
    for (const chamada of cenario.chamadas) {
      respostas.push(await importarNegocios(ctx, { organization_id: ORG, origem: "crm-antigo", negocios: chamada.negocios }));
    }
    const tabelas = Object.fromEntries(["crm_leads", "crm_lead_activities", "contacts"].map((t) => [t, banco.tabela(t)]));
    const escritas = banco.escritas.map((e) => ({ tabela: e.tabela, op: e.op, id: e.linha.id }));
    const peloLoteComFalha = normalizar(JSON.stringify({ respostas, escritas, auditoria, rpc: banco.chamadasRpc, tabelas }));

    expect(leiturasQueFalharam).toBeGreaterThanOrEqual(6);
    expect(peloLoteComFalha).toEqual(itemAItem);
  });
});

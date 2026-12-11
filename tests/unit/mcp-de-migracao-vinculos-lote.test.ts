/**
 * VINCULAR PESSOAS A EMPRESAS: a leitura do LOTE responde igual à busca item a item (MIA-707).
 *
 * `plataforma_vincular_pessoas_a_empresas` passou a ler de uma vez o que o lote
 * precisa (os contatos pelo id, pelas grafias do telefone, pelos extras e pelo
 * e-mail; as empresas pelo id; os vínculos das pessoas) em vez de buscar o
 * contato, reler o mesmo contato e buscar o vínculo de cada item. A promessa é
 * que NADA muda para quem chama: a mesma resposta, item por item e na mesma
 * ordem, e o mesmo banco no fim.
 *
 * A régua é a própria busca item a item (`vincularPessoasAEmpresasItemAItem`,
 * o caminho de antes, que continua sendo o recuo quando a leitura do lote
 * falha). Cada cenário roda nos DOIS caminhos, cada um num banco novo com a
 * mesma semente, e o teste compara a resposta de cada chamada e as tabelas no
 * fim.
 *
 * O que só a leitura do lote poderia errar é a linha que envelhece no meio da
 * chamada: as portas da 9034 trocam a pessoa ao juntar números, espelham o
 * cartão em todas as fichas da pessoa e tiram o principal de quem era. Por
 * isso os cenários repetem contato, pessoa e empresa DEPOIS de uma escrita. E
 * por isso o banco de teste devolve CÓPIAS a cada leitura: o de
 * `banco-da-migracao` devolve a própria linha da tabela, e uma linha guardada
 * se atualizaria sozinha, escondendo o defeito que este teste existe para pegar.
 *
 * Telefones no DDD 10 (não existe no Brasil, mas tem a forma de um DDD) e
 * e-mails `@exemplo.invalid`. Nenhum dado é de pessoa real.
 */
import { describe, expect, it, vi } from "vitest";

import { AUTOR, ORG, OUTRA_ORG, TOKEN, organizacaoDeTeste, type BancoDaMigracao, type Linha } from "../helpers/banco-da-migracao";

vi.mock("@/lib/audit", async (original) => ({
  ...((await original()) as Record<string, unknown>),
  audit: async () => undefined,
}));

const { vincularPessoasAEmpresas, vincularPessoasAEmpresasItemAItem } = await import("@/lib/mcp-plataforma/importacao/vinculos");

const PADARIA = "00000000-0000-4000-8000-00000000e001";
const OFICINA = "00000000-0000-4000-8000-00000000e002";
const VIZINHA = "00000000-0000-4000-8000-00000000e003";
const MERCADO = "00000000-0000-4000-8000-00000000e004";

const ANA = "00000000-0000-4000-8000-00000000c001";
const ANA_2 = "00000000-0000-4000-8000-00000000c002";
const BRUNO = "00000000-0000-4000-8000-00000000c003";
const SEM_NOME = "00000000-0000-4000-8000-00000000c004";
const BIA = "00000000-0000-4000-8000-00000000c005";
const FUNDIDA = "00000000-0000-4000-8000-00000000c006";
const VIZINHO = "00000000-0000-4000-8000-00000000c007";
const CAIO_1 = "00000000-0000-4000-8000-00000000c008";
const CAIO_2 = "00000000-0000-4000-8000-00000000c009";
const DORA = "00000000-0000-4000-8000-00000000c00a";
const DUPLA_NOVA = "00000000-0000-4000-8000-00000000c00b";
const DUPLA_ANTIGA = "00000000-0000-4000-8000-00000000c00c";

const PESSOA_DO_CAIO = "00000000-0000-4000-8000-00000000f001";
const PESSOA_DO_BRUNO = "00000000-0000-4000-8000-00000000f002";
const PESSOA_DA_ANA = "00000000-0000-4000-8000-00000000f003";
const PESSOA_DA_DORA = "00000000-0000-4000-8000-00000000f004";

const empresa = (id: string, nome: string, cnpj: string | null, org = ORG): Linha => ({
  id,
  organization_id: org,
  trade_name: nome,
  legal_name: null,
  cnpj: null,
  normalized_cnpj: cnpj,
  extra: null,
});

function contato(id: string, telefone: string | null, email: string | null, extra: Linha = {}): Linha {
  return {
    id,
    organization_id: ORG,
    name: "Pessoa de Teste",
    phone_number: telefone,
    email,
    email_normalized: email,
    person_id: null,
    empresa_id: null,
    cargo: null,
    setor: null,
    papel_na_empresa: null,
    principal_na_empresa: false,
    is_anonymized: false,
    is_merged_into: null,
    created_at: "2026-01-01T00:00:00Z",
    ...extra,
  };
}

function vinculo(id: string, pessoa: string, empresaId: string, extra: Linha = {}): Linha {
  return {
    id,
    organization_id: ORG,
    company_id: empresaId,
    person_id: pessoa,
    job_title: null,
    department: null,
    papel: null,
    is_primary: false,
    ...extra,
  };
}

/** A base de todo cenário: as empresas e os contatos de que eles falam. Contato do cenário com o mesmo id troca o da base. */
function semente(extra: { contacts?: Linha[]; company_people?: Linha[] } = {}): Record<string, Linha[]> {
  const doCenario = extra.contacts ?? [];
  const daBase = [
    contato(ANA, "+5510991110001", "ana@exemplo.invalid"),
    // Gravada pelo WhatsApp sem o nono dígito.
    contato(ANA_2, "+551091110009", null),
    contato(BRUNO, null, "bruno@exemplo.invalid"),
    contato(SEM_NOME, "+5510991110077", null, { is_anonymized: true }),
    contato(BIA, "+5510997770007", null),
    contato(FUNDIDA, "+5510996660006", null, { is_merged_into: BIA }),
    contato(VIZINHO, "+5510993330003", "vizinho@exemplo.invalid", { organization_id: OUTRA_ORG }),
  ];
  return {
    companies: [
      empresa(PADARIA, "Padaria Modelo LTDA", "12345678000190"),
      empresa(OFICINA, "Oficina Exemplo ME", null),
      empresa(VIZINHA, "Empresa Vizinha", "99888777000166", OUTRA_ORG),
      empresa(MERCADO, "Mercado Exemplo", "11222333000144"),
    ],
    contacts: [...daBase.filter((c) => !doCenario.some((d) => d.id === c.id)), ...doCenario],
    contact_phones: [
      { id: "00000000-0000-4000-8000-00000000d001", organization_id: ORG, contact_id: BIA, phone_number: "+5510998880008" },
      { id: "00000000-0000-4000-8000-00000000d002", organization_id: ORG, contact_id: FUNDIDA, phone_number: "+5510995550005" },
    ],
    company_people: extra.company_people ?? [],
  };
}

/** Os dois números do Caio já são a mesma pessoa, ligada à Oficina, que é a do cartão. */
const CAIO = {
  contacts: [
    contato(CAIO_1, "+5510992220001", null, { person_id: PESSOA_DO_CAIO, empresa_id: OFICINA, cargo: "Sócio" }),
    contato(CAIO_2, "+5510992220002", "caio@exemplo.invalid", { person_id: PESSOA_DO_CAIO, empresa_id: OFICINA, cargo: "Sócio" }),
  ],
  company_people: [vinculo("00000000-0000-4000-8000-00000000b001", PESSOA_DO_CAIO, OFICINA, { job_title: "Sócio" })],
};

interface Cenario {
  nome: string;
  semente?: Record<string, Linha[]>;
  /** Mexe no banco antes da primeira chamada (o mesmo nos dois caminhos). */
  preparar?: (banco: BancoDaMigracao) => void;
  chamadas: Array<{ vinculos: unknown[]; quando_ja_existe?: string }>;
}

const CENARIOS: Cenario[] = [
  {
    nome: "o contato achado por id, pelo telefone (nas duas grafias), pelo extra e pelo e-mail; o que não está na base; o anonimizado",
    chamadas: [
      {
        vinculos: [
          { contato_id: ANA, empresa_id: PADARIA },
          { contato_telefone: "(10) 99111-0009", empresa_nome: "oficina exemplo" },
          { contato_telefone: "(10) 9888-0008", empresa_cnpj: "12.345.678/0001-90", cargo: "Compradora" },
          { contato_email: "  BRUNO@Exemplo.invalid ", empresa_id: OFICINA },
          // O extra de uma ficha fundida, o principal dela e o número de OUTRA organização: ninguém.
          { contato_telefone: "(10) 99555-0005", empresa_id: PADARIA },
          { contato_telefone: "(10) 99666-0006", empresa_id: PADARIA },
          { contato_telefone: "(10) 99333-0003", empresa_id: PADARIA },
          { contato_email: "vizinho@exemplo.invalid", empresa_id: PADARIA },
          { contato_id: "00000000-0000-4000-8000-00000000c0ff", empresa_id: PADARIA },
          // Com id, o telefone não conta, nem quando o id não acha.
          { contato_id: "00000000-0000-4000-8000-00000000c0fe", contato_telefone: "(10) 99111-0001", empresa_id: PADARIA },
          { contato_telefone: "(10) 99111-0077", empresa_id: PADARIA },
          { contato_id: SEM_NOME, empresa_id: PADARIA },
          // O telefone não acha; o e-mail acha.
          { contato_telefone: "(10) 99444-0404", contato_email: "ana@exemplo.invalid", empresa_id: OFICINA, papel: "financeiro" },
        ],
      },
      // Repetir: nada muda.
      {
        vinculos: [
          { contato_id: ANA, empresa_id: PADARIA },
          { contato_telefone: "10991110009", empresa_nome: "Oficina Exemplo" },
          { contato_telefone: "+55 10 99888-0008", empresa_cnpj: "12345678000190", cargo: "Compradora" },
          { contato_email: "bruno@exemplo.invalid", empresa_id: OFICINA },
        ],
      },
    ],
  },
  {
    nome: "o outro número: junta, já era a mesma pessoa, é o mesmo contato, não está na base, é anonimizado",
    semente: semente(CAIO),
    chamadas: [
      {
        vinculos: [
          { contato_telefone: "(10) 99111-0001", outro_numero_telefone: "(10) 9111-0009" },
          // Os mesmos dois, ao contrário, logo depois de juntar.
          { contato_id: ANA_2, outro_numero_id: ANA },
          { contato_id: CAIO_1, outro_numero_email: "caio@exemplo.invalid" },
          { contato_id: ANA, outro_numero_email: "ANA@exemplo.invalid" },
          { contato_id: BRUNO, outro_numero_telefone: "(10) 99444-0404" },
          { contato_id: BRUNO, outro_numero_id: SEM_NOME },
          // Juntar e ligar no mesmo item: a pessoa e o cartão são os de DEPOIS de juntar.
          { contato_email: "bruno@exemplo.invalid", outro_numero_telefone: "(10) 99777-0007", empresa_id: PADARIA, cargo: "Sócio" },
          { contato_id: BIA, empresa_id: PADARIA, cargo: "Gerente", papel: "decisor" },
        ],
      },
      {
        vinculos: [
          { contato_telefone: "(10) 99111-0001", outro_numero_telefone: "(10) 9111-0009" },
          { contato_email: "bruno@exemplo.invalid", outro_numero_telefone: "(10) 99777-0007", empresa_id: PADARIA, cargo: "Sócio" },
        ],
      },
    ],
  },
  {
    nome: "o mesmo contato duas vezes, a segunda depois de gravar; dois números da mesma pessoa em empresas diferentes",
    semente: semente(CAIO),
    chamadas: [
      {
        vinculos: [
          { contato_id: ANA, empresa_id: PADARIA, cargo: "Sócia" },
          { contato_telefone: "(10) 99111-0001", empresa_id: PADARIA, cargo: "Gerente", papel: "decisor" },
          { contato_email: "ana@exemplo.invalid", empresa_id: PADARIA, cargo: "Sócia", papel: "decisor" },
          { contato_id: CAIO_1, empresa_id: PADARIA, papel: "financeiro", empresa_do_cartao: true },
          { contato_telefone: "(10) 99222-0002", empresa_id: OFICINA, cargo: "Diretor" },
          // O cartão do outro número já é a Padaria: não há o que trocar.
          { contato_id: CAIO_2, empresa_id: PADARIA, empresa_do_cartao: true },
          { contato_id: CAIO_2, empresa_id: OFICINA, empresa_do_cartao: true },
        ],
      },
    ],
  },
  {
    nome: "a empresa por id de OUTRA organização, por nome, por CNPJ, e a que não está na base",
    chamadas: [
      {
        vinculos: [
          { contato_id: ANA, empresa_id: VIZINHA },
          { contato_id: ANA, empresa_cnpj: "99.888.777/0001-66" },
          { contato_id: ANA, empresa_nome: "Empresa Que Não Existe" },
          { contato_id: ANA, empresa_id: "00000000-0000-4000-8000-00000000e0ff" },
          { contato_id: ANA, empresa_nome: "padaria modelo", papel: "usuario" },
          { contato_id: ANA, empresa_cnpj: "11.222.333/0001-44", setor: "Compras" },
          { contato_id: ANA, empresa_id: MERCADO, setor: "Financeiro" },
        ],
      },
    ],
  },
  {
    nome: "completar e atualizar: o que não se aplica, desligar o principal, a empresa do cartão",
    semente: semente({
      contacts: [
        contato(DORA, "+5510994440004", null, { person_id: PESSOA_DA_DORA, empresa_id: PADARIA, cargo: "Sócia", papel_na_empresa: "decisor", principal_na_empresa: true }),
      ],
      company_people: [
        vinculo("00000000-0000-4000-8000-00000000b002", PESSOA_DA_DORA, PADARIA, { job_title: "Sócia", papel: "decisor", is_primary: true }),
        vinculo("00000000-0000-4000-8000-00000000b003", PESSOA_DA_DORA, OFICINA, { job_title: "Consultora" }),
      ],
    }),
    chamadas: [
      {
        vinculos: [
          { contato_id: DORA, empresa_id: PADARIA, cargo: "Gerente", papel: "usuario", setor: "Compras", principal: false },
          { contato_id: DORA, empresa_id: OFICINA, empresa_do_cartao: false, principal: true },
          { contato_id: DORA, empresa_id: OFICINA, principal: true, setor: "Compras" },
        ],
      },
      {
        quando_ja_existe: "atualizar",
        vinculos: [
          { contato_id: DORA, empresa_id: PADARIA, cargo: "Gerente", principal: false },
          { contato_id: DORA, empresa_id: OFICINA, empresa_do_cartao: true },
          { contato_telefone: "(10) 99444-0004", empresa_id: OFICINA, empresa_do_cartao: true, cargo: "Consultora" },
          { contato_id: DORA, empresa_id: PADARIA, empresa_do_cartao: true },
        ],
      },
    ],
  },
  {
    nome: "o principal passa de uma pessoa a OUTRA no meio da chamada",
    semente: semente({
      contacts: [
        contato(ANA, "+5510991110001", "ana@exemplo.invalid", { person_id: PESSOA_DA_ANA }),
        contato(BRUNO, null, "bruno@exemplo.invalid", { person_id: PESSOA_DO_BRUNO, empresa_id: PADARIA, principal_na_empresa: true }),
      ],
      company_people: [vinculo("00000000-0000-4000-8000-00000000b004", PESSOA_DO_BRUNO, PADARIA, { is_primary: true })],
    }),
    chamadas: [
      {
        vinculos: [
          { contato_id: ANA, empresa_id: PADARIA, principal: true },
          // O Bruno deixou de ser o principal: ligar de novo é completar.
          { contato_id: BRUNO, empresa_id: PADARIA, principal: true },
          { contato_id: ANA, empresa_id: PADARIA, principal: true },
        ],
      },
    ],
  },
  {
    nome: "o e-mail de duas fichas: vale a mais antiga, como na busca por item",
    semente: semente({
      contacts: [
        contato(DUPLA_NOVA, null, "dupla@exemplo.invalid", { created_at: "2026-03-01T00:00:00Z" }),
        contato(DUPLA_ANTIGA, null, "dupla@exemplo.invalid", { created_at: "2026-02-01T00:00:00Z" }),
      ],
    }),
    chamadas: [{ vinculos: [{ contato_email: "Dupla@exemplo.invalid", empresa_id: PADARIA }] }],
  },
  {
    nome: "a recusa que ensina, no meio de um lote que segue",
    chamadas: [
      {
        vinculos: [
          "não é objeto",
          { empresa_id: PADARIA },
          { contato_telefone: "123", empresa_id: PADARIA },
          { contato_id: ANA, papel: "chefe", empresa_id: PADARIA },
          { contato_id: ANA },
          { contato_id: ANA, empresa_id: PADARIA },
        ],
      },
    ],
  },
  {
    nome: "o banco que recusa a gravação: o item seguinte do mesmo contato lê o banco de novo",
    preparar: (banco) => {
      const original = banco.cliente.rpc;
      let falhas = 0;
      banco.cliente.rpc = (async (nome: string, args: Record<string, unknown> = {}) => {
        if ((nome === "fn_mia_juntar_numeros" || nome === "fn_mia_vincular_pessoa") && falhas < 2) {
          falhas += 1;
          return { data: null, error: { message: "falha simulada" } };
        }
        return original(nome, args);
      }) as unknown as typeof banco.cliente.rpc;
    },
    chamadas: [
      {
        vinculos: [
          { contato_id: ANA, outro_numero_id: ANA_2 },
          { contato_id: ANA, empresa_id: PADARIA, cargo: "Sócia" },
          { contato_id: ANA, empresa_id: PADARIA, cargo: "Sócia" },
          { contato_id: ANA_2, outro_numero_id: ANA, empresa_id: PADARIA },
        ],
      },
    ],
  },
];

type Vincular = typeof vincularPessoasAEmpresas;

/**
 * Cada leitura devolve uma CÓPIA, como o PostgREST. Sem isto, a linha que a
 * leitura do lote guardou seria a própria linha da tabela e se atualizaria
 * sozinha a cada escrita.
 */
function devolvendoCopias(banco: BancoDaMigracao): void {
  const from = banco.cliente.from;
  banco.cliente.from = ((tabela: string) => {
    const consulta = from(tabela);
    const then = consulta.then.bind(consulta);
    const maybeSingle = consulta.maybeSingle.bind(consulta);
    consulta.then = ((ok, falha) => then((r) => structuredClone(r)).then(ok, falha)) as typeof consulta.then;
    consulta.maybeSingle = (async () => structuredClone(await maybeSingle())) as typeof consulta.maybeSingle;
    return consulta;
  }) as typeof banco.cliente.from;
}

function bancoDoCenario(cenario: Cenario): BancoDaMigracao {
  const banco = organizacaoDeTeste(cenario.semente ?? semente());
  devolvendoCopias(banco);
  cenario.preparar?.(banco);
  return banco;
}

/**
 * O que um caminho produziu: a resposta de cada chamada, as tabelas no fim e
 * as gravações pedidas ao banco. Ids gerados diferem entre dois bancos; o
 * resto não pode.
 */
async function rodar(cenario: Cenario, vincular: Vincular): Promise<string> {
  const banco = bancoDoCenario(cenario);
  const ctx = { admin: banco.cliente as never, autorUserId: AUTOR, tokenId: TOKEN, requestId: "req-equivalencia" };
  const respostas: unknown[] = [];
  for (const chamada of cenario.chamadas) {
    respostas.push(
      await vincular(ctx, {
        organization_id: ORG,
        origem: "crm-antigo",
        vinculos: chamada.vinculos,
        ...(chamada.quando_ja_existe ? { quando_ja_existe: chamada.quando_ja_existe } : {}),
      }),
    );
  }
  const tabelas = Object.fromEntries(["contacts", "company_people", "people"].map((t) => [t, banco.tabela(t)]));
  return normalizar(JSON.stringify({ respostas, tabelas, rpc: banco.chamadasRpc }));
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

describe("vincular pessoas a empresas: a leitura do lote responde igual à busca item a item", () => {
  for (const cenario of CENARIOS) {
    it(cenario.nome, async () => {
      const itemAItem = await rodar(cenario, vincularPessoasAEmpresasItemAItem);
      const peloLote = await rodar(cenario, vincularPessoasAEmpresas);
      expect(peloLote).toEqual(itemAItem);
    });
  }

  it("o instrumento mede: um cenário trocado dá resposta diferente", async () => {
    // Sem este caso, `normalizar` que apagasse tudo deixaria todo cenário igual.
    const [a, b] = [CENARIOS[0]!, CENARIOS[2]!];
    expect(await rodar(a, vincularPessoasAEmpresas)).not.toEqual(await rodar(b, vincularPessoasAEmpresas));
  });

  it("o instrumento mede: o banco do teste devolve cópias, não a linha da tabela", async () => {
    const banco = bancoDoCenario(CENARIOS[0]!);
    const naTabela = banco.tabela("contacts").find((c) => c.id === ANA)!;
    const { data: uma } = await banco.cliente.from("contacts").select("*").eq("id", ANA).maybeSingle();
    const { data: lista } = await banco.cliente.from("contacts").select("*").in("id", [ANA]);
    expect(uma).toEqual(naTabela);
    expect(uma).not.toBe(naTabela);
    expect(lista?.[0]).not.toBe(naTabela);
  });
});

describe("vincular pessoas a empresas: o que a leitura do lote economiza", () => {
  /** Conta as idas ao banco: cada `from()` e cada `rpc()` é uma requisição ao PostgREST. */
  function contando(banco: BancoDaMigracao) {
    const conta = { idas: 0 };
    const { from, rpc } = banco.cliente;
    const cliente = {
      ...banco.cliente,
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

  const PESSOAS = 200;
  const telefone = (i: number) => `+55109${String(80000001 + i)}`;
  const base = () =>
    organizacaoDeTeste(
      semente({ contacts: Array.from({ length: PESSOAS }, (_, i) => contato(`00000000-0000-4000-8000-${String(100000000000 + i)}`, telefone(i), null)) }),
    );
  // Como o invariante de volume: pelo telefone, a empresa pelo CNPJ.
  const LOTE = Array.from({ length: PESSOAS }, (_, i) => ({
    contato_telefone: telefone(i),
    empresa_cnpj: i % 2 === 0 ? "12.345.678/0001-90" : "11.222.333/0001-44",
    papel: "financeiro",
    cargo: "Responsável financeiro",
  }));

  it("a primeira rodada custa a gravação e pouco mais; repetir custa quase nada", async () => {
    const banco = base();
    const primeira = contando(banco);
    const r1 = await vincularPessoasAEmpresas(primeira.ctx, { organization_id: ORG, origem: "crm-antigo", vinculos: LOTE });
    expect(r1).toMatchObject({ criou: PESSOAS, recusou: 0 });
    const segunda = contando(banco);
    const r2 = await vincularPessoasAEmpresas(segunda.ctx, { organization_id: ORG, origem: "crm-antigo", vinculos: LOTE });
    expect(r2).toMatchObject({ ja_estava: PESSOAS, recusou: 0 });

    const itemAItem = base();
    const ia1 = contando(itemAItem);
    await vincularPessoasAEmpresasItemAItem(ia1.ctx, { organization_id: ORG, origem: "crm-antigo", vinculos: LOTE });
    const ia2 = contando(itemAItem);
    await vincularPessoasAEmpresasItemAItem(ia2.ctx, { organization_id: ORG, origem: "crm-antigo", vinculos: LOTE });

    const porItem = (idas: number) => idas / PESSOAS;
    // Medido em 08/12/2026, neste banco de teste: 1,05 e 0,06 pelo lote, contra 3,02 e 3,02 item a item.
    expect(porItem(primeira.conta.idas), `lote, 1ª: ${primeira.conta.idas} idas`).toBeLessThanOrEqual(1.1);
    expect(porItem(segunda.conta.idas), `lote, 2ª: ${segunda.conta.idas} idas`).toBeLessThanOrEqual(0.1);
    expect(porItem(ia1.conta.idas), `item a item, 1ª: ${ia1.conta.idas} idas`).toBeGreaterThanOrEqual(3);
    expect(porItem(ia2.conta.idas), `item a item, 2ª: ${ia2.conta.idas} idas`).toBeGreaterThanOrEqual(3);
  });

  it("a fatia que volta no teto de 1.000 linhas do PostgREST conta como leitura que falhou: o vínculo cortado não vira vínculo novo", async () => {
    // O PostgREST corta toda resposta em `max_rows` (supabase/config.toml) sem
    // avisar. Aqui a pessoa do Caio tem 1.000 vínculos antes do da Oficina, e o
    // banco do teste corta como o PostgREST: a fatia dos vínculos volta com
    // 1.000 linhas e sem o da Oficina. Lido assim, o vínculo existente sumiria e
    // "completar" gravaria por cima do cargo dele.
    const outros = Array.from({ length: 1000 }, (_, i) =>
      vinculo(`00000000-0000-4000-8000-${String(200000000000 + i)}`, PESSOA_DO_CAIO, `00000000-0000-4000-8000-${String(300000000000 + i)}`),
    );
    const cenario: Cenario = {
      nome: "teto",
      semente: semente({ contacts: CAIO.contacts, company_people: [...outros, ...CAIO.company_people] }),
      preparar: (banco) => {
        const { from } = banco.cliente;
        banco.cliente.from = ((tabela: string) => {
          const consulta = from(tabela);
          const then = consulta.then.bind(consulta);
          consulta.then = ((ok, falha) =>
            then((r) => (Array.isArray(r.data) ? { ...r, data: r.data.slice(0, 1000) } : r)).then(ok, falha)) as typeof consulta.then;
          return consulta;
        }) as typeof banco.cliente.from;
      },
      chamadas: [{ vinculos: [{ contato_id: CAIO_1, empresa_id: OFICINA, setor: "Compras", cargo: "Estagiário" }] }],
    };
    const itemAItem = await rodar(cenario, vincularPessoasAEmpresasItemAItem);
    const banco = bancoDoCenario(cenario);
    const ctx = { admin: banco.cliente as never, autorUserId: AUTOR, tokenId: TOKEN, requestId: "req-equivalencia" };
    const resposta = await vincularPessoasAEmpresas(ctx, { organization_id: ORG, origem: "crm-antigo", vinculos: cenario.chamadas[0]!.vinculos });
    expect(resposta).toMatchObject({ criou: 0, recusou: 0 });
    const naOficina = banco.tabela("company_people").find((v) => v.person_id === PESSOA_DO_CAIO && v.company_id === OFICINA);
    expect(naOficina).toMatchObject({ job_title: "Sócio", department: "Compras" });
    expect(await rodar(cenario, vincularPessoasAEmpresas)).toEqual(itemAItem);
  });

  for (const leitura of [
    { tabela: "company_people", coluna: "person_id", nome: "os vínculos das pessoas" },
    { tabela: "contact_phones", coluna: "phone_number", nome: "os números extras" },
  ]) {
    it(`a leitura do lote que falha (${leitura.nome}) não derruba nada: a chamada segue item a item, com a mesma resposta`, async () => {
      const cenario: Cenario = {
        nome: "falha",
        semente: semente(CAIO),
        chamadas: [
          {
            vinculos: [
              { contato_id: CAIO_1, empresa_id: OFICINA, cargo: "Diretor" },
              { contato_telefone: "(10) 9888-0008", empresa_id: PADARIA },
              { contato_id: CAIO_2, empresa_id: PADARIA, empresa_do_cartao: true },
            ],
          },
        ],
      };
      let leiturasDoLote = 0;
      const comFalha: Cenario = {
        ...cenario,
        preparar: (banco) => {
          const { from } = banco.cliente;
          banco.cliente.from = ((tabela: string) => {
            const consulta = from(tabela);
            if (tabela !== leitura.tabela) return consulta;
            const inOriginal = consulta.in.bind(consulta);
            // A leitura do lote é a PRIMEIRA a pedir `.in` nesta coluna: só ela falha.
            consulta.in = ((coluna: string, valores: readonly unknown[]) => {
              if (coluna === leitura.coluna && leiturasDoLote === 0) {
                leiturasDoLote += 1;
                return Object.assign(consulta, {
                  then: (ok: (v: unknown) => unknown) => Promise.resolve({ data: null, error: { message: "falha simulada" } }).then(ok),
                });
              }
              return inOriginal(coluna, valores);
            }) as typeof consulta.in;
            return consulta;
          }) as typeof banco.cliente.from;
        },
      };
      const itemAItem = await rodar(cenario, vincularPessoasAEmpresasItemAItem);
      const peloLote = await rodar(comFalha, vincularPessoasAEmpresas);
      expect(leiturasDoLote).toBe(1);
      expect(peloLote).toEqual(itemAItem);
    });
  }
});

/**
 * IMPORTAR CONTATOS: a leitura do LOTE responde igual à busca item a item (MIA-495, MIA-729).
 *
 * `plataforma_importar_contatos` passou a ler de uma vez quem pode já estar na
 * base (os telefones do lote num `.in`, os extras em outro, os e-mails em
 * outro) em vez de buscar o telefone, o extra e o e-mail de cada item. A
 * promessa é que NADA muda para quem chama: a mesma resposta, item por item e
 * na mesma ordem, e o mesmo banco no fim.
 *
 * A régua é a própria busca item a item (`importarContatosItemAItem`, o caminho
 * de antes, que continua sendo o recuo quando a leitura do lote falha). Cada
 * cenário abaixo roda nos DOIS caminhos, cada um num banco novo com a mesma
 * semente, e o teste compara a resposta de cada chamada e as tabelas no fim.
 *
 * Os cenários são os casos de `tests/unit/mcp-de-migracao-contatos.test.ts`
 * (grafias do telefone, e-mail em outra caixa, duplicata na mesma lista,
 * anonimizado, opt-out, consentimento, os dois modos, observação, empresa,
 * dono) e mais os que só a leitura do lote poderia errar: o número extra de
 * outra ficha, o e-mail trocado no meio da chamada, a organização vizinha e o
 * item que estoura depois de gravar o contato.
 *
 * Desde a MIA-729 a leitura do lote traz a linha INTEIRA de quem já está na
 * base, e as notas da observação, e o item usa essa linha no lugar da busca.
 * O que ela pode errar é a linha que envelhece no meio da chamada: o mesmo
 * contato duas vezes, a outra ficha da mesma pessoa depois de uma escrita na
 * primeira (a porta da 9034 espelha o cartão), a nota gravada e lida de novo, o
 * dono trocado. Por isso o banco de teste devolve CÓPIAS a cada leitura, como
 * em `mcp-de-migracao-vinculos-lote.test.ts`: o de `banco-da-migracao` devolve
 * a própria linha da tabela, e uma linha guardada se atualizaria sozinha,
 * escondendo o defeito que este teste existe para pegar.
 *
 * Telefones no DDD 10 (não existe no Brasil, mas tem a forma de um DDD) e
 * e-mails `@exemplo.invalid`. Nenhum dado é de pessoa real.
 */
import { describe, expect, it, vi } from "vitest";

import { AUTOR, ORG, OUTRA_ORG, TOKEN, VENDEDORA, organizacaoDeTeste, type BancoDaMigracao, type Linha } from "../helpers/banco-da-migracao";

vi.mock("@/lib/audit", async (original) => ({
  ...(await original<typeof import("@/lib/audit")>()),
  audit: async () => {},
}));

const { importarContatos, importarContatosItemAItem, mancheteDaObservacao } = await import("@/lib/mcp-plataforma/importacao/contatos");

const FUNCAO_DO_DONO = "fn_mia_definir_dono_do_contato_pela_plataforma";

interface Cenario {
  nome: string;
  semente?: Record<string, Linha[]>;
  /** Mexe no banco antes da primeira chamada (o mesmo nos dois caminhos). */
  preparar?: (banco: BancoDaMigracao) => void;
  /** Cada chamada: os contatos e, se quiser, o modo. */
  chamadas: Array<{ contatos: unknown[]; quando_ja_existe?: string; antes?: (banco: BancoDaMigracao) => void }>;
}

function contato(id: string, extra: Linha): Linha {
  return {
    id,
    organization_id: ORG,
    name: null,
    display_name: null,
    email: null,
    email_normalized: null,
    phone_number: null,
    tags: [],
    custom_fields: {},
    consent: {},
    is_blocked: false,
    is_anonymized: false,
    is_merged_into: null,
    empresa_id: null,
    principal_na_empresa: false,
    ...extra,
  };
}

/** A função do banco da 9022 com o efeito dela (a prova no Postgres é `dono-do-contato-pela-plataforma`). */
function comAFuncaoDoDono(banco: BancoDaMigracao): void {
  for (const vinculo of banco.tabela("user_organizations")) vinculo.accepted_at = "2026-01-01T00:00:00Z";
  const original = banco.cliente.rpc;
  banco.cliente.rpc = (async (nome: string, args: Record<string, unknown> = {}) => {
    if (nome !== FUNCAO_DO_DONO) return original(nome, args);
    const alvo = banco.tabela("contacts").find((c) => c.id === args.p_contact && c.organization_id === args.p_org)!;
    Object.assign(alvo, { carteira_user_id: args.p_dono, carteira_origem: args.p_origem });
    return { data: args.p_dono, error: null };
  }) as unknown as typeof banco.cliente.rpc;
}

/** A nota da observação trazida do "crm-antigo", como a importação grava. */
function nota(id: string, contatoId: string, body: string, criadaEm = "2026-01-01T00:00:00Z"): Linha {
  return {
    id,
    organization_id: ORG,
    contact_id: contatoId,
    headline: mancheteDaObservacao("crm-antigo"),
    body,
    created_at: criadaEm,
    updated_at: criadaEm,
  };
}

const empresa = (id: string, nome: string, cnpj: string | null): Linha => ({
  id,
  organization_id: ORG,
  trade_name: nome,
  legal_name: null,
  cnpj: null,
  normalized_cnpj: cnpj,
});

const JA_NA_BASE = {
  PRINCIPAL: "00000000-0000-4000-8000-00000000f101",
  SEM_O_NOVE: "00000000-0000-4000-8000-00000000f102",
  DONA_DO_EXTRA: "00000000-0000-4000-8000-00000000f103",
  FUNDIDA: "00000000-0000-4000-8000-00000000f104",
  PELO_EMAIL: "00000000-0000-4000-8000-00000000f105",
  BLOQUEADO: "00000000-0000-4000-8000-00000000f106",
  ANONIMIZADO: "00000000-0000-4000-8000-00000000f107",
};
const PADARIA = "00000000-0000-4000-8000-00000000f1e1";
const OFICINA = "00000000-0000-4000-8000-00000000f1e2";
const PESSOA_DO_CAIO = "00000000-0000-4000-8000-00000000f1a1";
const CAIO_1 = "00000000-0000-4000-8000-00000000f1c1";
const CAIO_2 = "00000000-0000-4000-8000-00000000f1c2";

/** Quem já está na base em todos os cenários da MIA-729: um por jeito de achar. */
function jaNaBase(extra: Record<string, Linha[]> = {}): Record<string, Linha[]> {
  return {
    contacts: [
      contato(JA_NA_BASE.PRINCIPAL, { name: "Ana", phone_number: "+5510991110001" }),
      // Gravado pelo WhatsApp sem o nono dígito.
      contato(JA_NA_BASE.SEM_O_NOVE, { display_name: "Bruno", phone_number: "+551092220002" }),
      contato(JA_NA_BASE.DONA_DO_EXTRA, { name: "Bia", phone_number: "+5510997770007" }),
      contato(JA_NA_BASE.FUNDIDA, { name: "Fundida", phone_number: "+5510996660006", is_merged_into: JA_NA_BASE.DONA_DO_EXTRA }),
      contato(JA_NA_BASE.PELO_EMAIL, { name: "Davi", email: "Davi.Rocha@exemplo.invalid", email_normalized: "davi.rocha@exemplo.invalid" }),
      contato(JA_NA_BASE.BLOQUEADO, { name: "Eva", phone_number: "+5510994440004", is_blocked: true, blocked_reason: "pediu" }),
      contato(JA_NA_BASE.ANONIMIZADO, { phone_number: "+5510995550005", is_anonymized: true }),
      ...(extra.contacts ?? []),
    ],
    contact_phones: [
      { id: "00000000-0000-4000-8000-00000000f1d1", organization_id: ORG, contact_id: JA_NA_BASE.DONA_DO_EXTRA, phone_number: "+5510998880008" },
      { id: "00000000-0000-4000-8000-00000000f1d2", organization_id: ORG, contact_id: JA_NA_BASE.FUNDIDA, phone_number: "+5510993330003" },
    ],
    companies: [empresa(PADARIA, "Padaria Modelo LTDA", "12345678000190"), empresa(OFICINA, "Oficina Exemplo ME", null)],
    ...Object.fromEntries(Object.entries(extra).filter(([t]) => t !== "contacts")),
  };
}

const GRAFIAS_DA_ANA = [
  "(10) 99111-0001",
  "10991110001",
  "+5510991110001",
  "+55 10 99111-0001",
  "55 (10) 99111-0001",
  "(10) 9111-0001",
  "1091110001",
  "+55 10 9111-0001",
  "551091110001",
];

const CENARIOS: Cenario[] = [
  {
    nome: "as grafias do mesmo celular, numa chamada e na seguinte",
    chamadas: [
      { contatos: [{ nome: "Ana Souza", telefone: "(10) 99111-0001" }] },
      { contatos: GRAFIAS_DA_ANA.map((telefone, i) => ({ nome: `Ana ${i}`, telefone })) },
    ],
  },
  {
    nome: "o contato que o WhatsApp gravou sem o nono dígito, e o e-mail que a lista traz",
    semente: { contacts: [contato("00000000-0000-4000-8000-00000000f020", { display_name: "Ana", phone_number: "+551091110001", source: "whatsapp" })] },
    chamadas: [{ contatos: [{ nome: "Ana Souza", telefone: "(10) 99111-0001", email: "ana.souza@exemplo.invalid" }] }],
  },
  {
    nome: "o mesmo número duas vezes na mesma lista, com e sem o 9; e dois fixos parecidos",
    chamadas: [
      {
        contatos: [
          { nome: "Ana Souza", telefone: "(10) 99111-0001" },
          { nome: "Ana S.", telefone: "(10) 9111-0001", etiquetas: ["retorno"] },
          { nome: "Loja A", telefone: "(10) 3234-5678" },
          { nome: "Loja B", telefone: "(10) 9 3234-5678" },
        ],
      },
    ],
  },
  {
    nome: "o mesmo telefone e o mesmo e-mail em OUTRA organização não são o mesmo contato",
    semente: {
      contacts: [
        contato("00000000-0000-4000-8000-00000000f021", {
          organization_id: OUTRA_ORG,
          phone_number: "+5510991110001",
          email: "bruno.lima@exemplo.invalid",
          email_normalized: "bruno.lima@exemplo.invalid",
        }),
      ],
    },
    chamadas: [{ contatos: [{ nome: "Ana Souza", telefone: "(10) 99111-0001" }, { nome: "Bruno Lima", email: "bruno.lima@exemplo.invalid" }] }],
  },
  {
    nome: "e-mail em outra caixa; quem entrou só com e-mail ganha o telefone; telefone de um e e-mail de outro",
    chamadas: [
      {
        contatos: [
          { nome: "Bruno Lima", email: "bruno.lima@exemplo.invalid" },
          { nome: "Ana Souza", telefone: "(10) 99111-0001" },
          { nome: "Ana (cadastro antigo)", email: "ana.souza@exemplo.invalid" },
        ],
      },
      {
        contatos: [
          { nome: "Bruno Lima", email: "  BRUNO.LIMA@EXEMPLO.INVALID " },
          { email: "bruno.lima@exemplo.invalid", telefone: "(10) 99222-0002" },
          { nome: "Ana Souza", telefone: "(10) 99111-0001", email: "ana.souza@exemplo.invalid" },
          // O telefone que o item 2 acabou de dar ao Bruno, numa grafia sem o 9.
          { telefone: "(10) 9222-0002", etiquetas: ["retorno"] },
        ],
      },
    ],
  },
  {
    nome: "a recusa que ensina, no meio de um lote que segue",
    chamadas: [
      {
        contatos: [
          { nome: "Sem nada" },
          { nome: "Telefone torto", telefone: "123" },
          { nome: "Só e-mail torto", email: "nao-e-email" },
          { nome: "Entra pelo e-mail", telefone: "123", email: "entra@exemplo.invalid" },
          { nome: "Papel torto", telefone: "(10) 99555-0005", empresa: { nome: "X", papel: "chefe" } },
          { nome: "Fica", telefone: "(10) 99666-0006" },
        ],
      },
    ],
  },
  {
    nome: "o anonimizado não é reimportado, nem pelo telefone nem pelo e-mail",
    semente: {
      contacts: [
        contato("00000000-0000-4000-8000-00000000f030", {
          phone_number: "+5510991110001",
          email: "ana.souza@exemplo.invalid",
          email_normalized: "ana.souza@exemplo.invalid",
          is_anonymized: true,
        }),
      ],
    },
    chamadas: [{ contatos: [{ nome: "Ana Souza", telefone: "(10) 99111-0001" }, { nome: "Ana", email: "ANA.SOUZA@exemplo.invalid" }] }],
  },
  {
    nome: "opt-out entra bloqueado e nunca é desbloqueado; a recusa de marketing fica",
    semente: {
      contacts: [
        contato("00000000-0000-4000-8000-00000000f040", {
          phone_number: "+5510993330003",
          consent: { transactional: { granted_at: "2026-01-01T00:00:00Z", source: "tela", version: null } },
        }),
      ],
    },
    chamadas: [
      {
        contatos: [
          { nome: "Carla Dias", telefone: "(10) 99222-0002", opt_out: true },
          { nome: "Davi Rocha", telefone: "(10) 99333-0003", consentimento_marketing: "recusado" },
          { nome: "Eva", telefone: "(10) 99444-0004", consentimento_marketing: "concedido", consentimento_em: "14/03/2026" },
        ],
      },
      {
        quando_ja_existe: "atualizar",
        contatos: [
          { nome: "Carla Dias", telefone: "(10) 99222-0002", opt_out: false },
          { telefone: "(10) 99333-0003", consentimento_marketing: "concedido" },
          { telefone: "(10) 99444-0004", consentimento_marketing: "recusado", sempre_atendimento_humano: true },
        ],
      },
    ],
  },
  {
    nome: "os dois modos e a observação que não empilha",
    chamadas: [
      { contatos: [{ nome: "Ana Souza", telefone: "(10) 99111-0001", campos: { cidade: "Cidade Exemplo" }, etiquetas: ["vip"], observacao: "Prefere à tarde." }] },
      {
        contatos: [
          { nome: "Ana S. Oliveira", telefone: "(10) 99111-0001", email: "ana.souza@exemplo.invalid", campos: { cidade: "Outra", bairro: "Centro" }, observacao: "De manhã." },
        ],
      },
      { quando_ja_existe: "atualizar", contatos: [{ nome: "Ana S. Oliveira", telefone: "(10) 99111-0001", campos: { cidade: "Outra" }, observacao: "De manhã." }] },
    ],
  },
  {
    nome: "o e-mail trocado no meio da chamada: o item seguinte com o e-mail antigo é outra pessoa",
    semente: {
      contacts: [
        contato("00000000-0000-4000-8000-00000000f060", {
          name: "Ana Souza",
          phone_number: "+5510991110001",
          email: "ana.antiga@exemplo.invalid",
          email_normalized: "ana.antiga@exemplo.invalid",
        }),
      ],
    },
    chamadas: [
      {
        quando_ja_existe: "atualizar",
        contatos: [
          { telefone: "(10) 99111-0001", email: "ana.nova@exemplo.invalid" },
          { nome: "Quem ficou com o e-mail antigo", email: "ana.antiga@exemplo.invalid" },
          { nome: "Ana de novo", email: "ana.nova@exemplo.invalid" },
        ],
      },
    ],
  },
  {
    nome: "o número que é EXTRA de outra ficha é dessa ficha, e a ficha fundida não conta",
    semente: {
      contacts: [
        contato("00000000-0000-4000-8000-00000000f070", { name: "Bia", phone_number: "+5510997770007" }),
        contato("00000000-0000-4000-8000-00000000f071", { name: "Fundida", phone_number: "+5510996660006", is_merged_into: "00000000-0000-4000-8000-00000000f070" }),
      ],
      contact_phones: [
        { id: "00000000-0000-4000-8000-00000000f072", organization_id: ORG, contact_id: "00000000-0000-4000-8000-00000000f070", phone_number: "+5510998880008" },
        { id: "00000000-0000-4000-8000-00000000f073", organization_id: ORG, contact_id: "00000000-0000-4000-8000-00000000f071", phone_number: "+5510995550005" },
      ],
    },
    chamadas: [
      {
        contatos: [
          { nome: "Bia pelo extra", telefone: "(10) 9888-0008", email: "bia@exemplo.invalid" },
          { nome: "Extra da fundida", telefone: "(10) 99555-0005" },
          { nome: "Principal da fundida", telefone: "(10) 99666-0006" },
        ],
      },
    ],
  },
  {
    nome: "a empresa que não está na base, e a reexecução que liga",
    chamadas: [
      { contatos: [{ nome: "Elisa Prado", telefone: "(10) 99444-0004", empresa: { nome: "Oficina Exemplo", cargo: "Sócia" } }] },
      {
        antes: (banco) => {
          banco.tabela("companies").push({
            id: "00000000-0000-4000-8000-00000000f050",
            organization_id: ORG,
            trade_name: "Oficina Exemplo ME",
            legal_name: null,
            normalized_cnpj: null,
          });
        },
        contatos: [{ nome: "Elisa Prado", telefone: "(10) 99444-0004", empresa: { nome: "Oficina Exemplo", cargo: "Sócia" } }],
      },
    ],
  },
  {
    nome: "o dono do contato: novo, repetido, de quem não pode, e trocado só em 'atualizar'",
    preparar: comAFuncaoDoDono,
    chamadas: [
      {
        contatos: [
          { nome: "Ana Souza", telefone: "(10) 99111-0001", vendedor_responsavel: "Vendedora@Exemplo.invalid" },
          { nome: "Bruno Lima", telefone: "(10) 99222-0002", vendedor_responsavel: "leitor@exemplo.invalid" },
          { nome: "Ana outra vez", telefone: "(10) 9111-0001", vendedor_responsavel: "vendedora@exemplo.invalid" },
        ],
      },
      { contatos: [{ nome: "Ana Souza", telefone: "(10) 99111-0001", vendedor_responsavel: "autor.do.token@exemplo.invalid" }] },
      { quando_ja_existe: "atualizar", contatos: [{ telefone: "(10) 99111-0001", vendedor_responsavel: "autor.do.token@exemplo.invalid" }] },
    ],
  },
  {
    nome: "o item que estoura DEPOIS de gravar o contato: o repetido seguinte acha o contato gravado",
    chamadas: [
      {
        antes: (banco) => banco.falharNaProximaEscrita("lead_notes", { message: "falha simulada na nota" }),
        contatos: [
          { nome: "Gil Moura", telefone: "(10) 99666-0006", observacao: "Nota que não grava." },
          { nome: "Gil de novo", telefone: "(10) 9666-0006", etiquetas: ["retorno"] },
          { nome: "Hugo", telefone: "(10) 99777-0007", email: "hugo@exemplo.invalid" },
          { nome: "Hugo pelo e-mail", email: "HUGO@exemplo.invalid" },
        ],
      },
    ],
  },
  // ── MIA-729: quem já está na base sai da leitura do lote ────────────────
  {
    nome: "já na base: pelo principal, sem o nono dígito, pelo extra (dona viva e dona fundida) e pelo e-mail em outra caixa, duas rodadas",
    semente: jaNaBase(),
    chamadas: [
      {
        contatos: [
          { nome: "Ana Souza", telefone: "(10) 99111-0001", etiquetas: ["vip"] },
          { nome: "Bruno Lima", telefone: "(10) 99222-0002" },
          { nome: "Bia pelo extra", telefone: "(10) 99888-0008", campos: { cidade: "Cidade Exemplo" } },
          { nome: "Extra da fundida", telefone: "(10) 99333-0003" },
          { nome: "Davi Rocha", email: "DAVI.ROCHA@EXEMPLO.INVALID", etiquetas: ["retorno"] },
        ],
      },
      {
        contatos: [
          { nome: "Ana Souza", telefone: "+5510991110001", etiquetas: ["vip"] },
          { nome: "Bruno Lima", telefone: "10 9222-0002" },
          { nome: "Bia pelo extra", telefone: "(10) 9888-0008", campos: { cidade: "Cidade Exemplo" } },
          { nome: "Davi Rocha", email: "davi.rocha@exemplo.invalid", etiquetas: ["retorno"] },
        ],
      },
    ],
  },
  {
    nome: "já na base: o telefone de um contato e o e-mail de outro, nos dois modos",
    semente: jaNaBase({
      contacts: [contato("00000000-0000-4000-8000-00000000f108", { name: "Gil", phone_number: "+5510990000008", email: "gil@exemplo.invalid", email_normalized: "gil@exemplo.invalid" })],
    }),
    chamadas: [
      {
        contatos: [
          { nome: "Ana", telefone: "(10) 99111-0001", email: "davi.rocha@exemplo.invalid" },
          { nome: "Davi", telefone: "(10) 99111-0001", email: "Davi.Rocha@exemplo.invalid" },
          { nome: "Gil", telefone: "(10) 99000-0008", email: "gil@exemplo.invalid" },
        ],
      },
      { quando_ja_existe: "atualizar", contatos: [{ telefone: "(10) 99000-0008", email: "davi.rocha@exemplo.invalid" }, { email: "davi.rocha@exemplo.invalid", telefone: "(10) 99777-0007" }] },
    ],
  },
  {
    nome: "já na base: o anonimizado é recusado e o bloqueado ganha aviso, pela leitura do lote e de novo na mesma chamada",
    semente: jaNaBase(),
    chamadas: [
      {
        contatos: [
          { nome: "Anônimo", telefone: "(10) 99555-0005" },
          { nome: "Eva", telefone: "(10) 99444-0004", etiquetas: ["volta"] },
          { nome: "Eva de novo", telefone: "(10) 9444-0004", opt_out: true },
          { nome: "Anônimo de novo", telefone: "(10) 9555-0005" },
        ],
      },
    ],
  },
  {
    nome: "já na base: o mesmo contato duas vezes na chamada, com mudanças diferentes",
    semente: jaNaBase(),
    chamadas: [
      {
        contatos: [
          { telefone: "(10) 99111-0001", email: "ana.nova@exemplo.invalid", campos: { cidade: "Cidade Exemplo" } },
          { nome: "Ana Souza", telefone: "(10) 9111-0001", email: "ana.outra@exemplo.invalid", campos: { cidade: "Outra" }, etiquetas: ["vip"] },
          { nome: "Ana pelo e-mail", email: "ANA.NOVA@exemplo.invalid", sempre_atendimento_humano: true },
        ],
      },
      {
        quando_ja_existe: "atualizar",
        contatos: [
          { nome: "Ana S.", telefone: "(10) 99111-0001", campos: { cidade: "Outra" }, empresa: { cnpj: "12.345.678/0001-90", cargo: "Sócia" } },
          { nome: "Ana Souza", telefone: "(10) 99111-0001", empresa: { cnpj: "12.345.678/0001-90", cargo: "Gerente", principal: true } },
        ],
      },
    ],
  },
  {
    nome: "já na base: duas fichas da mesma pessoa, a segunda depois de um 'mais uma empresa' na primeira (o cartão muda nas duas)",
    // Os dois números do Caio são a mesma pessoa, com a Oficina no cartão e sem o vínculo
    // dela: a porta da 9034 passa o cartão das DUAS fichas para a Padaria.
    semente: jaNaBase({
      contacts: [
        contato(CAIO_1, { name: "Caio", phone_number: "+5510992220011", person_id: PESSOA_DO_CAIO, empresa_id: OFICINA, cargo: "Sócio" }),
        contato(CAIO_2, { name: "Caio", phone_number: "+5510992220012", person_id: PESSOA_DO_CAIO, empresa_id: OFICINA, cargo: "Sócio" }),
      ],
    }),
    chamadas: [
      {
        contatos: [
          { nome: "Caio", telefone: "(10) 99222-0011", empresa: { cnpj: "12.345.678/0001-90", cargo: "Contador" } },
          { nome: "Caio", telefone: "(10) 99222-0012", empresa: { nome: "Oficina Exemplo", cargo: "Sócio", papel: "decisor" } },
          { nome: "Caio", telefone: "(10) 99222-0012", empresa: { cnpj: "12.345.678/0001-90", setor: "Fiscal" } },
        ],
      },
    ],
  },
  {
    nome: "já na base: a observação igual, a diferente em 'completar' (mantém), em 'atualizar' (troca) e a mesma nota duas vezes na chamada",
    semente: jaNaBase({
      lead_notes: [
        nota("00000000-0000-4000-8000-00000000f1b1", JA_NA_BASE.PRINCIPAL, "Prefere à tarde.", "2026-01-02T00:00:00Z"),
        // A mais antiga das duas é a que vale.
        nota("00000000-0000-4000-8000-00000000f1b2", JA_NA_BASE.PRINCIPAL, "Nota mais antiga.", "2026-01-01T00:00:00Z"),
        nota("00000000-0000-4000-8000-00000000f1b3", JA_NA_BASE.SEM_O_NOVE, "De manhã."),
        { ...nota("00000000-0000-4000-8000-00000000f1b4", JA_NA_BASE.DONA_DO_EXTRA, "De outra origem."), headline: "Observação trazida de outro-crm" },
      ],
    }),
    chamadas: [
      {
        contatos: [
          { telefone: "(10) 99111-0001", observacao: "Nota mais antiga." },
          { telefone: "(10) 99222-0002", observacao: "De tarde." },
          { telefone: "(10) 99777-0007", observacao: "Primeira desta origem." },
          { telefone: "(10) 99777-0007", observacao: "Segunda, na mesma chamada." },
          { nome: "Novo", telefone: "(10) 99000-0101", observacao: "Nasce com nota." },
          { nome: "Novo", telefone: "(10) 9000-0101", observacao: "E repete na mesma chamada." },
        ],
      },
      {
        quando_ja_existe: "atualizar",
        contatos: [
          { telefone: "(10) 99111-0001", observacao: "Trocada." },
          { telefone: "(10) 99111-0001", observacao: "Trocada de novo." },
          { telefone: "(10) 99222-0002", observacao: "De manhã." },
          { telefone: "(10) 99000-0101", observacao: "Nasce com nota." },
        ],
      },
    ],
  },
  {
    nome: "já na base: o vendedor igual, outro em 'completar' (mantém) e outro em 'atualizar' (troca), duas vezes na chamada",
    semente: jaNaBase({
      contacts: [contato("00000000-0000-4000-8000-00000000f109", { name: "Hugo", phone_number: "+5510990000009", carteira_user_id: VENDEDORA })],
    }),
    preparar: comAFuncaoDoDono,
    chamadas: [
      {
        contatos: [
          { telefone: "(10) 99000-0009", vendedor_responsavel: "vendedora@exemplo.invalid" },
          { telefone: "(10) 99000-0009", vendedor_responsavel: "autor.do.token@exemplo.invalid" },
          { telefone: "(10) 99111-0001", vendedor_responsavel: "vendedora@exemplo.invalid" },
        ],
      },
      {
        quando_ja_existe: "atualizar",
        contatos: [
          { telefone: "(10) 99000-0009", vendedor_responsavel: "autor.do.token@exemplo.invalid" },
          { telefone: "(10) 9000-0009", vendedor_responsavel: "vendedora@exemplo.invalid" },
          { telefone: "(10) 99111-0001", vendedor_responsavel: "autor.do.token@exemplo.invalid" },
        ],
      },
    ],
  },
];

type Importar = typeof importarContatos;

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
    const single = consulta.single.bind(consulta);
    consulta.then = ((ok, falha) => then((r) => structuredClone(r)).then(ok, falha)) as typeof consulta.then;
    consulta.maybeSingle = (async () => structuredClone(await maybeSingle())) as typeof consulta.maybeSingle;
    consulta.single = (async () => structuredClone(await single())) as typeof consulta.single;
    return consulta;
  }) as typeof banco.cliente.from;
}

function bancoDoCenario(cenario: Cenario): BancoDaMigracao {
  const banco = organizacaoDeTeste(cenario.semente ?? {});
  devolvendoCopias(banco);
  cenario.preparar?.(banco);
  return banco;
}

/**
 * O que um caminho produziu: a resposta de cada chamada e as tabelas no fim.
 * Ids gerados e carimbos de agora diferem entre dois bancos; o resto não pode.
 */
async function rodar(cenario: Cenario, importar: Importar): Promise<string> {
  const banco = bancoDoCenario(cenario);
  const ctx = { admin: banco.cliente as never, autorUserId: AUTOR, tokenId: TOKEN, requestId: "req-equivalencia" };
  const respostas: unknown[] = [];
  for (const chamada of cenario.chamadas) {
    chamada.antes?.(banco);
    respostas.push(
      await importar(ctx, {
        organization_id: ORG,
        origem: "crm-antigo",
        contatos: chamada.contatos,
        ...(chamada.quando_ja_existe ? { quando_ja_existe: chamada.quando_ja_existe } : {}),
      }),
    );
  }
  const tabelas = Object.fromEntries(
    ["contacts", "lead_notes", "company_people", "people"].map((t) => [t, banco.tabela(t)]),
  );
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

describe("importar contatos: a leitura do lote responde igual à busca item a item", () => {
  for (const cenario of CENARIOS) {
    it(cenario.nome, async () => {
      const itemAItem = await rodar(cenario, importarContatosItemAItem);
      const peloLote = await rodar(cenario, importarContatos);
      expect(peloLote).toEqual(itemAItem);
    });
  }

  it("o instrumento mede: um cenário trocado dá resposta diferente", async () => {
    // Sem este caso, `normalizar` que apagasse tudo deixaria todo cenário igual.
    const [a, b] = [CENARIOS[0]!, CENARIOS[2]!];
    expect(await rodar(a, importarContatos)).not.toEqual(await rodar(b, importarContatos));
  });

  it("o instrumento mede: o banco do teste devolve cópias, não a linha da tabela", async () => {
    const banco = bancoDoCenario({ nome: "cópias", semente: jaNaBase(), chamadas: [] });
    const naTabela = banco.tabela("contacts").find((c) => c.id === JA_NA_BASE.PRINCIPAL)!;
    const { data: uma } = await banco.cliente.from("contacts").select("*").eq("id", JA_NA_BASE.PRINCIPAL).maybeSingle();
    const { data: lista } = await banco.cliente.from("contacts").select("*").in("id", [JA_NA_BASE.PRINCIPAL]);
    expect(uma).toEqual(naTabela);
    expect(uma).not.toBe(naTabela);
    expect(lista?.[0]).not.toBe(naTabela);
  });
});

describe("importar contatos: o que a leitura do lote economiza", () => {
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

  const LOTE = Array.from({ length: 200 }, (_, i) => ({
    nome: `Pessoa ${i + 1}`,
    telefone: `(10) 9${String(80000001 + i)}`,
    ...(i % 2 === 0 ? { email: `pessoa${i + 1}@exemplo.invalid` } : {}),
  }));

  it("contato NOVO: uma ida por item (a gravação), com as buscas do lote divididas entre os 200", async () => {
    const lote = contando(organizacaoDeTeste());
    const r = await importarContatos(lote.ctx, { organization_id: ORG, origem: "crm-antigo", contatos: LOTE });
    expect(r).toMatchObject({ criou: 200, recusou: 0 });

    const itemAItem = contando(organizacaoDeTeste());
    await importarContatosItemAItem(itemAItem.ctx, { organization_id: ORG, origem: "crm-antigo", contatos: LOTE });

    // Medido em 02/12/2026: 1,03 contra 3,5 idas por item.
    expect(lote.conta.idas / LOTE.length, `lote: ${lote.conta.idas} idas`).toBeLessThanOrEqual(1.1);
    expect(itemAItem.conta.idas / LOTE.length, `item a item: ${itemAItem.conta.idas} idas`).toBeGreaterThanOrEqual(3);
  });

  it("contato que JÁ ESTÁ na base: repetir a chamada custa a leitura do lote e quase nada mais (MIA-729)", async () => {
    // Como o invariante de volume: um quarto com observação e vendedor dono.
    const comNota = LOTE.map((c, i) => (i % 4 === 1 ? { ...c, observacao: `Treina às ${(i % 12) + 6}h.`, vendedor_responsavel: "vendedora@exemplo.invalid" } : c));
    const repetir = async (importar: Importar) => {
      const banco = organizacaoDeTeste();
      comAFuncaoDoDono(banco);
      await importar(contando(banco).ctx, { organization_id: ORG, origem: "crm-antigo", contatos: comNota });
      const segunda = contando(banco);
      const r = await importar(segunda.ctx, { organization_id: ORG, origem: "crm-antigo", contatos: comNota });
      expect(r).toMatchObject({ ja_estava: 200, recusou: 0 });
      return segunda.conta.idas / comNota.length;
    };
    const lote = await repetir(importarContatos);
    const itemAItem = await repetir(importarContatosItemAItem);
    // Medido em 08/12/2026, neste banco de teste: 0,055 pelo lote, contra 1,76 item a item.
    expect(lote, "lote, 2ª rodada").toBeLessThanOrEqual(0.1);
    expect(itemAItem, "item a item, 2ª rodada").toBeGreaterThanOrEqual(1.5);
  });

  it("a fatia de notas que volta no teto de 1.000 linhas do PostgREST conta como leitura que falhou: a chamada segue item a item", async () => {
    // As notas não têm índice único: uma fatia de 100 contatos pode passar de
    // 1.000 linhas, e o PostgREST corta sem avisar, depois de ordenar. Aqui a
    // Ana tem 1.000 notas desta origem, e a única nota do Bruno, mais nova que
    // todas, é a que o corte tira da fatia.
    const ANA = JA_NA_BASE.PRINCIPAL;
    const BRUNO = JA_NA_BASE.SEM_O_NOVE;
    const muitas = Array.from({ length: 1000 }, (_, i) =>
      nota(`00000000-0000-4000-8000-${String(400000000000 + i)}`, ANA, `Nota ${i}`, `2026-02-01T00:${String(Math.floor(i / 60)).padStart(2, "0")}:${String(i % 60).padStart(2, "0")}Z`),
    );
    const cenario: Cenario = {
      nome: "teto das notas",
      semente: jaNaBase({ lead_notes: [...muitas, nota("00000000-0000-4000-8000-00000000f1b9", BRUNO, "De manhã.", "2026-03-01T00:00:00Z")] }),
      preparar: (banco) => {
        const { from } = banco.cliente;
        banco.cliente.from = ((tabela: string) => {
          const consulta = from(tabela);
          const then = consulta.then.bind(consulta);
          // O corte do PostgREST: nenhuma resposta passa de 1.000 linhas.
          consulta.then = ((ok, falha) =>
            then((r) => (Array.isArray(r.data) ? { ...r, data: r.data.slice(0, 1000) } : r)).then(ok, falha)) as typeof consulta.then;
          return consulta;
        }) as typeof banco.cliente.from;
      },
      chamadas: [{ contatos: [{ telefone: "(10) 99111-0001", observacao: "Nota 0" }, { telefone: "(10) 99222-0002", observacao: "De manhã." }] }],
    };
    const banco = bancoDoCenario(cenario);
    const ctx = { admin: banco.cliente as never, autorUserId: AUTOR, tokenId: TOKEN, requestId: "req-teto" };
    const r = await importarContatos(ctx, { organization_id: ORG, origem: "crm-antigo", contatos: cenario.chamadas[0]!.contatos });
    // Lida cortada, a nota do Bruno sumiria e a importação gravaria uma segunda, igual.
    expect(r.itens.map((i) => i.desfecho)).toEqual(["ja_estava", "ja_estava"]);
    expect(banco.tabela("lead_notes").filter((n) => n.contact_id === BRUNO)).toHaveLength(1);
    expect(await rodar(cenario, importarContatos)).toEqual(await rodar(cenario, importarContatosItemAItem));
  });

  it("a leitura do lote que falha não derruba nada: a chamada segue item a item, com a mesma resposta", async () => {
    // O Bruno já está na base só pelo e-mail: quem o acha agora é a busca do item.
    const banco = organizacaoDeTeste({
      contacts: [contato("00000000-0000-4000-8000-00000000f080", { email: "bruno.lima@exemplo.invalid", email_normalized: "bruno.lima@exemplo.invalid" })],
    });
    const { from } = banco.cliente;
    let leiturasDoLote = 0;
    banco.cliente.from = ((tabela: string) => {
      const consulta = from(tabela);
      if (tabela !== "contacts") return consulta;
      const inOriginal = consulta.in.bind(consulta);
      // Só a leitura do lote pede `.in` em `email_normalized`: é ela que falha.
      consulta.in = ((coluna: string, valores: readonly unknown[]) => {
        if (coluna === "email_normalized") {
          leiturasDoLote += 1;
          return Object.assign(consulta, { then: (ok: (v: unknown) => unknown) => Promise.resolve({ data: null, error: { message: "falha simulada" } }).then(ok) });
        }
        return inOriginal(coluna, valores);
      }) as typeof consulta.in;
      return consulta;
    }) as typeof banco.cliente.from;
    const ctx = { admin: banco.cliente as never, autorUserId: AUTOR, tokenId: TOKEN, requestId: "req-falha" };
    const r = await importarContatos(ctx, {
      organization_id: ORG,
      origem: "crm-antigo",
      contatos: [
        { nome: "Ana Souza", telefone: "(10) 99111-0001", email: "ana.souza@exemplo.invalid" },
        { nome: "Ana", email: "ANA.SOUZA@exemplo.invalid" },
        { nome: "Bruno Lima", email: "Bruno.Lima@exemplo.invalid" },
      ],
    });
    expect(leiturasDoLote).toBe(1);
    expect(r.itens.map((i) => i.desfecho)).toEqual(["criou", "ja_estava", "atualizou"]);
    expect(r.itens[2]).toMatchObject({ id: "00000000-0000-4000-8000-00000000f080" });
    expect(banco.tabela("contacts").filter((c) => c.organization_id === ORG)).toHaveLength(2);
  });

});

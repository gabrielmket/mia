// @vitest-environment node
/**
 * FORK MIA (MIA-470) · A CÓPIA DO TITULAR SAI IGUAL DEPOIS QUE O NOSSO SAIU DO
 * COLETOR DO UPSTREAM.
 *
 * Os blocos da MIA em `lib/lgpd/export-collector.ts` (documentos e obrigações da
 * 9018, e-mail marketing da 9061/9062, histórico do assistente da 9050 a 9052,
 * traço do turno da 9047, parceiro de indicação da .98 e dados de cobrança da .99)
 * passaram para `lib/lgpd/export-collector-mia.ts`. Nenhum teste anterior passava
 * dado por essas tabelas no coletor: este é o que prova que a mudança é só de lugar.
 *
 * O esperado é FIXO (`__dourado__/lgpd-export-mia.json`) e foi gerado pela versão
 * ANTERIOR à mudança (`b6dcd6198d`, a `main` de 01/12/2026), com o MESMO banco falso
 * abaixo. Compara:
 *   - o payload inteiro, seção por seção, e a ordem das seções;
 *   - a cópia que o titular recebe (`copiaDoTitular`, Brasil e Portugal);
 *   - as cópias do parceiro e dos dados de cobrança;
 *   - cada consulta feita ao banco, na ordem (tabela, colunas, filtros, teto).
 *
 * Regenerar SÓ com decisão do dono registrada: mudar o que o titular recebe é
 * decisão de produto e de lei, não de refactor. Se este teste ficou vermelho num
 * refactor, o defeito é do refactor. (Para regenerar: `ATUALIZA_DOURADO_LGPD_MIA=1`.)
 *
 * Dado 100% fictício: Academia Alfa, Ana Exemplo, domínios `.test`.
 */
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const ORG = "00000000-0000-4000-8000-0000000a1fa0";
const ORG_CLIENTE_DO_PARCEIRO = "00000000-0000-4000-8000-0000000b2000";
const CONTATO = "00000000-0000-4000-8000-00000000a0a1";
const LEAD = "00000000-0000-4000-8000-00000000b0b1";
const CONVERSA = "00000000-0000-4000-8000-00000000c0c1";
const PARCEIRO = "00000000-0000-4000-8000-00000000d0d1";

type Linha = Record<string, unknown>;

/** O banco: cada tabela com as suas linhas. O que não está aqui volta vazio. */
const BANCO: Record<string, Linha[]> = {
  organizations: [
    { id: ORG, legal_name: "Academia Alfa Ltda", display_name: "Academia Alfa", cnpj: "00.000.000/0001-00", country: null, timezone: "America/Sao_Paulo", dpo_email: null, created_at: "2026-01-10T10:00:00.000Z" },
    { id: ORG_CLIENTE_DO_PARCEIRO, legal_name: "Estúdio Beta Ltda", display_name: "Estúdio Beta", created_at: "2026-02-01T10:00:00.000Z" },
  ],
  contacts: [
    { id: CONTATO, organization_id: ORG, name: "Ana Exemplo", display_name: "Ana", email: "ana@exemplo.test", phone_number: "+5511900000001", is_blocked: false, is_anonymized: false, tags: [], custom_fields: {}, created_at: "2026-03-01T12:00:00.000Z" },
  ],
  conversations: [
    { id: CONVERSA, organization_id: ORG, contact_id: CONTATO, created_at: "2026-03-01T12:05:00.000Z" },
  ],
  crm_leads: [
    { id: LEAD, organization_id: ORG, contact_id: CONTATO, title: "Plano anual", status: "open", value_cents: 120000, currency: "BRL", created_at: "2026-03-02T09:00:00.000Z" },
  ],
  // ── 9018: documentos e obrigações ─────────────────────────────────────────
  mia_obrigacoes: [
    { id: "ob-1", organization_id: ORG, nome: "Atestado médico", categoria: "documento", lead_id: null, contact_id: CONTATO, quem_entrega: "cliente", recorrencia: "anual", pedido_em: "2026-03-03T10:00:00.000Z", prazo_em: "2026-03-10T10:00:00.000Z", recebido_em: "2026-03-05T10:00:00.000Z", valido_ate: "2027-03-05", proxima_em: null, feita_em: null, ciclo: 2, arquivo_nome: "atestado.pdf", arquivo_mime: "application/pdf", observacao: "Liberada para musculação", created_at: "2026-03-03T10:00:00.000Z" },
    { id: "ob-2", organization_id: ORG, nome: "Contrato assinado", categoria: "documento", lead_id: LEAD, contact_id: null, quem_entrega: "cliente", recorrencia: "unica", pedido_em: null, prazo_em: null, recebido_em: null, valido_ate: null, proxima_em: null, feita_em: null, ciclo: 1, arquivo_nome: null, arquivo_mime: null, observacao: null, created_at: "2026-03-04T10:00:00.000Z" },
    { id: "ob-3", organization_id: ORG, nome: "Avaliação física", categoria: "atividade", lead_id: LEAD, contact_id: CONTATO, quem_entrega: "equipe", recorrencia: "mensal", pedido_em: null, prazo_em: null, recebido_em: null, valido_ate: null, proxima_em: "2026-04-01T10:00:00.000Z", feita_em: "2026-03-06T10:00:00.000Z", ciclo: 1, arquivo_nome: null, arquivo_mime: null, observacao: null, created_at: "2026-03-03T11:00:00.000Z" },
  ],
  mia_obrigacoes_ciclos: [
    { organization_id: ORG, obrigacao_id: "ob-1", ciclo: 1, como: "recebido", pedido_em: "2025-03-03T10:00:00.000Z", recebido_em: "2025-03-04T10:00:00.000Z", valido_ate: "2026-03-04", proxima_em: null, feita_em: null, arquivo_nome: "atestado-2025.pdf", encerrado_em: "2026-03-05T10:00:00.000Z" },
    { organization_id: ORG, obrigacao_id: "ob-3", ciclo: 1, como: "feito", pedido_em: null, recebido_em: null, valido_ate: null, proxima_em: null, feita_em: "2026-02-06T10:00:00.000Z", arquivo_nome: null, encerrado_em: "2026-03-06T10:00:00.000Z" },
  ],
  mia_obrigacoes_propostas: [
    { organization_id: ORG, contact_id: CONTATO, obrigacao_id: "ob-1", arquivo_nome: "foto-atestado.jpg", situacao: "aceita", created_at: "2026-03-05T09:00:00.000Z", decidida_em: "2026-03-05T10:00:00.000Z" },
  ],
  // ── 9061 e 9062: e-mail marketing ─────────────────────────────────────────
  mia_email_destinatarios: [
    { id: "env-1", organization_id: ORG, contact_id: CONTATO, campanha_id: "camp-1", email: "ana@exemplo.test", status: "entregue", motivo: null, enviado_em: "2026-04-01T10:00:00.000Z", entregue_em: "2026-04-01T10:00:05.000Z", rejeitado_em: null, rejeicao_tipo: null, reclamacao_em: null, primeira_abertura_em: "2026-04-01T11:00:00.000Z", aberturas: 3, descadastrado_em: null, created_at: "2026-04-01T09:59:00.000Z" },
    { id: "env-2", organization_id: ORG, contact_id: CONTATO, campanha_id: "camp-2", email: "ana@exemplo.test", status: "descadastrado", motivo: null, enviado_em: "2026-05-01T10:00:00.000Z", entregue_em: "2026-05-01T10:00:04.000Z", rejeitado_em: null, rejeicao_tipo: null, reclamacao_em: null, primeira_abertura_em: null, aberturas: 0, descadastrado_em: "2026-05-02T08:00:00.000Z", created_at: "2026-05-01T09:59:00.000Z" },
  ],
  mia_email_campanhas: [
    { id: "camp-1", organization_id: ORG, nome: "Volta às aulas", assunto: "Sua matrícula com desconto" },
    { id: "camp-2", organization_id: ORG, nome: "Aulão de sábado", assunto: "Vem treinar com a gente" },
  ],
  mia_email_cliques: [
    { organization_id: ORG, destinatario_id: "env-1", link_id: "lnk-1", clicado_em: "2026-04-01T11:01:00.000Z", robo: false },
    { organization_id: ORG, destinatario_id: "env-1", link_id: "lnk-2", clicado_em: "2026-04-01T10:00:06.000Z", robo: true },
    { organization_id: ORG, destinatario_id: "env-2", link_id: "lnk-1", clicado_em: "2026-05-01T12:00:00.000Z", robo: false },
  ],
  mia_email_links: [
    { id: "lnk-1", organization_id: ORG, url: "https://academia-alfa.test/matricula" },
    { id: "lnk-2", organization_id: ORG, url: "https://academia-alfa.test/robo" },
  ],
  mia_email_consentimentos: [
    { organization_id: ORG, contact_id: CONTATO, tipo: "aceite", ocorrido_em: "2026-03-01T12:10:00.000Z", origem: "formulario", versao_do_texto: "v1", texto_aceito: "Quero receber novidades", aceitou_medicao: true, evidencia: "ip:203.0.113.10", registrado_pelo: "titular" },
    { organization_id: ORG, contact_id: CONTATO, tipo: "recusa", ocorrido_em: "2026-05-02T08:00:00.000Z", origem: "link_descadastro", versao_do_texto: null, texto_aceito: null, aceitou_medicao: null, evidencia: null, registrado_pelo: "titular" },
  ],
  // ── 9050 a 9052: o assistente da MIA ──────────────────────────────────────
  mia_assistente_citacoes: [
    { organization_id: ORG, contact_id: CONTATO, mensagem_id: "am-2" },
    { organization_id: ORG, contact_id: CONTATO, mensagem_id: "am-1" },
    { organization_id: ORG, contact_id: CONTATO, mensagem_id: "am-2" },
  ],
  mia_assistente_mensagens: [
    { id: "am-1", organization_id: ORG, tipo: "pergunta", texto: "Quem é a Ana Exemplo?", tela: "/app/contatos", created_at: "2026-04-10T10:00:00.000Z" },
    { id: "am-2", organization_id: ORG, tipo: "resposta", texto: "A Ana Exemplo é aluna do plano anual.", tela: "/app/contatos", created_at: "2026-04-10T10:00:03.000Z" },
    { id: "am-3", organization_id: ORG, tipo: "pergunta", texto: "Mensagem que não cita a titular", tela: null, created_at: "2026-04-10T11:00:00.000Z" },
  ],
  // ── 9047: o traço do turno ───────────────────────────────────────────────
  agent_turn_traces: [
    { id: "tr-1", organization_id: ORG, contact_id: CONTATO, conversation_id: CONVERSA, is_dry_run: false, created_at: "2026-03-01T12:06:00.000Z", agent_id: "ag-1", model: "modelo-ficticio", status: "ok", abort_reason: null, error_message: null, messages_sent: 2, ferramentas: [{ nome: "crm_buscar", erro: null }] },
    { id: "tr-2", organization_id: ORG, contact_id: null, conversation_id: CONVERSA, is_dry_run: false, created_at: "2026-03-01T12:01:00.000Z", agent_id: "ag-1", model: "modelo-ficticio", status: "erro", abort_reason: "timeout", error_message: "tempo esgotado", messages_sent: 0, ferramentas: [] },
    { id: "tr-3", organization_id: ORG, contact_id: CONTATO, conversation_id: CONVERSA, is_dry_run: true, created_at: "2026-03-01T12:07:00.000Z", agent_id: "ag-1", model: "modelo-ficticio", status: "ok", abort_reason: null, error_message: null, messages_sent: 1, ferramentas: [] },
  ],
  ai_agent_runs: [
    { id: "run-1", organization_id: ORG, contact_id: CONTATO, conversation_id: CONVERSA, tool_calls: [], created_at: "2026-03-01T12:06:00.000Z", status: "completed", abort_reason: null, steps_count: 2, started_at: "2026-03-01T12:06:00.000Z", completed_at: "2026-03-01T12:06:09.000Z" },
  ],
  // ── .98: o parceiro de indicação ─────────────────────────────────────────
  mia_parceiros: [
    { id: PARCEIRO, nome: "Bruno Parceiro", tipo_documento: "cpf", documento: "000.000.000-00", email: "bruno@parceiro.test", chave_pix: "bruno@parceiro.test", comissao_pct: 20, comissao_meses: 12, comissao_setup_pct: 10, ativo: true, anonimizado_em: null, created_at: "2026-01-05T10:00:00.000Z" },
  ],
  mia_cupons: [
    { parceiro_id: PARCEIRO, codigo: "BRUNO20", beneficio: "desconto", valor: 20, meses: 3, setup_tipo: null, setup_valor: null, vale_ate: null, comissao_pct: 20, ativo: true, created_at: "2026-01-06T10:00:00.000Z" },
  ],
  mia_cupom_da_empresa: [
    { parceiro_id: PARCEIRO, organization_id: ORG_CLIENTE_DO_PARCEIRO, codigo: "BRUNO20", aplicado_em: "2026-02-01T10:00:00.000Z", comissao_pct: 20, comissao_meses: 12, termos_fixados_em: null, primeira_mensalidade_em: null },
  ],
  cobranca_assinaturas: [{ organization_id: ORG_CLIENTE_DO_PARCEIRO, plano_id: "plano-1" }],
  cobranca_planos: [{ id: "plano-1", nome: "Essencial" }],
  mia_comissoes: [
    { parceiro_id: PARCEIRO, tipo: "mensalidade", pago_em: "2026-03-01", competencia: "2026-03", valor_pago_cents: 19900, aliquota_pct: 6, imposto_cents: 1194, taxa_cents: 199, liquido_cents: 18507, comissao_pct: 20, comissao_cents: 3701, organization_id: ORG_CLIENTE_DO_PARCEIRO },
    { parceiro_id: PARCEIRO, tipo: "ajuste", pago_em: "2026-03-15", competencia: "2026-03", valor_pago_cents: 0, aliquota_pct: 0, imposto_cents: 0, taxa_cents: 0, liquido_cents: 0, comissao_pct: 0, comissao_cents: -100, organization_id: null },
  ],
  mia_repasses: [
    { parceiro_id: PARCEIRO, competencia: "2026-03", total_cents: 3601, fechado_em: "2026-04-01T10:00:00.000Z", extrato_enviado_em: "2026-04-02T10:00:00.000Z", anexo_path: "parceiros/p1/2026-03.pdf", anexo_nome: "nota-2026-03.pdf", anexo_em: "2026-04-03T10:00:00.000Z", pago_em: "2026-04-05T10:00:00.000Z" },
    { parceiro_id: PARCEIRO, competencia: "2026-04", total_cents: 0, fechado_em: null, extrato_enviado_em: null, anexo_path: null, anexo_nome: null, anexo_em: null, pago_em: null },
  ],
  // ── .99: os dados de cobrança da empresa cliente ─────────────────────────
  mia_dados_fiscais: [
    { organization_id: ORG, tipo: "pj", documento: "00.000.000/0001-00", razao_social: "Academia Alfa Ltda", cep: "01000-000", logradouro: "Rua Exemplo", numero: "10", complemento: null, bairro: "Centro", cidade: "São Paulo", uf: "SP", inscricao_municipal: null, inscricao_estadual: null, telefone: "+5511900000002", asaas_sincronizado_em: "2026-01-11T10:00:00.000Z", created_at: "2026-01-10T10:00:00.000Z", updated_at: "2026-01-11T10:00:00.000Z" },
  ],
  mia_pagamento_inicial: [
    { organization_id: ORG, modo: "cartao", situacao: "pago", forma: "cartao", valor_cents: 19900, primeira_cobranca_em: "2026-01-10", vence_em: "2026-01-10", cartao_final: "4242", cartao_bandeira: "visa", cartao_recusas: 0, cartao_recusado_em: null, cartao_recorrente: true, gerada_em: "2026-01-10T10:00:00.000Z", pago_em: "2026-01-10T10:01:00.000Z", forma_paga: "cartao", lembrete_enviado_em: null, created_at: "2026-01-10T10:00:00.000Z" },
  ],
  mia_cartao_das_mensalidades: [
    { organization_id: ORG, cartao_final: "4242", cartao_bandeira: "visa", trocado_em: null },
  ],
  mia_nota_da_assinatura: [{ organization_id: ORG, configurada_em: "2026-01-12T10:00:00.000Z" }],
};

/** Cada consulta feita, como texto: tabela e a cadeia de chamadas, na ordem. */
const CONSULTAS: string[] = [];

function casaFiltroOr(linha: Linha, expr: string): boolean {
  // `contact_id.eq.X,conversation_id.in.(a,b)` — o que o coletor usa.
  const partes = expr.match(/[a-z_]+\.(?:eq\.[^,]+|in\.\([^)]*\))/g) ?? [];
  return partes.some((p) => {
    const [coluna, op, ...resto] = p.split(".");
    const valor = resto.join(".");
    if (op === "eq") return String(linha[coluna!]) === valor;
    return valor.slice(1, -1).split(",").includes(String(linha[coluna!]));
  });
}

function consulta(tabela: string): unknown {
  const registro: string[] = [tabela];
  CONSULTAS.push("");
  const posicao = CONSULTAS.length - 1;
  const anota = (s: string) => {
    registro.push(s);
    CONSULTAS[posicao] = registro.join(" | ");
  };
  anota("from");
  let linhas = [...(BANCO[tabela] ?? [])];
  let colunas: string[] | null = null;
  let fatia: [number, number] | null = null;
  let teto: number | null = null;
  const projeta = (l: Linha): Linha =>
    colunas === null || colunas.includes("*")
      ? { ...l }
      : Object.fromEntries(colunas.map((c) => [c, l[c] ?? null]));
  const resultado = () => {
    let saida = linhas;
    if (fatia) saida = saida.slice(fatia[0], fatia[1] + 1);
    if (teto !== null) saida = saida.slice(0, teto);
    return saida.map(projeta);
  };
  const q: Record<string, unknown> = new Proxy(
    {},
    {
      get(_, prop: string) {
        if (prop === "then") {
          return (ok: (v: unknown) => unknown, erro: (e: unknown) => unknown) => {
            const dados = resultado();
            return Promise.resolve({ data: dados, error: null, count: dados.length }).then(ok, erro);
          };
        }
        if (prop === "maybeSingle" || prop === "single") {
          return async () => {
            anota(prop);
            return { data: resultado()[0] ?? null, error: null };
          };
        }
        return (...args: unknown[]) => {
          anota(`${prop}(${JSON.stringify(args)})`);
          if (prop === "select" && typeof args[0] === "string") {
            colunas = args[0].split(",").map((c) => c.trim());
          } else if (prop === "eq") {
            const [c, v] = args as [string, unknown];
            linhas = linhas.filter((l) => l[c] === v);
          } else if (prop === "in") {
            const [c, vs] = args as [string, unknown[]];
            linhas = linhas.filter((l) => vs.includes(l[c]));
          } else if (prop === "or") {
            linhas = linhas.filter((l) => casaFiltroOr(l, String(args[0])));
          } else if (prop === "order") {
            const [c, opcoes] = args as [string, { ascending?: boolean } | undefined];
            const sobe = opcoes?.ascending !== false;
            linhas = [...linhas].sort((a, b) => {
              const x = String(a[c] ?? "");
              const y = String(b[c] ?? "");
              return (x < y ? -1 : x > y ? 1 : 0) * (sobe ? 1 : -1);
            });
          } else if (prop === "limit") {
            teto = Number(args[0]);
          } else if (prop === "range") {
            fatia = [Number(args[0]), Number(args[1])];
          }
          return q;
        };
      },
    },
  );
  return q;
}

const ADMIN = {
  from: consulta,
  rpc: async (nome: string) => {
    CONSULTAS.push(`rpc | ${nome}`);
    return { data: null, error: null };
  },
  storage: {
    from: (balde: string) => ({
      createSignedUrl: async (caminho: string, validade: number) => {
        CONSULTAS.push(`storage | ${balde} | ${caminho} | ${validade}`);
        return { data: { signedUrl: `https://armazem.test/${balde}/${caminho}?validade=${validade}` }, error: null };
      },
    }),
  },
};

vi.mock("@sentry/nextjs", () => ({ captureMessage: vi.fn(), captureException: vi.fn() }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/lib/env", () => ({ env: { NEXT_PUBLIC_APP_URL: "https://crm.test" } }));
vi.mock("@/lib/instalacao/config", () => ({ valorDaInstalacao: async () => ({ valor: "" }) }));
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ADMIN }));

import { copiaDoTitular } from "@/lib/lgpd/copia-do-titular";
import {
  collectExportData,
  exportarDadosDeCobrancaDaEmpresa,
  exportarDadosDoParceiro,
} from "@/lib/lgpd/export-collector";
import type { SupabaseClient } from "@supabase/supabase-js";

const CAMINHO_DO_DOURADO = join(__dirname, "__dourado__", "lgpd-export-mia.json");

interface Saida {
  ordem_das_secoes: string[];
  payload: Record<string, unknown>;
  copia_do_titular_br: unknown;
  copia_do_titular_pt: unknown;
  parceiro: unknown;
  dados_de_cobranca: unknown;
  consultas: { titular: string[]; parceiro: string[]; dados_de_cobranca: string[] };
}

/** Ida e volta por JSON: é o que o `data.json` leva (sem `undefined`, sem protótipo). */
const comoJson = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

let atual: Saida;

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-01T12:00:00.000Z"));

  CONSULTAS.length = 0;
  const payload = await collectExportData({
    organizationId: ORG,
    requestId: "req-alfa-1",
    contactId: CONTATO,
    externalCustomerId: null,
  });
  const consultasDoTitular = [...CONSULTAS];

  CONSULTAS.length = 0;
  const parceiro = await exportarDadosDoParceiro(ADMIN as unknown as SupabaseClient, PARCEIRO);
  const consultasDoParceiro = [...CONSULTAS];

  CONSULTAS.length = 0;
  const cobranca = await exportarDadosDeCobrancaDaEmpresa(ADMIN as unknown as SupabaseClient, ORG);
  const consultasDaCobranca = [...CONSULTAS];

  atual = comoJson({
    ordem_das_secoes: Object.keys(payload),
    payload: payload as unknown as Record<string, unknown>,
    copia_do_titular_br: copiaDoTitular(payload, "BR"),
    copia_do_titular_pt: copiaDoTitular(payload, "PT"),
    parceiro,
    dados_de_cobranca: cobranca,
    consultas: { titular: consultasDoTitular, parceiro: consultasDoParceiro, dados_de_cobranca: consultasDaCobranca },
  });

  if (process.env.ATUALIZA_DOURADO_LGPD_MIA === "1") {
    mkdirSync(join(__dirname, "__dourado__"), { recursive: true });
    writeFileSync(CAMINHO_DO_DOURADO, `${JSON.stringify(atual, null, 2)}\n`);
  }
});

afterAll(() => {
  vi.useRealTimers();
});

function dourado(): Saida {
  expect(existsSync(CAMINHO_DO_DOURADO), "o dourado sumiu: ele é a versão de ANTES da mudança").toBe(true);
  return JSON.parse(readFileSync(CAMINHO_DO_DOURADO, "utf8")) as Saida;
}

describe("LGPD: a cópia do titular sai igual com o nosso fora do coletor (MIA-470)", () => {
  it("CONTROLE: o banco falso alimentou cada seção da MIA (senão compara vazio com vazio)", () => {
    const p = atual.payload as Record<string, unknown[]>;
    expect(p.obrigacoes).toHaveLength(3);
    expect(p.emails_de_marketing).toHaveLength(2);
    expect(p.consentimentos_de_email).toHaveLength(2);
    expect(p.assistente_da_mia).toHaveLength(2);
    expect(p.tracos_do_turno).toHaveLength(2);
    expect(atual.parceiro).not.toBeNull();
    expect(atual.dados_de_cobranca).not.toBeNull();
  });

  it("as seções saem na mesma ordem", () => {
    expect(atual.ordem_das_secoes).toEqual(dourado().ordem_das_secoes);
  });

  describe("o payload, seção por seção", () => {
    const esperado = existsSync(CAMINHO_DO_DOURADO) ? dourado().payload : {};
    for (const secao of Object.keys(esperado)) {
      it(secao, () => {
        expect(atual.payload[secao]).toEqual(esperado[secao]);
      });
    }
  });

  it("a cópia do titular (Brasil) é a mesma, byte a byte", () => {
    expect(JSON.stringify(atual.copia_do_titular_br, null, 2)).toBe(JSON.stringify(dourado().copia_do_titular_br, null, 2));
  });

  it("a cópia do titular (Portugal) é a mesma, byte a byte", () => {
    expect(JSON.stringify(atual.copia_do_titular_pt, null, 2)).toBe(JSON.stringify(dourado().copia_do_titular_pt, null, 2));
  });

  it("a cópia do parceiro (.98) é a mesma, byte a byte", () => {
    expect(JSON.stringify(atual.parceiro, null, 2)).toBe(JSON.stringify(dourado().parceiro, null, 2));
  });

  it("a cópia dos dados de cobrança (.99) é a mesma, byte a byte", () => {
    expect(JSON.stringify(atual.dados_de_cobranca, null, 2)).toBe(JSON.stringify(dourado().dados_de_cobranca, null, 2));
  });

  it("as consultas ao banco são as mesmas, na mesma ordem", () => {
    const d = dourado().consultas;
    expect(atual.consultas.titular).toEqual(d.titular);
    expect(atual.consultas.parceiro).toEqual(d.parceiro);
    expect(atual.consultas.dados_de_cobranca).toEqual(d.dados_de_cobranca);
  });
});

/**
 * FORK MIA (D15, MIA-782) — O REGISTRO DO CONSENTIMENTO DE E-MAIL vem antes do
 * contato liberado, e a leitura que falha não vira `consent` vazio.
 *
 *   importação / ficha   o registro em `mia_email_consentimentos` grava ANTES do
 *                        `consent`: registro que falha deixa o contato como
 *                        estava, e a segunda rodada da planilha grava o registro
 *                        (antes, contava o contato em `ja_estavam` para sempre)
 *   recusa               a supressão e o `consent` valem; o registro que falha
 *                        vai para o log, sem lançar
 *   página               a leitura do contato que falha para tudo antes de
 *                        qualquer gravação: a recusa de marketing do WhatsApp
 *                        (`consent.marketing.declined_at`) nunca some por isso
 *   um clique (D16)      a leitura que falha no primeiro clique deixa a
 *                        supressão sem a recusa no `consent`; a repetição grava
 *                        a recusa e o registro uma vez só (antes, parava porque
 *                        a supressão já existia e a prova nunca entrava)
 *
 * A falha vem de um envoltório no próprio teste (o da M6): `from(tabela)`
 * devolve `{ data: null, error }` na operação escolhida. Nenhum dado de gente
 * real: empresa fictícia, endereços `@exemplo.invalid`.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { bancoEmMemoria, type Linha } from "@/tests/helpers/banco-em-memoria";

const estado = vi.hoisted(() => ({ cliente: null as unknown }));

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => estado.cliente }));
vi.mock("@/lib/audit", () => ({
  audit: vi.fn(async () => undefined),
  auditForOrganizations: vi.fn(async () => undefined),
  isServiceRoleConfigured: () => true,
  hashEmail: (e: string) => e,
}));
vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock("@/lib/auth/rate-limit", () => ({ authRateLimited: vi.fn(async () => false) }));

const preferenciasRota =
  await import("@/app/api/v1/webhooks/email-marketing/preferencias/[token]/route");
const descadastroRota =
  await import("@/app/api/v1/webhooks/email-marketing/descadastro/[token]/route");
const { audit } = await import("@/lib/audit");
const { importarAceites, registrarAceite, registrarRecusa } =
  await import("@/lib/email-marketing/consentimentos");
const { descadastrar, resolverQuemRecebe, voltarAReceberPeloTitular } =
  await import("@/lib/email-marketing/preferencias");
const { consentimentoVigente, lerConsentimentoDeEmail, recusouMarketing } =
  await import("@/lib/email-marketing/consentimento");
const { assinarToken } = await import("@/lib/email-marketing/token");
const { hashDoEmail } = await import("@/lib/email-marketing/endereco");
const { logger } = await import("@/lib/logger");

const ORG = "0a000000-0000-4000-8000-000000000782";
const CAMPANHA = "0c000000-0000-4000-8000-000000000782";
const DEST = "0d000000-0000-4000-8000-000000000782";
const CONTATO = "0e000000-0000-4000-8000-000000000782";
const EMAIL = "aluna@exemplo.invalid";
const EMPRESA = "Academia Alfa";

/** A recusa de marketing do WhatsApp e um aceite de e-mail antigo, já recusado. */
const CONSENT_COM_RECUSA_DO_WHATSAPP = {
  marketing: { declined_at: "2026-09-01T10:00:00.000Z" },
  email_marketing: {
    granted_at: "2026-08-01T10:00:00.000Z",
    source: "Formulário do site",
    version: "padrao-v1",
    evidence: "Envio do formulário",
    measurement: true,
    registered_by: null,
    registered_by_kind: "importacao",
    declined_at: "2026-10-20T10:00:00.000Z",
  },
};

/** Um aceite de e-mail vigente, sem recusa nenhuma. */
const CONSENT_COM_ACEITE = {
  email_marketing: {
    granted_at: "2026-08-01T10:00:00.000Z",
    source: "Formulário do site",
    version: "padrao-v1",
    evidence: "Envio do formulário",
    measurement: true,
    registered_by: null,
    registered_by_kind: "importacao",
    declined_at: null,
  },
};

const supressaoDeDescadastro = (): Linha => ({
  id: "s1",
  organization_id: ORG,
  recipient_address_hash: hashDoEmail(EMAIL),
  tipo_de_endereco: "email",
  motivo: "descadastro",
  created_at: "2026-10-20T10:00:00Z",
  reason: "Página de preferências",
});

function montar(opcoes: { consent?: unknown; supressao?: Linha[] } = {}) {
  const banco = bancoEmMemoria(
    {
      organizations: [
        {
          id: ORG,
          display_name: EMPRESA,
          legal_name: `${EMPRESA} LTDA`,
          cnpj: null,
          timezone: "America/Sao_Paulo",
          privacy_policy_url: null,
          demonstracao: false,
          status: "active",
          settings: {},
        },
      ],
      mia_email_campanhas: [{ id: CAMPANHA, organization_id: ORG, nome: "Aulas de dezembro" }],
      mia_email_destinatarios: [
        {
          id: DEST,
          organization_id: ORG,
          campanha_id: CAMPANHA,
          contact_id: CONTATO,
          email: EMAIL,
          email_hash: hashDoEmail(EMAIL),
          status: "entregue",
          ses_message_id: "ses-782",
          enviado_em: "2026-11-26T15:00:00Z",
          descadastrado_em: null,
        },
      ],
      contacts: [
        {
          id: CONTATO,
          organization_id: ORG,
          email: EMAIL,
          email_normalized: EMAIL,
          is_anonymized: false,
          consent: structuredClone(opcoes.consent ?? {}),
        },
      ],
      campaign_suppressions: opcoes.supressao ?? [],
    },
    {
      // O banco de verdade apaga só com a GUC do titular (9064); aqui, o efeito.
      fn_mia_email_voltar_a_receber: (args, db) => {
        const antes = (db.campaign_suppressions ?? []).length;
        db.campaign_suppressions = (db.campaign_suppressions ?? []).filter(
          (s) =>
            !(
              s.organization_id === args.p_org &&
              s.recipient_address_hash === args.p_hash &&
              s.motivo !== "rejeicao"
            ),
        );
        return { data: antes - db.campaign_suppressions.length, error: null };
      },
    },
  );
  estado.cliente = banco.cliente;
  return banco;
}

type Banco = ReturnType<typeof montar>;
type Operacao = "select" | "insert" | "update" | "upsert" | "delete";

/**
 * O cliente do banco com UMA operação falhando: `from(tabela).<op>(...)` devolve
 * `{ data: null, error: { message: "tempo esgotado" } }` e não toca a tabela.
 * Conta as escritas pedidas (as que falharam também).
 */
function comFalha(banco: Banco, falha: { tabela: string; op: Operacao }) {
  const pedidas: Array<{ tabela: string; op: Operacao }> = [];
  const resposta = { data: null, error: { message: "tempo esgotado" }, count: null };
  const cadeiaQueFalha = (): unknown => {
    const c: unknown = new Proxy(
      {},
      {
        get: (_alvo, k) => {
          if (k === "then")
            return (ok: (v: unknown) => unknown, erro?: (e: unknown) => unknown) =>
              Promise.resolve(resposta).then(ok, erro);
          if (k === "maybeSingle" || k === "single") return async () => resposta;
          return () => c;
        },
      },
    );
    return c;
  };
  const operacoes = new Set<string>(["select", "insert", "update", "upsert", "delete"]);
  const cliente = {
    ...banco.cliente,
    from: (tabela: string) => {
      const q = banco.cliente.from(tabela) as unknown as Record<string, unknown>;
      return new Proxy(q, {
        get: (alvo, k) => {
          if (typeof k === "string" && operacoes.has(k)) {
            return (...args: unknown[]) => {
              const op = k as Operacao;
              if (op !== "select") pedidas.push({ tabela, op });
              if (falha.tabela === tabela && falha.op === op) return cadeiaQueFalha();
              return (alvo[k] as (...a: unknown[]) => unknown)(...args);
            };
          }
          return alvo[k as string];
        },
      });
    },
  };
  return { cliente: cliente as never, pedidas };
}

const consentDoContato = (b: Banco) =>
  b.tabela("contacts").find((c) => c.id === CONTATO)?.consent as Record<string, unknown>;
const registros = (b: Banco) => b.tabela("mia_email_consentimentos");
const supressoes = (b: Banco) => b.tabela("campaign_suppressions");
const voltouPeloBanco = (b: Banco) =>
  b.chamadasRpc.filter((c) => c.nome === "fn_mia_email_voltar_a_receber").length;

const LINHA = { email: EMAIL, data: "2026-10-01", origem: "Ficha de matrícula" };
const importar = (cliente: unknown) =>
  importarAceites(cliente as never, {
    organizationId: ORG,
    linhas: [LINHA],
    registradoPor: null,
    porta: "importacao",
    empresaNome: EMPRESA,
  });

const tokenDoDestinatario = () => assinarToken({ k: "d", o: ORG, r: DEST });
async function quemRecebe(b: Banco) {
  const q = await resolverQuemRecebe(b.cliente as never, tokenDoDestinatario());
  if (!q) throw new Error("o token do teste não resolveu");
  return q;
}

beforeEach(() => {
  vi.mocked(logger.error).mockClear();
  vi.mocked(audit).mockClear();
});

describe("importação de aceites: o registro grava antes do contato liberado", () => {
  it("⭐ o registro falha: lança, o contato continua sem aceite, e a segunda rodada grava o registro", async () => {
    const b = montar();
    const f = comFalha(b, { tabela: "mia_email_consentimentos", op: "insert" });

    await expect(importar(f.cliente)).rejects.toThrow("registro do aceite da linha 1");
    expect(consentDoContato(b).email_marketing).toBeUndefined();
    expect(f.pedidas.filter((p) => p.tabela === "contacts")).toEqual([]);
    expect(registros(b)).toHaveLength(0);

    // A armadilha fechada: com o banco bom, a mesma planilha grava o registro.
    const r = await importar(b.cliente);
    expect(r).toMatchObject({ gravadas: 1, ja_estavam: 0 });
    expect(registros(b)).toHaveLength(1);
    expect(consentimentoVigente(consentDoContato(b))).toBe(true);
  });

  it("o `consent` falha depois do registro: lança; a segunda rodada libera, com dois registros iguais", async () => {
    const b = montar();
    const f = comFalha(b, { tabela: "contacts", op: "update" });

    await expect(importar(f.cliente)).rejects.toThrow("consentimento da linha 1");
    expect(registros(b)).toHaveLength(1);
    expect(consentDoContato(b).email_marketing).toBeUndefined();

    const r = await importar(b.cliente);
    expect(r).toMatchObject({ gravadas: 1, ja_estavam: 0 });
    expect(consentimentoVigente(consentDoContato(b))).toBe(true);
    // O comportamento aceito: o registro repetido é só história a mais.
    const [a, c] = registros(b).map(({ id: _id, created_at: _c, ...resto }) => resto);
    expect(registros(b)).toHaveLength(2);
    expect(a).toEqual(c);
  });
});

describe("na ficha do contato", () => {
  it("o registro do aceite falha: `registrarAceite` lança e o `consent` não muda", async () => {
    const b = montar({ consent: CONSENT_COM_RECUSA_DO_WHATSAPP });
    const f = comFalha(b, { tabela: "mia_email_consentimentos", op: "insert" });

    await expect(
      registrarAceite(f.cliente, {
        organizationId: ORG,
        contactId: CONTATO,
        origem: "Conversa no balcão",
        quando: "2026-11-30T12:00:00Z",
        evidencia: "print da conversa de 30/11",
        porta: "ficha",
        registradoPor: null,
        empresaNome: EMPRESA,
      }),
    ).rejects.toThrow("registro do consentimento");
    expect(consentDoContato(b)).toEqual(CONSENT_COM_RECUSA_DO_WHATSAPP);
    expect(f.pedidas.filter((p) => p.tabela === "contacts")).toEqual([]);
  });

  it("o registro da recusa falha: `registrarRecusa` não lança, a supressão e a recusa valem, e o log avisa", async () => {
    const b = montar({ consent: CONSENT_COM_ACEITE });
    const f = comFalha(b, { tabela: "mia_email_consentimentos", op: "insert" });

    await expect(
      registrarRecusa(f.cliente, {
        organizationId: ORG,
        contactId: CONTATO,
        canal: "Pediu pelo WhatsApp",
        porta: "ficha",
        registradoPor: null,
      }),
    ).resolves.toEqual({ registrado: true });
    expect(supressoes(b)).toHaveLength(1);
    expect(lerConsentimentoDeEmail(consentDoContato(b))?.declined_at).toBeTruthy();
    expect(registros(b)).toHaveLength(0);
    expect(logger.error).toHaveBeenCalledTimes(1);
    expect(logger.error).toHaveBeenCalledWith(
      "[email-marketing] registro da recusa não gravado",
      expect.objectContaining({ organization_id: ORG, contact_id: CONTATO }),
    );
  });
});

describe("voltar a receber pela página de preferências", () => {
  it("⭐ a leitura do contato falha: lança antes de gravar; a supressão e a recusa do WhatsApp ficam", async () => {
    const b = montar({
      consent: CONSENT_COM_RECUSA_DO_WHATSAPP,
      supressao: [supressaoDeDescadastro()],
    });
    const q = await quemRecebe(b);
    const f = comFalha(b, { tabela: "contacts", op: "select" });

    await expect(voltarAReceberPeloTitular(f.cliente, q)).rejects.toThrow(
      "não consegui ler o contato",
    );
    expect(supressoes(b)).toHaveLength(1);
    expect(voltouPeloBanco(b)).toBe(0);
    expect(consentDoContato(b)).toEqual(CONSENT_COM_RECUSA_DO_WHATSAPP);
    expect(registros(b)).toHaveLength(0);
    expect(f.pedidas).toEqual([]);
  });

  it("o registro do aceite falha: lança; a supressão continua e o `consent` não muda", async () => {
    const b = montar({
      consent: CONSENT_COM_RECUSA_DO_WHATSAPP,
      supressao: [supressaoDeDescadastro()],
    });
    const q = await quemRecebe(b);
    const f = comFalha(b, { tabela: "mia_email_consentimentos", op: "insert" });

    await expect(voltarAReceberPeloTitular(f.cliente, q)).rejects.toThrow(
      "registro do consentimento",
    );
    expect(supressoes(b)).toHaveLength(1);
    expect(voltouPeloBanco(b)).toBe(0);
    expect(consentDoContato(b)).toEqual(CONSENT_COM_RECUSA_DO_WHATSAPP);
  });

  it("tudo bom: o aceite novo entra, a recusa do WhatsApp continua, um registro, fora da supressão", async () => {
    const b = montar({
      consent: CONSENT_COM_RECUSA_DO_WHATSAPP,
      supressao: [supressaoDeDescadastro()],
    });
    const q = await quemRecebe(b);

    await expect(voltarAReceberPeloTitular(b.cliente as never, q)).resolves.toEqual({
      voltou: true,
    });
    const consent = consentDoContato(b);
    expect(recusouMarketing(consent)).toBe(true);
    expect(consent.marketing).toEqual(CONSENT_COM_RECUSA_DO_WHATSAPP.marketing);
    expect(consentimentoVigente(consent)).toBe(true);
    expect(lerConsentimentoDeEmail(consent)?.registered_by_kind).toBe("pagina_de_preferencias");
    expect(registros(b)).toHaveLength(1);
    expect(registros(b)[0]).toMatchObject({ tipo: "aceite", contact_id: CONTATO });
    expect(supressoes(b)).toHaveLength(0);
  });
});

describe("descadastro pela página de preferências", () => {
  it("a leitura do contato falha: lança; a supressão entrou e o `consent` ficou; de novo, a recusa do WhatsApp grava", async () => {
    const b = montar({ consent: CONSENT_COM_ACEITE });
    const q = await quemRecebe(b);
    const f = comFalha(b, { tabela: "contacts", op: "select" });

    await expect(
      descadastrar(f.cliente, q, { porta: "pagina", tambemWhatsapp: true }),
    ).rejects.toThrow("não consegui ler o contato");
    expect(supressoes(b)).toHaveLength(1);
    expect(consentDoContato(b)).toEqual(CONSENT_COM_ACEITE);
    expect(f.pedidas.filter((p) => p.tabela === "contacts")).toEqual([]);

    await descadastrar(b.cliente as never, q, { porta: "pagina", tambemWhatsapp: true });
    const consent = consentDoContato(b);
    expect(recusouMarketing(consent)).toBe(true);
    // O aceite antigo fica, para a história.
    expect(lerConsentimentoDeEmail(consent)?.granted_at).toBe(
      CONSENT_COM_ACEITE.email_marketing.granted_at,
    );
    expect(supressoes(b)).toHaveLength(1);
  });

  it("o registro da recusa falha: não lança, a supressão e o `consent` gravaram, e o log avisa", async () => {
    const b = montar({ consent: CONSENT_COM_ACEITE });
    const q = await quemRecebe(b);
    const f = comFalha(b, { tabela: "mia_email_consentimentos", op: "insert" });

    await expect(descadastrar(f.cliente, q, { porta: "pagina" })).resolves.toEqual({
      saiu: true,
      jaTinhaSaido: false,
    });
    expect(supressoes(b)).toHaveLength(1);
    expect(lerConsentimentoDeEmail(consentDoContato(b))?.declined_at).toBeTruthy();
    expect(registros(b)).toHaveLength(0);
    expect(logger.error).toHaveBeenCalledTimes(1);
    expect(logger.error).toHaveBeenCalledWith(
      "[email-marketing] registro da recusa não gravado",
      expect.objectContaining({ organization_id: ORG, contact_id: CONTATO }),
    );
  });
});

describe("pela rota da página de preferências", () => {
  it("voltar com a leitura do contato falhando responde 500 com o texto de sempre, e nada muda", async () => {
    const b = montar({
      consent: CONSENT_COM_RECUSA_DO_WHATSAPP,
      supressao: [supressaoDeDescadastro()],
    });
    const f = comFalha(b, { tabela: "contacts", op: "select" });
    estado.cliente = f.cliente;

    const r = await preferenciasRota.POST(
      new NextRequest(`https://app.exemplo.invalid/x`, {
        method: "POST",
        body: JSON.stringify({ acao: "voltar" }),
      }),
      { params: Promise.resolve({ token: tokenDoDestinatario() }) },
    );
    expect(r.status).toBe(500);
    expect(JSON.stringify(await r.json())).toContain(
      "Não deu certo agora. Tente de novo em alguns minutos.",
    );
    expect(b.escritas).toEqual([]);
    expect(voltouPeloBanco(b)).toBe(0);
    expect(supressoes(b)).toHaveLength(1);
    expect(consentDoContato(b)).toEqual(CONSENT_COM_RECUSA_DO_WHATSAPP);
  });
});

describe("descadastro de um clique: a repetição grava a recusa que faltou (D16)", () => {
  const umClique = () =>
    descadastroRota.POST(new NextRequest(`https://app.exemplo.invalid/x`, { method: "POST" }), {
      params: Promise.resolve({ token: tokenDoDestinatario() }),
    });
  const recusasRegistradas = (b: Banco) => registros(b).filter((r) => r.tipo === "recusa");
  const descadastrosAuditados = () =>
    vi
      .mocked(audit)
      .mock.calls.filter(
        (c) => (c[0] as { action?: string }).action === "email_marketing.descadastro",
      );

  it("⭐ a leitura falha no primeiro clique: 500 com a supressão; a repetição grava a recusa e o registro, e a terceira não duplica", async () => {
    const b = montar({ consent: CONSENT_COM_ACEITE });
    const f = comFalha(b, { tabela: "contacts", op: "select" });
    estado.cliente = f.cliente;

    const primeiro = await umClique();
    expect(primeiro.status).toBe(500);
    expect(supressoes(b)).toHaveLength(1);
    expect(consentDoContato(b)).toEqual(CONSENT_COM_ACEITE);
    expect(recusasRegistradas(b)).toHaveLength(0);

    estado.cliente = b.cliente;
    const segundo = await umClique();
    expect(segundo.status).toBe(200);
    const consent = consentDoContato(b);
    expect(lerConsentimentoDeEmail(consent)?.declined_at).toBeTruthy();
    expect(consentimentoVigente(consent)).toBe(false);
    // O aceite antigo fica, para a história; o WhatsApp não muda pelo um clique.
    expect(lerConsentimentoDeEmail(consent)?.granted_at).toBe(
      CONSENT_COM_ACEITE.email_marketing.granted_at,
    );
    expect(recusouMarketing(consent)).toBe(false);
    expect(recusasRegistradas(b)).toHaveLength(1);
    expect(supressoes(b)).toHaveLength(1);
    expect(descadastrosAuditados()).toHaveLength(1);

    const terceiro = await umClique();
    expect(terceiro.status).toBe(200);
    expect(consentDoContato(b)).toEqual(consent);
    expect(recusasRegistradas(b)).toHaveLength(1);
    expect(descadastrosAuditados()).toHaveLength(1);
  });

  it("o primeiro clique gravou tudo: a repetição não grava a recusa de novo nem audita", async () => {
    const b = montar({ consent: CONSENT_COM_ACEITE });

    expect((await umClique()).status).toBe(200);
    const consent = consentDoContato(b);
    expect(lerConsentimentoDeEmail(consent)?.declined_at).toBeTruthy();
    expect(recusasRegistradas(b)).toHaveLength(1);
    const escritasDoPrimeiro = b.escritas.length;

    expect((await umClique()).status).toBe(200);
    expect(consentDoContato(b)).toEqual(consent);
    expect(recusasRegistradas(b)).toHaveLength(1);
    expect(supressoes(b)).toHaveLength(1);
    expect(b.escritas).toHaveLength(escritasDoPrimeiro);
    expect(descadastrosAuditados()).toHaveLength(1);
  });

  it("a supressão e a recusa já estavam: o clique não escreve nada", async () => {
    const b = montar({
      consent: CONSENT_COM_RECUSA_DO_WHATSAPP,
      supressao: [supressaoDeDescadastro()],
    });

    expect((await umClique()).status).toBe(200);
    expect(b.escritas).toEqual([]);
    expect(consentDoContato(b)).toEqual(CONSENT_COM_RECUSA_DO_WHATSAPP);
    expect(descadastrosAuditados()).toHaveLength(0);
  });
});

// @vitest-environment node
/**
 * FORK MIA (D25, MIA-845) — CRIAR A CAMPANHA: A LEITURA QUE FALHA NÃO VIRA VEREDICTO.
 *
 * ## O que estava errado
 *
 * O POST de `/api/v1/broadcasts` lia o modelo, o saldo e o preço combinado sem olhar
 * se a leitura tinha falhado:
 *
 *  · `lerSaldoDaCarteira` não lança: com erro devolve `saldo_cents: 0` e `erro`. A rota
 *    usava só o zero, gravava o rascunho e respondia `motivo: "saldo_insuficiente"`
 *    com `falta_cents` igual ao custo inteiro. A pessoa ia comprar crédito que não falta;
 *  · o preço combinado não lido caía no do plano (ou em "sem preço acordado"), e era
 *    esse o preço gravado no rascunho;
 *  · o modelo não lido virava `template_nao_aprovado`.
 *
 * ## O que cada caso prova
 *
 * Cada leitura falha, uma de cada vez: 500 com a frase de hoje ("Falha ao criar a
 * campanha."), nenhuma linha em `broadcasts` nem em `broadcast_recipients`, nenhuma
 * auditoria e o rastro no log. Com tudo lido, o rascunho nasce como hoje.
 *
 * O banco de mentira é o de `tests/unit/disparo-nao-sai-parcial.test.ts`, copiado (aquele
 * arquivo não muda): o servidor que corta em 1000 linhas e grava de verdade
 * (`tests/helpers/postgrest-com-teto.ts`). Empresa fictícia: Academia Alfa.
 *
 *     npx vitest run --project produto tests/unit/broadcast-criar-rota-leitura-que-falha.test.ts
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import type { AuthUser } from "@/lib/auth/types";
import { moduloLigado } from "@/lib/instalacao/modulos";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/modulos/liberacao", () => ({ moduloLiberado: vi.fn(async () => true) }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn(async () => null) }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn() }));
vi.mock("@/lib/logger", () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }));
// A cobrança ligada: o preço do plano entra no jogo, e é ele que a leitura do combinado
// que falha deixava valer.
vi.mock("@/lib/instalacao/modulos", () => ({ moduloLigado: vi.fn() }));

import { postgrestComTeto, type Linha, type OpcoesDoDuble, type PostgrestComTeto } from "@/tests/helpers/postgrest-com-teto";

/** Academia Alfa, a empresa fictícia dos testes. */
const ORG = "22222222-2222-4222-8222-222222222222";
const GESTORA = "55555555-5555-4555-8555-555555555555";
const ERRO = "canceling statement due to statement timeout";

function sessao(): void {
  const user = {
    id: GESTORA,
    email: "gestora@academia-alfa.example",
    full_name: null,
    avatar_url: null,
    is_platform_admin: false,
    idioma: "pt-BR",
    organizations: [{ organization_id: ORG, organization_name: "Academia Alfa", role: "manager" }],
  } as unknown as AuthUser;
  vi.mocked(requireRole).mockResolvedValue({
    ok: true,
    user,
    org: { orgId: ORG, name: "Academia Alfa", role: "manager" },
  });
}

function ligar(banco: PostgrestComTeto): void {
  vi.mocked(createClient).mockResolvedValue(banco.cliente as never);
  vi.mocked(createAdminClient).mockReturnValue(banco.cliente as never);
}

function contato(i: number): Linha {
  return {
    id: `contato-${String(i).padStart(6, "0")}`,
    organization_id: ORG,
    phone_number: `+55119${String(10_000_000 + i)}`,
    name: `Aluno ${i}`,
    display_name: null,
    is_blocked: false,
    consent: null,
    tags: [],
    kind: "person",
    is_anonymized: false,
    is_merged_into: null,
    created_at: new Date(Date.parse("2026-01-01T12:00:00.000Z") + i * 1_000).toISOString(),
  };
}

/**
 * 3 alunos, modelo aprovado, R$ 100,00 na carteira, preço combinado de 10 centavos e um
 * plano que daria 7. A tabela que falha na leitura vem em `falhaNaLeitura`.
 */
function banco(falhaNaLeitura?: string, opcoes: OpcoesDoDuble = {}) {
  return postgrestComTeto(
    {
      contacts: Array.from({ length: 3 }, (_, i) => contato(i)),
      meta_templates: [{ organization_id: ORG, name: "aviso_academia_alfa", language: "pt_BR", status: "APPROVED" }],
      tenant_wallet_ledger: [
        {
          id: "lancamento-1",
          organization_id: ORG,
          tipo: "credito",
          amount_cents: 10_000,
          occurred_at: "2026-12-01T12:00:00.000Z",
        },
      ],
      tenant_broadcast_pricing: [{ organization_id: ORG, preco_por_mensagem_cents: 10 }],
      cobranca_assinaturas: [{ organization_id: ORG, plano_id: "plano-alfa" }],
      mia_plano_modulos: [{ plano_id: "plano-alfa", preco_por_mensagem_cents: 7 }],
      broadcasts: [],
      broadcast_recipients: [],
    },
    {
      ...opcoes,
      falhaEm: (_n, tabela) => (tabela === falhaNaLeitura ? ERRO : null),
    },
  );
}

const corpoDeCriar = {
  nome: "Volta às aulas",
  template_name: "aviso_academia_alfa",
  template_language: "pt_BR",
  valores_padrao: {},
  tags: [],
  etapas: [],
  variavel_do_nome: "1",
};

async function criar(): Promise<Response> {
  const { POST } = await import("@/app/api/v1/broadcasts/route");
  return POST(
    new NextRequest("http://localhost/api/v1/broadcasts", { method: "POST", body: JSON.stringify(corpoDeCriar) }),
  );
}

type Corpo = {
  data?: {
    id: string;
    destinatarios: number;
    pode_disparar: boolean;
    motivo: string | null;
    falta_cents: number | null;
    custo_estimado_cents: number | null;
  };
  error?: { code: string; message: string; details?: unknown };
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(moduloLigado).mockResolvedValue(true);
  sessao();
});

describe("criar a campanha com uma leitura que falha (D25, MIA-845)", () => {
  it.each([
    ["modelo", "meta_templates", "template_nao_aprovado"],
    ["saldo", "tenant_wallet_ledger", "saldo_insuficiente"],
    ["preco", "tenant_broadcast_pricing", "sem_preco_acordado"],
  ])(
    "o %s não lido (%s): 500 com a frase de hoje, sem rascunho, sem destinatário e sem auditoria, e nunca `%s`",
    async (leitura, tabela, motivoQueSeriaDito) => {
      const db = banco(tabela);
      ligar(db);

      const res = await criar();

      expect(res.status).toBe(500);
      const corpo = (await res.json()) as Corpo;
      expect(corpo.error?.code).toBe("db_error");
      expect(corpo.error?.message).toBe("Falha ao criar a campanha.");
      expect(JSON.stringify(corpo)).not.toContain(motivoQueSeriaDito);
      expect(corpo.data).toBeUndefined();
      // Nada gravado, em tabela nenhuma.
      expect(db.escritas).toEqual([]);
      expect(db.tabelas.broadcasts).toEqual([]);
      expect(db.tabelas.broadcast_recipients).toEqual([]);
      expect(audit).not.toHaveBeenCalled();
      expect(logger.error).toHaveBeenCalledWith(
        "[broadcast] leitura falhou ao criar",
        expect.objectContaining({ leitura }),
      );
    },
  );

  it("o preço combinado não lido não deixa o preço do plano (7) valer no rascunho", async () => {
    const db = banco("tenant_broadcast_pricing");
    ligar(db);

    const res = await criar();

    expect(res.status).toBe(500);
    // Sem a conferência, o rascunho nascia com `preco_cents: 7`, o do plano.
    expect(db.tabelas.broadcasts).toEqual([]);
  });

  it("controle: com tudo lido, o rascunho nasce como hoje, com o preço combinado", async () => {
    const db = banco();
    ligar(db);

    const res = await criar();

    expect(res.status).toBe(200);
    const { data } = (await res.json()) as Corpo;
    expect(data).toMatchObject({
      destinatarios: 3,
      pode_disparar: true,
      motivo: null,
      falta_cents: 0,
      custo_estimado_cents: 30,
    });
    expect(db.tabelas.broadcasts).toHaveLength(1);
    expect(db.tabelas.broadcasts![0]).toMatchObject({ status: "rascunho", preco_cents: 10 });
    expect(db.tabelas.broadcast_recipients!.filter((l) => l.broadcast_id === data!.id)).toHaveLength(3);
    expect(audit).toHaveBeenCalledTimes(1);
    expect(logger.error).not.toHaveBeenCalled();
  });

  it("controle: saldo de verdade abaixo do custo continua sendo `saldo_insuficiente`, com o rascunho", async () => {
    const db = banco();
    db.tabelas.tenant_wallet_ledger![0]!.amount_cents = 25;
    ligar(db);

    const res = await criar();

    expect(res.status).toBe(200);
    const { data } = (await res.json()) as Corpo;
    expect(data).toMatchObject({ pode_disparar: false, motivo: "saldo_insuficiente", falta_cents: 5 });
    expect(db.tabelas.broadcasts).toHaveLength(1);
  });
});

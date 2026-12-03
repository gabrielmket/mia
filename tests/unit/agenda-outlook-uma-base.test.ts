/**
 * FORK MIA (MIA-483) — O OUTLOOK TEM UMA BASE SÓ: A DO UPSTREAM.
 *
 * Desde a v1.129 a MIA tinha duas conexões com o Outlook: a nossa
 * (`mia_agenda_microsoft_*`, `/admin/microsoft-365`, rotas `agenda-mia/microsoft`,
 * rotinas `agenda-outlook-mia-*`) e a do upstream (`calendar_connections`,
 * `platform_microsoft_oauth`, `/admin/microsoft`, cron `agenda-microsoft-sync`).
 * O Gabriel decidiu em 02/12/2026 que a dele é a base; o desenho é o da MIA-482
 * (opção B): a nossa conexão, a nossa leitura e a nossa publicação saem do
 * código, as tabelas ficam no banco, e o Teams fica desligado até estender a
 * publicação do upstream (docs/fork/agenda-microsoft.md, seção 11).
 *
 * Esta catraca impede a segunda base de voltar calada:
 *   1. nenhum arquivo de `app/`, `lib/`, `components/` ou `hooks/` cita as nossas
 *      tabelas da conexão, as rotas dela ou as rotinas dela;
 *   2. o agendador não chama rotina `agenda-outlook-mia-`;
 *   3. o portão do Teams está desligado, a tela de tipos não oferece a opção e
 *      a API de tipos recusa criar tipo Teams;
 *   4. a casca do `resolver` (que fica pelo contrato dos módulos) recusa sempre,
 *      sem tocar no banco.
 *
 *     NODE_ENV=test npx vitest run tests/unit/agenda-outlook-uma-base.test.ts
 */

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

import { describe, expect, it, vi } from "vitest";

const RAIZ = process.cwd();
const PASTAS = ["app", "lib", "components", "hooks"];
const EXTENSOES = /\.(ts|tsx|mts|js|mjs)$/;

function arquivos(pasta: string): string[] {
  const saida: string[] = [];
  const andar = (dir: string) => {
    for (const nome of readdirSync(dir)) {
      if (nome === "node_modules" || nome.startsWith(".")) continue;
      const caminho = join(dir, nome);
      if (statSync(caminho).isDirectory()) andar(caminho);
      else if (EXTENSOES.test(nome)) saida.push(caminho);
    }
  };
  andar(join(RAIZ, pasta));
  return saida;
}

const FONTES = PASTAS.flatMap(arquivos).map((caminho) => ({
  relativo: relative(RAIZ, caminho),
  texto: readFileSync(caminho, "utf8"),
}));

/** O que só existia na nossa conexão. Cada um com o motivo de não poder voltar. */
const PROIBIDOS: Array<{ padrao: RegExp; motivo: string }> = [
  { padrao: /mia_agenda_microsoft_conexoes/, motivo: "a tabela da nossa conexão (fica no banco, sem uso)" },
  { padrao: /mia_microsoft_oauth_da_plataforma/, motivo: "o nosso app da Microsoft (o da instalação é o `platform_microsoft_oauth` dele)" },
  { padrao: /api\/v1\/agenda-mia\/microsoft/, motivo: "as rotas da nossa conexão" },
  { padrao: /agenda-outlook-mia-/, motivo: "as nossas rotinas de renovação, leitura, publicação e assinaturas" },
  { padrao: /\/admin\/microsoft-365/, motivo: "a nossa tela do app (a da instalação é a `/admin/microsoft` dele)" },
  { padrao: /updateMicrosoftOAuthMia/, motivo: "a ação que gravava o nosso app" },
];

describe("o Outlook tem uma base só, a do upstream (MIA-483)", () => {
  it("controle positivo: a varredura alcança o código da agenda do upstream e o nosso Teams", () => {
    const relativos = FONTES.map((f) => f.relativo);
    expect(relativos).toContain(join("lib", "agenda", "microsoft", "sync.ts"));
    expect(relativos).toContain(join("lib", "agenda-mia", "tipos-com-teams.ts"));
    expect(relativos.length).toBeGreaterThan(1000);
  });

  it.each(PROIBIDOS)("nenhum arquivo do app cita $padrao", ({ padrao, motivo }) => {
    const achados = FONTES.filter((f) => padrao.test(f.texto)).map((f) => f.relativo);
    expect(achados, `${motivo} saiu na MIA-483; ver docs/fork/agenda-microsoft.md, seção 11`).toEqual([]);
  });

  it("o agendador não chama rotina nossa do Outlook, e a leitura é só a do upstream", () => {
    const agendador = readFileSync(join(RAIZ, "docker", "scheduler", "entrypoint.sh"), "utf8");
    expect(agendador).not.toMatch(/agenda-outlook-mia-/);
    expect(agendador).toMatch(/\|api\/v1\/cron\/agenda-microsoft-sync$/m);
  });
});

describe("o Teams fica desligado até estender a publicação do upstream", () => {
  it("o portão é uma constante desligada", async () => {
    const { TEAMS_NOS_TIPOS_LIGADO } = await import("@/lib/agenda-mia/tipos-com-teams");
    expect(TEAMS_NOS_TIPOS_LIGADO).toBe(false);
  });

  it("a tela de tipos recebe `disponivel: false`, e a opção do Teams não entra no 'Onde acontece'", async () => {
    vi.resetModules();
    vi.doMock("@/lib/supabase/admin", () => ({
      createAdminClient: () => ({
        from: () => ({
          select: () => ({ eq: async () => ({ data: [{ event_type_id: "tipo-teams" }], error: null }) }),
        }),
      }),
    }));
    const { teamsNaTelaDeTipos } = await import("@/lib/agenda-mia/tipos-com-teams");
    const teams = await teamsNaTelaDeTipos({ organizationId: "org-alfa" });
    expect(teams.disponivel).toBe(false);
    // O tipo que já era Teams continua rotulado (a lista e o aviso não somem).
    expect(teams.tiposComTeams).toEqual(["tipo-teams"]);
    vi.doUnmock("@/lib/supabase/admin");

    // A tela só soma a opção quando `disponivel` é verdadeiro.
    const tela = readFileSync(join(RAIZ, "app", "app", "settings", "tenant", "agenda", "_client.tsx"), "utf8");
    expect(tela).toContain("[...LOCAIS, ...(teams?.disponivel ? [OPCAO_DO_TEAMS] : [])]");
  });

  it("a API recusa criar tipo Teams com 422, antes de tocar no banco (o PATCH já recusa pelo Zod)", async () => {
    vi.resetModules();
    const tabelas: string[] = [];
    vi.doMock("@/lib/impersonate/support", () => ({ requireSupportWrite: async () => null }));
    vi.doMock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
    vi.doMock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
    vi.doMock("@/lib/agenda/consulta", () => ({ listaTiposDeAtendimento: vi.fn() }));
    vi.doMock("@/lib/supabase/admin", () => ({
      createAdminClient: () => ({
        from: (tabela: string) => {
          tabelas.push(tabela);
          throw new Error(`a recusa do Teams tocou em ${tabela}`);
        },
      }),
    }));
    vi.doMock("@/lib/auth/require-role", () => ({
      requireRole: async () => ({
        ok: true,
        user: {
          id: "11111111-1111-4111-8111-111111111111",
          email: "gestor@example.com",
          full_name: null,
          avatar_url: null,
          is_platform_admin: false,
          idioma: "es",
          organizations: [{ organization_id: "22222222-2222-4222-8222-222222222222", organization_name: "Org", role: "manager" }],
        },
        org: { orgId: "22222222-2222-4222-8222-222222222222", name: "Org", role: "manager" },
      }),
    }));
    const { NextRequest } = await import("next/server");
    const { POST } = await import("@/app/api/v1/agenda/tipos/route");

    const res = await POST(
      new NextRequest("http://localhost/api/v1/agenda/tipos", {
        method: "POST",
        body: JSON.stringify({ name: "Reunião", category: "reuniao", duration_minutes: 30, location_kind: "microsoft_teams" }),
        headers: { "content-type": "application/json" },
      }),
    );

    expect(res.status).toBe(422);
    const corpo = (await res.json()) as { error: { code: string; message: string } };
    expect(corpo.error.code).toBe("validation_failed");
    // A frase passa pelo dicionário: quem opera em espanhol recebe em espanhol.
    expect(corpo.error.message).toBe("Microsoft Teams todavía no está disponible como lugar de atención. Elige otro lugar.");
    expect(tabelas).toEqual([]);
    for (const m of ["@/lib/impersonate/support", "@/lib/audit", "@/lib/supabase/server", "@/lib/agenda/consulta", "@/lib/supabase/admin", "@/lib/auth/require-role"]) {
      vi.doUnmock(m);
    }
  });
});

describe("a casca do `resolver` fica pelo contrato dos módulos e recusa sempre", () => {
  const ROTA = join(RAIZ, "app", "api", "v1", "agenda", "agendamentos", "[id]", "microsoft", "resolver", "route.ts");

  it("a rota não importa cliente de banco nem código da nossa publicação", () => {
    const fonte = readFileSync(ROTA, "utf8");
    expect(fonte).not.toMatch(/@\/lib\/supabase\//);
    expect(fonte).not.toMatch(/@\/lib\/agenda-mia\//);
    expect(fonte).toMatch(/export async function POST\(\)/);
  });

  it("POST responde 409 `state_conflict`, sem ler tabela nenhuma", async () => {
    vi.resetModules();
    const tabelas: string[] = [];
    const cliente = () => ({
      from: (tabela: string) => {
        tabelas.push(tabela);
        throw new Error(`a recusa do resolver tocou em ${tabela}`);
      },
    });
    vi.doMock("@/lib/impersonate/support", () => ({ requireSupportWrite: async () => null }));
    vi.doMock("@/lib/supabase/admin", () => ({ createAdminClient: cliente }));
    vi.doMock("@/lib/supabase/server", () => ({ createClient: async () => cliente() }));
    vi.doMock("@/lib/auth/require-role", () => ({
      requireRole: async () => ({
        ok: true,
        user: {
          id: "11111111-1111-4111-8111-111111111111",
          email: "agente@example.com",
          full_name: null,
          avatar_url: null,
          is_platform_admin: false,
          organizations: [{ organization_id: "22222222-2222-4222-8222-222222222222", organization_name: "Org", role: "agent" }],
        },
        org: { orgId: "22222222-2222-4222-8222-222222222222", name: "Org", role: "agent" },
      }),
    }));
    const { POST } = await import("@/app/api/v1/agenda/agendamentos/[id]/microsoft/resolver/route");

    const res = await POST();

    expect(res.status).toBe(409);
    const corpo = (await res.json()) as { error: { code: string; message: string } };
    expect(corpo.error.code).toBe("state_conflict");
    expect(corpo.error.message).toBe("Não há conflito com o Outlook para decidir neste compromisso.");
    expect(res.headers.get("X-Request-Id")).toBeTruthy();
    expect(tabelas).toEqual([]);
    for (const m of ["@/lib/impersonate/support", "@/lib/supabase/admin", "@/lib/supabase/server", "@/lib/auth/require-role"]) {
      vi.doUnmock(m);
    }
  });

  it("quem não tem papel na agenda recebe a recusa do `requireRole`, não a do conflito", async () => {
    vi.resetModules();
    const { NextResponse } = await import("next/server");
    vi.doMock("@/lib/impersonate/support", () => ({ requireSupportWrite: async () => null }));
    vi.doMock("@/lib/auth/require-role", () => ({
      requireRole: async () => ({ ok: false, response: NextResponse.json({ error: { code: "unauthorized" } }, { status: 401 }) }),
    }));
    const { POST } = await import("@/app/api/v1/agenda/agendamentos/[id]/microsoft/resolver/route");

    const res = await POST();

    expect(res.status).toBe(401);
    for (const m of ["@/lib/impersonate/support", "@/lib/auth/require-role"]) {
      vi.doUnmock(m);
    }
  });
});

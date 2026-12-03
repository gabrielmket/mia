/**
 * O Teams da agenda (FORK MIA, docs/fork/agenda-microsoft.md): as partes PURAS.
 *
 * Desde a MIA-483 a base do Outlook é a do upstream: saíram daqui o
 * consentimento, a leitura do evento, a escrita de três vias e o mapa de erros
 * da nossa conexão (as provas da leitura do upstream ficam em
 * `tests/unit/agenda-microsoft-leitura.test.ts`, que é dele). Ficaram a
 * validação do link do Teams, a tradução do tipo e a origem pública do pedido,
 * que mudou para `lib/http/origem-publica-do-pedido.ts`.
 */

import { describe, expect, it } from "vitest";

import { origemPublicaDoPedido } from "@/lib/http/origem-publica-do-pedido";

const cabecalhos = (valores: Record<string, string>) => ({ get: (n: string) => valores[n.toLowerCase()] ?? null });

describe("a origem pública do pedido", () => {
  it("cai no domínio público do pedido; host interno do contêiner cai no canônico", () => {
    expect(origemPublicaDoPedido(cabecalhos({ "x-forwarded-host": "app.iamia.com.br", "x-forwarded-proto": "https" }))).toBe(
      "https://app.iamia.com.br",
    );
    const interno = origemPublicaDoPedido(cabecalhos({ host: "app:3000" }));
    expect(interno).not.toContain("app:3000");
    expect(origemPublicaDoPedido(cabecalhos({ host: "localhost:3000" }))).toBe("http://localhost:3000");
  });
});

describe("o Teams (entrega 3)", () => {
  it("só link do próprio Teams vale; o resto não chega ao cliente", async () => {
    const { teamsVideoUrl } = await import("@/lib/agenda-mia/microsoft/teams");
    expect(teamsVideoUrl("https://teams.microsoft.com/l/meetup-join/19%3ameeting_x%40thread.v2/0")).not.toBeNull();
    expect(teamsVideoUrl("https://teams.live.com/meet/9876543210")).not.toBeNull();
    expect(teamsVideoUrl("https://teams.microsoft.com.evil.com/l/x")).toBeNull();
    expect(teamsVideoUrl("https://usuario:senha@teams.microsoft.com/l/x")).toBeNull();
    expect(teamsVideoUrl("https://teams.microsoft.com:8443/l/x")).toBeNull();
    expect(teamsVideoUrl("http://teams.microsoft.com/l/x")).toBeNull();
  });

  it("o tipo 'Microsoft Teams' vira um Link de vídeo marcado para a rota do upstream", async () => {
    const { localDoTeamsParaOUpstream } = await import("@/lib/agenda-mia/tipos-com-teams");
    expect(localDoTeamsParaOUpstream({ name: "Reunião", location_kind: "microsoft_teams" })).toEqual({
      corpo: { name: "Reunião", location_kind: "video_link", location_details: "Microsoft Teams" },
      teams: true,
    });
    expect(localDoTeamsParaOUpstream({ location_kind: "google_meet" }).teams).toBe(false);
  });

  it("o texto enviado ao cliente diz 'Link do Microsoft Teams'", async () => {
    const { textoDoCompromisso } = await import("@/lib/agenda/texto-do-compromisso");
    const texto = textoDoCompromisso({
      startsAt: "2026-10-15T17:00:00.000Z",
      timeZone: "America/Sao_Paulo",
      url: "https://teams.microsoft.com/l/meetup-join/x",
      idioma: "pt-BR",
      provedor: "teams",
    });
    expect(texto).toContain("Link do Microsoft Teams: https://teams.microsoft.com/l/meetup-join/x");
    expect(texto).not.toContain("Google Meet");
  });
});

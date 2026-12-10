/**
 * O link da reunião do Microsoft Teams: só vale endereço do próprio Teams.
 *
 * FORK MIA (docs/fork/agenda-microsoft.md, 3.6 e 11). O Teams é pedido dentro
 * do evento do Outlook (`isOnlineMeeting`). Desde a MIA-483 a publicação no
 * Outlook é a do upstream (o PR #5426 dele), e o pedido da reunião volta quando
 * ela entrar numa fusão, num PR próprio que estende a publicação dele. Até lá
 * fica aqui só a validação do link, usada pelo detalhe do compromisso.
 *
 * O link é tratado como o do Meet: só vale endereço do próprio Teams, sem
 * usuário, senha nem porta. Um link de outro domínio nunca chega ao cliente.
 */

export function teamsVideoUrl(valor: unknown): string | null {
  if (typeof valor !== "string") return null;
  try {
    const url = new URL(valor);
    const host = url.hostname.toLowerCase();
    return url.protocol === "https:" &&
      (host === "teams.microsoft.com" || host === "teams.live.com") &&
      !url.username &&
      !url.password &&
      !url.port
      ? url.href
      : null;
  } catch {
    return null;
  }
}

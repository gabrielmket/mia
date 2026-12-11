/**
 * A origem PÚBLICA do pedido: o domínio em que a pessoa está.
 *
 * FORK MIA. A instalação responde por mais de um domínio; quem monta um
 * endereço para a pessoa clicar (o assistente, por exemplo) usa o domínio da
 * tela, e não o `NEXT_PUBLIC_APP_URL`. Nasceu em `lib/agenda-mia/microsoft/config.ts`
 * (a volta do consentimento da Microsoft) e mudou para cá na MIA-483, quando a
 * nossa conexão com o Outlook saiu e a do upstream virou a base. Copiada como
 * estava.
 *
 * Não é prova de origem (ver `lib/http/ip-do-cliente.ts`): serve para montar
 * endereço, nunca para autorizar.
 */

import { env } from "@/lib/env";

function texto(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

/** A origem canônica da instalação, sem barra no fim. */
export function origemCanonica(urlDaAplicacao: string = env.NEXT_PUBLIC_APP_URL): string {
  try {
    return new URL(texto(urlDaAplicacao)).origin;
  } catch {
    return texto(urlDaAplicacao).replace(/\/+$/, "");
  }
}

/**
 * `x-forwarded-host` primeiro (o proxy escreve o domínio que o navegador pediu);
 * `host` depois. Host sem ponto (o bind interno do contêiner, `app:3000`) não é
 * domínio público: cai na origem canônica. Loopback vale, para quem desenvolve.
 */
export function origemPublicaDoPedido(cabecalhos: Pick<Headers, "get">): string {
  const bruto = (cabecalhos.get("x-forwarded-host") ?? cabecalhos.get("host") ?? "").split(",")[0]?.trim() ?? "";
  if (!bruto) return origemCanonica();
  const protoBruto = (cabecalhos.get("x-forwarded-proto") ?? "").split(",")[0]?.trim();
  const loopback = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(bruto);
  const protocolo = protoBruto === "http" || protoBruto === "https" ? protoBruto : loopback ? "http" : "https";
  try {
    const url = new URL(`${protocolo}://${bruto}`);
    const nome = url.hostname.toLowerCase();
    if (!loopback && !nome.includes(".")) return origemCanonica();
    return url.origin;
  } catch {
    return origemCanonica();
  }
}

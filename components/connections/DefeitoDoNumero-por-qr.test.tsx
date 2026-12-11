/**
 * FORK MIA (MIA-648): no número por QR, o "não recebe" vem do atraso das
 * entradas que o vigia mede (`lib/channels/entrada-atrasada.ts`), não da Meta.
 * O cartão diz isso, nos dois idiomas servidos; o oficial segue como era.
 */
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { DETALHE_NAO_RECEBE } from "@/lib/channels/defeito-do-numero";
import { IdiomaProvider } from "@/lib/i18n/IdiomaProvider";

import { DefeitoDoNumero } from "./DefeitoDoNumero";

function abrir(oficial: boolean | undefined, locale = "pt-BR") {
  return render(
    <IdiomaProvider locale={locale}>
      <DefeitoDoNumero status="WORKING" motivo={DETALHE_NAO_RECEBE} oficial={oficial} />
    </IdiomaProvider>,
  );
}

describe("o \"não recebe\" do número por QR no cartão de Conexões", () => {
  it("⭐ fala do atraso, não da Meta", () => {
    abrir(false);
    const linha = screen.getByTestId("defeito-do-numero");
    expect(linha).toHaveTextContent(
      "As mensagens dos clientes chegam a este número com mais de 30 minutos de atraso. Reconecte o número.",
    );
    expect(linha).not.toHaveTextContent("Meta");
  });

  it("em espanhol", () => {
    abrir(false, "es");
    expect(screen.getByTestId("defeito-do-numero")).toHaveTextContent(
      "Los mensajes de los clientes llegan a este número con más de 30 minutos de retraso. Vuelve a conectar el número.",
    );
  });

  it("controle: sem dizer qual é, segue o texto do oficial", () => {
    abrir(undefined);
    expect(screen.getByTestId("defeito-do-numero")).toHaveTextContent("A Meta informa");
  });
});

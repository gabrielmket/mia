import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { ApiError } from "@/lib/api/types";
import { MENSAGEM_DE_CNPJ_INVALIDO } from "@/lib/crm-b2b/normalize";
import { traduzir } from "@/lib/i18n/dicionario";
import { IdiomaProvider } from "@/lib/i18n/IdiomaProvider";

import { NovaEmpresa } from "./NovaEmpresa";

/**
 * A RECUSA DO CNPJ NA TELA DE NOVA EMPRESA SAI NO IDIOMA DA PESSOA (MIA-715).
 *
 * `MENSAGEM_DE_CNPJ_INVALIDO` aparecia sem `t()`: na interface em espanhol a
 * recusa saía em português. A recusa que vem da rota (o `message` do
 * `ApiError`) também passava crua. As duas agora passam pelo `t()` de sempre,
 * com o provider de idioma de verdade (sem mock do `useT`).
 *
 * Só CNPJ fictício: o exemplo da Nota Técnica da Receita com o dígito trocado.
 *
 *     npx vitest run components/empresas/NovaEmpresa.idioma.test.tsx
 */

const consultarSpy = vi.fn();
const salvarSpy = vi.fn();

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("@/hooks/useEmpresas", () => ({
  useConsultarCnpj: () => ({ mutate: consultarSpy, isPending: false }),
  useSalvarEmpresa: () => ({ mutate: salvarSpy, isPending: false }),
}));

const es = (s: string) => traduzir(s, "es");

function emEspanhol() {
  return render(
    <IdiomaProvider locale="es">
      <NovaEmpresa aoFechar={() => {}} />
    </IdiomaProvider>,
  );
}

describe("NovaEmpresa — a recusa do CNPJ no idioma da interface (MIA-715)", () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => cleanup());

  it("o dicionário tem a recusa em espanhol, diferente do português", () => {
    expect(es(MENSAGEM_DE_CNPJ_INVALIDO)).not.toBe(MENSAGEM_DE_CNPJ_INVALIDO);
    expect(es("CNPJ tem 14 dígitos.")).not.toBe("CNPJ tem 14 dígitos.");
  });

  it("14 posições com o dígito errado: a recusa sai em espanhol", async () => {
    const user = userEvent.setup();
    emEspanhol();
    await user.type(screen.getByLabelText(es("CNPJ (opcional)")), "12.abc.345/01de-36");
    await user.click(screen.getByRole("button", { name: es("Consultar CNPJ") }));
    expect(consultarSpy).not.toHaveBeenCalled();
    expect(screen.getByText(es(MENSAGEM_DE_CNPJ_INVALIDO))).toBeTruthy();
    expect(screen.queryByText(MENSAGEM_DE_CNPJ_INVALIDO), "saía em português").toBeNull();
  });

  it("a recusa que volta da rota ao salvar também sai em espanhol", async () => {
    salvarSpy.mockImplementation((_v: unknown, opcoes: { onError: (e: unknown) => void }) =>
      opcoes.onError(new ApiError(422, "validation_failed", undefined, "req-715", "CNPJ tem 14 dígitos.")),
    );
    const user = userEvent.setup();
    emEspanhol();
    await user.type(screen.getByLabelText(es("CNPJ (opcional)")), "12ABC345");
    await user.type(screen.getByLabelText(es("Nome da empresa")), "Vita Odonto");
    await user.click(screen.getByRole("button", { name: es("Salvar empresa") }));
    expect(screen.getByText(es("CNPJ tem 14 dígitos."))).toBeTruthy();
  });

  it("em português, nada muda", async () => {
    const user = userEvent.setup();
    render(
      <IdiomaProvider locale="pt-BR">
        <NovaEmpresa aoFechar={() => {}} />
      </IdiomaProvider>,
    );
    await user.type(screen.getByLabelText("CNPJ (opcional)"), "12ABC34501DE36");
    await user.click(screen.getByRole("button", { name: "Consultar CNPJ" }));
    expect(screen.getByText(MENSAGEM_DE_CNPJ_INVALIDO)).toBeTruthy();
  });
});

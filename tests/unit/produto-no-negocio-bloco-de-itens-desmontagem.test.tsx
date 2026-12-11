/**
 * FORK MIA (MIA-620) · o bloco de itens não deixa timer vivo depois de sair da tela.
 *
 * O blur da busca fecha a lista 150 ms depois. Sem limpeza, esse timer disparava
 * depois que o teste desmontava o jsdom e o vitest pegava "window is not defined"
 * como erro não tratado (CI do PR #264). O tempo e o fechamento seguem iguais.
 *
 * Dado fictício.
 */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/api/client", () => ({
  apiClient: { get: vi.fn(async () => ({ data: [] })) },
}));

const { BlocoDeItens } = await import("@/components/produto-no-negocio/BlocoDeItens");

const palavra = { s: "tratamento", S: "Tratamento", p: "tratamentos", P: "Tratamentos", padrao: false };

function montar() {
  return render(<BlocoDeItens itens={[]} onItens={() => {}} palavra={palavra} moeda="BRL" />);
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("BlocoDeItens e os timers", () => {
  it("o blur ainda fecha a lista depois de 150 ms", () => {
    montar();
    const busca = screen.getByRole("combobox");
    fireEvent.focus(busca);
    expect(busca.getAttribute("aria-expanded")).toBe("true");
    fireEvent.blur(busca);
    act(() => {
      vi.advanceTimersByTime(149);
    });
    expect(busca.getAttribute("aria-expanded")).toBe("true");
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(busca.getAttribute("aria-expanded")).toBe("false");
  });

  it("⭐ desmontar logo depois do blur não deixa timer pendente", () => {
    const { unmount } = montar();
    const busca = screen.getByRole("combobox");
    fireEvent.focus(busca);
    fireEvent.blur(busca);
    fireEvent.focus(busca);
    fireEvent.blur(busca);
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });
});

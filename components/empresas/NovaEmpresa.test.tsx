import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { MENSAGEM_DE_CNPJ_INVALIDO } from "@/lib/crm-b2b/normalize";

import { NovaEmpresa } from "./NovaEmpresa";

/**
 * A TELA DE NOVA EMPRESA CONSULTA E SALVA O CNPJ ALFANUMÉRICO (MIA-710).
 *
 * A Receita emite CNPJ com letras desde julho de 2026. Até aqui a tela tirava
 * tudo que não era dígito: o alfanumérico nem chegava à consulta ("Informe os
 * 14 números do CNPJ.") e, se chegasse, ia para a gravação sem as letras. A
 * régua agora é `normalizeCnpj`, a mesma da rota de consulta e da coluna.
 *
 * Só CNPJ fictício: o exemplo da Nota Técnica da Receita e o numérico dos
 * testes de `normalizeCnpj`.
 *
 *     npx vitest run components/empresas/NovaEmpresa.test.tsx
 */

const consultarSpy = vi.fn();
const salvarSpy = vi.fn();

vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("@/hooks/useEmpresas", () => ({
  useConsultarCnpj: () => ({ mutate: consultarSpy, isPending: false }),
  useSalvarEmpresa: () => ({ mutate: salvarSpy, isPending: false }),
}));

const ALFANUMERICO = "12ABC34501DE35";

function campoDoCnpj(): HTMLElement {
  return screen.getByLabelText("CNPJ (opcional)");
}

describe("NovaEmpresa — o CNPJ alfanumérico da Receita (MIA-710)", () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => cleanup());

  it("consulta o alfanumérico, com máscara e em caixa baixa", async () => {
    const user = userEvent.setup();
    render(<NovaEmpresa aoFechar={() => {}} />);
    await user.type(campoDoCnpj(), "12.abc.345/01de-35");
    await user.click(screen.getByRole("button", { name: "Consultar CNPJ" }));
    expect(consultarSpy, "o alfanumérico era recusado antes de consultar").toHaveBeenCalledTimes(1);
    expect(screen.queryByText("Informe os 14 números do CNPJ.")).toBeNull();
  });

  it("não consulta o que não tem 14 posições, com o aviso de sempre", async () => {
    const user = userEvent.setup();
    render(<NovaEmpresa aoFechar={() => {}} />);
    await user.type(campoDoCnpj(), "12ABC345");
    await user.click(screen.getByRole("button", { name: "Consultar CNPJ" }));
    expect(consultarSpy).not.toHaveBeenCalled();
    expect(screen.getByText("Informe os 14 números do CNPJ.")).toBeTruthy();
  });

  it("não consulta 14 posições com o dígito verificador errado, e diz o que conferir", async () => {
    const user = userEvent.setup();
    render(<NovaEmpresa aoFechar={() => {}} />);
    await user.type(campoDoCnpj(), "12ABC34501DE36");
    await user.click(screen.getByRole("button", { name: "Consultar CNPJ" }));
    expect(consultarSpy).not.toHaveBeenCalled();
    expect(screen.getByText(MENSAGEM_DE_CNPJ_INVALIDO)).toBeTruthy();
  });

  it("salva o alfanumérico com as letras, em MAIÚSCULA e sem máscara", async () => {
    const user = userEvent.setup();
    render(<NovaEmpresa aoFechar={() => {}} />);
    await user.type(campoDoCnpj(), "12.abc.345/01de-35");
    await user.type(screen.getByLabelText("Nome da empresa"), "Empresa Fictícia");
    await user.click(screen.getByRole("button", { name: "Salvar empresa" }));
    expect(salvarSpy).toHaveBeenCalledTimes(1);
    const { dados } = salvarSpy.mock.calls[0]![0] as { dados: Record<string, unknown> };
    expect(dados.cnpj, "só dígitos mandava 9 posições e a gravação recusava").toBe(ALFANUMERICO);
  });

  it("salva o numérico como sempre, sem máscara", async () => {
    const user = userEvent.setup();
    render(<NovaEmpresa aoFechar={() => {}} />);
    await user.type(campoDoCnpj(), "11.222.333/0001-81");
    await user.type(screen.getByLabelText("Nome da empresa"), "Empresa Fictícia");
    await user.click(screen.getByRole("button", { name: "Salvar empresa" }));
    const { dados } = salvarSpy.mock.calls[0]![0] as { dados: Record<string, unknown> };
    expect(dados.cnpj).toBe("11222333000181");
  });

  it("o CNPJ que não passa na régua segue para a rota decidir: o cadastro não para por ele", async () => {
    const user = userEvent.setup();
    render(<NovaEmpresa aoFechar={() => {}} />);
    await user.type(campoDoCnpj(), "11.222.333/0001-00");
    await user.type(screen.getByLabelText("Nome da empresa"), "Empresa Fictícia");
    await user.click(screen.getByRole("button", { name: "Salvar empresa" }));
    const { dados } = salvarSpy.mock.calls[0]![0] as { dados: Record<string, unknown> };
    expect(dados.cnpj).toBe("11.222.333/0001-00");
  });

  it("sem CNPJ, não manda CNPJ", async () => {
    const user = userEvent.setup();
    render(<NovaEmpresa aoFechar={() => {}} />);
    await user.type(screen.getByLabelText("Nome da empresa"), "Empresa Fictícia");
    await user.click(screen.getByRole("button", { name: "Salvar empresa" }));
    const { dados } = salvarSpy.mock.calls[0]![0] as { dados: Record<string, unknown> };
    expect("cnpj" in dados).toBe(false);
  });
});

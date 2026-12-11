// @vitest-environment node
/**
 * FORK MIA (MIA-642, dívida 25) · AS DUAS DO CADASTRO INCORPORADO SÃO CREDENCIAL.
 *
 * Estavam em `AINDA_SEM_CLASSE` desde 01/12 esperando a MIA-402, que fechou em
 * 02/12. O POST de `admin/cadastro-incorporado` amarra uma conta da Meta a um
 * cliente e cria o canal oficial; a `/numeros` só existe para essa amarração.
 * É conectar número, que a regra deixa fora do MCP de plataforma. Este teste
 * segura a decisão (`lib/mcp-plataforma/cobertura-das-rotas.ts`).
 *
 * A cobertura da árvore inteira continua em `mcp-cobertura-das-rotas.test.ts`.
 * Banco nenhum: só lê o mapa.
 */
import { describe, expect, it } from "vitest";

import { AINDA_SEM_CLASSE, CLASSE_DA_ROTA } from "@/lib/mcp-plataforma/cobertura-das-rotas";

const ROTAS = ["admin/cadastro-incorporado", "admin/cadastro-incorporado/numeros"] as const;

describe("MIA-642: o cadastro incorporado saiu de AINDA_SEM_CLASSE", () => {
  it.each(ROTAS)("%s é credencial, com o motivo", (rota) => {
    expect(AINDA_SEM_CLASSE).not.toContain(rota);
    const classe = CLASSE_DA_ROTA[rota];
    expect(classe?.classe).toBe("credencial");
    expect(classe && "motivo" in classe ? classe.motivo : "").toContain("conectar número");
  });
});

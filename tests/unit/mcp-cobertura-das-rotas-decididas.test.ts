// @vitest-environment node
/**
 * FORK MIA (MIA-692, dívida 25) · AS 25 ROTAS DO GRUPO 1 GANHARAM CLASSE.
 *
 * Estavam em `AINDA_SEM_CLASSE` desde 01/12 com "pede decisão". O pacote da
 * MIA-687 (documento da dívida técnica, "Pacote de decisão: as 26 rotas da
 * catraca do MCP") deu a classe de cada uma e o Diretor de Desenvolvimento
 * decidiu: 20 ficam na tela, 3 são credencial, 1 é dia a dia e 1 espera a
 * MIA-20. Nenhuma virou ferramenta: este teste segura a classe de cada uma e a
 * fonte no motivo, para que ninguém mude a classe sem ler de onde ela veio
 * (`lib/mcp-plataforma/cobertura-das-rotas.ts`).
 *
 * A 26ª, `channel-sessions/[id]/ai-access`, vai ao Gabriel (a recomendação é
 * ferramenta) e segue em `AINDA_SEM_CLASSE` até ele decidir.
 *
 * A cobertura da árvore inteira continua em `mcp-cobertura-das-rotas.test.ts`.
 * Banco nenhum: só lê o mapa.
 */
import { describe, expect, it } from "vitest";

import {
  AINDA_SEM_CLASSE,
  CLASSE_DA_ROTA,
  PREFIXOS_DE_INFRAESTRUTURA,
} from "@/lib/mcp-plataforma/cobertura-das-rotas";

type Esperada = [rota: string, classe: "fica_na_tela" | "credencial" | "dia_a_dia", noMotivo: string];

/** A classe de cada uma e o pedaço do motivo que aponta a fonte (a tabela da MIA-687). */
const DECIDIDAS: readonly Esperada[] = [
  ["admin/ai-saldo", "fica_na_tela", "admin/modelo-de-ia"],
  ["admin/ai-saldo/[id]", "fica_na_tela", "o par de admin/ai-saldo"],
  ["admin/cobranca/comissao", "fica_na_tela", "Cupons, parceiros e comissão"],
  ["admin/cobranca/nota-fiscal", "fica_na_tela", "pagamento-no-inicio.md, decisão 8"],
  ["admin/cobranca/regua", "fica_na_tela", "plataforma_ajustar_cobranca"],
  ["admin/fila-morta", "fica_na_tela", "seção 4"],
  ["admin/numero-de-avisos", "fica_na_tela", "admin/numero-de-avisos/grupo"],
  ["admin/numero-de-avisos/origem", "fica_na_tela", "terceira metade do par número+grupo"],
  ["admin/platform-admins", "credencial", "T-04"],
  ["admin/repasses/extratos", "fica_na_tela", "admin/repasses/[id]/anexo"],
  ["admin/tenants/[id]/suspend", "fica_na_tela", "admin/tenants/[id]/delete"],
  ["admin/tenants/[id]/reactivate", "fica_na_tela", "plataforma_ajustar_cobranca"],
  ["admin/tenants/[id]/agencia", "fica_na_tela", "agencias está desligado"],
  ["agencia/clientes", "fica_na_tela", "plataforma_criar_cliente"],
  ["agencia/clientes/[id]/abrir", "credencial", "admin/tenants/[id]/impersonate"],
  ["agencia/sessao/encerrar", "credencial", "admin/impersonate/end"],
  ["cadencias/[id]/inscricoes", "dia_a_dia", "cadencias/[id]/inscricoes/[inscricaoId]"],
  ["channel-sessions/[id]/groups", "fica_na_tela", "admin/numero-de-avisos/grupo"],
  ["channel-sessions/[id]/historico", "fica_na_tela", "plataforma_configurar_canal"],
  ["channels/templates/[id]", "fica_na_tela", "plataforma_submeter_modelo_whatsapp"],
  ["channels/partner/templates", "fica_na_tela", "channels/partner/templates/media"],
  ["channels/graph-partner/templates", "fica_na_tela", "channels/partner/templates"],
  ["products/feed", "fica_na_tela", "catalogo_por_feed"],
  ["voice/opt-in", "fica_na_tela", "RLS"],
];

/** Editar e apagar a cadência têm a mesma espera das irmãs (MIA-616). */
const ESPERA_A_MIA_20 = "cadencias/[id]";

function cobertaPorPrefixo(rota: string): string[] {
  return PREFIXOS_DE_INFRAESTRUTURA.filter(
    (p) => rota === p.prefixo || rota.startsWith(`${p.prefixo}/`),
  ).map((p) => p.prefixo);
}

describe("MIA-692: as 25 rotas do grupo 1 saíram de AINDA_SEM_CLASSE", () => {
  it("são 25, sem repetir: 20 na tela, 3 credencial, 1 dia a dia, 1 pendente", () => {
    const todas = [...DECIDIDAS.map(([r]) => r), ESPERA_A_MIA_20];
    expect(todas).toHaveLength(25);
    expect(new Set(todas).size).toBe(25);
    const conta = (c: string) => DECIDIDAS.filter(([, classe]) => classe === c).length;
    expect(conta("fica_na_tela")).toBe(20);
    expect(conta("credencial")).toBe(3);
    expect(conta("dia_a_dia")).toBe(1);
  });

  it.each(DECIDIDAS)("%s é %s, com a fonte no motivo", (rota, classe, noMotivo) => {
    expect(AINDA_SEM_CLASSE).not.toContain(rota);
    const c = CLASSE_DA_ROTA[rota];
    expect(c?.classe).toBe(classe);
    const motivo = c && "motivo" in c ? (c.motivo ?? "") : "";
    expect(motivo.trim()).not.toBe("");
    expect(motivo).toContain(noMotivo);
    expect(cobertaPorPrefixo(rota)).toEqual([]);
  });

  it(`${ESPERA_A_MIA_20} é pendente da MIA-20, como cadencias e cadencias/configuracao`, () => {
    expect(AINDA_SEM_CLASSE).not.toContain(ESPERA_A_MIA_20);
    for (const rota of [ESPERA_A_MIA_20, "cadencias", "cadencias/configuracao"])
      expect(CLASSE_DA_ROTA[rota]).toEqual({ classe: "pendente", tarefa: "MIA-20" });
  });

  it("nenhuma volta para AINDA_SEM_CLASSE nem vira ferramenta", () => {
    for (const rota of [...DECIDIDAS.map(([r]) => r), ESPERA_A_MIA_20]) {
      expect(AINDA_SEM_CLASSE).not.toContain(rota);
      expect(CLASSE_DA_ROTA[rota]?.classe).not.toBe("ferramenta");
    }
  });

  it("channel-sessions/[id]/ai-access segue em AINDA_SEM_CLASSE, sem classe, até o Gabriel decidir", () => {
    expect(AINDA_SEM_CLASSE).toContain("channel-sessions/[id]/ai-access");
    expect(CLASSE_DA_ROTA["channel-sessions/[id]/ai-access"]).toBeUndefined();
  });
});

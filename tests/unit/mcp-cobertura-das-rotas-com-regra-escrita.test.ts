// @vitest-environment node
/**
 * FORK MIA (MIA-665, dívida 25) · AS 27 ROTAS QUE JÁ TINHAM REGRA ESCRITA GANHARAM CLASSE.
 *
 * Estavam em `AINDA_SEM_CLASSE` desde 01/12 com "pede decisão", mas a decisão já
 * estava escrita: no `docs/fork/mcp-de-implantacao.md`, no
 * `docs/fork/pagamento-no-inicio.md` ou numa irmã já classificada. Nenhuma virou
 * ferramenta: este teste segura a classe de cada uma e a fonte no motivo, para
 * que ninguém mude a classe sem ler de onde ela veio
 * (`lib/mcp-plataforma/cobertura-das-rotas.ts`).
 *
 * As duas rotas de máquina de `system/*` entram em `PREFIXOS_DE_INFRAESTRUTURA`
 * pelo prefixo exato, e `system/update` (o clique do dono) fica na tela, fora de
 * qualquer prefixo.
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

type Esperada = [rota: string, classe: "dia_a_dia" | "fica_na_tela" | "credencial", noMotivo: string];

/** A classe de cada uma e o pedaço do motivo que aponta a fonte. */
const COM_REGRA_ESCRITA: readonly Esperada[] = [
  ["broadcasts/[id]/disparar", "dia_a_dia", "MIA-552"],
  ["automation-rules/runs/[runId]/disparar", "dia_a_dia", "plataforma_garantir_automacao"],
  ["automation-rules/runs/[runId]/resend", "dia_a_dia", "plataforma_garantir_automacao"],
  ["mensagens-agendadas", "dia_a_dia", "mandar mensagem"],
  ["mensagens-agendadas/[id]", "dia_a_dia", "mandar mensagem"],
  ["leads/bulk", "dia_a_dia", "mover card"],
  ["contacts/merge", "dia_a_dia", "contacts/[id]/mesma-pessoa"],
  ["empresas/mesclar", "dia_a_dia", "contacts/[id]/mesma-pessoa"],
  ["carteira/compras", "fica_na_tela", "pagamento-no-inicio.md, seção 8"],
  ["carteira/compras/[id]/conferir", "fica_na_tela", "MIA-552"],
  ["cobranca/assinatura/sincronizar", "fica_na_tela", "A área de cobrança"],
  ["cobranca/pagamento-inicial/conferir", "fica_na_tela", "pagamento-no-inicio.md, seção 8"],
  ["cobranca/pagamento-inicial/cupom", "fica_na_tela", "Cupons, parceiros e comissão"],
  ["cobranca/pagamento-inicial/plano", "fica_na_tela", "plataforma_atribuir_plano"],
  ["lgpd/anonymize", "fica_na_tela", "não anonimiza parceiro"],
  ["lgpd/requests/[id]/approve", "fica_na_tela", "fora do MCP, de propósito"],
  ["lgpd/requests/[id]/art12", "fica_na_tela", "fora do MCP, de propósito"],
  ["relatorios/exportar", "fica_na_tela", "MIA-616"],
  ["relatorios/lista", "fica_na_tela", "MIA-616"],
  ["marca/logo", "fica_na_tela", "broadcasts/midia"],
  ["modulos/instalar", "fica_na_tela", "extensions/install"],
  ["system/update", "fica_na_tela", "mia-implantacao"],
  ["tenants/provision", "credencial", "dsk_"],
  ["admin/tenants/[id]/impersonate", "credencial", "token próprio"],
  ["admin/impersonate/end", "credencial", "token próprio"],
];

/** As duas rotas de máquina, cada uma pelo prefixo exato. */
const DE_MAQUINA = ["system/agent", "system/relogio/tick"] as const;

function cobertaPorPrefixo(rota: string): string[] {
  return PREFIXOS_DE_INFRAESTRUTURA.filter(
    (p) => rota === p.prefixo || rota.startsWith(`${p.prefixo}/`),
  ).map((p) => p.prefixo);
}

describe("MIA-665: as 27 rotas com regra escrita saíram de AINDA_SEM_CLASSE", () => {
  it("são 27, sem repetir", () => {
    const todas = [...COM_REGRA_ESCRITA.map(([r]) => r), ...DE_MAQUINA];
    expect(todas).toHaveLength(27);
    expect(new Set(todas).size).toBe(27);
  });

  it.each(COM_REGRA_ESCRITA)("%s é %s, com a fonte no motivo", (rota, classe, noMotivo) => {
    expect(AINDA_SEM_CLASSE).not.toContain(rota);
    const c = CLASSE_DA_ROTA[rota];
    expect(c?.classe).toBe(classe);
    const motivo = c && "motivo" in c ? (c.motivo ?? "") : "";
    expect(motivo.trim()).not.toBe("");
    expect(motivo).toContain(noMotivo);
    expect(cobertaPorPrefixo(rota)).toEqual([]);
  });

  it.each(DE_MAQUINA)("%s é infraestrutura pelo prefixo exato", (rota) => {
    expect(AINDA_SEM_CLASSE).not.toContain(rota);
    expect(CLASSE_DA_ROTA[rota]).toBeUndefined();
    expect(cobertaPorPrefixo(rota)).toEqual([rota]);
    const p = PREFIXOS_DE_INFRAESTRUTURA.find((x) => x.prefixo === rota);
    expect(p?.motivo.trim()).not.toBe("");
  });

  it("nenhum prefixo abre system/* inteiro nem cobre system/update", () => {
    expect(PREFIXOS_DE_INFRAESTRUTURA.map((p) => p.prefixo)).not.toContain("system");
    expect(cobertaPorPrefixo("system/update")).toEqual([]);
  });

  it("as irmãs que pedem decisão de verdade continuam na lista, sem classe", () => {
    for (const rota of [
      "admin/tenants/[id]/suspend",
      "admin/tenants/[id]/reactivate",
      "admin/platform-admins",
      "cadencias/[id]",
      "cadencias/[id]/inscricoes",
      "channels/templates/[id]",
      "voice/opt-in",
    ]) {
      expect(AINDA_SEM_CLASSE).toContain(rota);
      expect(CLASSE_DA_ROTA[rota]).toBeUndefined();
    }
  });
});

// @vitest-environment node
/**
 * FORK MIA (MIA-616, dívida 25) · AS 13 ROTAS QUE SOBRAVAM SEM DECISÃO GANHARAM CLASSE.
 *
 * Estavam em `AINDA_SEM_CLASSE` desde 01/12 sem esperar ninguém: as que não
 * gravam (ou só registram), dois arquivos binários, a agenda do celular, a voz
 * sem fiação no fork e as cadências de e-mail. Nenhuma virou ferramenta: este
 * teste segura a decisão de cada uma, para que ninguém mude a classe sem ler o
 * motivo (`lib/mcp-plataforma/cobertura-das-rotas.ts`).
 *
 * Das 13 da tarefa, três chegaram classificadas pela .126 e ficam com quem as
 * classificou: `ai/knowledge/busca` e `ai/voz/preview` (#258, fatia IA) e
 * `settings/sons` (#259, configuração). A irmã `ai/voz` virou ferramenta no
 * #258 e saiu daqui.
 *
 * A cobertura da árvore inteira continua em `mcp-cobertura-das-rotas.test.ts`.
 * Banco nenhum: só lê o mapa.
 */
import { describe, expect, it } from "vitest";

import { AINDA_SEM_CLASSE, CLASSE_DA_ROTA } from "@/lib/mcp-plataforma/cobertura-das-rotas";

/** Ficam na tela, com o pedaço do motivo que explica a decisão. */
const FICAM_NA_TELA: ReadonlyArray<[rota: string, noMotivo: string]> = [
  ["external-db/connections/[id]/recipes/preview", "Não grava nada"],
  ["relatorios/valores", "só lê"],
  ["metrics/atrito", "régua do abandono"],
  ["contacts/import/agenda", "agenda do celular"],
  ["broadcasts/midia", "MIA-552"],
  ["products/[id]/ai-presentation/audio", "MIA-552"],
  ["phone-numbers", "sem fiação no fork"],
  ["phone-numbers/[id]", "sem fiação no fork"],
];

/** Esperam a MIA-20 (cadências, conta Resend e ouvidoria, espera decisão do Gabriel). */
const ESPERAM_A_MIA_20 = ["cadencias", "cadencias/configuracao"] as const;

describe("MIA-616: as 10 rotas saíram de AINDA_SEM_CLASSE", () => {
  it.each(FICAM_NA_TELA)("%s fica na tela, com o motivo", (rota, noMotivo) => {
    expect(AINDA_SEM_CLASSE).not.toContain(rota);
    const classe = CLASSE_DA_ROTA[rota];
    expect(classe?.classe).toBe("fica_na_tela");
    expect(classe && "motivo" in classe ? classe.motivo : "").toContain(noMotivo);
  });

  it.each(ESPERAM_A_MIA_20)("%s é pendente da MIA-20", (rota) => {
    expect(AINDA_SEM_CLASSE).not.toContain(rota);
    expect(CLASSE_DA_ROTA[rota]).toEqual({ classe: "pendente", tarefa: "MIA-20" });
  });

  // `broadcasts/[id]/disparar` saiu desta lista na MIA-665 (dia a dia, regra escrita na MIA-552):
  // a prova dela está em `mcp-cobertura-das-rotas-com-regra-escrita.test.ts`.
  it("as irmãs que pedem decisão continuam na lista, sem classe", () => {
    for (const rota of ["cadencias/[id]", "cadencias/[id]/inscricoes"]) {
      expect(AINDA_SEM_CLASSE).toContain(rota);
      expect(CLASSE_DA_ROTA[rota]).toBeUndefined();
    }
  });
});

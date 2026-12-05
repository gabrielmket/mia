import { describe, expect, it } from "vitest";

import {
  avaliarNumerosPorQr,
  FILTRO_DOS_NUMEROS_POR_QR_NA_SAUDE,
  lerLinhasDosNumerosPorQr,
  type LinhaDoNumeroPorQr,
} from "./numeros-por-qr-na-saude";

/**
 * FORK MIA (MIA-440) — a régua do bloco `canais` da saúde.
 *
 * O caso que a fez nascer: em 01/12/2026 os números por QR caíram juntos, em
 * laço `STARTING`/`FAILED` sem QR, e a saúde seguiu verde. E o caso que ela não
 * pode acusar: logo depois de todo deploy os números ficam uns 3 minutos fora.
 *
 *     npx vitest run lib/channels/numeros-por-qr-na-saude.test.ts
 */

const AGORA = new Date("2026-12-01T00:50:00.000Z");
const haMin = (m: number) => new Date(AGORA.getTime() - m * 60_000).toISOString();

function numero(p: Partial<LinhaDoNumeroPorQr> = {}): LinhaDoNumeroPorQr {
  return { status: "WORKING", last_status_change_at: haMin(600), mia_fora_desde: null, mia_qr_no_episodio: false, ...p };
}

const avaliar = (linhas: LinhaDoNumeroPorQr[]) => avaliarNumerosPorQr({ linhas }, AGORA);

describe("canais na saúde: a régua", () => {
  it("⭐ a noite de 01/12: oito números fora há 30 min, em laço sem QR → queda em massa e alerta", () => {
    const linhas = Array.from({ length: 8 }, (_, i) =>
      numero({
        status: i % 2 ? "FAILED" : "STARTING",
        // O laço move o carimbo do upstream a cada volta; o relógio nosso, não.
        last_status_change_at: haMin(1),
        mia_fora_desde: haMin(35 - i),
      }),
    );
    expect(avaliar(linhas)).toEqual({
      por_qr: 8,
      conectados: 0,
      fora: 8,
      fora_ha_10_min: 8,
      em_laco_sem_qr: 8,
      caidos_juntos: 8,
      queda_em_massa: true,
      alerta: true,
    });
  });

  it("⭐ o piscar do deploy: todos STOPPED há 3 min → contados como fora, sem alerta", () => {
    const linhas = Array.from({ length: 8 }, () => numero({ status: "STOPPED", mia_fora_desde: haMin(3) }));
    expect(avaliar(linhas)).toMatchObject({ fora: 8, fora_ha_10_min: 0, caidos_juntos: 0, queda_em_massa: false, alerta: false });
  });

  it("todos de pé: tudo zero, sem alerta", () => {
    expect(avaliar([numero(), numero(), numero()])).toEqual({
      por_qr: 3,
      conectados: 3,
      fora: 0,
      fora_ha_10_min: 0,
      em_laco_sem_qr: 0,
      caidos_juntos: 0,
      queda_em_massa: false,
      alerta: false,
    });
  });

  it("⭐ um número só em laço sem QR acende o alerta, sem ser queda em massa", () => {
    const r = avaliar([numero(), numero(), numero({ status: "STARTING", mia_fora_desde: haMin(20) })]);
    expect(r).toMatchObject({ em_laco_sem_qr: 1, caidos_juntos: 1, queda_em_massa: false, alerta: true });
  });

  it("o número que mostrou QR no episódio não é laço (há gente no celular)", () => {
    const r = avaliar([numero({ status: "FAILED", mia_fora_desde: haMin(20), mia_qr_no_episodio: true })]);
    expect(r).toMatchObject({ fora_ha_10_min: 1, em_laco_sem_qr: 0, alerta: false });
  });

  it("SCAN_QR_CODE e STOPPED há muito tempo contam como fora, não como laço", () => {
    const r = avaliar([
      numero({ status: "SCAN_QR_CODE", mia_fora_desde: haMin(120), mia_qr_no_episodio: true }),
      numero({ status: "STOPPED", mia_fora_desde: haMin(300) }),
    ]);
    expect(r).toMatchObject({ fora_ha_10_min: 2, em_laco_sem_qr: 0 });
  });

  it("⭐ quedas antigas e separadas não são 'juntas': três números caídos em dias diferentes não fazem massa", () => {
    const r = avaliar([
      numero({ status: "STOPPED", mia_fora_desde: haMin(60 * 24 * 3) }),
      numero({ status: "STOPPED", mia_fora_desde: haMin(60 * 24) }),
      numero({ status: "STOPPED", mia_fora_desde: haMin(60) }),
      numero(),
    ]);
    expect(r).toMatchObject({ fora_ha_10_min: 3, caidos_juntos: 1, queda_em_massa: false, alerta: false });
  });

  it("três de oito caídos na mesma janela de 15 min fazem queda em massa; dois não", () => {
    const de = (n: number) => Array.from({ length: n }, (_, i) => numero({ status: "STOPPED", mia_fora_desde: haMin(30 + i * 5) }));
    const tres = avaliar([...de(3), ...Array.from({ length: 5 }, () => numero())]);
    expect(tres).toMatchObject({ caidos_juntos: 3, queda_em_massa: true, alerta: true });

    const dois = avaliar([...de(2), ...Array.from({ length: 6 }, () => numero())]);
    expect(dois).toMatchObject({ caidos_juntos: 2, queda_em_massa: false });
  });

  it("instalação com dois números: os dois caídos juntos já são queda em massa; com um, nunca", () => {
    const dois = avaliar([
      numero({ status: "STOPPED", mia_fora_desde: haMin(20) }),
      numero({ status: "STOPPED", mia_fora_desde: haMin(25) }),
    ]);
    expect(dois).toMatchObject({ queda_em_massa: true });
    expect(avaliar([numero({ status: "STOPPED", mia_fora_desde: haMin(20) })])).toMatchObject({ queda_em_massa: false });
  });

  it("sem relógio (fora desde antes da 9181), a idade vem do last_status_change_at", () => {
    const r = avaliar([numero({ status: "STOPPED", mia_fora_desde: null, last_status_change_at: haMin(40) })]);
    expect(r).toMatchObject({ fora_ha_10_min: 1 });
  });

  it("sem data nenhuma, conta como fora e nunca como fora há 10 min", () => {
    const r = avaliar([numero({ status: "FAILED", mia_fora_desde: null, last_status_change_at: null })]);
    expect(r).toMatchObject({ fora: 1, fora_ha_10_min: 0, em_laco_sem_qr: 0, alerta: false });
  });

  it("sem números por QR: tudo zero, sem alerta", () => {
    expect(avaliar([])).toMatchObject({ por_qr: 0, alerta: false, queda_em_massa: false });
  });

  it("falha de leitura: tudo null com o motivo (desconhecido não é 'tudo bem')", () => {
    expect(avaliarNumerosPorQr({ falha: "falha_de_leitura" }, AGORA)).toEqual({
      por_qr: null,
      conectados: null,
      fora: null,
      fora_ha_10_min: null,
      em_laco_sem_qr: null,
      caidos_juntos: null,
      queda_em_massa: null,
      alerta: null,
      motivo: "falha_de_leitura",
    });
  });
});

describe("canais na saúde: a leitura", () => {
  it("lê as linhas do PostgREST; forma inesperada é falha, nunca zero números", () => {
    expect(
      lerLinhasDosNumerosPorQr([
        { status: "STARTING", last_status_change_at: haMin(1), mia_fora_desde: haMin(20), mia_qr_no_episodio: false },
      ]),
    ).toEqual({
      linhas: [{ status: "STARTING", last_status_change_at: haMin(1), mia_fora_desde: haMin(20), mia_qr_no_episodio: false }],
    });
    expect(lerLinhasDosNumerosPorQr({ code: "PGRST" })).toEqual({ falha: "falha_de_leitura" });
    expect(lerLinhasDosNumerosPorQr([null])).toEqual({ falha: "falha_de_leitura" });
  });

  it("o recorte é número por QR, com telefone, não arquivado; o telefone é filtro, não coluna lida", () => {
    expect(FILTRO_DOS_NUMEROS_POR_QR_NA_SAUDE).toContain("phone_number=not.is.null");
    expect(FILTRO_DOS_NUMEROS_POR_QR_NA_SAUDE).toContain("archived_at=is.null");
    expect(FILTRO_DOS_NUMEROS_POR_QR_NA_SAUDE).toMatch(/provider=eq\.\w+/);
  });
});

// @vitest-environment node
import { describe, expect, it } from "vitest";

import { componentesDaMeta } from "@/lib/channels/meta/criar-template";
import { componentesDaEdicao } from "@/lib/channels/meta/editar-template";

/**
 * A EDIÇÃO MANDA O QUE O MODELO JÁ TEM — dívida D10 (MIA-738).
 *
 * A edição da Meta (`POST /{template-id}`) troca a lista INTEIRA de
 * componentes. A rota montava do zero só com o pedido, e a tela manda só o
 * corpo: o cabeçalho, o rodapé e os botões sumiam lá na primeira edição.
 *
 * Os quatro formatos abaixo são os que existem na produção (só a estrutura foi
 * lida; o texto é fictício). Em cada um, trocar o corpo mantém o resto byte a
 * byte. Depois, um caso por regra de `componentesDaEdicao`.
 *
 *     npx vitest run lib/channels/meta/editar-template.test.ts
 */

const CABECALHO = { type: "HEADER", format: "TEXT", text: "Academia Alfa" };
const RODAPE = { type: "FOOTER", text: "Responda SAIR para não receber mais" };
const BOTOES = {
  type: "BUTTONS",
  buttons: [
    { type: "QUICK_REPLY", text: "Quero participar" },
    { type: "QUICK_REPLY", text: "Parar promoções" },
  ],
};
const corpo = (text: string, example?: unknown) =>
  example === undefined ? { type: "BODY", text } : { type: "BODY", text, example };

const ok = (r: ReturnType<typeof componentesDaEdicao>) => {
  if (!r.ok) throw new Error(`esperava ok, veio ${r.motivo}`);
  return r.components;
};

describe("os quatro formatos da produção: trocar o corpo mantém o resto", () => {
  it("só corpo, mais botões de resposta rápida", () => {
    const guardados = [corpo("Sua aula experimental está confirmada."), BOTOES];
    const r = ok(componentesDaEdicao(guardados, { body: "Sua aula de sábado está confirmada." }));
    expect(r).toEqual([corpo("Sua aula de sábado está confirmada."), BOTOES]);
    expect(JSON.stringify(r[1])).toBe(JSON.stringify(BOTOES));
  });

  it("cabeçalho de texto, corpo e botões", () => {
    const guardados = [CABECALHO, corpo("A Lista de Outubro abriu."), BOTOES];
    const r = ok(componentesDaEdicao(guardados, { body: "A Lista de Outubro abriu hoje." }));
    expect(r).toEqual([CABECALHO, corpo("A Lista de Outubro abriu hoje."), BOTOES]);
    expect(JSON.stringify(r[0])).toBe(JSON.stringify(CABECALHO));
    expect(JSON.stringify(r[2])).toBe(JSON.stringify(BOTOES));
  });

  it("cabeçalho de texto e corpo", () => {
    const guardados = [CABECALHO, corpo("Seu plano vence semana que vem.")];
    const r = ok(componentesDaEdicao(guardados, { body: "Seu plano vence na sexta." }));
    expect(r).toEqual([CABECALHO, corpo("Seu plano vence na sexta.")]);
  });

  it("corpo com exemplo, mais botões", () => {
    const exemplo = { body_text: [["Ana", "sábado"]] };
    const guardados = [corpo("Oi, {{1}}! Sua aula é {{2}}.", exemplo), BOTOES];
    const r = ok(componentesDaEdicao(guardados, { body: "Olá, {{1}}! A sua aula é {{2}}." }));
    expect(r).toEqual([corpo("Olá, {{1}}! A sua aula é {{2}}.", exemplo), BOTOES]);
  });

  it("o rodapé guardado também fica", () => {
    const guardados = [CABECALHO, corpo("Texto antigo."), RODAPE, BOTOES];
    const r = ok(componentesDaEdicao(guardados, { body: "Texto novo." }));
    expect(r).toEqual([CABECALHO, corpo("Texto novo."), RODAPE, BOTOES]);
  });
});

describe("corpo", () => {
  it("com exemplos, o exemplo é montado como na criação (só os que o texto usa)", () => {
    const guardados = [corpo("Oi, {{1}}!", { body_text: [["Ana"]] })];
    const r = ok(
      componentesDaEdicao(guardados, {
        body: "Oi, {{1}}! Até {{2}}.",
        exemplos: ["Bruno", "sábado", "sobra"],
      }),
    );
    expect(r).toEqual([corpo("Oi, {{1}}! Até {{2}}.", { body_text: [["Bruno", "sábado"]] })]);
  });

  it("com exemplos e sem variável, não vai exemplo", () => {
    const r = ok(componentesDaEdicao([corpo("Oi!")], { body: "Olá!", exemplos: ["Ana"] }));
    expect(r).toEqual([corpo("Olá!")]);
  });

  it("sem exemplos e com outro número de variáveis, vai como na criação (a Meta recusa)", () => {
    const guardados = [corpo("Oi, {{1}}!", { body_text: [["Ana"]] })];
    const r = ok(componentesDaEdicao(guardados, { body: "Oi, {{1}}! Até {{2}}." }));
    expect(r).toEqual([corpo("Oi, {{1}}! Até {{2}}.", { body_text: [[]] })]);
  });

  it("sem variável no texto novo, o exemplo guardado não vai", () => {
    const guardados = [corpo("Oi, {{1}}!", { body_text: [["Ana"]] })];
    expect(ok(componentesDaEdicao(guardados, { body: "Oi!" }))).toEqual([corpo("Oi!")]);
  });

  it("modelo de variável nomeada mantém o exemplo guardado com o mesmo número", () => {
    const exemplo = { body_text_named_params: [{ param_name: "nome", example: "Ana" }] };
    const guardados = [corpo("Oi, {{nome}}!", exemplo)];
    const r = ok(componentesDaEdicao(guardados, { body: "Olá, {{nome}}!" }));
    expect(r).toEqual([corpo("Olá, {{nome}}!", exemplo)]);
  });
});

describe("cabeçalho", () => {
  it("header_texto troca o texto do cabeçalho de texto guardado", () => {
    const guardados = [CABECALHO, corpo("Texto."), BOTOES];
    const r = ok(componentesDaEdicao(guardados, { body: "Texto.", header_texto: "Academia Beta" }));
    expect(r).toEqual([
      { type: "HEADER", format: "TEXT", text: "Academia Beta" },
      corpo("Texto."),
      BOTOES,
    ]);
  });

  it("header_texto sem cabeçalho guardado cria um de texto, no lugar da Meta (primeiro)", () => {
    const guardados = [corpo("Texto."), BOTOES];
    const r = ok(componentesDaEdicao(guardados, { body: "Texto.", header_texto: "Academia Alfa" }));
    expect(r).toEqual([CABECALHO, corpo("Texto."), BOTOES]);
  });

  it("header_texto em cabeçalho de mídia é recusado (vira 422 na rota)", () => {
    const guardados = [
      { type: "HEADER", format: "IMAGE", example: { header_handle: ["handle-ficticio"] } },
      corpo("Texto."),
    ];
    expect(componentesDaEdicao(guardados, { body: "Texto.", header_texto: "Academia Alfa" })).toEqual({
      ok: false,
      motivo: "cabecalho_de_midia",
    });
  });

  it("cabeçalho de mídia fica intacto quando só o corpo muda", () => {
    const midia = { type: "HEADER", format: "IMAGE", example: { header_handle: ["handle-ficticio"] } };
    const r = ok(componentesDaEdicao([midia, corpo("Texto.")], { body: "Outro texto." }));
    expect(r).toEqual([midia, corpo("Outro texto.")]);
  });

  it("header_texto vazio conta como não enviado: o guardado fica", () => {
    const r = ok(componentesDaEdicao([CABECALHO, corpo("Texto.")], { body: "Texto.", header_texto: "  " }));
    expect(r).toEqual([CABECALHO, corpo("Texto.")]);
  });
});

describe("rodapé, botões e ordem", () => {
  it("footer troca o texto do rodapé guardado", () => {
    const guardados = [corpo("Texto."), RODAPE];
    const r = ok(componentesDaEdicao(guardados, { body: "Texto.", footer: "Academia Alfa" }));
    expect(r).toEqual([corpo("Texto."), { type: "FOOTER", text: "Academia Alfa" }]);
  });

  it("footer sem rodapé guardado cria um", () => {
    const r = ok(componentesDaEdicao([corpo("Texto."), BOTOES], { body: "Texto.", footer: "Até logo" }));
    expect(r).toEqual([corpo("Texto."), { type: "FOOTER", text: "Até logo" }, BOTOES]);
  });

  it("botões ficam exatamente como guardados, inclusive campos que não conhecemos", () => {
    const botoes = {
      type: "BUTTONS",
      buttons: [{ type: "PHONE_NUMBER", text: "Ligar", phone_number: "+550000000000", extra: { a: 1 } }],
    };
    const r = ok(componentesDaEdicao([corpo("Texto."), botoes], { body: "Outro." }));
    expect(r[1]).toBe(botoes);
  });

  it("a ordem sai a da Meta (cabeçalho, corpo, rodapé, botões), mesmo guardada fora dela", () => {
    const guardados = [BOTOES, RODAPE, corpo("Texto."), CABECALHO];
    const r = ok(componentesDaEdicao(guardados, { body: "Novo." }));
    expect(r.map((c) => c.type)).toEqual(["HEADER", "BODY", "FOOTER", "BUTTONS"]);
  });

  it("componente de tipo desconhecido vai no fim, intacto", () => {
    const estranho = { type: "LIMITED_TIME_OFFER", limited_time_offer: { text: "Só hoje" } };
    const r = ok(componentesDaEdicao([corpo("Texto."), estranho, BOTOES], { body: "Novo." }));
    expect(r).toEqual([corpo("Novo."), BOTOES, estranho]);
  });
});

describe("linha antiga, sem components", () => {
  it.each([null, undefined, []])("components %j cai na montagem da criação, com o que veio", (vazio) => {
    const pedido = { body: "Oi, {{1}}!", header_texto: "Academia Alfa", footer: "Até logo", exemplos: ["Ana"] };
    const r = ok(componentesDaEdicao(vazio, pedido));
    expect(r).toEqual(
      componentesDaMeta({
        name: "x",
        language: "pt_BR",
        category: "UTILITY",
        body: "Oi, {{1}}!",
        header: "Academia Alfa",
        footer: "Até logo",
        exemplos: ["Ana"],
      }),
    );
    // O cabeçalho do pedido chega (antes se perdia no `header_texto` × `header`).
    expect(r[0]).toEqual(CABECALHO);
  });
});

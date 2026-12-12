/**
 * Duas telas do épico que não tinham teste de tela nenhum: criar um agente
 * (`/app/ai/agents/new`) e olhar o consumo de IA (`/app/ai/usage`).
 *
 * A diferença deste spec para os outros do repo é de propósito: o agente é
 * criado **pela interface**, preenchendo o formulário como uma pessoa faria, em
 * vez de aparecer pronto por seed. Seed prova que a tela funciona quando alguém
 * já colocou os dados lá; não prova que alguém consegue chegar lá sozinho.
 *
 * O que ele NÃO consegue provar, e por quê: a organização de teste já tem
 * credencial de IA e número de WhatsApp (outros seeds do repo criam), e o caso
 * "instalei agora e não tenho nada" não se monta daqui — a página é Server
 * Component, as duas listagens acontecem NO SERVIDOR, e interceptar no
 * navegador não as alcança (a primeira versão tentava, e passava sem medir
 * nada). Esse caso é coberto onde ele cabe: no componente, por
 * `tests/unit/agente-salva-sem-numero-conectado.test.tsx` (a tela SEM nenhum
 * número na lista), e no banco, por
 * `tests/invariants/rascunho-de-agente-sem-numero.test.ts` (o rascunho sem
 * número entra e não publica). Aqui fica o que só a tela real prova.
 *
 * Locale pt-BR fixado no arquivo: sem isso o navegador de teste roda en-US e
 * campos `<input type="date">` aparecem como mm/dd/yyyy, que parece defeito do
 * produto e é do ambiente.
 */
import * as fs from "node:fs";
import * as path from "node:path";

import { test, expect, type Page } from "./helpers/test";

import { abrirConfiguracoesAvancadas } from "./helpers/editor-do-agente";
import { loginComoAdmin, loginComoDono, lerCreds, type CredsE2E } from "./helpers/login-admin";
import { afirmarDonoDoServidor } from "./utils/precondicao";

const EVIDENCIA = path.join(process.cwd(), "evidence", "ia-360-w1");

let creds: CredsE2E = lerCreds();

test.use({ locale: "pt-BR" });

// 240s e não 120s: o orçamento inclui UMA re-semeadura de credenciais, que o
// login dispara sozinho quando outra sessão rotaciona o fator TOTP deste banco
// compartilhado. Medido: o primeiro caso da bateria estourava 120s só nisso.
test.describe.configure({ timeout: 240_000 });

test.beforeEach(() => {
  fs.mkdirSync(EVIDENCIA, { recursive: true });
});

test.describe("Criar um agente pela tela", () => {
  // NESTE FORK quem escolhe provedor, modelo e chave é a PLATAFORMA
  // (`podeConfigurarChaveDeIa`, lib/ai/custo-e-da-plataforma.ts): para o admin do
  // cliente o bloco "A inteligência que ele usa" nem aparece. O formulário que
  // estes casos medem — o que diz o que falta e deixa escolher — é o do dono do
  // servidor, que no seed também é admin desta organização.
  //
  // O `platform_admins` do `e2e-dono` é AFIRMADO aqui (e concedido se faltar):
  // quem o promove é `seed-e2e-system-update`, que o CI não roda como passo. Na
  // parte 1 ela passava com o dono já promovido pela vizinhança; desde a v1.88 mora na
  // parte 7, sem essa vizinha, e o formulário abria como o do CLIENTE (sem o
  // cartão da IA), reprovando o primeiro caso pela ordem de execução.
  test.beforeEach(async ({ page }) => {
    await afirmarDonoDoServidor(creds.users.dono!.email);
    creds = await loginComoDono(page, creds);
  });

  test("o formulário abre e diz o que falta antes de deixar criar", async ({ page }) => {
    await page.goto("/app/ai/agents/new");
    await expect(page.getByRole("heading", { name: /novo agent/i })).toBeVisible();
    // Agente novo abre no modo simples (doc 434); as exigências medidas aqui são do avançado.
    await abrirConfiguracoesAvancadas(page);

    // O botão nasce bloqueado: a tela não deixa criar um agente pela metade.
    const criar = page.getByRole("button", { name: /criar agent/i });
    await expect(criar).toBeDisabled();

    // E ela diz o que falta — as exigências que o servidor também impõe.
    // Escritas como instrução, não como acusação — um formulário recém-aberto
    // que já diz "obrigatório" em vermelho trata o usuário como quem errou.
    for (const exigencia of [/escolha o modelo/i, /escolha a chave de acesso/i]) {
      await expect(page.getByText(exigencia).first()).toBeVisible();
    }

    // ⚠️ O NÚMERO DE WHATSAPP NÃO ESTÁ NESSA LISTA, e a ausência é o teste.
    //
    // Ele já esteve: a tela cobrava o número para SALVAR, e numa instalação
    // nova — onde não existe uma linha em `channel_sessions` — isso trancava o
    // rascunho de quem tinha acabado de escrever o prompt do atendente. Hoje o
    // número é requisito para PUBLICAR, e a tela diz isso em vez de acusar
    // falta (migration 0239, `lib/ai/agents/bloqueio-de-publicacao.ts`).
    await expect(
      page.getByText(/o rascunho salva|rascunho salva sem ele/i).first(),
    ).toBeVisible();

    await page.screenshot({
      path: path.join(EVIDENCIA, "w1-nova-01-tela-de-criar.png"),
      fullPage: true,
    });
  });

  test("preencho como uma pessoa faria e o agente nasce, com as capacidades que liguei", async ({
    page,
  }) => {
    await page.goto("/app/ai/agents/new");
    const nome = `Recepção da Clínica ${Date.now()}`;
    await abrirConfiguracoesAvancadas(page);

    await page.locator("#name").fill(nome);
    await page
      .locator("textarea")
      .first()
      .fill(
        "Você é a recepção de uma clínica odontológica. Atenda com educação, responda dúvidas sobre horários e ajude a marcar consulta.",
      );

    // Os três campos que a tela exige. São comboboxes do Radix, NÃO `<select>`
    // nativo: não existe `<option>` no DOM até o menu abrir, e procurar por
    // `option` devolve zero — que lê como "a tela não tem modelo nenhum" quando
    // na verdade o instrumento é que estava olhando o lugar errado.
    for (const id of ["model", "credential_id", "channel_session_id"]) {
      const gatilho = page.locator(`#${id}`);
      if ((await gatilho.count()) === 0) continue;
      await gatilho.click();
      const opcoes = page.getByRole("option");
      const quantas = await opcoes.count();
      expect(quantas, `o campo "${id}" abriu sem nenhuma opção para escolher`).toBeGreaterThan(0);
      await opcoes.first().click();
      await expect(gatilho).not.toContainText(/^Selecione/);
    }

    // Liga uma jornada de trabalho — o caminho que a W1 entregou.
    await page.getByTestId("switch-pacote-atender").click();
    await expect(page.getByTestId("pacote-atender")).toHaveAttribute("data-estado", "ligado");
    const ligadas = await page.getByTestId("consumo-teto").textContent();

    await page.screenshot({
      path: path.join(EVIDENCIA, "w1-nova-02-preenchido.png"),
      fullPage: true,
    });

    const criar = page.getByRole("button", { name: /criar agent/i });
    await expect(criar).toBeEnabled();
    await criar.click();

    // Nasceu: a tela navega para o agente criado.
    await page.waitForURL(/\/app\/ai\/agents\/[0-9a-f-]{36}/, { timeout: 30_000 });
    await expect(page.getByText(nome).first()).toBeVisible();

    // E as capacidades que liguei ANTES de criar sobreviveram ao nascimento —
    // é aqui que uma tela de criação costuma perder metade do formulário.
    await page.getByTestId("tool-picker").waitFor({ state: "visible", timeout: 60_000 });
    await expect(page.getByTestId("consumo-teto")).toHaveText(ligadas!.trim());
    await expect(page.getByTestId("pacote-atender")).toHaveAttribute("data-estado", "ligado");

    await page.screenshot({
      path: path.join(EVIDENCIA, "w1-nova-03-agente-criado.png"),
      fullPage: true,
    });

    // Aparece na lista, que é onde a pessoa vai procurar depois.
    await page.goto("/app/ai/agents");
    await expect(page.getByText(nome).first()).toBeVisible({ timeout: 30_000 });
  });

  test("a tela oferece caminho para o que ela exige, sem exigir que o usuário adivinhe", async ({
    page,
  }) => {
    await page.goto("/app/ai/agents/new");
    await expect(page.getByRole("heading", { name: /novo agent/i })).toBeVisible();
    await abrirConfiguracoesAvancadas(page);

    // ⚠️ O QUE ESTE CASO NÃO CONSEGUE MEDIR, declarado em vez de fingido: o
    // estado "instalei agora e não tenho credencial nem número". A primeira
    // versão tentava montá-lo interceptando as listagens no navegador e passava
    // sem medir nada — a página é Server Component, as duas consultas acontecem
    // NO SERVIDOR, e interceptar no browser não alcança. Montar o estado de
    // verdade exigiria uma organização zerada, que este banco (compartilhado
    // por quatro frentes) não tem. Onde ele é medido está no cabeçalho deste
    // arquivo.
    //
    // O que dá para cobrar sempre: a tela exige credencial para criar e número
    // para publicar — então ela precisa dizer ONDE se consegue cada um. Sem
    // isso, quem não tem trava sem pista, e quem tem mas quer outro também.
    const caminhos = await page.evaluate(() =>
      [...document.querySelectorAll("a[href]")]
        .map((a) => `${(a.textContent ?? "").trim()} -> ${a.getAttribute("href")}`)
        .filter((t) => /credencial|conex|whatsapp|numero|número|canal/i.test(t)),
    );

    expect(
      caminhos.length,
      "a tela exige credencial e número de WhatsApp e não oferece nenhum link para conseguir os dois",
    ).toBeGreaterThan(0);
  });
});

test.describe("Olhar o consumo de IA", () => {
  test.beforeEach(async ({ page }) => {
    creds = await loginComoAdmin(page, creds);
  });

  /**
   * NESTE FORK a tela de consumo é da PLATAFORMA, não do cliente: quem paga o
   * provedor é quem opera, e o valor ali é o preço de custo do atendimento que o
   * cliente compra (lib/ai/custo-e-da-plataforma.ts). O usuário deste arquivo é
   * admin de TENANT — e é justamente ele que não pode chegar lá.
   *
   * O caso que sobrou mede a fronteira, que é o que passou a importar: o menu
   * esconder não é gate, então o teste vai pela URL, que é como alguém chegaria.
   */
  test("admin do cliente não alcança a tela de custo, nem pela URL", async ({ page }) => {
    await page.goto("/app/ai/usage");
    await page.waitForLoadState("networkidle");

    expect(page.url(), "a tela de custo abriu para um admin de tenant").not.toContain("/app/ai/usage");
    const corpo = await page.locator("body").innerText();
    expect(/custo no período/i.test(corpo), "o valor vazou na tela de recusa").toBe(false);

    await page.screenshot({
      path: path.join(EVIDENCIA, "w1-uso-01-recusa-ao-tenant.png"),
      fullPage: true,
    });
  });
});

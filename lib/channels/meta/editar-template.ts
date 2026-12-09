/**
 * EDITAR E EXCLUIR TEMPLATE NA META — as duas pontas que faltavam.
 *
 * A tela criava e sincronizava. Um texto com erro de português, um botão com o
 * link errado, um modelo que não se usa mais: o único caminho era abrir o painel
 * da Meta. E quem tem o painel aberto do lado costuma "só ajeitar por lá" — aí o
 * nosso banco e a Meta divergem, e o disparo falha com um erro que não menciona
 * nenhuma das duas edições.
 *
 * ─── O que a Meta deixa editar, e o que ela não deixa ─────────────────────
 *
 * Editar é `POST /{template-id}` com os componentes novos. NOME, IDIOMA e
 * CATEGORIA não mudam — são a identidade do modelo do lado dela. Tentar mudar
 * qualquer um devolve um erro que fala de "template" sem dizer qual campo, e é
 * por isso que esta função nem os envia: quem quer outro nome está criando
 * outro template, e a tela precisa dizer isso.
 *
 * ⚠️ Editar um template APROVADO o devolve para análise. A mensagem para de
 * poder ser disparada até a Meta aprovar de novo — e uma campanha agendada para
 * amanhã de manhã morre calada. Quem chama precisa avisar antes, não depois.
 *
 * Excluir é `DELETE /{waba-id}/message_templates?name=` — por NOME, e apaga
 * TODOS os idiomas daquele nome. A Meta não oferece apagar um idioma só, e
 * fingir que oferece faria o operador apagar o espanhol junto com o português
 * sem ter pedido.
 */
import {
  componentesDaMeta,
  variaveisDoCorpo,
} from "@/lib/channels/meta/criar-template";
import { graphBaseUrl } from "@/lib/channels/meta/graph-base";

/**
 * O que a tela (ou a API) pede numa edição. Só texto: nome, idioma e categoria
 * não mudam (ver o cabeçalho), e botão não se edita por aqui.
 */
export interface PedidoDeEdicao {
  body: string;
  header_texto?: string;
  footer?: string;
  exemplos?: string[];
}

export type ComponentesDaEdicao =
  | { ok: true; components: Array<Record<string, unknown>> }
  /** `header_texto` pedido num modelo cujo cabeçalho é imagem, vídeo ou documento. */
  | { ok: false; motivo: "cabecalho_de_midia" };

type Componente = Record<string, unknown>;

function tipoDe(c: Componente): string {
  return typeof c.type === "string" ? c.type.toUpperCase() : "";
}

/**
 * Quantos marcadores `{{…}}` distintos o texto tem — posicionais (`{{1}}`) e
 * nomeados (`{{nome}}`). Serve só para decidir se o exemplo guardado ainda
 * cabe no texto novo; a contagem da criação (`variaveisDoCorpo`) só vê os
 * posicionais, e com ela um modelo nomeado perderia o exemplo na edição.
 */
function marcadores(texto: string): number {
  const achados = new Set<string>();
  for (const m of texto.matchAll(/\{\{\s*([^{}\s]+)\s*\}\}/g)) achados.add(m[1]!);
  return achados.size;
}

/**
 * Os componentes que vão à Meta numa edição: os que o modelo JÁ TEM, trocando
 * só o que veio no pedido.
 *
 * A edição da Meta (`POST /{template-id}`) troca a lista INTEIRA de
 * componentes. Montar do zero só com o pedido — o que a rota fazia, com
 * `componentesDaMeta` — apagava lá o cabeçalho, o rodapé e os botões que o
 * modelo tinha, porque a tela manda só o corpo. E apagava calado: o modelo
 * voltava aprovado sem o botão, e a campanha que dependia dele saía torta sem
 * ninguém ligar isso à edição.
 *
 * `guardados` é `meta_templates.components`, o que a sincronização trouxe da
 * Meta no formato dela. A regra:
 *
 * - **corpo:** o texto é o do pedido. Com `exemplos`, o exemplo é montado como
 *   na criação. Sem `exemplos` e com o mesmo número de variáveis do corpo
 *   guardado, fica o exemplo guardado. Com número diferente e sem exemplos,
 *   vai como na criação (`body_text: [[]]`): a Meta recusa e a rota devolve a
 *   frase dela;
 * - **cabeçalho:** fica o guardado. `header_texto` troca o texto quando o
 *   guardado é de texto ou não existe. Em cabeçalho de mídia, devolve
 *   `cabecalho_de_midia` (trocar mídia por texto não é edição de texto);
 * - **rodapé:** fica o guardado; `footer` troca o texto;
 * - **botões:** ficam exatamente como estão guardados;
 * - a ordem é a da Meta: cabeçalho, corpo, rodapé, botões. Componente de tipo
 *   que esta função não conhece vai no fim, intacto — largá-lo seria o mesmo
 *   defeito com outro nome.
 *
 * `header_texto` e `footer` vazios (ou só espaço) contam como "não veio": a
 * tela não tem como pedir para tirar um cabeçalho, e ler o vazio como "apague"
 * seria destruir pelo caminho mais fácil de errar.
 *
 * Linha antiga sem `components` (nulo ou lista vazia): não há o que preservar,
 * e cai na montagem da criação com o que veio.
 *
 * Pura: sem rede e sem banco, para o teste provar cada regra.
 */
export function componentesDaEdicao(
  guardados: unknown,
  pedido: PedidoDeEdicao,
): ComponentesDaEdicao {
  const headerTexto = pedido.header_texto?.trim() || undefined;
  const footer = pedido.footer?.trim() || undefined;

  const lista = Array.isArray(guardados)
    ? guardados.filter((c): c is Componente => !!c && typeof c === "object")
    : [];

  if (lista.length === 0) {
    return {
      ok: true,
      // `componentesDaMeta` só lê os campos de conteúdo; nome, idioma e
      // categoria não entram em `components` (e a edição nem os envia).
      components: componentesDaMeta({
        name: "",
        language: "",
        category: "UTILITY",
        body: pedido.body,
        header: headerTexto,
        footer,
        exemplos: pedido.exemplos,
      }),
    };
  }

  const achar = (tipo: string) => lista.find((c) => tipoDe(c) === tipo);
  const cabecalhoGuardado = achar("HEADER");
  const corpoGuardado = achar("BODY");
  const rodapeGuardado = achar("FOOTER");
  const botoesGuardados = achar("BUTTONS");
  const outros = lista.filter(
    (c) => !["HEADER", "BODY", "FOOTER", "BUTTONS"].includes(tipoDe(c)),
  );

  // ── cabeçalho ──
  let cabecalho: Componente | undefined = cabecalhoGuardado;
  if (headerTexto) {
    const formato =
      typeof cabecalhoGuardado?.format === "string"
        ? cabecalhoGuardado.format.toUpperCase()
        : "TEXT";
    if (cabecalhoGuardado && formato !== "TEXT") {
      return { ok: false, motivo: "cabecalho_de_midia" };
    }
    cabecalho = { type: "HEADER", format: "TEXT", text: headerTexto };
    const textoAntigo =
      typeof cabecalhoGuardado?.text === "string" ? cabecalhoGuardado.text : "";
    // O exemplo do cabeçalho só sobrevive se ainda cabe no texto novo.
    if (
      cabecalhoGuardado?.example !== undefined &&
      marcadores(headerTexto) > 0 &&
      marcadores(headerTexto) === marcadores(textoAntigo)
    ) {
      cabecalho.example = cabecalhoGuardado.example;
    }
  }

  // ── corpo ──
  const corpo: Componente = { type: "BODY", text: pedido.body };
  const quantas = variaveisDoCorpo(pedido.body);
  const textoGuardado = typeof corpoGuardado?.text === "string" ? corpoGuardado.text : "";
  if (pedido.exemplos) {
    if (quantas > 0) corpo.example = { body_text: [pedido.exemplos.slice(0, quantas)] };
  } else if (
    corpoGuardado?.example !== undefined &&
    marcadores(pedido.body) > 0 &&
    marcadores(pedido.body) === marcadores(textoGuardado)
  ) {
    corpo.example = corpoGuardado.example;
  } else if (quantas > 0) {
    // Como na criação sem exemplos: a Meta recusa e diz por quê.
    corpo.example = { body_text: [[]] };
  }

  // ── rodapé ──
  const rodape: Componente | undefined = footer
    ? { type: "FOOTER", text: footer }
    : rodapeGuardado;

  const components: Componente[] = [];
  if (cabecalho) components.push(cabecalho);
  components.push(corpo);
  if (rodape) components.push(rodape);
  if (botoesGuardados) components.push(botoesGuardados);
  components.push(...outros);
  return { ok: true, components };
}

export interface EditarTemplateInput {
  /** O id do template NA META (`meta_templates.meta_template_id`). */
  templateId: string;
  token: string;
  graphVersion: string;
  /** Os componentes já no formato da Meta — os mesmos que a criação monta. */
  components: unknown[];
}

export type ResultadoDaEdicao =
  | { ok: true }
  | { ok: false; motivo: "api_error"; detalhe: string };

/** Nunca lança: o erro vira valor, com a frase que a Meta escreveu para humano. */
export async function editarTemplate(input: EditarTemplateInput): Promise<ResultadoDaEdicao> {
  try {
    const res = await fetch(
      `${graphBaseUrl(input.graphVersion)}/${encodeURIComponent(input.templateId)}`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${input.token}`,
          "Content-Type": "application/json",
        },
        // Só `components`. Nome, idioma e categoria são identidade do lado da
        // Meta — ver o cabeçalho.
        body: JSON.stringify({ components: input.components }),
      },
    );

    if (!res.ok) {
      const corpo = (await res.json().catch(() => null)) as {
        error?: { message?: string; error_user_msg?: string };
      } | null;
      return {
        ok: false,
        motivo: "api_error",
        // `error_user_msg` é a frase que a Meta escreveu para humano ler; a
        // outra é a técnica. A primeira é a diferença entre o operador entender
        // o que corrigir e abrir chamado.
        detalhe:
          corpo?.error?.error_user_msg ?? corpo?.error?.message ?? `HTTP ${res.status}`,
      };
    }
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      motivo: "api_error",
      detalhe: err instanceof Error ? err.message : String(err),
    };
  }
}

export interface ExcluirTemplateInput {
  wabaId: string;
  token: string;
  graphVersion: string;
  /** O NOME. A Meta apaga todos os idiomas dele — ver o cabeçalho. */
  name: string;
}

export async function excluirTemplate(
  input: ExcluirTemplateInput,
): Promise<ResultadoDaEdicao> {
  try {
    const url =
      `${graphBaseUrl(input.graphVersion)}/${encodeURIComponent(input.wabaId)}` +
      `/message_templates?name=${encodeURIComponent(input.name)}`;
    const res = await fetch(url, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${input.token}` },
    });

    if (!res.ok) {
      const corpo = (await res.json().catch(() => null)) as {
        error?: { message?: string; error_user_msg?: string };
      } | null;
      return {
        ok: false,
        motivo: "api_error",
        detalhe:
          corpo?.error?.error_user_msg ?? corpo?.error?.message ?? `HTTP ${res.status}`,
      };
    }
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      motivo: "api_error",
      detalhe: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * IMPORTAR MODELO DE PROPOSTA — a proposta comercial que o cliente já usa,
 * transformada num modelo reutilizável.
 *
 * ── O caminho da tela, em dois atos ───────────────────────────────────────
 *
 * Na tela (Configurações › Propostas › Modelos) isto são dois cliques:
 *
 *  1. "Importar" (`POST /api/v1/settings/proposal-templates/importar`): lê o
 *     arquivo e pede à IA (`gerarModeloDoTexto`) que o divida em seções, com as
 *     variáveis no lugar dos dados de um cliente específico. Devolve um
 *     RASCUNHO, não grava;
 *  2. "Salvar" (`POST /api/v1/settings/proposal-templates`, ação "novo"):
 *     valida (`validarModelo`) e grava a versão 1 do modelo.
 *
 * A ferramenta faz os dois, com as mesmas funções: o mesmo extrator de texto,
 * a mesma chamada de IA, a mesma validação, o mesmo slug (`slugDaEmpresa`) e a
 * mesma gravação (`proximaVersao`, `secoesParaGravar`).
 *
 * ── O que custa, e por que o nome vem antes ───────────────────────────────
 *
 * O ato 1 gasta crédito de IA da plataforma. Por isso o `nome` é obrigatório e
 * é conferido ANTES de ler o arquivo: se o cliente já tem um modelo ativo com
 * esse nome, a resposta é "já estava" e nenhum token é gasto. É o que torna a
 * reexecução de uma migração inteira barata.
 */
import { z } from "zod";

import { llmEdgeConfigFromEnv } from "@/lib/agent-engine/edge/llm/credentials";
import {
  LlmBudgetExceededError,
  LlmModelNotEnabledError,
  LlmProviderUnknownError,
} from "@/lib/agent-engine/edge/llm/run-model-call";
import { extractMarkdownText } from "@/lib/ai/rag/extractors/markdown";
import { extractPdfText, PdfExtractError } from "@/lib/ai/rag/extractors/pdf";
import { resolverExtensao } from "@/lib/ai/rag/ingest/documento";
import { getSkillsPool } from "@/lib/ai/skills/db";
import { audit } from "@/lib/audit";
import { env } from "@/lib/env";
import { lerPropostas } from "@/lib/implantacao/propostas-e-catalogo";
import { capacidadesDaOrganizacao } from "@/lib/organizacao/capacidades";
import { MODELOS_BASE } from "@/lib/propostas/modelos/catalogo-base";
import { listarModelosDaOrganizacao, type ModeloListado } from "@/lib/propostas/modelos/catalogo-da-organizacao";
import { proximaVersao, secaoSchema, secoesParaGravar } from "@/lib/propostas/modelos/gravacao";
import { gerarModeloDoTexto } from "@/lib/propostas/modelos/importar";
import { ROTULO_DO_MODELO } from "@/lib/propostas/modelos/rotulos";
import { slugDaEmpresa, validarModelo } from "@/lib/propostas/modelos/validar-modelo";

import type { FerramentaDePlataforma } from "../tipos";
import { chaveDoNome, NADA_FOI_ENVIADO, organizacaoDaImportacao, RecusaDaImportacao, requestIdDe, texto } from "./base";
import { redigirLote } from "./auditoria";
import { obterArquivo, TETO_DO_BASE64 } from "./download";
import { OPERACAO_IMPORTAR_MATERIAIS } from "./operacoes";
import type { ContextoDaFerramenta, Desfecho, FerramentaDeImportacao } from "./tipos";

/** O mesmo teto de `POST /api/v1/settings/proposal-templates/importar`. */
export const TAMANHO_MAXIMO_DA_PROPOSTA = 5 * 1024 * 1024;

/** Abaixo disto não há proposta para ler: é PDF escaneado ou arquivo vazio. */
const TEXTO_MINIMO = 50;

export interface ResultadoDoModelo {
  organizacao: { id: string; nome: string; demonstracao: boolean };
  desfecho: Desfecho;
  slug: string;
  nome: string;
  secoes?: number;
  nada_foi_enviado: string;
}

const SEM_TEXTO =
  "Não encontrei texto neste arquivo. Se for um PDF escaneado (só imagem), exporte a proposta original como PDF com texto. Nada foi gravado.";

/**
 * A mesma porta das rotas de proposta (`sePropostasDesligadas`): com a
 * capacidade desligada, o produto não tem modelos para aquele cliente.
 */
async function exigirPropostasLigadas(ctx: ContextoDaFerramenta, orgId: string): Promise<void> {
  const capacidades = await capacidadesDaOrganizacao(ctx.admin, orgId);
  if (!capacidades.includes("propostas")) {
    throw new RecusaDaImportacao(
      "As Propostas estão desligadas neste cliente. Ligue com plataforma_configurar_propostas (`ligadas: true`) e repita: sem isso o modelo não " +
        "apareceria em tela nenhuma. Nada foi gravado.",
    );
  }
}

export async function importarModeloDeProposta(
  ctx: ContextoDaFerramenta,
  args: Record<string, unknown>,
): Promise<ResultadoDoModelo> {
  const organizacao = await organizacaoDaImportacao(ctx.admin, args.organization_id);
  const requestId = requestIdDe(ctx);
  const orgId = organizacao.id;

  const nome = texto(args.nome, 400);
  if (!nome || nome.length < 2 || nome.length > 80) {
    throw new RecusaDaImportacao(
      "`nome` é obrigatório: o nome do modelo, de 2 a 80 caracteres, dizendo o TIPO de proposta e não o nome de um cliente " +
        '(ex.: "Site institucional"). Nada foi gravado.',
    );
  }
  const descricao = texto(args.descricao, 400);
  if (descricao && descricao.length > 300) {
    throw new RecusaDaImportacao("`descricao` aceita até 300 caracteres. Nada foi gravado.");
  }

  await exigirPropostasLigadas(ctx, orgId);

  // Reexecução, ANTES de gastar IA: o modelo ativo com este nome já existe?
  const slug = slugDaEmpresa(nome);
  const { data: ativo, error: erroLeitura } = await ctx.admin
    .from("proposal_templates")
    .select("id, nome, slug")
    .eq("organization_id", orgId)
    .eq("slug", slug)
    .eq("is_active", true)
    .maybeSingle();
  if (erroLeitura) throw new Error(`não consegui ler os modelos do cliente: ${erroLeitura.message}`);
  if (ativo) {
    return {
      organizacao,
      desfecho: "ja_estava",
      slug,
      nome: (ativo as { nome: string | null }).nome ?? nome,
      nada_foi_enviado: NADA_FOI_ENVIADO,
    };
  }

  const arquivo = await obterArquivo(args, TAMANHO_MAXIMO_DA_PROPOSTA);
  const extensaoBruta = arquivo.nome.split(".").pop()?.toLowerCase() ?? "";
  if (extensaoBruta === "docx" || extensaoBruta === "doc") {
    throw new RecusaDaImportacao(
      'Não leio Word diretamente. No Word use "Salvar como" → PDF e mande o PDF. Nada foi gravado.',
    );
  }
  const extensao = resolverExtensao(arquivo.nome, arquivo.tipo ?? undefined);
  if (extensao !== "pdf" && extensao !== "md" && extensao !== "txt") {
    throw new RecusaDaImportacao(
      "A proposta precisa vir em PDF, Markdown (.md) ou texto (.txt). Se o endereço não termina com a extensão, informe " +
        '`nome_do_arquivo` (ex.: "proposta.pdf"). Nada foi gravado.',
    );
  }

  let lido: string;
  try {
    lido = extensao === "pdf" ? await extractPdfText(arquivo.bytes) : extractMarkdownText(arquivo.bytes);
  } catch (err) {
    if (err instanceof PdfExtractError) throw new RecusaDaImportacao(SEM_TEXTO);
    throw new RecusaDaImportacao("Não consegui ler este arquivo. Nada foi gravado.");
  }
  if (lido.trim().length < TEXTO_MINIMO) throw new RecusaDaImportacao(SEM_TEXTO);

  let modelo: Awaited<ReturnType<typeof gerarModeloDoTexto>>;
  try {
    modelo = await gerarModeloDoTexto({
      texto: lido,
      pool: getSkillsPool(),
      cfg: llmEdgeConfigFromEnv(env),
      tenantId: orgId,
    });
  } catch (err) {
    if (
      err instanceof LlmBudgetExceededError ||
      err instanceof LlmProviderUnknownError ||
      err instanceof LlmModelNotEnabledError
    ) {
      throw new RecusaDaImportacao(
        `A IA que transforma a proposta em modelo não está disponível para este cliente: ${err.message} ` +
          "Confira a IA do cliente (chave e orçamento) e repita. Nada foi gravado.",
      );
    }
    throw err;
  }
  if (!modelo) {
    throw new RecusaDaImportacao(
      "A IA não conseguiu dividir este texto em seções de proposta. Confira se o arquivo é mesmo uma proposta comercial e repita. Nada foi gravado.",
    );
  }

  // A MESMA validação de "Salvar" na tela, com o nome que quem migra escolheu
  // (e não o que a IA sugeriu): é por ele que a reexecução reconhece o modelo.
  const erros = validarModelo({ nome, descricao, sections: modelo.sections, sectionOrder: modelo.sectionOrder });
  if (erros.length > 0) {
    throw new RecusaDaImportacao(
      "O modelo que a IA montou a partir do arquivo tem problemas e não foi gravado:\n" +
        erros.slice(0, 8).map((e) => `- ${e.campo}: ${e.mensagem}`).join("\n") +
        "\nImporte pela tela (Configurações › Propostas › Modelos), onde dá para corrigir as seções antes de salvar.",
    );
  }

  const { error: erroInsert } = await ctx.admin.from("proposal_templates").insert({
    organization_id: orgId,
    slug,
    version: await proximaVersao(ctx.admin, orgId, slug),
    base_slug: null,
    base_version: null,
    nome,
    descricao,
    sections: secoesParaGravar(modelo.sections),
    section_order: modelo.sectionOrder,
    is_active: true,
  });
  if (erroInsert) {
    if (erroInsert.code === "23505") {
      throw new RecusaDaImportacao(
        `Já existe um modelo ativo chamado "${nome}", criado enquanto esta chamada rodava. Repita a chamada. Nada foi gravado.`,
      );
    }
    throw new Error(`não consegui salvar o modelo: ${erroInsert.message}`);
  }

  // As duas linhas que a tela grava (importou, salvou) e a da importação.
  await audit({
    action: "proposal_template.imported",
    actorUserId: ctx.autorUserId,
    organizationId: orgId,
    resourceType: "proposal_templates",
    resourceId: null,
    requestId,
    metadata: { extensao, bytes: arquivo.bytes.byteLength, secoes: modelo.sections.length, via: "importacao" },
  });
  await audit({
    action: "proposal_template.saved",
    actorUserId: ctx.autorUserId,
    organizationId: orgId,
    resourceType: "proposal_templates",
    resourceId: null,
    requestId,
    metadata: { slug, acao: "novo", version: 1, via: "importacao" },
  });
  await audit({
    action: "plataforma.importacao",
    actorUserId: ctx.autorUserId,
    organizationId: orgId,
    resourceType: "modelos_de_proposta",
    resourceId: null,
    actingAsPlatformAdmin: true,
    bypassedRls: true,
    requestId,
    metadata: {
      via: "mcp_plataforma",
      ferramenta: "plataforma_importar_modelo_de_proposta",
      tipo: "modelos_de_proposta",
      token_id: ctx.tokenId,
      total: 1,
      criou: 1,
      slug,
      secoes: modelo.sections.length,
    },
  });

  return {
    organizacao,
    desfecho: "criou",
    slug,
    nome,
    secoes: modelo.sections.length,
    nada_foi_enviado: NADA_FOI_ENVIADO,
  };
}

export const FERRAMENTA_IMPORTAR_MODELO_DE_PROPOSTA: FerramentaDeImportacao = {
  name: "plataforma_importar_modelo_de_proposta",
  description:
    "Importa UM MODELO DE PROPOSTA para um cliente a partir da proposta comercial que ele já usa. A plataforma lê o arquivo, " +
    "divide em seções e troca os dados de um cliente específico por variáveis; o resultado é um modelo novo em " +
    "Configurações › Propostas › Modelos. Faz parte do passo 6 de uma migração (materiais).\n\n" +
    "Um arquivo por chamada, em PDF, Markdown (.md) ou texto (.txt), até 5 MB. Word não: salve como PDF. PDF escaneado " +
    "(só imagem) não tem texto para ler. O arquivo vem por `arquivo_url` (endereço https PÚBLICO) ou por `arquivo_base64` " +
    `(até ${TETO_DO_BASE64 / (1024 * 1024)} MB decodificado) com \`nome_do_arquivo\`.\n\n` +
    "Exige as Propostas LIGADAS no cliente. Gasta crédito de IA da plataforma a cada modelo novo. Pode ser repetida sem " +
    "duplicar nem gastar de novo: o modelo é reconhecido pelo `nome`, e se já existe um ativo com esse nome a resposta é " +
    "que já estava.\n\n" +
    "O que NÃO faz: não envia proposta a ninguém, não troca o conteúdo de um modelo que já existe (isso é plataforma_ajustar_modelo_de_proposta) e não mexe nos modelos " +
    "prontos da plataforma. Confira o modelo na tela antes de usá-lo: quem dividiu as seções foi uma IA.",
  inputSchema: {
    organization_id: z.string().describe("O id do cliente (de plataforma_listar_clientes)."),
    nome: z
      .string()
      .describe('O nome do modelo, de 2 a 80 caracteres: o TIPO de proposta, não o nome de um cliente. Ex.: "Site institucional".'),
    descricao: z.string().optional().describe("Uma frase sobre quando usar este modelo, até 300 caracteres."),
    arquivo_url: z
      .string()
      .optional()
      .describe('Endereço https PÚBLICO de onde baixar a proposta. Ex.: "https://exemplo.invalid/proposta.pdf". Use este OU arquivo_base64.'),
    arquivo_base64: z
      .string()
      .optional()
      .describe(`O conteúdo do arquivo em base64, até ${TETO_DO_BASE64 / (1024 * 1024)} MB decodificado. Exige nome_do_arquivo.`),
    nome_do_arquivo: z
      .string()
      .optional()
      .describe('O nome do arquivo com a extensão. Ex.: "proposta.pdf". Obrigatório com base64.'),
  },
  operacao: OPERACAO_IMPORTAR_MATERIAIS,
  exemplo: {
    organization_id: "00000000-0000-4000-8000-000000000001",
    nome: "Site institucional",
    arquivo_url: "https://exemplo.invalid/proposta.pdf",
  },
  handler: importarModeloDeProposta,
  redigirParaAuditoria: redigirLote(["organization_id", "nome", "nome_do_arquivo"], []),
};

// ── VER E AJUSTAR UM MODELO (MIA-539) ────────────────────────────────────────

/**
 * FORK MIA (MIA-539) · VER e AJUSTAR os modelos de proposta de um cliente.
 *
 * Moram aqui, ao lado da importação, porque são o mesmo objeto
 * (`proposal_templates`) e as mesmas funções da tela: a lista é
 * `listarModelosDaOrganizacao` (a de `GET /api/v1/settings/proposal-templates`),
 * a leitura de um é a de `GET .../[slug]`, e o ajuste espelha o
 * `PATCH .../[slug]`: a mesma validação (`secaoSchema` e `validarModelo`), a
 * mesma gravação (`proximaVersao`, `secoesParaGravar`) e a mesma trilha
 * (`proposal_template.saved`).
 *
 * Duas diferenças, as duas a favor de quem chama:
 *
 *  - o PATCH da tela recusa modelo da PLATAFORMA ainda não personalizado ("Personalize
 *    antes"). Aqui o ajuste faz os dois atos da tela de uma vez: grava a cópia
 *    da empresa (o `POST` com `acao: "personalizar"`, com `base_slug` e
 *    `base_version`) já com o que foi pedido;
 *  - o PATCH pede o modelo inteiro. Aqui o que não vem fica como está, e o
 *    pedido igual ao gravado responde `ja_estava` sem subir a versão.
 *
 * ── O que NÃO faz: tirar (desativar) ──────────────────────────────────────
 *
 * O `DELETE .../[slug]` desativa a cópia da empresa sem conferir se alguma
 * proposta ainda usa o modelo. A proposta em rascunho resolve o modelo pelo
 * slug na hora de montar o documento (`resolverModelo`): com o modelo da
 * empresa desativado, ela fica sem documento. Pela regra da MIA-539 (tirar só
 * pelo que a rota já recusa), desativar fica na tela.
 */
interface CopiaDoModelo {
  id: string;
  slug: string;
  nome: string | null;
  descricao: string | null;
  version: number;
  sections: Array<{ id: string; title: string; body: string; required: boolean; conditional: boolean }>;
  section_order: string[];
}

type SecaoGravavel = { id: string; title: string; body: string; required: boolean; conditional: boolean };

async function copiaAtiva(ctx: ContextoDaFerramenta, orgId: string, slug: string): Promise<CopiaDoModelo | null> {
  const { data, error } = await ctx.admin
    .from("proposal_templates")
    .select("id, slug, nome, descricao, version, sections, section_order")
    .eq("organization_id", orgId)
    .eq("slug", slug)
    .eq("is_active", true)
    .maybeSingle();
  if (error) throw new Error(`não consegui ler o modelo: ${error.message}`);
  return (data as CopiaDoModelo | null) ?? null;
}

/** O modelo pelo slug ou pelo nome, entre os que o cliente pode usar. */
async function acharModelo(ctx: ContextoDaFerramenta, orgId: string, referencia: unknown): Promise<ModeloListado> {
  const ref = texto(referencia, 200);
  const modelos = await listarModelosDaOrganizacao(ctx.admin, orgId);
  if (!ref) {
    throw new RecusaDaImportacao("`modelo` é obrigatório: o slug ou o nome do modelo (de plataforma_ver_modelos_de_proposta). Nada foi gravado.");
  }
  const porSlug = modelos.find((m) => m.slug === ref);
  if (porSlug) return porSlug;
  const porNome = modelos.filter((m) => chaveDoNome(m.nome) === chaveDoNome(ref));
  if (porNome.length === 1) return porNome[0]!;
  if (porNome.length > 1) {
    throw new RecusaDaImportacao(
      `Há ${porNome.length} modelos chamados «${ref}». Informe o slug: ${porNome.map((m) => m.slug).join(", ")}. Nada foi gravado.`,
    );
  }
  throw new RecusaDaImportacao(
    `Não achei o modelo «${ref}» neste cliente. Os que existem: ${modelos.map((m) => `«${m.nome}» (${m.slug})`).join(", ")}. ` +
      "A proposta que o cliente já usa vira modelo novo por plataforma_importar_modelo_de_proposta. Nada foi gravado.",
  );
}

/** As seções no formato de leitura da ferramenta, na ordem do modelo. */
function secoesLidas(sections: readonly SecaoGravavel[], ordem: readonly string[]) {
  const porId = new Map(sections.map((s) => [s.id, s]));
  const ordenadas = [...ordem.map((id) => porId.get(id)).filter((s): s is SecaoGravavel => Boolean(s)), ...sections.filter((s) => !ordem.includes(s.id))];
  return ordenadas.map((s) => ({ id: s.id, titulo: s.title, texto: s.body, obrigatoria: s.required, condicional: s.conditional }));
}

export async function verModelosDeProposta(ctx: ContextoDaFerramenta, args: Record<string, unknown>): Promise<Record<string, unknown>> {
  const organizacao = await organizacaoDaImportacao(ctx.admin, args.organization_id);
  await exigirPropostasLigadas(ctx, organizacao.id);
  if (args.modelo === undefined) {
    const modelos = await listarModelosDaOrganizacao(ctx.admin, organizacao.id);
    // FORK MIA (MIA-605): os padrões de toda proposta nova, que plataforma_configurar_propostas grava.
    const { data: linha } = await ctx.admin.from("organizations").select("settings").eq("id", organizacao.id).maybeSingle();
    const configuracao = lerPropostas(((linha as { settings?: Record<string, unknown> | null } | null)?.settings ?? {}), true);
    return {
      organizacao,
      configuracao,
      modelos: modelos.map((m) => ({ slug: m.slug, nome: m.nome, origem: m.origem, secoes: m.secoes, versao: m.version, oculto: m.oculto })),
      como_ler:
        "origem: plataforma (o modelo pronto, sem ajuste), personalizado (a cópia da empresa de um modelo pronto) ou empresa (criado ou importado pela empresa). " +
        "Para ver as seções de um, chame de novo com `modelo`.",
    };
  }
  const achado = await acharModelo(ctx, organizacao.id, args.modelo);
  const copia = achado.origem === "plataforma" ? null : await copiaAtiva(ctx, organizacao.id, achado.slug);
  if (copia) {
    return {
      organizacao,
      slug: achado.slug,
      nome: copia.nome ?? ROTULO_DO_MODELO[achado.slug] ?? achado.slug,
      descricao: copia.descricao,
      origem: achado.origem,
      versao: copia.version,
      secoes: secoesLidas(copia.sections, copia.section_order),
    };
  }
  const base = MODELOS_BASE[achado.slug]!;
  return {
    organizacao,
    slug: achado.slug,
    nome: ROTULO_DO_MODELO[achado.slug] ?? achado.slug,
    descricao: null,
    origem: "plataforma",
    versao: base.version,
    secoes: secoesLidas(base.sections, base.sectionOrder),
  };
}

interface SecaoPedida {
  id?: unknown;
  titulo?: unknown;
  texto?: unknown;
  obrigatoria?: unknown;
  condicional?: unknown;
}

export async function ajustarModeloDeProposta(ctx: ContextoDaFerramenta, args: Record<string, unknown>): Promise<Record<string, unknown>> {
  const organizacao = await organizacaoDaImportacao(ctx.admin, args.organization_id);
  const orgId = organizacao.id;
  const requestId = requestIdDe(ctx);
  if (args.nome === undefined && args.descricao === undefined && args.secoes === undefined) {
    throw new RecusaDaImportacao("Informe o que ajustar: `nome`, `descricao`, `secoes`, ou mais de um. Nada foi gravado.");
  }
  await exigirPropostasLigadas(ctx, orgId);
  const achado = await acharModelo(ctx, orgId, args.modelo);
  const copia = await copiaAtiva(ctx, orgId, achado.slug);
  const base = Object.hasOwn(MODELOS_BASE, achado.slug) ? MODELOS_BASE[achado.slug]! : null;
  if (!copia && !base) throw new RecusaDaImportacao(`O modelo «${achado.nome}» não está mais ativo neste cliente. Nada foi gravado.`);

  // O ponto de partida: a cópia da empresa, ou o modelo pronto (personalizar).
  const atual = copia
    ? { nome: copia.nome ?? ROTULO_DO_MODELO[achado.slug] ?? achado.slug, descricao: copia.descricao, sections: copia.sections, ordem: copia.section_order }
    : {
        nome: ROTULO_DO_MODELO[achado.slug] ?? achado.slug,
        descricao: null,
        sections: base!.sections.map((s) => ({ id: s.id, title: s.title, body: s.body, required: s.required, conditional: s.conditional })),
        ordem: base!.sectionOrder,
      };

  const nome = args.nome === undefined ? atual.nome : String(args.nome).trim();
  const descricao = args.descricao === undefined ? atual.descricao : args.descricao === null ? null : String(args.descricao).trim() || null;
  let sections: SecaoGravavel[] = atual.sections.map((s) => ({ id: s.id, title: s.title, body: s.body, required: s.required, conditional: s.conditional }));
  let ordem = [...atual.ordem];
  if (args.secoes !== undefined) {
    if (!Array.isArray(args.secoes)) throw new RecusaDaImportacao("`secoes` é a lista COMPLETA das seções, na ordem. Nada foi gravado.");
    const anteriores = new Map(sections.map((s) => [s.id, s]));
    sections = (args.secoes as SecaoPedida[]).map((s) => {
      const id = String(s.id ?? "");
      const antes = anteriores.get(id);
      return {
        id,
        title: String(s.titulo ?? antes?.title ?? ""),
        body: String(s.texto ?? antes?.body ?? ""),
        required: typeof s.obrigatoria === "boolean" ? s.obrigatoria : (antes?.required ?? false),
        conditional: typeof s.condicional === "boolean" ? s.condicional : (antes?.conditional ?? false),
      };
    });
    ordem = sections.map((s) => s.id);
  }

  // A mesma validação do PATCH da tela: o formato de cada seção e as regras do modelo.
  const formato = sections.findIndex((s) => !secaoSchema.safeParse(s).success);
  const erros = [
    ...(formato >= 0 ? [{ campo: `secoes.${formato}`, mensagem: "Seção fora do formato (id até 60, título até 200, texto até 20.000 caracteres)." }] : []),
    ...validarModelo({ nome, descricao, sections: sections.map((s) => ({ ...s, titleEs: null, bodyEs: null })), sectionOrder: ordem }),
  ];
  if (erros.length > 0) {
    throw new RecusaDaImportacao(
      "O modelo ajustado tem problemas e não foi gravado:\n" +
        erros.slice(0, 8).map((e) => `- ${e.campo.replace(/^sections/, "secoes")}: ${e.mensagem}`).join("\n") +
        "\nConfira as seções atuais em plataforma_ver_modelos_de_proposta (com `modelo`) e mande a lista completa.",
    );
  }

  const gravar = secoesParaGravar(sections);
  const comparavel = (lista: readonly SecaoGravavel[]) => lista.map((s) => [s.id, s.title.trim(), s.body, s.required, s.conditional]);
  const mudancas = copia
    ? [
        ...(nome !== (copia.nome ?? "") ? ["nome"] : []),
        ...(descricao !== copia.descricao ? ["descricao"] : []),
        ...(JSON.stringify(comparavel(sections)) !== JSON.stringify(comparavel(copia.sections)) ? ["secoes"] : []),
        ...(JSON.stringify(ordem) !== JSON.stringify(copia.section_order) ? ["ordem"] : []),
      ]
    : ["personalizou"];
  if (copia && mudancas.length === 0) {
    return {
      organizacao,
      desfecho: "ja_estava",
      modelo: { slug: achado.slug, nome, origem: achado.origem },
      versao: copia.version,
      nada_foi_enviado: NADA_FOI_ENVIADO,
    };
  }

  const version = await proximaVersao(ctx.admin, orgId, achado.slug);
  if (copia) {
    // O PATCH da tela: o mesmo update, na mesma linha, com a versão seguinte.
    const { error } = await ctx.admin
      .from("proposal_templates")
      .update({ nome, descricao, sections: gravar, section_order: ordem, version, updated_at: new Date().toISOString() })
      .eq("organization_id", orgId)
      .eq("id", copia.id);
    if (error) throw new Error(`não consegui salvar o modelo: ${error.message}`);
  } else {
    // O "personalizar" da tela, já com o ajuste: a cópia da empresa do modelo pronto.
    const { error } = await ctx.admin.from("proposal_templates").insert({
      organization_id: orgId,
      slug: achado.slug,
      version,
      base_slug: achado.slug,
      base_version: base!.version,
      nome,
      descricao,
      sections: gravar,
      section_order: ordem,
      is_active: true,
    });
    if (error) {
      if (error.code === "23505") {
        throw new RecusaDaImportacao("O modelo foi personalizado enquanto esta chamada rodava. Chame de novo. Nada foi gravado.");
      }
      throw new Error(`não consegui salvar o modelo: ${error.message}`);
    }
  }
  await audit({
    action: "proposal_template.saved",
    actorUserId: ctx.autorUserId,
    organizationId: orgId,
    resourceType: "proposal_templates",
    resourceId: copia?.id ?? null,
    requestId,
    metadata: { slug: achado.slug, version, ...(copia ? {} : { acao: "personalizar" }), via: "mcp_plataforma" },
  });

  return {
    organizacao,
    desfecho: copia ? "atualizou" : "criou",
    modelo: { slug: achado.slug, nome, origem: copia ? achado.origem : "personalizado" },
    versao: version,
    mudancas,
    aviso:
      "As propostas ainda não enviadas que usam este modelo passam a mostrar o texto novo; a proposta já enviada guarda o documento da época.",
    nada_foi_enviado: NADA_FOI_ENVIADO,
  };
}

const SECAO_PEDIDA = z
  .object({
    id: z.string().describe("O identificador da seção: letras minúsculas, números e _ (ex.: \"escopo\"). O de uma seção existente a mantém."),
    titulo: z.string().optional().describe("O título da seção, até 120 caracteres. Obrigatório em seção nova."),
    texto: z
      .string()
      .optional()
      .describe("O texto da seção, até 20.000 caracteres, com as variáveis entre {{ }} (ex.: {{client.company_or_name}}). Obrigatório em seção nova."),
    obrigatoria: z.boolean().optional().describe("A seção sempre aparece. Sem isto: o que estava, ou false na nova."),
    condicional: z.boolean().optional().describe("A seção só aparece quando os dados dela existem. Sem isto: o que estava, ou false na nova."),
  })
  .strict();

export const FERRAMENTAS_DE_MODELO_DE_PROPOSTA: readonly FerramentaDePlataforma[] = [
  {
    name: "plataforma_ver_modelos_de_proposta",
    description:
      "Os MODELOS DE PROPOSTA de um cliente (Configurações › Propostas › Modelos). Sem `modelo`: a lista, com slug, nome, origem " +
      "(plataforma, personalizado ou empresa), quantas seções e se está oculto. Com `modelo` (slug ou nome): as seções, na ordem, com o texto e as variáveis. " +
      "QUANDO USAR: antes de plataforma_ajustar_modelo_de_proposta (para copiar as seções e mudar só o que precisa) e depois, para conferir. " +
      "Exige as Propostas LIGADAS no cliente.",
    inputSchema: {
      organization_id: z.string().describe("O id do cliente (de plataforma_listar_clientes)."),
      modelo: z.string().optional().describe("O slug ou o nome de um modelo, para ver as seções dele."),
    },
    exemplo: { organization_id: "00000000-0000-4000-8000-000000000001", modelo: "Site institucional" },
    operacao: null,
    handler: verModelosDeProposta,
  },
  {
    name: "plataforma_ajustar_modelo_de_proposta",
    description:
      "AJUSTA um MODELO DE PROPOSTA de um cliente: o nome, a descrição e as seções (título, texto com variáveis, obrigatória, condicional). " +
      "Serve para corrigir o modelo que plataforma_importar_modelo_de_proposta trouxe e para adaptar um modelo pronto da plataforma à empresa. " +
      "O que não vem fica como está. `secoes` é a lista COMPLETA, na ordem: seção que fica de fora sai do modelo; numa seção existente, " +
      "o que não vier (título, texto) fica o gravado. Copie as seções de plataforma_ver_modelos_de_proposta e mude só o que precisa. " +
      "Modelo PRONTO da plataforma ainda sem ajuste: o primeiro ajuste cria a cópia da empresa (o \"Personalizar\" da tela) já com a mudança; o modelo pronto não muda para ninguém. Esse primeiro ajuste cria a cópia mesmo que o pedido seja igual ao modelo pronto (responde `criou`, com `personalizou` nas mudanças). " +
      "Pode ser repetida: o pedido igual ao gravado responde `ja_estava` e não sobe a versão. A resposta diz o que mudou e a versão nova. " +
      "Exige as Propostas LIGADAS no cliente. Não gasta IA. " +
      "O QUE NÃO FAZ: não envia proposta, não muda proposta já enviada (ela guarda o documento da época), não cria modelo do zero " +
      "(a proposta que o cliente já usa vira modelo por plataforma_importar_modelo_de_proposta) e não desativa modelo: desativar é pela tela, " +
      "porque a rota desativa sem conferir as propostas em rascunho que ainda usam o modelo, e elas ficariam sem documento.",
    inputSchema: {
      organization_id: z.string().describe("O id do cliente (de plataforma_listar_clientes)."),
      modelo: z.string().describe("O slug ou o nome do modelo (de plataforma_ver_modelos_de_proposta)."),
      nome: z.string().optional().describe("O nome novo, de 2 a 80 caracteres: o TIPO de proposta, não o nome de um cliente. O slug não muda."),
      descricao: z.string().nullable().optional().describe("Uma frase sobre quando usar o modelo, até 300 caracteres. null apaga."),
      secoes: z.array(SECAO_PEDIDA).min(1).max(40).optional().describe("A lista COMPLETA das seções, na ordem em que aparecem, de 1 a 40."),
    },
    exemplo: {
      organization_id: "00000000-0000-4000-8000-000000000001",
      modelo: "Site institucional",
      descricao: "Para sites de até 10 páginas.",
      secoes: [
        { id: "summary", titulo: "Resumo", texto: "Proposta de {{project.name}} para {{client.company_or_name}}." },
        { id: "investimento", titulo: "Investimento", texto: "O investimento total é de {{investment.total_formatted}}.", obrigatoria: true },
      ],
    },
    operacao: "implantar_configuracao",
    handler: ajustarModeloDeProposta,
  },
];

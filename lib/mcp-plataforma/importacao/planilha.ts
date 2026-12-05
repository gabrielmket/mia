/**
 * IMPORTAR PLANILHA — a planilha de empresas, pessoas e contatos (MIA-553).
 *
 * ── O que é ───────────────────────────────────────────────────────────────
 *
 * A porta da tela Importações (`POST /api/v1/imports`, módulo Vendas B2B) pelo
 * MCP de plataforma: a mesma planilha que o cliente sobe na tela, em CSV, vira
 * empresas (`companies`), pessoas (`people`, ligadas à empresa) e contatos
 * (`contacts`). É o primeiro passo de toda implantação que vem de outro sistema
 * com uma planilha na mão.
 *
 * ── Nenhuma regra é reescrita aqui ────────────────────────────────────────
 *
 *   a leitura do arquivo      `parseImportFile` (`lib/planilha/ler-arquivo.ts`):
 *                             cabeçalho, `;` do Excel, teto de 2.000 linhas
 *   as colunas                `importColumnMappingSchema` e, sem mapeamento,
 *                             `suggestColumnMapping` (os apelidos da tela)
 *   a prévia                  `previaDaImportacao` (A23, #4888): cada linha é
 *                             classificada contra a base e contra as outras
 *                             linhas ANTES de gravar
 *   a gravação                `processCompaniesPeopleImport`, com a
 *                             classificação: só `nova` e `anexada` gravam
 *   a trilha                  `imports.companies_people`, a ação da rota, que
 *                             `plataforma_ver_importacao` já lista
 *
 * ── Reexecução segura: quem garante é a régua da rota ─────────────────────
 *
 * A mesma planilha duas vezes não duplica nada: o contato que já existe (mesmo
 * celular, com ou sem +55 e o 9, ou o mesmo e-mail que identifica uma pessoa)
 * vira `ja_existe` e não é tocado; a empresa com o mesmo CNPJ é reaproveitada;
 * a linha só de empresa sem CNPJ reaproveita a empresa de MESMO NOME (a régua da
 * empresa única, .79); e a linha de pessoa sem telefone não entra. Por isso a
 * ferramenta não precisa de uma guarda própria: ela chama a régua e devolve o
 * veredito. O único rastro de uma segunda chamada é o LOTE (`import_batches`),
 * que é o registro de "tentou importar", com zero linhas gravadas.
 *
 * ── No que difere da tela, e por quê ──────────────────────────────────────
 *
 *  1. Só CSV, como TEXTO. O MCP não carrega arquivo binário; um `.xlsx` vai pela
 *     tela, ou é salvo como CSV antes. O teto é `TETO_DO_CSV_EM_BYTES` (menor que
 *     os 2 MB da tela: o texto inteiro passa pelo contexto do agente).
 *  2. Nunca consulta a Receita. A tela enriquece a empresa nova pelo CNPJ; pelo
 *     MCP essa consulta é só da tela, por uma pessoa (docs/fork/empresa-unica.md,
 *     seção 3; docs/fork/mcp-de-implantacao.md, seção 4).
 *  3. O autor das linhas é quem criou o token (a regra de `ferramentas.ts`), e a
 *     trilha leva o token junto.
 *  4. A resposta não devolve o conteúdo das linhas de fora (nome, telefone):
 *     só o número da linha, o veredito e o motivo. Quem tem a planilha sabe o
 *     resto.
 *
 * Nada aqui envia mensagem, abre conversa ou dispara automação: o processador
 * da rota não emite evento de contato.
 */
import { z } from "zod";

import { audit } from "@/lib/audit";
import { previaDaImportacao, totaisDaPrevia, type LinhaClassificada } from "@/lib/crm-b2b/import-previa";
import { processCompaniesPeopleImport } from "@/lib/crm-b2b/import-process";
import { importColumnMappingSchema } from "@/lib/crm-b2b/schemas";
import { parseImportFile, suggestColumnMapping, type MappingField } from "@/lib/crm-b2b/spreadsheet";
import { moduloLigado } from "@/lib/instalacao/modulos";
import { crmB2bForaDoPlano } from "@/lib/planos-mia/modulos";

import { NADA_FOI_ENVIADO, organizacaoDaImportacao, RecusaDaImportacao, requestIdDe } from "./base";
import { OPERACAO_IMPORTAR_BASE } from "./operacoes";
import type { ContextoDaFerramenta, FerramentaDeImportacao } from "./tipos";

/** O teto do texto do CSV, em bytes (UTF-8). */
export const TETO_DO_CSV_EM_BYTES = 512 * 1024;

/** Quantas linhas de fora a resposta lista, no máximo (as contagens vêm inteiras). */
export const TETO_DE_LINHAS_FORA_NA_RESPOSTA = 100;

/** Os nomes das colunas na ferramenta, em português, e o campo da régua da tela. */
const CAMPO_DA_COLUNA = {
  empresa: "company_name",
  razao_social: "legal_name",
  nome_fantasia: "trade_name",
  cnpj: "cnpj",
  pessoa: "person_name",
  cargo: "job_title",
  telefone: "phone",
  email: "email",
} as const satisfies Record<string, MappingField>;

type ColunaDaFerramenta = keyof typeof CAMPO_DA_COLUNA;

const COLUNA_DO_CAMPO = Object.fromEntries(
  Object.entries(CAMPO_DA_COLUNA).map(([coluna, campo]) => [campo, coluna]),
) as Record<MappingField, ColunaDaFerramenta>;

export const EXEMPLO_DE_CSV =
  "Empresa;CNPJ;Contato;Cargo;Telefone;E-mail\n" +
  "Academia Alfa;11.222.333/0001-81;Ana Exemplo;Gerente;(31) 90000-0002;ana@exemplo.invalid\n";

const VEREDITOS =
  "`nova` (entra), `anexada` (entra ligada a uma empresa que já existe pelo CNPJ), `ja_existe` (o contato já está na base: não é " +
  "tocado), `repetida` (idêntica a uma linha anterior do arquivo), `conflito` (mesmo celular ou e-mail de outra linha, com dados " +
  "diferentes), `sem_telefone` (linha de pessoa sem telefone não entra) e `invalida` (CNPJ ou telefone inválido, linha vazia)";

function recusar(mensagem: string): never {
  throw new RecusaDaImportacao(mensagem);
}

/** Vendas B2B tem de valer para a empresa: a rota responde 404 sem ele, e "fora do plano" com a cobrança. */
async function conferirModulo(ctx: ContextoDaFerramenta, orgId: string): Promise<void> {
  if (!(await moduloLigado(ctx.admin, "crm_b2b", orgId))) {
    recusar(
      "O módulo Vendas B2B (empresas e pessoas) não está ligado para este cliente, e a importação da planilha é dele. " +
        "Veja `modulos_opcionais` em plataforma_ver_cliente: desligado na instalação, liga-se em /admin/sistema; desligado só para a " +
        "empresa, use plataforma_definir_modulo_da_empresa ({ modulo: \"crm_b2b\", estado: \"herda\" }). Sem o módulo, a lista de " +
        "contatos entra por plataforma_importar_contatos, que não depende dele.",
    );
  }
  const cobrancaLigada = await moduloLigado(ctx.admin, "cobranca");
  if (await crmB2bForaDoPlano(ctx.admin, orgId, cobrancaLigada)) {
    recusar(
      "O plano deste cliente não tem Vendas B2B, e a importação da planilha é desse módulo. Libere o módulo para ele " +
        "(plataforma_liberar_modulo, crm_b2b) se foi o combinado, ou importe os contatos por plataforma_importar_contatos.",
    );
  }
}

function lerColunas(bruto: unknown, cabecalho: readonly string[]): Partial<Record<MappingField, string>> {
  if (bruto === undefined) return suggestColumnMapping([...cabecalho]);
  const traduzido: Record<string, unknown> = {};
  for (const [coluna, valor] of Object.entries(bruto as Record<string, unknown>)) {
    traduzido[CAMPO_DA_COLUNA[coluna as ColunaDaFerramenta]] = valor;
  }
  const lido = importColumnMappingSchema.safeParse(traduzido);
  if (!lido.success) recusar("`colunas` precisa dizer, para cada campo, o NOME de uma coluna do cabeçalho (texto).");
  const mapa: Partial<Record<MappingField, string>> = {};
  const fora: string[] = [];
  for (const [campo, nome] of Object.entries(lido.data) as Array<[MappingField, string | undefined]>) {
    if (!nome) continue;
    if (!cabecalho.includes(nome)) fora.push(`${COLUNA_DO_CAMPO[campo]}: "${nome}"`);
    mapa[campo] = nome;
  }
  if (fora.length > 0) {
    recusar(
      `Estas colunas não estão no cabeçalho do CSV: ${fora.join(", ")}. O cabeçalho lido foi: ${cabecalho
        .map((h) => `"${h}"`)
        .join(", ")}. Use o nome exato (maiúsculas e acentos contam), ou não mande \`colunas\` para usar a sugestão da tela.`,
    );
  }
  return mapa;
}

/** O mapeamento como a resposta mostra: o nome da ferramenta → a coluna do arquivo. */
function colunasUsadas(mapa: Partial<Record<MappingField, string>>): Partial<Record<ColunaDaFerramenta, string>> {
  const saida: Partial<Record<ColunaDaFerramenta, string>> = {};
  for (const [campo, nome] of Object.entries(mapa) as Array<[MappingField, string]>) {
    if (nome) saida[COLUNA_DO_CAMPO[campo]] = nome;
  }
  return saida;
}

/** As linhas que ficam de fora: número, veredito e motivo, sem o conteúdo da linha. */
function linhasDeFora(classificadas: readonly LinhaClassificada[]) {
  const fora = classificadas
    .filter((l) => l.status !== "nova" && l.status !== "anexada")
    .map((l) => ({
      linha: l.rowNumber,
      status: l.status,
      motivo: l.motivo,
      ...(l.existente ? { ja_existe: { tipo: l.existente.tipo, id: l.existente.id } } : {}),
    }));
  return {
    linhas_fora: fora.slice(0, TETO_DE_LINHAS_FORA_NA_RESPOSTA),
    ...(fora.length > TETO_DE_LINHAS_FORA_NA_RESPOSTA
      ? { linhas_fora_omitidas: fora.length - TETO_DE_LINHAS_FORA_NA_RESPOSTA }
      : {}),
  };
}

export async function importarPlanilha(ctx: ContextoDaFerramenta, args: Record<string, unknown>) {
  const requestId = requestIdDe(ctx);
  const organizacao = await organizacaoDaImportacao(ctx.admin, args.organization_id);
  await conferirModulo(ctx, organizacao.id);

  const csv = typeof args.csv === "string" ? args.csv : "";
  const bytes = new TextEncoder().encode(csv);
  if (bytes.byteLength > TETO_DO_CSV_EM_BYTES) {
    recusar(
      `O CSV tem ${Math.ceil(bytes.byteLength / 1024)} KB e o teto por chamada é ${TETO_DO_CSV_EM_BYTES / 1024} KB. ` +
        "Divida a planilha em partes e chame uma vez por parte, REPETINDO A LINHA DO CABEÇALHO em cada uma. " +
        "Pode repetir sem medo: o que já entrou volta como `ja_existe`.",
    );
  }
  const nomeDoArquivo = (typeof args.nome_do_arquivo === "string" && args.nome_do_arquivo.trim()) || "planilha-pelo-mcp";
  const nomeCsv = /\.csv$/i.test(nomeDoArquivo) ? nomeDoArquivo : `${nomeDoArquivo}.csv`;

  const lido = await parseImportFile(bytes.slice().buffer as ArrayBuffer, nomeCsv);
  if (!lido.ok) {
    recusar(
      `Não consegui ler o CSV: ${lido.error} A primeira linha é o cabeçalho, uma linha por registro, separado por vírgula ou ` +
        `ponto e vírgula. Exemplo: ${JSON.stringify(EXEMPLO_DE_CSV)}`,
    );
  }
  const planilha = lido.sheet;
  const mapa = lerColunas(args.colunas, planilha.headers);
  if (!mapa.phone && !mapa.company_name && !mapa.legal_name && !mapa.trade_name && !mapa.cnpj) {
    recusar(
      `Não achei no cabeçalho uma coluna de telefone nem de empresa. O cabeçalho lido foi: ${planilha.headers
        .map((h) => `"${h}"`)
        .join(", ")}. Diga qual coluna é qual em \`colunas\`, ex.: { "telefone": "Celular", "pessoa": "Nome", "empresa": "Cliente" }.`,
    );
  }

  const classificadas = await previaDaImportacao(ctx.admin, {
    organizationId: organizacao.id,
    sheet: planilha,
    mapping: mapa,
  });
  const totais = totaisDaPrevia(classificadas);
  const comum = {
    organizacao,
    colunas_lidas: planilha.headers,
    colunas_usadas: colunasUsadas(mapa),
    totais,
    ...linhasDeFora(classificadas),
  };

  if (args.previa === true) {
    return {
      ...comum,
      previa: true,
      gravou: false,
      proximo_passo:
        totais.novas + totais.anexadas > 0
          ? `Chame de novo sem \`previa\` para gravar as ${totais.novas + totais.anexadas} linhas que entram. As de fora não entram.`
          : "Nenhuma linha entraria: confira as linhas de fora e as colunas usadas.",
      nada_foi_enviado: NADA_FOI_ENVIADO,
    };
  }

  const { data: lote, error: erroDoLote } = await ctx.admin
    .from("import_batches")
    .insert({
      organization_id: organizacao.id,
      kind: "companies_people",
      filename: nomeCsv,
      status: "pending",
      total_rows: planilha.rows.length,
      column_mapping: mapa,
      created_by: ctx.autorUserId,
    })
    .select("id")
    .single();
  if (erroDoLote || !lote) {
    throw new Error(`não consegui criar o lote da importação: ${erroDoLote?.message ?? "sem resposta do banco"}`);
  }
  const loteId = (lote as { id: string }).id;

  const resumo = await processCompaniesPeopleImport(ctx.admin, {
    organizationId: organizacao.id,
    batchId: loteId,
    userId: ctx.autorUserId,
    sheet: planilha,
    mapping: mapa,
    // Pelo MCP a Receita não é consultada (docs/fork/empresa-unica.md, seção 3).
    enrichCompanies: false,
    classificacao: new Map(classificadas.map((l) => [l.rowNumber, l])),
  });

  await audit({
    organizationId: organizacao.id,
    actorUserId: ctx.autorUserId,
    action: "imports.companies_people",
    resourceType: "import_batches",
    resourceId: loteId,
    actingAsPlatformAdmin: true,
    bypassedRls: true,
    requestId,
    // Contagens, como a rota: nome, telefone e e-mail ficam na base.
    metadata: { ...resumo, via: "mcp_plataforma", tipo: "planilha", token_id: ctx.tokenId },
  });

  return {
    ...comum,
    previa: false,
    gravou: resumo.successful_rows > 0,
    lote_id: loteId,
    gravadas: resumo.successful_rows,
    de_fora: resumo.conflict_rows + resumo.failed_rows,
    aviso:
      "Empresa nova entra sem a consulta à Receita (pelo MCP ela não é feita); quem quiser os dados da Receita usa o botão na ficha da empresa. " +
      "As linhas de fora não entraram: resolva com o cliente e mande só elas de novo, ou ajuste na tela.",
    nada_foi_enviado: NADA_FOI_ENVIADO,
  };
}

export const FERRAMENTA_IMPORTAR_PLANILHA: FerramentaDeImportacao = {
  name: "plataforma_importar_planilha",
  description:
    "Importa a PLANILHA de contatos da empresa do cliente (a mesma da tela Importações, módulo Vendas B2B): cada linha vira, conforme " +
    "as colunas, a EMPRESA (por CNPJ ou nome), a PESSOA ligada a ela (com o cargo) e o CONTATO com o telefone. É o primeiro passo " +
    "de uma implantação que chega com uma planilha de outro sistema.\n\n" +
    `SÓ CSV, COMO TEXTO, até ${TETO_DO_CSV_EM_BYTES / 1024} KB e 2.000 linhas por chamada. XLSX não passa pelo MCP: salve como CSV ` +
    "antes, ou suba o .xlsx pela tela. Planilha maior: divida, repetindo o cabeçalho em cada parte.\n\n" +
    "COMECE COM `previa: true`: nada é gravado e a resposta diz quantas linhas entram e por que as outras ficam de fora. Os vereditos: " +
    `${VEREDITOS}. Sem \`previa\`, a planilha é classificada DE NOVO (a base pode ter mudado) e só as que entram são gravadas.\n\n` +
    "PODE REPETIR SEM DUPLICAR: o contato que já existe (mesmo celular, com ou sem +55 e o nono dígito, ou o mesmo e-mail pessoal) volta " +
    "como `ja_existe` e não é tocado; a empresa com o mesmo CNPJ (ou, sem CNPJ, com o mesmo nome) é reaproveitada.\n\n" +
    "O que NÃO faz: não atualiza quem já existe (para completar dados de quem já está na base, use plataforma_importar_contatos), " +
    "não consulta a Receita, não envia mensagem, não abre conversa e não dispara automação. Exige o módulo Vendas B2B ligado para o " +
    "cliente; sem ele, os contatos entram por plataforma_importar_contatos.\n\n" +
    "Só importe base que o cliente tem direito de usar (LGPD): pessoas com quem ele tem relação ou que consentiram.",
  inputSchema: {
    organization_id: z.string().describe("O id do cliente que recebe a planilha (de plataforma_listar_clientes)."),
    csv: z
      .string()
      .min(1)
      .describe(
        `O CONTEÚDO do arquivo CSV, como texto (até ${TETO_DO_CSV_EM_BYTES / 1024} KB). A primeira linha é o cabeçalho; separador vírgula ` +
          `ou ponto e vírgula. Exemplo: ${JSON.stringify(EXEMPLO_DE_CSV)}`,
      ),
    colunas: z
      .object({
        empresa: z.string().optional().describe("A coluna do nome da empresa."),
        razao_social: z.string().optional(),
        nome_fantasia: z.string().optional(),
        cnpj: z.string().optional(),
        pessoa: z.string().optional().describe("A coluna do nome da pessoa (o contato)."),
        cargo: z.string().optional(),
        telefone: z.string().optional().describe("A coluna do celular ou telefone."),
        email: z.string().optional(),
      })
      .strict()
      .optional()
      .describe(
        "Qual coluna do cabeçalho é qual campo, pelo nome exato da coluna. Sem isto, vale a sugestão da tela pelos nomes comuns " +
          '("Empresa", "CNPJ", "Nome", "Contato", "Cargo", "Telefone", "Celular", "WhatsApp", "E-mail"). A resposta mostra as colunas usadas.',
      ),
    previa: z.boolean().optional().describe("true = só confere e conta, sem gravar nada. Padrão: falso (grava)."),
    nome_do_arquivo: z
      .string()
      .max(120)
      .optional()
      .describe('O nome que fica no lote da tela Importações (ex.: "contatos-dezembro.csv"). Padrão: "planilha-pelo-mcp.csv".'),
  },
  operacao: OPERACAO_IMPORTAR_BASE,
  exemplo: { organization_id: "00000000-0000-4000-8000-000000000001", csv: EXEMPLO_DE_CSV, previa: true },
  handler: importarPlanilha,
  // O CSV é a base de pessoas do cliente: na trilha da plataforma entra só o tamanho.
  redigirParaAuditoria: (args) => ({
    organization_id: typeof args.organization_id === "string" ? args.organization_id.slice(0, 200) : null,
    previa: args.previa === true,
    nome_do_arquivo: typeof args.nome_do_arquivo === "string" ? args.nome_do_arquivo.slice(0, 120) : null,
    csv: { bytes: typeof args.csv === "string" ? new TextEncoder().encode(args.csv).byteLength : 0 },
    colunas_informadas: args.colunas !== undefined,
  }),
};

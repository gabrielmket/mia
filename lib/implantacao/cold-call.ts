/**
 * FORK MIA (MIA-562) · O FUNIL DE COLD CALL PELO MCP DE PLATAFORMA.
 *
 * ESPELHO do POST e do PATCH de `app/api/v1/cold-call/route.ts` (código do
 * upstream, #3933): criar o funil de cold call uma vez só e trocar o roteiro.
 * A rota não foi mexida, para não abrir conflito na fusão. A régua inteira vem
 * de `lib/cold-call/regras.ts` (as etapas, os motivos de perda que o banco exige,
 * a marca em `settings.cold_call`, o roteiro padrão e o tamanho do roteiro) e de
 * `lib/pipelines/pipeline-editing.ts` (slug e posição). Aqui fica só a sequência,
 * e `tests/unit/mcp-de-implantacao-espelhos.test.ts` avisa quando a rota mudar.
 *
 * A diferença de propósito: a rota pergunta só pela instalação
 * (`seColdCallDesligado`); a ferramenta pergunta também pela empresa (a camada
 * de `organization_modules`, #3868), porque a implantação monta UM cliente, e o
 * funil de um cliente que tem o módulo desligado seria um quadro que a equipe dele
 * não abre.
 */
import { lerFunis } from "@/app/api/v1/pipelines/_funis";
import { audit } from "@/lib/audit";
import {
  configDoFunil,
  ETAPAS_DO_COLD_CALL,
  MOTIVOS_DE_PERDA_DO_COLD_CALL,
  roteiroPadrao,
  roteiroSchema,
} from "@/lib/cold-call/regras";
import { traduzir } from "@/lib/i18n/dicionario";
import { normalizarIdioma } from "@/lib/i18n/idiomas";
import { moduloLigado } from "@/lib/instalacao/modulos";
import { recusar } from "@/lib/mcp-plataforma/recusa";
import { posicaoEntre, slugDeFunil } from "@/lib/pipelines/pipeline-editing";

import type { Desfecho, Implantacao } from "./base";

/** O nome com que a rota cria o funil. */
const NOME_DO_FUNIL = "Cold Call";

export interface PedidoDeColdCall {
  /** O roteiro escrito pela equipe do cliente. Sem ele, nada muda no roteiro de um funil que já existe. */
  roteiro?: string;
}

interface ColdCallLido {
  funil: { id: string; nome: string };
  roteiro: string;
}

/** O funil de cold call da organização (o primeiro funil ativo com a marca, como a rota), ou `null`. */
async function acharColdCall(
  c: Pick<Implantacao, "admin" | "orgId">,
): Promise<(ColdCallLido & { settings: Record<string, unknown> }) | null> {
  const { data, error } = await c.admin
    .from("crm_pipelines")
    .select("id, name, settings, is_archived")
    .eq("organization_id", c.orgId);
  if (error) throw new Error(`não consegui ler os funis: ${error.message}`);
  const linhas = (data ?? []) as Array<{ id: string; name: string; settings: Record<string, unknown> | null; is_archived: boolean | null }>;
  // O arquivado fica de fora, como na rota (`is_archived = false`).
  for (const f of linhas.filter((l) => l.is_archived !== true)) {
    const config = configDoFunil(f.settings);
    if (config) return { funil: { id: f.id, nome: f.name }, roteiro: config.roteiro, settings: f.settings ?? {} };
  }
  return null;
}

/**
 * A trava do módulo: o cold call nasce DESLIGADO na instalação e pode ter a
 * exceção de uma empresa. A recusa diz quem liga cada camada.
 */
async function conferirModulo(c: Implantacao): Promise<void> {
  if (await moduloLigado(c.admin, "cold_call", c.orgId)) return;
  if (!(await moduloLigado(c.admin, "cold_call"))) {
    recusar(
      "O módulo Cold Call está DESLIGADO nesta instalação, e nada foi gravado. Quem liga é o dono do servidor, em Admin › Sistema (/admin/sistema): " +
        "não há ferramenta para isso. Depois de ligado, chame de novo.",
    );
  }
  recusar(
    "O módulo Cold Call está DESLIGADO para esta empresa (a exceção dela em organization_modules), e nada foi gravado. " +
      'Combine com a empresa e ligue com plataforma_definir_modulo_da_empresa ({ "modulo": "cold_call", "estado": "herda" }); depois chame de novo. ' +
      "O estado de cada módulo está em plataforma_ver_cliente (`modulos_opcionais`).",
  );
}

export async function garantirColdCall(
  c: Implantacao,
  org: { locale: string },
  pedido: PedidoDeColdCall,
): Promise<{
  funil: { id: string; nome: string; desfecho: Desfecho };
  roteiro: { desfecho: Desfecho; texto: string };
  etapas: string[];
}> {
  // O roteiro é conferido ANTES de olhar o banco: a mesma régua da rota (1 a 10.000 caracteres, sem espaço nas pontas).
  let roteiroPedido: string | undefined;
  if (pedido.roteiro !== undefined) {
    const lido = roteiroSchema.safeParse({ roteiro: pedido.roteiro });
    if (!lido.success) {
      recusar(
        "`roteiro` vazio ou com mais de 10.000 caracteres, e nada foi gravado. Mande o texto que a equipe do cliente escreveu, " +
          'em linhas: "# Abertura" vira título e "- [Sem tempo] Qual o melhor horário?" vira fala com marca. Para não mexer no roteiro, não mande o campo.',
      );
    }
    roteiroPedido = lido.data.roteiro;
  }

  await conferirModulo(c);
  const etapas = ETAPAS_DO_COLD_CALL.map((e) => e.name);

  // Pedir de novo não cria dois funis: o que já existe é a resposta.
  const existente = await acharColdCall(c);
  if (existente) {
    if (roteiroPedido === undefined || roteiroPedido === existente.roteiro) {
      return {
        funil: { ...existente.funil, desfecho: "ja_estava" },
        roteiro: { desfecho: "ja_estava", texto: existente.roteiro },
        etapas,
      };
    }
    // O PATCH da rota: o resto do `settings` fica, e a marca volta inteira com o roteiro novo.
    const settings = { ...existente.settings, cold_call: { ativo: true, roteiro: roteiroPedido } };
    const { error } = await c.admin
      .from("crm_pipelines")
      .update({ settings })
      .eq("id", existente.funil.id)
      .eq("organization_id", c.orgId);
    if (error) throw new Error(`não consegui gravar o roteiro: ${error.message}`);
    await audit({
      action: "cold_call.script_updated",
      actorUserId: c.autorUserId,
      organizationId: c.orgId,
      resourceType: "crm_pipeline",
      resourceId: existente.funil.id,
      requestId: c.requestId,
      bypassedRls: true,
      metadata: { origem: "mcp_de_plataforma" },
    });
    return {
      funil: { ...existente.funil, desfecho: "ja_estava" },
      roteiro: { desfecho: "atualizou", texto: roteiroPedido },
      etapas,
    };
  }

  // O POST da rota. Os funis entram INTEIROS (arquivados também): o slug arquivado continua ocupado.
  const idioma = normalizarIdioma(org.locale);
  const funis = await lerFunis(c.admin, c.orgId);
  const usados = funis.map((f) => f.name.toLowerCase());
  const nome = usados.includes(NOME_DO_FUNIL.toLowerCase()) ? `${NOME_DO_FUNIL} (ligações)` : NOME_DO_FUNIL;
  const roteiro = roteiroPedido ?? roteiroPadrao(idioma);
  const { data: criado, error } = await c.admin
    .from("crm_pipelines")
    .insert({
      organization_id: c.orgId,
      name: nome,
      description: traduzir("Leads para ligar, um por um.", idioma),
      slug: slugDeFunil(
        nome,
        funis.map((f) => f.slug),
      ),
      position: posicaoEntre(funis[funis.length - 1]?.position ?? null, null),
      is_default: false,
      settings: {
        cold_call: { ativo: true, roteiro },
        lost_reasons: [...MOTIVOS_DE_PERDA_DO_COLD_CALL],
      },
    })
    .select("id")
    .single();
  if (error) throw new Error(`não consegui criar o funil de cold call: ${error.message}`);
  const funilId = String((criado as { id: string }).id);

  const { error: erroEtapas } = await c.admin.from("crm_stages").insert(
    ETAPAS_DO_COLD_CALL.map((etapa, i) => ({
      organization_id: c.orgId,
      pipeline_id: funilId,
      name: etapa.name,
      slug: etapa.slug,
      position: (i + 1) * 1000,
      is_won: etapa.is_won,
      is_lost: etapa.is_lost,
    })),
  );
  if (erroEtapas) {
    // Duas escritas sem transação: funil sem etapa é quadro morto, então ele não fica (como na rota).
    await c.admin.from("crm_pipelines").delete().eq("id", funilId).eq("organization_id", c.orgId);
    throw new Error(`não consegui criar as etapas do cold call: ${erroEtapas.message}`);
  }

  await audit({
    action: "pipeline.created",
    actorUserId: c.autorUserId,
    organizationId: c.orgId,
    resourceType: "crm_pipeline",
    resourceId: funilId,
    requestId: c.requestId,
    bypassedRls: true,
    metadata: { name: nome, cold_call: true, origem: "mcp_de_plataforma" },
  });
  return {
    funil: { id: funilId, nome, desfecho: "criou" },
    roteiro: { desfecho: "criou", texto: roteiro },
    etapas,
  };
}

/**
 * O TRABALHO QUE MORREU — agrupado pela CAUSA, não pela vítima.
 *
 * Um job morto é um lead que escreveu e não foi respondido. Eles não morrem de
 * um em um: morrem em rajada, todos pelo mesmo motivo — o rate limit do
 * provedor, a chave que expirou, o número que caiu. Caso real desta instalação
 * (31/08/2026): 49 jobs mortos em poucos segundos, TODOS por TPM da OpenAI, e
 * 49 alertas críticos idênticos na Central.
 *
 * Uma lista de 49 linhas idênticas não é informação: é a mesma informação 49
 * vezes, e o operador precisa lê-la 49 vezes para descobrir que é uma coisa só.
 * Por isso a tela agrupa por causa, e o botão de reprocessar age no GRUPO —
 * quem consertou o rate limit quer devolver os 49 à fila de uma vez.
 *
 * ─── Por que normalizar o erro ─────────────────────────────────────────────
 *
 * `last_error` traz id de requisição, timestamp e nome de modelo: dois jobs
 * mortos pelo MESMO motivo têm textos diferentes. Agrupar pelo texto cru daria
 * 49 grupos de um — a lista que se queria evitar, com um passo a mais.
 */

import type { SupabaseClient } from "@supabase/supabase-js";

import { excluirDemonstracao, idsDasEmpresasDeDemonstracao } from "@/lib/demonstracao/fora-das-metricas";
import { lerTodasAsPaginas } from "@/lib/leitura/todas-as-paginas";

/** Quanto do erro sobrevive à normalização, para o grupo ainda ser legível. */
const TETO = 180;

/**
 * A ASSINATURA da falha: o que resta do erro depois de tirar o que muda a cada
 * tentativa. É ela que junta a rajada num grupo só.
 *
 * Conservadora de propósito: só apaga o que é PROVADAMENTE volátil (números,
 * ids, datas, aspas) e o e-mail, que é dado pessoal. Apagar demais juntaria
 * causas diferentes no mesmo grupo, e aí o operador reprocessaria 40 jobs
 * consertando o problema de 12.
 */
export function assinaturaDoErro(erro: string | null | undefined): string {
  if (!erro) return "sem_motivo_registrado";
  return (
    erro
      .toLowerCase()
      // E-mail (MIA-705): a assinatura sai da tela para o MCP (`fila_morta` de
      // `plataforma_ver_saude`), e o e-mail de um contato dentro do erro iria
      // junto. Vem antes dos números, para o e-mail com dígitos sair inteiro.
      .replace(/[a-z0-9._%+-]+@[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}/g, "<email>")
      // Datas ISO e horários — mudam a cada tentativa, nunca identificam a causa.
      .replace(/\d{4}-\d{2}-\d{2}t?[\d:.]*z?/g, "<data>")
      // Ids opacos (uuid, req_..., chatcmpl-...): o que o provedor carimba por chamada.
      .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/g, "<id>")
      .replace(/\b(req|chatcmpl|msg|call)[-_][a-z0-9]{6,}\b/g, "<id>")
      // Qualquer número solto: contagem de tokens, milissegundos, tentativa.
      .replace(/\d+/g, "<n>")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, TETO)
  );
}

export interface JobMorto {
  id: string;
  organization_id: string;
  kind: string;
  last_error: string | null;
  attempts: number;
  created_at: string;
}

export interface GrupoDaFilaMorta {
  assinatura: string;
  /** O erro de UM deles, inteiro — a assinatura é para agrupar, não para ler. */
  exemplo: string | null;
  quantidade: number;
  tipos: string[];
  organizacoes: string[];
  maisAntigo: string;
  maisRecente: string;
  ids: string[];
}

/**
 * Agrupa e ORDENA pelo tamanho do estrago (quantidade), não pela data.
 *
 * O grupo de 49 e o grupo de 1 competem pela atenção de quem abre a tela, e
 * ordenar por data deixaria o de 49 embaixo se ele tivesse acontecido primeiro
 * — que é justamente o caso comum: a rajada vem antes de alguém notar.
 */
export function agruparFilaMorta(jobs: readonly JobMorto[]): GrupoDaFilaMorta[] {
  const mapa = new Map<string, GrupoDaFilaMorta>();

  for (const j of jobs) {
    const assinatura = assinaturaDoErro(j.last_error);
    const atual = mapa.get(assinatura);
    if (!atual) {
      mapa.set(assinatura, {
        assinatura,
        exemplo: j.last_error,
        quantidade: 1,
        tipos: [j.kind],
        organizacoes: [j.organization_id],
        maisAntigo: j.created_at,
        maisRecente: j.created_at,
        ids: [j.id],
      });
      continue;
    }
    atual.quantidade += 1;
    atual.ids.push(j.id);
    if (!atual.tipos.includes(j.kind)) atual.tipos.push(j.kind);
    if (!atual.organizacoes.includes(j.organization_id)) atual.organizacoes.push(j.organization_id);
    if (j.created_at < atual.maisAntigo) atual.maisAntigo = j.created_at;
    if (j.created_at > atual.maisRecente) atual.maisRecente = j.created_at;
    // O exemplo é o erro MAIS LONGO do grupo: o truncado de 40 caracteres não
    // diz o que fazer, e é sempre um deles que vem primeiro.
    if ((j.last_error?.length ?? 0) > (atual.exemplo?.length ?? 0)) atual.exemplo = j.last_error;
  }

  return [...mapa.values()].sort((a, b) => b.quantidade - a.quantidade);
}

// ─── A mesma leitura, para o MCP de plataforma (MIA-699) ────────────────────
//
// `plataforma_ver_saude` traz a fila morta em `fila_morta`, pela mesma leitura
// do GET de `app/api/v1/admin/fila-morta/route.ts`: `status` `dead`, fora da
// demonstração, paginada e agrupada por `agruparFilaMorta`. A rota não chama
// esta função (ela também devolve os ids, para o botão de devolver à fila); as
// duas leem igual.

/** O teto de páginas da rota (5 de 1000). */
const PAGINAS_DA_FILA_MORTA = 5;

/** Quantos grupos a saúde mostra, dos maiores. */
export const TETO_DE_GRUPOS_NA_SAUDE = 20;

export interface GrupoDaFilaMortaNaSaude {
  assinatura: string;
  quantidade: number;
  tipos: string[];
  /** Ids das empresas: o nome está na tela. */
  organizacoes: string[];
  mais_antigo: string;
  mais_recente: string;
}

export interface FilaMortaNaSaude {
  /** Quantos jobs mortos a leitura trouxe (fora da demonstração). */
  total: number;
  /** A leitura bateu no teto de páginas: `total` e os grupos são um recorte. */
  truncado: boolean;
  grupos: GrupoDaFilaMortaNaSaude[];
}

/**
 * A fila morta agrupada pela causa, dos maiores grupos, para quem não está na
 * tela. Sem id de job, sem o `exemplo` (o erro inteiro, que pode carregar
 * telefone ou trecho de mensagem) e sem `payload`: devolver à fila é na tela, e
 * os ids são dela. `null` = a leitura falhou (não é "fila vazia").
 */
export async function lerFilaMorta(admin: SupabaseClient): Promise<FilaMortaNaSaude | null> {
  try {
    const demonstracao = await idsDasEmpresasDeDemonstracao(admin);
    const lido = await lerTodasAsPaginas<JobMorto>(
      (de, ate, pedirContagem) =>
        excluirDemonstracao(
          admin
            .from("job_queue")
            .select("id, organization_id, kind, last_error, attempts, created_at", pedirContagem ? { count: "exact" } : undefined)
            .eq("status", "dead"),
          demonstracao,
        )
          .order("created_at", { ascending: false })
          .order("id", { ascending: false })
          .range(de, ate),
      { paginasMaximas: PAGINAS_DA_FILA_MORTA },
    );
    if (lido.erro) return null;
    return {
      total: lido.linhas.length,
      truncado: lido.truncado,
      grupos: agruparFilaMorta(lido.linhas)
        .slice(0, TETO_DE_GRUPOS_NA_SAUDE)
        .map((g) => ({
          assinatura: g.assinatura,
          quantidade: g.quantidade,
          tipos: g.tipos,
          organizacoes: g.organizacoes,
          mais_antigo: g.maisAntigo,
          mais_recente: g.maisRecente,
        })),
    };
  } catch {
    return null;
  }
}

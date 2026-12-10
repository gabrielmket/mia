/**
 * O DESFECHO de uma escrita do MCP de plataforma, como a auditoria o guarda.
 *
 * ── O problema ────────────────────────────────────────────────────────────
 *
 * A implantação pelo MCP é feita para ser repetida: toda ferramenta de escrita
 * acha o que já existe e responde `criou`, `atualizou` ou `ja_estava`. A linha
 * `plataforma.mcp_executado` guardava só os argumentos, então a chamada que
 * mudou a empresa e a que achou tudo como estava ficavam iguais na trilha. Para
 * responder "o que o agente mudou nesta empresa, e quando" era preciso reler
 * cada chamada. As ferramentas já respondem o desfecho; ele só não chegava na
 * trilha. (Dívida técnica, seção M5, na MIA-137; tarefa MIA-760.)
 *
 * ── A saída ───────────────────────────────────────────────────────────────
 *
 * Contar os valores de `desfecho` que a resposta traz, em qualquer lugar até a
 * profundidade 4, e guardar o `ja_estava: true` do topo. A linha continua
 * existindo para toda escrita, com ou sem efeito: ela passa a DIZER o efeito.
 *
 * ── Lista branca de duas chaves ───────────────────────────────────────────
 *
 * A resposta de uma importação leva o nome da empresa, e a de outras
 * ferramentas leva nome, telefone e texto do cliente. A trilha da plataforma
 * nunca pode virar cópia disso (`importacao/auditoria.ts`, o cabeçalho). Por
 * isso nada é copiado da resposta: só saem `desfechos` (contagem por desfecho)
 * e `ja_estava`. O desfecho só entra se for uma palavra curta em minúsculas
 * (`/^[a-z_]{1,40}$/`): texto livre, nome ou frase que alguém pôs na chave
 * `desfecho` fica de fora.
 *
 * Os tetos (profundidade 4, 5.000 nós) seguram o custo numa resposta grande:
 * esta conta roda depois de toda escrita, e a auditoria não pode pesar mais
 * que a ferramenta.
 */

/** Até onde descer: a raiz é a profundidade 0. `itens[].apresentacao.desfecho` está na 3. */
export const PROFUNDIDADE_MAXIMA = 4;

/** Quantos valores olhar, no máximo, numa resposta. */
export const TETO_DE_NOS = 5000;

const FORMATO_DO_DESFECHO = /^[a-z_]{1,40}$/;

export interface DesfechosNaAuditoria {
  desfechos?: Record<string, number>;
  ja_estava?: true;
}

function ehContainer(valor: unknown): valor is Record<string, unknown> | unknown[] {
  return typeof valor === "object" && valor !== null;
}

/**
 * A contagem dos desfechos e o `ja_estava` do topo, ou `null` quando a
 * resposta não traz nenhum dos dois (ou não é objeto nem lista).
 */
export function desfechosParaAuditoria(resultado: unknown): DesfechosNaAuditoria | null {
  if (!ehContainer(resultado)) return null;

  // Map, e não objeto: "__proto__" casa com o formato e não pode virar protótipo.
  const contagem = new Map<string, number>();
  // Em largura: com o teto, o que está perto do topo é contado primeiro.
  const fila: Array<{ valor: Record<string, unknown> | unknown[]; profundidade: number }> = [
    { valor: resultado, profundidade: 0 },
  ];
  let nos = 0;

  /** Olha um valor; `false` quando o teto de nós estourou. */
  function olhar(chave: string | null, filho: unknown, profundidade: number): boolean {
    if (++nos > TETO_DE_NOS) return false;
    if (chave === "desfecho" && typeof filho === "string" && FORMATO_DO_DESFECHO.test(filho)) {
      contagem.set(filho, (contagem.get(filho) ?? 0) + 1);
    } else if (ehContainer(filho) && profundidade < PROFUNDIDADE_MAXIMA) {
      fila.push({ valor: filho, profundidade: profundidade + 1 });
    }
    return true;
  }

  percorrer: for (let i = 0; i < fila.length; i++) {
    const { valor, profundidade } = fila[i]!;
    // Sem copiar a lista inteira antes: o teto vale também para uma lista enorme.
    if (Array.isArray(valor)) {
      for (let j = 0; j < valor.length; j++) if (!olhar(null, valor[j], profundidade)) break percorrer;
    } else {
      for (const chave in valor) {
        if (!Object.prototype.hasOwnProperty.call(valor, chave)) continue;
        if (!olhar(chave, valor[chave], profundidade)) break percorrer;
      }
    }
  }

  const jaEstava = !Array.isArray(resultado) && (resultado as Record<string, unknown>).ja_estava === true;
  if (contagem.size === 0 && !jaEstava) return null;
  return {
    ...(contagem.size > 0 ? { desfechos: Object.fromEntries(contagem) } : {}),
    ...(jaEstava ? { ja_estava: true as const } : {}),
  };
}

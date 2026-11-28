/**
 * FORK MIA — um PostgREST de mentira que CORTA em `max_rows`, como o de verdade.
 *
 * O defeito que os testes de `lib/leitura/todas-as-paginas.ts` medem só existe
 * contra um servidor que devolve no máximo 1000 linhas por pedido e não avisa.
 * Um dublê que obedece ao `.limit(50_000)` deixaria a forma antiga passar verde
 * e mediria o dublê, não o código. Este aqui:
 *
 *   · corta TODA resposta em `maxRows`, por maior que seja o `limit`/`range`;
 *   · aplica de verdade os filtros (`eq`, `neq`, `is`, `not … is null`,
 *     `not … is true/false`, `not … in (…)`, `in`,
 *     `overlaps`, `or` com `eq`/`like`/`not.is.null`, `gte`, `gt`, `lt`, `lte`), a ordem e o
 *     `range`, inclusive pelo caminho do jsonb (`payload->>rule_id`) e pelo
 *     campo do recurso embutido (`organizations.status`);
 *   · devolve o `count` exato só quando o `select` o pede, e `null` senão; com
 *     `head: true` devolve só a contagem, sem linha;
 *   · sem `order`, devolve na ordem de inserção (o que o Postgres costuma fazer
 *     com a ordem física: as linhas mais ANTIGAS primeiro);
 *   · registra cada pedido, para o teste contar as idas ao banco;
 *   · escreve de verdade nas tabelas (`insert`, `update`, `delete`) e registra
 *     cada escrita, para o teste provar que uma recusa não gravou nada e que um
 *     desfazer desfez;
 *   · LANÇA em método que não conhece: engolir a cláusula devolveria a linha
 *     que o filtro existia para excluir (a mesma regra de
 *     `tests/helpers/stages-db-double.ts`).
 */

export type Linha = Record<string, unknown>;

export interface Pedido {
  tabela: string;
  /** `[de, ate]` do `range`, ou `null` quando o pedido não paginou. */
  range: [number, number] | null;
  limit: number | null;
  ordem: Array<{ coluna: string; ascendente: boolean }>;
  pediuContagem: boolean;
  devolvidas: number;
}

export interface Escrita {
  tabela: string;
  op: "insert" | "update" | "delete";
  /** Quantas linhas a escrita alcançou (inseridas, alteradas ou apagadas). */
  linhas: number;
  /** A escrita foi recusada pelo banco de mentira (`falhaNaEscrita`). */
  recusada: boolean;
}

export interface Resposta {
  data: Linha[] | null;
  error: { message: string } | null;
  count: number | null;
}

/** A cadeia do dublê: todo filtro devolve a própria cadeia, e ela é aguardável. */
export interface Cadeia extends PromiseLike<Resposta> {
  select(colunas?: string, opcoes?: { count?: "exact"; head?: boolean }): Cadeia;
  insert(linhas: Linha | Linha[]): Cadeia;
  update(mudanca: Linha): Cadeia;
  delete(): Cadeia;
  eq(coluna: string, valor: unknown): Cadeia;
  neq(coluna: string, valor: unknown): Cadeia;
  is(coluna: string, valor: unknown): Cadeia;
  not(coluna: string, operador: string, valor: unknown): Cadeia;
  in(coluna: string, valores: unknown[]): Cadeia;
  overlaps(coluna: string, valores: unknown[]): Cadeia;
  or(expressao: string): Cadeia;
  gte(coluna: string, valor: unknown): Cadeia;
  gt(coluna: string, valor: unknown): Cadeia;
  lt(coluna: string, valor: unknown): Cadeia;
  lte(coluna: string, valor: unknown): Cadeia;
  order(coluna: string, opcoes?: { ascending?: boolean }): Cadeia;
  range(de: number, ate: number): Cadeia;
  limit(n: number): Cadeia;
  maybeSingle(): Promise<{ data: Linha | null; error: { message: string } | null }>;
  single(): Promise<{ data: Linha | null; error: { message: string } | null }>;
}

export interface PostgrestComTeto {
  /** O cliente, no formato que `createClient()` devolve. */
  cliente: {
    from: (tabela: string) => Cadeia;
    /** FORK MIA: só quando `opcoes.rpc` existe; sem ela, a chamada ESTOURA. */
    rpc: (nome: string, args?: Record<string, unknown>) => Promise<{ data: unknown; error: { message: string; details?: string } | null }>;
  };
  pedidos: Pedido[];
  /** Quantos pedidos de LEITURA foram feitos a uma tabela. */
  pedidosEm: (tabela: string) => number;
  /** Cada escrita, na ordem. */
  escritas: Escrita[];
  /** As tabelas DEPOIS das escritas: é aqui que se confere o que ficou gravado. */
  tabelas: Record<string, Linha[]>;
}

export interface OpcoesDoDuble {
  maxRows?: number;
  /** O servidor não devolve `count` (cabeçalho ausente, proxy). */
  semContagem?: boolean;
  /** Erro do banco no n-ésimo pedido de leitura (1-based), como o PostgREST devolveria. */
  falhaEm?: (pedido: number, tabela: string) => string | null;
  /** Erro do banco na n-ésima escrita (1-based) da tabela. */
  falhaNaEscrita?: (escrita: number, tabela: string, op: Escrita["op"]) => string | null;
  /**
   * FORK MIA: as funções do banco que o código chama por RPC, imitadas pelo
   * teste (recebem as tabelas e a lista de escritas para gravar nelas).
   */
  rpc?: (
    nome: string,
    args: Record<string, unknown>,
    tabelas: Record<string, Linha[]>,
    escritas: Escrita[],
  ) => { data: unknown; error: { message: string; details?: string } | null };
}

/** Datas ISO comparam como instante; o resto, como veio. */
function comparavel(v: unknown): number | string {
  if (typeof v === "number") return v;
  const texto = String(v ?? "");
  if (/^\d{4}-\d{2}-\d{2}T/.test(texto)) {
    const ms = Date.parse(texto);
    if (!Number.isNaN(ms)) return ms;
  }
  return texto;
}

/**
 * FORK MIA (MIA-369) — a coluna como o PostgREST a lê: `payload->>rule_id` é o
 * campo do jsonb em TEXTO (o número volta como "2026", o nulo como nulo), e
 * `a->b->>c` desce pelos objetos. Sem isto o filtro por caminho comparava
 * `undefined` e nunca casava: a trava do `event_log` pareceria vazia.
 */
function valorDe(linha: Linha, coluna: string): unknown {
  // FORK MIA (MIA-383): o filtro pelo recurso EMBUTIDO (`organizations.status`,
  // com `organizations:organization_id!inner(status)` no `select`) lê o campo
  // do objeto embutido na linha, como o PostgREST. A linha de teste traz o
  // embutido pronto (`organizations: { status: "active" }`).
  if (!coluna.includes("->") && coluna.includes(".")) {
    const [recurso, campo] = coluna.split(".", 2) as [string, string];
    const embutido = linha[recurso];
    if (embutido === null || typeof embutido !== "object" || Array.isArray(embutido)) return undefined;
    return (embutido as Linha)[campo];
  }
  if (!coluna.includes("->")) return linha[coluna];
  const comoTexto = coluna.includes("->>");
  const partes = coluna.split(/->>?/);
  let atual: unknown = linha[partes[0]!];
  for (const parte of partes.slice(1)) {
    if (atual === null || typeof atual !== "object") return null;
    atual = (atual as Linha)[parte];
  }
  if (atual === undefined || atual === null) return null;
  if (!comoTexto) return atual;
  return typeof atual === "object" ? JSON.stringify(atual) : String(atual);
}

function comparar(a: unknown, b: unknown): number {
  const x = comparavel(a);
  const y = comparavel(b);
  if (x === y) return 0;
  return x < y ? -1 : 1;
}

export function postgrestComTeto(
  tabelasIniciais: Record<string, Linha[]>,
  opcoes: OpcoesDoDuble = {},
): PostgrestComTeto {
  const maxRows = opcoes.maxRows ?? 1000;
  const tabelas: Record<string, Linha[]> = {};
  for (const [nome, linhas] of Object.entries(tabelasIniciais)) tabelas[nome] = linhas;
  const pedidos: Pedido[] = [];
  const escritas: Escrita[] = [];
  let proximoId = 1;
  /**
   * O resultado filtrado e ordenado, por tabela + filtros + ordem. As páginas de
   * uma mesma leitura repetem a consulta inteira e só mudam o `range`; refazer
   * filtro e ordem de dezenas de milhares de linhas a cada ida custava o tempo
   * do teste. Toda escrita esvazia a memória.
   */
  const memoria = new Map<string, Linha[]>();

  function consulta(tabela: string) {
    const filtros: Array<(l: Linha) => boolean> = [];
    /** O que identifica a consulta, sem o `range`: a chave da `memoria`. */
    const assinatura: string[] = [];
    const filtrar = (nome: string, coluna: string, valor: unknown, f: (l: Linha) => boolean) => {
      assinatura.push(`${nome}:${coluna}:${JSON.stringify(valor)}`);
      filtros.push(f);
      return q;
    };
    const ordem: Pedido["ordem"] = [];
    let range: [number, number] | null = null;
    let limit: number | null = null;
    let pediuContagem = false;
    let soContagem = false;
    let escrita: { op: Escrita["op"]; payload: Linha[] } | null = null;

    function escrever(): Resposta {
      const op = escrita!.op;
      const n = escritas.filter((e) => e.tabela === tabela).length + 1;
      const falha = opcoes.falhaNaEscrita?.(n, tabela, op) ?? null;
      if (falha) {
        escritas.push({ tabela, op, linhas: 0, recusada: true });
        return { data: null, error: { message: falha }, count: null };
      }
      memoria.clear();
      const atuais = (tabelas[tabela] ??= []);
      if (op === "insert") {
        const novas = escrita!.payload.map((l) => ({
          id: `gerado-${String(proximoId++).padStart(6, "0")}`,
          ...l,
        }));
        atuais.push(...novas);
        escritas.push({ tabela, op, linhas: novas.length, recusada: false });
        return { data: novas, error: null, count: null };
      }
      const alvos = atuais.filter((l) => filtros.every((f) => f(l)));
      if (op === "update") {
        for (const l of alvos) Object.assign(l, escrita!.payload[0]);
      } else {
        const fora = new Set(alvos);
        tabelas[tabela] = atuais.filter((l) => !fora.has(l));
      }
      escritas.push({ tabela, op, linhas: alvos.length, recusada: false });
      return { data: alvos, error: null, count: null };
    }

    function executar(): Resposta {
      if (escrita) return escrever();
      const falha = opcoes.falhaEm?.(pedidos.length + 1, tabela) ?? null;
      if (falha) {
        pedidos.push({ tabela, range, limit, ordem, pediuContagem, devolvidas: 0 });
        return { data: null, error: { message: falha }, count: null };
      }
      const chaveDaMemoria = [
        tabela,
        ...assinatura,
        ...ordem.map((o) => `ordem:${o.coluna}:${o.ascendente}`),
      ].join("|");
      let linhas = memoria.get(chaveDaMemoria) ?? null;
      const veioDaMemoria = linhas !== null;
      linhas ??= (tabelas[tabela] ?? []).filter((l) => filtros.every((f) => f(l)));
      if (!veioDaMemoria && ordem.length > 0) {
        // As chaves saem UMA vez por linha: com dezenas de milhares de linhas
        // e um pedido por página, ler a data dentro do comparador custaria caro.
        const comChave = linhas.map((linha) => ({
          linha,
          chave: ordem.map((o) => comparavel(linha[o.coluna])),
        }));
        comChave.sort((a, b) => {
          for (let i = 0; i < ordem.length; i++) {
            const x = a.chave[i]!;
            const y = b.chave[i]!;
            if (x === y) continue;
            const c = x < y ? -1 : 1;
            return ordem[i]!.ascendente ? c : -c;
          }
          return 0;
        });
        linhas = comChave.map((c) => c.linha);
      }
      memoria.set(chaveDaMemoria, linhas);
      const total = linhas.length;
      const de = range ? range[0] : 0;
      const pedidas = range ? range[1] - range[0] + 1 : (limit ?? Number.POSITIVE_INFINITY);
      // O corte do SERVIDOR: vale por cima de qualquer `limit` ou `range`.
      const fatia = soContagem ? [] : linhas.slice(de, de + Math.min(pedidas, maxRows));
      pedidos.push({ tabela, range, limit, ordem, pediuContagem, devolvidas: fatia.length });
      return {
        data: soContagem ? null : fatia,
        error: null,
        count: pediuContagem && !opcoes.semContagem ? total : null,
      };
    }

    const q: Record<string, unknown> = {
      select: (_colunas?: string, o?: { count?: string; head?: boolean }) => {
        pediuContagem = o?.count === "exact";
        soContagem = o?.head === true;
        return q;
      },
      insert: (linhas: Linha | Linha[]) => {
        escrita = { op: "insert", payload: Array.isArray(linhas) ? linhas : [linhas] };
        return q;
      },
      update: (mudanca: Linha) => {
        escrita = { op: "update", payload: [mudanca] };
        return q;
      },
      delete: () => {
        escrita = { op: "delete", payload: [] };
        return q;
      },
      eq: (c: string, v: unknown) => filtrar("eq", c, v, (l) => valorDe(l, c) === v),
      neq: (c: string, v: unknown) => filtrar("neq", c, v, (l) => valorDe(l, c) !== v),
      is: (c: string, v: unknown) => filtrar("is", c, v, (l) => (valorDe(l, c) ?? null) === v),
      not: (c: string, op: string, v: unknown) => {
        // FORK MIA (MIA-78): `not … in` com a lista no formato do PostgREST,
        // `(a,b,c)`. Como no Postgres, linha com a coluna nula não passa
        // (`NOT (null IN (...))` é nulo).
        if (op === "in" && typeof v === "string" && /^\(.*\)$/s.test(v)) {
          const fora = new Set(v.slice(1, -1).split(","));
          return filtrar("not-in", c, v, (l) => l[c] != null && !fora.has(String(l[c])));
        }
        // FORK MIA (MIA-136): `not … is true` (o `SEM_DEMONSTRACAO`). Como no
        // Postgres, `NOT (x IS TRUE)` deixa passar o falso E o nulo.
        if (op === "is" && (v === true || v === false)) {
          return filtrar(`not-is-${v}`, c, v, (l) => (l[c] ?? null) !== v);
        }
        if (op !== "is" || v !== null) {
          throw new Error(`dublê: .not("${c}", "${op}", …) só é suportado como "is null", "is true/false" e "in (…)"`);
        }
        // FORK MIA (MIA-373): pelo caminho do jsonb também
        // (`settings->routing->handoff_return_after_minutes`).
        return filtrar("not-is-null", c, null, (l) => (valorDe(l, c) ?? null) !== null);
      },
      in: (c: string, vs: unknown[]) => {
        // Lista VAZIA lança, de propósito: código nenhum deve depender do que o
        // PostgREST faz com `in.()`. Quem pode chegar aqui com lista vazia tem
        // de decidir antes (ver `lib/broadcast/quem-entra-na-lista.ts`).
        if (vs.length === 0) throw new Error(`dublê: .in("${c}", []) com lista vazia em "${tabela}"`);
        const conjunto = new Set(vs);
        return filtrar("in", c, vs, (l) => conjunto.has(valorDe(l, c)));
      },
      // O elemento pode vir entre aspas, como o literal de array do Postgres lê
      // (`{"a,b","c"}`): sem isto, o dublê acharia menos do que o banco acha.
      overlaps: (c: string, vs: unknown[]) => {
        const valores = vs.map((v) =>
          typeof v === "string" && /^".*"$/s.test(v) ? v.slice(1, -1).replace(/\\(.)/g, "$1") : v,
        );
        return filtrar(
          "overlaps",
          c,
          vs,
          (l) => Array.isArray(l[c]) && (l[c] as unknown[]).some((x) => valores.includes(x)),
        );
      },
      // FORK MIA (MIA-369): o `or` do PostgREST, só com termos `coluna.eq.valor`,
      // `coluna.like|ilike.padrão` (`*` é o curinga) e `coluna.not.is.null`. Termo de outra forma
      // LANÇA: engolir o termo devolveria a linha que ele existia para excluir.
      or: (expressao: string) => {
        const termos = expressao.split(",").map((t) => {
          // FORK MIA (MIA-373): `coluna.not.is.null`, o "tem dono" do cron de devolução.
          const naoNulo = /^([^.]+)\.not\.is\.null$/s.exec(t.trim());
          if (naoNulo) return (l: Linha) => (valorDe(l, naoNulo[1]!) ?? null) !== null;
          const m = /^([^.]+)\.(eq|like|ilike)\.(.*)$/s.exec(t.trim());
          if (!m) throw new Error(`dublê: termo de .or() não suportado em "${tabela}": ${t}`);
          const [, coluna, op, valor] = m as unknown as [string, string, string, string];
          if (op === "eq") return (l: Linha) => valorDe(l, coluna) === valor;
          const escapado = valor.split("*").map((p) => p.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*");
          const padrao = new RegExp(`^${escapado}$`, op === "ilike" ? "is" : "s");
          return (l: Linha) => {
            const atual = valorDe(l, coluna);
            return typeof atual === "string" && padrao.test(atual);
          };
        });
        return filtrar("or", "", expressao, (l) => termos.some((f) => f(l)));
      },
      gte: (c: string, v: unknown) => filtrar("gte", c, v, (l) => valorDe(l, c) != null && comparar(valorDe(l, c), v) >= 0),
      gt: (c: string, v: unknown) => filtrar("gt", c, v, (l) => valorDe(l, c) != null && comparar(valorDe(l, c), v) > 0),
      lt: (c: string, v: unknown) => filtrar("lt", c, v, (l) => valorDe(l, c) != null && comparar(valorDe(l, c), v) < 0),
      lte: (c: string, v: unknown) => filtrar("lte", c, v, (l) => valorDe(l, c) != null && comparar(valorDe(l, c), v) <= 0),
      order: (coluna: string, o?: { ascending?: boolean }) => (
        ordem.push({ coluna, ascendente: o?.ascending !== false }), q
      ),
      range: (de: number, ate: number) => ((range = [de, ate]), q),
      limit: (n: number) => ((limit = n), q),
      maybeSingle: async () => {
        const r = executar();
        return { data: r.data?.[0] ?? null, error: r.error };
      },
      single: async () => {
        const r = executar();
        return { data: r.data?.[0] ?? null, error: r.error };
      },
      then: (resolver: (r: unknown) => unknown, rejeitar?: (e: unknown) => unknown) =>
        Promise.resolve()
          .then(() => executar())
          .then(resolver, rejeitar),
    };

    return new Proxy(q, {
      get(alvo, nome) {
        if (typeof nome === "symbol" || nome in alvo) return alvo[nome as string];
        throw new Error(`dublê: método .${String(nome)}() não suportado em "${tabela}"`);
      },
    }) as unknown as Cadeia;
  }

  return {
    cliente: {
      from: (tabela: string) => consulta(tabela),
      rpc: async (nome: string, args: Record<string, unknown> = {}) => {
        // FORK MIA (.97): o vocabulário real de `contacts.tags`, a mesma conta da
        // função do banco, para quem usa a lista do disparo não ter de dublá-la.
        if (!opcoes.rpc && nome === "fn_contact_tags") {
          const contagem = new Map<string, number>();
          for (const c of tabelas.contacts ?? []) {
            if (c.organization_id !== args.p_org || c.is_anonymized || c.is_merged_into) continue;
            for (const tag of (c.tags as string[] | null) ?? []) contagem.set(tag, (contagem.get(tag) ?? 0) + 1);
          }
          return { data: [...contagem].map(([tag, quantos]) => ({ tag, quantos })), error: null };
        }
        if (!opcoes.rpc) throw new Error(`dublê: rpc("${nome}") sem opcoes.rpc`);
        memoria.clear();
        return opcoes.rpc(nome, args, tabelas, escritas);
      },
    },
    pedidos,
    pedidosEm: (tabela: string) => pedidos.filter((p) => p.tabela === tabela).length,
    escritas,
    get tabelas() {
      return tabelas;
    },
  };
}

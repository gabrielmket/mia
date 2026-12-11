import { lerTodasAsPaginas } from "@/lib/leitura/todas-as-paginas";
import type { createAdminClient } from "@/lib/supabase/admin";

/**
 * FORK MIA (MIA-385) — quantos PARES (organização, usuário) vão numa consulta.
 * Os dois `.in()` vão na URL: 50 pares são no máximo 100 ids, o mesmo tamanho
 * do lote de `lib/supabase/em-lotes.ts`.
 */
const PARES_POR_LOTE = 50;

/**
 * Um lote de 50 pares cruza no máximo 50 empresas com 50 pessoas: 2.500
 * vínculos, três páginas. Cinco é folga, e passar dela é leitura cortada.
 */
const PAGINAS_POR_LOTE = 5;

type Vinculo = { organization_id: string; user_id: string; revoked_at: string | null };

/**
 * QUEM SAIU DA EMPRESA PARA DE TER A AGENDA LIDA.
 *
 * `calendar_connections` guarda a agenda PESSOAL de uma pessoa, autorizada por ela via
 * OAuth. Quando o vínculo dela com a organização é revogado, a autorização do Google
 * continua válida — o token não sabe nada de RH. Sem este filtro, os dois crons seguem
 * lendo a agenda pessoal de um ex-funcionário para dentro da empresa da qual ele saiu,
 * indefinidamente.
 *
 * Medido antes de existir: `app/api/v1/team/` não mencionava `calendar_connections`
 * nenhuma vez, contra `revoked_at` aparecendo em 35 arquivos do produto. A revogação
 * parava tudo, menos isto.
 *
 * ⚠️ O FILTRO É AQUI, NO CONSUMO, e não só na rota de revogar — de propósito. Revogar é
 * um caminho; sair por outro (SQL direto de suporte, `update` de migração, uma segunda
 * rota amanhã) não passaria por aquele código. Aqui a leitura falha FECHADA: se a pessoa
 * não é membro ativo AGORA, a agenda dela não é lida, tenha ela saído por onde tiver.
 */
export async function apenasDeMembrosAtivos<T extends { organization_id: string; user_id: string }>(
  admin: ReturnType<typeof createAdminClient>,
  linhas: readonly T[],
): Promise<T[]> {
  if (linhas.length === 0) return [];

  // FORK MIA (MIA-385) — LÊ TODOS OS VÍNCULOS, lote a lote e página a página.
  // Antes era uma consulta só, sem `range`, com todas as empresas e todas as
  // pessoas no `.in()`: o PostgREST corta em 1000 linhas sem avisar, e quem
  // caísse depois da linha 1000 sumia da lista de ativos (a agenda dele parava
  // de sincronizar, calada). E com milhares de conexões o `.in()` passava do
  // tamanho de URL que um proxy aceita.
  const pares = new Map<string, { organization_id: string; user_id: string }>();
  for (const l of linhas) {
    pares.set(`${l.organization_id}:${l.user_id}`, { organization_id: l.organization_id, user_id: l.user_id });
  }
  const todos = [...pares.values()];

  const ativos = new Set<string>();
  for (let i = 0; i < todos.length; i += PARES_POR_LOTE) {
    const lote = todos.slice(i, i + PARES_POR_LOTE);
    const orgs = [...new Set(lote.map((l) => l.organization_id))];
    const users = [...new Set(lote.map((l) => l.user_id))];
    const lidos = await lerTodasAsPaginas<Vinculo>(
      (de, ate, pedirContagem) =>
        admin
          .from("user_organizations")
          .select("organization_id, user_id, revoked_at", pedirContagem ? { count: "exact" } : undefined)
          .in("organization_id", orgs)
          .in("user_id", users)
          .order("id", { ascending: true })
          .range(de, ate),
      { paginasMaximas: PAGINAS_POR_LOTE },
    );

    // Falha FECHADA: sem conseguir confirmar quem é membro, não sincroniza ninguém. O
    // contrário — sincronizar tudo quando a checagem falha — transformaria uma queda de
    // rede em vazamento de agenda pessoal. Leitura cortada é checagem que não terminou.
    if (lidos.erro || lidos.truncado) return [];

    for (const v of lidos.linhas) {
      if (v.revoked_at === null) ativos.add(`${v.organization_id}:${v.user_id}`);
    }
  }
  return linhas.filter((l) => ativos.has(`${l.organization_id}:${l.user_id}`));
}

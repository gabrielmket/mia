/**
 * FORK MIA (MIA-652) — o banco e a sessão de mentira dos testes de rota das
 * ESCRITAS do montador de relatórios e dos painéis
 * (`app/api/v1/relatorios/**` e `app/api/v1/paineis/links/**`).
 *
 * A pergunta desses testes é "quem grava o quê": a rota real, o
 * `lib/relatorios/servidor.ts` real e o `lib/paineis/link.ts` real rodam contra
 * o `banco-em-memoria`, com duas empresas fictícias (Academia Alfa e Academia
 * Beta). Só a sessão (`requireRole`), o acompanhamento do suporte e a auditoria
 * são dublês.
 *
 * O que este embrulho soma ao `banco-em-memoria`, sem mexer nele (96 testes o
 * usam):
 *
 *  - `update(p, { count: "exact" })` e `delete({ count: "exact" })` devolvem a
 *    contagem de linhas alcançadas, como o PostgREST. O `servidor.ts` lê "zero
 *    linhas" como "não pode ou não existe".
 *  - `recusar(tabela, op, erro)`: a escrita volta com o erro do banco (o 42501
 *    do gatilho ou da RLS da 9040), sem gravar.
 *  - `rlsSemLinhas(tabela, op)`: a escrita alcança zero linhas, que é o que a
 *    RLS da 9040 faz com quem não é dono do relatório (nem administrador no
 *    compartilhado). O banco de mentira não reimplementa a RLS: o teste diz
 *    quando ela barra, e prova o que a rota faz com isso.
 *  - `tentativas`: toda escrita pedida, inclusive a recusada, com o payload.
 *    É por ela que se prova que o `organization_id` gravado veio da sessão.
 */
import { fail } from "@/lib/api/wrappers";
import { ROLE_RANK, type Role } from "@/lib/auth/types";

import { bancoEmMemoria, type Linha } from "./banco-em-memoria";

export const ALFA = "a1a1a1a1-0000-4000-8000-00000000a1fa";
export const BETA = "be7abe7a-0000-4000-8000-00000000be7a";

/** Pessoas fictícias: Ana administra a Alfa, Bruno atende na Alfa, Gil é gestor na Alfa, Carla é da Beta. */
export const ANA = "a0a0a0a0-1111-4111-8111-000000000a0a";
export const BRUNO = "b0b0b0b0-1111-4111-8111-000000000b0b";
export const GIL = "c0c0c0c0-1111-4111-8111-000000000c0c";
export const CARLA = "d0d0d0d0-1111-4111-8111-000000000d0d";

export const REL_ALFA = "11111111-aaaa-4aaa-8aaa-000000000001";
export const REL_BETA = "11111111-bbbb-4bbb-8bbb-000000000001";
export const PAINEL_ALFA = "22222222-aaaa-4aaa-8aaa-000000000001";
export const PAINEL_BETA = "22222222-bbbb-4bbb-8bbb-000000000001";
export const ITEM_ALFA = "33333333-aaaa-4aaa-8aaa-000000000001";
export const ITEM_BETA = "33333333-bbbb-4bbb-8bbb-000000000001";
export const LINK_ALFA = "44444444-aaaa-4aaa-8aaa-000000000001";
export const LINK_BETA = "44444444-bbbb-4bbb-8bbb-000000000001";
export const FUNIL_ALFA = "55555555-aaaa-4aaa-8aaa-000000000001";
export const FUNIL_BETA = "55555555-bbbb-4bbb-8bbb-000000000001";

/** Uma configuração que o schema aceita: negócios por etapa. */
export const CONFIG_VALIDA = {
  fonte: "negocios",
  medida: "qtd",
  dim1: "etapa",
  dim2: null,
  filtros: {},
  periodo: "30",
  de: null,
  ate: null,
  comparar: false,
  visualizacao: "barras",
} as const;

const ONTEM = new Date(Date.now() - 86_400_000).toISOString();
const DAQUI_A_30_DIAS = new Date(Date.now() + 30 * 86_400_000).toISOString();

function relatorio(id: string, org: string, dono: string, nome: string): Linha {
  return {
    id,
    organization_id: org,
    nome,
    ...CONFIG_VALIDA,
    compartilhado: false,
    pronto_de: null,
    copiado_de: null,
    created_by: dono,
    criado_via: "tela",
    updated_at: ONTEM,
    created_at: ONTEM,
  };
}

function painel(id: string, org: string, dono: string, nome: string): Linha {
  return {
    id,
    organization_id: org,
    nome,
    periodo: "30",
    compartilhado: false,
    created_by: dono,
    criado_via: "tela",
    updated_at: ONTEM,
  };
}

function item(id: string, org: string, painelId: string, relatorioId: string): Linha {
  return {
    id,
    organization_id: org,
    painel_id: painelId,
    relatorio_id: relatorioId,
    pronto: null,
    tamanho: "M",
    periodo_proprio: false,
    posicao: 1,
  };
}

function link(id: string, org: string, dono: string, painelId: string): Linha {
  return {
    id,
    organization_id: org,
    para_quem: "Dono da academia",
    paineis: [],
    periodo: "30",
    mostrar_valores: false,
    pipeline_id: null,
    painel_id: painelId,
    token_hash: "0".repeat(64),
    expires_at: DAQUI_A_30_DIAS,
    revoked_at: null,
    revoked_by: null,
    last_used_at: null,
    acessos: 0,
    created_by: dono,
    created_via: "tela",
    created_at: ONTEM,
  };
}

function funil(id: string, org: string, nome: string): Linha {
  return { id, organization_id: org, name: nome, is_default: true, is_archived: false, position: 0, vocabulary: null };
}

/** As duas empresas, cada uma com um relatório, um painel com um item, um link e um funil. */
export function semente(): Record<string, Linha[]> {
  return {
    mia_relatorios: [
      relatorio(REL_ALFA, ALFA, ANA, "Matrículas por etapa"),
      relatorio(REL_BETA, BETA, CARLA, "Matrículas da Beta"),
    ],
    mia_paineis_usuario: [painel(PAINEL_ALFA, ALFA, ANA, "Painel da Alfa"), painel(PAINEL_BETA, BETA, CARLA, "Painel da Beta")],
    mia_paineis_usuario_itens: [
      item(ITEM_ALFA, ALFA, PAINEL_ALFA, REL_ALFA),
      item(ITEM_BETA, BETA, PAINEL_BETA, REL_BETA),
    ],
    mia_paineis_links: [link(LINK_ALFA, ALFA, ANA, PAINEL_ALFA), link(LINK_BETA, BETA, CARLA, PAINEL_BETA)],
    crm_pipelines: [funil(FUNIL_ALFA, ALFA, "Matrículas"), funil(FUNIL_BETA, BETA, "Matrículas")],
    mia_relatorios_da_empresa: [],
  };
}

export interface Tentativa {
  tabela: string;
  op: "insert" | "update" | "delete";
  payload: Linha | Linha[] | null;
  recusada: boolean;
}

type Erro = { code: string; message: string };

export function bancoDoMontador(tabelas: Record<string, Linha[]> = semente()) {
  const base = bancoEmMemoria(tabelas);
  const recusas = new Map<string, Erro>();
  const semLinhas = new Set<string>();
  const tentativas: Tentativa[] = [];

  const cliente = {
    from(nome: string) {
      // O construtor do banco-em-memoria é um objeto comum que devolve a si
      // mesmo em cada passo: trocar quatro métodos dele não muda os outros.
      const q = base.cliente.from(nome) as Record<string, (...args: never[]) => unknown>;
      const orig = {
        insert: q.insert as (p: Linha | Linha[]) => unknown,
        update: q.update as (p: Linha) => unknown,
        delete: q.delete as () => unknown,
        then: q.then as (ok: (v: { data: Linha[] | null; error: unknown; count: number | null }) => unknown, falha?: (e: unknown) => unknown) => unknown,
        single: q.single as () => Promise<{ data: Linha | null; error: unknown }>,
        maybeSingle: q.maybeSingle as () => Promise<{ data: Linha | null; error: unknown }>,
      };
      let op: "select" | Tentativa["op"] = "select";
      let contar = false;
      let payload: Linha | Linha[] | null = null;

      /** Registra a escrita e diz se o banco a recusa (erro) ou a RLS a esvazia. */
      function desfecho(): { erro?: Erro; vazia?: true } {
        if (op === "select") return {};
        const chave = `${nome}:${op}`;
        const erro = recusas.get(chave);
        const vazia = semLinhas.has(chave);
        tentativas.push({ tabela: nome, op, payload, recusada: Boolean(erro || vazia) });
        if (erro) return { erro };
        if (vazia) return { vazia: true };
        return {};
      }

      Object.assign(q, {
        insert: (p: Linha | Linha[]) => ((op = "insert"), (payload = p), orig.insert(p), q),
        update: (p: Linha, o?: { count?: string }) => (
          (op = "update"), (payload = p), (contar = o?.count === "exact"), orig.update(p), q
        ),
        delete: (o?: { count?: string }) => ((op = "delete"), (contar = o?.count === "exact"), orig.delete(), q),
        then: (ok: (v: unknown) => unknown, falha?: (e: unknown) => unknown) => {
          const d = desfecho();
          if (d.erro) return Promise.resolve(ok({ data: null, error: d.erro, count: null }));
          if (d.vazia) return Promise.resolve(ok({ data: [], error: null, count: contar ? 0 : null }));
          return orig.then(
            (v) => ok(contar ? { ...v, count: v.data?.length ?? 0 } : v),
            falha,
          );
        },
        single: async () => {
          const d = desfecho();
          if (d.erro) return { data: null, error: d.erro };
          if (d.vazia) return { data: null, error: { code: "PGRST116", message: "nenhuma linha" } };
          return orig.single();
        },
        maybeSingle: async () => {
          const d = desfecho();
          if (d.erro) return { data: null, error: d.erro };
          if (d.vazia) return { data: null, error: null };
          return orig.maybeSingle();
        },
      });
      return q;
    },
    rpc: base.cliente.rpc,
  };

  return {
    cliente,
    db: base.db,
    tentativas,
    /** As escritas que de fato mudaram linhas (as do banco-em-memoria). */
    escritas: base.escritas,
    recusar(tabela: string, op: Tentativa["op"], erro: Erro) {
      recusas.set(`${tabela}:${op}`, erro);
    },
    rlsSemLinhas(tabela: string, op: Tentativa["op"]) {
      semLinhas.add(`${tabela}:${op}`);
    },
    linha(tabela: string, id: string): Linha | undefined {
      return (base.db[tabela] ?? []).find((l) => l.id === id);
    },
    /** Toda linha que alguma escrita alcançou ou criou, com a empresa dela. */
    empresasAlcancadas(): string[] {
      const orgs = new Set<string>();
      for (const e of base.escritas) for (const l of e.linhas) orgs.add(String(l.organization_id));
      for (const t of tentativas) {
        for (const p of Array.isArray(t.payload) ? t.payload : t.payload ? [t.payload] : []) {
          if ("organization_id" in p) orgs.add(String(p.organization_id));
        }
      }
      return [...orgs];
    },
  };
}

export type BancoDoMontador = ReturnType<typeof bancoDoMontador>;

export interface Sessao {
  userId: string;
  orgId: string;
  role: Role;
}

/**
 * O `requireRole` de mentira, com a MESMA régua do de verdade
 * (`lib/auth/require-role.ts`): sem sessão, 401 `unauthenticated`; papel abaixo
 * do mínimo, 403 `forbidden_role`; senão, a organização é a da SESSÃO.
 * `pedidos` guarda o mínimo que cada rota pediu.
 */
export function sessaoDeMentira() {
  const estado: { atual: Sessao | null; pedidos: Role[] } = { atual: null, pedidos: [] };
  async function requireRole(min: Role, opts: { requestId?: string } = {}) {
    estado.pedidos.push(min);
    const s = estado.atual;
    if (!s) return { ok: false, response: fail("unauthenticated", "Auth required.", 401, { requestId: opts.requestId }) };
    if (ROLE_RANK[s.role] < ROLE_RANK[min]) {
      return { ok: false, response: fail("forbidden_role", "Seu papel não permite esta ação.", 403, { requestId: opts.requestId }) };
    }
    return {
      ok: true,
      user: { id: s.userId, idioma: "pt-BR" },
      org: { orgId: s.orgId, name: "Academia", role: s.role, org_status: "active" },
    };
  }
  return { estado, requireRole };
}

export type SessaoDeMentira = ReturnType<typeof sessaoDeMentira>;

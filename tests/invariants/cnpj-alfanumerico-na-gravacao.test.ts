import { describe, expect, it } from "vitest";

import { sql } from "./gov-helpers";

/**
 * O CNPJ ALFANUMÉRICO PASSA NA GRAVAÇÃO DA EMPRESA (MIA-710, migration 9184).
 *
 * A Receita emite CNPJ com letras desde julho de 2026, e a coluna do upstream
 * já aceita (`companies_normalized_cnpj_digits` = `^[0-9A-Z]{14}$`, 9056 dele).
 * Faltava a nossa `fn_mia_cnpj_normalizado` (9032), que só guardava dígitos:
 * `fn_mia_gravar_empresa` (9034) recusava o documento legítimo com
 * `cnpj_invalido`. Aqui, no Postgres de verdade, numa transação desfeita:
 *
 *   1. a função com CNPJ só de dígitos, alfanumérico, com pontuação e com texto
 *      em volta (o mesmo par de casos de lib/empresas/formato.test.ts);
 *   2. ela só NORMALIZA: o dígito verificador errado passa (quem confere é a
 *      aplicação, `normalizeCnpj`), e ela continua imutável, sem definer, fora
 *      do alcance de `anon`;
 *   3. a gravação guarda o alfanumérico em MAIÚSCULA, mascara em `cnpj` e
 *      recusa o repetido digitado de outro jeito (caixa, máscara).
 *
 * Sem PII: CNPJ fictício (o exemplo da Nota Técnica e o dos testes de
 * `normalizeCnpj`), nomes sintéticos.
 */

const ORG = "91849184-0000-4000-8000-000000000001";

/** Entrada → o que a função devolve (`<nulo>` para nulo). */
const CASOS: Array<[string | null, string]> = [
  ["11222333000181", "11222333000181"], // só dígitos
  ["12ABC34501DE35", "12ABC34501DE35"], // alfanumérico
  ["12abc34501de35", "12ABC34501DE35"], // a letra sobe para MAIÚSCULA
  ["11.222.333/0001-81", "11222333000181"], // com pontuação
  ["12.abc.345/01de-35", "12ABC34501DE35"],
  [" 12.ABC.345/01DE-35 ", "12ABC34501DE35"],
  ["CNPJ: 11.222.333/0001-81", "<nulo>"], // texto em volta: as letras ficam e passam de 14
  ["11.222.333/0001-81 (matriz)", "<nulo>"],
  ["123", "<nulo>"],
  ["12ABC34501DE355", "<nulo>"],
  ["", "<nulo>"],
  [null, "<nulo>"],
];

const literal = (v: string | null) => (v === null ? "null" : `'${v.replace(/'/g, "''")}'`);
const linhas = (saida: string) => saida.split("\n").filter(Boolean);

describe("fn_mia_cnpj_normalizado (9184)", () => {
  it.each(CASOS)("%j → %j", (entrada, esperado) => {
    const saida = sql(`select coalesce(public.fn_mia_cnpj_normalizado(${literal(entrada)}), '<nulo>');`);
    expect(linhas(saida).at(-1)).toBe(esperado);
  });

  it("só normaliza: o dígito verificador errado passa (quem confere é normalizeCnpj)", () => {
    const saida = sql(`
      select public.fn_mia_cnpj_normalizado('12ABC34501DE36');
      select public.fn_mia_cnpj_normalizado('11.222.333/0001-00');
    `);
    expect(linhas(saida)).toEqual(["12ABC34501DE36", "11222333000100"]);
  });

  it("continua imutável, sem definer, e fora do alcance de anon", () => {
    const saida = sql(`
      select p.provolatile::text || '|' || p.prosecdef::text || '|' || p.proparallel::text
           || '|' || has_function_privilege('anon', p.oid, 'execute')::text
           || '|' || has_function_privilege('authenticated', p.oid, 'execute')::text
        from pg_proc p
       where p.oid = 'public.fn_mia_cnpj_normalizado(text)'::regprocedure;
    `);
    expect(linhas(saida).at(-1)).toBe("i|false|s|false|true");
  });

  it("fn_mia_cnpj_formatado mascara o alfanumérico pela mesma régua", () => {
    const saida = sql(`
      select public.fn_mia_cnpj_formatado('12abc34501de35');
      select public.fn_mia_cnpj_formatado('11222333000181');
      select coalesce(public.fn_mia_cnpj_formatado('CNPJ: 11.222.333/0001-81'), '<nulo>');
    `);
    expect(linhas(saida)).toEqual(["12.ABC.345/01DE-35", "11.222.333/0001-81", "<nulo>"]);
  });
});

describe("fn_mia_gravar_empresa com o CNPJ alfanumérico (9034 + 9184)", () => {
  /**
   * Tudo numa transação desfeita, como o servidor (`auth.uid()` nulo). Cada
   * tentativa devolve `R:<rótulo>:passou` ou `R:<rótulo>:<sqlstate>|<mensagem>`
   * (o padrão de `tentar` em empresa-unica.test.ts: o aviso do psql vai para o
   * stderr, que o harness não lê).
   */
  function ensaio(): Record<string, string> {
    const tentativa = (rotulo: string, dados: Record<string, unknown>) => `
      do $t$
      declare e text; m text;
      begin
        begin
          perform public.fn_mia_gravar_empresa('${ORG}', null, '${JSON.stringify(dados)}'::jsonb);
          perform set_config('inv.r', 'passou', true);
        exception when others then
          get stacked diagnostics e = returned_sqlstate, m = message_text;
          perform set_config('inv.r', e || '|' || m, true);
        end;
      end $t$;
      select 'R:${rotulo}:' || current_setting('inv.r');`;
    const saida = sql(`
      begin;
      insert into public.organizations (id, slug, legal_name, display_name)
        values ('${ORG}', 'mia-9184', 'MIA 9184', 'MIA 9184') on conflict (id) do nothing;
      ${tentativa("alfanumerico", { nome: "Empresa Ficticia 9184", cnpj: "12.abc.345/01de-35" })}
      select 'G:' || normalized_cnpj || '|' || cnpj from public.companies
       where organization_id = '${ORG}' and trade_name = 'Empresa Ficticia 9184';
      ${tentativa("repetido_outra_caixa", { nome: "Outra 9184", cnpj: "12ABC34501DE35" })}
      ${tentativa("repetido_outra_mascara", { nome: "Outra 9184", cnpj: "12.ABC.345/01DE-35" })}
      ${tentativa("numerico", { nome: "Numerica 9184", cnpj: "11.222.333/0001-81" })}
      ${tentativa("texto_em_volta", { nome: "Texto 9184", cnpj: "CNPJ: 11.222.333/0001-81" })}
      ${tentativa("dv_errado", { nome: "DV 9184", cnpj: "12ABC34501DE36" })}
      rollback;
    `);
    const r: Record<string, string> = {};
    for (const l of saida.split("\n")) {
      const m = /^R:([a-z_]+):(.*)$/.exec(l);
      if (m) r[m[1]!] = m[2]!;
      if (l.startsWith("G:")) r.gravada = l.slice(2);
    }
    return r;
  }

  it("grava em MAIÚSCULA sem máscara, mascara em cnpj e recusa o repetido digitado de outro jeito", () => {
    const r = ensaio();
    expect(r.alfanumerico, "o alfanumérico era recusado com cnpj_invalido").toBe("passou");
    expect(r.gravada).toBe("12ABC34501DE35|12.ABC.345/01DE-35");
    expect(r.repetido_outra_caixa).toMatch(/^23505\|cnpj_ja_cadastrado/);
    expect(r.repetido_outra_mascara).toMatch(/^23505\|cnpj_ja_cadastrado/);
    expect(r.numerico).toBe("passou");
    expect(r.texto_em_volta, "texto em volta não vira número por acidente").toMatch(/^22023\|cnpj_invalido/);
    expect(r.dv_errado, "o banco não confere o DV: recusar linha que já existe quebraria a escrita").toBe("passou");
  });
});

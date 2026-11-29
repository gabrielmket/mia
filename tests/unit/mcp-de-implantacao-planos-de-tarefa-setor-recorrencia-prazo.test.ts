/**
 * FORK MIA (MIA-408) — `plataforma_garantir_planos_de_tarefa` grava o PRAZO
 * contado de um campo de data do negócio (`prazo`, 9404, #4717), que a tela
 * Tarefas › Planos já gravava e o MCP ainda não.
 *
 * O setor da tarefa (#4883) e a tarefa que se repete (#4595) NÃO entram: o
 * passo do plano não tem nenhum dos dois (`passoSchema`, `lib/tarefas/plano.ts`).
 * O setor é deduzido na leitura (`setorDaTarefa`) e a recorrência é da tarefa
 * avulsa. O último bloco prova isso, para que o dia em que o upstream puser
 * qualquer um dos dois no passo reprove aqui e a ferramenta seja revista.
 *
 * O que se mede é o BANCO: o passo gravado na forma que o motor lê, a
 * reexecução que não escreve, o campo omitido que mantém o que está e a recusa
 * que ensina. A empresa do token (ORG) faz o papel da Academia Alfa; OUTRA_ORG,
 * o da Academia Beta, dona de um campo de data que a Alfa não tem.
 *
 * Nenhum dado daqui é de cliente real.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { lePlanosDoSettings } from "@/lib/tarefas/plano";
import {
  cenarioDaImplantacao,
  clienteMcp,
  ORG,
  OUTRA_ORG,
  TODAS_AS_OPERACOES,
} from "@/tests/helpers/implantacao-em-memoria";
import type { Linha } from "@/tests/helpers/banco-em-memoria";

const estado = vi.hoisted(() => ({ cliente: null as unknown }));

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => estado.cliente }));
vi.mock("@/lib/audit", () => ({
  audit: vi.fn(async () => undefined),
  auditForOrganizations: vi.fn(async () => undefined),
  isServiceRoleConfigured: () => true,
  hashEmail: (e: string) => e,
}));

const { criarServidorDePlataforma } = await import("@/lib/mcp-plataforma/servidor");
const { FERRAMENTAS } = await import("@/lib/mcp-plataforma/ferramentas");
const { audit } = await import("@/lib/audit");

const FUNIL_DA_ALFA = "0d000000-0000-4000-8000-0000000000a1";
const FUNIL_DA_BETA = "0d000000-0000-4000-8000-0000000000b1";

async function preparar() {
  const cenario = cenarioDaImplantacao();
  estado.cliente = cenario.cliente;
  const tabela = (nome: string) => cenario.banco.tabela(nome) as Linha[];
  // Academia Alfa: um campo de data do NEGÓCIO e um de data do CONTATO.
  tabela("organizations")[0]!.name = "Academia Alfa";
  tabela("crm_pipelines").push({
    id: FUNIL_DA_ALFA,
    organization_id: ORG,
    name: "Matrículas",
    settings: {
      fields: [
        { key: "data_da_matricula", label: "Data da matrícula", type: "date" },
        { key: "aniversario", label: "Aniversário", type: "date", escopo: "contato" },
        { key: "plano_escolhido", label: "Plano escolhido", type: "text" },
      ],
    },
  });
  // Academia Beta: outra empresa, com um campo de data que a Alfa não tem.
  tabela("crm_pipelines").push({
    id: FUNIL_DA_BETA,
    organization_id: OUTRA_ORG,
    name: "Avaliações",
    settings: { fields: [{ key: "data_da_avaliacao", label: "Data da avaliação", type: "date" }] },
  });
  const mcp = await clienteMcp(criarServidorDePlataforma as never, TODAS_AS_OPERACOES);
  return { ...cenario, mcp, tabela };
}
type Cenario = Awaited<ReturnType<typeof preparar>>;

async function ok(c: Cenario, args: Record<string, unknown>, nome = "plataforma_garantir_planos_de_tarefa") {
  const r = await c.mcp.chamar(nome, { organization_id: ORG, ...args });
  expect(r.erro, `${nome}: ${r.texto}`).toBe(false);
  return r;
}

async function recusa(c: Cenario, args: Record<string, unknown>) {
  const r = await c.mcp.chamar("plataforma_garantir_planos_de_tarefa", { organization_id: ORG, ...args });
  expect(r.erro, `deveria recusar: ${r.texto}`).toBe(true);
  return r.texto;
}

const planosGravados = (c: Cenario) =>
  ((c.tabela("organizations").find((o) => o.id === ORG)!.settings ?? {}) as { task_plans?: Linha[] }).task_plans ?? [];

const MATRICULA = {
  nome: "Nova matrícula",
  passos: [
    { titulo: "Separar o kit de boas-vindas", prazo: { modo: "campo_de_data", campo: "data_da_matricula", dias: -3 } },
    { titulo: "Ligar uma semana depois", prazo: { modo: "campo_de_data", campo: "data_da_matricula", dias: 7 }, prioridade: "high" },
    { titulo: "Conferir o pagamento", vence_em_dias: 1 },
  ],
};

beforeEach(() => {
  vi.mocked(audit).mockClear();
});

describe("plataforma_garantir_planos_de_tarefa · prazo contado de um campo de data do negócio (#4717)", () => {
  it("grava o passo na forma que a tela grava e o motor lê; repetir não escreve; a leitura devolve", async () => {
    const c = await preparar();
    const r = await ok(c, { planos: [MATRICULA] });
    expect(r.dados.planos).toEqual([{ id: "plano-nova-matricula", nome: "Nova matrícula", passos: 3, desfecho: "criou" }]);

    const gravado = planosGravados(c);
    expect(gravado[0]!.passos).toEqual([
      // Modo de campo: sem `vence_em_dias`, porque não há número que o signifique.
      { ordem: 1, titulo: "Separar o kit de boas-vindas", descricao: null, prazo: { modo: "campo_de_data", campo: "data_da_matricula", dias: -3 }, prioridade: "medium", atribuir_a: "dono_do_lead" },
      { ordem: 2, titulo: "Ligar uma semana depois", descricao: null, prazo: { modo: "campo_de_data", campo: "data_da_matricula", dias: 7 }, prioridade: "high", atribuir_a: "dono_do_lead" },
      { ordem: 3, titulo: "Conferir o pagamento", descricao: null, prazo: { modo: "dias_a_partir_de_hoje", dias: 1 }, vence_em_dias: 1, prioridade: "medium", atribuir_a: "dono_do_lead" },
    ]);
    // O motor (a mesma leitura de `apply_task_plan`) enxerga o plano inteiro.
    const lidoPeloMotor = lePlanosDoSettings(c.tabela("organizations").find((o) => o.id === ORG)!.settings);
    expect(lidoPeloMotor).toHaveLength(1);
    expect(lidoPeloMotor[0]!.passos[0]!.prazo).toEqual({ modo: "campo_de_data", campo: "data_da_matricula", dias: -3 });

    const antes = c.banco.escritas.length;
    const de_novo = await ok(c, { planos: [MATRICULA] });
    expect((de_novo.dados.planos as Linha[])[0]!.desfecho).toBe("ja_estava");
    expect(c.banco.escritas.length, "a reexecução escreveu no banco").toBe(antes);

    const lido = await ok(c, { secoes: ["planos_de_tarefa"] }, "plataforma_ver_configuracao");
    const passos = (lido.dados.planos_de_tarefa as Array<{ passos: Linha[] }>)[0]!.passos;
    expect(passos[0]).toMatchObject({ prazo: { modo: "campo_de_data", campo: "data_da_matricula", dias: -3 } });
    expect(passos[0]!.vence_em_dias).toBeUndefined();
    expect(passos[2]).toMatchObject({ prazo: { modo: "dias_a_partir_de_hoje", dias: 1 }, vence_em_dias: 1 });
  });

  it("⭐ o que a leitura devolve, mandado de volta, não muda nada (vence_em_dias e prazo juntos, quando dizem o mesmo)", async () => {
    const c = await preparar();
    await ok(c, { planos: [MATRICULA] });
    const lido = await ok(c, { secoes: ["planos_de_tarefa"] }, "plataforma_ver_configuracao");
    const plano = (lido.dados.planos_de_tarefa as Array<{ id: string; nome: string; passos: Linha[] }>)[0]!;
    const antes = c.banco.escritas.length;
    const r = await ok(c, {
      planos: [
        {
          id: plano.id,
          nome: plano.nome,
          passos: plano.passos.map((p) => ({
            titulo: p.titulo,
            prazo: p.prazo,
            ...(p.vence_em_dias !== undefined ? { vence_em_dias: p.vence_em_dias } : {}),
            prioridade: p.prioridade,
            responsavel: p.responsavel,
          })),
        },
      ],
    });
    expect((r.dados.planos as Linha[])[0]!.desfecho).toBe("ja_estava");
    expect(c.banco.escritas.length).toBe(antes);
  });

  it("⭐ o campo de data da Academia Beta é recusado na Academia Alfa, e a recusa lista os campos da Alfa", async () => {
    const c = await preparar();
    const texto = await recusa(c, {
      planos: [{ nome: "Avaliação física", passos: [{ titulo: "Preparar a ficha", prazo: { modo: "campo_de_data", campo: "data_da_avaliacao", dias: -1 } }] }],
    });
    expect(texto).toContain("planos[0].passos[0].prazo.campo: «data_da_avaliacao» não é um campo de DATA do NEGÓCIO em nenhum funil desta empresa");
    expect(texto).toContain("«data_da_matricula» (Data da matrícula, funil Matrículas)");
    // Nada da outra empresa aparece na recusa.
    expect(texto).not.toContain("Avaliações");
    expect(c.banco.escritas).toEqual([]);
  });

  it("recusas que ensinam: campo do contato, campo que não é data, sem a chave, negativo contado da aplicação, e os dois prazos discordando", async () => {
    const c = await preparar();
    const passo = (p: Record<string, unknown>) => ({ planos: [{ nome: "X", passos: [{ titulo: "Y", ...p }] }] });

    expect(await recusa(c, passo({ prazo: { modo: "campo_de_data", campo: "aniversario", dias: 0 } }))).toContain("«aniversario» não é um campo de DATA do NEGÓCIO");
    expect(await recusa(c, passo({ prazo: { modo: "campo_de_data", campo: "plano_escolhido", dias: 0 } }))).toContain("«plano_escolhido» não é um campo de DATA do NEGÓCIO");
    expect(await recusa(c, passo({ prazo: { modo: "campo_de_data", dias: 2 } }))).toContain("no modo `campo_de_data` o passo precisa da chave do campo");
    expect(await recusa(c, passo({ prazo: { modo: "dias_a_partir_de_hoje", dias: -2 } }))).toContain("Dias negativos só valem contados de um campo de data do negócio");
    expect(
      await recusa(c, passo({ vence_em_dias: 2, prazo: { modo: "campo_de_data", campo: "data_da_matricula", dias: 2 } })),
    ).toContain("Mande um só");
    expect(await recusa(c, passo({}))).toContain("o passo não tem prazo");
    expect(c.banco.escritas).toEqual([]);
  });

  it("empresa sem campo de data em funil nenhum: a recusa diz como criar um", async () => {
    const c = await preparar();
    c.tabela("crm_pipelines").splice(0, c.tabela("crm_pipelines").length, ...c.tabela("crm_pipelines").filter((f) => f.organization_id !== ORG));
    const texto = await recusa(c, {
      planos: [{ nome: "X", passos: [{ titulo: "Y", prazo: { modo: "campo_de_data", campo: "data_da_matricula", dias: 0 } }] }],
    });
    expect(texto).toContain("Esta empresa não tem campo de data do negócio em nenhum funil");
    expect(texto).toContain("plataforma_garantir_funil");
  });
});

describe("plataforma_garantir_planos_de_tarefa · o campo omitido mantém o que está", () => {
  it("passo sem `vence_em_dias` e sem `prazo` fica com o prazo do passo da mesma posição (inclusive o feito na tela)", async () => {
    const c = await preparar();
    await ok(c, { planos: [MATRICULA] });

    const antes = c.banco.escritas.length;
    const igual = await ok(c, {
      planos: [{ nome: "Nova matrícula", passos: MATRICULA.passos.map(({ titulo, prioridade }) => ({ titulo, ...(prioridade ? { prioridade } : {}) })) }],
    });
    expect((igual.dados.planos as Linha[])[0]!.desfecho).toBe("ja_estava");
    expect(c.banco.escritas.length).toBe(antes);

    // Troca só o título do primeiro: o prazo de campo fica.
    const r = await ok(c, {
      planos: [{ nome: "Nova matrícula", passos: [{ titulo: "Separar o kit e a camiseta" }, { titulo: "Ligar uma semana depois", prioridade: "high" }, { titulo: "Conferir o pagamento" }] }],
    });
    expect((r.dados.planos as Linha[])[0]!.desfecho).toBe("atualizou");
    const passos = planosGravados(c)[0]!.passos as Linha[];
    expect(passos[0]).toMatchObject({ titulo: "Separar o kit e a camiseta", prazo: { modo: "campo_de_data", campo: "data_da_matricula", dias: -3 } });
    expect(passos[2]).toMatchObject({ prazo: { modo: "dias_a_partir_de_hoje", dias: 1 }, vence_em_dias: 1 });
  });

  it("o plano antigo (só `vence_em_dias`) segue igual: o pedido de sempre não lê funil nenhum e não muda nada", async () => {
    const c = await preparar();
    const ANTIGO = { nome: "Pós-venda", passos: [{ titulo: "Pedir avaliação", vence_em_dias: 7 }] };
    await ok(c, { planos: [ANTIGO] });
    expect(planosGravados(c)[0]!.passos).toEqual([
      { ordem: 1, titulo: "Pedir avaliação", descricao: null, prazo: { modo: "dias_a_partir_de_hoje", dias: 7 }, vence_em_dias: 7, prioridade: "medium", atribuir_a: "dono_do_lead" },
    ]);
    // Trocar o modo para o campo de data é explícito, e a volta também.
    await ok(c, { planos: [{ nome: "Pós-venda", passos: [{ titulo: "Pedir avaliação", prazo: { modo: "campo_de_data", campo: "data_da_matricula", dias: 30 } }] }] });
    expect((planosGravados(c)[0]!.passos as Linha[])[0]).not.toHaveProperty("vence_em_dias");
    await ok(c, { planos: [ANTIGO] });
    expect((planosGravados(c)[0]!.passos as Linha[])[0]).toMatchObject({ prazo: { modo: "dias_a_partir_de_hoje", dias: 7 }, vence_em_dias: 7 });
  });
});

describe("setor (#4883) e recorrência (#4595) não são campos do passo do plano", () => {
  it("a ferramenta recusa `setor` e `recorrencia` no passo, em vez de gravar o que o motor não lê", async () => {
    const c = await preparar();
    const setor = await c.mcp.chamar("plataforma_garantir_planos_de_tarefa", {
      organization_id: ORG,
      planos: [{ nome: "X", passos: [{ titulo: "Y", vence_em_dias: 1, setor: "Recepção" }] }],
    });
    expect(setor.erro).toBe(true);
    const recorrencia = await c.mcp.chamar("plataforma_garantir_planos_de_tarefa", {
      organization_id: ORG,
      planos: [{ nome: "X", passos: [{ titulo: "Y", vence_em_dias: 1, recorrencia: { frequencia: "diaria" } }] }],
    });
    expect(recorrencia.erro).toBe(true);
    expect(c.banco.escritas).toEqual([]);
  });

  it("⭐ o motor descarta o setor e a recorrência de um passo: o dia em que o upstream os aceitar, isto reprova e a ferramenta é revista", () => {
    const [plano] = lePlanosDoSettings({
      task_plans: [
        {
          id: "plano-x",
          nome: "X",
          passos: [{ titulo: "Y", vence_em_dias: 1, setor_id: "0f000000-0000-4000-8000-000000000001", recurrence: { frequency: "daily" } }],
        },
      ],
    });
    expect(Object.keys(plano!.passos[0]!).sort()).toEqual(["atribuir_a", "descricao", "ordem", "prazo", "prioridade", "titulo", "vence_em_dias"]);
  });

  it("a descrição da ferramenta diz por que não há setor nem recorrência no passo", () => {
    const f = FERRAMENTAS.find((x) => x.name === "plataforma_garantir_planos_de_tarefa")!;
    expect(f.description).toContain("O passo não tem setor nem recorrência");
    expect(f.description).toContain("`prazo`");
  });
});

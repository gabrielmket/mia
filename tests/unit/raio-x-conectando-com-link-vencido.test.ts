/**
 * FORK MIA (D11, MIA-746) · O "CONECTANDO" COM O LINK VENCIDO SAI DA LISTA DO CRON.
 *
 * O defeito: a lista dos que andam (`lib/raio-x/ciclo.ts`) era UMA leitura dos
 * 20 com o `updated_at` mais antigo, "conectando", "lendo" e "analisando"
 * juntos. O "conectando" que nunca pareia nunca é gravado (a rodada dele só
 * pergunta ao leitor), então fica sempre na frente. Com 20 abandonados, nenhum
 * raio-X novo lia, analisava ou gerava relatório, sem erro e sem log, e o
 * leitor era perguntado a cada minuto sobre link vencido.
 *
 * O conserto: o "conectando" só entra com o link vivo, até
 * `MARGEM_DO_PAREAMENTO_MS` (15 min) depois de vencer. O filtro é SÓ dele: o
 * "lendo" grava `conexao_expira_em: agora` ao conectar e segue andando. Um link
 * novo ("Gerar outro") traz o abandonado de volta.
 *
 * Banco em memória, leitor dublado, dado fictício.
 */
import { describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  // O código do link novo ("Gerar outro") é derivado de um segredo de servidor.
  process.env.INTERNAL_SECRET = "segredo-do-teste-do-raio-x";
});

import type { EstadoDaSessao, LeitorDoRaioX } from "@/lib/channels/raio-x/leitor";
import { gerarOutroLinkDeConexao, type LinhaDoRaioX } from "@/lib/raio-x/banco";
import { rodarOCiclo } from "@/lib/raio-x/ciclo";
import { corteDoConectando, MARGEM_DO_PAREAMENTO_MS } from "@/lib/raio-x/prazos";
import { bancoEmMemoria, type Linha } from "@/tests/helpers/banco-em-memoria";

const T0 = Date.parse("2026-12-09T15:00:00Z");
const MIN = 60_000;
const HORA = 60 * MIN;
const DIA = 24 * HORA;
const WHATSAPP = "5531900000002";

function id(n: number): string {
  return `d1100000-0000-4000-8000-${String(n).padStart(12, "0")}`;
}

function raioX(n: number, extra: Partial<Linha> = {}): Linha {
  return {
    id: id(n),
    fonte: "conexao",
    empresa: "Academia Alfa",
    segmento: "academia",
    whatsapp: WHATSAPP,
    responsavel_nome: "Responsável Exemplo",
    responsavel_contato: null,
    quem_atende: "humano",
    periodo_dias: 90,
    tipo: "unico",
    abre: "08:00:00",
    fecha: "18:00:00",
    sabado_ate: "13:00:00",
    organization_id: null,
    teto_centavos: 4000,
    situacao: "conectando",
    conexao_versao: 1,
    conexao_expira_em: new Date(T0 + DIA).toISOString(),
    sessao: `raiox_d11_${n}`,
    conectado_em: null,
    numero_conectado: null,
    ciclo: 1,
    periodo_inicio: null,
    periodo_fim: null,
    competencia: null,
    leitura: {},
    leitura_concluida_em: null,
    analise: {},
    trava_ate: null,
    ultimo_relatorio_em: null,
    desconectar_em: null,
    desconectado_em: null,
    apagar_conversas_em: null,
    conversas_apagadas_em: null,
    encerrado_em: null,
    criado_por: null,
    criado_via: "tela",
    created_at: new Date(T0 - 3 * DIA).toISOString(),
    updated_at: new Date(T0 - 2 * DIA).toISOString(),
    ...extra,
  };
}

/** O leitor dublado: diz "conectado" com o número cadastrado e anota quem perguntou. */
function leitorDuble() {
  const perguntas: string[] = [];
  const conversas: string[] = [];
  const leitor: LeitorDoRaioX = {
    async estado(sessao): Promise<EstadoDaSessao> {
      perguntas.push(sessao);
      return { estado: "conectado", numero: WHATSAPP };
    },
    async preparar() {
      throw new Error("o cron não prepara sessão");
    },
    async pedirCodigo() {
      throw new Error("o cron não pede código");
    },
    async qr() {
      return null;
    },
    async paginaDeConversas(sessao) {
      conversas.push(sessao);
      return { conversas: [], lidas: 0 };
    },
    async paginaDeMensagens() {
      return { mensagens: [], lidas: 0 };
    },
    async baixarAudio() {
      return null;
    },
    async desconectar() {
      throw new Error("o cron não desconecta o abandonado");
    },
  };
  return { leitor, perguntas, conversas };
}

function rodada(banco: ReturnType<typeof bancoEmMemoria>, leitor: LeitorDoRaioX, agora: number) {
  return rodarOCiclo({
    admin: banco.cliente as never,
    leitor,
    prazo: agora + 10 * MIN,
    agora: () => agora,
    modelo: null,
    chamar: null,
    transcritor: null,
  });
}

const linha = (banco: ReturnType<typeof bancoEmMemoria>, n: number) => banco.db.mia_raio_x!.find((r) => r.id === id(n))!;

describe("prazos: a margem do pareamento", () => {
  it("é de 15 minutos, e o corte é agora menos a margem", () => {
    expect(MARGEM_DO_PAREAMENTO_MS).toBe(15 * MIN);
    expect(corteDoConectando(new Date(T0))).toBe(new Date(T0 - 15 * MIN).toISOString());
  });
});

describe("o ciclo: o \"conectando\" com o link vencido sai da lista", () => {
  it("link vencido há 1 h: o leitor não é perguntado, nenhum efeito, nenhuma rodada", async () => {
    const banco = bancoEmMemoria({ mia_raio_x: [raioX(1, { conexao_expira_em: new Date(T0 - HORA).toISOString() })] });
    const { leitor, perguntas } = leitorDuble();

    const resumo = await rodada(banco, leitor, T0);

    expect(perguntas).toEqual([]);
    expect(resumo.efeitos).toEqual([]);
    expect(resumo.rodadas).toBe(0);
    expect(linha(banco, 1).situacao).toBe("conectando");
  });

  it("a prova do defeito: 25 abandonados mais antigos não seguram o que tem o link vivo", async () => {
    const abandonados = Array.from({ length: 25 }, (_, i) =>
      raioX(100 + i, {
        conexao_expira_em: new Date(T0 - 10 * DIA + i * MIN).toISOString(),
        updated_at: new Date(T0 - 12 * DIA + i * MIN).toISOString(),
      }),
    );
    const vivo = raioX(1, { updated_at: new Date(T0 - HORA).toISOString() });
    const banco = bancoEmMemoria({ mia_raio_x: [...abandonados, vivo] });
    const { leitor, perguntas } = leitorDuble();

    const resumo = await rodada(banco, leitor, T0);

    expect(resumo.efeitos).toEqual([{ acao: "raio_x.conectado", raioXId: id(1) }]);
    expect(linha(banco, 1).situacao).toBe("lendo");
    // Nenhum abandonado foi perguntado, e nenhum mudou de situação.
    expect(perguntas).toEqual([vivo.sessao]);
    expect(abandonados.every((_, i) => linha(banco, 100 + i).situacao === "conectando")).toBe(true);
  });

  it("link vencido há 5 min e o aparelho pareado: conecta (a margem)", async () => {
    const banco = bancoEmMemoria({ mia_raio_x: [raioX(1, { conexao_expira_em: new Date(T0 - 5 * MIN).toISOString() })] });
    const { leitor, perguntas } = leitorDuble();

    const resumo = await rodada(banco, leitor, T0);

    expect(perguntas).toHaveLength(1);
    expect(resumo.efeitos).toEqual([{ acao: "raio_x.conectado", raioXId: id(1) }]);
    expect(linha(banco, 1).situacao).toBe("lendo");
  });

  it("link vencido há 16 min e o aparelho pareado: não pergunta e não conecta", async () => {
    const banco = bancoEmMemoria({ mia_raio_x: [raioX(1, { conexao_expira_em: new Date(T0 - 16 * MIN).toISOString() })] });
    const { leitor, perguntas } = leitorDuble();

    const resumo = await rodada(banco, leitor, T0);

    expect(perguntas).toEqual([]);
    expect(resumo.efeitos).toEqual([]);
    expect(linha(banco, 1).situacao).toBe("conectando");
  });

  it("o \"lendo\" com o link no passado continua lendo (o filtro é só do \"conectando\")", async () => {
    const banco = bancoEmMemoria({
      mia_raio_x: [
        raioX(1, {
          situacao: "lendo",
          conectado_em: new Date(T0 - 3 * DIA).toISOString(),
          numero_conectado: WHATSAPP,
          // Ao conectar, o ciclo grava `conexao_expira_em: agora`.
          conexao_expira_em: new Date(T0 - 3 * DIA).toISOString(),
          periodo_inicio: new Date(T0 - 93 * DIA).toISOString(),
        }),
      ],
    });
    const { leitor, perguntas, conversas } = leitorDuble();

    const resumo = await rodada(banco, leitor, T0);

    expect(resumo.rodadas).toBe(1);
    // A rodada de leitura passou pelo leitor (a contagem das conversas).
    expect(conversas.length).toBeGreaterThan(0);
    expect(new Set(conversas)).toEqual(new Set(["raiox_d11_1"]));
    expect(perguntas).toEqual([]);
  });

  it("\"Gerar outro\" num abandonado: na rodada seguinte, o leitor volta a ser perguntado", async () => {
    const banco = bancoEmMemoria({ mia_raio_x: [raioX(1, { conexao_expira_em: new Date(T0 - 2 * DIA).toISOString() })] });
    const { leitor, perguntas } = leitorDuble();

    await rodada(banco, leitor, T0);
    expect(perguntas).toEqual([]);

    const gerado = await gerarOutroLinkDeConexao(banco.cliente as never, linha(banco, 1) as unknown as LinhaDoRaioX, new Date(T0 + MIN));
    expect(gerado.ok).toBe(true);

    const resumo = await rodada(banco, leitor, T0 + 2 * MIN);
    expect(perguntas).toEqual(["raiox_d11_1"]);
    expect(resumo.efeitos).toEqual([{ acao: "raio_x.conectado", raioXId: id(1) }]);
  });

  it("\"conectando\" com `conexao_expira_em` nulo: não pergunta", async () => {
    const banco = bancoEmMemoria({ mia_raio_x: [raioX(1, { conexao_expira_em: null })] });
    const { leitor, perguntas } = leitorDuble();

    const resumo = await rodada(banco, leitor, T0);

    expect(perguntas).toEqual([]);
    expect(resumo.efeitos).toEqual([]);
    expect(resumo.rodadas).toBe(0);
  });
});

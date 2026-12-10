/**
 * FORK MIA (MIA-262, dívida D5 da MIA-137) — A IA DA PLATAFORMA FORA DA
 * RESPOSTA AO CLIENTE: AS TRÊS LIMPEZAS QUE NÃO TINHAM TESTE.
 *
 * Provedor, modelo e chave da IA são da plataforma (`docs/fork/ia-da-plataforma.md`,
 * "As funções que limpam a resposta"). Das nove funções daquela lista, estas três
 * ficaram sem teste:
 *
 *   - `estadoDaChaveAoCliente` (`lib/ai/embeddings/estado-ao-cliente.ts`): a tela
 *     "O que o agente sabe";
 *   - `retratoAoCliente` (`lib/instalacao/retrato-ao-cliente.ts`): o retrato de
 *     `GET /api/v1/system/instalacao` e do `/onboarding/setup-ai`;
 *   - `motivoDeIaAoCliente` (`lib/ai/erro-de-ia-ao-cliente.ts`): o erro nas Propostas.
 *
 * As duas primeiras copiam tudo e tiram pelo nome. Os tipos de entrada
 * (`EstadoDaChave`, `RetratoDaInstalacao`) são do upstream e já ganharam campo nas
 * fusões (`provedor`, `familia_sem_chave`, `pode_trocar_para`, anulados à mão).
 * Por isso a LISTA FECHADA abaixo: `DESTINO_*` é um `Record<keyof Tipo, ...>`,
 * uma linha por campo. Campo novo no tipo sem linha aqui reprova no typecheck;
 * quem acrescenta a linha decide, por escrito, se o cliente vê.
 *
 * Puro, sem banco e sem rede. Dados fictícios.
 */
import { describe, expect, it } from "vitest";

import { LlmBudgetExceededError } from "@/lib/agent-engine/edge/llm/run-model-call";
import { tituloDoTetoDoPlano } from "@/lib/agent-engine/edge/llm/orcamento";
import { motivoDeIaAoCliente } from "@/lib/ai/erro-de-ia-ao-cliente";
import type { EstadoDaChave } from "@/lib/ai/embeddings/estado";
import { estadoDaChaveAoCliente } from "@/lib/ai/embeddings/estado-ao-cliente";
import { traduzir } from "@/lib/i18n/dicionario";
import type { Idioma } from "@/lib/i18n/idiomas";
import type { RetratoDaInstalacao } from "@/lib/instalacao/retrato";
import { retratoAoCliente } from "@/lib/instalacao/retrato-ao-cliente";

type Destino = "passa" | "some";

/**
 * O estado da chave da base, campo a campo, para quem NÃO escolhe a IA.
 * `passa`: sai igual. `some`: sai `null` (ou `[]`, se for lista).
 */
const DESTINO_DO_ESTADO: Record<keyof EstadoDaChave, Destino> = {
  pode_indexar: "passa",
  origem: "some",
  explicacao: "some",
  chave_em_uso: "some",
  avisos: "some",
  provedor: "some",
  familia_sem_chave: "some",
  pode_trocar_para: "some",
  credenciais_embedding: "some",
};

/**
 * As chaves de cima do retrato, para quem NÃO configura a chave de IA.
 * `passa`: sai igual. `some`: o objeto original não sai; `inteligencia` vai no
 * lugar só com o resumo, decidido em `DESTINO_DA_INTELIGENCIA`.
 */
const DESTINO_DO_RETRATO: Record<keyof RetratoDaInstalacao, Destino> = {
  empresa: "passa",
  inteligencia: "some",
  whatsapp: "passa",
  email: "passa",
  funil: "passa",
};

/**
 * Os campos de `inteligencia`. `passa`: sai igual. `some`: a chave não sai.
 * Além destes, sai `pronta` (derivado de `origemDaChave`, sem dizer de onde).
 */
const DESTINO_DA_INTELIGENCIA: Record<keyof RetratoDaInstalacao["inteligencia"], Destino> = {
  provedor: "some",
  rotulo: "some",
  origemDaChave: "some",
  chaveEmVerificacao: "passa",
  chaveDaOrg: "some",
  modeloCurado: "some",
  prontaParaPublicar: "passa",
};

const chavesDe = (o: object) => Object.keys(o).sort();
const camposCom = <T extends string>(destino: Record<T, Destino>, d: Destino) =>
  (Object.keys(destino) as T[]).filter((campo) => destino[campo] === d).sort();

// ─── Estado da chave ─────────────────────────────────────────────────────────

const ROTULO_DA_CREDENCIAL = "Chave de teste da Empresa Exemplo";
const FINAL_DA_CHAVE = "q7z9";
const ID_DA_CREDENCIAL = "0f1e2d3c-4b5a-4968-8776-655443322110";

/** Completo: todo campo preenchido, para que anular algum seja visível. */
function estadoCompleto(): EstadoDaChave {
  return {
    pode_indexar: true,
    origem: "org",
    explicacao: "Usando a chave cadastrada pela empresa.",
    chave_em_uso: `${ROTULO_DA_CREDENCIAL} (…${FINAL_DA_CHAVE})`,
    avisos: ["A chave do outro provedor está sem validação."],
    provedor: "google",
    familia_sem_chave: "openai",
    pode_trocar_para: "google",
    credenciais_embedding: [
      {
        id: ID_DA_CREDENCIAL,
        provider: "google",
        label: ROTULO_DA_CREDENCIAL,
        api_key_last4: FINAL_DA_CHAVE,
        validated_at: "2026-12-01T12:00:00.000Z",
        validation_error: null,
        is_active: true,
      },
    ],
  };
}

describe("estadoDaChaveAoCliente: a tela 'O que o agente sabe'", () => {
  it("o estado de entrada vem com todo campo da lista preenchido", () => {
    const estado = estadoCompleto();
    expect(chavesDe(estado)).toEqual(chavesDe(DESTINO_DO_ESTADO));
    for (const campo of camposCom(DESTINO_DO_ESTADO, "some")) {
      const valor = estado[campo];
      expect(valor, campo).not.toBeNull();
      if (Array.isArray(valor)) expect(valor.length, campo).toBeGreaterThan(0);
    }
  });

  it("quem escolhe a IA recebe o mesmo objeto", () => {
    const estado = estadoCompleto();
    expect(estadoDaChaveAoCliente(estado, true)).toBe(estado);
  });

  it("quem não escolhe a IA: pode_indexar passa igual e os outros 8 saem nulos ou vazios", () => {
    const estado = estadoCompleto();
    const resposta = estadoDaChaveAoCliente(estado, false);
    expect(resposta).toEqual({
      pode_indexar: true,
      origem: null,
      explicacao: null,
      chave_em_uso: null,
      avisos: [],
      provedor: null,
      familia_sem_chave: null,
      pode_trocar_para: null,
      credenciais_embedding: [],
    });
    expect(estadoDaChaveAoCliente({ ...estado, pode_indexar: false }, false).pode_indexar).toBe(false);
  });

  it("a resposta segue a lista fechada: o que é 'some' sai nulo ou vazio, o que é 'passa' sai igual", () => {
    const estado = estadoCompleto();
    const resposta = estadoDaChaveAoCliente(estado, false);
    expect(chavesDe(resposta)).toEqual(chavesDe(DESTINO_DO_ESTADO));
    for (const campo of camposCom(DESTINO_DO_ESTADO, "passa")) {
      expect(resposta[campo], campo).toEqual(estado[campo]);
    }
    for (const campo of camposCom(DESTINO_DO_ESTADO, "some")) {
      const valor = resposta[campo];
      if (Array.isArray(estado[campo])) expect(valor, campo).toEqual([]);
      else expect(valor, campo).toBeNull();
    }
  });

  it("o JSON da resposta não traz o rótulo, o final da chave, o provedor nem o id da credencial", () => {
    const json = JSON.stringify(estadoDaChaveAoCliente(estadoCompleto(), false));
    expect(json).not.toContain(ROTULO_DA_CREDENCIAL);
    expect(json).not.toContain(FINAL_DA_CHAVE);
    expect(json).not.toContain(ID_DA_CREDENCIAL);
    expect(json).not.toContain("google");
    expect(json).not.toContain("openai");
  });
});

// ─── Retrato da instalação ──────────────────────────────────────────────────

const PROVEDOR_DO_RETRATO = "provedor-de-teste";
const ROTULO_DO_PROVEDOR = "Provedor de Teste (curado)";
const MODELO_CURADO = "modelo-curado-de-teste-v9";
const ROTULO_DA_CHAVE_DA_ORG = "Chave principal de teste";
const FINAL_DA_CHAVE_DA_ORG = "k4m8";
const ID_DA_CHAVE_DA_ORG = "a1b2c3d4-e5f6-4789-8abc-def012345678";

function retratoCompleto(
  origemDaChave: RetratoDaInstalacao["inteligencia"]["origemDaChave"] = "org",
): RetratoDaInstalacao {
  return {
    empresa: { nome: "Empresa Exemplo", aindaSemNomeProprio: false },
    inteligencia: {
      provedor: PROVEDOR_DO_RETRATO,
      rotulo: ROTULO_DO_PROVEDOR,
      origemDaChave,
      chaveEmVerificacao: true,
      chaveDaOrg: { id: ID_DA_CHAVE_DA_ORG, label: ROTULO_DA_CHAVE_DA_ORG, final: FINAL_DA_CHAVE_DA_ORG },
      modeloCurado: MODELO_CURADO,
      prontaParaPublicar: true,
    },
    whatsapp: { transporteApontado: true, canais: { total: 2, conectados: 1 } },
    email: { configurado: true },
    funil: { id: "funil-1", nome: "Funil de exemplo" },
  };
}

describe("retratoAoCliente: o retrato da instalação", () => {
  it("o retrato de entrada vem com todo campo da lista", () => {
    const retrato = retratoCompleto();
    expect(chavesDe(retrato)).toEqual(chavesDe(DESTINO_DO_RETRATO));
    expect(chavesDe(retrato.inteligencia)).toEqual(chavesDe(DESTINO_DA_INTELIGENCIA));
  });

  it("quem configura a chave recebe o mesmo objeto", () => {
    const retrato = retratoCompleto();
    expect(retratoAoCliente(retrato, true)).toBe(retrato);
  });

  it("quem não configura: inteligencia traz só pronta, chaveEmVerificacao e prontaParaPublicar", () => {
    const resposta = retratoAoCliente(retratoCompleto(), false);
    expect(resposta.inteligencia).toEqual({ pronta: true, chaveEmVerificacao: true, prontaParaPublicar: true });
  });

  it.each([
    ["nenhuma", false],
    ["org", true],
    ["instalacao", true],
  ] as const)("pronta com origemDaChave '%s' é %s", (origem, pronta) => {
    // O retorno é união (com `visivel` true volta o retrato inteiro), daí o `toHaveProperty`.
    expect(retratoAoCliente(retratoCompleto(origem), false).inteligencia).toHaveProperty("pronta", pronta);
  });

  it("a resposta segue a lista fechada, nas chaves de cima e nas de inteligencia", () => {
    const retrato = retratoCompleto();
    const resposta = retratoAoCliente(retrato, false);

    expect(chavesDe(resposta)).toEqual(chavesDe(DESTINO_DO_RETRATO));
    for (const campo of camposCom(DESTINO_DO_RETRATO, "passa")) {
      expect(resposta[campo], campo).toEqual(retrato[campo]);
    }
    for (const campo of camposCom(DESTINO_DO_RETRATO, "some")) {
      expect(resposta[campo], campo).not.toEqual(retrato[campo]);
    }

    const passa = camposCom(DESTINO_DA_INTELIGENCIA, "passa");
    expect(chavesDe(resposta.inteligencia)).toEqual([...passa, "pronta"].sort());
    for (const campo of passa) {
      expect((resposta.inteligencia as Record<string, unknown>)[campo], campo).toEqual(retrato.inteligencia[campo]);
    }
    for (const campo of camposCom(DESTINO_DA_INTELIGENCIA, "some")) {
      expect(resposta.inteligencia, campo).not.toHaveProperty(campo);
    }
  });

  it("empresa, whatsapp, email e funil passam iguais", () => {
    const retrato = retratoCompleto();
    const resposta = retratoAoCliente(retrato, false);
    expect(resposta.empresa).toEqual(retrato.empresa);
    expect(resposta.whatsapp).toEqual(retrato.whatsapp);
    expect(resposta.email).toEqual(retrato.email);
    expect(resposta.funil).toEqual(retrato.funil);
  });

  it("o JSON não traz o provedor, o rótulo, o modelo curado, nem o rótulo, o final e o id da chave da empresa", () => {
    const json = JSON.stringify(retratoAoCliente(retratoCompleto(), false));
    for (const proibido of [
      PROVEDOR_DO_RETRATO,
      ROTULO_DO_PROVEDOR,
      MODELO_CURADO,
      ROTULO_DA_CHAVE_DA_ORG,
      FINAL_DA_CHAVE_DA_ORG,
      ID_DA_CHAVE_DA_ORG,
    ]) {
      expect(json).not.toContain(proibido);
    }
    expect(json).not.toContain("chaveDaOrg");
    expect(json).not.toContain("origemDaChave");
  });
});

// ─── Erro nas Propostas ─────────────────────────────────────────────────────

const FRASE_DA_EQUIPE =
  "A inteligência dos agentes desta conta é configurada pela nossa equipe e ainda não está pronta. Fale com o suporte.";
const IDIOMAS_DO_CASO: Idioma[] = ["pt-BR", "es"];

describe("motivoDeIaAoCliente: o erro da IA nas Propostas", () => {
  it.each(IDIOMAS_DO_CASO)("teto do plano estourado dá o título do teto do plano (%s)", (idioma) => {
    const motivo = motivoDeIaAoCliente(new LlmBudgetExceededError(), idioma);
    expect(motivo).toBe(tituloDoTetoDoPlano(idioma));
    expect(motivo).not.toContain("Orçamento");
    expect(motivo).not.toContain("agent_inbox_items");
  });

  it("o título do teto sai traduzido em es", () => {
    expect(tituloDoTetoDoPlano("es")).not.toBe(tituloDoTetoDoPlano("pt-BR"));
  });

  it.each(IDIOMAS_DO_CASO)("qualquer outro erro dá a frase da equipe, sem a mensagem crua (%s)", (idioma) => {
    const modelo = "modelo-nao-habilitado-de-teste-v3";
    const cru = new Error(`modelo não habilitado para a org (enabled_models): ${modelo}`);
    const motivo = motivoDeIaAoCliente(cru, idioma);
    expect(motivo).toBe(traduzir(FRASE_DA_EQUIPE, idioma));
    expect(motivo).not.toContain("enabled_models");
    expect(motivo).not.toContain(modelo);
  });

  it("a frase da equipe sai traduzida em es", () => {
    expect(motivoDeIaAoCliente(new Error("provider LLM desconhecido"), "es")).not.toBe(FRASE_DA_EQUIPE);
  });

  it("erro que nem é Error também dá a frase da equipe", () => {
    expect(motivoDeIaAoCliente("provider LLM desconhecido", "pt-BR")).toBe(FRASE_DA_EQUIPE);
  });
});

/**
 * FORK MIA (dívida 29, MIA-601) · A LISTA DE FERRAMENTAS DO MCP DE PLATAFORMA,
 * UM NOME POR LINHA.
 *
 * Até a .125 o total (155) estava escrito em dez testes, e todo PR de MCP mexia
 * nas mesmas linhas: dois PRs em paralelo sempre conflitavam. Agora o total é o
 * tamanho de `NOMES`, conferido só aqui. Ferramenta nova é UMA linha nesta
 * lista, no lugar dela na ordem alfabética. Dois PRs com nomes diferentes mexem
 * em linhas diferentes, e o git junta os dois sem conflito.
 *
 * Os outros testes conferem só os nomes deles (`FERRAMENTA_POR_NOME.has`).
 * Desenho: MIA-597, opção B. docs/fork/mcp-de-implantacao.md, "Como acrescentar
 * uma ferramenta".
 *
 * Banco nenhum: lê o registro.
 */
import { describe, expect, it } from "vitest";

import { FERRAMENTAS } from "@/lib/mcp-plataforma/ferramentas";

const ESTE_ARQUIVO = "tests/unit/mcp-lista-de-ferramentas.test.ts";

/**
 * Todas as ferramentas do registro, em ordem alfabética, uma por linha.
 * Gerada a partir de `FERRAMENTAS` na `main` de 04/12/2026 (5b165f5a5c).
 */
const NOMES = [
  "plataforma_ajustar_cobranca",
  "plataforma_ajustar_equipe",
  "plataforma_ajustar_modelo_de_proposta",
  "plataforma_ajustar_raio_x",
  "plataforma_anotar_melhoria_do_produto",
  "plataforma_atribuir_plano",
  "plataforma_configurar_assistente",
  "plataforma_configurar_atendimento",
  "plataforma_configurar_avisos_da_equipe",
  "plataforma_configurar_banco_externo",
  "plataforma_configurar_canal",
  "plataforma_configurar_catalogo",
  "plataforma_configurar_email_marketing",
  "plataforma_configurar_empresa",
  "plataforma_configurar_lista_de_espera",
  "plataforma_configurar_produto_no_negocio",
  "plataforma_configurar_propostas",
  "plataforma_configurar_respostas_da_ia",
  "plataforma_configurar_servidor_mcp_externo",
  "plataforma_configurar_trava_de_robo",
  "plataforma_configurar_trilhas",
  "plataforma_contar_negocios",
  "plataforma_convidar_pessoas",
  "plataforma_copiar_followup",
  "plataforma_criar_campanha_de_email",
  "plataforma_criar_cliente",
  "plataforma_criar_demonstracao",
  "plataforma_criar_raio_x",
  "plataforma_decidir_pedido_de_cadastro",
  "plataforma_decidir_proposta_do_assistente",
  "plataforma_definir_jornada",
  "plataforma_definir_modulo_da_empresa",
  "plataforma_definir_preco",
  "plataforma_definir_precos_da_meta",
  "plataforma_definir_tela_inicial",
  "plataforma_definir_teto_de_ia",
  "plataforma_desfazer_proposta_do_assistente",
  "plataforma_desfazer_trava_de_robo",
  "plataforma_diagnosticar_conversoes_da_meta",
  "plataforma_encerrar_raio_x",
  "plataforma_etiquetar_contatos",
  "plataforma_excluir_das_campanhas",
  "plataforma_garantir_agente",
  "plataforma_garantir_automacao",
  "plataforma_garantir_broadcasts_oficiais",
  "plataforma_garantir_campanhas_de_whatsapp",
  "plataforma_garantir_catalogo_financeiro",
  "plataforma_garantir_cold_call",
  "plataforma_garantir_conhecimento",
  "plataforma_garantir_conhecimento_do_assistente",
  "plataforma_garantir_conversoes_da_meta",
  "plataforma_garantir_conversoes_do_google",
  "plataforma_garantir_conversoes_do_site",
  "plataforma_garantir_cupom",
  "plataforma_garantir_dias_fora_da_rotina",
  "plataforma_garantir_enderecos_da_agenda",
  "plataforma_garantir_etiquetas",
  "plataforma_garantir_followup",
  "plataforma_garantir_fonte_de_formulario",
  "plataforma_garantir_funil",
  "plataforma_garantir_link_do_dono",
  "plataforma_garantir_modelos_de_email",
  "plataforma_garantir_obrigacoes",
  "plataforma_garantir_palavra_do_segmento",
  "plataforma_garantir_parceiro",
  "plataforma_garantir_planos",
  "plataforma_garantir_planos_de_tarefa",
  "plataforma_garantir_produtos",
  "plataforma_garantir_relatorios",
  "plataforma_garantir_respostas_prontas",
  "plataforma_garantir_roteador",
  "plataforma_garantir_segmentos",
  "plataforma_garantir_servicos",
  "plataforma_garantir_setores",
  "plataforma_garantir_tabela_de_valores",
  "plataforma_garantir_textos_de_consentimento",
  "plataforma_garantir_tipos_de_agendamento",
  "plataforma_garantir_tipos_de_obrigacao",
  "plataforma_gerar_link_de_pagamento",
  "plataforma_gravar_memoria",
  "plataforma_importar_conhecimento",
  "plataforma_importar_consentimentos",
  "plataforma_importar_contatos",
  "plataforma_importar_empresas",
  "plataforma_importar_fotos_de_produto",
  "plataforma_importar_modelo_de_proposta",
  "plataforma_importar_negocios",
  "plataforma_importar_planilha",
  "plataforma_importar_supressao",
  "plataforma_importar_tabela_de_valores",
  "plataforma_instalar_skill",
  "plataforma_lancar_credito",
  "plataforma_liberar_modulo",
  "plataforma_ligar_automacao",
  "plataforma_ligar_coexistencia",
  "plataforma_ligar_conversoes",
  "plataforma_ligar_leads_de_formulario_da_meta",
  "plataforma_ligar_lembrete",
  "plataforma_ligar_roteador",
  "plataforma_listar_assinaturas",
  "plataforma_listar_clientes",
  "plataforma_listar_demonstracoes",
  "plataforma_listar_modelos",
  "plataforma_listar_modulos",
  "plataforma_listar_pedidos_de_cadastro",
  "plataforma_marcar_repasse_pago",
  "plataforma_pausar_agente",
  "plataforma_precos_do_raio_x",
  "plataforma_publicar_agente",
  "plataforma_publicar_followup",
  "plataforma_publicar_raio_x",
  "plataforma_reaplicar_demonstracao",
  "plataforma_reindexar_conhecimento",
  "plataforma_reler_raio_x",
  "plataforma_resolver_incidente",
  "plataforma_responder_chamado",
  "plataforma_reverter_agente",
  "plataforma_revogar_conexao_do_mcp",
  "plataforma_revogar_link_do_dono",
  "plataforma_submeter_modelo_whatsapp",
  "plataforma_testar_agente",
  "plataforma_testar_conversoes_do_site",
  "plataforma_ver_agentes",
  "plataforma_ver_analise_do_funil",
  "plataforma_ver_assinatura",
  "plataforma_ver_assistente",
  "plataforma_ver_campanhas_de_email",
  "plataforma_ver_campanhas_de_whatsapp",
  "plataforma_ver_catalogo",
  "plataforma_ver_catalogo_financeiro",
  "plataforma_ver_chamados",
  "plataforma_ver_cliente",
  "plataforma_ver_cobranca",
  "plataforma_ver_coexistencia",
  "plataforma_ver_conexoes_do_mcp",
  "plataforma_ver_configuracao",
  "plataforma_ver_consumo_de_ia",
  "plataforma_ver_conversas_do_mes",
  "plataforma_ver_conversoes",
  "plataforma_ver_cupons",
  "plataforma_ver_email_marketing",
  "plataforma_ver_followup",
  "plataforma_ver_funis",
  "plataforma_ver_ia_das_empresas",
  "plataforma_ver_implantacao",
  "plataforma_ver_importacao",
  "plataforma_ver_links_do_dono",
  "plataforma_ver_modelos_de_proposta",
  "plataforma_ver_obrigacoes",
  "plataforma_ver_onde_os_clientes_travam",
  "plataforma_ver_paineis",
  "plataforma_ver_parceiros",
  "plataforma_ver_precos_da_meta",
  "plataforma_ver_propostas_do_assistente",
  "plataforma_ver_raio_x",
  "plataforma_ver_ranking_de_consumo_de_ia",
  "plataforma_ver_relatorios",
  "plataforma_ver_repasses",
  "plataforma_ver_respostas_da_ia",
  "plataforma_ver_saude",
  "plataforma_ver_servicos",
  "plataforma_ver_sincronizacao_do_app",
  "plataforma_ver_tabela_de_valores",
  "plataforma_ver_travas_de_robo",
  "plataforma_ver_trilhas",
  "plataforma_ver_versoes_do_agente",
  "plataforma_verificar_dominio_de_email",
  "plataforma_vincular_pessoas_a_empresas",
];

const REGISTRO = FERRAMENTAS.map((f) => f.name);

describe("a lista de ferramentas", () => {
  it("o registro e NOMES têm os mesmos nomes", () => {
    const emNomes = new Set(NOMES);
    const noRegistro = new Set(REGISTRO);
    const problemas = [
      ...REGISTRO.filter((n) => !emNomes.has(n)).map(
        (n) => `${n} está no registro e não em NOMES: acrescente na ordem alfabética (${ESTE_ARQUIVO}).`,
      ),
      ...NOMES.filter((n) => !noRegistro.has(n)).map(
        (n) => `${n} está em NOMES e saiu do registro: tire a linha dele de NOMES (${ESTE_ARQUIVO}).`,
      ),
    ];
    expect(problemas).toEqual([]);
    expect([...REGISTRO].sort()).toEqual(NOMES);
  });

  it("NOMES está em ordem alfabética e sem nome repetido (é o que deixa o merge limpo)", () => {
    const problemas: string[] = [];
    NOMES.forEach((atual, i) => {
      const anterior = NOMES[i - 1];
      if (anterior === undefined) return;
      if (anterior === atual) problemas.push(`${atual} aparece duas vezes em NOMES.`);
      else if (anterior > atual)
        problemas.push(`${atual} está fora da ordem alfabética: vem antes de ${anterior}.`);
    });
    expect(problemas).toEqual([]);
  });

  it("nenhum nome repetido no registro", () => {
    const vistos = new Set<string>();
    const repetidos = REGISTRO.filter((n) => (vistos.has(n) ? true : (vistos.add(n), false)));
    expect(repetidos).toEqual([]);
  });
});

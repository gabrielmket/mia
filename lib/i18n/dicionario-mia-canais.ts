/**
 * FORK MIA · saúde dos números (MIA-648; docs/fork/vigia-dos-canais.md): o
 * "não recebe" do número por QR, medido pelo atraso das entradas, no cartão de
 * Conexões e no aviso da Central, em espanhol.
 *
 * Mora num arquivo NOSSO, espalhado no `DICIONARIO` do upstream por uma linha,
 * para a sincronização com o upstream não conflitar a cada frase nova
 * (docs/FORK-MIA.md, regra 1). A chave é o texto em português.
 */
type Traducoes = Record<string, { es: string }>;

export const DICIONARIO_DOS_CANAIS_MIA: Traducoes = {
  "As mensagens dos clientes chegam a este número com mais de 30 minutos de atraso. Reconecte o número.": {
    es: "Los mensajes de los clientes llegan a este número con más de 30 minutos de retraso. Vuelve a conectar el número.",
  },
  "As mensagens dos clientes para este número estão chegando ao CRM com mais de 30 minutos de atraso, embora a conexão apareça como conectada. Use Reconectar em Conexões. Se continuar assim, desconecte e leia o QR de novo.": {
    es: "Los mensajes de los clientes para este número están llegando al CRM con más de 30 minutos de retraso, aunque la conexión aparezca como conectada. Usa Reconectar en Conexiones. Si sigue así, desconecta y vuelve a leer el QR.",
  },
};

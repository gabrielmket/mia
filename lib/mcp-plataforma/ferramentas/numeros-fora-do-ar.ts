/**
 * FORK MIA (MIA-458) · OS NÚMEROS DE CLIENTE FORA DO AR, no MCP de plataforma
 * (docs/fork/whatsapp-por-qr.md). Uma, e só de leitura:
 *
 *   plataforma_ver_numeros_fora_do_ar   por empresa operante, sem as de demonstração: cada número por QR fora do ar, desde quando e se o cliente foi avisado
 *
 * É a lista por trás das contagens do bloco `canais` da `/api/v1/health`
 * (MIA-440): a mesma régua (`julgarNumeroPorQr`), lida por
 * `lib/channels/numeros-fora-do-ar.ts`. Existe para a ronda e o Sucesso do
 * Cliente pararem de ler `channel_sessions` com SQL solto e a chave de serviço.
 *
 * SEM ferramenta de religar, de propósito: religar sessão parada é do
 * `session-reconciler` do worker, e o número caído pede gente no celular.
 */
import { z } from "zod";

import { lerNumerosForaDoAr } from "@/lib/channels/numeros-fora-do-ar";
import { ehOperante } from "@/lib/organizacao/operante";

import { recusar } from "../recusa";
import type { FerramentaDePlataforma } from "../tipos";

export const FERRAMENTAS_DOS_NUMEROS_FORA_DO_AR: FerramentaDePlataforma[] = [
  {
    name: "plataforma_ver_numeros_fora_do_ar",
    description:
      "Os números de WhatsApp por QR fora do ar AGORA, em todas as empresas OPERANTES da instalação (as de demonstração e as suspensas ficam fora; quantos números delas estão fora sai só em `deixados_de_fora`). " +
      "Por número: a empresa (`organization_id`, `empresa`), o apelido do canal (`canal`), o telefone só com os 4 últimos dígitos (`final_do_telefone`), o `estado` (FAILED, STOPPED, STARTING, SCAN_QR_CODE…), " +
      "`em_laco_sem_qr` (sobe e falha sem nunca mostrar QR: o retrato do WhatsApp recusando a versão do WhatsApp Web, não do celular desconectado), `fora_desde`, `minutos_fora`, " +
      "`numero_de_avisos` (o número da plataforma que manda os avisos) e `aviso_da_queda` (`saiu: true` = o recado da queda foi para o grupo do cliente depois do começo desta queda; `false` = o cliente não sabe; `null` = não consegui ler). " +
      "A régua é a do bloco `canais` da `/api/v1/health`: só conta quem está fora há mais de `espera_min` minutos, então os ~3 minutos parados de todo deploy NÃO aparecem. " +
      "No topo: `total`, `empresas`, `em_laco_sem_qr`, `sem_aviso` e `truncado` (a leitura bateu no teto e pode haver mais). " +
      "`organization_id` lista só uma empresa; `desde` (ISO 8601) só as quedas começadas a partir dele (a ronda de hora em hora pede a última hora). " +
      "Nunca devolve o telefone inteiro nem conversa. Não religa nada: só lê.",
    inputSchema: {
      organization_id: z
        .string()
        .uuid()
        .optional()
        .describe("Só esta empresa (o id vem de plataforma_listar_clientes). Ausente: todas as operantes."),
      desde: z.iso
        .datetime({ offset: true })
        .optional()
        .describe("Só as quedas começadas a partir deste instante, em ISO 8601 com fuso (ex.: 2026-12-01T09:00:00-03:00)."),
    },
    exemplo: { desde: "2026-12-01T09:00:00-03:00" },
    operacao: null,
    handler: async ({ admin }, args) => {
      const uma = typeof args.organization_id === "string" ? args.organization_id : null;
      const desde = typeof args.desde === "string" ? new Date(args.desde) : null;

      if (uma !== null) {
        const { data, error } = await admin
          .from("organizations")
          .select("id,status,demonstracao")
          .eq("id", uma)
          .maybeSingle();
        if (error) throw new Error(`não consegui ler a empresa: ${error.message}`);
        const empresa = data as { status: string | null; demonstracao: boolean | null } | null;
        if (!empresa) {
          recusar(
            `Não existe organização com o id ${uma}. Confira o id em plataforma_listar_clientes, ou chame sem organization_id para ver todas.`,
          );
        }
        if (empresa.demonstracao === true) {
          recusar(
            `A empresa ${uma} é de demonstração: os números dela ficam fora desta leitura, como de toda leitura da plataforma. Chame sem organization_id para ver as empresas de verdade.`,
          );
        }
        if (!ehOperante(empresa.status)) {
          recusar(
            `A empresa ${uma} não está operante (status ${empresa.status ?? "desconhecido"}): número de empresa parada não entra nesta leitura. Veja a empresa em plataforma_ver_cliente.`,
          );
        }
      }

      return lerNumerosForaDoAr(admin, { organizationId: uma, desde });
    },
  },
];

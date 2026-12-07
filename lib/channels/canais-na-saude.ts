/**
 * FORK MIA (MIA-440) — a leitura do bloco `canais` da `/api/v1/health`.
 *
 * Mora aqui, e não na rota, para que o arquivo do upstream
 * (`app/api/v1/health/route.ts`) fique só com o ponto de ligação: uma linha de
 * `import`, uma chamada no `Promise.all` e o campo `canais` na resposta (a
 * catraca das marcas, MIA-636). A régua e o que sai moram em
 * `numeros-por-qr-na-saude.ts`.
 *
 * Mesmo caminho do número de avisos: `fetch` cru no PostgREST do SERVIDOR, com
 * o `service_role` e o teto de tempo que a rota passa (o mesmo dos outros
 * checks). Pede só estado e datas; o recorte (provedor, tem telefone, não
 * arquivado) é filtro, e essas colunas não vêm.
 *
 * Nada aqui muda o `status` da saúde: logo depois de todo deploy os números
 * ficam uns 3 minutos `STOPPED`, e o passo de conferência da implantação lê o
 * `status`. Lenta ou com erro, a leitura vira `alerta: null` com o motivo.
 */
import { env } from "@/lib/env";
import { urlDoSupabaseNoServidor } from "@/lib/supabase/url-do-servidor";
import {
  avaliarNumerosPorQr,
  COLUNAS_DOS_NUMEROS_POR_QR_NA_SAUDE,
  FILTRO_DOS_NUMEROS_POR_QR_NA_SAUDE,
  lerLinhasDosNumerosPorQr,
  TETO_DOS_NUMEROS_POR_QR,
  type EstadoDosCanais,
  type LeituraDosNumerosPorQr,
} from "./numeros-por-qr-na-saude";

/** O teto de tempo da rota (`withTimeout`), para a leitura não esperar mais que os outros checks. */
export type TetoDeTempo = <T>(p: Promise<T>) => Promise<T>;

async function lerNumerosPorQr(comTeto: TetoDeTempo): Promise<LeituraDosNumerosPorQr> {
  const url = urlDoSupabaseNoServidor(env.SUPABASE_SERVER_URL, env.NEXT_PUBLIC_SUPABASE_URL);
  const chave = env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !chave) return { falha: "banco_nao_configurado" };
  try {
    const res = await comTeto(
      fetch(
        `${url}/rest/v1/channel_sessions?select=${COLUNAS_DOS_NUMEROS_POR_QR_NA_SAUDE}&${FILTRO_DOS_NUMEROS_POR_QR_NA_SAUDE}&limit=${TETO_DOS_NUMEROS_POR_QR}`,
        {
          headers: { apikey: chave, Authorization: `Bearer ${chave}`, "Accept-Profile": "public" },
          cache: "no-store",
        },
      ),
    );
    if (!res.ok) return { falha: "falha_de_leitura" };
    return lerLinhasDosNumerosPorQr(await comTeto(res.json() as Promise<unknown>));
  } catch {
    return { falha: "falha_de_leitura" };
  }
}

/**
 * O bloco `canais` pronto: lê e avalia. Nunca rejeita. Igual com e sem o
 * segredo interno: só contagens e booleanos. `alerta: null` = desconhecido.
 */
export async function canaisNaSaude(comTeto: TetoDeTempo): Promise<EstadoDosCanais> {
  return avaliarNumerosPorQr(await lerNumerosPorQr(comTeto), new Date());
}

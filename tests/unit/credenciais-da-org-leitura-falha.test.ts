/**
 * FORK MIA (D22) — A LEITURA DO CANAL QUE FALHA LANÇA, E NUNCA CAI NO AMBIENTE.
 *
 * `credenciaisDaOrg` lê a linha do canal oficial da empresa e, sem linha, cai em
 * `META_WABA_ID` e `META_PHONE_NUMBER_ID` do ambiente (a instalação de número
 * único). Antes, o `error` da leitura não era olhado: com o banco fora, `data`
 * vinha nulo e a função seguia como se não houvesse linha. Sem as variáveis,
 * devolvia `null`, e quem chama pausava o disparo com `sem_canal` ou respondia
 * "Nenhum canal oficial conectado." com o canal verde. Com as variáveis, o
 * modelo, a mídia ou o disparo da empresa saía pela conta do ambiente.
 *
 * Este teste roda a leitura DE VERDADE (só o banco e `resolveMetaCreds`, do
 * upstream, são dublês): os testes das rotas mocam `credenciaisDaOrg` inteira e
 * não viam nada disso.
 *
 * Nenhum dado daqui é de cliente real.
 *
 *     npx vitest run tests/unit/credenciais-da-org-leitura-falha.test.ts
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { bancoLivre, type CadeiaLivre, type RespostaLivre } from "@/tests/helpers/banco-livre";

const h = vi.hoisted(() => ({
  banco: null as unknown,
  resolveMetaCreds: vi.fn(),
}));

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => h.banco }));
vi.mock("@/lib/channels/meta/credentials", () => ({ resolveMetaCreds: h.resolveMetaCreds }));

const { credenciaisDaOrg } = await import("@/lib/channels/meta/credenciais-da-org");

const ORG = "00000000-0000-4000-8000-0000000000d2";
const WABA_DO_AMBIENTE = "waba-do-ambiente-ficticia";
const NUMERO_DO_AMBIENTE = "numero-do-ambiente-ficticio";
const LINHA = { meta_waba_id: "waba-da-empresa-ficticia", meta_phone_number_id: "numero-da-empresa-ficticio" };

const filtraArquivado = (c: CadeiaLivre) => c.passos.some((p) => p.metodo === "is");

function banco(responder: (c: CadeiaLivre) => RespostaLivre) {
  const b = bancoLivre(responder);
  h.banco = b.cliente;
  return b;
}

beforeEach(() => {
  vi.stubEnv("META_WABA_ID", WABA_DO_AMBIENTE);
  vi.stubEnv("META_PHONE_NUMBER_ID", NUMERO_DO_AMBIENTE);
  h.resolveMetaCreds.mockReset().mockImplementation(async (_db: unknown, l: { phoneNumberId: string }) => ({
    phoneNumberId: l.phoneNumberId,
    token: "token-ficticio",
    graphVersion: "v0.0",
    source: "session",
  }));
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("credenciaisDaOrg: a leitura que falha não vira 'sem canal' nem a conta do ambiente", () => {
  it("⭐ a leitura falha: lança, e nunca chega no ambiente", async () => {
    banco(() => ({ error: { code: "57014", message: "canceling statement due to statement timeout" } }));

    await expect(credenciaisDaOrg(ORG)).rejects.toThrow(/não consegui ler o canal oficial da organização/);
    expect(
      h.resolveMetaCreds,
      "com as variáveis no ambiente, seguir daqui mandaria o modelo da empresa pela conta do ambiente",
    ).not.toHaveBeenCalled();
  });

  it("sem linha e sem erro: segue para o ambiente, como sempre (instalação de número único)", async () => {
    banco(() => ({ data: null }));

    const creds = await credenciaisDaOrg(ORG);

    expect(h.resolveMetaCreds).toHaveBeenCalledWith(h.banco, { organizationId: ORG, phoneNumberId: NUMERO_DO_AMBIENTE });
    expect(creds).toMatchObject({ wabaId: WABA_DO_AMBIENTE, phoneNumberId: NUMERO_DO_AMBIENTE });
  });

  it("sem linha e sem o ambiente: null, o 'sem canal' de verdade", async () => {
    vi.stubEnv("META_WABA_ID", "");
    vi.stubEnv("META_PHONE_NUMBER_ID", "");
    banco(() => ({ data: null }));

    expect(await credenciaisDaOrg(ORG)).toBeNull();
    expect(h.resolveMetaCreds).not.toHaveBeenCalled();
  });

  it("com linha: usa o número da linha, e não o do ambiente", async () => {
    const b = banco(() => ({ data: LINHA }));

    const creds = await credenciaisDaOrg(ORG);

    expect(h.resolveMetaCreds).toHaveBeenCalledWith(h.banco, {
      organizationId: ORG,
      phoneNumberId: LINHA.meta_phone_number_id,
    });
    expect(creds).toMatchObject({ wabaId: LINHA.meta_waba_id, phoneNumberId: LINHA.meta_phone_number_id });
    expect(b.cadeias).toHaveLength(1);
    expect(filtraArquivado(b.cadeias[0]!), "o canal arquivado não conta").toBe(true);
  });

  it("coluna archived_at ausente: faz a segunda leitura sem o filtro, como sempre", async () => {
    const b = banco((c) =>
      filtraArquivado(c)
        ? { error: { code: "42703", message: "column channel_sessions.archived_at does not exist" } }
        : { data: LINHA },
    );

    const creds = await credenciaisDaOrg(ORG);

    expect(b.cadeias).toHaveLength(2);
    expect(filtraArquivado(b.cadeias[1]!)).toBe(false);
    expect(creds).toMatchObject({ phoneNumberId: LINHA.meta_phone_number_id });
  });

  it("coluna ausente e a segunda leitura falha: lança também", async () => {
    banco((c) =>
      filtraArquivado(c)
        ? { error: { code: "42703", message: "column channel_sessions.archived_at does not exist" } }
        : { error: { message: "connection terminated" } },
    );

    await expect(credenciaisDaOrg(ORG)).rejects.toThrow(/connection terminated/);
    expect(h.resolveMetaCreds).not.toHaveBeenCalled();
  });
});

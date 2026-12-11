"use client";

/**
 * O NÚMERO QUE AVISA O TIME — e quem recebe o aviso em cada cliente.
 *
 * Duas decisões moram nesta tela porque são uma só na cabeça de quem opera:
 * conectar o número, e dizer para qual grupo ele fala em cada empresa. Separar
 * em duas telas faria o segundo passo ser esquecido — e um cliente com aviso
 * desligado é indistinguível, de fora, de um cliente cujo número nunca caiu.
 *
 * MIA-487: o grupo escolhido aqui (`settings.grupo_de_avisos`) é só o destino
 * do aviso da queda (`lib/avisos/aviso-da-queda.ts`). A passagem de bastão não
 * avisa mais este grupo (o caso que a IA abre avisa pelo `lib/escalacao/` do
 * upstream), e o "Aviso no grupo" das automações leva canal e grupo na regra.
 * O texto da tela não promete aviso de passagem.
 *
 * ⚠️ A saúde do número vem primeiro, e em destaque: ele é ponto único de falha
 * da instalação inteira. Se cair, NINGUÉM recebe aviso. Enterrar o estado num
 * rodapé é o que transforma uma queda de dez minutos numa semana sem aviso.
 */
import { useEffect, useState } from "react";

import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useT } from "@/hooks/i18n/useT";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import {
  useDefinirGrupoDaEmpresa,
  useDefinirOrigemDaEmpresa,
  useMarcarNumeroDeAvisos,
  useConectarNumeroDeAvisos,
  useNumeroDeAvisos,
  useSalvarReport,
  type ConfiguracaoDoReport,
  type EmpresaComGrupo,
  type GrupoDeAvisos,
  type ProblemaDoNumeroDaEmpresa,
} from "@/hooks/useNumeroDeAvisos";
import { nomeDoCanal, rotuloDoEstadoDoCanal } from "@/lib/channels/estado";
import type { MotivoDaFalhaDeGrupos } from "@/lib/channels/motivo-da-falha-de-grupos";
import { STATUS_SAUDAVEL } from "@/lib/channels/health";

/** Valor do item "não avisar" — `Select` não aceita valor vazio. */
const SEM_GRUPO = "__sem_grupo__";

/**
 * Por que a lista de grupos não veio, e O QUE FAZER. Cada frase é uma ação
 * diferente: juntar todas em "não consegui perguntar" deixou o seletor travado
 * sem saída em produção (29/09/2026).
 */
const FRASE_DO_MOTIVO: Record<MotivoDaFalhaDeGrupos, string> = {
  sem_resposta: "O WhatsApp não respondeu a tempo. Recarregue a página em instantes.",
  sem_transporte: "O serviço do WhatsApp não está configurado nesta instalação.",
  chave_recusada:
    "A chave do serviço do WhatsApp foi recusada — confira a configuração do servidor. Ler o QR de novo não resolve.",
  sessao_inexistente: "A sessão deste número não existe mais no WhatsApp. Reconecte o número pelo QR.",
  desconectado: "O número não está conectado agora. Reconecte-o (leia o QR de novo) e recarregue.",
  recusado: "O WhatsApp recusou a consulta dos grupos. Tente de novo em instantes.",
  desconhecido: "Não foi possível consultar os grupos agora. Tente de novo em instantes.",
};

/** Valor do item "número da plataforma" no seletor de número de cada empresa. */
const NUMERO_DA_PLATAFORMA = "__plataforma__";
/** O número gravado não existe mais: o item que o representa no seletor. */
const NUMERO_SUMIDO = "__numero_sumido__";

/**
 * FORK MIA (.62) — o que aconteceu com o número que a empresa escolheu, em
 * frase. A decisão é do motor (`lib/avisos/origem-do-aviso.ts`); a tela só a
 * diz, com a ação de quem precisa agir.
 */
const FRASE_DO_NUMERO_DA_EMPRESA: Record<ProblemaDoNumeroDaEmpresa, string> = {
  numero_da_empresa_sumiu: "O número escolhido não existe mais (foi arquivado ou removido).",
  numero_da_empresa_nao_entrega_em_grupo: "O número escolhido não entrega em grupo.",
  numero_da_empresa_fora_do_ar: "O número escolhido está fora do ar.",
};

function ehProblemaDoNumeroDaEmpresa(m: string | null): m is ProblemaDoNumeroDaEmpresa {
  return m !== null && m in FRASE_DO_NUMERO_DA_EMPRESA;
}

/**
 * A situação do aviso desta empresa, quando ela escolheu o próprio número.
 *
 * "Não troca calado" termina AQUI: o envio registra o desvio no histórico de
 * cada negócio, mas quem opera olha esta tela — e ela precisa dizer, enquanto
 * durar, que o número caiu e para onde os avisos estão indo (ou que não estão).
 */
function SituacaoDaEmpresa({ empresa }: { empresa: EmpresaComGrupo }) {
  const t = useT();
  if (empresa.origem.modo !== "empresa") return null;
  const { situacao } = empresa;
  const estado = empresa.numero_escolhido
    ? ` (${rotuloDoEstadoDoCanal(empresa.numero_escolhido.status, t)})`
    : "";

  if (situacao.via === "empresa") {
    return <p className="text-sm text-text-muted">{t("Os avisos saem pelo número desta empresa.")}</p>;
  }

  const problema = ehProblemaDoNumeroDaEmpresa(situacao.motivo)
    ? `${t(FRASE_DO_NUMERO_DA_EMPRESA[situacao.motivo])}${estado}`
    : null;

  if (situacao.via === "reserva") {
    return (
      <p className="text-sm font-medium text-warning-fg" role="alert" data-testid="aviso-pela-reserva">
        {problema}{" "}
        {t("Enquanto isso, os avisos desta empresa estão saindo pelo número da plataforma (reserva).")}
      </p>
    );
  }

  return (
    <p className="text-sm font-medium text-error-fg" role="alert" data-testid="aviso-parado">
      {problema}{" "}
      {situacao.reserva === "indisponivel"
        ? t("A reserva está ligada, mas o número da plataforma também não está disponível: os avisos desta empresa NÃO estão saindo.")
        : t("Os avisos desta empresa NÃO estão saindo — a reserva pelo número da plataforma está desligada.")}
    </p>
  );
}

function LinhaDaEmpresa({
  empresa,
  gruposDaPlataforma,
  plataformaPodeListar,
}: {
  empresa: EmpresaComGrupo;
  gruposDaPlataforma: GrupoDeAvisos[];
  /** Há número da plataforma marcado, e deu para perguntar os grupos dele. */
  plataformaPodeListar: boolean;
}) {
  const t = useT();
  const definir = useDefinirGrupoDaEmpresa();
  const definirOrigem = useDefinirOrigemDaEmpresa();

  /**
   * Os grupos que se escolhe são os do NÚMERO EM USO: no modo empresa, os do
   * número dela (o da plataforma pode nem estar nesses grupos); no padrão, os da
   * plataforma, como sempre.
   */
  const doProprio = empresa.origem.modo === "empresa";
  const grupos = doProprio ? (empresa.grupos_do_numero?.grupos ?? []) : gruposDaPlataforma;
  const podeEscolher = doProprio
    ? empresa.grupos_do_numero?.indisponiveis === false
    : plataformaPodeListar;

  /**
   * O grupo salvo entra na lista mesmo que o WhatsApp não o tenha devolvido.
   *
   * Sem isso, um grupo do qual o número foi removido sumiria do `Select` e a
   * tela mostraria "não avisar" — dizendo que a configuração não existe quando
   * na verdade ela existe e está quebrada. São problemas diferentes: o primeiro
   * se resolve escolhendo, o segundo readicionando o número ao grupo.
   */
  const opcoes = empresa.grupo && !grupos.some((g) => g.id === empresa.grupo?.id)
    ? [empresa.grupo, ...grupos]
    : grupos;
  const grupoForaDoNumero =
    podeEscolher && empresa.grupo !== null && !grupos.some((g) => g.id === empresa.grupo?.id);

  const valorDoNumero =
    empresa.origem.modo === "plataforma"
      ? NUMERO_DA_PLATAFORMA
      : (empresa.origem.channel_session_id ?? NUMERO_SUMIDO);
  // O escolhido entra na lista mesmo caído: é o valor em vigor, e sumir com ele
  // faria o seletor dizer "plataforma" sobre uma empresa cujo aviso está parado.
  const numeros =
    empresa.numero_escolhido && !empresa.numeros.some((n) => n.id === empresa.numero_escolhido?.id)
      ? [empresa.numero_escolhido, ...empresa.numeros]
      : empresa.numeros;
  const reserva = empresa.origem.modo === "empresa" && empresa.origem.reserva_da_plataforma;

  return (
    <div className="space-y-2 border-b border-border py-3 last:border-0">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <p className="min-w-0 font-medium">{empresa.display_name}</p>
        <div className="flex flex-col gap-2 sm:flex-row">
          <Select
            value={valorDoNumero}
            disabled={definirOrigem.isPending}
            onValueChange={(v) => {
              if (v === NUMERO_SUMIDO) return;
              definirOrigem.mutate({
                organization_id: empresa.id,
                origem:
                  v === NUMERO_DA_PLATAFORMA
                    ? { modo: "plataforma" }
                    : { modo: "empresa", channel_session_id: v, reserva_da_plataforma: reserva },
              });
            }}
          >
            <SelectTrigger className="sm:w-64" aria-label={t("Número que envia o aviso")}>
              <SelectValue placeholder={t("Número da plataforma")} />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={NUMERO_DA_PLATAFORMA}>{t("Número da plataforma")}</SelectItem>
              {valorDoNumero === NUMERO_SUMIDO && (
                <SelectItem value={NUMERO_SUMIDO}>{t("Número que não existe mais")}</SelectItem>
              )}
              {numeros.map((n) => (
                <SelectItem key={n.id} value={n.id}>
                  {n.status === STATUS_SAUDAVEL
                    ? nomeDoCanal(n, t)
                    : `${nomeDoCanal(n, t)} · ${rotuloDoEstadoDoCanal(n.status, t)}`}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select
            value={empresa.grupo?.id ?? SEM_GRUPO}
            disabled={!podeEscolher || definir.isPending}
            onValueChange={(v) =>
              definir.mutate({
                organization_id: empresa.id,
                grupo: v === SEM_GRUPO ? null : (opcoes.find((g) => g.id === v) ?? null),
              })
            }
          >
            <SelectTrigger className="sm:w-72" aria-label={t("Grupo que recebe o aviso")}>
              <SelectValue placeholder={t("Sem aviso")} />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={SEM_GRUPO}>{t("Sem aviso")}</SelectItem>
              {opcoes.map((g) => (
                <SelectItem key={g.id} value={g.id}>
                  {g.nome}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>

      {empresa.origem.modo === "empresa" && (
        <div className="flex items-center gap-2">
          <Switch
            id={`reserva-${empresa.id}`}
            checked={reserva}
            disabled={definirOrigem.isPending || !empresa.origem.channel_session_id}
            onCheckedChange={(v) =>
              empresa.origem.modo === "empresa" &&
              empresa.origem.channel_session_id &&
              definirOrigem.mutate({
                organization_id: empresa.id,
                origem: {
                  modo: "empresa",
                  channel_session_id: empresa.origem.channel_session_id,
                  reserva_da_plataforma: v,
                },
              })
            }
          />
          <Label htmlFor={`reserva-${empresa.id}`} className="text-sm font-normal">
            {t("Se este número cair, mandar pelo número da plataforma (reserva)")}
          </Label>
        </div>
      )}

      <SituacaoDaEmpresa empresa={empresa} />

      {doProprio && empresa.grupos_do_numero?.indisponiveis && empresa.grupos_do_numero.motivo && (
        <p className="text-sm text-text-muted">
          {t("Não deu para listar os grupos deste número agora. O que já estava escolhido continua valendo.")}{" "}
          {t(FRASE_DO_MOTIVO[empresa.grupos_do_numero.motivo] ?? FRASE_DO_MOTIVO.desconhecido)}
        </p>
      )}

      {grupoForaDoNumero && empresa.grupo && (
        <p className="text-sm font-medium text-warning-fg" role="alert">
          {t("O número em uso não está no grupo")} «{empresa.grupo.nome}»:{" "}
          {t("o aviso não chega. Adicione o número ao grupo pelo WhatsApp ou escolha outro grupo.")}
        </p>
      )}

      {empresa.reserva_no_grupo === false && empresa.grupo && (
        <p className="text-sm text-warning-fg" role="alert">
          {t("A reserva só funciona se o número da plataforma também estiver no grupo")} «{empresa.grupo.nome}»{" "}
          {t("— hoje ele não está.")}
        </p>
      )}
    </div>
  );
}

/**
 * O grupo INTERNO, o limite do saldo e a chave do resumo.
 *
 * Os três juntos num cartão só porque são uma decisão só: "quero ser avisado, e
 * a partir de quanto". Separar o limite numa tela de configuração faria o
 * operador ligar o report e descobrir o número padrão no dia em que ele
 * disparasse — cedo ou tarde demais.
 */
function CartaoDoReport({
  report,
  grupos,
  podeEscolher,
}: {
  report: ConfiguracaoDoReport;
  grupos: GrupoDeAvisos[];
  podeEscolher: boolean;
}) {
  const t = useT();
  const salvar = useSalvarReport();
  const [limite, setLimite] = useState<string | null>(null);

  const opcoes =
    report.grupo && !grupos.some((g) => g.id === report.grupo?.id)
      ? [report.grupo, ...grupos]
      : grupos;

  return (
    <div className="space-y-4">
      <div className="space-y-1">
        <Label htmlFor="grupo-do-report">{t("Grupo que recebe")}</Label>
        <Select
          value={report.grupo?.id ?? SEM_GRUPO}
          disabled={!podeEscolher || salvar.isPending}
          onValueChange={(v) =>
            salvar.mutate({
              grupo: v === SEM_GRUPO ? null : (opcoes.find((g) => g.id === v) ?? null),
            })
          }
        >
          <SelectTrigger id="grupo-do-report" className="sm:w-80">
            <SelectValue placeholder={t("Sem aviso")} />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={SEM_GRUPO}>{t("Sem aviso")}</SelectItem>
            {opcoes.map((g) => (
              <SelectItem key={g.id} value={g.id}>
                {g.nome}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      <div className="space-y-1">
        <Label htmlFor="limite-do-saldo">{t("Avisar quando o crédito de IA cair abaixo de (US$)")}</Label>
        <div className="flex gap-2">
          <Input
            id="limite-do-saldo"
            className="sm:w-40"
            value={limite ?? String(report.limite_saldo_usd)}
            onChange={(e) => setLimite(e.target.value)}
          />
          <Button
            variant="secondary"
            disabled={salvar.isPending || limite === null}
            onClick={() =>
              salvar.mutate(
                { grupo: report.grupo, limite_saldo_usd: Number(limite) },
                { onSuccess: () => setLimite(null) },
              )
            }
          >
            {t("Salvar")}
          </Button>
        </div>
      </div>

      <div className="flex items-center gap-2">
        <Switch
          id="resumo-diario"
          checked={report.resumo_diario}
          disabled={salvar.isPending}
          onCheckedChange={(v) => salvar.mutate({ grupo: report.grupo, resumo_diario: v })}
        />
        <Label htmlFor="resumo-diario">{t("Mandar o resumo do dia, às 8h")}</Label>
      </div>
    </div>
  );
}

/**
 * PAREAR UM NÚMERO NOVO, aqui mesmo.
 *
 * Antes era preciso conectar dentro da tela de Conexões de algum cliente e só
 * então voltar para marcar — dois passos onde a cabeça de quem implanta enxerga
 * um, e o primeiro no lugar errado.
 *
 * O QR se atualiza sozinho a cada 3 segundos porque ele EXPIRA em segundos do
 * lado do WhatsApp. Um código parado na tela é recusado pelo celular sem dizer
 * por quê, e a pessoa conclui que o sistema está quebrado.
 */
function PareamentoDeNumero({ empresas }: { empresas: EmpresaComGrupo[] }) {
  const t = useT();
  const conectar = useConectarNumeroDeAvisos();
  const [org, setOrg] = useState<string | null>(null);
  const [pareando, setPareando] = useState(false);
  const [tique, setTique] = useState(0);

  useEffect(() => {
    if (!pareando) return;
    const id = setInterval(() => setTique((n) => n + 1), 3000);
    return () => clearInterval(id);
  }, [pareando]);

  return (
    <div className="space-y-3 rounded-md border border-border p-4">
      <p className="font-medium">{t("Conectar um número novo")}</p>
      <p className="text-sm text-text-muted">
        {t(
          "O número precisa morar em uma das organizações (normalmente a sua) — é assim que ele entra no vigia de saúde e na reconexão. O papel de número de avisos é da plataforma; a organização é só o endereço dele.",
        )}
      </p>
      <div className="flex flex-col gap-2 sm:flex-row">
        <Select value={org ?? ""} onValueChange={setOrg}>
          <SelectTrigger className="sm:w-80" aria-label={t("Organização do número")}>
            <SelectValue placeholder={t("Em qual organização ele fica?")} />
          </SelectTrigger>
          <SelectContent>
            {empresas.map((e) => (
              <SelectItem key={e.id} value={e.id}>
                {e.display_name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Button
          disabled={!org || conectar.isPending}
          onClick={() =>
            org &&
            conectar.mutate(
              { organization_id: org },
              { onSuccess: () => setPareando(true) },
            )
          }
        >
          {t("Conectar e mostrar o QR")}
        </Button>
      </div>

      {pareando && (
        <div className="space-y-2">
          <p className="text-sm">
            {t("Abra o WhatsApp do número, vá em Aparelhos conectados e leia o código:")}
          </p>
          {/* A chave NÃO entra no <img>: trocar a chave remonta o elemento e o
              navegador pisca um vazio a cada 3 segundos. Só a URL muda. */}
          <img
            src={`/api/v1/admin/numero-de-avisos/qr?t=${tique}`}
            alt={t("Código QR")}
            className="h-64 w-64 rounded-md bg-white p-2"
          />
          <p className="text-xs text-text-muted">
            {t("Assim que o celular ler, recarregue esta página: o número aparece marcado acima.")}
          </p>
        </div>
      )}
    </div>
  );
}

export function NumeroDeAvisos() {
  const t = useT();
  const { data, isLoading, error } = useNumeroDeAvisos();
  const marcar = useMarcarNumeroDeAvisos();
  const [escolhida, setEscolhida] = useState<string | null>(null);

  if (isLoading) return <p className="text-sm text-text-muted">{t("Carregando…")}</p>;
  if (error || !data) {
    return <p className="text-sm text-error-fg">{t("Não consegui carregar o número de avisos agora.")}</p>;
  }

  const saudavel = data.sessao?.status === STATUS_SAUDAVEL;
  const candidatas = data.candidatas.filter((c) => c.id !== data.sessao?.id);

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle>{t("Número que avisa os grupos")}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <p className="text-sm text-text-muted">
            {t(
              "Um número só para toda a plataforma. Conecte-o como um canal comum e adicione-o aos grupos dos clientes; é por ele que sai o aviso da queda: o recado no grupo do cliente quando o WhatsApp dele cai, com o passo a passo para reconectar.",
            )}
          </p>

          {data.sessao ? (
            <div className="rounded-md border border-border p-4">
              <p className="font-medium">{nomeDoCanal(data.sessao, t)}</p>
              <p className="text-sm text-text-muted">
                {data.sessao.phone_number} · {data.sessao.organizacao}
              </p>
              <p className={saudavel ? "mt-2 text-sm text-text-muted" : "mt-2 text-sm font-medium text-error-fg"}>
                {saudavel
                  ? t("Conectado.")
                  : t("FORA DO AR — enquanto estiver assim, nenhum cliente recebe aviso.")}
              </p>
              <Button
                variant="secondary"
                className="mt-3"
                disabled={marcar.isPending}
                onClick={() => marcar.mutate(null)}
              >
                {t("Desmarcar")}
              </Button>
            </div>
          ) : (
            <p className="text-sm font-medium text-error-fg">
              {t("Nenhum número marcado — nenhum cliente recebe aviso no grupo.")}
            </p>
          )}

          <PareamentoDeNumero empresas={data.empresas} />

          {candidatas.length > 0 && (
            <div className="space-y-2">
              <Label htmlFor="numero-de-avisos-candidata">
                {data.sessao ? t("Trocar pelo número") : t("Ou usar um número já conectado")}
              </Label>
              <div className="flex flex-col gap-2 sm:flex-row">
                <Select value={escolhida ?? ""} onValueChange={setEscolhida}>
                  <SelectTrigger id="numero-de-avisos-candidata" className="sm:w-96">
                    <SelectValue placeholder={t("Escolha um número conectado")} />
                  </SelectTrigger>
                  <SelectContent>
                    {candidatas.map((c) => (
                      <SelectItem key={c.id} value={c.id}>
                        {`${c.display_name ?? c.phone_number ?? c.id} · ${c.organizacao ?? ""}`}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Button
                  disabled={!escolhida || marcar.isPending}
                  onClick={() =>
                    escolhida &&
                    // Limpa a escolha ao confirmar: o número marcado sai da lista
                    // de candidatas, e um valor que não está mais entre as opções
                    // deixa o seletor mostrando vazio como se nada tivesse sido
                    // feito — logo depois de o operador ter feito.
                    marcar.mutate(escolhida, { onSuccess: () => setEscolhida(null) })
                  }
                >
                  {t("Confirmar")}
                </Button>
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      {data.sessao && (
        <Card>
          <CardHeader>
            <CardTitle>{t("Report interno (o nosso grupo)")}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <p className="text-sm text-text-muted">
              {t(
                "O mesmo número, falando com a gente: crédito de IA acabando, número fora do ar e um resumo por dia. Cada aviso sai no máximo uma vez por dia enquanto o problema durar.",
              )}
            </p>
            <CartaoDoReport
              report={data.report}
              grupos={data.grupos}
              podeEscolher={!data.grupos_indisponiveis}
            />
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader>
          <CardTitle>{t("Quem recebe em cada cliente")}</CardTitle>
        </CardHeader>
        <CardContent>
          <p className="mb-3 text-sm text-text-muted">
            {t(
              "Cada empresa recebe pelo número da plataforma ou por um número que ela mesma conectou (por QR Code: a API oficial não manda mensagem para grupo). Os grupos da lista são os do número em uso.",
            )}
          </p>
          {!data.sessao && (
            <p className="mb-3 text-sm text-text-muted">
              {t("Sem número da plataforma marcado, só as empresas com número próprio conseguem escolher o grupo.")}
            </p>
          )}
          {data.sessao && (
            <>
              {data.grupos_indisponiveis && (
                <div className="mb-3 space-y-1" role="alert">
                  <p className="text-sm font-medium text-error-fg">
                    {t(
                      "Não consegui perguntar ao WhatsApp quais são os grupos. O que já estava escolhido continua valendo.",
                    )}
                  </p>
                  {/* O PORQUÊ, e com ele a ação: reconectar, trocar a chave ou esperar.
                      Sem esta linha o seletor travado era um beco sem saída. */}
                  {data.grupos_motivo && (
                    <p className="text-sm text-error-fg" data-testid="grupos-motivo">
                      {t(FRASE_DO_MOTIVO[data.grupos_motivo] ?? FRASE_DO_MOTIVO.desconhecido)}
                    </p>
                  )}
                </div>
              )}
              {!data.grupos_indisponiveis && data.grupos.length === 0 && (
                <p className="mb-3 text-sm text-text-muted">
                  {t("Este número ainda não está em nenhum grupo. Adicione-o pelo WhatsApp e recarregue.")}
                </p>
              )}
            </>
          )}
          <div>
            {data.empresas.map((e) => (
              <LinhaDaEmpresa
                key={e.id}
                empresa={e}
                gruposDaPlataforma={data.grupos}
                plataformaPodeListar={data.sessao !== null && !data.grupos_indisponiveis}
              />
            ))}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}

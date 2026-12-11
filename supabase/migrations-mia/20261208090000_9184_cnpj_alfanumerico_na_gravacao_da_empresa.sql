-- manifest: O CNPJ ALFANUMÉRICO DA RECEITA PASSA NA GRAVAÇÃO DA EMPRESA (MIA-710, sobra da MIA-704). A Receita emite CNPJ com letras desde julho de 2026 (12 posições de dígito ou letra + 2 dígitos verificadores), e a coluna do upstream já aceita (`companies_normalized_cnpj_digits` = `'^[0-9A-Z]{14}$'` desde a 9056 dele). Faltava a NOSSA `fn_mia_cnpj_normalizado` (9032), que só guardava dígitos: com ela, `fn_mia_gravar_empresa` (9034, a porta da tela, da ficha e do MCP) recusava o alfanumérico com `cnpj_invalido`. A função passa a tirar o que não é letra nem dígito (ASCII), subir a letra para MAIÚSCULA e devolver as 14 posições, ou nulo. Ela só NORMALIZA, para gravar e para a conferência de repetido: NÃO confere o dígito verificador. Quem confere é a aplicação, por `normalizeCnpj` (lib/crm-b2b/normalize.ts); conferir no banco poderia recusar linha que já existe e quebrar a escrita do cliente no meio da implantação. Texto em volta do número (`CNPJ: 11.222...`) deixa de virar número: as letras ficam, passam de 14 e a função devolve nulo, como `normalizeCnpj` reprova. `fn_mia_cnpj_formatado` (9032) chama esta e passa a mascarar o alfanumérico (`12.ABC.345/01DE-35`) sem mudar. Nenhum índice, gatilho, constraint ou coluna gerada depende da função (o índice único `companies_org_normalized_cnpj_uidx` é do upstream e fica na COLUNA), então nada é recriado e nenhuma linha é tocada; na produção, em 08/12, nenhuma empresa mudava de forma normalizada nem ganhava repetido. Função NOSSA (`fn_mia_`), redefinida pela mesma assinatura: o privilégio fica, e é repetido abaixo por clareza. Provado em tests/invariants/cnpj-alfanumerico-na-gravacao.test.ts.
--
-- 9184 · o CNPJ alfanumérico passa na gravação da empresa
--
-- Maiúsculas, sem pontuação, letras e dígitos mantidos; 14 posições ou nulo.
-- Não confere o dígito verificador (é da aplicação, `normalizeCnpj`).

create or replace function public.fn_mia_cnpj_normalizado(p_cnpj text)
returns text
language sql
immutable
parallel safe
set search_path = ''
as $$
  select case when length(d) = 14 then d end
    from (select upper(regexp_replace(coalesce(p_cnpj, ''), '[^0-9A-Za-z]', '', 'g')) as d) x
$$;

comment on function public.fn_mia_cnpj_normalizado(text) is
  'MIA (9184): as 14 posicoes do CNPJ em MAIUSCULA, sem pontuacao, numerico ou alfanumerico da Receita; nulo se nao forem 14. So normaliza: o digito verificador e conferido pela aplicacao (normalizeCnpj).';

revoke all on function public.fn_mia_cnpj_normalizado(text) from public, anon;
grant execute on function public.fn_mia_cnpj_normalizado(text) to authenticated, service_role;

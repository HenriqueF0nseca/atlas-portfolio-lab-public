# Fornecedores e proveniência

| Ecrã | Fonte | Cobertura e limites apresentados no Atlas |
|---|---|---|
| Pesquisa e ficha | Catálogo, fechos, cotações e fundamentais EODHD. Twelve Data opcional para barras intradiárias. | Listing e moeda, estado da sessão, data e idade da resposta. |
| Carteira e Desempenho | Ledger PostgreSQL, fechos brutos dos listings e FX EUR/USD datado. Referências usam fechos ajustados. | Datas sem fecho, reutilização de cotação dentro da janela, fluxos e lacunas de caixa. |
| Dividendos | Histórico e anúncios do fornecedor. Pagamentos associados vêm do ledger. | Data ex-dividendo, pagamento anunciado, imposto registado e moeda. Estimativas com cobertura parcial ficam assinaladas. |
| Análise | Avaliações do ledger, classificação do fornecedor e composições de ETF arquivadas por data. | Peso identificado, indireto e sem classificação. A atribuição distingue preço, câmbio, movimentos e recebimentos. |
| Movimentos | Lançamentos e reconciliações introduzidos no Atlas. EODHD fornece referência EUR/USD quando disponível. | Montantes na moeda de origem e taxa efetiva registada nas conversões. |

Documentação oficial consultada por HTTP em 2026-11-17:

- https://eodhd.com/financial-apis/search-api-for-stocks-etfs-mutual-funds-and-indices
- https://eodhd.com/financial-apis/api-for-historical-data-and-volumes
- https://eodhd.com/financial-apis/api-splits-dividends

Endpoints: GET `https://eodhd.com/api/search/{query}` (nome/ticker/ISIN, ativos ativos, limit 1–500; usamos 30); GET `/api/eod/{SYMBOL.EXCHANGE}` com from/to, period=d, order=a, fmt=json. Código de exchange distingue listing EUA/Europa e ETFs conforme cobertura/plano. Pesquisa não funciona com token demo. EOD raw e adjusted são separados. FX usa EURUSD.FOREX: USD por EUR.

Documentação indicava plano grátis pessoal 20 calls/dia, histórico último ano; planos e direitos podem mudar. Esta integração não afirma entitlement nem redistribuição autorizada. Não houve validação live sem chave. Configurar só `EODHD_API_KEY` no servidor. Nunca enviar chave para frontend/logs/erros. Base URL fixa; utilizadores não podem fornecer URLs. Timeout 12s, até 3 tentativas com backoff; erros são sanitizados. Cache persistente exibe fetched_at e stale em falha.

O histórico assinala fechos ausentes e rejeita fechos inválidos. A reutilização do último fecho está limitada a quatro dias. A avaliação passa os splits confirmados para as quantidades e exige câmbio datado para converter entre USD e EUR.

O calendário de dividendos históricos usa `/api/div/{SYMBOL.EXCHANGE}`, filtrado pela data ex-dividendo. O montante bruto estimado multiplica `unadjustedValue` pelas ações no ledger na véspera dessa data e mantém a moeda do pagamento. Os eventos sem data de pagamento ficam numa lista própria. Os pagamentos recebidos e o imposto registado vêm do ledger.

O desempenho diário encadeia avaliações ao fecho, tratando compras incluindo comissões como entradas de capital e receitas líquidas de vendas como saídas. O resultado é uma estimativa para a carteira de títulos, sem valorização intradiária, saldo de caixa ou dividendos. A comparação normaliza a série de desempenho da carteira e os fechos ajustados de até cinco referências a 100 na primeira data comum. Cada referência usa a sua moeda de cotação.

A atribuição por setor, indústria e país combina as classificações das posições diretas com os pesos das posições divulgadas pelos ETFs. A composição identifica o ETF que contribui para cada exposição e mostra a parte sem cobertura como «Sem classificação». A vista de regiões usa a região das posições divulgadas pelos ETFs. O acesso à API Fundamentals da EODHD depende do plano configurado.

Os totais mensais do calendário usam a data de pagamento anunciada e a moeda do pagamento. As quantidades elegíveis vêm das posições na véspera da data ex-dividendo. Os cenários fictícios com pagamentos mensais e trimestrais, compras e vendas ficam isolados em testes.

A vista Recebidos mostra líquido, imposto conhecido e bruto registado por conta, data de pagamento e moeda. O bruto fica incompleto se houver pagamentos sem imposto registado. A previsão usa a quantidade atual e as distribuições por ação dos últimos 365 dias ajustadas a splits. Exclui as distribuições assinaladas como Special e apresenta os eventos anunciados separadamente. O calendário da EODHD pode devolver apenas datas ex-dividendo, pelo que esses eventos ficam sem valor estimado.

Opcionalmente, configure `TWELVEDATA_API_KEY` no servidor para consultar barras de um minuto para listings `.US` e EUR/USD. O Atlas tenta a EODHD quando a fonte alternativa está indisponível. O intervalo das observações e a fonte são apresentados no gráfico. Cobertura e atrasos dependem das permissões dos fornecedores.

Quando a série histórica de um minuto está indisponível, o Atlas pode mostrar as cotações efetivamente recebidas no preview. O timestamp do fornecedor identifica cada observação. A série cresce com as consultas e a base de dados guarda até sete dias de observações.

## Cobertura observada no preview em 19 de novembro de 2026

Fechos consultados entre 12 e 18 de novembro. Cotações e observações intradiárias medidas cerca das 00:41 UTC. Todos os timestamps intradiários são UTC.

| Classe e listing | Fechos diários EODHD | Série intradiária devolvida | Última cotação EODHD |
| --- | --- | --- | --- |
| Ação dos EUA · AMD.US | 5 · último em 18/11 | 3 observações recolhidas · última em 18/11 21:00 | 18/11 21:00 |
| Ação europeia · SAP.XETRA | 5 · último em 18/11 | 1 observação recolhida · 18/11 16:37 | 18/11 16:37 |
| ETF europeu · VWCE.XETRA | 5 · último em 18/11 | 2 observações recolhidas · última em 18/11 16:36 | 18/11 16:36 |
| Câmbio · EURUSD.FOREX | 6 · último em 17/11 | 1 observação recolhida · 19/11 00:40 | 19/11 00:40 |

O endpoint devolveu `source: "EODHD · cotações recolhidas"`, `sampled: true` e `interval: null` para os quatro listings. A validação de barras de um minuto continua pendente e depende da cobertura de uma credencial de servidor.

Num novo pedido para AMD.US em 19/11/2026 às 12:03 UTC, a EODHD recusou o acesso à série intradiária. O diagnóstico do Atlas registou `status: access` e a alternativa Twelve Data ainda não estava configurada. A EODHD distingue histórico de barras, que pode ser finalizado horas após a sessão, de dados fornecidos em tempo real. [Documentação de barras intradiárias](https://eodhd.com/financial-apis/intraday-historical-data-api)

O exemplo público documentado da EODHD para AAPL.US devolveu 391 barras num pedido de 1 minuto entre 14:30 e 21:00 UTC da sessão de 18/11/2026. A credencial pública foi usada exclusivamente para essa verificação. A recusa de acesso para AMD.US no preview mantém-se.

O estado da sessão usa os horários regulares e os feriados publicados pela NYSE, Xetra e London Stock Exchange para 2026–2028. O horário dos EUA é apresentado como referência para listings `.US`. Em 30 de dezembro de 2026, a referência Xetra corresponde ao início da chamada do leilão de fecho, às 14h00 CET. O horário específico das últimas sessões Xetra de 2027 e 2028 e o calendário FX permanecem por confirmar. As datas sem fecho exigem uma sessão prevista e concluída após a primeira cotação disponível. [NYSE](https://www.nyse.com/trade/hours-calendars) · [Calendário Xetra](https://www.cashmarket.deutsche-boerse.com/cash-en/trading/trading-calendar-and-trading-hours) · [Circular Xetra de 2026](https://cashmarket.deutsche-boerse.com/resource/blob/5673886/22764993c4b1617c5f465186066344e6/data/Final%20trading%20session%202026.pdf) · [London Stock Exchange](https://www.londonstockexchange.com/en/resources/markets-products/business-days)

Pedidos simultâneos para a mesma série partilham a consulta ao fornecedor dentro de um processo da API. A observação e a consulta têm timestamps próprios. Fora da sessão regular, após o período inicial de 30 minutos após o fecho, a cotação é consultada de cinco em cinco minutos até à aproximação da abertura. Uma resposta 429 suspende pedidos adicionais ao fornecedor durante o intervalo indicado em segundos ou, em caso de omissão, por 60 segundos.

`ATLAS_MARKET_REFRESH_SECONDS` ativa a atualização periódica de fechos e câmbio na API quando definido entre 1800 e 86400. A predefinição `0` deixa o processo desligado. Cada ciclo usa os oito dias de calendário completos anteriores, percorre até oito listings da watchlist ou do ledger ativo e renova as referências EUR/USD da EODHD e USD/GBP do BCE conforme a configuração. Um lock PostgreSQL impede ciclos simultâneos entre processos da mesma base. O registo do ciclo inclui tentativas, conclusões e falhas. Se todas as consultas falharem de forma repetida, o intervalo recua até quatro vezes o valor configurado.

Na avaliação diária, o Atlas usa o fecho EUR/USD datado do dia da avaliação ou o fecho anterior, até quatro dias de calendário. Esta regra também vale quando há feriado num dos mercados. Os fechos diários são publicados por data e as sessões podem fechar em horas diferentes. A conversão usa esses fechos, pelo que o valor diário não representa uma observação simultânea dos dois mercados. A API devolve a data, a taxa e a indicação de reutilização em `fx` apenas nas avaliações que incluam conversão.

A avaliação diária em GBP usa referências do BCE. Para USD/GBP, o Atlas divide GBP por EUR por USD por EUR, sempre com as duas observações da mesma data. A avaliação pode reutilizar uma taxa até quatro dias de calendário e indica essa reutilização. As comparações ajustadas exigem taxa da própria data. O intradiário continua a usar USD e EUR. As comissões e as conversões de caixa registadas mantêm a sua política própria. [Taxas de referência do BCE](https://www.ecb.europa.eu/stats/policy_and_exchange_rates/euro_reference_exchange_rates/html/index.en.html)

O histórico de mudanças de ticker da EODHD cobre listings dos EUA a partir de 22 de julho de 2022 e depende do plano. Para encadear posições, é necessário confirmar que o evento corresponde ao mesmo título. Uma mudança de símbolo também pode acompanhar uma fusão ou uma troca de ações. [Histórico de mudanças de ticker da EODHD](https://eodhd.com/financial-apis/us-stock-symbol-rename-history-api)

O desempenho de património total começa quando existe um saldo de abertura por conta e moeda com movimentos, dentro do período selecionado. O primeiro fecho é a referência. As entradas externas são tratadas no início do dia e as saídas no fim. Compras, vendas, comissões e dividendos registados passam pela valorização dos títulos e pelo caixa. Transferências entre contas são fluxos externos para a conta individual e internos no agregado. A XIRR usa as datas reais dos fluxos e anualiza a taxa com uma base de 365 dias.

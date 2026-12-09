import {test, expect} from '@playwright/test';

test('asset position shows the selected account, native value and dated conversion', async ({page}) => {
  const symbol = 'POSITIONTEST.US';
  await page.route(`**/api/v1/instruments/${symbol}`, route => route.fulfill({
    json: {id: symbol, name: 'ADR fictício', currency: 'USD', exchange: 'US'},
  }));
  await page.route(`**/api/v1/portfolios/demo/instruments/${symbol}/position?currency=EUR`, route => route.fulfill({json: {
    active_listing: symbol, exchange: 'US', listing_currency: 'USD', instrument_type: 'ADR', as_of: '2026-06-03',
    position: {quantity: '2', cost: '200', currency: 'USD'}, valuation: {local_value: '240', local_currency: 'USD',
      price_date: '2026-06-02', price_forward_filled: true}, valuation_source: 'FIXTURE', unrealized: '40',
    converted: {value: '200', currency: 'EUR', fx: {pair: 'EURUSD', rate: '1.2', date: '2026-06-02', forward_filled: true}},
    realized: {USD: '30'}, dividends: {EUR: '1.25'}, transactions: [{id: 'a', date: '2026-05-30', instrument: symbol,
      side: 'SELL', quantity: '1', price: '130', currency: 'USD'}],
  }}));
  await page.goto(`/instruments/${symbol}?account=demo&currency=EUR&view=position&carteira=posicoes&periodo=1M`);
  await expect(page.getByRole('link', {name: '← Carteira'}))
    .toHaveAttribute('href', `/portfolio?account=demo&currency=EUR&periodo=1M&secao=posicoes&ativo=${symbol}`);
  await expect(page.getByRole('button', {name: 'Posição', exact: true})).toHaveAttribute('aria-pressed', 'true');
  const summary = page.getByRole('region', {name: 'Posição na carteira'});
  await expect(summary.getByText('Custo de compra', {exact: true})).toBeVisible();
  await expect(summary.getByText('Valor de mercado', {exact: true})).toBeVisible();
  await expect(summary.getByText('Valorização desde a compra')).toBeVisible();
  await expect(summary.getByText(/\+40,00.*\+20\s*%/)).toBeVisible();
  await expect(page.getByText(/EUR\/USD · 1,2 · 02\/06\/26/)).toBeHidden();
  await summary.getByText('Detalhes da posição e da avaliação', {exact: true}).press('Enter');
  await expect(page.getByText(/POSITIONTEST\.US · US · USD · ADR/)).toBeVisible();
  await expect(page.getByText(/EUR\/USD · 1,2 · 02\/06\/26/)).toBeVisible();
  await expect(page.getByRole('region', {name: 'Transações do ativo'})).toContainText('Venda');
  await expect(page.getByRole('link', {name: 'Ver transações do ativo'}))
    .toHaveAttribute('href', `/transactions?account=demo&currency=EUR&q=${symbol}`);
});

test('market filters distinguish listings for the same fund', async ({page}) => {
  await page.route('**/api/v1/instruments/search?*', route => route.fulfill({json: {data: [
    {id: 'FUND.XETRA', name: 'Example Fund International Equity and Fixed Income Allocation Listed on Multiple Exchanges', exchange: 'XETRA', currency: 'EUR', instrument_type: 'ETF'},
    {id: 'FUND.LSE', name: 'Example Fund', exchange: 'LSE', currency: 'USD', instrument_type: 'ETF'},
    {id: 'EXAMPLE.US', name: 'Example Stock', exchange: 'US', currency: 'USD', instrument_type: 'Common Stock'},
  ]}}));
  await page.goto('/search');
  await page.getByRole('textbox', {name: 'Pesquisar ativos'}).fill('Example');
  await expect(page.getByRole('link', {name: /FUND.XETRA/})).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.getByRole('combobox', {name: 'Moeda', exact: true}).selectOption('USD');
  await expect(page.getByRole('link', {name: /FUND.XETRA/})).toHaveCount(0);
  await expect(page.getByRole('link', {name: /FUND.LSE/})).toHaveAttribute('href',
    '/instruments/FUND.LSE?marketQuery=Example&marketCurrency=USD');
  await page.getByRole('combobox', {name: 'Tipo de ativo'}).selectOption('etf');
  await expect(page.getByRole('link', {name: /EXAMPLE.US/})).toHaveCount(0);
  await expect(page.getByRole('link', {name: /FUND.LSE/})).toHaveAttribute('href',
    '/instruments/FUND.LSE?marketQuery=Example&marketCurrency=USD&marketType=etf');
  await page.reload();
  await expect(page.getByRole('combobox', {name: 'Tipo de ativo'})).toHaveValue('etf');
});

test('market navigation opens the watchlist and filters its assets', async ({page}) => {
  await page.route('**/api/v1/watchlist', route => route.fulfill({json: [
    {id: 'FUND.XETRA', name: 'Example Fund', exchange: 'XETRA', currency: 'EUR'},
    {id: 'STOCK.US', name: 'Example Stock', exchange: 'US', currency: 'USD'},
  ]}));
  await page.route('**/api/v1/instruments/STOCK.US/quote', route => route.fulfill({json: {
    source: 'TEST', currency: 'USD', data: [{price: '12.50', as_of: '2026-01-02T20:00:00Z'}], delay: 'Dados simulados.',
  }}));
  await page.goto('/search');
  const navigation = page.getByRole('navigation', {name: 'Área de mercados'});
  await navigation.getByRole('link', {name: 'Watchlist'}).click();
  await expect(navigation.getByRole('link', {name: 'Watchlist'})).toHaveAttribute('aria-current', 'page');
  const assets = page.getByRole('list', {name: 'Ativos'});
  await expect(assets.getByRole('listitem')).toHaveCount(2);
  await expect(assets.getByRole('listitem').first()).toContainText('Example Fund');
  await page.getByRole('combobox', {name: 'Ordenar watchlist'}).selectOption('exchange');
  await expect(assets.getByRole('listitem').first()).toContainText('Example Stock');
  await page.getByRole('textbox', {name: 'Filtrar watchlist'}).fill('stock');
  await expect(page).toHaveURL(/filtro=stock/);
  await page.reload();
  await expect(page.getByRole('combobox', {name: 'Ordenar watchlist'})).toHaveValue('exchange');
  await expect(page.getByRole('textbox', {name: 'Filtrar watchlist'})).toHaveValue('stock');
  await expect(assets.getByRole('listitem')).toHaveCount(1);
  await expect(assets.getByRole('link', {name: /STOCK.US/})).toBeVisible();
  const row = assets.getByRole('listitem');
  await expect(row.getByRole('link').getByText(/12,50/)).toBeVisible();
  await row.getByRole('button', {name: 'Cotação'}).click();
  await expect(row.getByRole('button', {name: 'Cotação'})).toHaveAttribute('aria-expanded', 'true');
  await expect(row.getByRole('region', {name: 'Última cotação'}).getByText(/12,50/)).toBeVisible();
  await row.getByRole('button', {name: 'Cotação'}).click();
  await expect(row.getByRole('region', {name: 'Última cotação'})).toHaveCount(0);
  await expect(row.getByRole('link').getByText(/12,50/)).toBeVisible();
});

test('watchlist stores a price threshold and distinguishes delayed quotes from a reached threshold', async ({page}) => {
  await page.route('**/api/v1/watchlist', route => route.fulfill({json: [
    {id: 'STOCK.US', name: 'Example Stock', exchange: 'US', currency: 'USD'},
  ]}));
  await page.route('**/api/v1/instruments/STOCK.US/quote', route => route.fulfill({json: {data: [], currency: 'USD'}}));
  let threshold = '';
  let delayed = false;
  await page.route('**/api/v1/price-alerts/STOCK.US/above', async route => {
    threshold = route.request().postDataJSON().threshold;
    await route.fulfill({json: {direction: 'above', threshold}});
  });
  await page.route('**/api/v1/price-alerts/STOCK.US/check', route => route.fulfill({json: {
    currency: 'USD', status: threshold ? delayed ? 'delayed' : 'available' : 'empty', market_status: 'open',
    alerts: threshold ? [{direction: 'above', threshold, currency: 'USD', met: delayed ? null : true}] : [],
  }}));
  await page.goto('/watchlist');
  await page.getByRole('button', {name: 'Cotação', exact: true}).click();
  await page.getByText('Alertas de preço', {exact: true}).press('Enter');
  await page.getByLabel('Preço-alvo em USD').fill('12.50');
  await page.getByRole('button', {name: 'Guardar limite de preço'}).click();
  await expect(page.getByText('Limite atingido na observação.')).toBeVisible();
  expect(Number(threshold)).toBe(12.5);
  delayed = true;
  await page.getByRole('button', {name: 'Verificar cotações'}).click();
  await expect(page.getByText('Cotação atrasada ou em cache desatualizada.')).toBeVisible();
  await expect(page.getByText('Limite atingido na observação.')).toHaveCount(0);
});

test('search gives the provider error a retry action and distinguishes an empty result', async ({page}) => {
  let attempts = 0;
  await page.route('**/api/v1/instruments/search?*', route => {
    attempts += 1;
    return attempts === 1 ? route.fulfill({status: 503, json: {detail: 'Fornecedor indisponível'}})
      : route.fulfill({json: {data: []}});
  });
  await page.goto('/search');
  await page.getByRole('textbox', {name: 'Pesquisar ativos'}).fill('Sem ativo');
  const results = page.getByRole('region', {name: 'Resultados da pesquisa'});
  await expect(results.getByRole('alert')).toContainText('Pesquisa indisponível');
  await page.getByRole('button', {name: 'Tentar novamente'}).click();
  await expect(page.getByText('Nenhum resultado para esta pesquisa.')).toBeVisible();
  await expect(page.getByRole('textbox', {name: 'Pesquisar ativos'})).toHaveValue('Sem ativo');
  await expect(results.getByRole('alert')).toHaveCount(0);
});

test('markets preserve search context and use account-scoped recent queries', async ({page}) => {
  const phrase = 'Société A&B (BRK.B)';
  let saved: string[] = [];
  await page.addInitScript(() => localStorage.setItem('atlas.market-searches.v1', '["Anterior"]'));
  await page.route('**/api/v1/portfolios/preferences/recent-searches', route => {
    if (route.request().method() === 'POST') saved = [route.request().postDataJSON().term];
    if (route.request().method() === 'DELETE') {
      saved = [];
      return route.fulfill({status: 204});
    }
    return route.fulfill({json: saved});
  });
  const asset = {id: 'BRK.B.US', name: 'Société A&B', exchange: 'US', currency: 'USD',
    isin: 'US1234567890', instrument_type: 'Common Stock'};
  await page.route('**/api/v1/instruments/search?*', route => {
    expect(new URL(route.request().url()).searchParams.get('q')).toBe(phrase);
    return route.fulfill({json: {data: [asset, {...asset, id: 'BRK.B.XETRA', exchange: 'XETRA', currency: 'EUR'}]}});
  });
  await page.route('**/api/v1/instruments/BRK.B.US', route => route.fulfill({json: asset}));
  await page.route('**/api/v1/instruments/BRK.B.US/prices', route => route.fulfill({json: {data: [], source: 'TEST'}}));
  await page.goto('/search');
  const input = page.getByRole('textbox', {name: 'Pesquisar ativos'});
  await input.fill(phrase);
  const first = page.getByRole('link', {name: /BRK.B.US.*US1234567890/});
  const second = page.getByRole('link', {name: /BRK.B.XETRA/});
  await expect(second).toBeVisible();
  await input.press('ArrowDown');
  await expect(first).toBeFocused();
  await first.press('ArrowDown');
  await expect(second).toBeFocused();
  await second.press('Escape');
  await expect(input).toBeFocused();
  await page.getByLabel('Bolsa').selectOption('US');
  await page.getByLabel('Moeda').selectOption('USD');
  const listing = page.getByRole('link', {name: /BRK.B.US.*US1234567890.*Common Stock/});
  await expect(listing).toBeVisible();
  await input.press('ArrowDown');
  await listing.press('Enter');
  await expect(page).toHaveURL(/instruments\/BRK.B.US\?/);
  await page.goBack();
  await expect(input).toHaveValue(phrase);
  await expect(page.getByLabel('Bolsa')).toHaveValue('US');
  await expect(page.getByLabel('Moeda')).toHaveValue('USD');
  await listing.click();
  await page.getByRole('link', {name: /Mercados/, exact: false}).filter({hasText: '← Mercados'}).click();
  await expect(input).toHaveValue(phrase);
  await expect(page.getByLabel('Bolsa')).toHaveValue('US');
  await expect(page.getByLabel('Moeda')).toHaveValue('USD');
  await page.goto('/search');
  const recent = page.getByRole('region', {name: 'Pesquisas recentes'});
  await expect(recent.getByRole('button', {name: 'Anterior', exact: true})).toHaveCount(0);
  await recent.getByRole('button', {name: phrase, exact: true}).click();
  await expect(input).toHaveValue(phrase);
  await input.fill('');
  await recent.getByRole('button', {name: 'Limpar pesquisas recentes'}).click();
  await expect(recent).toHaveCount(0);
  await page.reload();
  await expect(recent).toHaveCount(0);
});

test('asset details disclose exchange clocks, last trading evidence and price provenance', async ({page}) => {
  const asset = {id: 'OLD.US', name: 'Instrumento inativo fictício', exchange: 'US', currency: 'USD',
    market_session: {status: 'closed', timezone: 'America/New_York', opens_at: '2026-01-05T09:30:00-05:00',
      closes_at: '2026-01-05T16:00:00-05:00'}};
  await page.route('**/api/v1/instruments/OLD.US', route => route.fulfill({json: asset}));
  await page.route('**/api/v1/instruments/OLD.US/listing-status', route => route.fulfill({json: {
    source: 'EODHD', data: {status: 'inactive', last_trading_date: '2026-01-05'},
  }}));
  await page.route('**/api/v1/instruments/OLD.US/prices', route => route.fulfill({json: {
    source: 'EODHD', data: [{date: '2026-01-05', close: '81', adjusted_close: '80'}],
  }}));
  await page.route('**/api/v1/instruments/OLD.US/prices?*', route => route.fulfill({json: {
    source: 'EODHD', data: [{date: '2026-01-05', close: '81', adjusted_close: '80'}],
    ranges: {session: {date: '2026-01-05', low: '78', high: '84'}, trailing: null},
  }}));
  await page.goto('/instruments/OLD.US?view=details');
  await page.getByText('Mercado e fontes', {exact: true}).click();
  await expect(page.getByText('America/New_York', {exact: true})).toBeVisible();
  await expect(page.getByText('14:30', {exact: true})).toBeVisible();
  await expect(page.getByText('21:00', {exact: true})).toBeVisible();
  await expect.poll(() => page.evaluate(() => {
    const panels = document.querySelectorAll('[aria-label="Estado de negociação"]');
    return [...panels].some(panel => panel.getClientRects().length > 0 &&
      panel.textContent?.includes('Inativo segundo o fornecedor') &&
      panel.querySelector('time')?.dateTime === '2026-01-05');
  })).toBe(true);
  await page.getByText('Fechos e amplitude', {exact: true}).click();
  await expect(page.getByText(/A avaliação das posições usa o fecho bruto/)).toBeVisible();
  await expect(page.getByRole('region', {name: 'Amplitude de preço'})).toContainText(/78,00.*84,00/);
  await page.getByRole('button', {name: 'Histórico', exact: true}).click();
  await page.getByText('Opções do gráfico e dados de fecho', {exact: true}).click();
  await page.getByText('Observações EOD e adjusted close').click();
  const prices = page.getByRole('region', {name: 'Tabela dos fechos diários'});
  await expect(prices.getByRole('row', {name: /2026-01-05/})).toContainText(/81.*80.*USD.*EODHD/);
});

test('ETF details retain expense units and compare observed holdings', async ({page}) => {
  const listing = {id: 'FUND.XETRA', name: 'ETF fictício', exchange: 'XETRA', currency: 'EUR', instrument_type: 'ETF'};
  await page.route('**/api/v1/instruments/FUND.XETRA', route => route.fulfill({json: listing}));
  await page.route('**/api/v1/instruments/FUND.XETRA/ticker-history', route => route.fulfill({json: {current: listing.id, data: []}}));
  await page.route('**/api/v1/instruments/FUND.XETRA/listing-status', route => route.fulfill({json: {
    source: 'EODHD', data: {status: 'active'},
  }}));
  await page.route('**/api/v1/instruments/FUND.XETRA/etf-profile', route => route.fulfill({json: {
    instrument: listing.id, name: listing.name, isin: 'IE00BK5BQT80', index: 'Índice de teste',
    fetched_at: '2026-02-02T12:00:00Z', expense: {type: 'OCF', percent: '0.14', effective_on: '2026-01-01', source: 'EODHD'},
    distribution: {type: 'accumulating', source: 'Vanguard'}, snapshots: ['2026-02-02', '2026-01-02'],
  }}));
  await page.route('**/api/v1/instruments/FUND.XETRA/etf-snapshots?*', route => route.fulfill({json: {
    known_before: '80', known_after: '90',
    data: [{ticker: 'NEW.US', before: '0', after: '20', change: '20', status: 'added'}],
  }}));
  await page.route('**/api/v1/instruments/FUND.XETRA/etf-holdings?*', route => {
    const params = new URL(route.request().url()).searchParams;
    const observed_on = params.get('observed_on');
    const offset = Number(params.get('offset'));
    return route.fulfill({json: {source: 'EODHD', observed_on, scope: 'top_10', reported: 28, total: 50,
      known_weight: '70', unclassified: '30', next_offset: offset ? null : 20,
      data: [{ticker: offset ? 'NEXT.US' : observed_on === '2026-01-02' ? 'OLD.US' : 'NEW.US', weight: '20'}],
    }});
  });
  await page.goto('/instruments/FUND.XETRA?view=details');
  const facts = page.getByRole('region', {name: 'Características dos ETFs'});
  await expect(facts.getByText('Índice de teste')).toBeVisible();
  await expect(facts.getByText('0,14%', {exact: true})).toBeVisible();
  await expect(facts.getByText('Acumulação', {exact: true})).toBeVisible();
  await facts.getByText('Fontes da despesa e dos dividendos', {exact: true}).click();
  await expect(facts.getByText('IE00BK5BQT80')).toBeVisible();
  await expect(facts.getByText(/Em vigor em 2026-01-01/)).toBeVisible();
  await page.getByText('Constituintes e cobertura', {exact: true}).click();
  const holdings = page.getByRole('region', {name: 'Constituintes do ETF'});
  await expect(holdings).toContainText('NEW.US');
  await expect(page.getByText(/28 de 50 constituintes reportados/)).toBeVisible();
  await expect(page.getByText(/Por classificar 30%/)).toBeVisible();
  await page.getByRole('group', {name: 'Paginação dos constituintes'}).getByRole('button', {name: 'Seguinte'}).click();
  await expect(holdings).toContainText('NEXT.US');
  await page.getByLabel('Data da composição').selectOption('2026-01-02');
  await expect(holdings).toContainText('OLD.US');
  await page.getByText('Comparar composições observadas', {exact: true}).click();
  await page.getByRole('button', {name: 'Comparar pesos'}).click();
  await expect(page.getByRole('region', {name: 'Mudanças nos constituintes'})).toContainText('Entrada');
});

test('historical prices support annotated actions, keyboard zoom and basis-specific export', async ({page}) => {
  const asset = {id: 'EVENTS.US', name: 'Ativo de teste com histórico', exchange: 'US', currency: 'USD'};
  await page.route('**/api/v1/instruments/EVENTS.US', route => route.fulfill({json: asset}));
  await page.route('**/api/v1/instruments/EVENTS.US/prices', route => route.fulfill({json: {source: 'EODHD', data: [
    {date: '2026-01-02', close: '119', adjusted_close: '59.5'},
    {date: '2026-01-05', close: '120', adjusted_close: '60', open: '119', high: '122', low: '118', volume: '2000'},
    {date: '2026-01-06', close: '61', adjusted_close: '61'},
    {date: '2026-01-07', close: '62', adjusted_close: '62'},
    {date: '2026-01-08', close: '65', adjusted_close: '65'},
  ]}}));
  await page.route('**/api/v1/instruments/EVENTS.US/chart-events?*', route => route.fulfill({json: {data: [
    {type: 'split', date: '2026-01-06', new: '2', old: '1', source: 'EODHD'},
    {type: 'ticker_change', date: '2026-01-07', old_symbol: 'PREVIOUS.US', new_symbol: 'EVENTS.US', source: 'EODHD'},
  ]}}));
  await page.goto('/instruments/EVENTS.US');
  await page.getByText('Opções do gráfico e dados de fecho', {exact: true}).click();
  await page.getByText('Eventos no gráfico', {exact: true}).click();
  const events = page.locator('details').filter({has: page.getByText('Eventos no gráfico', {exact: true})}).last();
  await expect(events.getByText(/Split 2:1/)).toBeVisible();
  await expect(events.getByText(/Fechos brutos observados.*120 USD.*61 USD/)).toBeVisible();
  await expect(events.getByText(/2026-01-07.*PREVIOUS.US → EVENTS.US.*EODHD/)).toBeVisible();
  const full = page.getByRole('img', {name: 'Histórico em USD, 5 observações'});
  await expect(full).toBeVisible();
  await page.getByText('Explorar pontos do gráfico', {exact: true}).click();
  await page.getByRole('button', {name: 'Ampliar', exact: true}).click();
  const zoomed = page.getByRole('img', {name: 'Histórico em USD, 3 observações'});
  await expect(zoomed).toBeVisible();
  await zoomed.press('Home');
  await expect(full).toBeVisible();
  await full.press('=');
  await expect(zoomed).toBeVisible();
  await page.getByRole('button', {name: 'Repor zoom'}).click();
  await expect(full).toBeVisible();

  await expect(page.getByRole('link', {name: 'Exportar fechos brutos em CSV'})).toHaveAttribute('href', /basis=raw$/);
  await page.getByLabel('Tipo de fecho').selectOption('adjusted');
  await expect(page.getByRole('link', {name: 'Exportar fechos ajustados em CSV'})).toHaveAttribute('href', /basis=adjusted$/);
  await page.getByText('Observações EOD e adjusted close').click();
  const table = page.getByRole('region', {name: 'Tabela dos fechos diários'});
  await expect(table.getByRole('columnheader', {name: 'Volume em unidades'})).toBeVisible();
  await expect(table.getByRole('row', {name: /2026-01-05/})).toContainText(/119.*122.*118.*2000.*EODHD/);
  await expect(table.getByRole('row', {name: /2026-01-06/}).getByText('—', {exact: true})).toHaveCount(4);
});

test('same-ISIN listings retain their selected currency from search through registration', async ({page}) => {
  const isin = 'US1234567890';
  const adr = {id: 'LINK.US', name: 'ADR de teste', exchange: 'US', currency: 'USD', isin, instrument_type: 'ADR'};
  const ordinary = {id: 'LINK.XETRA', name: 'Ordinária de teste', exchange: 'XETRA', currency: 'EUR', isin,
    instrument_type: 'Ordinary Shares'};
  const saved: {instrument_id: string; currency: string}[] = [];
  await page.route('**/api/v1/**', route => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    if (path.endsWith('/instruments/search')) return route.fulfill({json: {data: [adr, ordinary]}});
    if (path.endsWith('/instruments/LINK.US')) return route.fulfill({json: adr});
    if (path.endsWith('/instruments/LINK.XETRA')) return route.fulfill({json: ordinary});
    if (path.endsWith('/ticker-history')) return route.fulfill({json: {data: [], current: adr.id}});
    if (path.endsWith('/listing-status')) return route.fulfill({json: {source: 'EODHD', data: {status: 'active'}}});
    if (path.endsWith('/prices') || path.endsWith('/quote')) return route.fulfill({json: {source: 'EODHD', data: []}});
    if (path.endsWith('/financial-statements')) return route.fulfill({json: {source: 'EODHD', data: {
      identity: {primary_ticker: ordinary.id, sector: 'Tecnologia', industry: 'Software', description: 'Empresa fictícia.'},
      listing_class: 'adr', related_listings: [{...ordinary, classification: 'ordinary', registered: true}],
      metrics: {market_cap: {value: '18000', period: 'snapshot', currency: null, reference_quarter: null},
        diluted_eps: {value: '1.2', period: 'ttm', currency: null, reference_quarter: '2026-09-30'}},
      statements: {Income_Statement: [{cadence: 'quarterly', period_end: '2026-09-30',
        filing_date: '2026-11-02', currency: 'EUR', values: {totalRevenue: '1200', ebitda: '320', netIncome: '-40'}}]},
    }}});
    if (path.endsWith('/results-calendar')) return route.fulfill({json: {source: 'EODHD', fetched_at: '2026-11-20T14:30:00Z',
      data: [
        {report_date: '2026-11-02', period_end: '2026-09-30', status: 'reported', actual_eps: '1.20', estimated_eps: '1.1', currency: 'EUR'},
        {report_date: '2027-02-03', period_end: '2026-12-31', status: 'estimated', actual_eps: null, estimated_eps: '1.30', currency: 'EUR'},
      ]}});
    if (path.endsWith('/portfolios')) return route.fulfill({json: [{id: 'demo', name: 'Demonstração'}]});
    if (path.endsWith('/transactions/page')) return route.fulfill({json: {data: [], next_cursor: null}});
    if (path.endsWith('/demo/transactions') && route.request().method() === 'POST') {
      const body = route.request().postDataJSON();
      saved.push({instrument_id: body.instrument_id, currency: body.currency});
      return route.fulfill({status: 201, json: {id: 'trade-' + saved.length, ...body}});
    }
    return route.fulfill({json: []});
  });

  for (const asset of [adr, ordinary]) {
    await page.goto('/search');
    await page.getByRole('textbox', {name: 'Pesquisar ativos'}).fill(isin);
    await page.getByRole('link', {name: new RegExp(asset.id)}).click();
    await expect(page.getByRole('heading', {name: asset.name})).toBeVisible();
    if (asset === adr) {
      await page.getByRole('button', {name: 'Dados do ativo'}).click();
      await page.getByText('Fundamentais', {exact: true}).click();
      const identity = page.getByRole('region', {name: 'Empresa e listagem'});
      await expect(identity).toContainText('LINK.XETRA');
      await expect(identity).toContainText('Software');
      await expect(identity).toContainText('Empresa fictícia.');
      const income = page.getByRole('region', {name: 'Tabela · Demonstração de resultados'});
      await expect(income.getByRole('row', {name: /30\/09\/26/})).toContainText(/EUR.*Indisponível.*-40/);
      await expect(income.getByRole('columnheader', {name: 'EBITDA'})).toBeVisible();
      const metrics = page.getByRole('region', {name: 'Rácios e indicadores'});
      await expect(metrics).toContainText('Moeda indisponível');
      await expect(metrics).toContainText('Últimos 12 meses (TTM)');
      const related = page.getByRole('region', {name: 'Listings relacionados'});
      await expect(related.getByRole('listitem')).toContainText('Ação ordinária');
      await expect(page.getByText(/Classe do listing · ADR.*Rácio de conversão por confirmar/)).toBeVisible();
      await page.getByText('Resultados anunciados', {exact: true}).click();
      const earnings = page.getByRole('region', {name: 'Calendário de resultados'});
      await expect(earnings.getByText('Confirmado pelo fornecedor')).toBeVisible();
      await expect(earnings.getByText('Estimado', {exact: true})).toBeVisible();
      await expect(page.locator('time[datetime="2026-11-20T14:30:00Z"]')).toBeVisible();
    }
    await page.getByRole('link', {name: 'Registar transação'}).click();
    const dialog = page.getByRole('dialog', {name: 'Registo manual'});
    await expect(dialog.locator('.transaction-instrument')).toContainText(asset.id + ' · ' + asset.exchange + ' · ' + asset.currency);
    const accountSelector = dialog.locator('.account-select select');
    await accountSelector.selectOption('demo');
    await expect(accountSelector).toHaveValue('demo');
    await dialog.getByLabel('Data', {exact: true}).fill('2026-01-05');
    await dialog.getByLabel('Quantidade', {exact: true}).fill('1');
    await dialog.getByLabel('Preço unitário').fill('100');
    await dialog.getByRole('button', {name: 'Guardar transação'}).click();
    await expect(dialog.getByText('Transação guardada.')).toBeVisible();
  }
  expect(saved).toEqual([{instrument_id: adr.id, currency: 'USD'}, {instrument_id: ordinary.id, currency: 'EUR'}]);
});
test('watchlist monitor reports fresh crossings once and ignores delayed observations', async ({page}) => {
  await page.clock.install({time: new Date('2026-03-20T14:30:00Z')});
  await page.route('**/api/v1/watchlist', route => route.fulfill({json: []}));
  let polls = 0;
  await page.route('**/api/v1/price-alerts/monitor', route => {
    polls++;
    const status = polls === 2 ? 'delayed' : polls === 3 ? 'last_close' : 'available';
    const met = polls > 1;
    return route.fulfill({json: {next_after: null, data: [{symbol: 'AMD.US', status,
      observation: {price: met ? '230' : '220', as_of: '2026-03-20T14:30:00Z'},
      alerts: [{direction: 'above', currency: 'USD', threshold: '225', met}]}]}});
  });
  await page.goto('/watchlist');
  const region = page.getByRole('region', {name: 'Monitorização dos limites de preço'});
  const hits = region.getByRole('list', {name: 'Limites atingidos nesta monitorização'});
  const monitor = region.getByRole('button', {name: 'Iniciar monitorização'});
  await expect(page.getByText('Ainda não adicionaste ativos à watchlist.')).toBeVisible();
  expect(polls).toBe(0);
  await monitor.click();
  await expect(region.getByRole('status')).toHaveText('Monitorização ativa.');
  await expect(hits).toHaveCount(0);
  await page.clock.fastForward(120_001);
  await expect(region.getByRole('status')).toHaveText('Sem cotações utilizáveis no último grupo verificado.');
  await expect(hits).toHaveCount(0);
  await page.clock.fastForward(120_001);
  await expect(hits.getByRole('link')).toHaveAttribute('href', '/instruments/AMD.US');
  await expect(hits.getByRole('listitem')).toContainText('Último fecho');
  await page.clock.fastForward(120_001);
  await expect.poll(() => polls).toBe(4);
  await expect(hits.getByRole('listitem')).toHaveCount(1);
  await region.getByRole('button', {name: 'Parar monitorização'}).click();
  await expect(region.getByRole('status')).toHaveText('Monitorização parada.');
  await page.clock.fastForward(120_001);
  expect(polls).toBe(4);
});

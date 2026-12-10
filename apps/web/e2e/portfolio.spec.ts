import {test, expect} from '@playwright/test';

test('recovery shows a dated subtotal without a previous snapshot', async ({page}) => {
  await page.route('**/api/v1/portfolios', route => route.fulfill({json: [{id: 'demo', name: 'Teste'}]}));
  await page.route('**/api/v1/portfolios/demo/history?*', route =>
    route.fulfill({status: 503, json: {detail: 'Offline'}}));
  await page.route('**/api/v1/portfolios/demo/recovered-valuation?*', route => route.fulfill({json: {
    currency: 'USD', as_of: '2026-01-05', value: '125.50', partial: true, unverified_splits: [],
    missing: [{instrument: 'GAP.US', reason: 'Sem preço'}],
    positions: [{instrument: 'EXAMPLE.US', price_date: '2026-01-05', price: '125.50',
      value: '125.50', local_currency: 'USD', source: 'FIXTURE', basis: 'close', fx: null}]
  }}));
  await page.goto('/portfolio?account=demo&currency=USD');
  await expect(page.locator('.portfolio-value')).toContainText('125,50');
  await expect(page.getByText('Subtotal estimado das posições')).toBeVisible();
  await page.getByText('Preços e fontes por posição').click();
  const report = page.getByRole('region', {name: 'Avaliação com preços guardados'});
  await expect(report).toContainText('FIXTURE');
  await expect(report).toContainText('GAP.US');
  await page.getByRole('button', {name: 'Ocultar valores'}).click();
  await expect(report).toHaveCount(0);
});

test('a saved valuation stays visible during a provider failure and follows value privacy', async ({page}) => {
  await page.route('**/api/v1/portfolios', route => route.fulfill({json: [{id: 'demo', name: 'Demonstração'}]}));
  await page.route('**/api/v1/portfolios/demo/history?currency=EUR', route =>
    route.fulfill({status: 503, json: {detail: 'TEST.US: fecho indisponível'}}));
  await page.route('**/api/v1/portfolios/demo/saved-valuation?currency=EUR', route =>
    route.fulfill({json: {as_of: '2026-03-02', currency: 'EUR', value: '125.25', source: 'FIXTURE'}}));
  await page.route('**/api/v1/portfolios/demo/valuation-coverage?currency=EUR', route =>
    route.fulfill({json: {as_of: '2026-03-03', last_complete: null, fx_error: null, missing: []}}));
  await page.goto('/portfolio?account=demo&currency=EUR');
  const saved = page.getByRole('region', {name: 'Última avaliação guardada'});
  await expect(saved).toContainText('125,25');
  await expect(saved.locator('time')).toHaveAttribute('datetime', '2026-03-02');
  await expect(page.getByText('TEST.US: fecho indisponível')).toBeVisible();
  await page.getByRole('button', {name: 'Ocultar valores'}).click();
  await expect(saved).toHaveCount(0);
});

test('open positions refresh independent quotes without changing closing valuations', async ({page}) => {
  await page.clock.install();
  const requests: string[] = [];
  let latest = '175';
  await page.route('**/api/v1/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/positions')) return route.fulfill({json: {
      'FIRST.US': {quantity: '1', cost: '100', currency: 'USD'},
      'SECOND.XETRA': {quantity: '1', cost: '40', currency: 'EUR'},
      'MISSING.US': {quantity: '1', cost: '10', currency: 'USD'},
      'CLOSED.US': {quantity: '0', cost: '0', currency: 'USD'},
    }});
    if (path.endsWith('/history')) return route.fulfill({json: {data: [], positions: {'FIRST.US': '160'}}});
    if (!path.endsWith('/quote')) return route.fulfill({json: []});
    const id = path.split('/').at(-2)!;
    requests.push(id);
    if (id === 'MISSING.US') return route.fulfill({status: 503, json: {detail: 'Fornecedor indisponível'}});
    return route.fulfill({json: {currency: id === 'FIRST.US' ? 'USD' : 'EUR', source: 'Fonte de teste',
      refresh_after_seconds: id === 'FIRST.US' ? 60 : 300,
      data: [{price: id === 'FIRST.US' ? latest : '45', as_of: '2026-03-02T15:10:00+00:00'}]}});
  });
  await page.goto('/portfolio?account=demo&secao=posicoes');
  const positions = page.locator('#posicoes');
  const first = positions.getByRole('row', {name: /FIRST.US/});
  const second = positions.getByRole('row', {name: /SECOND.XETRA/});
  const missing = positions.getByRole('row', {name: /MISSING.US/});
  await expect(first.getByText(/175,00.*por unidade/)).toBeHidden();
  await first.getByLabel('Detalhes de FIRST.US').press('Enter');
  await second.getByLabel('Detalhes de SECOND.XETRA').press('Enter');
  await missing.getByLabel('Detalhes de MISSING.US').press('Enter');
  await expect(first.getByText(/175,00.*por unidade/)).toBeVisible();
  await expect(first.locator('.position-value')).toContainText('160,00');
  await expect(second.getByText(/45,00.*€/)).toBeVisible();
  await expect(missing.getByText('Cotação indisponível')).toBeVisible();
  await expect(first.locator('time')).toHaveAttribute('datetime', '2026-03-02T15:10:00+00:00');
  latest = '180';
  await page.clock.fastForward(61_000);
  await expect(first.getByText(/180,00.*por unidade/)).toBeVisible();
  expect(requests.filter(id => id === 'SECOND.XETRA')).toHaveLength(1);
  expect(requests).not.toContain('CLOSED.US');
});

test('portfolio filters chart observations by period and hides private values', async ({page}) => {
  await page.route('**/api/v1/portfolios', route => route.fulfill({json: [{id: 'demo', name: 'Demonstração'}]}));
  await page.route('**/api/v1/instruments/metadata?*', route => route.fulfill({json: {data: {'AMD.US': {name: 'Advanced Micro Devices'}}}}));
  await page.route('**/api/v1/portfolios/aggregated/positions', route => route.fulfill({
    json: {'AMD.US': {quantity: '1', cost: '223.47', currency: 'USD'}},
  }));
  await page.route('**/api/v1/portfolios/aggregated/history?currency=USD', route => route.fulfill({
    json: {
      source: 'TEST ONLY',
      series: [{fetched_at: '2026-01-10T18:25:00Z'}],
      open_position_gain: '-20.47',
      data: [
        {date: '2026-01-02', value: '201'},
        {date: '2026-01-09', value: '202'},
        {date: '2026-01-10', value: '203', forward_filled: true},
      ],
    },
  }));
  await page.goto('/portfolio');
  const summary = page.locator('#resumo');
  await expect(page.getByRole('combobox', {name: 'Conta', exact: true})).toHaveValue('aggregated');
  await expect(page.getByRole('combobox', {name: 'Moeda de avaliação', exact: true})).toHaveValue('USD');
  await expect(summary.getByText(/203,00/).first()).toBeVisible();
  await expect(summary.locator('.portfolio-loss')).toHaveText(/20,47/);
  await expect(summary.locator('time[datetime="2026-01-10"]')).toBeVisible();
  await expect(summary.locator('time[datetime="2026-01-10T18:25:00.000Z"]')).toBeVisible();
  await page.getByRole('button', {name: 'Valor diário', exact: true}).click();
  await page.getByRole('button', {name: 'Máximo', exact: true}).click();
  await expect(page.getByRole('img', {name: 'Histórico em USD, 3 observações'})).toBeVisible();
  await page.getByRole('button', {name: '1D', exact: true}).click();
  await expect(page.getByRole('img', {name: 'Histórico em USD, 2 observações'})).toBeVisible();
  await page.getByText('Ver observações', {exact: true}).click();
  await expect(page.getByText('Última observação disponível')).toBeVisible();
  await page.getByRole('button', {name: 'Ocultar valores'}).click();
  await expect(summary.getByText(/20,47/)).toHaveCount(0);
  await expect(page.getByRole('img', {name: /Histórico em USD/})).toHaveCount(0);
  await expect(page.getByText('Ver observações', {exact: true})).toHaveCount(0);
  const sections = page.getByRole('navigation', {name: 'Secções da carteira'});
  await sections.getByRole('link', {name: 'Posições', exact: true}).click();
  await expect(page.getByRole('link', {name: /Advanced Micro Devices AMD.US/})).toBeVisible();
  await page.getByRole('combobox', {name: 'Conta', exact: true}).selectOption('demo');
  await expect(page.getByRole('button', {name: 'Ocultar valores'})).toHaveAttribute('aria-pressed', 'true');
  await sections.getByRole('link', {name: 'Transações', exact: true}).click();
  await page.getByRole('link', {name: 'Ver transações', exact: true}).click();
  await expect(page).toHaveURL(/\/transactions/);
  await expect(page.getByRole('button', {name: 'Mostrar valores'})).toBeVisible();
  await page.goBack();
  await expect(page.getByRole('button', {name: 'Ocultar valores'})).toHaveAttribute('aria-pressed', 'true');
});

test('portfolio summary stacks full-width sections with details', async ({page}) => {
  await page.route('**/api/v1/portfolios/demo/positions', route => route.fulfill({json: {
    'TEST.US': {quantity: '1.25', cost: '140', average_cost: '112', currency: 'USD'},
    'CLOSED.US': {quantity: '0', cost: '0', currency: 'USD'},
  }}));
  await page.route('**/api/v1/instruments/metadata?*', route => route.fulfill({json: {data: {
    'TEST.US': {name: 'Empresa de teste com nome longo'}, 'CLOSED.US': {name: 'Ativo fechado de teste'},
  }}}));
  await page.route('**/api/v1/portfolios/demo/history?*', route => route.fulfill({json: {
    source: 'TEST ONLY', data: [{date: '2026-01-02', value: '200'}], positions: {'TEST.US': '200'}, end_of_day_twr: '0.15',
    position_valuations: {'TEST.US': {price: '160', price_date: '2026-01-02', price_forward_filled: false,
      local_value: '200', local_currency: 'USD', value: '200', currency: 'USD', fx: null}},
  }}));
  await page.route('**/api/v1/portfolios/demo/dividend-payments?*', route => route.fulfill({json: {totals: {USD: '2.50', EUR: '1.25'}}}));
  await page.route('**/api/v1/portfolios/demo/transactions/page?limit=3', route => route.fulfill({json: {data: [
    {id: 'purchase', date: '2026-01-02', side: 'BUY', instrument_id: 'TEST.US', quantity: '1.25', price: '112', currency: 'USD'},
  ], next_cursor: null}}));
  await page.goto('/portfolio?account=demo&secao=posicoes');

  const positions = page.locator('#posicoes');
  await expect(positions.getByRole('button', {name: /Ganho não realizado/})).toBeVisible();
  const open = positions.getByRole('row', {name: /TEST.US/});
  await expect(open.getByRole('link', {name: /Empresa de teste com nome longo TEST.US/}))
    .toHaveAttribute('href', '/instruments/TEST.US?account=demo&currency=USD&view=position&carteira=posicoes');
  await expect(open.locator('.position-value')).toContainText(/200,00/);
  await expect(open.getByText(/\+60,00/)).toBeVisible();
  await expect(open.getByText(/\+42,86/)).toBeVisible();
  await expect(open.getByText('Cotação de fecho por unidade')).toBeHidden();
  await open.getByLabel('Detalhes de TEST.US').press('Enter');
  await expect(open.getByText('Cotação de fecho por unidade')).toBeVisible();
  await expect(open.locator('details').getByText(/160,00/)).toBeVisible();
  if (page.viewportSize()!.width <= 650) {
    const details = open.locator('details');
    await expect(details.getByText('1,25', {exact: true})).toBeVisible();
    await expect(details.getByText(/140,00/)).toBeVisible();
    await expect(details.getByText(/112,00/)).toBeVisible();
  } else {
    await expect(open.getByRole('cell', {name: '1,25'})).toBeVisible();
    await expect(open.getByRole('cell', {name: /112,00/})).toBeVisible();
  }
  const sales = page.locator('#vendas');
  const sections = page.getByRole('navigation', {name: 'Secções da carteira'});
  const salesNav = page.viewportSize()!.width <= 560 ? page.getByRole('navigation', {name: 'Secções de posições'}) : sections;
  await salesNav.getByRole('link', {name: 'Vendas', exact: true}).click();
  await sales.getByText(/Posições fechadas/).click();
  await expect(sales.getByRole('link', {name: /Ativo fechado de teste CLOSED.US/}))
    .toHaveAttribute('href', '/instruments/CLOSED.US?account=demo&currency=USD&view=position&carteira=vendas');
  await expect(sales.getByRole('link', {name: 'Ver vendas de CLOSED.US'}))
    .toHaveAttribute('href', '/transactions?account=demo&q=CLOSED.US&side=SELL&vendas=1#vendas');

  await sections.getByRole('link', {name: 'Resumo', exact: true}).click();
  const overview = page.locator('.portfolio-overview-cards');
  await expect(overview.getByRole('link', {name: /Ver posições abertas/})).toBeVisible();
  await expect(overview.getByText('1 posição aberta', {exact: true})).toBeVisible();
  await expect(overview.getByText('1 posição fechada', {exact: true})).toBeVisible();
  await expect(overview.getByText('Compra', {exact: true})).toBeVisible();
  const sectionsLayout = await overview.locator(':scope > section').evaluateAll(nodes =>
    nodes.map(node => {
      const {x, y, width, bottom} = node.getBoundingClientRect();
      return {x, y, width, bottom};
    }));
  expect(sectionsLayout).toHaveLength(6);
  const [first, ...rest] = sectionsLayout;
  for (const [index, section] of rest.entries()) {
    expect(section.x).toBe(first.x);
    expect(section.width).toBe(first.width);
    expect(section.y).toBeGreaterThanOrEqual(sectionsLayout[index].bottom);
  }
  await expect(page.locator('#atribuicao').getByText(/100\s*%/)).toBeVisible();
  await expect(page.locator('#dividendos').getByRole('listitem')).toHaveCount(2);
  await expect(page.locator('#desempenho').getByText(/15\s*%/)).toBeVisible();
  await expect(page.locator('.portfolio-overview-cards')).toHaveCount(1);
  await expect(page.locator('#atribuicao').getByRole('link', {name: /Ver análise/}))
    .toHaveAttribute('href', '/analysis?account=demo');
  await page.getByRole('button', {name: 'Ocultar valores'}).click();
  await expect(page.locator('#desempenho').getByText(/15\s*%/)).toHaveCount(0);
  await expect(overview.getByText(/140,00/)).toHaveCount(0);
  await sections.getByRole('link', {name: 'Posições', exact: true}).click();
  await expect(open).toBeVisible();
  await expect(open.getByText(/160,00.*por unidade|\+42,86/)).toHaveCount(0);
});

test('aggregate trade entry offers a real account for a guest without a demo', async ({page}) => {
  await page.route('**/api/v1/portfolios', route => route.fulfill({json: [{id: 'guest', name: 'Carteira'}]}));
  await page.route('**/api/v1/portfolios/aggregated/positions', route => route.fulfill({json: {}}));
  await page.route('**/api/v1/portfolios/aggregated/history?*', route => route.fulfill({json: {source: 'FIXTURE', data: []}}));
  await page.route('**/api/v1/instruments/search?*', route => route.fulfill({json: {
    data: [{id: 'TEST.US', name: 'Ativo fictício', currency: 'USD', exchange: 'US'}],
  }}));
  await page.route('**/api/v1/portfolios/guest/transactions', route => {
    expect(route.request().method()).toBe('POST');
    expect(route.request().postDataJSON()).toMatchObject({instrument_id: 'TEST.US', quantity: '2', price: '10'});
    return route.fulfill({status: 201, json: {id: 'trade-test'}});
  });
  await page.goto('/portfolio?secao=posicoes');
  await expect(page.getByRole('combobox', {name: 'Conta', exact: true}).getByRole('option', {name: 'Carteira'})).toBeAttached();
  await expect(page.getByText(/Compra fictícia inicial/)).toHaveCount(0);
  await page.locator('#posicoes').getByRole('link', {name: /Adicionar transação/}).click();
  await expect(page).toHaveURL(/\/transactions#registar$/);
  const account = page.getByRole('combobox', {name: 'Conta para registar'});
  await expect(account).toHaveValue('aggregated');
  await expect(account.getByRole('option', {name: 'Demonstração'})).toHaveCount(0);
  await account.selectOption('guest');
  await expect(account).toHaveValue('guest');
  const form = page.getByRole('dialog', {name: 'Registo manual'});
  await form.getByRole('textbox', {name: 'Pesquisar ativo'}).fill('TEST');
  await form.getByRole('button', {name: /Ativo fictício/}).click();
  await form.getByLabel('Data', {exact: true}).fill('2026-01-02');
  await form.getByLabel('Quantidade', {exact: true}).fill('2');
  await form.getByLabel('Preço unitário', {exact: true}).fill('10');
  await form.getByRole('button', {name: 'Guardar transação'}).click();
  await expect(page.getByText('Transação guardada.')).toBeVisible();
  await page.goto('/transactions');
  await expect(page.getByRole('combobox', {name: 'Conta', exact: true})).toHaveValue('aggregated');
});

test('remaining lots disclose proportional cost and hide values with the portfolio', async ({page}) => {
  await page.route('**/api/v1/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/portfolios')) return route.fulfill({json: [{id: 'demo', name: 'Demonstração'}]});
    if (path.endsWith('/positions')) return route.fulfill({json: {'TEST.US': {quantity: '0.5', cost: '51',
      currency: 'USD', average_cost: '102'}}});
    if (path.endsWith('/open-lots')) return route.fulfill({json: {data: [{id: 'lot', portfolio_id: 'demo',
      instrument_id: 'TEST.US', purchase_date: '2026-01-02', quantity: '0.5', cost: '51', fees: '1', currency: 'USD'}]}});
    return route.fulfill({json: {data: [], next_cursor: null}});
  });
  await page.goto('/portfolio?account=demo&secao=posicoes');
  const details = page.locator('details').filter({has: page.getByText('Lotes de compra em aberto', {exact: true})});
  await details.getByText('Lotes de compra em aberto').press('Enter');
  await expect(details.getByText(/custo médio ponderado/)).toBeVisible();
  const lot = details.getByRole('row', {name: /TEST.US/});
  await expect(lot.getByRole('cell', {name: '0,5'})).toBeVisible();
  await expect(lot.getByRole('cell', {name: /^1,00\s+US\$/})).toBeVisible();
  await page.getByRole('button', {name: 'Ocultar valores'}).click();
  await expect(details.getByText('Valores ocultos.')).toBeVisible();
  await expect(lot).toHaveCount(0);
});

test('positions show the applied daily price and dated exchange rate', async ({page}) => {
  await page.route('**/api/v1/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/portfolios')) return route.fulfill({json: [{id: 'demo', name: 'Demonstração'}]});
    if (path.endsWith('/positions')) return route.fulfill({json: {'AMD.US': {quantity: '1', cost: '223.47', currency: 'USD'}}});
    if (path.endsWith('/history')) return route.fulfill({json: {
      data: [{date: '2026-01-04', value: '200', currency: 'EUR'}], source: 'EODHD', positions: {'AMD.US': '200'},
      position_valuations: {'AMD.US': {price: '240', price_date: '2026-01-02', price_forward_filled: true,
        local_value: '240', local_currency: 'USD', value: '200', currency: 'EUR',
        market_cutoff: {scheduled_at: '2026-01-02T16:00:00-05:00', calendar: 'EUA · sessão regular de referência NYSE',
          timezone: 'America/New_York', shortened: false},
        fx: {pair: 'EURUSD', date: '2026-01-02', rate: '1.2', forward_filled: true}}},
    }});
    return route.fulfill({json: {data: []}});
  });
  await page.goto('/portfolio?account=demo&currency=EUR');
  const prices = page.getByText('Datas das cotações por posição');
  await prices.click();
  const priceSummary = page.locator('details').filter({has: prices});
  await expect(priceSummary.getByRole('listitem')).toContainText('AMD.US');
  await expect(priceSummary.locator('time[datetime="2026-01-02"]')).toBeVisible();
  await expect(priceSummary.getByText('21:00', {exact: true})).toBeVisible();
  await page.getByRole('navigation', {name: 'Secções da carteira'}).getByRole('link', {name: 'Posições', exact: true}).click();
  await page.getByLabel('Detalhes de AMD.US').click();
  const detail = page.locator('.position-valuation-details');
  await expect(detail.getByText('Valor em USD')).toBeVisible();
  await expect(detail.getByText('Valor convertido em EUR')).toBeVisible();
  await expect(detail.getByText('Horário de referência do mercado')).toBeVisible();
  await expect(detail.getByText(/1,2 USD por EUR/)).toBeVisible();
  await page.getByRole('button', {name: 'Ocultar valores'}).click();
  await expect(detail.getByText(/1,2 USD por EUR/)).toHaveCount(0);
});

test('missing valuation prices list the dated last complete weights', async ({page}) => {
  await page.route('**/api/v1/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/portfolios')) return route.fulfill({json: [{id: 'demo', name: 'Demonstração'}]});
    if (path.endsWith('/positions')) return route.fulfill({json: {'AMD.US': {quantity: '1', cost: '223.47', currency: 'USD'}}});
    if (path.endsWith('/history')) return route.fulfill({status: 503, json: {detail: 'Cobertura incompleta'}});
    if (path.endsWith('/valuation-coverage')) return route.fulfill({json: {
      as_of: '2026-01-12', last_complete: '2026-01-09', fx_error: null,
      missing: [{instrument: 'AMD.US', reason: 'Cotação demasiado antiga', last_known_weight: '0.25'}],
    }});
    return route.fulfill({json: {data: []}});
  });
  await page.goto('/portfolio?account=demo');
  const coverage = page.getByRole('region', {name: 'Cobertura da avaliação'});
  await expect(coverage.locator('time')).toHaveAttribute('datetime', '2026-01-09');
  await expect(coverage.getByRole('listitem')).toContainText(/AMD.US.*25\s*%/);
  await page.getByRole('button', {name: 'Ocultar valores'}).click();
  await expect(coverage.getByRole('listitem')).toContainText('••••');
});

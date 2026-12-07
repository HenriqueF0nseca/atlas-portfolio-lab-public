import {expect, test} from '@playwright/test';

test('GBP valuation persists across reload and names the reference pair', async ({page}) => {
  await page.route('**/api/v1/**', route => {
    const path = new URL(route.request().url());
    if (path.pathname.endsWith('/portfolios')) return route.fulfill({json: [{id: 'demo', name: 'Demonstração'}]});
    if (path.pathname.endsWith('/positions')) return route.fulfill({json: {}});
    if (path.pathname.endsWith('/transactions/page')) return route.fulfill({json: {data: [], next_cursor: null}});
    if (path.pathname.endsWith('/history')) {
      const gbp = path.searchParams.get('currency') === 'GBP';
      const fx = {pair: 'USDGBP', date: '2026-07-13', rate: '0.64', forward_filled: false};
      return route.fulfill({json: {data: [{date: '2026-07-13', value: gbp ? '160' : '250', ...(gbp ? {fx} : {})}],
        source: gbp ? 'EODHD + BCE · taxas de referência' : 'EODHD'}});
    }
    return route.fulfill({json: {data: []}});
  });
  await page.goto('/portfolio?account=demo');
  const currency = page.getByRole('combobox', {name: 'Moeda de avaliação', exact: true});
  await currency.selectOption('GBP');
  await expect(page).toHaveURL(/currency=GBP/);
  await expect(page.locator('.portfolio-value')).toContainText(/160,00/);
  await expect(page.getByText(/USD\/GBP · taxa de/)).toBeVisible();
  await expect(page.getByRole('button', {name: 'Intradiário', exact: true})).toHaveCount(0);
  await page.reload();
  await expect(currency).toHaveValue('GBP');
});

for (const scenario of [
  {page: '/portfolio?account=demo', path: '/portfolios/demo/history', scope: '#resumo', loading: 'A obter avaliação…',
    empty: 'Sem série de desempenho no período.', body: {data: [], source: 'FIXTURE FICTÍCIA'}},
  {page: '/performance?account=demo', path: '/portfolios/demo/history', loading: 'A obter avaliação…',
    empty: 'Sem avaliações para esta conta no período.', body: {data: [], source: 'FIXTURE FICTÍCIA'}},
  {page: '/watchlist', path: '/watchlist', loading: 'A obter watchlist…',
    empty: 'Ainda não adicionaste ativos à watchlist.', body: []},
  {page: '/movements?account=demo', path: '/portfolios/demo/transactions', loading: 'A obter movimentos…',
    empty: 'Sem movimentos registados neste ano.', body: []},
]) {
  test(`recover from a temporary failure on ${scenario.page}`, async ({page}) => {
    let attempts = 0;
    let failFirst: () => void = () => {};
    const hold = new Promise<void>(resolve => {failFirst = resolve;});
    await page.route('**/api/v1/**', async route => {
      const pathname = new URL(route.request().url()).pathname.replace('/api/v1', '');
      if (pathname === scenario.path) {
        if (++attempts === 1) {
          await hold;
          return route.fulfill({status: 503, json: {detail: 'Serviço de teste indisponível.'}});
        }
        return route.fulfill({json: scenario.body});
      }
      if (pathname === '/portfolios') return route.fulfill({json: [{id: 'demo', name: 'Demonstração'}]});
      if (pathname.endsWith('/cash-balances')) return route.fulfill({json: {data: [], statements: []}});
      if (pathname.endsWith('/dividend-payments')) return route.fulfill({json: {data: []}});
      if (pathname.endsWith('/positions')) return route.fulfill({json: {}});
      if (pathname.endsWith('/transactions/page')) return route.fulfill({json: {data: [], next_cursor: null}});
      return route.fulfill({json: []});
    });
    await page.goto(scenario.page);
    const area = page.locator(scenario.scope ?? 'main');
    try {
      await expect(area.getByText(scenario.loading, {exact: true})).toBeVisible();
    } finally {
      failFirst();
    }
    await expect(area.getByRole('alert').filter({hasText: 'Serviço de teste indisponível.'})).toBeVisible();
    await area.getByRole('button', {name: 'Tentar novamente', exact: true}).click();
    await expect(area.getByText(scenario.empty, {exact: true})).toBeVisible();
    expect(attempts).toBe(2);
  });
}

test('retries temporary price failures without changing the selected asset', async ({page}) => {
  let attempts = 0;
  await page.route('**/api/v1/instruments/RETRY.US', route => route.fulfill({json: {
    id: 'RETRY.US', name: 'Ativo fictício', currency: 'USD', exchange: 'US',
  }}));
  await page.route('**/api/v1/instruments/RETRY.US/prices', route => ++attempts === 1
    ? route.fulfill({status: 503, json: {detail: 'Fonte temporariamente indisponível.'}})
    : route.fulfill({json: {data: [], source: 'FIXTURE FICTÍCIA'}}));
  await page.goto('/instruments/RETRY.US');
  const history = page.locator('.instrument-history');
  await expect(history.getByRole('alert')).toContainText('Fonte temporariamente indisponível.');
  await history.getByRole('button', {name: 'Tentar novamente'}).click();
  await expect(history.getByText('Sem preços no intervalo.')).toBeVisible();
  expect(attempts).toBe(2);
});

test('retries the dividend calendar and distinguishes an empty response', async ({page}) => {
  let attempts = 0;
  await page.route('**/api/v1/portfolios/demo/dividends?*', route => ++attempts === 1
    ? route.fulfill({status: 503, json: {detail: 'Calendário temporariamente indisponível.'}})
    : route.fulfill({json: {data: [], monthly: {}, unavailable: [], source: 'FIXTURE FICTÍCIA', stale: false}}));
  await page.goto('/dividends?account=demo&view=history');
  await expect(page.getByRole('alert').filter({hasText: 'Calendário temporariamente indisponível.'})).toBeVisible();
  await page.getByRole('button', {name: 'Tentar novamente'}).click();
  await expect(page.getByText('Sem eventos disponíveis para o período.')).toBeVisible();
  expect(attempts).toBe(2);
});

test('currency change reports missing FX without reusing a USD value', async ({page}) => {
  await page.route('**/api/v1/portfolios', route => route.fulfill({json: [{id: 'demo', name: 'Demonstração'}]}));
  await page.route('**/api/v1/portfolios/demo/history?*', route => {
    const currency = new URL(route.request().url()).searchParams.get('currency');
    return currency === 'EUR'
      ? route.fulfill({status: 422, json: {detail: 'Falta a taxa EUR/USD para a avaliação.'}})
      : route.fulfill({json: {data: [{date: '2026-01-05', value: '1234'}], source: 'FIXTURE FICTÍCIA'}});
  });
  await page.route('**/api/v1/portfolios/demo/valuation-coverage?*', route => route.fulfill({json: {
    as_of: '2026-01-05', last_complete: null, missing: [], fx_error: 'Falta EUR/USD',
  }}));
  await page.goto('/portfolio?account=demo');
  await expect(page.locator('.portfolio-value')).toContainText('1234');
  await page.getByRole('combobox', {name: 'Moeda de avaliação', exact: true}).selectOption('EUR');
  await expect(page.getByText('Falta a taxa EUR/USD para a avaliação.')).toBeVisible();
  await expect(page.locator('.portfolio-value')).not.toContainText('1234');
  await expect(page.getByRole('region', {name: 'Cobertura da avaliação'})).toContainText('Câmbio em falta');
});

test('historical ETF exposure leaves earlier dates unclassified and retries after an outage', async ({page}) => {
  let fail = true;
  const firstSnapshot = '2026-07-18';
  await page.route('**/api/v1/portfolios/demo/history?*', route => {
    const day = new URL(route.request().url()).searchParams.get('end');
    return fail ? route.fulfill({status: 503, json: {detail: 'Avaliação de teste indisponível.'}}) :
      route.fulfill({json: {data: [{date: day, value: '100'}], positions: {'FUND.XETRA': '100'}, source: 'FIXTURE FICTÍCIA'}});
  });
  await page.route('**/api/v1/portfolios/demo/positions?*', route => route.fulfill({json: {
    'FUND.XETRA': {currency: 'EUR', kind: 'ETF'},
  }}));
  await page.route('**/api/v1/portfolios/demo/allocation-profiles?*', route => {
    const day = new URL(route.request().url()).searchParams.get('as_of') ?? '';
    return route.fulfill({json: {
      profiles: day < firstSnapshot ? {} : {
        'FUND.XETRA': {kind: 'ETF', observed_on: firstSnapshot, holdings: [{ticker: 'PART.US', weight: '100'}]},
      },
      listings: {'PART.US': {currency: 'USD', kind: 'Common Stock'}},
      stale: [], unavailable: day < firstSnapshot ? ['FUND.XETRA'] : [], source: 'FIXTURE FICTÍCIA',
    }});
  });
  await page.goto('/analysis?account=demo&as_of=2026-07-10');
  await expect(page.getByRole('alert').filter({hasText: 'Avaliação de teste indisponível.'})).toBeVisible();
  fail = false;
  await page.locator('#atribuicao').getByRole('button', {name: 'Tentar novamente'}).click();
  await page.getByLabel('Agrupar por').selectOption('holdings');
  await expect(page.getByRole('button', {name: 'Sem classificação', exact: true})).toBeVisible();
  await expect(page.getByRole('button', {name: 'PART.US', exact: true})).toHaveCount(0);
  await page.getByLabel('Data da análise').fill(firstSnapshot);
  await expect(page.getByRole('button', {name: 'PART.US', exact: true})).toBeVisible();
  await page.goBack();
  await expect(page.getByLabel('Data da análise')).toHaveValue('2026-07-10');
  await expect(page.getByRole('button', {name: 'Sem classificação', exact: true})).toBeVisible();
});

for (const timezoneId of ['Europe/Lisbon', 'America/New_York']) {
  test.describe(timezoneId, () => {
    test.use({timezoneId});
    test('keeps the valuation date and shows the same Lisbon close', async ({page}) => {
      await page.route('**/api/v1/portfolios/demo/history?*', route => route.fulfill({json: {
        data: [{date: '2026-07-10', value: '123'}], positions: {'TEST.US': '123'}, source: 'FIXTURE FICTÍCIA',
      }}));
      await page.route('**/api/v1/portfolios/demo/positions?*', route => route.fulfill({json: {
        'TEST.US': {quantity: '1', cost: '100', currency: 'USD'},
      }}));
      await page.route('**/api/v1/instruments/TEST.US', route => route.fulfill({json: {
        id: 'TEST.US', name: 'Listing fictício', exchange: 'US', currency: 'USD',
        market_session: {timezone: 'America/New_York', opens_at: '2026-07-10T09:30:00-04:00',
          closes_at: '2026-07-10T16:00:00-04:00', status: 'closed'},
      }}));
      await page.goto('/analysis?account=demo&as_of=2026-07-10');
      await expect(page.getByLabel('Data da análise')).toHaveValue('2026-07-10');
      await expect(page.getByText('123,00', {exact: false}).first()).toBeVisible();
      await page.goto('/instruments/TEST.US?account=demo&view=details');
      await page.getByText('Mercado e fontes', {exact: true}).click();
      await expect(page.getByText('America/New_York', {exact: true})).toBeVisible();
      await expect(page.locator('time[datetime="2026-07-10T16:00:00-04:00"]')).toHaveText('21:00');
    });
  });
}

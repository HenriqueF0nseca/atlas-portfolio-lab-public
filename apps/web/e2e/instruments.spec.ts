import {expect, test} from '@playwright/test';

test('a provider outage offers a shorter query and labels cached closes', async ({page}) => {
  const path = '**/api/v1/instruments/MCD.US';
  await page.clock.setFixedTime(new Date('2026-12-08T12:00:00Z'));
  await page.route(path, route => route.fulfill({json: {id: 'MCD.US', name: 'McDonald’s Corporation', currency: 'USD'}}));
  await page.route(path + '/quote', route => route.fulfill({json: {data: []}}));
  await page.route('**/api/v1/watchlist', route => route.fulfill({json: []}));
  await page.route(path + '/prices*', route => {
    const url = new URL(route.request().url());
    if (!url.search) return route.fulfill({status: 503,
      json: {detail: 'O fornecedor está temporariamente indisponível.', code: 'unavailable'}});
    expect(url.searchParams.get('start')).toBe('2026-11-08');
    expect(url.searchParams.get('end')).toBe('2026-12-08');
    return route.fulfill({json: {
      source: 'FIXTURE', stale: true, warning: 'A mostrar os fechos já guardados.',
      coverage: {first: '2026-12-03', last: '2026-12-04', requested_start: '2026-11-08', partial: true, gaps: [],
        start_status: 'partial_cache', missing_sessions: ['2026-12-07'], missing_after_last: 1},
      data: [{date: '2026-12-03', close: '100'}, {date: '2026-12-04', close: '103'}],
    }});
  });
  await page.goto('/instruments/MCD.US');
  const historyAlert = page.locator('.instrument-history').getByRole('alert');
  await expect(historyAlert).toContainText('Histórico indisponível');
  await page.getByRole('button', {name: 'Consultar o último mês'}).click();
  await expect(page.getByRole('img', {name: 'Histórico em USD, 2 observações'})).toBeVisible();
  await expect(page.getByLabel('Cobertura do histórico').locator('time')).toHaveCount(2);
  await expect(page.getByText('Histórico parcial', {exact: true})).toBeVisible();
  await expect(page.getByText('Último intervalo guardado tem cobertura parcial.')).toBeVisible();
  await expect(page.getByText('1 sessão após o último fecho.')).toBeVisible();
  await expect(page.getByText('nas observações disponíveis')).toBeVisible();
  await expect(historyAlert).toHaveCount(0);
});

test('sampled quotes refresh after one minute and keep the last observations on failure', async ({page}) => {
  const path = '**/api/v1/instruments/SAMPLED.US';
  let requests = 0;
  await page.clock.install();
  await page.route(path, route => route.fulfill({json: {id: 'SAMPLED.US', name: 'Ativo fictício', currency: 'USD'}}));
  await page.route(path + '/quote', route => route.fulfill({json: {data: []}}));
  await page.route('**/api/v1/watchlist', route => route.fulfill({json: []}));
  await page.route(path + '/intraday', route => {
    requests++;
    return requests === 1 ? route.fulfill({json: {sampled: true, source: 'FIXTURE', currency: 'USD',
      data: [{date: '2026-01-02T15:00:00Z', close: '100'}, {date: '2026-01-02T15:01:00Z', close: '101'}]}}) :
      route.fulfill({status: 503, json: {detail: 'Fornecedor indisponível'}});
  });
  await page.goto('/instruments/SAMPLED.US?view=intraday');
  const chart = page.getByRole('img', {name: 'Histórico em USD, 2 observações'});
  await expect(chart).toBeVisible();
  await page.clock.fastForward(61_000);
  await expect(page.getByText('Atualização indisponível. A mostrar as últimas observações disponíveis.')).toBeVisible();
  await expect(chart).toBeVisible();
  expect(requests).toBe(2);
});

test('price ranges show the observed sessions and original currency even on an adjusted chart', async ({page}) => {
  const path = '**/api/v1/instruments/RANGE.US';
  await page.route(path, route => route.fulfill({json: {
    id: 'RANGE.US', name: 'Ativo fictício', exchange: 'US', currency: 'USD',
    market_session: {status: 'closed', timezone: 'America/New_York'},
  }}));
  await page.route(path + '/prices', route => route.fulfill({json: {
    data: [{date: '2026-01-02', close: '100', adjusted_close: '68'}, {date: '2026-02-02', close: '120', adjusted_close: '75'}],
    source: 'TEST ONLY', ranges: {
      session: {date: '2026-02-02', low: '115', high: '124'},
      trailing: {low: '94', high: '124', from: '2026-01-02', through: '2026-02-02', observations: 2, partial: true},
    },
  }}));
  await page.route(path + '/quote', route => route.fulfill({json: {
    currency: 'USD', source: 'TEST ONLY', delay: 'Fecho', session: {status: 'closed', quote_state: 'at_close'},
    data: [{price: '120', as_of: '2026-02-02T21:00:00Z'}],
  }}));
  await page.route('**/api/v1/watchlist', route => route.fulfill({json: []}));
  await page.goto('/instruments/RANGE.US');
  await expect(page.getByText(/\+20\s*%/)).toBeVisible();
  const plot = page.getByRole('img', {name: 'Histórico em USD, 2 observações'});
  await plot.press('Shift+ArrowLeft');
  const selection = page.getByRole('status', {name: 'Intervalo selecionado'});
  await expect(selection).toContainText(/-20,00.*-16,67\s*%/);
  await plot.press('Escape');
  await expect(page.getByRole('combobox', {name: 'Tipo de fecho'})).toBeHidden();
  await expect(page.getByRole('img', {name: 'Histórico em USD, 2 observações'})).toBeVisible();
  await expect(page.getByRole('button', {name: 'Dados do ativo'})).toBeInViewport();
  await expect(page.getByRole('region', {name: 'Última cotação'}).getByText(/120,00/)).toBeVisible();
  await expect(page.getByRole('region', {name: 'Última cotação'}).getByText(/TEST ONLY.*Fecho/)).toBeVisible();
  await page.screenshot({path: test.info().outputPath('grafico-ativo.png'), style: 'nextjs-portal {display:none}'});
  await page.getByText('Opções do gráfico e dados de fecho', {exact: true}).click();
  const ranges = page.getByRole('region', {name: 'Amplitude de preço'});
  await expect(ranges).toContainText(/115,00.*124,00/);
  await expect(ranges).toContainText('America/New_York');
  await expect(ranges).toContainText('52 semanas · Cobertura parcial');
  await expect(ranges).toContainText('2 sessões com extremos');
  await expect(ranges.locator('time[datetime="2026-01-02"]')).toBeVisible();
  await page.getByRole('combobox', {name: 'Tipo de fecho'}).selectOption('adjusted');
  await expect(ranges).toContainText(/94,00.*124,00/);
});

test('instrument views restore from the address and preserve portfolio context', async ({page}) => {
  const path = '**/api/v1/instruments/TEST.US';
  await page.route(path, route => route.fulfill({
    json: {id: 'TEST.US', name: 'Ativo de teste', exchange: 'US', currency: 'USD'},
  }));
  await page.route(path + '/quote', route => route.fulfill({json: {data: []}}));
  await page.route(path + '/intraday', route => route.fulfill({json: {data: [], currency: 'USD'}}));
  await page.route('**/api/v1/watchlist', route => route.fulfill({json: []}));
  let historyRequests = 0;
  await page.route(path + '/prices', route => {
    historyRequests += 1;
    return route.fulfill({json: {data: []}});
  });

  await page.goto('/instruments/TEST.US?account=demo&currency=EUR&view=details');
  await expect(page.getByRole('heading', {name: 'Ativo de teste'})).toBeVisible();
  await expect(page.getByText('Mercado e fontes', {exact: true})).toBeVisible();
  await expect(page.getByText('Sem cotação disponível.')).toBeVisible();
  await expect(page.getByRole('link', {name: '← Carteira'})).toHaveAttribute('href', '/portfolio?account=demo&currency=EUR');
  expect(historyRequests).toBe(0);

  await page.getByRole('button', {name: 'Intradiário', exact: true}).click();
  await expect(page).toHaveURL(/account=demo&currency=EUR&view=intraday$/);
  await expect(page.getByText('Sem observações intradiárias disponíveis nos últimos sete dias.')).toBeVisible();
  await page.goBack();
  await expect(page.getByRole('button', {name: 'Dados do ativo', pressed: true})).toBeVisible();

  await page.getByRole('button', {name: 'Histórico', exact: true}).click();
  await expect(page).toHaveURL(/account=demo&currency=EUR$/);
  await expect(page.getByText('Sem preços no intervalo.')).toBeVisible();
  await page.getByText('Opções do gráfico e dados de fecho', {exact: true}).click();
  const closeType = page.getByRole('combobox', {name: 'Tipo de fecho', exact: true});
  await closeType.selectOption('adjusted');
  await expect(closeType).toHaveValue('adjusted');
  expect(historyRequests).toBe(1);
});

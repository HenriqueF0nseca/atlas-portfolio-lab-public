import {test,expect} from '@playwright/test';
test('seed, honest outage and complete navigation', async ({page}) => {
  await page.goto('/portfolio');
  await expect(page.getByText('Compra fictícia inicial:', {exact: false})).toBeVisible();
  await expect(page.locator('.error[role=alert]')).toContainText('EODHD_API_KEY');
  await page.getByRole('navigation', {name: 'Secções da carteira'})
    .getByRole('link', {name: 'Transações', exact: true}).click();
  await page.getByRole('link', {name: 'Ver transações', exact: true}).click();
  await expect(page.getByText('Fictícia', {exact: true})).toBeVisible();

  const supplemental = /\/api\/v1\/(?:portfolios\/(?:demo|aggregated)\/(?:allocation-profiles|dividend-projection|dividends|dividend-payments|cash-balances|total-performance)|watchlist|market-health)(?:\?|$)/;
  await page.route(supplemental, route => route.fulfill({status: 503, json: {detail: 'Consulta auxiliar indisponível no teste.'}}));
  for (const route of ['analysis', 'performance', 'dividends', 'watchlist', 'settings']) {
    await page.goto('/' + route);
    await expect(page.getByRole('heading', {level: 1})).toBeVisible();
  }

  await page.keyboard.press('Control+k');
  await expect(page).toHaveURL(/search/);
  await page.route('**/api/v1/instruments/search?*', route => route.fulfill({
    status: 503,
    json: {detail: 'Configure EODHD_API_KEY no servidor para obter dados reais.'},
  }));
  await page.getByRole('textbox', {name: 'Pesquisar ativos'}).fill('External');
  await expect(page.locator('.error[role=alert]')).toContainText('EODHD_API_KEY');
  await page.goto('/instruments/AMD.US');
  await expect(page.getByRole('heading', {name: 'Advanced Micro Devices'})).toBeVisible();
  await expect(page.locator('.error[role=alert]')).toContainText('EODHD_API_KEY');
});
test('provider search can navigate outside portfolio (mocked API)',async({page})=>{await page.route('**/api/v1/instruments/search?*',r=>r.fulfill({json:{data:[{id:'EXTERNAL.XETRA',name:'Artificial test instrument',currency:'EUR',exchange:'XETRA'}],source:'TEST ONLY'}}));await page.route('**/api/v1/instruments/EXTERNAL.XETRA',r=>r.fulfill({json:{id:'EXTERNAL.XETRA',name:'Artificial test instrument',currency:'EUR',exchange:'XETRA'}}));await page.route('**/api/v1/instruments/EXTERNAL.XETRA/prices',r=>r.fulfill({status:503,json:{detail:'Test outage'}}));await page.goto('/search');await page.getByRole('textbox').fill('External');await page.getByRole('link',{name:/EXTERNAL.XETRA/}).click();await expect(page).toHaveURL(/EXTERNAL.XETRA/);await expect(page.getByRole('heading',{name:'Artificial test instrument'})).toBeVisible();await expect(page.locator('.error[role=alert]')).toContainText('Test outage');await page.goBack();await expect(page).toHaveURL(/search/);});
test('EOD chart shows provenance and separates raw/adjusted (mocked API)', async ({page}) => {
  const asset = '**/api/v1/instruments/AMD.US';
  await page.route(asset, route => route.fulfill({json: {
    id: 'AMD.US', name: 'Advanced Micro Devices', currency: 'USD', exchange: 'US',
  }}));
  await page.route(asset + '/prices', route => route.fulfill({json: {
    data: [
      {date: '2026-01-02', open: '100', high: '103', low: '99', close: '102', adjusted_close: '101'},
      {date: '2026-01-05', open: '102', high: '105', low: '101', close: '104', adjusted_close: '103'},
    ],
    source: 'ARTIFICIAL TEST FIXTURE', as_of: '2026-01-05', fetched_at: '2026-01-06T00:00:00Z', cached: true, stale: false,
  }}));
  await page.goto('/instruments/AMD.US');
  await expect(page.getByRole('img', {name: 'Histórico em USD, 2 observações'})).toBeVisible();
  await expect(page.getByText('ARTIFICIAL TEST FIXTURE', {exact: false}).first()).toBeVisible();
  await page.getByText('Opções do gráfico e dados de fecho', {exact: true}).click();
  await expect(page.getByText(/Fonte: ARTIFICIAL TEST FIXTURE/)).toContainText('2026-01-05');
  await page.getByText('Observações EOD e adjusted close', {exact: true}).click();
  const closes = page.getByRole('region', {name: 'Tabela dos fechos diários'});
  await expect(closes.getByRole('columnheader', {name: 'Raw close'})).toBeVisible();
  const row = closes.getByRole('row', {name: /2026-01-02/});
  await expect(row.getByRole('cell').nth(0)).toHaveText('102');
  await expect(row.getByRole('cell').nth(1)).toHaveText('101');
});

import {expect, test} from '@playwright/test';

test('dividends open on monthly bars and a timeline, and keep net receipts separate from gross announcements', async ({page}) => {
  const year = new Date().getUTCFullYear();
  await page.clock.setFixedTime(new Date(Date.UTC(year, 5, 15, 12)));
  await page.route('**/api/v1/portfolios', route => route.fulfill({json: [{id: 'demo', name: 'Demonstração'}]}));
  await page.route('**/api/v1/instruments/metadata?*', route => route.fulfill({json: {data: {}}}));
  await page.route('**/api/v1/portfolios/demo/dividend-payments?*', route => route.fulfill({json: {data: [
    {id: 'p1', payment_date: `${year}-06-02`, instrument_id: 'TEST.US', received_amount: '3.62', currency: 'USD'},
    {id: 'p2', payment_date: `${year}-05-03`, instrument_id: 'OTHER.US', received_amount: '9', currency: 'USD'},
  ]}}));
  await page.route('**/api/v1/portfolios/demo/dividend-projection?include_metrics=true', route => route.fulfill({json: {
    scheduled: [
      {instrument: 'FUND.TEST', payment_date: `${year}-06-21`, ex_date: `${year}-06-10`, amount: '7.01', currency: 'USD', quantity: '2'},
      {instrument: 'EU.TEST', payment_date: `${year + 1}-01-05`, ex_date: `${year}-12-28`, amount: '5', currency: 'EUR'},
    ],
  }}));
  await page.goto('/dividends?account=demo');
  const dashboard = page.getByRole('region', {name: 'Painel de dividendos'});
  const chart = dashboard.getByRole('group', {name: 'Dividendos por mês'});
  const timeline = dashboard.getByRole('region', {name: 'Pagamentos de dividendos'});
  await expect(chart.getByRole('button')).toHaveCount(12);
  await expect(timeline.getByText('FUND.TEST')).toBeVisible();
  await expect(timeline.getByText('TEST.US', {exact: true})).toBeVisible();
  await expect(chart.getByRole('button', {name: /junho/i})).toHaveAccessibleName(/3,62.*7,01/);
  expect(await dashboard.evaluate(panel => panel.scrollWidth <= panel.clientWidth)).toBe(true);
  await page.screenshot({path: test.info().outputPath('dividendos-claro.png'), fullPage: true, style: 'nextjs-portal {display:none}'});
  await page.evaluate(() => localStorage.setItem('atlas.theme', 'dark'));
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect(timeline.getByText('FUND.TEST')).toBeVisible();
  await page.screenshot({path: test.info().outputPath('dividendos-escuro.png'), fullPage: true, style: 'nextjs-portal {display:none}'});
  await chart.getByRole('button', {name: /maio/i}).click();
  await expect(timeline.getByText('FUND.TEST')).toHaveCount(0);
  await expect(timeline.getByText('OTHER.US')).toBeVisible();
  await page.goBack();
  await expect(timeline.getByText('FUND.TEST')).toBeVisible();
  await dashboard.getByRole('button', {name: 'Previsão', exact: true}).click();
  await dashboard.getByRole('combobox', {name: 'Moeda do gráfico'}).selectOption('EUR');
  await expect(timeline.getByText('EU.TEST')).toBeVisible();
  await expect(timeline.getByText('FUND.TEST')).toHaveCount(0);
  await dashboard.getByRole('button', {name: 'Histórico', exact: true}).click();
  await expect(dashboard.getByRole('group', {name: 'Dividendos por ano'}).getByRole('button')).toHaveCount(10);
  await dashboard.getByRole('button', {name: 'Calendário', exact: true}).click();
  await expect(page.getByRole('region', {name: 'Calendário de pagamentos'})).toBeVisible();
});

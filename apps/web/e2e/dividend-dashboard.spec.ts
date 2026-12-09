import {expect, test} from '@playwright/test';

test('dividends open on monthly bars and a timeline, and keep net receipts separate from gross announcements', async ({page}) => {
  const year = new Date().getUTCFullYear();
  await page.clock.setFixedTime(new Date(Date.UTC(year, 5, 15, 12)));
  await page.route('**/api/v1/portfolios', route => route.fulfill({json: [{id: 'demo', name: 'Demonstração'}]}));
  await page.route('**/api/v1/instruments/metadata?*', route => route.fulfill({json: {data: {'TEST.US': {name: 'Empresa de teste'}}}}));
  await page.route('**/api/v1/portfolios/demo/dividend-payments?*', route => route.fulfill({json: {data: [
    {id: 'p1', payment_date: `${year}-06-02`, instrument_id: 'TEST.US', received_amount: '3.62', currency: 'USD'},
    {id: 'p3', payment_date: `${year}-06-03`, instrument_id: 'TEST.US', received_amount: '1.38', currency: 'USD'},
    {id: 'p2', payment_date: `${year}-05-03`, instrument_id: 'OTHER.US', received_amount: '9', currency: 'USD'},
  ]}}));
  await page.route('**/api/v1/portfolios/demo/dividends?*', route => route.fulfill({json: {data: [{
    instrument: 'TEST.US', event_key: 'confirmed', quantity: '5',
    payment_records: [{id: 'p1'}, {id: 'p3'}],
  }]}}));
  await page.route('**/api/v1/portfolios/demo/dividend-projection?include_metrics=true', route => route.fulfill({json: {
    data: [{instrument: 'EU.TEST', currency: 'EUR', annual_estimate: '12.34'}],
    totals: {EUR: '12.34'}, incomplete: ['OTHER.US'],
    scheduled: [
      {instrument: 'FUND.TEST', payment_date: `${year}-06-21`, ex_date: `${year}-06-10`, amount: '7.01', currency: 'USD', quantity: '2'},
      {instrument: 'TEST.US', payment_date: `${year}-06-25`, ex_date: `${year}-06-11`, amount: null, currency: 'USD'},
      {instrument: 'EU.TEST', payment_date: `${year + 1}-01-05`, ex_date: `${year}-12-28`, amount: '5', currency: 'EUR'},
    ],
  }}));
  await page.goto('/dividends?account=demo');
  const dashboard = page.getByRole('region', {name: 'Painel de dividendos'});
  const chart = dashboard.getByRole('group', {name: 'Dividendos por mês'});
  const timeline = dashboard.getByRole('region', {name: 'Pagamentos de dividendos'});
  await expect(chart.getByRole('button')).toHaveCount(12);
  const snapshot = dashboard.getByRole('region', {name: 'Este mês em dividendos'});
  await expect(snapshot).toContainText(/Recebido.*5,00/);
  await expect(snapshot).toContainText(/Próximo pagamento anunciado.*FUND.TEST/);
  await expect(timeline.getByText('FUND.TEST')).toBeVisible();
  const june = chart.getByRole('button', {name: /junho/i});
  await expect(june).toHaveAccessibleName(/5,00.*7,01/);
  const group = timeline.getByRole('listitem').filter({hasText: 'TEST.US'});
  await expect(group).toHaveCount(2);
  const paid = group.filter({hasText: 'Recebido'});
  await expect(paid.getByRole('link', {name: 'Empresa de teste'})).toBeVisible();
  await expect(paid).toContainText('5 ações elegíveis');
  await expect(paid).toContainText(/5,00/);
  await expect(group.filter({hasText: 'Anunciado'})).toContainText('Por confirmar');
  await june.hover();
  await expect(dashboard.getByRole('tooltip')).toContainText(/Empresa de teste.*5,00/);
  await expect(dashboard.getByRole('tooltip')).not.toContainText('FUND.TEST');
  await june.press('Escape');
  await expect(dashboard.getByRole('tooltip')).toHaveCount(0);
  expect(await dashboard.evaluate(panel => panel.scrollWidth <= panel.clientWidth)).toBe(true);
  await page.screenshot({path: test.info().outputPath('dividendos-claro.png'), fullPage: true, style: 'nextjs-portal {display:none}'});
  await page.getByRole('button', {name: 'Modo escuro', exact: true}).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect(timeline.getByText('FUND.TEST')).toBeVisible();
  await page.screenshot({path: test.info().outputPath('dividendos-escuro.png'), fullPage: true, style: 'nextjs-portal {display:none}'});
  await chart.getByRole('button', {name: /maio/i}).click();
  const monthTotals = dashboard.getByRole('region', {name: 'Totais por ativo no mês selecionado'});
  await expect(monthTotals).toContainText(/OTHER\.US.*Recebido líquido.*9,00/);
  await expect(monthTotals).not.toContainText('FUND.TEST');
  await expect(timeline.getByText('FUND.TEST')).toHaveCount(0);
  await expect(timeline.getByText('OTHER.US')).toBeVisible();
  await page.goBack();
  await expect(timeline.getByText('FUND.TEST')).toBeVisible();
  await dashboard.getByRole('button', {name: 'Previsão', exact: true}).click();
  await dashboard.getByRole('combobox', {name: 'Moeda do gráfico'}).selectOption('EUR');
  const forecast = dashboard.getByRole('region', {name: 'Estimativa a 12 meses por ativo'});
  await expect(forecast).toContainText(/EU.TEST.*12,34/);
  await expect(forecast).toContainText('Histórico parcial · OTHER.US.');
  await expect(timeline.getByText('EU.TEST')).toBeVisible();
  await expect(timeline.getByText('FUND.TEST')).toHaveCount(0);
  await dashboard.getByRole('button', {name: 'Histórico', exact: true}).click();
  await expect(dashboard.getByRole('group', {name: 'Dividendos por ano'}).getByRole('button')).toHaveCount(10);
  await dashboard.getByRole('button', {name: 'Calendário', exact: true}).click();
  await expect(page.getByRole('region', {name: 'Calendário de pagamentos'})).toBeVisible();
});

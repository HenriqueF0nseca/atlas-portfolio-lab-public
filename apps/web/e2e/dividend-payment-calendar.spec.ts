import {expect, test} from '@playwright/test';

test('opens on a payment calendar with received and announced amounts already visible', async ({page}) => {
  const now = new Date();
  await page.clock.setFixedTime(new Date(Date.UTC(now.getUTCFullYear(), 11, 12, 12)));
  const year = now.getUTCFullYear();
  await page.route('**/api/v1/portfolios', route => route.fulfill({json: [{id: 'demo', name: 'Demonstração'}]}));
  await page.route('**/api/v1/portfolios/demo/dividend-payments?*', route => route.fulfill({json: {
    data: [{id: 'p1', payment_date: `${year}-12-02`, instrument_id: 'TEST.US', received_amount: '3.62', currency: 'USD'}],
  }}));
  await page.route('**/api/v1/portfolios/demo/dividend-projection', route => route.fulfill({json: {
    scheduled: [
      {instrument: 'FUND.TEST', payment_date: `${year}-12-21`, ex_date: `${year}-12-10`, amount: '7.01', currency: 'EUR',
        quantity: '3.5', quantity_basis: 'eligible_position'},
      {instrument: 'UNDATED.TEST', payment_date: null, ex_date: `${year}-12-23`, amount: null},
      {instrument: 'NEXT.TEST', payment_date: `${year + 1}-01-05`, ex_date: `${year}-12-28`, amount: '5', currency: 'EUR'},
    ],
    revisions: [{instrument: 'FUND.TEST', date: `${year}-12-10`, currency: 'EUR', field: 'payment_date',
      previous: `${year}-12-19`, current: `${year}-12-21`, observed_at: `${year}-12-11T12:00:00Z`}],
  }}));
  await page.goto('/dividends?account=demo&view=calendar');
  const calendar = page.getByRole('region', {name: 'Calendário de pagamentos'});
  const agenda = calendar.getByRole('region', {name: 'Pagamentos do mês'});
  await expect(calendar.getByRole('heading', {name: new RegExp(`dezembro.*${year}`, 'i')})).toBeVisible();
  await expect(agenda.getByRole('listitem').filter({hasText: 'TEST.US'})).toContainText(/Recebido.*3,62/);
  await expect(agenda.getByRole('listitem').filter({hasText: 'FUND.TEST'})).toContainText(/Anunciado.*7,01/);
  await expect(agenda.getByText('Quantidade elegível · 3,5')).toBeVisible();
  await expect(agenda.getByText(/Data revista.*19.*21/)).toBeVisible();
  await calendar.getByText(/Próximos 90 dias · 2 pagamentos/).click();
  await expect(calendar.locator('.upcoming-dividend-agenda').getByText('NEXT.TEST')).toBeVisible();
  await expect(agenda.getByText('UNDATED.TEST')).toHaveCount(0);
  await calendar.getByRole('button', {name: 'Mês seguinte'}).click();
  await expect(agenda.getByText('NEXT.TEST')).toBeVisible();
  await page.goBack();
  await expect(agenda.getByText('FUND.TEST')).toBeVisible();
  expect(await calendar.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await page.screenshot({path: test.info().outputPath('calendario-claro.png'), style: 'nextjs-portal {display:none}'});
  await page.getByRole('button', {name: 'Modo escuro', exact: true}).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect(agenda.getByText('FUND.TEST')).toBeVisible();
  await page.screenshot({path: test.info().outputPath('calendario-escuro.png'), style: 'nextjs-portal {display:none}'});
});

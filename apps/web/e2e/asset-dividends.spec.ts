import {expect, test} from '@playwright/test';

test('asset dividends distinguish declared and recorded amounts in the selected account', async ({page}) => {
  await page.route('**/api/v1/instruments/TEST.US', route => route.fulfill({json: {
    id: 'TEST.US', name: 'Ativo de teste', exchange: 'US', currency: 'USD',
  }}));
  await page.route('**/api/v1/instruments/TEST.US/quote', route => route.fulfill({json: {data: []}}));
  await page.route('**/api/v1/watchlist', route => route.fulfill({json: []}));
  await page.route('**/api/v1/portfolios/demo/instruments/TEST.US/dividends', route => route.fulfill({json: {
    source: 'TEST', stale: false, issues: [], from: '2026-01-01', through: '2026-04-10', projection_start: '2025-04-11',
    data: [{date: '2026-02-01', payment_date: '2026-03-01', currency: 'USD', amount_per_share: '1', quantity: '2.125',
      gross_estimate: '2', received_amount: '1.7', withheld_tax: '0.3'}],
    unmatched_payments: [{id: 'p', payment_date: '2026-04-01', currency: 'EUR', received_amount: '0.8', withheld_tax: null}],
    projection: [{currency: 'USD', quantity: '2', annual_estimate: '4'}],
  }}));
  await page.goto('/instruments/TEST.US?account=demo&view=dividends');
  const history = page.getByRole('region', {name: 'Histórico de dividendos'});
  await expect(history.getByRole('columnheader', {name: 'Líquido recebido'})).toHaveAttribute('scope', 'col');
  await expect(history.getByRole('rowheader')).toHaveCount(1);
  await expect(history.getByRole('columnheader', {name: 'Quantidade elegível'})).toBeVisible();
  await expect(history.getByRole('cell', {name: '2,125'})).toBeVisible();
  await expect(history.getByRole('cell', {name: /1,70/})).toBeVisible();
  await expect(history.getByRole('cell', {name: /0,30/})).toBeVisible();
  await expect(page.getByRole('heading', {name: 'Pagamentos sem evento correspondente'})).toBeVisible();
  await expect(page.getByRole('heading', {name: 'Estimativa anual'})).toBeVisible();
  await page.setViewportSize({width: 640, height: 900});
  await page.addStyleTag({content: 'html { zoom: 2; }'});
  await history.focus();
  await expect(history).toBeFocused();
  await history.press('ArrowRight');
  await expect.poll(() => history.evaluate(node => node.scrollLeft)).toBeGreaterThan(0);
});

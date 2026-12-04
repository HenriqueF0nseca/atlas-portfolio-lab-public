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
    revisions: [{date: '2026-02-01', instrument: 'TEST.US', source: 'TEST', currency: 'USD',
      field: 'amount_per_share', previous: '1.25', current: '1',
      previous_observed_at: '2026-04-08T00:00:00Z', observed_at: '2026-04-10T00:00:00Z'}],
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
  await page.getByText('Revisões do fornecedor', {exact: true}).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByText(/Valor por ação de .*1,25.* para .*1,00.*TEST, observado/)).toBeVisible();
  await page.setViewportSize({width: 640, height: 900});
  await page.addStyleTag({content: 'html { zoom: 2; }'});
  await history.focus();
  await expect(history).toBeFocused();
  await history.press('ArrowRight');
  await expect.poll(() => history.evaluate(node => node.scrollLeft)).toBeGreaterThan(0);
});

test('issuer notice explains the excluded projection and links to the filing', async ({page}) => {
  const filing = 'https://www.sec.gov/Archives/edgar/data/876427/000119312526471010/d125105d8k.htm';
  await page.route('**/api/v1/instruments/MNRO.US', route => route.fulfill({json: {
    id: 'MNRO.US', name: 'Monro, Inc.', exchange: 'US', currency: 'USD',
  }}));
  await page.route('**/api/v1/instruments/MNRO.US/quote', route => route.fulfill({json: {data: []}}));
  await page.route('**/api/v1/watchlist', route => route.fulfill({json: []}));
  await page.route('**/api/v1/portfolios/demo/instruments/MNRO.US/dividends', route => route.fulfill({json: {
    source: 'TEST', stale: false, issues: [], from: '2026-01-01', through: '2026-12-04', projection_start: '2025-12-05',
    data: [], unmatched_payments: [], projection: [],
    issuer_notices: [{instrument: 'MNRO.US', action: 'suspended', published_on: '2026-11-23',
      source_reference: '0001193125-26-471010', source_url: filing}],
  }}));
  await page.goto('/instruments/MNRO.US?account=demo&view=dividends');
  const notice = page.getByRole('region', {name: 'Alterações confirmadas pelos emitentes'});
  await expect(notice).toContainText('Suspensão de dividendos');
  await expect(notice.getByRole('link', {name: 'Comunicado SEC 0001193125-26-471010'})).toHaveAttribute('href', filing);
  await expect(page.getByText('Sem estimativa para a posição atual.')).toBeVisible();
});

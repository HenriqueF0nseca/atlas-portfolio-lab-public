import {expect, test} from '@playwright/test';

test('device notification categories are saved only after confirmation', async ({page, context, browserName}) => {
  test.skip(browserName !== 'chromium', 'Permission automation for this flow uses Chromium.');
  await context.grantPermissions(['notifications']);
  await page.route('**/api/v1/notifications/preferences', route => route.fulfill({json: {payments: false}}));
  await page.route('**/api/v1/notifications', route => route.fulfill({json: {data: []}}));
  await page.goto('/notifications');
  const price = page.getByRole('checkbox', {name: 'Limites de preço'});
  const importErrors = page.getByRole('checkbox', {name: 'Falhas de importação'});
  await expect(price).not.toBeChecked();
  await price.check();
  await importErrors.check();
  await page.getByRole('button', {name: 'Guardar preferências do dispositivo'}).click();
  await expect(page.getByText('Preferências guardadas neste dispositivo.')).toBeVisible();
  await page.reload();
  await expect(price).toBeChecked();
  await expect(importErrors).toBeChecked();
  await expect(page.getByRole('checkbox', {name: 'Dividendos registados'})).not.toBeChecked();
});

test('payment notices opt in, display the ledger link and preserve read state', async ({page}) => {
  let enabled = false;
  let notice: {payment_id: string; instrument_id: string; currency: string; amount: string;
    payment_date: string; created_at: string; read_at: string | null} | undefined;
  await page.route('**/api/v1/notifications/preferences', route => {
    if (route.request().method() === 'PUT') enabled = route.request().postDataJSON().payments;
    return route.fulfill({json: {payments: enabled}});
  });
  await page.route('**/api/v1/notifications/refresh', route => {
    notice ??= {payment_id: 'test-1', instrument_id: 'TEST.US', currency: 'USD', amount: '2.50',
      payment_date: '2026-02-01', created_at: '2026-02-01T12:00:00Z', read_at: null};
    return route.fulfill({json: {inserted: 1}});
  });
  await page.route('**/api/v1/notifications', route => route.fulfill({json: {data: notice ? [notice] : []}}));
  await page.route('**/api/v1/notifications/test-1/read', route => {
    notice!.read_at = '2026-02-02T12:00:00Z';
    return route.fulfill({status: 204});
  });
  await page.goto('/notifications');
  await expect(page.getByText('Sem avisos registados.')).toBeVisible();
  await page.getByRole('button', {name: 'Ativar avisos', exact: true}).click();
  await expect(page.getByRole('heading', {name: 'TEST.US'})).toHaveCount(1);
  await expect(page.getByRole('link', {name: 'Ver registo do dividendo'})).toHaveAttribute('href', /view=received.*#dividend-payment-test-1$/);
  await page.getByRole('button', {name: 'Marcar como lido'}).click();
  await expect(page.getByText('Lido', {exact: true})).toBeVisible();
  await page.reload();
  await expect(page.getByText('Lido', {exact: true})).toBeVisible();
});

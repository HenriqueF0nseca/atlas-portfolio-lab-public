import {expect, test} from '@playwright/test';

test('personal cash registers a due occurrence and refreshes the monthly budget', async ({page}) => {
  const sample = {id: 'source-fixture', day: '2026-02-28', category: 'Casa', kind: 'expense', currency: 'EUR', amount: '25'};
  let recorded = false;
  await page.route('**/api/v1/personal-cash?*', route => route.fulfill({json: {
    month: '2026-02-01', entries: recorded ? [{...sample, id: 'recorded-fixture'}] : [],
    totals: recorded ? {EUR: {income: '0', expense: '25', net: '-25'}} : {}, categories: [],
    budgets: [{category: 'Casa', currency: 'EUR', amount: '100', spent: recorded ? '25' : '0', remaining: recorded ? '75' : '100'}],
    scheduled: recorded ? [] : [sample],
  }}));
  await page.route('**/api/v1/personal-cash/recurrences/source-fixture/2026-02-01', route => {
    expect(route.request().method()).toBe('PUT');
    recorded = true;
    return route.fulfill({json: sample});
  });
  await page.goto('/personal-cash?mes=2026-02');
  await expect(page.getByRole('heading', {name: 'Caixa pessoal'})).toBeVisible();
  await expect(page.getByLabel('Mês')).toHaveValue('2026-02');
  await expect(page.getByText('Sem movimentos registados neste mês.')).toBeVisible();
  await page.getByRole('button', {name: 'Registar ocorrência'}).click();
  await expect(page.getByText('Ocorrência registada.')).toBeVisible();
  await expect(page.getByRole('button', {name: 'Registar ocorrência'})).toHaveCount(0);
  await expect(page.getByText(/Disponível.*75,00/)).toBeVisible();
});

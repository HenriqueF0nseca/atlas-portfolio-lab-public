import {expect, test} from '@playwright/test';

test('planning compares explicit scenarios and shows the inflation-adjusted value', async ({page}) => {
  await page.route('**/api/v1/planning/scenarios', route => {
    const body = route.request().postDataJSON();
    expect(body).toEqual({currency: 'EUR', target: '1000', initial: '0', monthly: '100', years: '1',
      inflation_percent: '2', returns_percent: ['0', '4', '8']});
    return route.fulfill({json: {assumptions: body, total_contributed: '1200', scenarios: [0, 4, 8].map(rate => ({
      return_percent: String(rate), first_target_month: rate ? 10 : 11,
      observations: [{year: 0, nominal: '0', real: '0'}, {year: 1, nominal: '1220', real: '1196.07'}],
    }))}});
  });
  await page.goto('/planning');
  await page.getByRole('spinbutton', {name: 'Objetivo em dinheiro de hoje'}).fill('1000');
  await page.getByRole('spinbutton', {name: 'Reforço mensal'}).fill('100');
  await page.getByRole('spinbutton', {name: 'Horizonte em anos'}).fill('1');
  await page.getByRole('spinbutton', {name: 'Inflação anual (%)'}).fill('2');
  await page.getByRole('spinbutton', {name: /Cenário A/}).fill('0');
  await page.getByRole('spinbutton', {name: /Cenário B/}).fill('4');
  await page.getByRole('spinbutton', {name: /Cenário C/}).fill('8');
  await page.getByRole('button', {name: 'Comparar cenários'}).click();
  const results = page.getByRole('region', {name: 'Comparação de cenários'});
  await expect(results.getByRole('row', {name: /Cenário B/})).toContainText(/1.?196,07.*Ao fim de 10 meses/);
  await page.getByText('Valores por ano', {exact: true}).click();
  await expect(page.getByRole('region', {name: 'Ano a ano · Cenário A'})).toBeVisible();
});

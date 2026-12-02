import {expect, test} from '@playwright/test';

test('manual wealth keeps an appraisal separate from a market quote', async ({page}) => {
  let asset: {id: string; name: string; kind: string; currency: string} | undefined;
  let valuation: {date: string; amount: string; source: 'manual'} | null = null;
  await page.route('**/api/v1/manual-wealth?*', route => route.fulfill({json: {
    assets: asset ? [{...asset, valuation}] : [],
    totals: asset ? {EUR: {assets: valuation?.amount ?? '0', liabilities: '0', net: valuation?.amount ?? null,
      missing: valuation ? 0 : 1}} : {},
  }}));
  await page.route('**/api/v1/manual-wealth/assets', route => {
    asset = route.request().postDataJSON();
    return route.fulfill({status: 201, json: asset});
  });
  await page.route('**/api/v1/manual-wealth/assets/*/valuations/*', route => {
    valuation = {date: '2026-01-05', amount: route.request().postDataJSON().amount, source: 'manual'};
    return route.fulfill({json: valuation});
  });
  await page.goto('/wealth?as_of=2026-01-06');
  await page.getByText('Adicionar ativo ou dívida', {exact: true}).click();
  await page.getByLabel('Nome', {exact: true}).fill('Imóvel fictício');
  await page.getByRole('button', {name: 'Adicionar', exact: true}).click();
  await expect(page.getByText('Sem avaliação nesta data.')).toBeVisible();
  await page.getByText('Registar avaliação', {exact: true}).click();
  await page.getByLabel('Data da avaliação').fill('2026-01-05');
  await page.getByLabel('Valor em EUR').fill('150');
  await page.getByRole('button', {name: 'Guardar avaliação'}).click();
  await expect(page.getByText(/150,00.*Avaliação manual em 05\/01\/26/)).toBeVisible();
  await expect(page.getByRole('region', {name: 'Património manual por moeda'})).toContainText('150,00');
});

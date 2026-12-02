import {expect, test} from '@playwright/test';

test('account creation keeps the selected account in the address', async ({page}) => {
  const created = {id: 'acceptance', name: 'Conta de aceitação'};
  const accounts = [{id: 'demo', name: 'Demonstração'}];
  await page.route(url => url.pathname === '/api/v1/portfolios', async route => {
    if (route.request().method() === 'POST') {
      expect(route.request().postDataJSON()).toEqual({name: created.name});
      accounts.push(created);
      await route.fulfill({status: 201, json: created});
    } else {
      await route.fulfill({json: accounts});
    }
  });
  await page.goto('/portfolio?account=demo');
  await page.getByLabel('Criar conta', {exact: true}).press('Enter');
  await page.getByRole('textbox', {name: 'Nome da conta'}).pressSequentially(created.name);
  await page.getByRole('button', {name: 'Criar conta'}).press('Enter');
  await expect(page).toHaveURL(/account=acceptance/);
  await page.reload();
  await expect(page.getByRole('combobox', {name: /Conta/})).toHaveValue(created.id);
});

test('a slow or unavailable provider leaves searchable, keyboard-accessible recovery', async ({page}) => {
  let finish: (() => void) | undefined;
  let fail = true;
  await page.route('**/api/v1/instruments/search?*', async route => {
    if (fail) {
      await new Promise<void>(resolve => {finish = resolve;});
      await route.fulfill({status: 503, json: {detail: 'Fonte fictícia indisponível.'}});
    } else {
      await route.fulfill({json: {data: [{id: 'CHECK.US', name: 'Ativo de aceitação', exchange: 'US', currency: 'USD'}]}});
    }
  });
  await page.route(url => url.pathname === '/api/v1/instruments/CHECK.US', route =>
    route.fulfill({json: {id: 'CHECK.US', name: 'Ativo de aceitação', exchange: 'US', currency: 'USD'}}));
  await page.goto('/search');
  const search = page.getByRole('textbox', {name: 'Pesquisar ativos'});
  await expect(search).toBeEditable();
  await search.pressSequentially('CHECK');
  await expect(search).toHaveValue('CHECK');
  await expect(page.getByText('A pesquisar…')).toBeVisible();
  await expect.poll(() => Boolean(finish)).toBeTruthy();
  finish?.();
  await expect(page.getByRole('alert').filter({hasText: 'Pesquisa indisponível'})).toContainText('Fonte fictícia indisponível.');
  fail = false;
  await page.getByRole('button', {name: 'Tentar novamente'}).press('Enter');
  await page.getByRole('link', {name: /Ativo de aceitação/}).press('Enter');
  await expect(page.getByRole('heading', {name: 'Ativo de aceitação'})).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(/\/search\?q=CHECK$/);
  await expect(page.getByRole('textbox', {name: 'Pesquisar ativos'})).toHaveValue('CHECK');
});

test('total performance discloses scope and money-weighted return', async ({page}) => {
  await page.route('**/api/v1/portfolios/**/total-performance?*', route => route.fulfill({json: {
    data: [{date: '2026-02-02', value: '1000'}, {date: '2026-02-03', value: '1120'}],
    end_of_day_twr_series: [{date: '2026-02-02', factor: '1'}, {date: '2026-02-03', factor: '1.02'}],
    series: [], source: 'DADOS FICTÍCIOS DE TESTE', money_weighted: {rate: '0.15', reason: null},
  }}));
  await page.goto('/performance?account=demo&scope=total');
  await expect(page.getByText('TWR total estimada · Máximo')).toBeVisible();
  await expect(page.getByRole('heading', {name: 'Rentabilidade ponderada pelo dinheiro'})).toBeVisible();
  await expect(page.getByText(/15,00\s*%/)).toBeVisible();
});

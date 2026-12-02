import {expect, test} from '@playwright/test';

test('cash imports require preview and show native currency totals before saving', async ({page}) => {
  const csv = 'referencia;data;tipo;moeda;valor\na;2026-01-03;DEPOSIT;USD;12,25';
  await page.route('**/api/v1/portfolios/demo/cash-imports/preview', route => {
    expect(route.request().postDataJSON()).toEqual({csv});
    return route.fulfill({json: {ready: 1, duplicates: 0, issues: [], preview_token: 'fixture',
      summary: [{kind: 'DEPOSIT', currency: 'USD', count: 1, amount: '12.25'}]}});
  });
  await page.route('**/api/v1/portfolios/demo/cash-imports', route => {
    expect(route.request().postDataJSON()).toEqual({csv, preview_token: 'fixture'});
    return route.fulfill({json: {inserted: 1, duplicates: 0}});
  });
  await page.goto('/movements?account=demo');
  await page.getByText('Importar extrato de caixa', {exact: true}).click();
  await page.getByLabel('Ficheiro CSV do extrato').setInputFiles({name: 'teste.csv', mimeType: 'text/csv', buffer: Buffer.from(csv)});
  await page.getByRole('button', {name: 'Pré-visualizar extrato'}).click();
  const preview = page.getByRole('region', {name: 'Pré-visualização do extrato'});
  await expect(preview).toContainText(/Depósito.*12,25/);
  await preview.getByRole('button', {name: 'Importar registos'}).click();
  await expect(page.getByText('Extrato importado. Registos novos · 1 | Já existentes · 0')).toBeVisible();
});

test('cash validation links the error to the destination field', async ({page}) => {
  await page.route('**/api/v1/portfolios', route => route.fulfill({json: [{id: 'demo', name: 'Demonstração'}]}));
  await page.goto('/movements?account=demo');
  const summary = page.getByText('Registar movimento de caixa', {exact: true});
  const form = page.locator('details').filter({has: summary});
  await summary.click();
  await form.getByRole('combobox').first().selectOption('TRANSFER');
  await form.getByLabel('Data', {exact: true}).fill('2026-01-02');
  const destination = form.getByLabel('Conta de destino');
  await destination.selectOption('demo');
  await form.getByLabel('Montante', {exact: true}).fill('1');
  await form.getByLabel('Moeda', {exact: true}).fill('USD');
  await form.getByRole('button', {name: 'Guardar movimento'}).click();
  await expect(destination).toHaveAccessibleDescription(/diferente da conta de origem/);
  await form.getByRole('button', {name: /diferente da conta de origem/}).press('Enter');
  await expect(destination).toBeFocused();
});

test('cash statement retains dated balances and persists the movement filter', async ({page}) => {
  await page.route('**/api/v1/**', route => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith('/cash-statement')) {
      const deposit = {source_id: 'in', date: '2026-01-03', kind: 'DEPOSIT', amount: '10', daily_balance: '125', difference: '3'};
      const withdrawal = {source_id: 'out', date: '2026-01-03', kind: 'WITHDRAWAL', amount: '-5', daily_balance: '125'};
      return route.fulfill({json: {data: [{portfolio_id: 'demo', currency: 'USD', opening_balance: '120',
        closing_balance: '125', status: 'difference', last_reconciled_date: '2026-01-02',
        movements: url.searchParams.has('kind') ? [deposit] : [deposit, withdrawal],
        reconciliation: [{date: '2026-01-03', difference: '3', review_from: '2026-01-03', movement_id: 'in'}]}]}});
    }
    if (url.pathname.endsWith('/cash-balances')) return route.fulfill({json: {data: [], statements: []}});
    if (url.pathname.endsWith('/dividend-payments')) return route.fulfill({json: {data: []}});
    return route.fulfill({json: []});
  });
  await page.goto('/movements?account=demo&cashFrom=2026-01-03&cashTo=2026-01-05');
  const statement = page.getByRole('region', {name: 'Extrato de caixa'});
  await expect(statement.getByText(/Última reconciliação.*2026-01-02/)).toBeVisible();
  await expect(statement.getByText(/120,00/)).toBeVisible();
  await expect(statement.getByRole('row', {name: /Depósito/}).getByText(/125,00/)).toBeVisible();
  await statement.getByLabel('Tipo de movimento').selectOption('DEPOSIT');
  await expect(page).toHaveURL(/cashKind=DEPOSIT/);
  await expect(statement.getByRole('row', {name: /Levantamento/})).toHaveCount(0);
  await expect(statement.getByRole('link', {name: 'Descarregar extrato CSV'})).toHaveAttribute('href',
    /cash-statement\?start=2026-01-03&end=2026-01-05&kind=DEPOSIT&format=csv$/);
  await page.reload();
  await expect(statement.getByLabel('Tipo de movimento')).toHaveValue('DEPOSIT');
});

test('cash corrections and conversion reversals submit dated audit details', async ({page}) => {
  const year = new Date().getFullYear();
  const day = `${year}-01-02`;
  let entry = {id: 'transfer', date: day, amount: '10', currency: 'USD', kind: 'TRANSFER',
    from_portfolio_id: 'demo', to_portfolio_id: 'eur', version: 1};
  let conversion = {id: 'conversion', date: day, from_currency: 'USD', to_currency: 'EUR',
    from_amount: '100', to_amount: '79', fee: '1', rate: '0.79', from_portfolio_id: 'demo', to_portfolio_id: 'eur',
    reference: {rate: '0.8', date: day, source: 'FX de teste'}, reversal_date: '', reversal_reason: ''};
  await page.route('**/api/v1/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/portfolios')) return route.fulfill({json: [{id: 'demo', name: 'Demonstração'}]});
    if (path.endsWith('/cash-balances')) return route.fulfill({json: {data: [], statements: []}});
    if (path.endsWith('/dividend-payments')) return route.fulfill({json: {data: []}});
    if (path.endsWith('/cash-entries')) return route.fulfill({json: [entry]});
    if (path.endsWith('/cash-entries/transfer')) {
      expect(route.request().postDataJSON()).toMatchObject({date: day, amount: '12', reason: 'Confirmação do extrato', version: 1});
      entry = {...entry, amount: '12', version: 2};
      return route.fulfill({json: entry});
    }
    if (path.endsWith('/cash-conversions')) return route.fulfill({json: [conversion]});
    if (path.endsWith('/cash-conversions/conversion/reversal')) {
      const request = route.request().postDataJSON();
      expect(request).toMatchObject({date: day, reason: 'Duplicado'});
      expect(request.request_id).toBeTruthy();
      conversion = {...conversion, reversal_date: request.date, reversal_reason: request.reason};
      return route.fulfill({json: conversion});
    }
    return route.fulfill({json: []});
  });
  await page.goto('/movements?account=demo');
  await expect(page.getByText(/Taxa efetiva 0,79 EUR por USD/)).toBeVisible();
  const reference = page.getByText(/Taxa de referência 0,8\s+EUR por USD/);
  await expect(reference).toBeVisible();
  await expect(reference).toContainText('FX de teste');
  await page.getByText('Corrigir movimento', {exact: true}).press('Enter');
  await page.getByLabel('Valor corrigido').fill('12');
  await page.getByLabel('Motivo da correção').fill('Confirmação do extrato');
  await page.getByRole('button', {name: 'Guardar correção de caixa'}).press('Enter');
  await expect(page.getByText('Correção de caixa guardada.')).toBeVisible();
  await page.getByText('Anular conversão', {exact: true}).press('Enter');
  await page.getByLabel('Data da anulação').fill(day);
  await page.getByLabel('Motivo da anulação').fill('Duplicado');
  await page.getByRole('button', {name: 'Registar anulação'}).press('Enter');
  await expect(page.getByText(/Anulação · .*Duplicado/)).toBeVisible();
});

test('cash movements keep transaction currency and portfolio navigation context', async ({page}) => {
  const year = new Date().getFullYear();
  await page.route('**/api/v1/portfolios', route => route.fulfill({
    json: [{id: 'demo', name: 'Demonstração'}],
  }));
  await page.route('**/api/v1/portfolios/demo/transactions', route => route.fulfill({
    json: [{date: `${year}-01-02`, side: 'BUY', quantity: '1', price: '223.47', fees: '0', currency: 'USD'}],
  }));
  await page.route(url => url.pathname === '/api/v1/portfolios/demo/dividend-payments', route => route.fulfill({
    json: {data: []},
  }));
  await page.route(url => url.pathname === '/api/v1/portfolios/demo/cash-entries', route => route.fulfill({json: []}));
  await page.route(url => url.pathname === '/api/v1/portfolios/demo/cash-conversions', route => route.fulfill({json: []}));
  await page.route(url => url.pathname === '/api/v1/portfolios/demo/split-settlements', route => route.fulfill({json: []}));

  await page.goto('/movements?account=demo&currency=EUR');
  const annual = page.locator('.cash-annual');
  await expect(annual.getByText('USD', {exact: true})).toBeVisible();
  await expect(annual.getByText(/-223,47/)).toBeVisible();
  await expect(page.locator('.cash-months').getByText('Saídas · compras')).toBeVisible();
  await expect(page.getByRole('link', {name: 'Ver operações'})).toHaveAttribute('href', '/transactions?account=demo&currency=EUR');

  await page.getByRole('button', {name: 'Ano anterior'}).click();
  await expect(page.getByText('Sem movimentos registados neste ano.')).toBeVisible();
  await page.getByRole('button', {name: 'Ano seguinte'}).click();
  await expect(annual.getByText(/-223,47/)).toBeVisible();
});

test('a reverse split settlement records the listing, dates and cash receipt', async ({page}) => {
  const year = new Date().getFullYear();
  const asset = {id: 'TEST.US', name: 'Ativo fictício', currency: 'USD', exchange: 'US'};
  const receipt = {id: 'receipt', instrument_id: asset.id, currency: 'USD', portfolio_id: 'demo',
    split_date: year + '-01-02', payment_date: year + '-01-05', quantity: '0.4', amount: '40', reference: 'EXTRATO-TESTE'};
  let saved = false;
  await page.route('**/api/v1/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/portfolios')) return route.fulfill({json: [{id: 'demo', name: 'Demonstração'}]});
    if (path.endsWith('/instruments/search')) return route.fulfill({json: {data: [asset]}});
    if (path.endsWith('/cash-balances')) return route.fulfill({json: {data: [], statements: []}});
    if (path.endsWith('/dividend-payments')) return route.fulfill({json: {data: []}});
    if (path.endsWith('/split-settlements')) {
      if (route.request().method() === 'POST') {
        expect(route.request().postDataJSON()).toMatchObject({
          instrument_id: asset.id, currency: 'USD', split_date: receipt.split_date, payment_date: receipt.payment_date,
          amount: '40', quantity: '0.4', reference: receipt.reference,
        });
        saved = true;
        return route.fulfill({status: 201, json: receipt});
      }
      return route.fulfill({json: saved ? [receipt] : []});
    }
    return route.fulfill({json: []});
  });
  await page.goto('/movements?account=demo');
  await page.getByText('Registar fração de reverse split', {exact: true}).click();
  await page.getByLabel('Pesquisar ativo').fill('TEST');
  await page.getByRole('button', {name: /Ativo fictício.*TEST\.US/}).click();
  await page.getByLabel('Data do reverse split').fill(receipt.split_date);
  await page.getByLabel('Data do pagamento').fill(receipt.payment_date);
  await page.getByLabel('Fração liquidada').fill(receipt.quantity);
  await page.getByLabel(/Valor recebido/).fill(receipt.amount);
  await page.getByLabel('Referência do evento').fill(receipt.reference);
  await page.getByRole('button', {name: 'Guardar liquidação'}).click();
  await expect(page.getByText('Liquidação registada.')).toBeVisible();
  await expect(page.getByText(/Referência · EXTRATO-TESTE/)).toBeVisible();
});

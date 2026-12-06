import {expect, test} from '@playwright/test';

test.beforeEach(async ({request}, info) => {
  test.skip(process.env.ATLAS_ACCEPTANCE !== '1' || info.project.name !== 'desktop',
    'Executar apenas na base de aceitação fictícia com ATLAS_ACCEPTANCE=1');
  const accounts = await request.get('/api/v1/portfolios');
  expect(accounts.ok()).toBe(true);
  expect(await accounts.json()).toEqual(expect.arrayContaining([
    expect.objectContaining({id: 'acceptance-usd', name: 'Aceitação fictícia USD'}),
    expect.objectContaining({id: 'acceptance-eur', name: 'Aceitação fictícia EUR'}),
  ]));
});

test('creates, renames, archives and restores an account in the isolated fixture', async ({page, request}) => {
  const original = 'Aceitação temporária ' + Date.now();
  const updated = original + ' revista';

  await page.goto('/portfolio?account=acceptance-usd');
  await page.getByLabel('Criar conta', {exact: true}).press('Enter');
  await page.getByRole('textbox', {name: 'Nome da conta'}).fill(original);
  await page.getByRole('button', {name: 'Criar conta'}).press('Enter');
  const expectedAccount = page.getByRole('combobox', {name: 'Conta', exact: true});
  await expect(expectedAccount.locator('option:checked')).toHaveText(original);
  const id = await expectedAccount.inputValue();

  await page.goto('/settings');
  const row = page.locator('.settings-accounts > li').filter({has: page.locator(`a[href="/portfolio?account=${id}"]`)});
  await row.getByText('Renomear', {exact: true}).press('Enter');
  await row.getByRole('textbox', {name: 'Novo nome'}).fill(updated);
  await row.getByRole('button', {name: 'Guardar nome'}).press('Enter');
  await expect(row.getByText(updated, {exact: true})).toBeVisible();
  await row.getByRole('button', {name: 'Arquivar conta'}).press('Enter');
  await expect(row.getByText('Arquivada · Incluída no agregado')).toBeVisible();
  await page.reload();
  await row.getByRole('button', {name: 'Reativar conta'}).press('Enter');
  await expect(row.getByRole('button', {name: 'Arquivar conta'})).toBeVisible();
  expect(await (await request.get('/api/v1/portfolios')).json()).toEqual(expect.arrayContaining([
    expect.objectContaining({id, name: updated, archived_at: null}),
  ]));
});

test('records a deposit, transfer and conversion then reconciles the USD statement', async ({page, request}) => {
  const names = ['Origem fictícia ', 'Destino fictício '];
  const accounts = await Promise.all(names.map(async label => {
    const response = await request.post('/api/v1/portfolios', {data: {name: label + Date.now()}});
    expect(response.ok()).toBe(true);
    return response.json();
  }));
  const [from, to] = accounts;
  await page.goto('/movements?account=' + from.id);
  const balances = page.locator('.cash-balances');
  await balances.getByText('Registar saldo ou extrato', {exact: true}).click();
  await balances.getByLabel('Data do saldo').fill('2026-01-01');
  await balances.getByLabel('Moeda do saldo').fill('USD');
  await balances.getByLabel('Valor do saldo').fill('100');
  await balances.getByRole('button', {name: 'Guardar saldo'}).click();
  await expect(balances.getByText('Saldo guardado.', {exact: true})).toBeVisible();

  const movement = page.locator('details').filter({has: page.getByText('Registar movimento de caixa', {exact: true})});
  await movement.getByText('Registar movimento de caixa', {exact: true}).click();
  const day = movement.getByLabel('Data', {exact: true});
  const kind = movement.getByRole('combobox').first();
  const save = movement.getByRole('button', {name: 'Guardar movimento', exact: true});
  await day.fill('2026-01-02');
  await movement.getByLabel('Conta de destino').selectOption(from.id);
  await movement.getByLabel('Montante', {exact: true}).fill('20');
  await movement.getByLabel('Moeda', {exact: true}).fill('USD');
  await save.click();
  await expect(day).toHaveValue('');
  await kind.selectOption('TRANSFER');
  await day.fill('2026-01-03');
  await movement.getByLabel('Conta de origem').selectOption(from.id);
  await movement.getByLabel('Conta de destino').selectOption(to.id);
  await movement.getByLabel('Montante', {exact: true}).fill('10');
  await movement.getByLabel('Moeda', {exact: true}).fill('USD');
  await save.click();
  await expect(day).toHaveValue('');
  await kind.selectOption('FX');
  await day.fill('2026-01-04');
  await movement.getByLabel('Conta de origem').selectOption(from.id);
  await movement.getByLabel('Conta de destino').selectOption(to.id);
  await movement.getByLabel('Montante enviado').fill('5');
  await movement.getByLabel('Moeda de origem', {exact: true}).fill('USD');
  await movement.getByLabel('Montante recebido').fill('4');
  await movement.getByLabel('Moeda de destino').fill('EUR');
  await movement.getByLabel('Comissão na moeda de origem').fill('0.5');
  await save.click();
  await expect(day).toHaveValue('');

  await balances.getByLabel('Tipo de saldo').selectOption('STATEMENT');
  await balances.getByLabel('Data do saldo').fill('2026-01-04');
  await balances.getByLabel('Moeda do saldo').fill('USD');
  await balances.getByLabel('Valor do saldo').fill('104.5');
  await balances.getByRole('button', {name: 'Guardar saldo'}).click();
  await expect(balances.getByRole('heading', {name: /Extrato.*USD.*2026-01-04/})).toBeVisible();
  const result = await (await request.get('/api/v1/portfolios/' + from.id + '/cash-balances')).json();
  expect(result.statements).toEqual([expect.objectContaining({
    calculated: '104.50000000', observed: '104.50000000', difference: expect.stringMatching(/^0(?:\.0+|E-8)?$/),
  })]);
});

test('fixes an invalid CSV row and recovers a committed import after network loss', async ({page, request}) => {
  const created = await request.post('/api/v1/portfolios', {data: {name: 'CSV fictício ' + Date.now()}});
  expect(created.ok()).toBe(true);
  const {id} = await created.json();
  const path = '/api/v1/portfolios/' + id;
  const header = 'instrument_id,date,side,quantity,price,currency';
  const first = 'ATLASTEST.US,2026-01-02,BUY,1,100,USD';
  const second = 'ATLASTEST.US,2026-01-03,BUY,2,110,USD';
  await page.goto('/transactions?account=' + id);
  await page.getByText('Importar transações e dividendos', {exact: true}).press('Enter');
  await page.getByLabel('Destino da importação').selectOption(id);
  await page.getByLabel('Formato do lote').selectOption('csv');
  const csv = page.getByLabel('Transações em CSV');
  async function validate(line: string) {
    await csv.fill([header, first, line].join('\n'));
    await page.getByRole('button', {name: 'Ler cabeçalhos'}).press('Enter');
    await page.getByRole('button', {name: 'Validar lote'}).press('Enter');
  }
  await validate(second.replace(/USD$/, 'EUR'));
  await expect(page.getByText(/Linha 3.*moeda/i)).toBeVisible();
  expect(await (await request.get(path + '/transactions')).json()).toEqual([]);
  await validate(second);
  await expect(page.getByRole('region', {name: 'Pré-visualização da importação'})).toContainText('Operações validadas · 2');

  const payloads: string[] = [];
  await page.route(url => url.pathname === path + '/imports', async route => {
    if (route.request().method() !== 'POST') return route.continue();
    payloads.push(route.request().postData() ?? '');
    const response = await route.fetch();
    expect(response.status()).toBe(201);
    if (payloads.length === 1) return route.abort('connectionreset');
    return route.fulfill({response});
  });
  const confirm = page.getByRole('button', {name: 'Confirmar importação'});
  await confirm.press('Enter');
  await expect(page.locator('.transaction-import').getByRole('alert')).toBeVisible();
  await confirm.press('Enter');
  await expect(page.getByText(/Operações importadas · 2/)).toBeVisible();
  expect(payloads).toHaveLength(2);
  expect(payloads[0]).toBe(payloads[1]);
  expect(await (await request.get(path + '/transactions')).json()).toHaveLength(2);

  await page.locator('#transacoes .ledger-filter-options > summary').press('Enter');
  await page.locator('#transacoes').getByLabel('Data inicial').fill('2026-01-03');
  await expect(page.locator('#transacoes .trade-line')).toHaveCount(1);
  await page.getByText('Exportar dados da conta', {exact: true}).press('Enter');
  const exportLink = page.getByRole('link', {name: 'Transações (CSV)'});
  const exportHref = path + '/exports/transactions?start=2026-01-03&format=csv';
  await expect(exportLink).toHaveAttribute('href', exportHref);
  const exported = await request.get(exportHref);
  expect(exported.ok()).toBe(true);
  expect(await exported.text()).toContain('2026-01-03');
  expect(await exported.text()).not.toContain('2026-01-02');
  const [download] = await Promise.all([page.waitForEvent('download'), exportLink.click()]);
  await download.cancel();
  expect(await (await request.get(path + '/transactions')).json()).toHaveLength(2);

  const imports = page.locator('.import-history');
  await imports.getByText('Histórico de importações', {exact: true}).press('Enter');
  await imports.getByText('Operações do lote', {exact: true}).press('Enter');
  const entries = imports.getByRole('region', {name: 'Operações do lote'});
  await expect(entries.getByRole('cell', {name: 'Ativa'})).toHaveCount(2);
  await imports.getByRole('button', {name: 'Simular anulação'}).press('Enter');
  await imports.getByLabel('Motivo da anulação').fill('Extrato fictício duplicado');
  await imports.getByRole('button', {name: 'Confirmar anulação'}).press('Enter');
  await expect(page.getByText('Anulação registada.')).toBeVisible();
  await expect(page.getByText('Motivo · Extrato fictício duplicado')).toBeVisible();
  expect(await (await request.get(path + '/transactions')).json()).toEqual([]);
  await page.reload();
  await imports.getByText('Histórico de importações', {exact: true}).press('Enter');
  await expect(page.getByText('Motivo · Extrato fictício duplicado')).toBeVisible();
  await imports.getByText('Operações do lote', {exact: true}).press('Enter');
  await expect(entries.getByRole('cell', {name: 'Anulada'})).toHaveCount(2);
});

test('confirms the order of same-day trades and recalculates a corrected purchase', async ({page, request}) => {
  const account = process.env.ATLAS_ACCEPTANCE_ORDER_ACCOUNT;
  test.skip(!account, 'Preparar o caso de ordem com --order-case');
  const path = '/api/v1/portfolios/' + account;
  expect((await request.get(path + '/positions')).status()).toBe(422);
  await page.goto('/transactions?account=' + account);
  const review = page.getByRole('region', {name: 'Operações a rever'});
  await review.getByText('Rever ATLASTEST.US · 2026-03-02', {exact: true}).click();
  const first = review.getByRole('listitem').first();
  if ((await first.innerText()).includes('Venda')) {
    await review.getByRole('button', {name: 'Subir operação 2'}).click();
  }
  await expect(first).toContainText('Compra');
  await review.getByRole('checkbox', {name: /Confirmo que esta é a ordem/}).check();
  await review.getByRole('button', {name: 'Guardar ordem'}).click();
  await expect(review).toHaveCount(0);
  const position = async () => (await (await request.get(path + '/positions')).json())['ATLASTEST.US'];
  expect(await position()).toMatchObject({quantity: '1.00000000'});

  const ledger = page.getByRole('region', {name: 'Histórico de transações'});
  const purchase = ledger.locator('li').filter({has: page.locator('.trade-buy')});
  await purchase.getByLabel(/Detalhes de ATLASTEST\.US/).press('Enter');
  await purchase.getByText('Corrigir operação', {exact: true}).press('Enter');
  await purchase.getByRole('spinbutton', {name: 'Quantidade'}).fill('3');
  await purchase.getByLabel('Motivo da correção').fill('Quantidade fictícia corrigida');
  await purchase.getByRole('button', {name: 'Guardar correção'}).press('Enter');
  await expect(ledger.getByText('Correção guardada.', {exact: true})).toBeVisible();
  expect(await position()).toMatchObject({quantity: '2.00000000'});
});

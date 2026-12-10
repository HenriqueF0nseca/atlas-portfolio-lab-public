import {test, expect} from '@playwright/test';
import {readFile} from 'node:fs/promises';
import {strToU8, zipSync} from 'fflate';

test.beforeEach(async ({page}) => {
  await page.route(url => url.pathname === '/api/v1/portfolios', route => route.fulfill({json: [{id: 'demo', name: 'Demonstração'}]}));
  await page.route(url => url.pathname.endsWith('/trade-order-review'), route => route.fulfill({json: []}));
  await page.route(url => url.pathname.endsWith('/transactions/page'), route => route.fulfill({json: {data: [], next_cursor: null}}));
});

test('transaction history filters the selected account by side and date', async ({page}) => {
  const trade = {instrument_id: 'TEST.US', quantity: '1', price: '10.125',
    fees: '0', currency: 'USD', is_demo: true};
  await page.route('**/api/v1/portfolios', route => route.fulfill({
    json: [{id: 'test-account', name: 'Conta de teste'}],
  }));
  await page.route('**/api/v1/portfolios/test-account/transactions/page?*', route => {
    const filters = new URL(route.request().url()).searchParams;
    const data = [
      {...trade, id: 'sale', date: '2026-02-02', side: 'SELL'},
      {...trade, id: 'buy', date: '2026-01-02', side: 'BUY'},
      {...trade, id: 'buy-second', date: '2026-01-02', side: 'BUY'},
    ].filter(row => (!filters.has('side') || row.side === filters.get('side')) &&
      (!filters.has('end') || row.date <= filters.get('end')!));
    return route.fulfill({json: {data, next_cursor: null}});
  });
  await page.goto('/transactions?account=test-account');
  const history = page.locator('#transacoes');
  await expect(page.getByRole('combobox', {name: 'Conta', exact: true})).toHaveValue('test-account');
  await expect(history.locator('time[datetime="2026-01-02"]')).toBeVisible();
  await expect(history.getByRole('heading', {level: 2, name: /janeiro de 2026/i})).toBeVisible();
  const day = history.locator('.trade-day').filter({has: page.locator('time[datetime="2026-01-02"]')});
  await expect(day.getByText('Total bruto', {exact: true})).toHaveCount(2);
  await expect(day.locator('.trade-extra').first().getByText('Preço unitário')).toBeHidden();
  await day.locator('.trade-extra summary').first().press('Enter');
  await expect(day.locator('.trade-extra[open]').getByText(/10,125/)).toBeVisible();
  await expect(day.getByRole('heading', {level: 3, name: /2 de janeiro de 2026/i})).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await expect(history.getByLabel('Tipo de transação')).toBeHidden();
  await history.locator('.ledger-filter-options > summary').press('Enter');
  await history.getByLabel('Tipo de transação').selectOption('SELL');
  await expect(history.locator('time[datetime="2026-01-02"]')).toHaveCount(0);
  await expect(history.locator('time[datetime="2026-02-02"]')).toBeVisible();
  await history.getByLabel('Data final').fill('2026-01-31');
  await expect(history.getByText('Sem transações para estes filtros.')).toBeVisible();
  await expect(page).toHaveURL(/side=SELL&to=2026-01-31/);
  await page.goBack();
  await expect(page).toHaveURL(/side=SELL$/);
  await expect(history.getByLabel('Data final')).toHaveValue('');
  await expect(history.getByLabel('Tipo de transação')).toHaveValue('SELL');
  await page.reload();
  await expect(history.getByLabel('Tipo de transação')).toHaveValue('SELL');
  await history.getByRole('button', {name: 'Limpar filtros'}).click();
  await expect(history.locator('time[datetime="2026-01-02"]')).toBeVisible();
  const trigger = page.getByRole('link', {name: 'Adicionar transação', exact: true});
  await trigger.click();
  const dialog = page.getByRole('dialog', {name: 'Registo manual'});
  await expect(dialog.getByRole('combobox', {name: 'Conta para registar'})).toHaveValue('test-account');
  const quantity = dialog.getByRole('spinbutton', {name: 'Quantidade'});
  await quantity.fill('1.23456789');
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(trigger).toBeFocused();
  await trigger.press('Enter');
  await expect(quantity).toHaveValue('1.23456789');
  await dialog.getByRole('button', {name: 'Limpar rascunho'}).press('Enter');
  await expect(quantity).toHaveValue('');
  await page.goto('/transactions?account=test-account#registar');
  await expect(dialog).toBeVisible();
});

test('the daily history groups trades, dividends and cash with durable activity filters', async ({page}) => {
  const day = '2026-01-02';
  const rows = [
    {id: 'trade', date: day, instrument_id: 'TEST.US', side: 'BUY', currency: 'USD', quantity: '1', price: '10', fees: '0'},
    {id: 'payment', date: day, instrument_id: 'TEST.US', kind: 'DIVIDEND', currency: 'USD', amount: '0.75', withheld_tax: null},
    {id: 'cash', date: day, kind: 'CASH', type: 'DEPOSIT', direction: 'in', currency: 'EUR', amount: '25'},
  ];
  await page.route('**/api/v1/portfolios/demo/transactions/page?*', route => {
    const activity = new URL(route.request().url()).searchParams.get('activity');
    return route.fulfill({json: {data: activity === 'all' ? rows : rows.filter(row => row.kind === activity), next_cursor: null}});
  });
  await page.goto('/transactions?account=demo');
  const history = page.getByRole('region', {name: 'Histórico de transações'});
  const group = history.locator('.trade-day');
  await expect(group.locator('time')).toHaveAttribute('datetime', day);
  await expect(group.locator('.trade-line')).toHaveCount(3);
  await expect(group.getByText('Dividendo recebido')).toBeVisible();
  await expect(group.getByText('Retenção indisponível')).toBeVisible();
  await expect(group.getByRole('link', {name: 'Depósito'})).toHaveAttribute('href', '/movements?account=demo');
  await expect(group.getByText(/25,00.*€/)).toBeVisible();
  const kind = history.getByLabel('Tipo de transação');
  await history.locator('.ledger-filter-options > summary').press('Enter');
  await kind.selectOption('DIVIDEND');
  await expect(page).toHaveURL(/side=DIVIDEND/);
  await expect(group.locator('.trade-line')).toHaveCount(1);
  await expect(group.getByText('Dividendo recebido')).toBeVisible();
  await page.reload();
  await expect(kind).toHaveValue('DIVIDEND');
  await expect(group.getByText('Dividendo recebido')).toBeVisible();
  await kind.selectOption('CASH');
  await expect(group.getByRole('link', {name: 'Depósito'})).toBeVisible();
  await expect(group.getByText('Dividendo recebido')).toHaveCount(0);
});

test('transaction pagination keeps visible data after a failed request and supports retry', async ({page}) => {
  const trade = {date: '2026-01-02', quantity: '1', price: '10', fees: '0', currency: 'USD',
    is_demo: true, side: 'BUY'};
  let failNext = true;
  await page.route('**/api/v1/portfolios/demo/transactions/page?*', route => {
    const filters = new URL(route.request().url()).searchParams;
    expect(filters.get('limit')).toBe('20');
    if (filters.get('cursor') && failNext) {
      failNext = false;
      return route.fulfill({status: 503, json: {detail: 'Histórico indisponível.'}});
    }
    const data = filters.has('cursor') ? [{...trade, id: 'b', instrument_id: 'SEGUNDO.US'}] :
      [{...trade, id: 'a', instrument_id: 'PRIMEIRO.US'}];
    return route.fulfill({json: {data, next_cursor: filters.has('cursor') ? null : 'same-day-cursor'}});
  });
  await page.goto('/transactions?account=demo');
  const history = page.getByRole('region', {name: 'Histórico de transações'});
  await expect(history.getByRole('link', {name: 'PRIMEIRO.US'})).toBeVisible();
  await history.getByRole('button', {name: 'Seguinte'}).press('Enter');
  await expect(history.getByRole('alert').filter({hasText: 'Histórico indisponível.'})).toBeVisible();
  await expect(history.getByRole('link', {name: 'PRIMEIRO.US'})).toBeVisible();
  await history.getByRole('button', {name: 'Tentar novamente'}).press('Enter');
  await expect(history.getByRole('link', {name: 'SEGUNDO.US'})).toBeVisible();
  await history.getByRole('button', {name: 'Anterior'}).press('Enter');
  await expect(history.getByRole('link', {name: 'PRIMEIRO.US'})).toBeVisible();
  await history.getByRole('button', {name: 'Seguinte'}).press('Enter');
  await expect(history.getByRole('link', {name: 'SEGUNDO.US'})).toBeVisible();
  await history.locator('.ledger-filter-options > summary').press('Enter');
  await history.getByLabel('Tipo de transação').selectOption('BUY');
  await expect(page).toHaveURL(/side=BUY$/);
  await expect(history.getByRole('link', {name: 'PRIMEIRO.US'})).toBeVisible();
  await expect(history.getByRole('button', {name: 'Anterior'})).toBeDisabled();
});

test('the portfolio asks for ten rows and only submits the settled ticker search', async ({page}) => {
  const queries: string[] = [];
  await page.route('**/api/v1/portfolios/demo/transactions/page?*', route => {
    const filters = new URL(route.request().url()).searchParams;
    expect(filters.get('limit')).toBe('10');
    if (filters.has('q')) queries.push(filters.get('q')!);
    return route.fulfill({json: {data: [], next_cursor: null}});
  });
  await page.goto('/portfolio?account=demo&secao=transacoes');
  const preview = page.locator('#transacoes');
  await expect(preview.getByText('Sem transações para estes filtros.')).toBeVisible();
  await preview.getByRole('textbox', {name: 'Pesquisar transações por ativo'}).pressSequentially('AMD');
  await expect.poll(() => queries).toEqual(['AMD']);
});

test('correcting a trade outside the date range refreshes the ledger', async ({page}) => {
  const trade = {id: 'correction-test', instrument_id: 'CORR.US', date: '2026-01-02', quantity: '1',
    price: '10', fees: '0', currency: 'USD', is_demo: false, side: 'BUY', version: 1};
  let corrected = false;
  await page.route('**/api/v1/portfolios/demo/transactions/page?*', route => {
    expect(new URL(route.request().url()).searchParams.get('end')).toBe('2026-01-31');
    return route.fulfill({json: {data: corrected ? [] : [trade], next_cursor: null}});
  });
  await page.route('**/api/v1/portfolios/demo/transactions/correction-test/revisions', route => route.fulfill({json: []}));
  await page.route('**/api/v1/portfolios/demo/transactions/correction-test', route => {
    expect(route.request().postDataJSON()).toMatchObject({date: '2026-02-02', version: 1});
    corrected = true;
    return route.fulfill({json: {...trade, date: '2026-02-02', version: 2}});
  });
  await page.goto('/transactions?account=demo&to=2026-01-31');
  const history = page.getByRole('region', {name: 'Histórico de transações'});
  await history.getByLabel(/Detalhes de CORR\.US/).press('Enter');
  await history.getByText('Corrigir operação', {exact: true}).press('Enter');
  await history.getByLabel('Data', {exact: true}).fill('2026-02-02');
  await history.getByLabel('Motivo da correção').fill('Data da nota de teste');
  await history.getByRole('button', {name: 'Guardar correção'}).press('Enter');
  await expect(history.getByText('Correção guardada.')).toBeVisible();
  await expect(history.getByText('Sem transações para estes filtros.')).toBeVisible();
});

test('voiding a trade uses the current version and reports blocked removal', async ({page}) => {
  let version = 2;
  let voided = false;
  await page.route('**/api/v1/portfolios/demo/transactions/page?*', route => route.fulfill({json: {
    next_cursor: null, data: voided ? [] : [{id: 'trade-test', instrument_id: 'TEST.US', date: '2026-01-02',
      side: 'BUY', quantity: '1', price: '10', fees: '0', currency: 'USD', is_demo: false, version}],
  }}));
  await page.route('**/api/v1/portfolios/demo/transactions/trade-test/void', route => {
    expect(route.request().method()).toBe('PUT');
    const body = route.request().postDataJSON();
    if (body.version === 2) {
      version = 3;
      return route.fulfill({status: 409, json: {detail: 'A operação foi alterada. Atualize o histórico antes de anular.'}});
    }
    expect(body.version).toBe(3);
    if (body.reason === 'Teste de dependência') {
      return route.fulfill({status: 422, json: {detail: 'Uma venda posterior precisa desta compra.'}});
    }
    expect(body.reason).toBe('Registo fictício duplicado');
    voided = true;
    return route.fulfill({json: {id: 'trade-test', version: 4}});
  });

  await page.goto('/transactions?account=demo');
  const history = page.getByRole('region', {name: 'Histórico de transações'});
  const openVoid = async () => {
    await history.getByLabel(/Detalhes de TEST.US/).press('Enter');
    await history.getByText('Anular operação', {exact: true}).press('Enter');
  };
  const reason = history.getByLabel('Motivo da anulação');
  const submit = history.getByRole('button', {name: 'Confirmar anulação'});
  await openVoid();
  await reason.fill('Registo fictício duplicado');
  await submit.click();
  await expect(history.getByRole('alert')).toContainText('A operação foi alterada.');
  await history.getByRole('button', {name: 'Atualizar histórico'}).click();
  await openVoid();
  await reason.fill('Teste de dependência');
  await submit.click();
  await expect(history.getByRole('alert')).toHaveText('Uma venda posterior precisa desta compra.');
  await expect(history.getByRole('link', {name: 'TEST.US'})).toBeVisible();
  await reason.fill('Registo fictício duplicado');
  await submit.click();
  await expect(history.getByRole('status').filter({hasText: 'Operação anulada.'})).toBeVisible();
  await expect(history.getByText('Sem transações para estes filtros.')).toBeVisible();
});

test('manual trades identify the listing and reuse the same receipt after a timeout', async ({page}) => {
  const eur = {id: 'TEST.XETRA', name: 'Fundo fictício', exchange: 'XETRA', currency: 'EUR', isin: 'US0000000002'};
  const usd = {id: 'TEST.US', name: 'Fundo fictício', exchange: 'US', currency: 'USD'};
  await page.route('**/api/v1/portfolios', route => route.fulfill({json: [{id: 'demo', name: 'Demonstração'}]}));
  await page.route('**/api/v1/instruments/search?*', route => route.fulfill({json: {data: [eur, usd]}}));
  await page.route('**/api/v1/instruments/TEST.XETRA', route => route.fulfill({json: eur}));
  await page.route('**/api/v1/portfolios/demo/transactions/page?*', route => route.fulfill({json: {data: [], next_cursor: null}}));
  let firstRequestId: string | undefined;
  await page.route('**/api/v1/portfolios/demo/transactions', route => {
    if (route.request().method() !== 'POST') return route.fulfill({json: []});
    const body = route.request().postDataJSON();
    expect(body).toMatchObject({instrument_id: eur.id, currency: eur.currency,
      quantity: '1.25', price: '120', fees: '0.5'});
    if (!firstRequestId) {
      expect(body.request_id).toMatch(/^[\da-f-]{36}$/);
      firstRequestId = body.request_id;
      return route.fulfill({status: 504, json: {detail: 'O pedido excedeu o tempo limite.'}});
    }
    expect(body.request_id).toBe(firstRequestId);
    return route.fulfill({status: 201, json: {id: firstRequestId}});
  });

  await page.goto('/transactions?account=demo#registar');
  const dialog = page.getByRole('dialog', {name: 'Registo manual'});
  await dialog.getByLabel('Pesquisar ativo').fill('Fundo');
  await expect(dialog.getByRole('button', {name: /TEST\.US.*USD/})).toBeVisible();
  await dialog.getByRole('button', {name: /TEST\.XETRA.*EUR.*ISIN US0000000002/}).click();
  await dialog.getByLabel('Data', {exact: true}).fill('2026-01-02');
  await dialog.getByLabel('Preço unitário').fill('120');
  await dialog.getByLabel('Quantidade', {exact: true}).fill('0');
  await dialog.getByLabel('Comissões', {exact: true}).fill('0.5');
  await dialog.getByRole('button', {name: 'Guardar transação'}).click();
  const quantity = dialog.getByRole('spinbutton', {name: /Quantidade/});
  await expect(quantity).toHaveAccessibleDescription('Indica uma quantidade positiva com até oito casas decimais.');
  await dialog.getByRole('link', {name: /Indica uma quantidade/}).click();
  await expect(quantity).toBeFocused();
  await dialog.getByRole('spinbutton', {name: /Quantidade/}).fill('1.25');
  await expect(dialog.locator('.transaction-preview')).toContainText(/150,00.*€/);
  await dialog.getByRole('button', {name: 'Guardar transação'}).click();
  await expect(dialog.getByRole('alert')).toHaveText('O pedido excedeu o tempo limite.');
  await expect(dialog.getByLabel('Quantidade', {exact: true})).toHaveValue('1.25');
  await dialog.getByRole('button', {name: 'Guardar transação'}).click();
  await expect(dialog.getByText('Transação guardada.')).toBeVisible();

  await page.goto('/transactions?account=demo&instrument=TEST.XETRA#registar');
  await expect(dialog.getByRole('button', {name: 'Alterar ativo'})).toBeVisible();
  await expect(dialog.locator('.transaction-instrument')).toContainText('TEST.XETRA · XETRA · EUR');
});

test('CSV import validates a remapped header and explicit decimal separator', async ({page}) => {
  await page.route('**/api/v1/portfolio-imports/preview', route => {
    expect(route.request().postDataJSON()).toMatchObject({name: 'CSV de teste', transactions: [
      {instrument_id: 'AMD.US', date: '2026-01-02', side: 'BUY', quantity: '1.25', price: '223.47', currency: 'USD'},
    ]});
    return route.fulfill({json: {ready: {transactions: 1, payments: 0}, errors: [], warnings: []}});
  });
  await page.goto('/transactions?account=demo');
  await page.getByText('Importar transações e dividendos', {exact: true}).press('Enter');
  await page.getByLabel('Nome da nova conta').fill('CSV de teste');
  await page.getByLabel('Formato do lote').selectOption('csv');
  await page.getByLabel('Transações em CSV').fill('Ticker;date;side;quantity;price;currency\nAMD.US;2026-01-02;BUY;1,25;223,47;USD');
  await page.getByRole('button', {name: 'Ler cabeçalhos'}).press('Enter');
  const mapping = page.getByRole('group', {name: 'Associar colunas'});
  await expect(mapping.getByRole('status')).toHaveText('Separador de campos · Ponto e vírgula');
  await expect(mapping.getByText('AMD.US', {exact: true})).toBeVisible();
  await mapping.getByLabel('Código do ativo').selectOption('0');
  await page.getByRole('button', {name: 'Validar lote'}).press('Enter');
  await expect(page.getByRole('alert').filter({hasText: /separador decimal escolhido/})).toBeVisible();
  await page.getByLabel('Separador decimal').selectOption(',');
  await page.getByRole('button', {name: 'Validar lote'}).press('Enter');
  await expect(page.getByRole('region', {name: 'Pré-visualização da importação'})).toContainText('Operações validadas · 1');
});

test('CSV validation errors can be downloaded with the original physical line', async ({page}) => {
  await page.route('**/api/v1/portfolio-imports/preview', route => route.fulfill({json: {
    ready: {transactions: 0, payments: 0}, warnings: [], errors: [
      {category: 'transactions', line: 1, instrument: 'AMD.US', field: 'currency', message: 'Moeda inválida para o listing.'},
    ],
  }}));
  await page.goto('/transactions?account=demo');
  await page.getByText('Importar transações e dividendos', {exact: true}).press('Enter');
  await page.getByLabel('Nome da nova conta').fill('CSV de teste');
  await page.getByLabel('Formato do lote').selectOption('csv');
  await page.getByLabel('Transações em CSV').fill('instrument_id,date,side,quantity,price,currency\n\nAMD.US,2026-01-02,BUY,1,223.47,EUR');
  await page.getByRole('button', {name: 'Ler cabeçalhos'}).press('Enter');
  await page.getByRole('button', {name: 'Validar lote'}).press('Enter');
  await expect(page.getByText(/Linha 3.*Moeda inválida/)).toBeVisible();
  const batch = page.getByLabel('Transações em CSV');
  await expect(batch).toHaveAccessibleDescription(/Linha 3.*Moeda inválida/);
  await page.getByRole('button', {name: /Linha 3.*Moeda inválida/}).press('Enter');
  await expect(batch).toBeFocused();
  expect(await batch.evaluate((element: HTMLTextAreaElement) =>
    element.value.slice(element.selectionStart, element.selectionEnd))).toBe('AMD.US,2026-01-02,BUY,1,223.47,EUR');
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', {name: 'Descarregar erros'}).press('Enter');
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toBe('atlas-erros-importacao.json');
  const report = JSON.parse(await readFile(await download.path(), 'utf-8'));
  expect(report.errors).toMatchObject([{line: 3, field: 'currency'}]);
});

test('import review can exclude one operation and keep its original line numbers', async ({page}) => {
  let latestPreviewId = '';
  await page.route('**/api/v1/portfolio-imports/preview', route => {
    const body = route.request().postDataJSON();
    latestPreviewId = body.request_id;
    const issue = body.transactions.length === 2;
    return route.fulfill({json: {ready: {transactions: 1, payments: 0}, warnings: [],
      errors: issue ? [{category: 'transactions', line: 1, field: 'currency', message: 'Moeda inválida para o listing.'}] : [],
      preview_token: issue ? 'original' : 'revisto',
      position_impact: issue ? [] : [{instrument: 'AMD.US', before: '0', after: '2'}]}});
  });
  await page.route('**/api/v1/portfolio-imports', route => {
    const body = route.request().postDataJSON();
    expect(body.request_id).toBe(latestPreviewId);
    expect(body.preview_token).toBe('revisto');
    expect(body.transactions).toMatchObject([{instrument_id: 'AMD.US', currency: 'USD'}]);
    return route.fulfill({json: {id: 'demo', name: 'Lote fictício', transactions: 1, payments: 0}});
  });
  await page.goto('/transactions?account=demo');
  await page.getByText('Importar transações e dividendos', {exact: true}).press('Enter');
  await page.getByLabel('Nome da nova conta').fill('Lote fictício');
  await page.getByLabel('Formato do lote').selectOption('csv');
  await page.getByLabel('Transações em CSV').fill('instrument_id,date,side,quantity,price,currency\n\nAMD.US,2026-01-02,BUY,1,223.47,EUR\nAMD.US,2026-01-02,BUY,2,223.47,USD');
  await page.getByRole('button', {name: 'Ler cabeçalhos'}).click();
  await page.getByRole('button', {name: 'Validar lote'}).click();
  await page.getByRole('button', {name: 'Excluir linha 3', exact: true}).click();
  await page.getByText('Linhas excluídas nesta revisão · 1.', {exact: true}).click();
  await page.getByRole('button', {name: 'Repor operação da linha 3'}).click();
  await page.getByRole('button', {name: 'Excluir linha 3', exact: true}).click();
  await expect(page.getByRole('region', {name: 'Quantidades antes e depois'})).toContainText(/AMD\.US.*0.*2/);
  await page.getByRole('button', {name: 'Confirmar importação'}).click();
  await expect(page.getByText(/Lote fictício.*Operações importadas · 1/)).toBeVisible();
});

test('CSV upload reads a Windows-encoded file and prepares its mapped operations', async ({page}) => {
  await page.route('**/api/v1/portfolio-imports/preview', route => {
    expect(route.request().postDataJSON().transactions).toEqual([
      {instrument_id: 'AMD.US', date: '2026-01-02', side: 'BUY', quantity: '0.25', price: '223.47', currency: 'USD'},
    ]);
    return route.fulfill({json: {ready: {transactions: 1, payments: 0}, errors: [],
      warnings: [{category: 'transactions', line: 1, message: 'A moeda precisa de revisão.'}],
      duplicates: [{category: 'transactions', line: 1, message: 'Operação já registada.'}]}});
  });
  await page.goto('/transactions?account=demo');
  await expect(page.locator('.transaction-import select').first().locator('option')).toHaveCount(2);
  await page.getByText('Importar transações e dividendos', {exact: true}).press('Enter');
  await page.getByLabel('Nome da nova conta').fill('CSV fictício');
  const file = page.getByLabel('Carregar ficheiro de transações');
  await file.setInputFiles({
    name: 'carteira.csv', mimeType: 'text/csv', buffer: Buffer.alloc(0),
  });
  await expect(page.getByRole('alert').filter({hasText: 'O ficheiro está vazio'})).toBeVisible();
  await file.setInputFiles({
    name: 'carteira.csv', mimeType: 'text/csv',
    buffer: Buffer.from('instrument_id;date;Operação;quantity;price;currency\nAMD.US;2026-01-02;Compra;0,25;223,47;USD', 'latin1'),
  });
  await expect(page.getByText('carteira.csv')).toBeVisible();
  await expect(file).toHaveValue(/carteira\.csv$/);
  await expect(page.getByText('Compras e vendas lidas · 1.', {exact: true})).toBeVisible();
  await page.getByRole('button', {name: 'Validar lote'}).click();
  const review = page.getByRole('region', {name: 'Pré-visualização da importação'});
  await expect(review).toContainText('Operações validadas · 1');
  await expect(review).toContainText('Já registadas · 1. Avisos · 1. Erros a corrigir · 0.');
});

function demoXtbWorkbook(rows = [
    ['Account', 'demo'],
    ['Currency', 'EUR'],
    ['Type', 'Ticker', 'Time', 'ID', 'Comment', 'Amount', 'Product', 'Commission'],
    ['Stock sell', 'AMD.US', '2026-01-03 10:00:00', 'sale-test', 'CLOSE BUY 0.125/1 @ 224.75', '25', 'Stock'],
    ['Dividend', 'AMD.US', '2026-01-03 09:00:00', 'div-test', '', '2', 'Stock'],
    ['Withholding tax', 'AMD.US', '2026-01-03 09:00:00', 'tax-test', '', '-0.3', 'Stock'],
    ['Dividend', 'AMD.US', '2026-01-03 09:00:00', 'zero-dividend-test', '', '0.0', 'Stock'],
    ['Stock purchase', 'AMD.US', '2026-01-02 10:00:00', 'buy-test', 'OPEN BUY AMD.US 0.25/1 @ 223.47', '-50', 'Stock', '-1'],
    ['Deposit', '', '2026-01-01 10:00:00', 'deposit-test', '', '100', ''],
    ['Free funds interest', '', '2026-01-02 10:00:00', 'interest-test', '', '1', ''],
  ]) {
  const sheet = rows.map((row, index) => {
    const number = index + 1;
    const cells = row.map((cell, column) => '<c r="' + 'ABCDEFGHI'[column] + number +
      '" t="inlineStr"><is><t>' + cell + '</t></is></c>').join('');
    return '<row r="' + number + '">' + cells + '</row>';
  }).join('');
  const spreadsheet = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
  const office = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const relationships = 'http://schemas.openxmlformats.org/package/2006/relationships';
  return Buffer.from(zipSync({
    '[Content_Types].xml': strToU8('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
      '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>'),
    '_rels/.rels': strToU8('<Relationships xmlns="' + relationships + '"><Relationship Id="rId1" Type="' + office +
      '/officeDocument" Target="xl/workbook.xml"/></Relationships>'),
    'xl/workbook.xml': strToU8('<workbook xmlns="' + spreadsheet + '" xmlns:r="' + office +
      '"><sheets><sheet name="Cash Operations" sheetId="1" r:id="rId1"/></sheets></workbook>'),
    'xl/_rels/workbook.xml.rels': strToU8('<Relationships xmlns="' + relationships + '"><Relationship Id="rId1" Type="' + office +
      '/worksheet" Target="worksheets/sheet1.xml"/></Relationships>'),
    'xl/worksheets/sheet1.xml': strToU8('<worksheet xmlns="' + spreadsheet + '"><sheetData>' + sheet + '</sheetData></worksheet>'),
  }));
}

test('XTB Excel upload reviews trades, fees and dividends before saving', async ({page}) => {
  let preview: unknown;
  let saves = 0;
  await page.route('**/api/v1/instruments/metadata?*', route => route.fulfill({json: {
    data: {'AMD.US': {id: 'AMD.US', currency: 'USD', instrument_type: 'Common Stock'}},
  }}));
  await page.route('**/api/v1/portfolio-imports/preview', route => {
    preview = route.request().postDataJSON();
    expect(preview).toMatchObject({name: 'XTB fictícia',
      payments: [{instrument_id: 'AMD.US', payment_date: '2026-01-03', currency: 'EUR', received_amount: '1.7',
        withheld_tax: '0.3', external_reference: 'div-test'}],
    });
    const request = route.request().postDataJSON();
    expect(request.payments).toHaveLength(1);
    if (request.transactions.length) expect(request.transactions).toMatchObject([
      {instrument_id: 'AMD.US', side: 'BUY', quantity: '0.25', price: '223.47', currency: 'USD', external_reference: 'buy-test',
        fees: '1', fee_currency: 'EUR'},
      {instrument_id: 'AMD.US', side: 'SELL', quantity: '0.125', price: '224.75', currency: 'USD', external_reference: 'sale-test'},
    ]);
    return route.fulfill({json: {ready: {transactions: request.transactions.length, payments: 1}, warnings: [], errors: [], preview_token: 'review-test'}});
  });
  await page.route('**/api/v1/portfolio-imports', route => {
    saves++;
    expect(route.request().postDataJSON()).toEqual({...preview as object, preview_token: 'review-test'});
    return route.fulfill({json: {id: 'xtb-demo', name: 'XTB fictícia', transactions: 0, payments: 1}});
  });
  await page.goto('/transactions?account=demo');
  await expect(page.locator('.transaction-import select').first().locator('option')).toHaveCount(2);
  await page.getByText('Importar transações e dividendos', {exact: true}).press('Enter');
  await page.getByLabel('Nome da nova conta').fill('XTB fictícia');
  const file = page.getByLabel('Carregar ficheiro de transações');
  await file.setInputFiles({
    name: 'relatorio.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: Buffer.from('Excel inválido'),
  });
  await expect(page.getByRole('alert').filter({hasText: 'Não foi possível ler o Excel'})).toBeVisible();
  await expect(page.getByRole('button', {name: 'Validar lote'})).toBeDisabled();
  await file.setInputFiles({
    name: 'relatorio.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: demoXtbWorkbook(),
  });
  await expect(page.getByText(/Compras e vendas lidas · 2.*Outras linhas ignoradas · 2/)).toBeVisible();
  await expect(page.getByText(/Linha 7 da XTB · Dividendo a zero/)).toBeVisible();
  await page.getByText('Ver linhas excluídas', {exact: true}).press('Enter');
  await expect(page.getByText('Depósitos e levantamentos', {exact: true})).toBeVisible();
  await expect(page.getByText('Juros sobre saldo e respetivas retenções', {exact: true})).toBeVisible();
  await page.getByRole('button', {name: 'Validar lote'}).click();
  const review = page.getByRole('region', {name: 'Pré-visualização da importação'});
  await review.getByText('Ver operações do relatório', {exact: true}).click();
  await expect(review.getByText(/AMD\.US · Compra · 0\.25 × 223\.47 USD · Comissão 1 EUR/)).toBeVisible();
  await expect(review.getByText(/Dividendo recebido 1\.7 EUR · Retenção 0\.3 EUR/)).toBeVisible();
  await page.getByLabel('Importar apenas dividendos').check();
  await expect(review).toBeHidden();
  await page.getByRole('button', {name: 'Validar lote'}).click();
  await expect(review).toContainText('Operações validadas · 0. Pagamentos validados · 1.');
  expect(saves).toBe(0);
  await review.getByRole('button', {name: 'Confirmar importação'}).click();
  await expect(page.getByText(/Operações importadas · 0. Dividendos importados · 1/)).toBeVisible();
  expect(saves).toBe(1);
});

test('XTB upload and destination automatically prepare the batch without currency or listing fields', async ({page}) => {
  let previews = 0;
  await page.route('**/api/v1/instruments/metadata?*', route => route.fulfill({json: {data: {}}}));
  await page.route('**/api/v1/instruments/search?q=DEMOFUND&exchange=XETRA', route => route.fulfill({json: {data: [
    {id: 'DEMOFUND.F', currency: 'EUR', instrument_type: 'ETF'},
    {id: 'DEMOFUND.XETRA', currency: 'EUR', instrument_type: 'ETF'},
  ]}}));
  await page.route('**/api/v1/portfolios/demo/imports/preview', route => {
    previews++;
    expect(route.request().postDataJSON()).toMatchObject({
      transactions: [{instrument_id: 'DEMOFUND.XETRA', currency: 'EUR', side: 'BUY'}],
      payments: [{instrument_id: 'DEMOFUND.XETRA', currency: 'EUR', received_amount: '2'}],
    });
    return route.fulfill({json: {ready: {transactions: 1, payments: 1}, warnings: [], errors: [], preview_token: 'fixture'}});
  });
  await page.goto('/transactions?account=demo');
  await page.getByText('Importar transações e dividendos', {exact: true}).click();
  await page.getByLabel('Carregar ficheiro de transações').setInputFiles({
    name: 'EUR_123_2026-01-01_2026-02-28.xlsx',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer: demoXtbWorkbook([
      ['Type', 'Ticker', 'Time', 'ID', 'Comment', 'Amount'],
      ['ETF purchase', 'DEMOFUND.DE', '2026-01-02 10:00:00', 'trade-fixture', 'OPEN BUY 1 @ 10', '-10'],
      ['Dividend', 'DEMOFUND.DE', '2026-02-02 10:00:00', 'payment-fixture', '', '2'],
    ]),
  });
  await page.getByLabel('Destino da importação').selectOption('demo');
  await expect(page.getByRole('region', {name: 'Pré-visualização da importação'})).toContainText('Operações validadas · 1');
  await expect(page.getByLabel('Moeda da conta XTB')).toHaveCount(0);
  await expect(page.getByText('Confirmar listagens', {exact: true})).toHaveCount(0);
  await expect(page.getByRole('button', {name: 'Confirmar importação'})).toBeEnabled();
  expect(previews).toBe(1);
});

test('Trading 212 CSV previews from the selected destination without manual mapping', async ({page}) => {
  await page.route('**/api/v1/instruments/search?q=US0000000001', route => route.fulfill({json: {data: [
    {id: 'DEMO.US', isin: 'US0000000001', currency: 'USD'},
  ]}}));
  await page.route('**/api/v1/portfolios/demo/imports/preview', route => {
    expect(route.request().postDataJSON()).toMatchObject({transactions: [
      {instrument_id: 'DEMO.US', currency: 'USD', quantity: '1', price: '10', import_source: 'trading212'},
    ]});
    return route.fulfill({json: {ready: {transactions: 1, payments: 0}, warnings: [], errors: [], preview_token: 'fixture'}});
  });
  await page.goto('/transactions?account=demo');
  await page.getByText('Importar transações e dividendos', {exact: true}).click();
  await page.getByLabel('Destino da importação').selectOption('demo');
  await page.getByLabel('Carregar ficheiro de transações').setInputFiles({
    name: 'trading212.csv', mimeType: 'text/csv',
    buffer: Buffer.from('Action,Time,ISIN,Ticker,No. of shares,Price / share,Currency (Price / share),ID\n' +
      'Market buy,2026-01-02 10:00:00,US0000000001,DEMO,1,10,USD,T-1'),
  });
  await expect(page.getByRole('region', {name: 'Pré-visualização da importação'})).toContainText('Operações validadas · 1');
  await expect(page.getByText('Associar colunas', {exact: true})).toHaveCount(0);
});

test('XTB Excel cash upload asks for currency and sends only deposits and withdrawals', async ({page}) => {
  let inserted = false;
  const csv = ['referencia;data;tipo;moeda;valor', '"XTB:deposit-test";2026-01-02;DEPOSIT;EUR;15.125',
    '"XTB:withdraw-test";2026-01-03;WITHDRAWAL;USD;5'].join('\n');
  await page.route('**/api/v1/portfolios/demo/cash-imports/preview', route => {
    expect(route.request().postDataJSON()).toEqual({csv});
    return route.fulfill({json: {ready: inserted ? 0 : 2, duplicates: inserted ? 2 : 0, issues: [], preview_token: 'fixture',
      summary: inserted ? [] : [{kind: 'DEPOSIT', currency: 'EUR', count: 1, amount: '15.125'},
        {kind: 'WITHDRAWAL', currency: 'USD', count: 1, amount: '5'}]}});
  });
  await page.route('**/api/v1/portfolios/demo/cash-imports', route => {
    expect(route.request().postDataJSON()).toEqual({csv, preview_token: 'fixture'});
    inserted = true;
    return route.fulfill({json: {inserted: 2, duplicates: 0}});
  });
  const fixture = demoXtbWorkbook([
    ['Type', 'Time', 'ID', 'Amount', 'Currency'],
    ['Deposit', '2026-01-02', 'deposit-test', '15.125'],
    ['Withdrawal', '2026-01-03', 'withdraw-test', '-5', 'USD'],
    ['Dividend', '2026-01-04', 'div-test', '2', 'USD'],
  ]);
  await page.goto('/movements?account=demo');
  const trigger = page.getByText('Importar extrato de caixa', {exact: true});
  await trigger.press('Enter');
  await page.getByLabel('Ficheiro do extrato').setInputFiles({name: 'relatorio.xlsx',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: fixture});
  await page.getByLabel('Moeda da conta XTB').fill('EUR');
  const previewButton = page.getByRole('button', {name: 'Pré-visualizar extrato'});
  await previewButton.click();
  const review = page.getByRole('region', {name: 'Pré-visualização do extrato'});
  await expect(review).toContainText('Registos novos · 2');
  await expect(review).toContainText('Depósito');
  await expect(review).toContainText('Levantamento');
  expect(inserted).toBe(false);
  await review.getByRole('button', {name: 'Importar registos'}).click();
  await expect(page.getByText('Extrato importado. Registos novos · 2 | Já existentes · 0')).toBeVisible();
  await previewButton.click();
  await expect(review).toContainText('Já existentes · 2');
  await expect(review.getByRole('button', {name: 'Importar registos'})).toBeDisabled();
});

test('CSV mapping is restored for the same headers and separator', async ({page}) => {
  let stored: {path: string; config: unknown} | undefined;
  await page.route('**/api/v1/import-formats/csv/*', route => {
    const path = new URL(route.request().url()).pathname;
    if (route.request().method() === 'PUT') {
      stored = {path, config: route.request().postDataJSON()};
      return route.fulfill({json: stored.config});
    }
    return route.fulfill({body: JSON.stringify(stored?.path === path ? stored.config : null),
      contentType: 'application/json'});
  });
  const load = async (quantity: string) => {
    await page.goto('/transactions?account=demo');
    await expect(page.locator('.transaction-import select').first().locator('option')).toHaveCount(2);
    await page.getByText('Importar transações e dividendos', {exact: true}).press('Enter');
    await page.getByLabel('Formato do lote').selectOption('csv');
    await page.getByLabel('Transações em CSV').fill(
      'Symbol;date;side;quantity;price;currency\nAMD.US;2026-01-02;BUY;' + quantity + ';223,47;USD');
    await page.getByRole('button', {name: 'Ler cabeçalhos'}).click();
  };
  await load('1,25');
  await page.getByRole('combobox', {name: /^Código do ativo/}).selectOption('0');
  await page.getByLabel('Separador decimal').selectOption(',');
  await page.getByRole('button', {name: 'Guardar mapeamento'}).click();
  await expect(page.getByText('Mapeamento guardado.')).toBeVisible();
  await load('2,75');
  await page.getByRole('button', {name: 'Carregar mapeamento'}).click();
  await expect(page.getByText('Mapeamento carregado.')).toBeVisible();
  await expect(page.getByRole('combobox', {name: /^Código do ativo/})).toHaveValue('0');
  await expect(page.getByLabel('Separador decimal')).toHaveValue(',');
});

test('import history shows why a later sale blocks reversal', async ({page}) => {
  const id = '8cdcbf45-1964-4308-bbd6-9992fddb9700';
  await page.route('**/api/v1/portfolios/demo/imports', route => route.fulfill({json: {data: [
    {portfolio_id: 'demo', request_id: id, imported_at: '2026-01-08T15:30:00Z', transactions: 2, payments: 1},
  ], more: false}}));
  await page.route(`**/api/v1/portfolios/demo/imports/${id}/reversal-preview`, route => {
    expect(route.request().method()).toBe('GET');
    return route.fulfill({json: {allowed: false, reasons: ['Uma venda posterior depende deste lote.']}});
  });
  await page.route(`**/api/v1/portfolios/demo/imports/${id}/entries`, route => route.fulfill({json: {data: [
    {id: '1', kind: 'transaction', status: 'active', instrument: 'AMD.US', operation_date: '2026-01-02', currency: 'USD', version: 2, side: 'BUY'},
    {id: '2', kind: 'transaction', status: 'unavailable'},
    {id: '3', kind: 'dividend-payment', status: 'voided', instrument: 'TEST.EU', operation_date: '2026-01-06', currency: 'EUR', version: 2},
  ]}}));
  await page.goto('/transactions?account=demo');
  await page.getByText('Histórico de importações', {exact: true}).press('Enter');
  const batch = page.getByRole('listitem').filter({hasText: id});
  await expect(batch.getByText('2 transações · 1 pagamento')).toBeVisible();
  await batch.getByText('Operações do lote', {exact: true}).press('Enter');
  const entries = batch.getByRole('region', {name: 'Operações do lote'});
  await expect(entries.getByRole('row', {name: /Compra.*AMD\.US.*USD 2 Ativa/})).toBeVisible();
  await expect(entries.getByRole('row', {name: /Dividendo.*TEST\.EU.*EUR 2 Anulada/})).toBeVisible();
  await expect(entries.getByText('Indisponível', {exact: true})).toBeVisible();
  await batch.getByRole('button', {name: 'Simular anulação'}).press('Enter');
  await expect(batch.getByRole('status')).toContainText('Uma venda posterior depende deste lote.');
  await expect(batch.getByRole('button', {name: 'Confirmar anulação'})).toHaveCount(0);
});

test('existing-account import submits the reviewed token with the same batch', async ({page}) => {
  let reviewed: object | undefined;
  await page.route('**/api/v1/portfolios/demo/imports/preview', route => {
    reviewed = route.request().postDataJSON();
    return route.fulfill({json: {preview_token: 'reviewed-batch', ready: {transactions: 1, payments: 1}, errors: [], warnings: []}});
  });
  await page.route('**/api/v1/portfolios/demo/imports', route => {
    expect(route.request().postDataJSON()).toEqual({...reviewed, preview_token: 'reviewed-batch'});
    return route.fulfill({status: 201, json: {id: 'demo', name: 'Demonstração', transactions: 1, payments: 1}});
  });
  await page.goto('/transactions?account=demo');
  await page.getByText('Importar transações e dividendos', {exact: true}).press('Enter');
  await page.getByLabel('Destino da importação').selectOption('demo');
  await page.getByLabel('Transações e dividendos em JSON').fill(JSON.stringify({transactions: [
    {instrument_id: 'AMD.US', date: '2026-01-02', side: 'BUY', quantity: '1', price: '223.47', currency: 'USD'},
  ], payments: [{instrument_id: 'AMD.US', payment_date: '2026-01-03', received_amount: '0.25', currency: 'USD'}]}));
  await page.getByRole('button', {name: 'Validar lote'}).press('Enter');
  await page.getByRole('button', {name: 'Confirmar importação'}).press('Enter');
  await expect(page.getByText(/Dividendos importados · 1/)).toBeVisible();
});

test('realized sales show dated cost basis and the trade currency', async ({page}) => {
  await page.route('**/api/v1/portfolios/demo/realized-sales?*', route => {
    const filters = new URL(route.request().url()).searchParams;
    expect(filters.get('start')).toBe('2026-01-03');
    return route.fulfill({json: {method: 'weighted_average_cost', data: [
      {id: 'sale', portfolio_id: 'demo', instrument_id: 'TEST.XETRA', date: '2026-01-04', cost_as_of: '2026-01-04',
        currency: 'EUR', cost_basis: '132', net_proceeds: '159', gain: '27', fees: '1'},
      {id: 'other', portfolio_id: 'demo', instrument_id: 'OTHER.XETRA', date: '2026-01-04', cost_as_of: '2026-01-03',
        currency: 'EUR', cost_basis: '24', net_proceeds: '20', gain: '-4', fees: '2'},
    ]}});
  });
  await page.goto('/transactions?account=demo&from=2026-01-03&q=TEST.XETRA&side=SELL&vendas=1#vendas');
  const sale = page.getByRole('row', {name: /TEST.XETRA/});
  await expect(sale.locator('time')).toHaveCount(2);
  await expect(sale.locator('time').first()).toHaveAttribute('datetime', '2026-01-04');
  await expect(sale.getByRole('cell', {name: /^1,00\s*€/})).toBeVisible();
  await expect(page.getByRole('row', {name: /OTHER.XETRA/})).toHaveCount(0);
  await expect(sale.getByRole('cell', {name: /\+27,00\s*€/})).toBeVisible();
});

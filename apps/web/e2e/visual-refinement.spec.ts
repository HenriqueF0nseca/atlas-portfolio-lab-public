import {expect, test} from '@playwright/test';

const year = new Date().getFullYear();
const iso = (day: string) => `${year}-${day}`;
const assets = Array.from({length: 24}, (_, index) => ({
  id: `TEST${index + 1}.${index % 2 ? 'XETRA' : 'US'}`,
  name: index === 0 ? 'Empresa Fictícia de Tecnologia e Infraestruturas Internacionais' : `Ativo fictício ${index + 1}`,
  currency: index % 2 ? 'EUR' : 'USD',
}));

test('wide settings table scrolls by keyboard at 200 percent layout zoom', async ({page}) => {
  await page.setViewportSize({width: 640, height: 900});
  await page.goto('/settings');
  await page.addStyleTag({content: 'html { zoom: 2; }'});
  const summary = page.getByText('Moedas suportadas', {exact: true});
  await summary.press('Enter');
  const table = page.getByRole('region', {name: 'Suporte por moeda'});
  await page.keyboard.press('Tab');
  await expect(table).toBeFocused();
  await expect(table.getByRole('columnheader', {name: 'Comissões'})).toHaveAttribute('scope', 'col');
  await table.press('ArrowRight');
  await expect.poll(() => table.evaluate(node => node.scrollLeft)).toBeGreaterThan(0);
});

test('focus survives forced colors and contrast meets the control threshold', async ({page}) => {
  await page.goto('/transactions');
  const colors = () => page.evaluate(() => {
    const variables = getComputedStyle(document.documentElement);
    return ['--text', '--text-muted', '--accent', '--border-strong', '--input', '--panel',
      '--action', '--action-text', '--positive', '--negative']
      .map(name => variables.getPropertyValue(name).trim());
  });
  const luminance = (hex: string) => {
    const digits = hex.slice(1);
    const expanded = digits.length === 3 ? [...digits].map(digit => digit.repeat(2)).join('') : digits;
    const channels = expanded.match(/../g)!.map(channel => Number.parseInt(channel, 16) / 255)
      .map(channel => channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4);
    return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
  };
  const contrast = (left: number, right: number) => (Math.max(left, right) + 0.05) / (Math.min(left, right) + 0.05);
  const theme = page.getByRole('button', {name: 'Modo escuro'});
  for (const mode of ['light', 'dark']) {
    if (mode === 'dark') await theme.press('Enter');
    await expect(page.locator('html')).toHaveAttribute('data-theme', mode);
    const [text, muted, accent, border, input, panel, action, actionText, positive, negative] = (await colors()).map(luminance);
    for (const foreground of [text, muted, accent, positive, negative]) {
      expect(contrast(foreground, panel)).toBeGreaterThanOrEqual(4.5);
    }
    expect(contrast(actionText, action)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(border, input)).toBeGreaterThanOrEqual(3);
  }
  await page.emulateMedia({forcedColors: 'active', reducedMotion: 'reduce'});
  const trigger = page.getByRole('link', {name: 'Adicionar transação', exact: true});
  await trigger.press('Enter');
  const close = page.getByRole('button', {name: 'Fechar registo manual'});
  await expect(close).toBeFocused();
  await expect(close).toHaveCSS('outline-style', 'solid');
  await page.keyboard.press('Escape');
  await expect(trigger).toBeFocused();
  await expect(trigger).toHaveCSS('outline-style', 'solid');
});

test('theme changes recolor an open chart and persist after reload', async ({page}) => {
  await page.route('**/api/v1/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/history')) return route.fulfill({json: {
      source: 'FIXTURE', data: [{date: iso('01-04'), value: '100'}, {date: iso('01-05'), value: '110'}],
    }});
    return route.fulfill({json: path.endsWith('/portfolios') ? [] : {}});
  });
  await page.goto('/performance?view=value&period=max');
  const darkMode = page.getByRole('button', {name: 'Modo escuro'});
  const lightMode = page.getByRole('button', {name: 'Modo claro'});
  const chart = page.getByRole('img', {name: 'Histórico em USD, 2 observações'});
  const stroke = (color: string) => chart.locator(`[stroke="${color}" i]`);
  await expect(stroke('#6537b5').first()).toBeVisible();
  await darkMode.press('Enter');
  await expect(lightMode).toBeFocused();
  await expect(stroke('#c5a5ff').first()).toBeVisible();
  await page.screenshot({path: test.info().outputPath('atlas-modo-escuro.png'), style: 'nextjs-portal {display:none}'});
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect(stroke('#c5a5ff').first()).toBeVisible();
  await lightMode.press('Space');
  await expect(darkMode).toBeFocused();
  await expect(stroke('#6537b5').first()).toBeVisible();
  await page.screenshot({path: test.info().outputPath('atlas-modo-claro.png'), style: 'nextjs-portal {display:none}'});
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
});

test('trade, import and cash forms follow their visible keyboard order', async ({page}) => {
  await page.route('**/api/v1/portfolios', route => route.fulfill({json: [{id: 'demo', name: 'Demonstração'}]}));
  await page.goto('/transactions?account=demo');
  const add = page.getByRole('link', {name: 'Adicionar transação', exact: true});
  await add.press('Enter');
  const trade = page.getByRole('dialog', {name: 'Registo manual'});
  await expect(trade.getByRole('button', {name: 'Fechar registo manual'})).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(trade.getByRole('combobox', {name: 'Conta para registar'})).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(trade.getByRole('textbox', {name: 'Pesquisar ativo'})).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(trade).toBeHidden();
  await expect(add).toBeFocused();

  const importSummary = page.getByText('Importar transações e dividendos', {exact: true});
  await importSummary.click();
  await expect(importSummary.locator('..')).toHaveAttribute('open', '');
  await expect(page.getByLabel('Destino da importação')).toBeEnabled();
  await importSummary.focus();
  await page.keyboard.press('Tab');
  await expect(page.getByLabel('Carregar ficheiro de transações')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByLabel('Destino da importação')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByLabel('Nome da nova conta')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByLabel('Formato do lote')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByLabel('Transações e dividendos em JSON')).toBeFocused();

  await page.goto('/movements?account=demo');
  const cashSummary = page.getByText('Registar movimento de caixa', {exact: true});
  const cash = page.locator('details').filter({has: cashSummary});
  await cashSummary.press('Enter');
  await expect(cash.getByRole('combobox').first()).toBeVisible();
  await page.keyboard.press('Tab');
  await expect(cash.getByRole('combobox').first()).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(cash.getByLabel('Data', {exact: true})).toBeFocused();
  const destination = cash.getByLabel('Conta de destino');
  for (let step = 0; step < 5; step++) {
    await page.keyboard.press('Tab');
    if (await destination.evaluate(element => element === document.activeElement)) break;
    await expect(cash.getByLabel('Data', {exact: true})).toBeFocused();
  }
  await expect(destination).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(cash.getByLabel('Montante', {exact: true})).toBeFocused();
});

test('cash import opens from the transaction link and fits touch controls at 320px', async ({page}, info) => {
  test.skip(info.project.name !== 'mobile', 'Percurso de toque');
  await page.setViewportSize({width: 320, height: 800});
  await page.route('**/api/v1/portfolios', route => route.fulfill({json: [{id: 'demo', name: 'Demonstração'}]}));
  await page.goto('/transactions?account=demo');
  await expect(page.locator('.transaction-import select').first().locator('option')).toHaveCount(2);
  await page.getByText('Importar transações e dividendos', {exact: true}).press('Enter');
  await page.getByLabel('Destino da importação').selectOption('demo');
  await page.getByLabel('Formato do lote').selectOption('xtb');
  await page.getByRole('link', {name: 'Importar extrato de caixa'}).click();

  await expect(page).toHaveURL(/\/movements\?account=demo#importar-extrato$/);
  const file = page.getByLabel('Ficheiro do extrato');
  await expect(file).toBeVisible();
  await expect(file).toHaveAccessibleDescription(/Excel da xStation/);
  expect((await file.boundingBox())?.height).toBeGreaterThanOrEqual(44);
  const preview = page.getByRole('button', {name: 'Pré-visualizar extrato'});
  expect((await preview.boundingBox())?.height).toBeGreaterThanOrEqual(44);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test.describe('numeric entry with touch enabled', () => {
  test.use({hasTouch: true});

  test('cash and trade forms request the appropriate keyboard', async ({page}, info) => {
    test.skip(info.project.name !== 'mobile', 'Percurso de toque');
    await page.setViewportSize({width: 320, height: 800});
    await page.route('**/api/v1/portfolios', route => route.fulfill({json: [{id: 'demo', name: 'Demonstração'}]}));
    await page.goto('/movements?account=demo');
    const cashSummary = page.getByText('Registar movimento de caixa', {exact: true});
    await cashSummary.tap();
    const amount = page.locator('details').filter({has: cashSummary}).getByLabel('Montante', {exact: true});
    await amount.tap();
    await expect(amount).toBeFocused();
    await expect(amount).toHaveAttribute('inputmode', 'decimal');
    await amount.fill('12.34');
    await expect(amount).toHaveValue('12.34');

    await page.goto('/transactions?account=demo');
    await page.getByRole('link', {name: 'Adicionar transação', exact: true}).tap();
    const trade = page.getByRole('dialog', {name: 'Registo manual'});
    await expect(trade.getByLabel('Ordem no dia (opcional)')).toHaveAttribute('inputmode', 'numeric');
    await expect(trade.getByLabel('Quantidade')).toHaveAttribute('inputmode', 'decimal');
  });
});

for (const width of [320, 390, 768, 894, 1280]) {
test(`layouts handle dense positions and mixed currencies at ${width}px`, async ({page}, info) => {
  test.skip(info.project.name !== (width < 500 ? 'mobile' : 'desktop'), 'Um projeto por largura');
  await page.setViewportSize({width, height: width < 500 ? 844 : 900});
  const capture = (name: string) => page.screenshot({
    path: info.outputPath(name + '.png'), animations: 'disabled', style: 'nextjs-portal {display:none}',
  });
  let positionsUnavailable = false;
  await page.route('**/api/v1/**', route => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    if (path === '/api/v1/portfolios') return route.fulfill({json: [
      {id: 'demo', name: 'Carteira fictícia para teste'},
      {id: 'empty', name: 'Conta vazia'},
      {id: 'a', name: 'Carteira de investimentos com um nome longo para o teste — A'},
      {id: 'b', name: 'Carteira de investimentos com um nome longo para o teste — B'},
    ]});
    if (path.includes('/portfolios/empty/')) {
      if (path.endsWith('/positions')) return route.fulfill({json: {}});
      if (path.endsWith('/history')) return route.fulfill({json: {source: 'DADOS FICTÍCIOS DE TESTE', data: []}});
      if (path.endsWith('/transactions/page')) return route.fulfill({json: {data: [], next_cursor: null}});
    }
    if (path === '/api/v1/portfolios/b/positions' && positionsUnavailable) {
      return route.fulfill({status: 503, json: {detail: 'Posições temporariamente indisponíveis.'}});
    }
    if (path.endsWith('/positions')) return route.fulfill({json: Object.fromEntries(assets.map(asset => [asset.id,
      {quantity: '1.5', cost: '135.21', currency: asset.currency}]))});
    if (path.endsWith('/history')) return route.fulfill({json: {
      source: 'DADOS FICTÍCIOS DE TESTE', data: [{date: iso('09-02'), value: '1040'}, {date: iso('10-02'), value: '1020'},
        {date: iso('11-02'), value: '1030', source_dates: [iso('11-02')]},
        {date: iso('11-03'), value: '1030', forward_filled: true, source_dates: [iso('11-02')]}],
      positions: Object.fromEntries(assets.map((asset, index) => [asset.id, String(140 - index * 5)])),
      end_of_day_twr: '-0.02', end_of_day_twr_series: [
        {date: iso('09-02'), factor: '1'}, {date: iso('10-02'), factor: '0.97'},
        {date: iso('11-02'), factor: '0.98'}, {date: iso('11-03'), factor: '0.98'}],
    }});
    if (path.endsWith('/dividend-payments')) return route.fulfill({json: {data: [], totals: {USD: '6.31', EUR: '2.15'}}});
    if (path.endsWith('/dividend-projection')) return route.fulfill({json: {scheduled: [
      {instrument: 'PAST.US', payment_date: (year - 1) + '-01-01'},
      {instrument: 'UNDATED.US', payment_date: null},
      {instrument: 'LATER.US', payment_date: (year + 1) + '-02-01'},
      {instrument: 'NEXT.US', payment_date: (year + 1) + '-01-01'},
    ]}});
    if (path.endsWith('/transactions/page')) {
      const rows = assets.map((asset, index) => ({
        id: asset.id, instrument_id: asset.id, date: index > 0 && index < 7 ? iso('05-14') : iso('09-10'), side: index % 2 ? 'SELL' : 'BUY',
        quantity: '1.25', price: String(125 + index), fees: '0.50', currency: asset.currency, is_demo: true,
      })).sort((left, right) => right.date.localeCompare(left.date) || right.id.localeCompare(left.id));
      const offset = Number(url.searchParams.get('cursor') ?? 0);
      const end = offset + Number(url.searchParams.get('limit'));
      return route.fulfill({json: {data: rows.slice(offset, end), next_cursor: end < rows.length ? String(end) : null}});
    }
    if (path.endsWith('/dividends')) {
      const empty = url.searchParams.get('start')?.startsWith(String(year - 1));
      return route.fulfill({json: {source: 'DADOS FICTÍCIOS DE TESTE', unavailable: [], stale: false,
        data: empty ? [] : assets.slice(0, 4).map(asset => ({instrument: asset.id, date: iso('05-14'),
          payment_date: iso('06-01'), quantity: '1.25', gross_estimate: '3.5', currency: asset.currency})),
        monthly: empty ? {} : {[iso('05')]: {USD: '7', EUR: '7'}},
      }});
    }
    if (path.endsWith('/instruments/metadata')) {
      const requested = url.searchParams.getAll('symbols');
      return route.fulfill({json: {data: Object.fromEntries(assets.filter(asset => requested.includes(asset.id))
        .map(asset => [asset.id, asset]))}});
    }
    const instrument = assets.find(asset => path.endsWith('/instruments/' + asset.id));
    return route.fulfill({json: instrument ?? {data: []}});
  });

  const noOverflow = async () => expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.goto('/portfolio?account=demo');
  await expect(page.getByText('Avaliação com o último fecho disponível', {exact: true})).toBeVisible();
  await expect(page.locator('#resumo .chart')).toHaveCount(0);
  const sections = page.getByRole('navigation', {name: 'Secções da carteira'});
  if (width <= 980) {
    await expect(sections.getByRole('link')).toHaveCount(3);
    for (const link of await sections.getByRole('link').all()) {
      await expect(link).toBeInViewport({ratio: 1});
      expect((await link.boundingBox())?.height).toBeGreaterThanOrEqual(48);
    }
    const more = sections.locator('.portfolio-related-menu summary');
    await expect(more).toHaveAccessibleName('Mais');
    expect((await more.boundingBox())?.height).toBeGreaterThanOrEqual(48);
    await more.press('Enter');
    await expect(sections.getByRole('link', {name: 'Dividendos'})).toHaveAttribute('href', '/dividends?account=demo');
    await expect(sections.getByRole('link')).toHaveCount(7);
    const dividends = sections.getByRole('link', {name: 'Dividendos'});
    await dividends.press('Escape');
    await expect(more).toBeFocused();
    await expect(sections.getByRole('link')).toHaveCount(3);
  }
  await noOverflow();
  await capture('carteira');
  await sections.getByRole('link', {name: 'Posições', exact: true}).click();
  await expect(page.getByText(assets[0].name, {exact: true})).toBeVisible();
  await expect(page.locator('#posicoes tbody tr')).toHaveCount(assets.length);
  if (width === 390) {
    await expect(page.locator('#posicoes tbody tr').first()).toBeInViewport({ratio: 0.5});
  }
  await noOverflow();
  await capture('posicoes');
  await sections.getByRole('link', {name: 'Resumo', exact: true}).click();
  await page.getByRole('button', {name: 'Máximo', exact: true}).click();
  await expect(page.locator('#resumo .chart')).toBeVisible();
  const account = page.getByRole('combobox', {name: 'Conta', exact: true});
  await account.focus();
  await account.press('End');
  await expect(account).toHaveValue('b');
  await expect(page.locator('.account-select-name')).toHaveText(/— B$/);
  await noOverflow();

  await page.goto('/transactions?account=demo');
  await expect(page.locator('.trade-line')).toHaveCount(20);
  const firstOperation = page.locator('.trade-line').first().getByRole('link');
  await firstOperation.focus();
  await expect(firstOperation).toBeInViewport();
  const trade = page.locator('.trade-line').filter({has: page.getByRole('link', {name: assets[0].name, exact: true})});
  await expect(trade.locator('.trade-ticker')).toHaveText(assets[0].id);
  await page.locator('.trade-extra summary').first().click();
  await expect(page.locator('.trade-extra[open]').getByText('Comissões')).toBeVisible();
  await noOverflow();
  await capture('transacoes');
  await page.getByRole('button', {name: 'Seguinte'}).click();
  await expect(page.locator('.trade-line')).toHaveCount(assets.length - 20);

  await page.goto('/performance?account=demo');
  await expect(page.getByRole('img', {name: 'Histórico em %, 4 observações'})).toBeVisible();
  await expect(page.getByRole('img', {name: 'Histórico em %, 4 observações'})).toBeInViewport();
  await expect(page.locator('.performance-options')).not.toHaveAttribute('open');
  await noOverflow();
  await capture('desempenho');
  const reader = page.locator('.chart-reader');
  const explore = reader.getByText('Explorar pontos do gráfico');
  await explore.press('Enter');
  await expect(reader.getByRole('status')).toContainText('4 de 4');
  await reader.getByRole('button', {name: 'Primeiro'}).press('Enter');
  await expect(reader.getByRole('status')).toContainText('1 de 4');
  await reader.getByText('Tabela de observações', {exact: true}).press('Enter');
  const observations = reader.getByRole('region', {name: 'Tabela de observações'});
  await expect(observations.getByRole('columnheader', {name: 'Data'})).toBeVisible();
  await expect(observations.getByRole('rowheader')).toHaveCount(4);
  await noOverflow();

  await page.goto('/dividends?account=demo&view=history');
  const dividendSummary = page.getByRole('region', {name: 'Resumo de dividendos'});
  await expect(dividendSummary.locator('dd')).toHaveCount(3);
  await expect(dividendSummary.getByText('NEXT.US · EODHD')).toBeVisible();
  await expect(dividendSummary.getByText(/PAST.US|UNDATED.US|LATER.US/)).toHaveCount(0);
  await capture('dividendos');
  await expect(page.locator('.dividend-month-grid')).toHaveCount(1);
  await expect(page.locator('.dividend-month[data-has-amount="true"]')).toHaveCount(1);
  await page.getByRole('button', {name: /maio.*com valores/i}).click();
  await expect(page.locator('.dividend-calendar > .dividend-totals dd')).toHaveCount(2);
  await noOverflow();
  await page.getByRole('button', {name: 'Ano anterior'}).click();
  await expect(page.getByText('Sem eventos disponíveis para o período.')).toBeVisible();
  await expect(page.locator('.dividend-calendar > .dividend-totals, .dividend-month-grid')).toHaveCount(0);
  await capture('dividendos-sem-eventos');

  await page.goto('/portfolio?account=empty&secao=posicoes');
  await expect(page.getByText('Sem posições abertas.')).toBeVisible();
  await noOverflow();
  await capture('carteira-vazia');

  if (width === 320) {
    await page.setViewportSize({width: 640, height: 900});
    await page.goto('/portfolio?account=demo&secao=posicoes');
    await page.addStyleTag({content: 'html { zoom: 2; }'});
    const positions = page.locator('#posicoes');
    await expect(positions.locator('tbody tr')).toHaveCount(assets.length);
    for (const row of await positions.locator('tbody tr').all()) {
      const link = row.getByRole('link').first();
      await link.focus();
      await expect(link).toBeInViewport();
    }
    await noOverflow();
    positionsUnavailable = true;
    const zoomAccount = page.getByRole('combobox', {name: 'Conta', exact: true});
    await zoomAccount.press('End');
    await expect(zoomAccount).toHaveValue('b');
    const error = positions.getByRole('alert');
    await expect(error).toHaveText('Posições temporariamente indisponíveis.');
    await error.scrollIntoViewIfNeeded();
    await expect(error).toBeInViewport();
    await noOverflow();
    await capture('carteira-erro-a-200');
  }
});
}

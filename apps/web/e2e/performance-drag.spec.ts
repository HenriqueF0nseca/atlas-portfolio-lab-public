import {expect, test} from '@playwright/test';

test.use({hasTouch: true});

test('dragging keeps the starting observation as the base in both directions', async ({page}) => {
  const rows = [
    {date: '2026-01-02', value: '100'}, {date: '2026-01-03', value: '120'},
    {date: '2026-01-04', value: '132'}, {date: '2026-01-05', value: '144'},
  ];
  await page.route('**/api/v1/portfolios', route => route.fulfill({json: [{id: 'demo', name: 'Demonstração'}]}));
  await page.route('**/api/v1/portfolios/demo/history?*', route => route.fulfill({json: {
    source: 'Teste', data: rows, end_of_day_twr_series: rows.map(row => ({date: row.date, factor: row.value + 'e-2'})),
  }}));
  await page.route('**/api/v1/portfolios/demo/positions', route => route.fulfill({json: {}}));
  for (const path of ['/portfolio?account=demo&periodo=max', '/performance?account=demo']) {
    await page.goto(path);
    const chart = page.getByRole('img', {name: 'Histórico em %, 4 observações'});
    await chart.scrollIntoViewIfNeeded();
    await expect(chart.locator('svg')).toBeVisible();
    const bounds = await chart.boundingBox();
    if (!bounds) throw new Error('Gráfico indisponível no teste');
    const compact = path.startsWith('/portfolio?');
    const left = compact ? 0 : 58;
    const width = bounds.width - left - (compact ? 0 : 36);
    const point = (fraction: number) => bounds.x + left + width * fraction;
    const y = bounds.y + bounds.height / 2;
    const result = page.getByRole('status', {name: 'Intervalo selecionado'});
    await page.mouse.move(point(1 / 3), y);
    await page.mouse.down();
    await page.mouse.move(point(2 / 3), y, {steps: 4});
    await expect(result).toContainText(/\+10\s*%/);
    await page.mouse.move(point(0.98), y);
    await expect(result).toContainText(/\+20\s*%/);
    await expect(result.locator('time').first()).toHaveAttribute('datetime', /^2026-01-03/);
    await expect(result.locator('time').last()).toHaveAttribute('datetime', /^2026-01-05/);
    await page.mouse.up();
    await expect(result).toContainText(/\+20\s*%/);
    await page.screenshot({path: test.info().outputPath(compact ? 'intervalo-carteira.png' : 'intervalo-desempenho.png')});
    await page.mouse.move(point(0.98), y);
    await page.mouse.down();
    await page.mouse.move(point(2 / 3), y, {steps: 4});
    await expect(result).toContainText(/-8,33\s*%/);
    await page.mouse.move(point(1 / 3), y, {steps: 4});
    await expect(result).toContainText(/-16,67\s*%/);
    await expect(result.locator('time').first()).toHaveAttribute('datetime', /^2026-01-05/);
    await expect(result.locator('time').last()).toHaveAttribute('datetime', /^2026-01-03/);
    await page.mouse.up();
    await expect(result).toContainText(/-16,67\s*%/);
    await chart.press('Escape');
    await expect(result).toHaveCount(0);
    await chart.press('Shift+ArrowLeft');
    await expect(result).toContainText(/-8,33\s*%/);
    await page.getByRole('button', {name: 'Limpar intervalo'}).click();
    await expect(result).toHaveCount(0);
    await page.getByRole('button', {name: 'Selecionar dois pontos'}).tap();
    await chart.scrollIntoViewIfNeeded();
    const touchBounds = (await chart.boundingBox())!;
    const touchX = (fraction: number) => touchBounds.x + left + width * fraction;
    await page.touchscreen.tap(touchX(0.98), touchBounds.y + touchBounds.height / 2);
    await expect(page.getByText('Toca no ponto final.')).toBeVisible();
    await page.touchscreen.tap(touchX(1 / 3), touchBounds.y + touchBounds.height / 2);
    await expect(result).toContainText(/-16,67\s*%/);
  }
});

test('range measurement identifies known gaps and reports value changes with a currency', async ({page}) => {
  await page.route('**/api/v1/portfolios', route => route.fulfill({json: [{id: 'demo', name: 'Demonstração'}]}));
  await page.route('**/api/v1/portfolios/demo/history?*', route => route.fulfill({json: {
    source: 'Teste',
    data: [
      {date: '2026-01-02', value: '100'}, {date: '2026-01-03', value: '110', missing_sessions: ['TEST.US']},
      {date: '2026-01-04', value: '120'}, {date: '2026-01-05', value: '144'},
    ],
    end_of_day_twr_series: [{date: '2026-01-02', factor: '1'}, {date: '2026-01-04', factor: '1.2'}, {date: '2026-01-05', factor: '1.44'}],
  }}));
  await page.goto('/performance?account=demo&view=value');
  const chart = page.getByRole('img', {name: 'Histórico em USD, 3 observações'});
  const result = page.getByRole('status', {name: 'Intervalo selecionado'});
  await chart.press('Shift+ArrowLeft');
  await expect(result).toContainText(/Variação do valor.*-24,00/);
  await chart.press('Shift+ArrowLeft');
  await expect(result).toContainText('Intervalo com dados em falta');
  await expect(result).not.toContainText('44,00');
});

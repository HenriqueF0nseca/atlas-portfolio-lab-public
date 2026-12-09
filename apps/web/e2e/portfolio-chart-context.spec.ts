import {expect, test} from '@playwright/test';

test.use({hasTouch: true});

test('portfolio chart period and view survive history, reload and currency changes', async ({page}) => {
  await page.route('**/api/v1/portfolios', route => route.fulfill({json: []}));
  await page.route('**/api/v1/portfolios/aggregated/positions', route => route.fulfill({json: {}}));
  await page.route('**/api/v1/portfolios/aggregated/history?*', route => route.fulfill({json: {
    source: 'TEST ONLY', open_position_gain: '10.05', open_position_return: '0.0718', data: [
      {date: '2026-02-27', value: '120'},
      {date: '2026-02-28', value: '125'},
      {date: '2026-03-31', value: '150'},
    ],
  }}));
  await page.goto('/portfolio?periodo=1M&vista=valor');
  const month = page.getByRole('button', {name: '1M', exact: true});
  const value = page.getByRole('button', {name: 'Valor diário', exact: true});
  await expect(month).toHaveAttribute('aria-pressed', 'true');
  await expect(value).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('img', {name: 'Histórico em USD, 2 observações'})).toBeVisible();
  const purchaseGain = page.locator('.portfolio-period-change');
  await expect(purchaseGain).toContainText('Valorização desde a compra');
  await expect(purchaseGain).toContainText(/\+10,05/);
  await expect(purchaseGain).toContainText(/\+7,18\s*%/);
  const coverage = page.getByLabel('Cobertura do gráfico');
  await expect(coverage).toContainText('Valor diário · USD · 28/02/2026 a 31/03/2026');
  const observation = page.locator('input[aria-label="Observação do gráfico"]');
  await expect(observation).toBeHidden();
  await page.getByText('Explorar pontos do gráfico', {exact: true}).press('Enter');
  await expect(observation).toBeVisible();
  await observation.press('Home');
  await expect(page.getByRole('status', {name: 'Observação selecionada'})).toContainText(/125,00/);
  const plot = page.getByRole('img', {name: 'Histórico em USD, 2 observações'});
  await plot.scrollIntoViewIfNeeded();
  const graph = await plot.boundingBox();
  if (!graph) throw new Error('Gráfico indisponível no teste');
  await page.touchscreen.tap(graph.x + graph.width - 1, graph.y + graph.height / 2);
  await expect(observation).toHaveValue('1');
  await expect(page.getByRole('status', {name: 'Observação selecionada'})).toContainText(/150,00/);
  await page.getByRole('combobox', {name: 'Moeda de avaliação', exact: true}).selectOption('EUR');
  await expect(page.getByRole('img', {name: 'Histórico em EUR, 2 observações'})).toBeVisible();
  await page.reload();
  await expect(value).toHaveAttribute('aria-pressed', 'true');
  await expect(month).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', {name: 'Máximo', exact: true}).click();
  await expect(page.getByRole('img', {name: 'Histórico em EUR, 3 observações'})).toBeVisible();
  await expect(purchaseGain).toContainText(/\+10,05/);
  await expect(coverage).toContainText('Valor diário · EUR · 27/02/2026 a 31/03/2026');
  await page.goBack();
  await expect(month).toHaveAttribute('aria-pressed', 'true');
  await page.goForward();
  await expect(page.getByRole('button', {name: 'Máximo', exact: true})).toHaveAttribute('aria-pressed', 'true');
});

test('keeps the chosen date when entering and leaving a comparison with gaps', async ({page}) => {
  const observations = [
    {date: '2026-03-02', value: '100'}, {date: '2026-03-03', value: '125'}, {date: '2026-03-04', value: '150'},
  ];
  await page.route('**/api/v1/portfolios', route => route.fulfill({json: []}));
  await page.route('**/api/v1/portfolios/aggregated/positions', route => route.fulfill({json: {}}));
  await page.route('**/api/v1/portfolios/aggregated/history?*', route => route.fulfill({json: {
    source: 'TEST ONLY', data: observations, end_of_day_twr_series: observations.map(row => ({
      date: row.date, factor: String(Number(row.value) / 100),
    })),
  }}));
  await page.route('**/api/v1/instruments/search?*', route => route.fulfill({json: {
    data: [{id: 'TEST.US', name: 'Referência fictícia', currency: 'USD'}],
  }}));
  await page.route('**/api/v1/instruments/TEST.US/benchmark?*', route => route.fulfill({json: {
    source: 'TEST ONLY', origin_currency: 'USD', currency: 'USD', data: [observations[0], observations[2]],
  }}));
  await page.goto('/portfolio?periodo=1M&vista=valor');
  await page.getByText('Explorar pontos do gráfico', {exact: true}).press('Enter');
  const portfolio = page.getByRole('slider', {name: 'Observação do gráfico'});
  await portfolio.press('ArrowLeft');
  const headline = page.locator('#resumo h2');
  await expect(headline.locator('time')).toHaveAttribute('datetime', '2026-03-03');
  await expect(page.locator('.portfolio-value')).toContainText('125,00');

  await page.getByRole('button', {name: /Adicionar referência/}).click();
  const dialog = page.getByRole('dialog', {name: 'Comparar'});
  await dialog.getByRole('textbox').fill('TEST');
  await dialog.getByRole('checkbox', {name: /TEST\.US/}).check();
  await dialog.getByRole('button', {name: 'Comparar', exact: true}).click();
  const comparisonDate = page.getByRole('status', {name: 'Data da comparação'});
  await expect(comparisonDate.locator('time')).toHaveAttribute('datetime', '2026-03-02');
  await expect(comparisonDate).toContainText('última data comum disponível');
  await expect(headline.locator('time')).toHaveAttribute('datetime', '2026-03-03');
  await page.getByText('Explorar datas da comparação', {exact: true}).press('Enter');
  await page.getByRole('slider', {name: 'Observação da comparação'}).press('End');
  await expect(headline.locator('time')).toHaveAttribute('datetime', '2026-03-04');
  await expect(comparisonDate.locator('time')).toHaveAttribute('datetime', '2026-03-04');

  await page.getByRole('button', {name: /Referências \(1\)/}).click();
  await dialog.getByRole('button', {name: 'Remover TEST.US'}).click();
  await dialog.getByRole('button', {name: 'Limpar referências'}).click();
  await expect(page.getByRole('status', {name: 'Observação selecionada'})).toContainText('150,00');
});

test('portfolio sections keep context and work with browser history', async ({page}) => {
  await page.route('**/api/v1/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/v1/portfolios') return route.fulfill({json: [{id: 'demo', name: 'Demonstração'}]});
    if (path.endsWith('/positions')) return route.fulfill({json: {}});
    return route.fulfill({json: {data: [], source: 'FIXTURE'}});
  });
  await page.goto('/portfolio?account=demo&currency=EUR&periodo=1M');
  const sections = page.getByRole('navigation', {name: 'Secções da carteira'});
  const summary = sections.getByRole('link', {name: 'Resumo', exact: true});
  const positions = sections.getByRole('link', {name: 'Posições', exact: true});
  const transactions = sections.getByRole('link', {name: 'Transações', exact: true});
  await expect(summary).toHaveAttribute('aria-current', 'page');
  await expect(page.locator('#posicoes')).toHaveCount(0);
  await positions.press('Enter');
  await expect(positions).toHaveAttribute('aria-current', 'page');
  await expect(page.locator('#posicoes')).toBeVisible();
  await expect(page.locator('#resumo')).toBeHidden();
  await expect(page.locator('#transacoes')).toHaveCount(0);
  await transactions.click();
  await expect(page.locator('#transacoes')).toBeVisible();
  await expect(page).toHaveURL(/account=demo&currency=EUR&periodo=1M&secao=transacoes/);
  await page.goBack();
  await expect(page).toHaveURL(/secao=posicoes/);
  await expect(page.locator('#posicoes')).toBeVisible();
  await page.goForward();
  await expect(transactions).toHaveAttribute('aria-current', 'page');
  await page.reload();
  await expect(transactions).toHaveAttribute('aria-current', 'page');
  await page.goto('/portfolio?account=demo#vendas');
  await expect(page.locator('#vendas')).toBeVisible();
});

test('dashboard cards can be hidden, moved and restored after reloading', async ({page}) => {
  const defaults = ['positions', 'sales', 'allocation', 'dividends', 'performance', 'transactions'];
  let saved = [...defaults];
  await page.route('**/api/v1/portfolios/preferences/dashboard', route => {
    if (route.request().method() === 'PUT') saved = route.request().postDataJSON().cards;
    return route.fulfill({json: {cards: saved}});
  });
  await page.route('**/api/v1/portfolios/aggregated/positions', route => route.fulfill({json: {}}));
  await page.route('**/api/v1/portfolios/aggregated/history?*', route => route.fulfill({json: {data: [], source: 'FIXTURE'}}));
  await page.goto('/portfolio');
  await page.getByText('Personalizar resumo', {exact: true}).click();
  await page.getByRole('button', {name: 'Ocultar Dividendos', exact: true}).click();
  await page.getByRole('button', {name: 'Ocultar Vendas', exact: true}).click();
  await page.getByRole('button', {name: 'Subir Desempenho', exact: true}).click();
  await page.getByRole('button', {name: 'Subir Transações', exact: true}).click();
  await page.getByRole('button', {name: 'Guardar resumo', exact: true}).click();
  const titles = page.locator('.portfolio-overview-cards > section > h2, .portfolio-overview-cards > section > .portfolio-section-heading > h2');
  await expect(titles).toHaveText(['Posições', 'Desempenho', 'Transações', 'Atribuição']);
  const sections = page.getByRole('navigation', {name: 'Secções da carteira'});
  if (page.viewportSize()!.width <= 560) {
    await sections.getByRole('link', {name: 'Posições', exact: true}).click();
    await expect(page.getByRole('navigation', {name: 'Secções de posições'}).getByRole('link', {name: 'Vendas'})).toBeVisible();
    await sections.getByRole('link', {name: 'Resumo', exact: true}).click();
  } else {
    await expect(sections.getByRole('link', {name: 'Vendas', exact: true})).toBeVisible();
  }
  await page.reload();
  await expect(titles).toHaveText(['Posições', 'Desempenho', 'Transações', 'Atribuição']);
  await page.getByText('Personalizar resumo', {exact: true}).click();
  await page.getByRole('button', {name: 'Repor cartões', exact: true}).click();
  await page.getByRole('button', {name: 'Guardar resumo', exact: true}).click();
  await expect(titles).toHaveText(['Posições', 'Vendas', 'Atribuição', 'Dividendos', 'Desempenho', 'Transações']);
  expect(saved).toEqual(defaults);
});

import {expect, test} from '@playwright/test';

const history = {
  source: 'TEST',
  data: [{date: '2026-01-02', value: '200'}, {date: '2026-02-02', value: '240'}],
  positions: {'TEST.US': '180', 'UNCLASSIFIED.US': '60'},
  end_of_day_twr_series: [{date: '2026-01-02', factor: '1'}, {date: '2026-02-02', factor: '1.2'}],
  valuation_components: [
    {date: '2026-02-01', reason: 'Falta cotação do ativo vendido'},
    {date: '2026-02-02', price: '12', fx: '8', movements: '20', total: '40'},
  ],
};

test.beforeEach(async ({page}) => {
  await page.route('**/api/v1/portfolios', route => route.fulfill({json: [{id: 'demo', name: 'Demonstração'}]}));
  await page.route('**/api/v1/portfolios/demo/history?currency=*', route => route.fulfill({json: history}));
});

test('Deep Dive opens with merged exposure and makes the unclassified weight visible', async ({page}) => {
  await page.route('**/api/v1/portfolios/demo/history?currency=*', route => route.fulfill({json: {
    ...history, positions: {'TEST.US': '100', 'ETF.US': '100'}, data: [{date: '2026-02-02', value: '200'}],
  }}));
  await page.route('**/api/v1/portfolios/demo/positions*', route => route.fulfill({json: {}}));
  await page.route('**/api/v1/portfolios/demo/allocation-profiles*', route => route.fulfill({json: {
    profiles: {'TEST.US': {kind: 'Common Stock', sector: 'Technology', holdings: []}, 'ETF.US': {kind: 'ETF', observed_on: '2026-02-01',
      holdings: [{ticker: 'TEST.US', weight: '25', sector: 'Technology'}, {ticker: 'CASH.USD', weight: '20'}]}},
    source: 'Test fixture', stale: [], unavailable: [],
  }}));
  await page.goto('/analysis?account=demo&currency=EUR&as_of=2026-02-02');
  await page.getByRole('link', {name: 'Abrir Deep Dive'}).click();
  await expect(page).toHaveURL(/\/deep-dive\?account=demo&currency=EUR&as_of=2026-02-02/);
  await expect(page.getByRole('heading', {name: 'Deep Dive', exact: true})).toBeVisible();
  const exposure = page.getByRole('figure', {name: 'Cobertura da exposição'});
  await expect(exposure.getByText('62,5% identificados')).toBeVisible();
  await expect(exposure.getByText('37,5% sem classificação')).toBeVisible();
  await expect(exposure.locator('.allocation-coverage-track > div')).toHaveAttribute('style', /62\.5%/);
  const wheel = page.getByRole('group', {name: 'Fatias da atribuição'});
  const segment = wheel.getByRole('button', {name: 'Fatia TEST.US'});
  await expect(segment).toHaveAccessibleDescription(/62,5%/);
  if (page.viewportSize()!.width > 650) {
    const bounds = await wheel.boundingBox();
    expect(bounds).not.toBeNull();
    await page.mouse.move(bounds!.x + bounds!.width * .94, bounds!.y + bounds!.height / 2);
    await expect(page.getByRole('group', {name: 'Grupo sob o cursor'})).toContainText('TEST.US');
    await expect(page).not.toHaveURL(/grupo=/);
  }
  await page.emulateMedia({reducedMotion: 'reduce'});
  await expect(segment).toHaveCSS('transition-duration', '0s');
  await expect(wheel).toHaveCSS('animation-name', 'none');
  await page.getByRole('button', {name: 'TEST.US',exact: true}).click();
  await expect(segment).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('group', {name: 'Grupo selecionado'})).toContainText('62,5%');
  await expect(page.locator('.allocation-exposure-breakdown')).toContainText(/Posição direta.*100,00.*Via ETFs.*25,00/);
  await page.getByText('Cadeias de fundos (1)').click();
  await expect(page.getByText(/ETF.US \(2026-02-01\).*TEST.US.*25,00/)).toBeVisible();
  await wheel.scrollIntoViewIfNeeded();
  await page.screenshot({path: test.info().outputPath('atlas-deep-dive-claro.png'), style: 'nextjs-portal {display:none}'});
  await page.getByRole('button', {name: 'Modo escuro'}).click();
  await expect(segment).toHaveCSS('stroke', 'rgb(197, 165, 255)');
  await wheel.scrollIntoViewIfNeeded();
  await page.screenshot({path: test.info().outputPath('atlas-deep-dive-escuro.png'), style: 'nextjs-portal {display:none}'});
  await page.getByLabel('Agrupar por').selectOption('sector');
  await expect(page.getByRole('heading', {name: 'Exposição por setor'})).toBeVisible();
  await page.getByRole('button', {name: 'Technology', exact: true}).click();
  await expect(page.getByText(/Direto.*100,00.*Via ETF.*25,00/)).toBeVisible();
  await expect(page.getByRole('link', {name: 'ETF.US', exact: true})).toBeVisible();
});

test('portfolio facts retain valuation date, expense coverage and observed risk window', async ({page}) => {
  await page.route('**/api/v1/portfolios/demo/positions?*', route => route.fulfill({json: {}}));
  await page.route('**/api/v1/portfolios/demo/allocation-costs?*', route => route.fulfill({json: {
    as_of: '2026-04-30', currency: 'EUR', source: 'TESTE', coverage: 'carried', stale: false,
    total: '200', largest: {instrument: 'TEST.US', weight: '0.6'}, commissions: {}, exchange_exposure: {},
    unknown_kind: [], funds: [{instrument: 'ETF.US', value: '80', annual_estimate: '0.15', expense: null, stale: false}],
    annual_estimate: '0.15', fund_total: '80', fund_coverage: '60',
  }}));
  await page.route('**/api/v1/portfolios/demo/performance-analytics?*', route => {
    expect(Object.fromEntries(new URL(route.request().url()).searchParams)).toEqual({
      currency: 'EUR', start: '2026-01-31', end: '2026-04-30',
    });
    return route.fulfill({json: {source: 'TESTE', stale: true, missing_dates: [],
      volatility: {value: '0.018', samples: 36, minimum_samples: 20, from: '2026-02-02', through: '2026-04-29'}}});
  });
  await page.goto('/analysis?account=demo&currency=EUR&as_of=2026-04-30');
  await page.getByText('Concentração, moedas e custos', {exact: true}).press('Enter');
  await expect(page.getByText(/Maior posição.*TEST\.US.*60/)).toBeVisible();
  await expect(page.getByText(/Cobertura.*60.*80/)).toBeVisible();
  await page.getByText('Risco histórico em 90 dias', {exact: true}).press('Enter');
  await expect(page.getByText(/Volatilidade diária observada.*1,8/)).toBeVisible();
  const observations = page.getByText(/36 variações entre fechos/);
  const metadata = page.getByText(/EUR.*TESTE.*Cache desatualizada/);
  for (const [row, from, through] of [[observations, '2026-02-02', '2026-04-29'], [metadata, '2026-01-31', '2026-04-30']] as const) {
    await expect(row.locator(`time[datetime="${from}"]`)).toBeVisible();
    await expect(row.locator(`time[datetime="${through}"]`)).toBeVisible();
  }
  await expect(page.getByRole('link', {name: 'Ver período no desempenho'})).toHaveAttribute('href',
    '/performance?account=demo&currency=EUR&start=2026-01-31&end=2026-04-30');
});

test('portfolio risk distinguishes a failed request, incomplete quotes and too few observations', async ({page}) => {
  await page.route('**/api/v1/portfolios/demo/positions?*', route => route.fulfill({json: {}}));
  await page.route('**/api/v1/portfolios/demo/allocation-costs?*', route => route.fulfill({json: {
    as_of: '2026-04-30', currency: 'USD', source: 'TESTE', coverage: 'missing', stale: false, total: null,
    largest: null, commissions: {}, exchange_exposure: {}, funds: [], unknown_kind: [],
  }}));
  let calls = 0;
  let releaseFailure!: () => void;
  const waitForLoading = new Promise<void>(resolve => {releaseFailure = resolve;});
  await page.route('**/api/v1/portfolios/demo/performance-analytics?*', async route => {
    calls += 1;
    if (calls === 1) {
      await waitForLoading;
      return route.fulfill({status: 503, json: {detail: 'Fornecedor indisponível'}});
    }
    return route.fulfill({json: {source: 'TESTE', stale: false, missing_dates: calls === 2 ? ['2026-03-02'] : [],
      volatility: {value: null, samples: 4, minimum_samples: 20, from: '2026-02-02', through: '2026-02-07'}}});
  });
  await page.goto('/analysis?account=demo&as_of=2026-04-30');
  await page.getByText('Concentração, moedas e custos', {exact: true}).press('Enter');
  await expect(page.getByText('Avaliação sem cobertura completa.')).toBeVisible();
  await expect(page.getByText('Avaliação incompleta para identificar ETFs e estimar despesas.')).toBeVisible();
  const risk = page.locator('details').filter({has: page.getByText('Risco histórico em 90 dias', {exact: true})}).last();
  await risk.locator('summary').press('Enter');
  try {
    await expect(risk.getByRole('status')).toHaveText('A obter risco histórico…');
  } finally {
    releaseFailure();
  }
  await expect(risk.getByRole('alert')).toContainText('Fornecedor indisponível');
  await risk.getByRole('button', {name: 'Tentar novamente'}).click();
  await expect(risk.getByText('Volatilidade indisponível. Faltam dados para 1 data.')).toBeVisible();
  await risk.locator('summary').press('Enter');
  await expect(risk.getByRole('link', {name: 'Ver período no desempenho'})).toBeHidden();
  await risk.locator('summary').press('Enter');
  await expect(risk.getByText('Volatilidade indisponível. 4 variações observadas, de um mínimo de 20.')).toBeVisible();
});

test('ETF overlap displays observation dates, coverage and reported common holdings', async ({page}) => {
  const left = {id: 'LEFT.US', name: 'Fundo esquerdo', exchange: 'US', currency: 'USD'};
  const right = {id: 'RIGHT.US', name: 'Fundo direito', exchange: 'US', currency: 'USD'};
  await page.route('**/api/v1/instruments/search?*', route => route.fulfill({json: {
    data: [new URL(route.request().url()).searchParams.get('q') === 'LEFT' ? left : right],
  }}));
  for (const [asset, date] of [[left, '2026-01-10'], [right, '2026-02-10']] as const) {
    await page.route('**/api/v1/instruments/' + asset.id + '/etf-profile', route => route.fulfill({json: {
      instrument: asset.id, name: asset.name, fetched_at: date, snapshots: [date],
    }}));
  }
  await page.route('**/api/v1/instruments/etf-overlap?*', route => {
    const params = new URL(route.request().url()).searchParams;
    expect(Object.fromEntries(params)).toEqual({
      left: 'LEFT.US', right: 'RIGHT.US', left_on: '2026-01-10', right_on: '2026-02-10',
    });
    return route.fulfill({json: {source: 'EODHD', overlap: '20', coverage: [
      {instrument: left.id, observed_on: '2026-01-10', reported: '70', unclassified: '30'},
      {instrument: right.id, observed_on: '2026-02-10', reported: '95', unclassified: '5'},
    ], data: [{ticker: 'COMMON.US', left: '20', right: '30', common: '20'}]}});
  });
  await page.goto('/analysis?account=demo');
  await page.getByText('Comparar ETFs', {exact: true}).press('Enter');
  const firstFund = page.getByRole('group', {name: 'Primeiro ETF'});
  await firstFund.getByLabel('Pesquisar ativo').fill('LEFT');
  await firstFund.getByRole('button', {name: /LEFT\.US/}).click();
  const secondFund = page.getByRole('group', {name: 'Segundo ETF'});
  await secondFund.getByLabel('Pesquisar ativo').fill('RIGHT');
  await secondFund.getByRole('button', {name: /RIGHT\.US/}).click();
  await page.getByRole('button', {name: 'Comparar ETFs selecionados'}).click();
  const overlap = page.getByRole('region', {name: 'Sobreposição dos ETFs'});
  await expect(overlap.getByText(/datas diferentes/)).toBeVisible();
  await expect(overlap.getByText(/LEFT\.US.*2026-01-10.*Por classificar 30%/)).toBeVisible();
  await expect(overlap.getByRole('row', {name: /COMMON\.US.*20% 30% 20%/})).toBeVisible();
});

test('allocation reports account exposure, historical weight gaps and distinct classification bases', async ({page}) => {
  await page.route('**/api/v1/portfolios/aggregated/history?*', route => route.fulfill({json: {
    ...history, positions: {'TEST.US': '140', 'ETF.US': '100'},
  }}));
  await page.route('**/api/v1/portfolios/aggregated/positions', route => route.fulfill({json: {
    'TEST.US': {currency: 'USD'}, 'ETF.US': {currency: 'USD'},
  }}));
  await page.route('**/api/v1/portfolios/aggregated/allocation-profiles', route => route.fulfill({json: {
    profiles: {
      'TEST.US': {kind: 'Stock', sector: 'Tecnologia', country: 'Estados Unidos', holdings: [], fetched_at: '2026-02-02T11:00:00Z'},
      'ETF.US': {kind: 'ETF', breakdown: {capitalization: {Mega: '32', Medium: '28'}},
        holdings: [{ticker: 'PART.XETRA', weight: '75', country: 'Suíça', sector: 'Tecnologia'}]},
    }, listings: {'TEST.US': {currency: 'USD', exchange: 'US'}, 'ETF.US': {currency: 'USD', exchange: 'US'},
      'PART.XETRA': {currency: 'EUR', exchange: 'XETRA'}},
    source: 'EODHD', stale: [], unavailable: [],
  }}));
  await page.route('**/api/v1/instruments/exchange-countries', route => route.fulfill({json: {
    data: {US: 'Estados Unidos'}, source: 'EODHD',
  }}));
  await page.route('**/api/v1/portfolios/aggregated/instruments/TEST.US/allocation-detail?*', route => route.fulfill({json: {
    accounts: [{account: 'demo', name: 'Demonstração', quantity: '1', weight: '1', value: '140'}],
    weights: [{date: '2026-02-01', weight: '0.6', coverage: 'carried', source_dates: ['2026-01-30'],
      effects: {change: '0.03', price: '0.02', fx: '-0.01', movements: '0.02', unattributed: '0'}},
      {date: '2026-02-02', weight: null, coverage: 'missing'}],
    source: 'EODHD', as_of: '2026-02-02',
  }}));
  await page.route('**/api/v1/portfolios/aggregated/allocation-contributions?*', route => route.fulfill({json: {
    assets: {'TEST.US': {price: '8', fx: '-3', movements: '10', dividends: '10', total: '25'}},
    known_total: '25', observed_total: '40', unattributed: '15', source: 'EODHD', missing_dates: ['2026-02-01'],
    carried_dates: [], unconverted_dividends: {},
  }}));
  await page.route('**/api/v1/portfolios/aggregated/allocation-costs?*', route => route.fulfill({json: {
    source: 'EODHD', as_of: '2026-02-02', currency: 'USD', coverage: 'carried', stale: false, total: '240',
    largest: {instrument: 'TEST.US', weight: '0.5833'}, commissions: {USD: '1.5', EUR: '2'},
    exchange_exposure: {USD: {value: '240', weight: '1'}}, fund_total: '100', fund_coverage: '100', annual_estimate: '0.25',
    funds: [{instrument: 'ETF.US', fetched_at: '2026-02-02T12:00:00Z', value: '100', annual_estimate: '0.25', stale: false,
      expense: {type: 'OCF', percent: '0.25', source: 'EODHD', effective_on: '2026-01-02'}}], unknown_kind: [],
  }}));
  await page.goto('/analysis?account=aggregated');
  await page.getByRole('button', {name: 'TEST.US', exact: true}).click();
  const exposure = page.getByRole('region', {name: 'Exposição por conta'});
  await expect(exposure.getByRole('row', {name: /Demonstração/})).toContainText('140,00');
  await page.getByText('Datas e cobertura dos pesos').click();
  await expect(page.getByRole('region', {name: 'Pesos por data'}).getByRole('row', {name: /2026-02-02/})).toContainText('Em falta');
  const carried = page.getByRole('region', {name: 'Pesos por data'}).getByRole('row', {name: /2026-02-01/});
  await expect(carried).toContainText('2026-01-30');
  await expect(carried).toContainText('+3 p.p.');
  await expect(carried).toContainText('-1 p.p.');
  await page.getByText('Concentração, moedas e custos', {exact: true}).click();
  await expect(page.getByText('Comissões registadas', {exact: true})).toBeVisible();
  await expect(page.getByText(/0,25% · OCF · EODHD.*02\/01\/26/)).toBeVisible();
  const select = page.getByLabel('Agrupar por');
  await select.selectOption('constituentCurrency');
  await expect(page.getByRole('button', {name: 'EUR', exact: true})).toBeVisible();
  await expect(page.locator('.allocation-unclassified')).toContainText('parte da composição do ETF');
  await select.selectOption('sector');
  await page.getByRole('button', {name: 'Tecnologia', exact: true}).press('Enter');
  await expect(page.getByText(/Direto.*140,00.*Via ETF.*75,00/)).toBeVisible();
  await expect(page).toHaveURL(/agrupamento=sector&grupo=Tecnologia/);
  await expect(page.getByLabel('Grupo selecionado')).toContainText('Tecnologia');
  const slices = page.getByRole('group', {name: 'Fatias da atribuição'});
  await slices.scrollIntoViewIfNeeded();
  const ring = await slices.boundingBox();
  if (!ring) throw new Error('Gráfico de atribuição indisponível no teste');
  await page.mouse.click(ring.x + ring.width * 0.94, ring.y + ring.height * 0.5);
  await expect(page.getByRole('button', {name: 'Tecnologia', exact: true})).toHaveAttribute('aria-expanded', 'false');
  await page.getByRole('button', {name: 'Fatia Tecnologia', exact: true}).press('Enter');
  await expect(page.getByRole('button', {name: 'Tecnologia', exact: true})).toHaveAttribute('aria-expanded', 'true');
  await page.reload();
  await expect(select).toHaveValue('sector');
  await expect(page.getByRole('button', {name: 'Tecnologia', exact: true})).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByLabel('Grupo selecionado')).toContainText('Tecnologia');
  const contributor = page.locator('.allocation-contributors').getByRole('link', {name: 'TEST.US', exact: true});
  await contributor.scrollIntoViewIfNeeded();
  await contributor.click();
  await expect(page).toHaveURL(/\/instruments\/TEST.US\?/);
  await page.goBack();
  await expect(select).toHaveValue('sector');
  await expect(contributor).toBeInViewport();
  await page.getByText('Origem e data das classificações').click();
  await expect(page.getByText(/TEST.US · EODHD · Consulta em 2026-02-02/)).toBeVisible();
  await select.selectOption('listingCountry');
  await expect(page.getByRole('button', {name: 'Estados Unidos', exact: true})).toBeVisible();
  await select.selectOption('country');
  await expect(page.getByRole('button', {name: 'Suíça', exact: true})).toBeVisible();
  await select.selectOption('capitalization');
  await expect(page.getByRole('button', {name: 'Mega', exact: true})).toBeVisible();
  await expect(page.locator('.allocation-unclassified')).toContainText('180,00');
  await page.getByText('Contribuição para a variação da carteira', {exact: true}).click();
  const contributions = page.getByRole('region', {name: 'Contribuições por posição'});
  await expect(contributions.getByRole('columnheader', {name: 'Dividendos líquidos'})).toBeVisible();
  await expect(contributions.getByRole('row', {name: /TEST.US/})).toContainText('25,00');
  await expect(page.getByText(/Sessões sem contribuição calculável · 2026-02-01/)).toBeVisible();
  await expect(page.getByText('Sem atribuição', {exact: true}).locator('..')).toContainText('15,00');
});

test('allocation shows concentration and lets users expand an unclassified group', async ({page}) => {
  await page.route('**/api/v1/portfolios/demo/positions', route => route.fulfill({json: {
    'TEST.US': {currency: 'USD'}, 'UNCLASSIFIED.US': {currency: 'USD'},
  }}));
  await page.route('**/api/v1/portfolios/demo/allocation-profiles', route => route.fulfill({json: {
    profiles: {'TEST.US': {sector: 'Tecnologia', kind: 'Stock', holdings: []}},
    source: 'TEST', stale: [], unavailable: ['UNCLASSIFIED.US'],
  }}));
  await page.goto('/analysis?account=demo');
  await expect(page.getByRole('combobox', {name: 'Conta', exact: true})).toHaveValue('demo');
  await page.getByRole('combobox', {name: 'Agrupar por', exact: true}).selectOption('sector');
  await expect(page.getByText(/Tecnologia · 75%/)).toBeVisible();
  await expect(page.locator('.allocation-unclassified')).toContainText('25%');
  await page.getByRole('button', {name: 'Sem classificação', exact: true}).click();
  await expect(page.getByRole('link', {name: 'UNCLASSIFIED.US', exact: true})).toBeVisible();
});

test('performance exposes period and switches value and return independently', async ({page}) => {
  await page.route('**/api/v1/instruments/search?*', route => route.fulfill({json: {data: [
    {id: 'SPY.US', name: 'Referência de teste', currency: 'USD'},
  ]}}));
  await page.route('**/api/v1/instruments/SPY.US/benchmark?*', route => route.fulfill({json: {
    source: 'EODHD', origin_currency: 'USD', currency: 'USD',
    data: [{date: '2026-01-02', value: '100'}, {date: '2026-02-02', value: '105'}],
  }}));
  await page.goto('/performance?account=demo');
  await expect(page.getByText(/A carteira de títulos usa preços de fecho/)).toContainText('exclui caixa, dividendos e impostos');
  await expect(page.getByRole('group', {name: 'Período de desempenho'})).toBeVisible();
  await expect(page.getByText(/Rentabilidade estimada · Máximo/)).toBeVisible();
  await expect(page.getByText(/240,00/)).toBeVisible();
  await page.getByText('Decomposição diária da avaliação').click();
  const change = page.locator('details').filter({has: page.getByText('Decomposição diária da avaliação')});
  await expect(change.getByText(/\+40,00/)).toBeVisible();
  await change.getByLabel('Data da decomposição').selectOption('2026-02-01');
  await expect(change.getByText(/Falta cotação do ativo vendido/)).toBeVisible();
  await page.getByRole('button', {name: 'Valor', exact: true}).click();
  await expect(page.getByRole('img', {name: 'Histórico em USD, 2 observações'})).toBeVisible();
  await page.getByRole('button', {name: 'Rentabilidade', exact: true}).click();
  await expect(page.getByRole('img', {name: 'Histórico em %, 2 observações'})).toBeVisible();
  await page.getByRole('button', {name: /Adicionar referência/}).click();
  await page.getByRole('dialog').getByRole('textbox').fill('SPY');
  await page.getByRole('checkbox', {name: /SPY.US/}).check();
  await page.getByRole('dialog').getByRole('button', {name: 'Comparar', exact: true}).click();
  await expect(page.getByRole('heading', {name: 'Comparação · Base 100'})).toBeVisible();
  await expect(page.getByRole('img', {name: 'Comparação de desempenho com base 100'})).toBeVisible();
  await expect(page.getByText(/2 datas comuns/)).toBeVisible();
  await page.getByText('Base e dividendos das referências', {exact: true}).click();
  await expect(page.getByText(/Ajustes de dividendos e splits do fornecedor/)).toBeVisible();
});

test('gain breakdown shows sales and dividends in the currencies recorded', async ({page}) => {
  await page.route('**/api/v1/portfolios/demo/history?currency=*', route =>
    route.fulfill({json: {...history, open_position_gain: '27.40'}}));
  await page.route('**/api/v1/portfolios/demo/realized-sales?*', route => route.fulfill({json: {data: [
    {currency: 'USD', gain: '2.40', fees: '0.50'}, {currency: 'USD', gain: '1.20', fees: '0.20'},
    {currency: 'EUR', gain: '-1.90', fees: '0.10'},
  ]}}));
  await page.route('**/api/v1/portfolios/demo/dividend-payments?*', route =>
    route.fulfill({json: {totals: {EUR: '4.30'}}}));
  await page.goto('/performance?account=demo');
  await page.getByText('De onde vêm os ganhos', {exact: true}).click();
  const report = page.locator('.performance-gains');
  await expect(report).toContainText(/Valorização das posições abertas.*27,40/);
  await expect(report).toContainText(/Ganhos realizados nas vendas.*-1,90.*\+3,60/);
  await expect(report).toContainText(/Dividendos líquidos recebidos.*4,30/);
  await expect(report).toContainText(/Comissões nas vendas.*0,10.*0,70/);
});

test('recorded dividends remain available when the valuation provider fails', async ({page}) => {
  await page.route('**/api/v1/portfolios/demo/history?currency=*', route =>
    route.fulfill({status: 503, json: {detail: 'Fornecedor indisponível'}}));
  await page.route('**/api/v1/portfolios/demo/realized-sales?*', route =>
    route.fulfill({status: 503, json: {detail: 'Histórico de ajustamentos indisponível'}}));
  await page.route('**/api/v1/portfolios/demo/dividend-payments?*', route => {
    const params = new URL(route.request().url()).searchParams;
    expect(params.get('start')).toBe('2026-01-03');
    expect(params.get('end')).toBe('2026-02-02');
    return route.fulfill({json: {totals: {EUR: '4.30'}}});
  });
  await page.clock.setFixedTime(new Date('2026-02-02T12:00:00Z'));
  await page.goto('/performance?account=demo&period=1M');
  await expect(page.getByText('Avaliação indisponível', {exact: true})).toBeVisible();
  await page.getByText('De onde vêm os ganhos', {exact: true}).click();
  await expect(page.locator('.performance-gains')).toContainText(/Dividendos líquidos recebidos.*4,30/);
  await expect(page.locator('.performance-gains')).toContainText(/Ganhos realizados nas vendas.*Indisponíveis/);
});

test('compares two accounts on common market dates in one currency', async ({page}) => {
  await page.route('**/api/v1/portfolios', route =>
    route.fulfill({json: [{id: 'demo', name: 'Demonstração'}, {id: 'second', name: 'Segunda'}]}));
  await page.route('**/api/v1/portfolios/second/history?*', route => {
    const params = new URL(route.request().url()).searchParams;
    expect(params.get('currency')).toBe('EUR');
    expect(params.get('start')).toBe('2026-01-02');
    expect(params.get('end')).toBe('2026-02-02');
    return route.fulfill({json: {...history, end_of_day_twr_series: [
      {date: '2026-01-02', factor: '1'}, {date: '2026-01-10', factor: '1.05'}, {date: '2026-02-02', factor: '1.08'},
    ]}});
  });
  await page.goto('/performance?account=demo&currency=EUR');
  await page.getByText('Comparar com outra carteira', {exact: true}).click();
  await page.getByLabel('Carteira a comparar · EUR').selectOption('second');
  const comparison = page.locator('.account-comparison');
  await expect(comparison.getByRole('img', {name: 'Comparação de desempenho com base 100'})).toBeVisible();
  await expect(comparison.getByText(/2 datas comuns/)).toBeVisible();
});

test('a range measured on the graph can become the performance interval', async ({page}) => {
  await page.goto('/performance?account=demo');
  await page.getByRole('button', {name: 'Valor', exact: true}).click();
  await page.getByRole('img', {name: 'Histórico em USD, 2 observações'}).press('Shift+ArrowLeft');
  await page.getByRole('button', {name: 'Analisar intervalo medido'}).click();
  await expect(page).toHaveURL(/start=2026-01-02&end=2026-02-02/);
});

test('performance persists a custom range and distinguishes selected dates from available values', async ({page}) => {
  const bounds = {requested_start: '2026-01-01', requested_end: '2026-01-12', covered_start: '2026-01-02',
    covered_end: '2026-01-11'};
  const custom = {...history, data: [{date: '2026-01-02', value: '200'}, {date: '2026-01-11', value: '210'}],
    end_of_day_twr_series: [{date: '2026-01-04', factor: '1'}, {date: '2026-01-10', factor: '1.05'}], period: bounds};
  await page.route('**/api/v1/portfolios/demo/history?currency=*', route => {
    const params = new URL(route.request().url()).searchParams;
    return route.fulfill({json: params.has('start') ? custom : history});
  });
  await page.route('**/api/v1/portfolios/demo/total-performance?*', route => {
    const params = new URL(route.request().url()).searchParams;
    if (!params.has('start')) return route.fulfill({json: history});
    expect(params.get('start')).toBe(bounds.requested_start);
    expect(params.get('end')).toBe(bounds.requested_end);
    return route.fulfill({json: custom});
  });
  await page.goto('/performance?account=demo');
  await page.getByText('Intervalo personalizado', {exact: true}).click();
  await page.getByLabel('Data inicial').fill(bounds.requested_start);
  await page.getByLabel('Data final').fill(bounds.requested_end);
  const request = page.waitForRequest(url => url.url().includes('start=2026-01-01&end=2026-01-12'));
  await page.getByRole('button', {name: 'Aplicar intervalo'}).click();
  await request;
  await expect(page).toHaveURL(/start=2026-01-01&end=2026-01-12/);
  const dates = page.locator('.performance-period-dates');
  await expect(dates).toContainText('01/01/26 a 12/01/26');
  await expect(dates).toContainText('02/01/26 a 11/01/26');
  await expect(dates).toContainText('04/01/26 a 10/01/26');
  await page.getByText(/Opções de avaliação/).press('Enter');
  await page.getByLabel('Âmbito').selectOption('total');
  await expect(page.getByText('TWR total estimada · Personalizado')).toBeVisible();
  await page.reload();
  await expect(page.getByLabel('Data inicial')).toHaveValue(bounds.requested_start);
  await expect(page.getByLabel('Data final')).toHaveValue(bounds.requested_end);
  await page.getByRole('button', {name: '1M', exact: true}).click();
  await expect(page).not.toHaveURL(/start=|end=/);
  await page.goBack();
  await expect(page.getByLabel('Data inicial')).toHaveValue(bounds.requested_start);
});

test('valuation and return views show their own gaps and export the selected period', async ({page}) => {
  await page.route('**/api/v1/portfolios/demo/history?currency=*', route => route.fulfill({json: {
    source: 'EODHD', period: {requested_start: '2026-01-01', requested_end: '2026-01-08'},
    data: [
      {date: '2026-01-05', value: '200'}, {date: '2026-01-06', value: '200', missing_sessions: ['AMD.US']},
      {date: '2026-01-07', value: '210'}, {date: '2026-01-08', value: '220'},
    ],
    end_of_day_twr_series: [{date: '2026-01-07', factor: '1'}, {date: '2026-01-08', factor: '1.05'}],
  }}));
  await page.goto('/performance?account=demo&currency=EUR');
  await expect(page.getByRole('img', {name: 'Histórico em %, 2 observações'})).toBeVisible();
  await page.getByText('Lacunas na rentabilidade (2)', {exact: true}).click();
  await expect(page.getByText('Sem cálculo de rentabilidade', {exact: false})).toBeVisible();
  await expect(page.getByText(/Falta fecho de sessão para AMD.US/)).toBeVisible();
  await page.getByRole('button', {name: 'Valor', exact: true}).click();
  await expect(page.getByRole('img', {name: 'Histórico em EUR, 3 observações'})).toBeVisible();
  await expect(page.getByText('Lacunas no valor (1)', {exact: true})).toBeVisible();
  await expect(page.getByRole('link', {name: 'Exportar avaliações em CSV'})).toHaveAttribute('href',
    '/api/v1/portfolios/demo/valuation-series.csv?start=2026-01-01&end=2026-01-08&currency=EUR&scope=securities');
});

test('total performance exposes signed XIRR flows and dated coverage', async ({page}) => {
  await page.route('**/api/v1/portfolios/demo/total-performance?*', route => route.fulfill({json: {
    ...history,
    simple_return: {rate: null, reason: 'Há fluxos externos no período. Consulte a TWR ou a XIRR.'},
    money_weighted: {rate: '0.1', reason: null, flows: [
      {date: '2026-01-02', amount: '-200'}, {date: '2026-01-10', amount: '10'}, {date: '2026-02-02', amount: '240'},
    ]},
    return_coverage: {cash_from: '2026-01-02', cash_cutoff_applied: true, missing_openings: [],
      fx_carried_days: ['2026-01-03']},
  }}));
  await page.goto('/performance?account=demo&scope=total&currency=EUR');
  await expect(page.getByText(/O património soma os títulos ao fecho e o saldo de caixa/)).toContainText('dividendos líquidos da retenção');
  await expect(page.getByRole('region', {name: 'Retorno simples'})).toContainText('Há fluxos externos no período');
  await page.getByText('Fluxos usados na XIRR', {exact: true}).click();
  const flows = page.getByRole('region', {name: 'Fluxos usados na XIRR'});
  await expect(flows.getByRole('row')).toHaveCount(4);
  await expect(flows.getByText(/-200,00/)).toBeVisible();
  await expect(flows.getByText(/\+10,00/)).toBeVisible();
  const coverage = page.getByRole('region', {name: 'Cobertura do património total'});
  await expect(coverage).toContainText('O cálculo começa em 02/01/26');
  await coverage.getByText('Datas com taxa de câmbio anterior (1)').click();
  await expect(coverage.locator('time')).toHaveAttribute('datetime', '2026-01-03');
});

test('benchmark comparison aligns exactly two references with the portfolio in one currency', async ({page}) => {
  const rows = [
    {date: '2026-01-02', value: '200'}, {date: '2026-01-05', value: '220'}, {date: '2026-01-07', value: '240'},
  ];
  await page.route('**/api/v1/portfolios/demo/history?currency=*', route => route.fulfill({json: {
    ...history, data: rows, end_of_day_twr_series: rows.map((row, index) => ({date: row.date, factor: String(1 + index / 10)})),
  }}));
  await page.route('**/api/v1/instruments/search?*', route => route.fulfill({json: {data: [
    {id: 'USD.US', name: 'Referência USD', currency: 'USD'}, {id: 'EUR.XETRA', name: 'Referência EUR', currency: 'EUR'},
    {id: 'OTHER.US', name: 'Terceira referência', currency: 'USD'},
  ]}}));
  await page.route('**/api/v1/instruments/*/benchmark?*', route => {
    const url = new URL(route.request().url());
    expect(url.searchParams.get('currency')).toBe('EUR');
    const usd = url.pathname.includes('/USD.US/');
    return route.fulfill({json: {source: 'EODHD', origin_currency: usd ? 'USD' : 'EUR', currency: 'EUR',
      missing_fx: usd ? ['2026-01-05'] : [], data: usd ? [rows[0], rows[2]] : rows}});
  });
  await page.route('**/api/v1/portfolios/demo/performance-analytics?*', route => {
    const params = new URL(route.request().url()).searchParams;
    const reference = params.get('reference');
    expect(params.get('currency')).toBe('EUR');
    expect(['USD.US', 'EUR.XETRA']).toContain(reference);
    return route.fulfill({json: {
      monthly: [{month: '2026-01', return: '-0.02', status: 'partial', from: '2026-01-02', through: '2026-01-07', reasons: ['segment']}],
      annual: [{year: '2026', return: '0.034567891', accumulated: '0.034567891', observations: 6,
        status: 'partial', from: '2026-01-02', through: '2026-01-07', reasons: ['segment']}],
      drawdown: null, missing_dates: ['2026-01-05'], volatility: {value: null, samples: 2, minimum_samples: 20},
      reference_source: 'EODHD + BCE', reference_missing: ['2026-01-05'],
      beta: {value: null, samples: reference === 'USD.US' ? 1 : 2, minimum_samples: 60}, source: 'EODHD',
    }});
  });
  await page.goto('/performance?account=demo&currency=EUR');
  await page.getByRole('button', {name: /Adicionar referência/}).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('textbox').fill('Referência');
  await dialog.getByRole('checkbox', {name: /USD.US/}).check();
  await dialog.getByRole('checkbox', {name: /EUR.XETRA/}).check();
  await expect(dialog.getByRole('checkbox', {name: /OTHER.US/})).toBeDisabled();
  await dialog.getByRole('button', {name: 'Comparar', exact: true}).click();
  await expect(page.getByText(/Base 100 em .*2 datas comuns/)).toBeVisible();
  await expect(page.getByText(/USD.US · 1 data sem câmbio correspondente/)).toBeVisible();
  await page.getByText('Base e dividendos das referências', {exact: true}).click();
  await expect(page.getByText(/USD.US \(EUR\).*convertido de USD/)).toBeVisible();
  await page.getByText('Rentabilidade por período e risco histórico').click();
  const months = page.getByRole('region', {name: 'Rentabilidade por mês'});
  await expect(months.getByRole('row', {name: /janeiro/})).toContainText(/Parcial.*Cobertura de parte do período/);
  await page.getByRole('button', {name: 'Anual', exact: true}).click();
  const years = page.getByRole('region', {name: 'Rentabilidade por ano'});
  await expect(years.getByRole('columnheader', {name: 'Acumulado'})).toBeVisible();
  await expect(years.getByRole('row', {name: /2026.*3,46%.*3,46%/})).toContainText('6 avaliações');
  await expect(page.getByText('Cobertura insuficiente para medir a queda máxima.')).toBeVisible();
  await expect(page.getByText(/1 observação · Mínimo de 60/)).toBeVisible();
  await expect(page.getByText('USD.US · EODHD + BCE · Fecho diário ajustado')).toBeVisible();
  await expect(page.getByText(/Datas da referência sem câmbio, excluídas do beta/)).toBeVisible();
  await page.getByLabel('Referência do beta').selectOption('EUR.XETRA');
  await expect(page.getByText(/2 observações · Mínimo de 60/)).toBeVisible();
});

test('stale benchmark observations are identified and excluded', async ({page}) => {
  await page.route('**/api/v1/instruments/search?*', route => route.fulfill({json: {data: [
    {id: 'STALE.US', name: 'Referência desatualizada', currency: 'USD'},
  ]}}));
  await page.route('**/api/v1/instruments/STALE.US/benchmark?*', route => route.fulfill({json: {
    source: 'TEST ONLY', origin_currency: 'USD', currency: 'USD', stale: true,
    data: [{date: '2026-01-02', value: '100'}, {date: '2026-02-02', value: '110'}],
  }}));
  await page.goto('/performance?account=demo');
  await page.getByRole('button', {name: /Adicionar referência/}).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('textbox').fill('STALE');
  await dialog.getByRole('checkbox', {name: /STALE.US/}).check();
  await dialog.getByRole('button', {name: 'Comparar', exact: true}).click();
  await expect(page.getByText(/STALE.US.*Excluída da comparação/)).toBeVisible();
  await expect(page.getByRole('img', {name: 'Comparação de desempenho com base 100'})).toHaveCount(0);
});

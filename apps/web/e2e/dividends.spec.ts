import {expect, test} from '@playwright/test';

test('dividend scenarios distinguish a configured estimate from announced payments', async ({page}) => {
  await page.route('**/api/v1/portfolios/demo/dividend-projection', route => route.fulfill({json: {
    data: [], totals: {USD: '100'}, unavailable: [], stale: false,
    period_start: '2025-01-01', period_end: '2025-12-31',
  }}));
  await page.route('**/api/v1/portfolios/demo/dividend-projection?*', route => {
    const query = new URL(route.request().url()).searchParams;
    expect(query.get('scenario_years')).toBe('2');
    expect(query.get('growth_percent')).toBe('5');
    expect(query.get('reinvestment_yield_percent')).toBe('3');
    return route.fulfill({json: {scenario: {growth_percent: '5', reinvestment_yield_percent: '3',
      annual: [{year: 1, totals: {USD: '100'}}, {year: 2, totals: {USD: '108'}}],
      excluded: {'CUT.TEST': 'distribution_cut'}}}});
  });
  await page.goto('/dividends?account=demo&view=projection');
  await page.getByText('Cenário plurianual', {exact: true}).click();
  const form = page.getByRole('form', {name: 'Hipóteses do cenário de dividendos'});
  await form.getByLabel('Anos', {exact: true}).fill('2');
  await form.getByLabel('Variação anual (%)', {exact: true}).fill('5');
  await form.getByLabel('Rendimento do reinvestimento (%)', {exact: true}).fill('3');
  await form.getByRole('button', {name: 'Calcular cenário'}).click();
  await expect(page.getByRole('region', {name: 'Cenário de dividendos por ano'}).getByRole('row', {name: /Ano 2/})).toContainText('108,00');
  await expect(page.getByText('CUT.TEST · Corte detetado', {exact: true})).toBeVisible();
  await expect(page.getByRole('heading', {name: 'Pagamentos anunciados'})).toBeVisible();
});

test('personal dividend metrics disclose dated denominators and leave missing rates empty', async ({page}) => {
  await page.route('**/api/v1/portfolios/demo/dividend-projection?include_metrics=true', route => route.fulfill({json: {
    stale: false, metrics: {as_of: '2026-07-01', yields: [{instrument: 'TEST.US', currency: 'USD',
      annual_estimate: '10', cost: '100', yield_on_cost: '0.1', market_value: '200', current_yield: '0.05',
      market_source: 'FIXTURE', market_date: '2026-06-30'}, {instrument: 'NEW.TEST', basis_issue: 'incomplete'}],
      growth: {complete: false, previous_start: '2024-07-02', previous_end: '2025-07-01', current_start: '2025-07-02',
        current_end: '2026-07-01', rows: [{currency: 'EUR', current_net: '3', previous_net: '0', growth: null}]}},
  }}));
  await page.goto('/dividends?account=demo&view=metrics');
  const yields = page.getByRole('region', {name: 'Rendimento de dividendos por posição'});
  await expect(yields.getByRole('row', {name: /TEST\.US/})).toContainText(/100,00.*10\s*%/);
  await expect(yields.getByRole('row', {name: /TEST\.US/})).toContainText(/200,00.*5\s*%.*FIXTURE/);
  await expect(yields.getByRole('row', {name: /NEW\.TEST/})).toContainText('Histórico incompleto');
  await expect(page.getByText(/Duas janelas de 365 dias/)).toBeVisible();
  await expect(page.getByRole('region', {name: 'Crescimento dos dividendos por moeda'}).getByRole('row', {name: /EUR/})).toContainText('—');
});

test('dividend views distinguish dates, totals and partial coverage on a responsive calendar', async ({page}) => {
  const year = new Date().getFullYear();
  const date = (day: string) => `${year}-${day}`;
  await page.route('**/api/v1/portfolios', route => route.fulfill({json: [{id: 'demo', name: 'Demonstração'}]}));
  await page.route('**/api/v1/portfolios/demo/dividends?*', route => route.fulfill({json: {
    data: [
      {instrument: 'TEST.US', date: date('01-02'), record_date: date('01-03'), payment_date: date('02-02'),
        event_key: 'test-event', source: 'EODHD', quantity: '5', amount_per_share: '0.85', declared_at: date('01-01'),
        gross_estimate: '4.25', currency: 'USD', distribution_type: 'regular'},
      {instrument: 'TEST.US', date: date('02-03'), payment_date: null, quantity: '1', gross_estimate: '0.75', currency: 'USD',
        distribution_type: 'special'},
    ],
    monthly: {[date('01')]: {USD: '4.25'}, [date('02')]: {USD: '0.75'}},
    unavailable: ['MISSING.US'], source: 'TEST', stale: true,
  }}));
  await page.route('**/api/v1/portfolios/demo/dividend-payments?*', route => route.fulfill({json: {
    data: [{id: 'p1', portfolio_id: 'demo', instrument_id: 'TEST.US', payment_date: date('02-02'),
      received_amount: '3.62', currency: 'USD', withheld_tax: '0.63', origin: 'manual', reconciled_ex_date: date('01-02')}],
    totals: {USD: '3.62'}, monthly: {[date('02')]: {USD: '3.62'}},
  }}));
  await page.route('**/api/v1/portfolios/demo/dividend-projection', route => route.fulfill({json: {
    data: [{instrument: 'TEST.US', currency: 'USD', quantity: '1', annual_estimate: '6'}],
    totals: {USD: '6'}, unavailable: [], incomplete: ['MISSING.US'], stale: false,
    period_start: date('01-01'), period_end: date('02-28'),
    changes: [{instrument: 'CUT.FUND', currency: 'EUR', declared_at: date('02-28'), previous_declared_at: date('01-05'),
      previous_per_share: '0.40', new_per_share: '0.25', stale: false}],
    scheduled: [{instrument: 'TEST.US', ex_date: date('12-15'), payment_date: null, amount: null, currency: null,
      quantity: '1', status: 'date_announced'}],
  }}));
  await page.goto('/dividends?account=demo&view=history');

  const grid = page.locator('.dividend-month-grid');
  await expect(grid.getByRole('button')).toHaveCount(12);
  const layout = await grid.evaluate(element => ({
    fits: element.scrollWidth <= element.clientWidth,
    width: element.clientWidth,
    rows: new Set([...element.children].map(month => month.getBoundingClientRect().top)).size,
  }));
  expect(layout.fits).toBe(true);
  expect(layout.rows).toBe(layout.width >= 680 ? 1 : layout.width >= 360 ? 2 : 4);
  const total = page.locator('.dividend-calendar > .dividend-totals');
  await expect(total).toContainText('5,00');
  await expect(page.getByRole('note', {name: 'Cobertura dos dados'})).toContainText('MISSING.US');
  const january = grid.getByRole('button', {name: /^janeiro/});
  await january.click();
  await expect(january).toHaveAttribute('aria-pressed', 'true');
  await expect(total).toContainText('4,25');
  await expect(page.getByText('Data ex-dividendo', {exact: true})).toBeVisible();
  await expect(page.getByText('Data de registo', {exact: true})).toBeVisible();
  await expect(page.getByRole('link', {name: 'EODHD', exact: true})).toHaveAttribute('href',
    new RegExp('dividendFrom=' + date('01-02') + '#dividend-event-test-event$'));
  await expect(page.getByText('Data de pagamento', {exact: true})).toBeVisible();
  await expect(page.getByText('Regular', {exact: true})).toBeVisible();
  await page.getByRole('button', {name: 'Ano completo'}).click();
  await expect(total).toContainText('5,00');
  await expect(page.getByRole('heading', {name: 'Eventos sem data de pagamento na fonte'})).toBeVisible();
  await expect(page.getByText('Extraordinária', {exact: true})).toBeVisible();

  await page.getByRole('button', {name: 'Declarados', exact: true}).click();
  await expect(page.getByRole('heading', {name: 'Dividendos declarados'})).toBeVisible();
  await expect(page).toHaveURL(/view=declared/);
  await expect(total).toHaveCount(0);
  await january.click();
  const declarations = page.locator('.dividend-entries').filter({has: page.getByRole('heading', {name: 'Eventos por ativo'})});
  await expect(declarations).toContainText('Bruto declarado por ação');
  await expect(declarations).toContainText('0,85');
  await expect(declarations).toContainText('Data de declaração');
  await expect(declarations).not.toContainText('Quantidade elegível');

  await page.getByRole('button', {name: 'Recebidos', exact: true}).click();
  await expect(page.getByRole('heading', {name: 'Dividendos recebidos'})).toBeVisible();
  await expect(total).toContainText('3,62');
  await january.click();
  await expect(page.getByText('Sem pagamentos registados neste mês.')).toBeVisible();
  await grid.getByRole('button', {name: /^fevereiro/}).click();
  await expect(total).toContainText('3,62');
  await expect(page.getByText('Data ex-dividendo', {exact: true})).toBeVisible();
  await expect(page.getByText('Imposto retido', {exact: true})).toBeVisible();
  await expect(page.getByRole('link', {name: 'Registo manual'})).toHaveAttribute('href', /#dividend-payment-p1$/);
  await page.getByRole('button', {name: 'Previsão', exact: true}).click();
  await expect(total).toContainText('Estimativa anual parcial');
  await expect(total).toContainText('6,00');
  await expect(page.getByRole('region', {name: 'Eventos sem data de pagamento'})).toContainText('TEST.US');
  await expect(page.getByRole('region', {name: 'Eventos sem data de pagamento'})).toContainText('Categoria desconhecida');
  const withdrawn = page.getByRole('region', {name: 'Estimativas retiradas após corte declarado'});
  await expect(withdrawn).toContainText('CUT.FUND');
  await expect(withdrawn).toContainText(/0,40.*0,25/);
  await expect(grid).toHaveCount(0);
});

test('calendar filters survive reload and keyboard focus crosses the year boundary', async ({page}) => {
  const year = new Date().getFullYear();
  await page.route('**/api/v1/portfolios', route => route.fulfill({json: [{id: 'demo', name: 'Demonstração'}]}));
  await page.route('**/api/v1/portfolios/demo/dividends?*', route => {
    const requested = new URL(route.request().url()).searchParams.get('start')!.slice(0, 4);
    const month = requested === String(year) ? '01' : '12';
    const stamp = `${requested}-${month}-02`;
    return route.fulfill({json: {data: [
      {instrument: 'USD.US', date: stamp, payment_date: stamp, quantity: '1', gross_estimate: '12', currency: 'USD'},
      {instrument: 'EUR.FUND', date: stamp, payment_date: null, quantity: '1', gross_estimate: '3', currency: 'EUR'},
    ], monthly: {[stamp.slice(0, 7)]: {USD: '12', EUR: '3'}}, unavailable: [], source: 'TEST', stale: false}});
  });
  await page.goto(`/dividends?account=demo&view=history&year=${year - 1}&month=12`);
  await page.getByLabel('Moeda dos dividendos').selectOption('EUR');
  await page.getByLabel('Estado do pagamento').selectOption('undated');
  await expect(page.locator('.dividend-calendar > .dividend-totals')).toContainText('3,00');
  await expect(page.locator('.dividend-calendar > .dividend-totals')).not.toContainText('12,00');
  await page.reload();
  await expect(page.getByLabel('Moeda dos dividendos')).toHaveValue('EUR');
  await expect(page.getByLabel('Estado do pagamento')).toHaveValue('undated');
  const grid = page.locator('.dividend-month-grid');
  await grid.getByRole('button', {name: /^dezembro/}).press('ArrowRight');
  await expect(page).toHaveURL(new RegExp('year=' + year + '&month=1(?:&|$)'));
  await expect(grid.getByRole('button', {name: /^janeiro/})).toBeFocused();
  await expect(grid.getByRole('button', {name: /^janeiro/})).toHaveAttribute('aria-pressed', 'true');
});

test('monthly comparison separates received and forecast by currency and quarterly totals open the month', async ({page}) => {
  const now = new Date();
  const month = now.getMonth() + 1;
  const year = now.getFullYear();
  const key = `${year}-${String(month).padStart(2, '0')}`;
  const stamp = key + '-01';
  const quarter = Math.ceil(month / 3);
  await page.route('**/api/v1/portfolios', route => route.fulfill({json: [{id: 'demo', name: 'Demonstração'}]}));
  await page.route('**/api/v1/portfolios/demo/dividends?*', route => route.fulfill({json: {
    data: [{instrument: 'TEST.US', date: stamp, payment_date: stamp, currency: 'USD', gross_estimate: '4', quantity: '1'}],
    monthly: {[key]: {USD: '4'}}, source: 'TEST', unavailable: [], stale: false,
  }}));
  await page.route('**/api/v1/portfolios/demo/dividend-payments?*', route => {
    expect(new URL(route.request().url()).searchParams.get('start')).toBe(stamp);
    return route.fulfill({json: {data: [], totals: {USD: '3'}}});
  });
  await page.route('**/api/v1/portfolios/demo/dividend-projection', route => route.fulfill({json: {scheduled: [
    {payment_date: stamp, amount: '7', currency: 'EUR'}, {ex_date: stamp, payment_date: null, amount: null},
  ]}}));
  await page.goto(`/dividends?account=demo&view=history&month=${month}`);
  const comparison = page.getByRole('region', {name: 'Recebido e previsto no mês'});
  await expect(comparison.getByRole('row', {name: /USD/}).getByText(/3,00/)).toBeVisible();
  await expect(comparison.getByRole('row', {name: /EUR/}).getByText(/7,00/)).toBeVisible();
  await expect(comparison.getByText(/montante em falta · 1/)).toBeVisible();
  await page.getByText('Totais trimestrais', {exact: true}).press('Enter');
  const totals = page.getByRole('region', {name: `${quarter}.º trimestre`});
  await expect(totals.getByText(/4,00/)).toBeVisible();
  const monthName = new Intl.DateTimeFormat('pt-PT', {month: 'long'}).format(now);
  await totals.getByRole('button', {name: `Abrir ${monthName}`}).click();
  await expect(page.getByRole('button', {name: new RegExp('^' + monthName + ' ') })).toHaveAttribute('aria-pressed', 'true');
});

test('a calendar source link opens the precise dividend event in the asset', async ({page}) => {
  const year = new Date().getFullYear();
  const date = `${year}-01-02`;
  const event = {instrument: 'EVENT.US', date, event_key: 'exact-event', record_date: `${year}-01-03`,
    payment_date: `${year}-02-01`, currency: 'USD', quantity: '1', gross_estimate: '2', amount_per_share: '2',
    received_amount: null, withheld_tax: null};
  await page.route('**/api/v1/**', route => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith('/portfolios')) return route.fulfill({json: [{id: 'demo', name: 'Demonstração'}]});
    if (url.pathname.endsWith('/instruments/EVENT.US/dividends')) {
      expect(url.searchParams.get('start')).toBe(date);
      return route.fulfill({json: {source: 'EODHD', data: [event], unmatched_payments: [], projection: [],
        issues: [], stale: false, from: date, through: date, projection_start: date,
        observations: {from: (year - 4) + '-01-01', through: date, unclassified_currency: 1,
          annual: [
            {year: year - 1, currency: 'USD', amount_per_share: '1.25', events: 3, missing_amounts: 0},
            {year: year - 1, currency: 'EUR', amount_per_share: '0.50', events: 2, missing_amounts: 1},
          ],
          frequency: [{currency: 'USD', events: 3, first: (year - 1) + '-01-01', last: (year - 1) + '-07-01',
            min_gap: 89, max_gap: 92}],
        }}});
    }
    if (url.pathname.endsWith('/portfolios/demo/dividends')) return route.fulfill({json: {source: 'EODHD', data: [event],
      monthly: {[`${year}-01`]: {USD: '2'}}, unavailable: [], stale: false}});
    if (url.pathname.endsWith('/instruments/EVENT.US')) return route.fulfill({json: {
      id: 'EVENT.US', name: 'Evento de teste', currency: 'USD', exchange: 'US',
    }});
    if (url.pathname.endsWith('/instruments/EVENT.US/quote')) return route.fulfill({json: {data: []}});
    return route.fulfill({json: []});
  });
  await page.goto('/dividends?account=demo&view=history');
  await page.getByRole('link', {name: 'EODHD', exact: true}).click();
  await expect(page).toHaveURL(/#dividend-event-exact-event$/);
  await expect(page.locator('#dividend-event-exact-event')).toBeFocused();
  await page.getByText('Distribuições anuais e frequência observada').click();
  const annual = page.getByRole('region', {name: 'Totais anuais por ação'});
  await expect(annual.getByRole('row', {name: /USD/})).toContainText('1,25');
  await expect(annual.getByRole('row', {name: /EUR/})).toContainText('0,50');
  await expect(page.getByText(/89 a 92 dias entre datas/)).toBeVisible();
});

test('received dividends group confirmed issuers and expand each listing separately', async ({page}) => {
  const year = new Date().getFullYear();
  await page.route('**/api/v1/**', route => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith('/issuer-groups')) {
      expect(url.searchParams.getAll('symbols').sort()).toEqual(['ACME.ADR', 'ACME.US']);
      return route.fulfill({json: {data: {
        'ACME.ADR': {key: 'sec-cik:123', name: 'Acme', source: 'CIK'},
        'ACME.US': {key: 'sec-cik:123', name: 'Acme', source: 'CIK'},
      }}});
    }
    if (url.pathname.endsWith('/dividend-payments')) return route.fulfill({json: {data: [
      {id: 'p1', instrument_id: 'ACME.US', portfolio_id: 'demo', payment_date: `${year}-01-02`, currency: 'USD',
        received_amount: '2', withheld_tax: '0'},
      {id: 'p2', instrument_id: 'ACME.ADR', portfolio_id: 'demo', payment_date: `${year}-01-02`, currency: 'EUR',
        received_amount: '3', withheld_tax: '0'},
    ], monthly: {}, totals: {USD: '2', EUR: '3'}}});
    return route.fulfill({json: []});
  });
  await page.goto('/dividends?account=demo&view=received');
  await page.getByRole('button', {name: 'Agrupar por empresa'}).click();
  await expect(page.getByRole('heading', {name: 'Acme', exact: true})).toHaveCount(1);
  const listing = page.locator('details').filter({has: page.getByText('ACME.ADR', {exact: true})});
  await listing.getByText('ACME.ADR', {exact: true}).press('Enter');
  await expect(listing.getByText(/3,00/).first()).toBeVisible();
  await expect(page.locator('details').filter({has: page.getByText('ACME.US', {exact: true})})).not.toHaveAttribute('open');
});

test('links, corrects and unlinks a dividend while updating the monthly total', async ({page}) => {
  const year = new Date().getFullYear();
  const date = (day: string) => year + '-01-' + day;
  const original = {id: 'p1', instrument_id: 'TEST.US', portfolio_id: 'demo', payment_date: date('02'),
    currency: 'USD', received_amount: '1.25', withheld_tax: null as string | null, version: 1};
  const second = {...original, id: 'p2', payment_date: date('05')};
  const matchedAt = date('06') + 'T09:00:00Z';
  const event = {event_key: 'event-1', date: date('01'), payment_date: date('02'), currency: 'USD',
    amount_per_share: '1.25', same_date: true, same_currency: true};
  let payment = original;
  let linked = false;
  let revoked = false;
  await page.route('**/api/v1/**', route => {
    const path = new URL(route.request().url()).pathname;
    const total = payment.version === 1 ? '2.50' : '2.75';
    if (path.endsWith('/portfolios')) return route.fulfill({json: [{id: 'demo', name: 'Demonstração'}]});
    if (path.endsWith('/dividend-payments')) return route.fulfill({json: {
      data: [{...payment, reconciled_ex_date: linked ? event.date : null}, second],
      monthly: {[year + '-01']: {USD: total}}, totals: {USD: total},
      amounts: {USD: {gross: null, known_tax: '0', net: total, missing_tax: payment.version === 1 ? 2 : 1}},
      duplicates: payment.version === 1 ? [{first: payment, second}] : [],
    }});
    if (path.endsWith('/dividend-payments/p1')) {
      expect(route.request().method()).toBe('PATCH');
      expect(route.request().postDataJSON()).toEqual({payment_date: date('02'), currency: 'USD',
        received_amount: '1.5', withheld_tax: '0', reason: 'Conferência do recibo', version: 1});
      payment = {...original, received_amount: '1.50', withheld_tax: '0', version: 2};
      return route.fulfill({json: payment});
    }
    if (path.endsWith('/dividend-payments/p1/revisions')) return route.fulfill({json: payment.version === 1 ? [] : [
      {version: 2, changed_at: matchedAt, reason: 'Conferência do recibo', previous: original, updated: payment},
    ]});
    if (path.endsWith('/dividend-reconciliation/p1')) {
      expect(route.request().method()).toBe('PUT');
      expect(route.request().postDataJSON()).toEqual({event_key: event.event_key, reviewer: 'Atlas'});
      linked = true;
      return route.fulfill({json: {}});
    }
    if (path.endsWith('/dividend-reconciliation/p1/revoke')) {
      expect(route.request().postDataJSON()).toEqual({event_key: 'event-1', matched_at: matchedAt,
        reason: 'Selecionado por engano'});
      linked = false;
      revoked = true;
      return route.fulfill({json: {}});
    }
    if (path.endsWith('/dividend-reconciliation')) return route.fulfill({json: linked
      ? [{payment, state: 'linked', link: {event_key: event.event_key, matched_at: matchedAt, reviewer: 'Atlas', event}}]
      : [{payment, state: 'review', candidates: [event],
          revocation: revoked ? {revoked_at: matchedAt, reason: 'Selecionado por engano'} : null}]});
    return route.fulfill({json: []});
  });

  await page.goto('/dividends?account=demo&view=received&month=1&divCurrency=USD');
  const taxSummary = page.getByRole('region', {name: 'Retenção desconhecida no ano'});
  await expect(taxSummary).toContainText('USD · 2 pagamentos afetados');
  await expect(page.getByRole('link', {name: 'Exportar dividendos do ano em CSV'})).toHaveAttribute(
    'href', '/api/v1/portfolios/demo/exports/dividend-payments?year=' + year + '&format=csv&currency=USD');
  const duplicateSummary = page.getByText('Possíveis duplicados (1)', {exact: true});
  await duplicateSummary.click();
  const duplicateDetails = page.locator('details').filter({has: duplicateSummary});
  await expect(duplicateDetails.getByRole('link')).toHaveCount(2);
  await expect(duplicateDetails.getByText(/1,25/)).toHaveCount(2);
  await expect(page.locator('.dividend-totals')).toContainText('2,50');
  await page.getByText('Reconciliação de pagamentos').click();
  await page.getByLabel('Evento declarado').selectOption(event.event_key);
  await page.getByLabel('Responsável pela associação').fill('Atlas');
  await page.getByRole('button', {name: 'Confirmar associação'}).click();
  await expect(page.getByText('Desfazer associação')).toBeVisible();

  const originalRow = page.locator('#dividend-payment-p1');
  await expect(originalRow).not.toContainText('Sem associação confirmada');
  await originalRow.getByText('Corrigir pagamento').click();
  await originalRow.getByLabel('Líquido corrigido').fill('1.5');
  await originalRow.getByLabel('Retenção corrigida').fill('0');
  await originalRow.getByLabel('Motivo da correção').fill('Conferência do recibo');
  await originalRow.getByRole('button', {name: 'Guardar correção de dividendo'}).click();
  await expect(taxSummary).toContainText('USD · 1 pagamento afetado');
  await expect(page.locator('.dividend-totals')).toContainText('2,75');
  await expect(originalRow.getByRole('region', {name: 'Histórico de versões do dividendo'})).toContainText('Conferência do recibo');

  await page.getByText('Desfazer associação').click();
  await page.getByLabel('Motivo para desfazer').fill('Selecionado por engano');
  await page.getByRole('button', {name: 'Devolver à fila de revisão'}).click();
  await expect(page.getByText(/Associação desfeita em/)).toContainText('Selecionado por engano');
  await expect(originalRow).toContainText('Sem associação confirmada');
  await expect(page.locator('.dividend-totals')).toContainText('2,75');
});

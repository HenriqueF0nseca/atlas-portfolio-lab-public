'use client';
import {displayCurrencies, displayCurrency} from './displayCurrency';

import {useEffect, useState} from 'react';
import PageHeading from './PageHeading';
import {api} from './api';
import Chart from './Chart';
import PortfolioReference from './PortfolioReference';
import PerformanceAnalytics from './PerformanceAnalytics';
import AllocationContributions from './AllocationContributions';
import PortfolioGainBreakdown from './PortfolioGainBreakdown';
import {sumDecimalAmounts} from './cashMovementTotals';
import {portfolioLink} from './portfolioLinks';
import ViewState from './ViewState';
import SavedPortfolioValuation from './SavedPortfolioValuation';
import PortfolioAccountComparison from './PortfolioAccountComparison';
import AccountSelect from './AccountSelect';
import {usePageQuery} from './usePageQuery';
import {chartAmount} from './chartPresentation';

const evaluationDate = new Intl.DateTimeFormat('pt-PT', {dateStyle: 'short', timeZone: 'UTC'});

const ranges = ['1M', '3M', 'YTD', '1A', 'Máximo'] as const;
type Range = typeof ranges[number];
type ValuationChange = {date: string} & ({reason: string} |
  {price: string; fx: string; movements: string; total: string; forward_filled?: boolean});
type ReturnCoverage = {cash_from?: string; cash_cutoff_applied?: boolean; fx_carried_days?: string[];
  fx_unavailable?: string; missing_openings: {account: string; currency: string}[]};
type History = {
  data: {date: string; value: string; missing_sessions?: string[]}[];
  open_position_gain?: string | null;
  end_of_day_twr_series?: {date: string; factor: string}[];
  series?: {stale?: boolean}[];
  warning?: string;
  simple_return?: {rate: string | null; reason: string | null};
  money_weighted?: {rate: string | null; reason: string | null; flows?: {date: string; amount: string}[]};
  valuation_components?: ValuationChange[];
  period?: {requested_start: string; requested_end: string; covered_start: string | null; covered_end: string | null};
  return_coverage?: ReturnCoverage;
  source: string;
};

function rangeStart(range: Range, lastDate: string) {
  if (range === 'Máximo') return '';
  const last = new Date(lastDate + 'T00:00:00Z');
  if (range === 'YTD') return lastDate.slice(0, 4) + '-01-01';
  last.setUTCDate(last.getUTCDate() - {'1M': 30, '3M': 90, '1A': 365}[range]);
  return last.toISOString().slice(0, 10);
}

function percent(value: number) {
  return new Intl.NumberFormat('pt-PT', {style: 'percent', minimumFractionDigits: 2,
    maximumFractionDigits: 2}).format(value);
}

function validPeriod(start: string, end: string, today: string) {
  const validDay = (value: string) => {
    const time = Date.parse(value);
    return /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value;
  };
  return validDay(start) && validDay(end) && start <= end && end <= today &&
    Date.parse(end) - Date.parse(start) <= 3660 * 86400000;
}

export default function PortfolioPerformance({account = 'aggregated', initialCurrency = 'USD'}: {
  account?: string; initialCurrency?: string;
}) {
  const {query, update} = usePageQuery();
  const requestedCurrency = query.get('currency');
  const currency = displayCurrency(requestedCurrency) ?? initialCurrency;
  const selectedAccount = query.get('account') || account;
  const [accounts, setAccounts] = useState<{id: string; name: string}[]>([]);
  const [accountError, setAccountError] = useState('');
  const range = ranges.find(item => item === query.get('period')) ?? 'Máximo';
  const requestedStart = query.get('start');
  const requestedEnd = query.get('end');
  const customRange = requestedStart !== null || requestedEnd !== null;
  const today = new Date().toISOString().slice(0, 10);
  const validRange = !customRange || validPeriod(requestedStart ?? '', requestedEnd ?? '', today);
  const rangeLabel = customRange ? 'Personalizado' : range;
  const mode = query.get('view') === 'value' ? 'value' : 'return';
  const total = query.get('scope') === 'total';
  const referenceKey = selectedAccount + ':' + currency + ':' + total;
  const [references, setReferences] = useState<{key: string; ids: string[]}>();
  const [comparing, setComparing] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const parameters = new URLSearchParams({currency});
  if (requestedStart && requestedEnd && validRange) {
    parameters.set('start', requestedStart);
    parameters.set('end', requestedEnd);
  } else if (total) parameters.set('period', range === 'Máximo' ? 'max' : range);
  if (!total) parameters.set('include_components', 'true');
  const endpoint = (total ? 'total-performance?' : 'history?') + parameters;
  const queryKey = selectedAccount + ':' + endpoint + ':' + attempt;
  const [result, setResult] = useState<{key: string; history?: History; error?: string}>();
  useEffect(() => {
    let active = true;
    api('portfolios').then(rows => {if (active) setAccounts(rows);})
      .catch(error => {if (active) setAccountError(error.message);});
    return () => {active = false;};
  }, []);
  useEffect(() => {
    if (!validRange) return;
    let active = true;
    api('portfolios/' + encodeURIComponent(selectedAccount) + '/' + endpoint).then(history => {
      if (active) setResult({key: queryKey, history});
    }).catch(error => {
      if (active) setResult({key: queryKey, error: error.message});
    });
    return () => { active = false; };
  }, [selectedAccount, endpoint, queryKey, validRange]);

  const current = validRange && result?.key === queryKey ? result : undefined;
  const history = current?.history;
  const last = history?.data.at(-1);
  const cutoff = customRange ? requestedStart ?? '' : total ? history?.period?.requested_start ?? '' :
    last ? rangeStart(range, last.date) : '';
  const values = history?.data.filter(row => row.date >= cutoff) ?? [];
  const factors = history?.end_of_day_twr_series ?? [];
  const periodFactors = factors.filter(row => row.date >= cutoff);
  const prior = factors.findLast(row => row.date < cutoff);
  const lastFactor = periodFactors.at(-1);
  const base = Number(prior?.factor ?? 1);
  const gain = lastFactor && base > 0 ? Number(lastFactor.factor) / base - 1 : null;
  const returnRows = gain === null ? [] : periodFactors.map(row => ({
    date: row.date, value: String((Number(row.factor) / base - 1) * 100),
  }));
  const factorDates = new Set(periodFactors.map(row => row.date));
  const gaps = values.filter(row => row.missing_sessions?.length || mode === 'return' && !factorDates.has(row.date));
  const missingDates = gaps.map(row => row.date);
  const missingDateSet = new Set(missingDates);
  const chartRows = (mode === 'value' ? values : returnRows).filter(row => !missingDateSet.has(row.date));
  const dailyChanges = history?.valuation_components?.filter(row => row.date >= cutoff) ?? [];
  const selectionStart = customRange ? requestedStart : cutoff || history?.period?.requested_start || values[0]?.date;
  const selectionEnd = customRange ? requestedEnd : history?.period?.requested_end ?? last?.date;
  const reportEnd = (validRange ? selectionEnd : undefined) ?? today;
  const reportStart = (validRange && selectionStart) || rangeStart(range, reportEnd) ||
    new Date(Date.parse(reportEnd) - 3660 * 86400000).toISOString().slice(0, 10);
  const fxChanges = dailyChanges.filter(row => row.date > (selectionStart ?? '') && row.date <= (selectionEnd ?? ''));
  const knownFx = fxChanges.flatMap(row => 'fx' in row ? [row.fx] : []);
  const fxEffect = knownFx.length ? knownFx.reduce(sumDecimalAmounts, '0') : undefined;
  const exportQuery = selectionStart && selectionEnd ? new URLSearchParams({
    start: selectionStart, end: selectionEnd, currency, scope: total ? 'total' : 'securities',
  }) : null;

  return <>
    <PageHeading title="Desempenho" back={portfolioLink('/portfolio', selectedAccount, currency)}/>

    <section className="panel performance-panel">
      {values.length > 0 && <dl className="performance-metrics">
        <div><dt>{total ? 'TWR total estimada' : 'Rentabilidade estimada'} · {rangeLabel}</dt><dd className={gain && gain < 0 ? 'portfolio-loss' : gain ? 'portfolio-gain' : undefined}>{gain === null ? '—' : percent(gain)}</dd></div>
        <div><dt>Última avaliação{last && <> · <time dateTime={last.date}>{evaluationDate.format(Date.parse(last.date))}</time></>}</dt><dd>{last ? chartAmount(Number(last.value), currency) : '—'}</dd></div>
      </dl>}
      <div className="investment-filters performance-filters">
        <div className="performance-period"><span>Período</span>
          <div className="portfolio-controls" role="group" aria-label="Período de desempenho">
            {ranges.map(value => <button key={value} aria-pressed={!customRange && range === value}
              onClick={() => update({period: value, start: undefined, end: undefined})}>{value}</button>)}
          </div>
        </div>
        <details className="performance-date-range" open={customRange || undefined}>
          <summary>Intervalo personalizado</summary>
          <PerformanceDates key={(requestedStart ?? '') + ':' + (requestedEnd ?? '')}
            start={requestedStart ?? cutoff} end={requestedEnd ?? last?.date ?? today} today={today}
            onApply={(start, end) => {update({period: undefined, start, end}); setComparing(false);}}/>
        </details>
        <details className="performance-options" open={total || undefined}>
          <summary>Opções de avaliação · {currency}</summary>
          <div className="performance-options-fields">
            <AccountSelect value={selectedAccount} accounts={accounts} onChange={value => {update({account: value}); setComparing(false);}}/>
            <label>Moeda de avaliação<select value={currency} onChange={event => {update({currency: event.target.value}); setComparing(false);}}>
              {displayCurrencies.map(unit => <option key={unit}>{unit}</option>)}
            </select></label>
            <label>Âmbito<select value={total ? 'total' : 'securities'} onChange={event => {
              update({scope: event.target.value === 'total' ? 'total' : undefined});
              setComparing(false);
            }}>
              <option value="securities">Carteira de títulos</option>
              <option value="total">Património total</option>
            </select></label>
          </div>
        </details>
      </div>
      {accountError && <p className="muted" role="status">{accountError}</p>}
      {!validRange ? <ViewState kind="error" title="Intervalo inválido"><p>Indique duas datas ordenadas dentro de 3660 dias, até hoje.</p></ViewState> :
      !values.length ? <div className="chart-placeholder">{!current ? <ViewState kind="loading" title="A obter avaliação…"/> : current.error ?
        <ViewState kind="error" title="Avaliação indisponível"><p>{current.error}</p><button onClick={() => setAttempt(value => value + 1)}>Tentar novamente</button></ViewState> :
        <ViewState kind="empty" title="Sem avaliações para esta conta no período.">{history?.warning && <p>{history.warning}</p>}</ViewState>}</div> : <>
          <div className="performance-chart-tools">
            {comparing ? <h2>Comparação · Base 100</h2> : <div className="portfolio-controls" role="group" aria-label="Série do gráfico">
              <button aria-pressed={mode === 'return'} onClick={() => update({view: 'return'})}>Rentabilidade</button>
              <button aria-pressed={mode === 'value'} onClick={() => update({view: 'value'})}>Valor</button>
            </div>}
            <PortfolioReference key={referenceKey} start={periodFactors[0]?.date} end={lastFactor?.date}
              currency={currency}
              onReferencesChange={ids => setReferences({key: referenceKey, ids})}
              onComparisonChange={setComparing} portfolio={gain === null ? undefined : {
                label: 'Carteira (' + currency + ')',
                dividends: total ? 'Inclui os dividendos registados no caixa' : 'Exclui caixa e dividendos',
                rows: periodFactors.filter(row => !missingDateSet.has(row.date)).map(row => ({date: row.date, value: Number(row.factor)})),
              }}/>
          </div>
          {!comparing && (chartRows.length ? <Chart key={[queryKey, cutoff, mode].join(':')}
            rows={chartRows} field="value" currency={mode === 'return' ? '%' : currency}
            missingDates={missingDates} periodMetric={mode} zoomable
            onApplyRange={(start, end) => update({period: undefined, start, end})}/> : <div className="chart-placeholder"><ViewState kind="empty"
            title={mode === 'return' ? 'Sem dados suficientes para calcular a rentabilidade neste período.' :
              'Sem datas com cobertura suficiente para mostrar o valor.'}/></div>)}
          {!comparing && gaps.length > 0 && <details>
            <summary>{mode === 'return' ? 'Lacunas na rentabilidade' : 'Lacunas no valor'} ({gaps.length})</summary>
            <ul>{gaps.map(row => <li key={row.date}><time dateTime={row.date}>{evaluationDate.format(Date.parse(row.date))}</time>
              {' · '}{row.missing_sessions?.length ? 'Falta fecho de sessão para ' + row.missing_sessions.join(', ') :
                'Sem cálculo de rentabilidade'}</li>)}</ul>
          </details>}
          <p className="muted">{history?.source} · Fechos diários</p>
          {exportQuery && <a download href={'/api/v1/portfolios/' + encodeURIComponent(selectedAccount) +
            '/valuation-series.csv?' + exportQuery}>Exportar avaliações em CSV</a>}
          {history?.series?.some(item => item.stale) && <ViewState kind="stale" title="Cache desatualizada"/>}
          {total ? <>
            <p className="muted">O património soma os títulos ao fecho e o saldo de caixa. O caixa reflete comissões registadas e dividendos líquidos da retenção. A estimativa não calcula impostos adicionais. A TWR trata depósitos e levantamentos como fluxos externos, no início ou no fim do dia conforme a direção.</p>
            {history?.simple_return && <section aria-label="Retorno simples">
              <h2>Retorno simples</h2>
              {history.simple_return.rate === null ? <p>{history.simple_return.reason}</p> : <>
                <p><strong>{percent(Number(history.simple_return.rate))}</strong></p>
                <p className="muted">Variação entre a primeira e a última avaliação do período, dividida pelo valor inicial.</p>
              </>}
            </section>}
            {history?.money_weighted && <section className="performance-money-weighted">
              <h2>Rentabilidade ponderada pelo dinheiro</h2>
              {history.money_weighted.rate == null ? <p>{history.money_weighted.reason}</p> :
                <p>XIRR anualizada · <strong>{percent(Number(history.money_weighted.rate))}</strong></p>}
              <p className="muted">A XIRR reflete o valor e as datas dos fluxos externos durante o período selecionado.</p>
              {!!history.money_weighted.flows?.length && <details>
                <summary>Fluxos usados na XIRR</summary>
                <p className="muted">Os valores inicial e final entram como fluxos. Depósitos são negativos e levantamentos são
                  positivos na perspetiva do investidor. Os valores de cada data são somados e o cálculo usa anos de 365 dias.</p>
                <div className="market-table" role="region" aria-label="Fluxos usados na XIRR" tabIndex={0}>
                  <table><thead><tr><th scope="col">Data</th><th scope="col">Fluxo líquido em {currency}</th></tr></thead>
                    <tbody>{history.money_weighted.flows.map(row => <tr key={row.date}>
                      <th scope="row"><time dateTime={row.date}>{evaluationDate.format(Date.parse(row.date))}</time></th>
                      <td>{chartAmount(Number(row.amount), currency, {signDisplay: 'exceptZero'})}</td>
                    </tr>)}</tbody></table>
                </div>
              </details>}
            </section>}
          </> : <p className="muted">A carteira de títulos usa preços de fecho e exclui caixa, dividendos e impostos. A TWR estimada considera compras e vendas com as respetivas comissões registadas.</p>}
          {!total && dailyChanges.length > 0 && <DailyValuationChange rows={dailyChanges} currency={currency}/>}
          {!total && last && values[0].date < last.date && <AllocationContributions
            key={[selectedAccount, currency, values[0].date, last.date].join(':')}
            account={selectedAccount} currency={currency} start={values[0].date} end={last.date}/>}
        </>}
      {validRange && (customRange || history && (last || history.period)) && <dl className="performance-period-dates">
        <div><dt>Período selecionado</dt><dd>{periodText(selectionStart, selectionEnd)}</dd></div>
        <div><dt>Datas com avaliação</dt><dd>{periodText(values[0]?.date, last?.date)}</dd></div>
        {periodFactors.length > 0 && <div><dt>Datas usadas na rentabilidade</dt>
          <dd>{periodText(periodFactors[0].date, lastFactor?.date)}</dd></div>}
      </dl>}
      {total && history?.return_coverage && <PerformanceCoverage coverage={history.return_coverage} accounts={accounts}/>}
      {!total && current?.error && !customRange && <SavedPortfolioValuation key={queryKey} account={selectedAccount} currency={currency} recover/>}
      {!total && validRange && current && <PortfolioGainBreakdown
        key={[selectedAccount, currency, reportStart, reportEnd].join(':')}
        account={selectedAccount} currency={currency} start={reportStart} end={reportEnd} asOf={last?.date}
        gain={history?.open_position_gain} fx={fxEffect} partialFx={knownFx.length < fxChanges.length}/>}
      {!total && selectionStart && selectionEnd && <PortfolioAccountComparison
        key={[selectedAccount, currency, selectionStart, selectionEnd].join(':')}
        accounts={accounts} account={selectedAccount} currency={currency} start={selectionStart} end={selectionEnd}
        rows={periodFactors.filter(row => !missingDateSet.has(row.date)).map(row => ({date: row.date, value: Number(row.factor)}))}/>}
      {values.length > 0 && exportQuery && <PerformanceAnalytics account={selectedAccount} query={exportQuery.toString()}
        references={references?.key === referenceKey ? references.ids : []}/>}
    </section>
  </>;
}

function PerformanceCoverage({coverage, accounts}: {coverage: ReturnCoverage; accounts: {id: string; name: string}[]}) {
  const fxDates = coverage.fx_carried_days ?? [];
  if (!coverage.cash_cutoff_applied && !coverage.missing_openings.length && !fxDates.length && !coverage.fx_unavailable) return null;
  return <section aria-label="Cobertura do património total">
    <h2>Cobertura do património total</h2>
    {coverage.cash_cutoff_applied && coverage.cash_from && <p>O cálculo começa em {evaluationDate.format(Date.parse(coverage.cash_from))},
      quando todos os saldos de abertura necessários ficam disponíveis.</p>}
    {coverage.missing_openings.length > 0 && <ul>{coverage.missing_openings.map(row => <li key={row.account + ':' + row.currency}>
      Saldo de abertura em falta · {accounts.find(item => item.id === row.account)?.name ?? row.account} · {row.currency}
    </li>)}</ul>}
    {coverage.fx_unavailable && <p>Câmbio em falta · {coverage.fx_unavailable}</p>}
    {fxDates.length > 0 && <details><summary>Datas com taxa de câmbio anterior ({fxDates.length})</summary>
      <ul>{fxDates.map(day => <li key={day}><time dateTime={day}>{evaluationDate.format(Date.parse(day))}</time></li>)}</ul>
    </details>}
  </section>;
}

function periodText(start?: string | null, end?: string | null) {
  return start && end ? evaluationDate.format(Date.parse(start)) + ' a ' + evaluationDate.format(Date.parse(end)) : 'Indisponível';
}

function PerformanceDates({start, end, today, onApply}: {
  start: string; end: string; today: string; onApply: (start: string, end: string) => void;
}) {
  const [error, setError] = useState(false);
  return <form className="investment-filters" onSubmit={event => {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const start = String(fields.get('start') ?? ''), end = String(fields.get('end') ?? '');
    const valid = validPeriod(start, end, today);
    setError(!valid);
    if (valid) onApply(start, end);
  }}>
    <label>Data inicial<input type="date" name="start" max={today} required defaultValue={start}/></label>
    <label>Data final<input type="date" name="end" max={today} required defaultValue={end}/></label>
    <button>Aplicar intervalo</button>
    {error && <p role="alert">Selecione datas por ordem, num intervalo de até 3660 dias.</p>}
  </form>;
}

function DailyValuationChange({rows, currency}: {rows: ValuationChange[]; currency: string}) {
  const [selectedDay, setSelectedDay] = useState('');
  const current = rows.find(row => row.date === selectedDay) ?? rows[rows.length - 1];
  return <details>
    <summary>Decomposição diária da avaliação</summary>
    <p className="muted">Variação face ao fecho anterior. O cálculo aplica primeiro o novo preço, depois o câmbio
      e por fim as mudanças de quantidade ao preço de fecho.</p>
    <label>Data da decomposição<select value={current.date} onChange={event => setSelectedDay(event.target.value)}>
      {[...rows].reverse().map(row => <option key={row.date} value={row.date}>
        {evaluationDate.format(Date.parse(row.date))}
      </option>)}
    </select></label>
    {'reason' in current ? <p>Dados insuficientes · {current.reason}</p> : <>
      {current.forward_filled && <p className="muted">Inclui fecho ou câmbio da última data disponível.</p>}
      <dl className="performance-metrics">
        {[['Preço', current.price], ['Câmbio', current.fx], ['Movimentos', current.movements], ['Variação total', current.total]]
          .map(([label, value]) => <div key={label}>
            <dt>{label}</dt><dd>{chartAmount(Number(value), currency, {signDisplay: 'exceptZero'})}</dd>
          </div>)}
      </dl>
    </>}
  </details>;
}

'use client';
import {displayCurrencies, displayCurrency, fxPairLabel} from './displayCurrency';
import {usePortfolioPrivacy} from './PortfolioPrivacy';

import Link from 'next/link';
import {PortfolioWealth} from './CashBalances';
import {useCallback, useEffect, useMemo, useState} from 'react';
import {api} from './api';
import Chart from './Chart';
import PortfolioReference from './PortfolioReference';
import PortfolioLedger from './PortfolioLedger';
import PortfolioIntraday from './PortfolioIntraday';
import PortfolioPositions, {MarketValuationCutoff, PortfolioClosedPositions, type Position, type PositionValuation} from './PortfolioPositions';
import PortfolioOverviewCards from './PortfolioOverviewCards';
import DashboardCardSettings, {useDashboardCards} from './DashboardCardSettings';
import {portfolioLink} from './portfolioLinks';
import {portfolioPeriods, portfolioRangeStart} from './portfolioRange';
import {usePageQuery} from './usePageQuery';
import ViewState from './ViewState';
import SavedPortfolioValuation, {RecoveryDetails, useRecovery} from './SavedPortfolioValuation';
import AccountSelect from './AccountSelect';
import {chartAmount, observationAtOrBefore} from './chartPresentation';

type HistoryRow = Record<string, string> & {
  forward_filled?: boolean; source_dates?: string[]; missing_sessions?: string[];
  fx?: {pair: string; date: string; rate: string; forward_filled: boolean};
};
type History = {
  data: HistoryRow[];
  source: string;
  series?: {stale?: boolean; fetched_at?: string}[];
  stale?: boolean;
  warning?: string;
  positions?: Record<string, string>;
  position_valuations?: Record<string, PositionValuation>;
  open_position_gain?: string | null;
  open_position_return?: string | null;
  end_of_day_twr?: string | null;
  end_of_day_twr_series?: {date: string; factor: string}[];
};
type ValuationCoverage = {
  as_of: string; last_complete: string | null; stale?: boolean; fx_error: string | null;
  missing: {instrument: string; reason: string; last_known_weight: string | null}[];
};

function money(value: string, currency: string) {
  return new Intl.NumberFormat('pt-PT', {style: 'currency', currency}).format(Number(value));
}

const valuationDate = new Intl.DateTimeFormat('pt-PT', {dateStyle: 'medium', timeZone: 'UTC'});
const coverageDate = new Intl.DateTimeFormat('pt-PT', {day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'UTC'});
const priceRefreshDate = new Intl.DateTimeFormat('pt-PT', {dateStyle: 'short', timeStyle: 'short', timeZone: 'Europe/Lisbon'});
const weightFormat = new Intl.NumberFormat('pt-PT', {style: 'percent', maximumFractionDigits: 2});
const portfolioSections = [
  ['resumo', 'Resumo'], ['posicoes', 'Posições'], ['vendas', 'Vendas'], ['transacoes', 'Transações'],
] as const;
type PortfolioSection = typeof portfolioSections[number][0];
const portfolioRelatedSections = [
  ['/analysis', 'Atribuição'], ['/dividends', 'Dividendos'],
  ['/performance', 'Desempenho'], ['/movements', 'Movimentos de caixa'],
] as const;

function portfolioSection(value: string | null) {
  return portfolioSections.find(([id]) => id === value)?.[0];
}

export default function PortfolioDashboard({initialAccount, initialCurrency = 'USD'}: {
  initialAccount?: string; initialCurrency?: string;
}) {
  const [currency, setCurrency] = useState(initialCurrency);
  const [account, setAccount] = useState(initialAccount || 'aggregated');
  const [preferredAccount, setPreferredAccount] = useState('aggregated');
  const [accounts, setAccounts] = useState<{id: string; name: string}[]>([]);
  const [accountError, setAccountError] = useState('');
  const [accountName, setAccountName] = useState('');
  const [creating, setCreating] = useState(false);
  const {hidden: privateView, setHidden: setPrivateView} = usePortfolioPrivacy();
  const dashboardCards = useDashboardCards();
  const {query, update} = usePageQuery();
  const [legacySection, setLegacySection] = useState<PortfolioSection>();
  const section = portfolioSection(query.get('secao')) ?? legacySection ?? 'resumo';
  const sectionHref = (id: PortfolioSection) => {
    const params = new URLSearchParams(query.toString());
    if (id === 'resumo') params.delete('secao');
    else params.set('secao', id);
    const suffix = params.toString();
    return suffix ? '/portfolio?' + suffix : '/portfolio';
  };
  useEffect(() => {
    const readLegacySection = () => setLegacySection(portfolioSection(window.location.hash.slice(1)));
    readLegacySection();
    window.addEventListener('hashchange', readLegacySection);
    window.addEventListener('popstate', readLegacySection);
    return () => {
      window.removeEventListener('hashchange', readLegacySection);
      window.removeEventListener('popstate', readLegacySection);
    };
  }, []);
  const requestedPeriod = query.get('periodo');
  const period = requestedPeriod === 'max' ? 'Máximo' : portfolioPeriods.find(value => value === requestedPeriod) ?? '1D';
  const view = query.get('vista');
  const chartMode = view === 'valor' || view === 'intradiario' ? 'value' : 'performance';
  const [comparing, setComparing] = useState(false);
  const [chartObservation, setChartObservation] = useState<{key: string; stamp: number}>();
  const observationKey = JSON.stringify([account, currency, period]);
  const observationStamp = chartObservation?.key === observationKey ? chartObservation.stamp : undefined;
  const selectObservation = useCallback((stamp?: number) => {
    setChartObservation(stamp === undefined ? undefined : {key: observationKey, stamp});
  }, [observationKey]);
  const [refresh, setRefresh] = useState(0);
  const [history, setHistory] = useState<History>();
  const [historyError, setHistoryError] = useState('');
  const [coverage, setCoverage] = useState<{account: string; currency: string; data: ValuationCoverage}>();
  const [positions, setPositions] = useState<Record<string, Position>>();
  const [positionsError, setPositionsError] = useState('');

  useEffect(() => {
    let active = true;
    api('portfolios').then(rows => { if (active) setAccounts(rows); })
      .catch(error => { if (active) setAccountError(error.message); });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (initialAccount) return;
    const controller = new AbortController();
    api('portfolios/preferences', {signal: controller.signal}).then(value => {
      if (controller.signal.aborted || typeof value.account !== 'string') return;
      setPreferredAccount(value.account);
      if (!new URLSearchParams(window.location.search).get('account') && value.account !== 'aggregated') updateAccount(value.account);
    }).catch(() => {});
    return () => controller.abort();
  }, [initialAccount]);

  function updateAccount(id: string) {
    setHistory(undefined);
    setPositions(undefined);
    setHistoryError('');
    setPositionsError('');
    setComparing(false);
    setAccount(id);
  }

  useEffect(() => {
    function restoreContext() {
      const query = new URLSearchParams(window.location.search);
      const nextAccount = query.get('account') ?? preferredAccount;
      const nextCurrency = displayCurrency(query.get('currency')) ?? 'USD';
      if (nextAccount !== account) updateAccount(nextAccount);
      if (nextCurrency !== currency) {
        setHistory(undefined);
        setHistoryError('');
        setCurrency(nextCurrency);
      }
    }
    window.addEventListener('popstate', restoreContext);
    return () => window.removeEventListener('popstate', restoreContext);
  }, [account, currency, preferredAccount]);

  function selectAccount(id: string) {
    if (id === account) return;
    update({account: id === 'aggregated' && preferredAccount === 'aggregated' ? undefined : id});
    updateAccount(id);
  }

  async function createAccount(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (creating) return;
    setCreating(true);
    setAccountError('');
    try {
      const row = await api('portfolios', {method: 'POST', headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({name: accountName.trim()})});
      setAccounts(previous => [...previous, row]);
      setAccountName('');
      selectAccount(row.id);
    } catch (error) {
      setAccountError((error as Error).message);
    } finally {
      setCreating(false);
    }
  }

  useEffect(() => {
    let active = true;
    api('portfolios/' + encodeURIComponent(account) + '/positions').then(data => {
      if (active) setPositions(data);
    }).catch(error => {
      if (active) setPositionsError(error.message);
    });
    return () => { active = false; };
  }, [refresh, account]);

  useEffect(() => {
    let active = true;
    api('portfolios/' + encodeURIComponent(account) + '/history?currency=' + currency).then(data => {
      if (active) setHistory(data);
    }).catch(error => {
      if (active) setHistoryError(error.message);
    });
    return () => { active = false; };
  }, [currency, refresh, account]);

  useEffect(() => {
    if (!historyError) {
      setCoverage(undefined);
      return;
    }
    const controller = new AbortController();
    api('portfolios/' + encodeURIComponent(account) + '/valuation-coverage?currency=' + currency, {signal: controller.signal})
      .then(data => {if (!controller.signal.aborted) setCoverage({account, currency, data});})
      .catch(() => {});
    return () => controller.abort();
  }, [historyError, currency, refresh, account]);

  const currentCoverage = historyError && coverage?.account === account && coverage.currency === currency ? coverage.data : null;
  const recovered = useRecovery(account, currency, Boolean(historyError) && !privateView);

  const latest = history?.data.at(-1);
  const start = latest && portfolioRangeStart(period, latest.date);
  const rows = useMemo(() => history?.data.filter(row => !start || row.date >= start) ?? [], [history, start]);
  const benchmarkStart = rows[0]?.date;
  const returnRows = useMemo(() => benchmarkStart ? history?.end_of_day_twr_series
    ?.filter(row => row.date >= benchmarkStart).map(row => ({date: row.date, value: Number(row.factor)})) : undefined, [history, benchmarkStart]);
  const baseline = returnRows?.[0]?.value;
  const missingDates = useMemo(() => {
    const factors = new Set(returnRows?.map(row => row.date));
    return rows.filter(row => row.missing_sessions?.length || (chartMode === 'performance' && !factors.has(row.date))).map(row => row.date);
  }, [returnRows, chartMode, rows]);
  const chartRows = useMemo(() => {
    const missing = new Set(missingDates);
    const observations = chartMode === 'value' ? rows : baseline && baseline > 0 ? returnRows!.map(row => ({
      date: row.date, value: String((row.value / baseline - 1) * 100),
    })) : [];
    return observations.filter(row => !missing.has(row.date));
  }, [baseline, chartMode, missingDates, returnRows, rows]);
  const benchmarkPortfolio = useMemo(() => !privateView && returnRows?.length ? {
    label: 'Carteira (' + currency + ')', rows: returnRows, dividends: 'Exclui caixa e dividendos',
  } : undefined, [currency, privateView, returnRows]);
  const stale = history?.stale || history?.series?.some(series => series.stale);
  const priceRefresh = history?.series?.reduce<number>((newest, series) => {
    const fetched = Date.parse(series.fetched_at ?? '');
    return Number.isFinite(fetched) ? Math.max(newest, fetched) : newest;
  }, 0) ?? 0;
  const intradayPeriod = currency !== 'GBP' && (period === '1D' || period === '1W') ? period : undefined;
  const activeChart = view === 'intradiario' && intradayPeriod ? 'intraday' : chartMode;
  const sourceDates = [...new Set(latest?.source_dates ?? [])].sort();
  const repeatedClose = period === '1D' && latest?.forward_filled && sourceDates.length > 0 && rows.every(row =>
    Number(row.value) === Number(latest.value) && [...new Set(row.source_dates ?? [])].sort().join(',') === sourceDates.join(','));
  const lastCloseOnly = activeChart !== 'intraday' && latest && (rows.length === 1 || repeatedClose);
  const selectedValue = !privateView && observationStamp !== undefined && (comparing || activeChart !== 'intraday') ?
    rows[observationAtOrBefore(rows, observationStamp, row => Date.parse(row.date))] : undefined;
  const headlineValue = selectedValue ?? latest;
  const dateSelection = {stamp: observationStamp, onChange: selectObservation};
  const purchaseGain = history?.open_position_gain;
  const gainDirection = Number(purchaseGain);

  function selectCurrency(value: string) {
    if (value === currency) return;
    update({currency: value === 'USD' ? undefined : value});
    setHistory(undefined);
    setHistoryError('');
    setCurrency(value);
  }

  function reload() {
    setHistory(undefined);
    setHistoryError('');
    setPositions(undefined);
    setPositionsError('');
    setRefresh(value => value + 1);
  }

  return <div className="portfolio-dashboard">
    <header className="portfolio-page-heading">
      <div className="portfolio-toolbar">
        <h1>Carteira</h1>
        <button type="button" className="portfolio-refresh" onClick={reload}>Atualizar</button>
        <button type="button" className="portfolio-private" aria-pressed={privateView} onClick={() => setPrivateView(!privateView)}>Ocultar valores</button>
      </div>
      <div className="portfolio-context">
        <AccountSelect value={account} accounts={accounts} onChange={selectAccount}/>
        <label>Moeda de avaliação
          <select value={currency} onChange={event => selectCurrency(event.target.value)}>
            {displayCurrencies.map(unit => <option key={unit}>{unit}</option>)}
          </select>
        </label>
        <details className="portfolio-add-account">
          <summary aria-label="Criar conta" title="Criar conta">＋<span> Conta</span></summary>
          <form onSubmit={createAccount}>
            <label>Nome da conta<input value={accountName} onChange={event => setAccountName(event.target.value)} required maxLength={80}/></label>
            <button disabled={creating || !accountName.trim()}>Criar conta</button>
          </form>
        </details>
      </div>
      {accountError && <p role="alert">{accountError}</p>}
    </header>
    <nav className="portfolio-subnav" aria-label="Secções da carteira">
      {portfolioSections.map(([id, label]) => <a key={id} href={sectionHref(id)}
        className={id === 'vendas' ? 'portfolio-desktop-sales' : undefined}
        aria-current={section === id ? 'page' : undefined}
        data-sales-active={id === 'posicoes' && section === 'vendas' ? 'true' : undefined}
        onClick={event => {
          if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
          event.preventDefault();
          if (section !== id) {
            setLegacySection(undefined);
            window.history.pushState(null, '', event.currentTarget.href);
          }
        }}>{label}</a>)}
      <div className="portfolio-related-links">
        {portfolioRelatedSections.map(([path, label]) => <Link key={path} href={portfolioLink(path, account, currency)}>{label}</Link>)}
      </div>
      <details className="portfolio-related-menu" onKeyDown={event => {
        if (event.key !== 'Escape' || !event.currentTarget.open) return;
        event.currentTarget.open = false;
        event.currentTarget.querySelector('summary')?.focus();
      }}>
        <summary>Mais <span aria-hidden="true">⌄</span></summary>
        <div>
          {portfolioRelatedSections.map(([path, label]) => <Link key={path} href={portfolioLink(path, account, currency)}>{label}</Link>)}
        </div>
      </details>
    </nav>
    <div hidden={section !== 'resumo'}>
    <section className={'panel portfolio-summary' + (lastCloseOnly && !comparing ? ' portfolio-summary-compact' : '')} id="resumo">
      <div className="portfolio-summary-metrics">
        <div className="portfolio-headline">
          <h2>{recovered?.value != null ? recovered.partial ? 'Subtotal estimado das posições' : 'Valor estimado das posições' : 'Valor total das posições'}{selectedValue && <> · <time dateTime={selectedValue.date}>
            {coverageDate.format(Date.parse(selectedValue.date))}</time></>}</h2>
          <p className="portfolio-value">{privateView ? '••••' : headlineValue ? money(headlineValue.value, currency) :
            recovered?.value != null ? money(recovered.value, currency) : '—'}</p>
          {recovered?.value == null && <div className="portfolio-period-change">
            <span title="Diferença entre a última avaliação e o custo de compra das posições abertas, ao câmbio dessa avaliação.">
              Valorização desde a compra
            </span>
            <strong className={!privateView && purchaseGain != null && gainDirection !== 0 ?
              gainDirection < 0 ? 'portfolio-loss' : 'portfolio-gain' : undefined}>
              {privateView ? '••••' : purchaseGain == null ? '—' :
                chartAmount(purchaseGain, currency, {signDisplay: 'exceptZero'})}
              {!privateView && history?.open_position_return != null &&
                ' · ' + chartAmount(Number(history.open_position_return) * 100, '%', {signDisplay: 'exceptZero'})}
            </strong>
          </div>}
        </div>
        {latest && <div className="portfolio-valuation-meta">
          <span>Última avaliação diária</span>
          <time dateTime={latest.date}>{valuationDate.format(new Date(latest.date + 'T00:00:00Z'))}</time>
          {priceRefresh > 0 && <small>Consulta mais recente de preços <time dateTime={new Date(priceRefresh).toISOString()}>
            {priceRefreshDate.format(priceRefresh)}
          </time></small>}
          {stale && <small>Cache desatualizada</small>}
          {latest.fx && <small>{fxPairLabel(latest.fx.pair)} · taxa de {valuationDate.format(Date.parse(latest.fx.date))}
            {latest.fx.forward_filled && ' · última disponível'}</small>}
        </div>}
      </div>
      <div className="portfolio-chart-toolbar">
        <div className="portfolio-controls portfolio-chart-periods" role="group" aria-label="Período do gráfico">
          {portfolioPeriods.map(value => <button key={value} aria-pressed={period === value}
            onClick={() => update({periodo: value === 'Máximo' ? 'max' : value === '1D' ? undefined : value})}>{value}</button>)}
        </div>
        <div className="portfolio-controls portfolio-chart-views" role="group" aria-label="Vista do gráfico">
          <button aria-pressed={activeChart === 'performance'} onClick={() => update({vista: undefined})}>Desempenho</button>
          <button aria-pressed={activeChart === 'value'} onClick={() => update({vista: 'valor'})}>Valor diário</button>
          {intradayPeriod && <button aria-pressed={activeChart === 'intraday'}
            onClick={() => update({vista: 'intradiario'})}>Intradiário</button>}
        </div>
        <PortfolioReference key={account} start={benchmarkStart} end={latest?.date} currency={currency} onComparisonChange={setComparing}
          portfolio={benchmarkPortfolio} selection={dateSelection}/>
      </div>
      {!comparing && !privateView && !lastCloseOnly && activeChart !== 'intraday' && chartRows.length > 1 &&
        <p className="portfolio-chart-coverage" aria-label="Cobertura do gráfico">
          {activeChart === 'performance' ? 'Rentabilidade estimada · %' : 'Valor diário · ' + currency}
          {' · '}{coverageDate.format(Date.parse(chartRows[0].date))}
          {' a '}{coverageDate.format(Date.parse(chartRows[chartRows.length - 1].date))}
        </p>}
      {!comparing && lastCloseOnly ? <div className="portfolio-close-note">
        <strong>{latest.forward_filled ? 'Avaliação com o último fecho disponível' : 'Uma avaliação no período'}</strong>
        <span>{sourceDates.length ? 'Datas de cotação · ' + sourceDates.map(date => valuationDate.format(Date.parse(date))).join(' · ') :
          'Avaliação de ' + valuationDate.format(Date.parse(latest.date))}</span>
      </div> : !comparing && <div className="portfolio-chart-space">
      {activeChart === 'intraday' && intradayPeriod ?
        <div className="portfolio-intraday"><PortfolioIntraday account={account} currency={currency} period={intradayPeriod} hidden={privateView} refresh={refresh}/></div> :
        historyError ? <ViewState kind={recovered?.value != null ? 'stale' : 'error'}
          title={recovered?.value != null ? 'Atualização indisponível' : 'Avaliação indisponível'}><p>{historyError}</p>
          {recovered && <RecoveryDetails report={recovered}/>}
          <button type="button" onClick={reload}>Tentar novamente</button></ViewState> : !history ? <ViewState kind="loading" title="A obter avaliação…"/> : privateView ? <ViewState kind="empty" title="Histórico oculto."/> :
        chartRows.length ? <Chart key={[account, currency, period, chartMode].join(':')}
          rows={chartRows} field="value" currency={chartMode === 'value' ? currency : '%'} variant="portfolio"
          selection={dateSelection} missingDates={missingDates} periodMetric={chartMode === 'value' ? 'value' : 'return'} zoomable/> :
          <ViewState kind="empty" title={chartMode === 'value' ? 'Sem avaliações no período.' : 'Sem série de desempenho no período.'}/>}
      </div>}
      {history && <p className="muted portfolio-source">
        {history.source}
        {latest?.forward_filled && !lastCloseOnly && ' · Avaliação com o último fecho disponível'}
        {!latest && stale && ' · Cache desatualizada'}
        {history.warning && ' · ' + history.warning}
      </p>}
      {historyError && !privateView && (recovered?.value == null || recovered.partial) && <SavedPortfolioValuation key={[account, currency, refresh].join(':')}
        account={account} currency={currency}/>}
      {currentCoverage && <MissingValuationPrices coverage={currentCoverage} hidden={privateView}/>}
      {!!Object.keys(history?.position_valuations ?? {}).length && <details>
        <summary>Datas das cotações por posição</summary>
        <p className="muted">A avaliação combina os fechos de cada mercado. Os horários indicam a referência da sessão local
          na data da cotação, convertida para Lisboa.</p>
        <ul>{Object.entries(history?.position_valuations ?? {}).sort(([left], [right]) => left.localeCompare(right))
          .map(([id, row]) => <li key={id}>{id} · <time dateTime={row.price_date}>
            {valuationDate.format(Date.parse(row.price_date))}
          </time>{row.price_forward_filled && ' · Última disponível'}{' · '}
          {row.market_cutoff ? <MarketValuationCutoff cutoff={row.market_cutoff}/> : 'Horário de referência indisponível'}</li>)}</ul>
      </details>}
      {!privateView && rows.length > 0 && <details>
        <summary>Ver observações</summary>
        <div className="market-table" role="region" aria-label="Observações de avaliação" tabIndex={0}>
        <table><thead><tr><th scope="col">Data</th><th scope="col">Valor</th><th scope="col">Cobertura</th></tr></thead>
          <tbody>{rows.map(row => <tr key={row.date}>
          <th scope="row">{row.date}</th><td>{money(row.value, currency)}</td>
          <td>{row.forward_filled ? 'Última observação disponível' : 'Observação na data'}</td>
        </tr>)}</tbody></table></div>
      </details>}
    </section>
    {section === 'resumo' && <PortfolioOverviewCards key={'overview:' + account} account={account} currency={currency} hidden={privateView}
      positions={positions} positionsError={positionsError}
      values={history?.positions} performance={history?.end_of_day_twr} loading={!history && !historyError}
      failed={Boolean(historyError)} refresh={refresh} cards={dashboardCards.cards} links={{
        positions: sectionHref('posicoes'), sales: sectionHref('vendas'), transactions: sectionHref('transacoes'),
      }}/>}
    <DashboardCardSettings {...dashboardCards}/>
    {latest && <PortfolioWealth account={account} asOf={latest.date} value={latest.value}
      currency={currency} hidden={privateView} refresh={refresh}/>}
    {(account === 'demo' || account === 'aggregated') && accounts.some(item => item.id === 'demo') &&
      <p className="muted">Compra fictícia inicial: 1 AMD · 02/01/2026 · 223,47 USD.</p>}
    </div>
    {(section === 'posicoes' || section === 'vendas') && <nav className="portfolio-position-nav" aria-label="Secções de posições">
      <Link href={sectionHref('posicoes')} aria-current={section === 'posicoes' ? 'page' : undefined}>Abertas</Link>
      <Link href={sectionHref('vendas')} aria-current={section === 'vendas' ? 'page' : undefined}>Vendas</Link>
    </nav>}
    {section === 'posicoes' && <PortfolioPositions positions={positions} values={history?.positions}
      valuations={history?.position_valuations} account={account} accounts={accounts} currency={currency}
      hidden={privateView} error={positionsError} refresh={refresh}/>}
    {section === 'vendas' && <PortfolioClosedPositions positions={positions} account={account} currency={currency} error={positionsError}/>}
    {section === 'transacoes' && <PortfolioLedger account={account} currency={currency} hidden={privateView} refresh={refresh}/>}
  </div>;
}

function MissingValuationPrices({coverage, hidden}: {coverage: ValuationCoverage; hidden: boolean}) {
  if (!coverage.missing?.length && !coverage.fx_error) return null;
  return <section aria-label="Cobertura da avaliação">
    <h3>Cobertura da avaliação</h3>
    {coverage.last_complete && <p>Última avaliação completa · <time dateTime={coverage.last_complete}>
      {valuationDate.format(Date.parse(coverage.last_complete))}
    </time></p>}
    {coverage.stale && <p>Inclui preços em cache desatualizados.</p>}
    {coverage.fx_error && <p>Câmbio em falta para a avaliação de {valuationDate.format(Date.parse(coverage.as_of))}.</p>}
    {coverage.missing.length > 0 && <><h4>Posições sem preço</h4>
      <ul>{coverage.missing.map(row => <li key={row.instrument}>
        {row.instrument} · {row.reason} · Peso na última avaliação completa{' '}
        {row.last_known_weight === null ? 'indisponível' : hidden ? '••••' : weightFormat.format(Number(row.last_known_weight))}
      </li>)}</ul>
    </>}
  </section>;
}


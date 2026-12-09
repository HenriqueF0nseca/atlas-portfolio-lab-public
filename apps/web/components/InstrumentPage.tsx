'use client';

import Link from 'next/link';
import PageHeading from './PageHeading';
import {useEffect, useState} from 'react';
import {api, ApiError} from './api';
import Chart from './Chart';
import {chartDate} from './chartPresentation';
import LiveQuote from './LiveQuote';
import PriceAlerts from './PriceAlerts';
import IntradayChart from './IntradayChart';
import {portfolioLink} from './portfolioLinks';
import ViewState from './ViewState';
import InstrumentDividends from './InstrumentDividends';
import InstrumentPosition from './InstrumentPosition';
import {PortfolioValues} from './PortfolioPrivacy';
import MarketGlossary from './MarketGlossary';
import TickerHistory from './TickerHistory';
import {InstrumentCloseDetails, InstrumentPriceRanges, ListingTradingStatus, MarketDataCapabilities, MarketSessionDetails,
  type PriceRanges} from './InstrumentMarketDetails';
import InstrumentChartEvents, {useInstrumentChartEvents} from './InstrumentChartEvents';
import InstrumentResearch from './InstrumentResearch';
import {EtfDetails} from './EtfResearch';
import {usePageQuery} from './usePageQuery';
import type {Instrument} from './useInstrumentSearch';

type History = {data: Record<string, string>[]; source: string; as_of?: string; stale?: boolean; warning?: string;
  ranges?: PriceRanges;
  cache_age_seconds?: number; cache_ttl_seconds?: number;
  coverage?: {first: string | null; last: string | null; requested_start: string; partial?: boolean;
    start_status?: 'provider_limited' | 'partial_cache' | 'ticker_changed' | 'unknown_start' | 'observed' | 'no_observations';
    ticker_since?: string | null;
    gaps: {after: string; before: string; days_without_observations: number}[]; missing_sessions?: string[]}};
const periods = { '1M': 30, '3M': 90, '1A': 365, '5A': 1826, 'Máximo': Infinity } as const;
type Period = keyof typeof periods;
const views = [['daily', 'Histórico'], ['intraday', 'Intradiário'], ['position', 'Posição'], ['dividends', 'Dividendos'],
  ['details', 'Dados do ativo']] as const;
type View = (typeof views)[number][0];

function instrumentView(value: unknown): View {
  return value === 'intraday' || value === 'position' || value === 'dividends' || value === 'details' ? value : 'daily';
}

function hasOpenHighLow(row: Record<string, string>) {
  return row.open != null && row.high != null && row.low != null;
}

export default function InstrumentPage({id, account, currency, initialView}: {
  id: string; account?: string; currency?: string; initialView?: string;
}) {
  const path = 'instruments/' + encodeURIComponent(id);
  const {query} = usePageQuery();
  const portfolioSection = query.get('carteira');
  const marketReturn = new URLSearchParams();
  for (const [origin, target] of [['marketQuery', 'q'], ['marketExchange', 'exchange'], ['marketCurrency', 'marketCurrency'],
    ['marketType', 'marketType']]) {
    const value = query.get(origin);
    if (value) marketReturn.set(target, value);
  }
  const portfolio = portfolioLink('/portfolio', account ?? 'aggregated', currency);
  const portfolioReturn = new URLSearchParams(portfolio.split('?')[1]);
  const portfolioPeriod = query.get('periodo');
  if (portfolioPeriod) portfolioReturn.set('periodo', portfolioPeriod);
  if (portfolioSection === 'posicoes' || portfolioSection === 'vendas') portfolioReturn.set('secao', portfolioSection);
  if (portfolioSection === 'posicoes') portfolioReturn.set('ativo', id);
  const back = account || currency ? '/portfolio' + (portfolioReturn.size ? '?' + portfolioReturn : '') :
    '/search' + (marketReturn.size ? '?' + marketReturn : '');
  const [instrument, setInstrument] = useState<Instrument>();
  const [history, setHistory] = useState<History>();
  const [detailError, setDetailError] = useState('');
  const [historyError, setHistoryError] = useState<{message: string; code?: string}>();
  const [historyAttempt, setHistoryAttempt] = useState(0);
  const [detailsAttempt, setDetailsAttempt] = useState(0);
  const [watchError, setWatchError] = useState('');
  const [watching, setWatching] = useState<boolean>();
  const [busy, setBusy] = useState(false);
  const [tab, setTab] = useState(() => instrumentView(initialView));
  const [historyRequested, setHistoryRequested] = useState(() => instrumentView(initialView) === 'daily');
  const [period, setPeriod] = useState<Period>('Máximo');
  const [dates, setDates] = useState<{start: string; end: string}>();
  const [dateError, setDateError] = useState('');
  const [adjusted, setAdjusted] = useState(false);
  const [showPriceTable, setShowPriceTable] = useState(false);
  function choosePeriod(value: Period) {
    setPeriod(value);
    setDateError('');
    if ((!historyError && !dates) || value === 'Máximo') {
      setDates(undefined);
      return;
    }
    const end = new Date();
    const start = new Date(end.getTime() - periods[value] * 86400000);
    setDates({start: start.toISOString().slice(0, 10), end: end.toISOString().slice(0, 10)});
  }
  useEffect(() => {
    let active = true;
    setDetailError('');
    setWatchError('');
    api(path).then(data => {if (active) setInstrument(data);})
      .catch(error => {if (active) setDetailError(error.message);});
    api('watchlist').then((items: Instrument[]) => {if (active) setWatching(items.some(item => item.id === id));})
      .catch(error => {if (active) setWatchError(error.message);});
    return () => {active = false;};
  }, [id, path, detailsAttempt]);

  useEffect(() => {
    if (!historyRequested) return;
    let active = true;
    setHistory(undefined);
    setHistoryError(undefined);
    api(path + '/prices' + (dates ? '?' + new URLSearchParams(dates) : ''))
      .then(data => {if (active) setHistory(data);})
      .catch(error => {if (active) setHistoryError({message: error.message, code: error instanceof ApiError ? error.code : undefined});});
    return () => {active = false;};
  }, [historyRequested, path, dates, historyAttempt]);

  useEffect(() => {
    function restoreView() {
      const next = instrumentView(new URL(window.location.href).searchParams.get('view'));
      setTab(next);
      if (next === 'daily') setHistoryRequested(true);
    }
    window.addEventListener('popstate', restoreView);
    return () => window.removeEventListener('popstate', restoreView);
  }, []);

  function selectView(next: View) {
    if (next === tab) return;
    const url = new URL(window.location.href);
    if (next === 'daily') url.searchParams.delete('view');
    else url.searchParams.set('view', next);
    window.history.pushState(null, '', url);
    setTab(next);
    if (next === 'daily') setHistoryRequested(true);
  }

  async function toggleWatch() {
    if (busy || watching === undefined) return;
    setBusy(true);
    setWatchError('');
    try {
      await api('watchlist/' + encodeURIComponent(id), {method: watching ? 'DELETE' : 'PUT'});
      setWatching(!watching);
    } catch (error) {
      setWatchError((error as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const last = history?.data.at(-1)?.date;
  const cutoff = last && period !== 'Máximo' ?
    new Date(Date.parse(last + 'T00:00:00Z') - periods[period] * 86400000).toISOString().slice(0, 10) : '';
  const rows = history?.data.filter(row => row.date >= cutoff) ?? [];
  const missingSessions = history?.coverage?.missing_sessions?.filter(day => day >= cutoff) ?? [];
  const missingWithin = missingSessions.filter(day => last && day < last);
  const missingAfter = missingSessions.length - missingWithin.length;
  const startStatus = history?.coverage?.start_status;
  const coverageNotes = [
    startStatus === 'provider_limited' && 'O fornecedor limitou o pedido ao intervalo anual.',
    startStatus === 'partial_cache' && 'Último intervalo guardado tem cobertura parcial.',
    startStatus === 'ticker_changed' && history?.coverage?.ticker_since &&
      'Código atual em uso desde ' + chartDate(Date.parse(history.coverage.ticker_since)) + '.',
    startStatus === 'unknown_start' && (!cutoff || cutoff < (history?.coverage?.first ?? '')) &&
      'O fornecedor devolveu um intervalo mais curto. Início da listagem por confirmar.',
    missingWithin.length > 0 && (missingWithin.length === 1
      ? '1 sessão sem fecho dentro do intervalo.' : missingWithin.length + ' sessões sem fecho dentro do intervalo.'),
    missingAfter > 0 && (missingAfter === 1
      ? '1 sessão após o último fecho.' : missingAfter + ' sessões após o último fecho.'),
  ].filter(Boolean);
  const chartEvents = useInstrumentChartEvents(id, tab === 'daily' ? rows[0]?.date : undefined, last);
  const priceExport = rows[0] && last ? new URLSearchParams({
    start: rows[0].date, end: last, basis: adjusted ? 'adjusted' : 'raw',
  }) : null;
  const hasOHLC = rows.some(hasOpenHighLow);
  const hasVolume = rows.some(row => row.volume != null);
  const field = adjusted ? 'adjusted_close' : 'close';
  const firstClose = Number(rows[0]?.[field]);
  const lastClose = Number(rows.at(-1)?.[field]);
  const change = rows.length > 1 && firstClose > 0 && Number.isFinite(lastClose) ? lastClose / firstClose - 1 : undefined;
  const isEtf = instrument?.instrument_type?.toUpperCase() === 'ETF';
  return <div className="instrument-page">
    <Link className="market-back" href={back}>
      {account || currency ? '← Carteira' : '← Mercados'}
    </Link>
    <div className="instrument-overview">
      <PageHeading title={instrument?.name ?? id} description={instrument &&
        <div className="instrument-listing"><strong>{instrument.id}</strong>
          <span>{[isEtf ? 'ETF' : undefined, instrument.exchange, instrument.currency].filter(Boolean).join(' · ')}</span></div>}>
        <div className="market-actions">
          <button disabled={!instrument || busy || watching === undefined} aria-pressed={watching}
            onClick={toggleWatch}>{watching ? 'Na watchlist' : 'Adicionar à watchlist'}</button>
          <Link className="button" href={'/transactions?' + new URLSearchParams({
            instrument: id, ...(account ? {account} : {}), ...(currency ? {currency} : {}),
          }) + '#registar'}>Registar transação</Link>
        </div>
      </PageHeading>
      <LiveQuote id={id} compact/>
    </div>
    {detailError && <ViewState kind="error" title="Identificação indisponível"><p>{detailError}</p>
      <button type="button" onClick={() => setDetailsAttempt(value => value + 1)}>Repetir identificação</button>
    </ViewState>}
    {watchError && <p role="status">{watchError}</p>}
    <div className="portfolio-controls instrument-tabs" role="group" aria-label="Informação do ativo">
      {views.map(([value, label]) =>
        <button key={value} aria-pressed={tab === value} onClick={() => selectView(value)}>{label}</button>)}
    </div>
    {tab === 'intraday' && <IntradayChart id={id}/>}
    {tab === 'position' && <PortfolioValues><InstrumentPosition key={`${id}:${account}:${currency}`} id={id}
      account={account ?? 'aggregated'} currency={currency}/></PortfolioValues>}
    {tab === 'dividends' && <PortfolioValues><InstrumentDividends id={id} account={account ?? 'aggregated'}/></PortfolioValues>}
    {tab === 'details' && <section className="panel asset-details">
      {isEtf && <EtfDetails key={id} symbol={id}/>}
      {instrument && <InstrumentResearch key={'research:' + id} id={id}/>}
      {instrument && <details className="asset-technical">
        <summary>Mercado e fontes</summary>
        <h2>Identificação</h2>
        <dl className="instrument-facts">
          <div><dt>Bolsa</dt><dd>{instrument.exchange}</dd></div>
          <div><dt>Moeda de cotação</dt><dd>{instrument.currency}</dd></div>
          {instrument.isin && <div><dt>ISIN</dt><dd>{instrument.isin}</dd></div>}
          {instrument.instrument_type && <div><dt>Tipo de instrumento</dt><dd>{instrument.instrument_type}</dd></div>}
        </dl>
        {instrument.primary_listing && <p className="muted">Listagem principal no fornecedor</p>}
        <MarketSessionDetails session={instrument.market_session}/>
        <ListingTradingStatus key={id} id={id}/>
        <InstrumentCloseDetails key={id} instrument={instrument}/>
        <MarketDataCapabilities key={'capabilities:' + id} id={id}/>
        <TickerHistory instrument={instrument} account={account} currency={currency}/>
        <MarketGlossary/>
      </details>}
      {!instrument && <p role="status">{detailError ? 'Identificação indisponível.' : 'A obter identificação…'}</p>}
    </section>}
    {tab === 'daily' && <section className="panel instrument-history">
      <div className="asset-chart-heading">
        <div><h2>{adjusted ? 'Fecho diário ajustado' : 'Preço de fecho diário'}</h2>
          {change !== undefined && <p className="asset-chart-change" data-trend={Math.sign(change)}>
            <strong>{new Intl.NumberFormat('pt-PT', {style: 'percent', signDisplay: 'exceptZero', maximumFractionDigits: 2}).format(change)}</strong>
            <span>{history?.coverage?.partial ? ' nas observações disponíveis' : ' no período'}</span>
          </p>}
        </div>
        <div className="portfolio-controls" role="group" aria-label="Período do preço">
          {(Object.keys(periods) as Period[]).map(value => <button key={value} aria-pressed={period === value}
            onClick={() => choosePeriod(value)}>{value}</button>)}
        </div>
      </div>
      {rows.length > 0 && history && <>
        <Chart rows={rows} field={field} currency={instrument?.currency ?? ''} variant="instrument"
          periodMetric="price" markDailyGaps missingDates={missingWithin.length ? missingWithin : undefined} markers={chartEvents.markers} zoomable/>
        <p className="muted asset-chart-source" aria-label="Cobertura do histórico">
          <time dateTime={rows[0].date}>{chartDate(Date.parse(rows[0].date))}</time>
          {last !== rows[0].date && <> a <time dateTime={last}>{chartDate(Date.parse(last ?? ''))}</time></>}
          {' · '}{history.source}
          {history.stale && ' · Cache desatualizada'}
        </p>
        {coverageNotes.length > 0 && <ul className="asset-coverage-notes muted">
          {coverageNotes.map(note => <li key={String(note)}>{note}</li>)}
        </ul>}
        {(history.warning || history.coverage?.partial) && <ViewState kind="stale"
          title={history.coverage?.partial ? 'Histórico parcial' : 'Atualização indisponível'}>
          {history.warning && <p>{history.warning}</p>}
          {history.coverage?.first && history.coverage.last && <p>Fechos disponíveis de{' '}
            <time dateTime={history.coverage.first}>{chartDate(Date.parse(history.coverage.first))}</time> a{' '}
            <time dateTime={history.coverage.last}>{chartDate(Date.parse(history.coverage.last))}</time>.</p>}
          <button type="button" onClick={() => setHistoryAttempt(value => value + 1)}>Tentar atualizar</button>
        </ViewState>}
      </>}
      <details className="asset-technical">
        <summary>Opções do gráfico e dados de fecho</summary>
        <label>Tipo de fecho<select value={adjusted ? 'adjusted' : 'raw'} onChange={event => setAdjusted(event.target.value === 'adjusted')}>
          <option value="raw">Fecho bruto</option><option value="adjusted">Fecho ajustado</option>
        </select></label>
      <details className="instrument-date-range">
        <summary>Escolher datas</summary>
        <form onSubmit={event => {
          event.preventDefault();
          const fields = new FormData(event.currentTarget);
          const start = String(fields.get('start'));
          const end = String(fields.get('end'));
          if (start > end) {
            setDateError('A data final deve ser igual ou posterior à inicial.');
            return;
          }
          setDateError('');
          setPeriod('Máximo');
          setDates({start, end});
        }}>
          <label>Data inicial<input name="start" type="date" required/></label>
          <label>Data final<input name="end" type="date" required max={new Date().toISOString().slice(0, 10)}/></label>
          <button type="submit">Aplicar datas</button>
        </form>
        {dateError && <p role="alert">{dateError}</p>}
      </details>
      {dates && <p className="muted">Intervalo pedido · {dates.start} a {dates.end}</p>}
      {rows.length > 0 && history && <>
          <p className="muted">Fonte: {history.source} · {rows[0].date} a {history.as_of ?? last}
          </p>
          {history.cache_age_seconds !== undefined && history.cache_ttl_seconds !== undefined && <p className="muted">
            Idade da resposta · {history.cache_age_seconds} s · Limiar da cache de fechos · {history.cache_ttl_seconds} s
          </p>}
          {history.coverage && <p className="muted">Histórico disponível de {history.coverage.first} a {history.coverage.last}.</p>}
          {history.ranges && <InstrumentPriceRanges ranges={history.ranges} source={history.source}
            currency={instrument?.currency} timezone={instrument?.market_session?.timezone}/>}
          <InstrumentChartEvents events={chartEvents} currency={instrument?.currency} rows={rows}/>
          {priceExport && <a download href={'/api/v1/' + path + '/prices.csv?' + priceExport}>
            Exportar {adjusted ? 'fechos ajustados' : 'fechos brutos'} em CSV</a>}
          <details onToggle={event => setShowPriceTable(event.currentTarget.open)}>
            <summary>Observações EOD e adjusted close</summary>{showPriceTable && <div className="market-table" role="region"
            aria-label="Tabela dos fechos diários" tabIndex={0}><table>
            <thead><tr><th scope="col">Data</th><th scope="col">Raw close</th><th scope="col">Adjusted close</th>
              {hasOHLC && <><th scope="col">Abertura</th><th scope="col">Máximo</th><th scope="col">Mínimo</th></>}
              {hasVolume && <th scope="col">Volume em unidades</th>}
              <th scope="col">Moeda</th><th scope="col">Fonte</th></tr></thead>
            <tbody>{rows.map(row => <tr key={row.date}><th scope="row"><time dateTime={row.date}>{row.date}</time></th>
              <td>{row.close}</td><td>{row.adjusted_close}</td>
              {hasOHLC && ['open', 'high', 'low'].map(field => <td key={field}>{hasOpenHighLow(row) ? row[field] : '—'}</td>)}
              {hasVolume && <td>{row.volume ?? '—'}</td>}
              <td>{instrument?.currency ?? '—'}</td><td>{history.source}</td>
            </tr>)}</tbody>
          </table></div>}</details>
          {!!history.coverage?.gaps.length && <details><summary>Lacunas de observação ({history.coverage.gaps.length})</summary>
            <ul>{history.coverage.gaps.map(gap => <li key={gap.after}>{gap.after} a {gap.before} · {gap.days_without_observations} dias sem observações</li>)}</ul>
          </details>}
          {Boolean(history.coverage?.missing_sessions?.length) && <details>
            <summary>Sessões previstas sem fecho ({history.coverage?.missing_sessions?.length})</summary>
            <ul>{history.coverage?.missing_sessions?.map(day => <li key={day}>{day}</li>)}</ul>
          </details>}
        </>}
      </details>
      {(!rows.length || !history) && <div className="chart-placeholder">{historyError ? <ViewState kind="error"
          title={historyError.code === 'no_coverage' ? 'Histórico fora da cobertura' : 'Histórico indisponível'}><p>{historyError.message}</p>
          {historyError.code !== 'no_coverage' && <button type="button" onClick={() => setHistoryAttempt(value => value + 1)}>Tentar novamente</button>}
          {period !== '1M' && <button type="button" onClick={() => choosePeriod('1M')}>Consultar o último mês</button>}
        </ViewState> :
          history ? <ViewState kind="empty" title="Sem preços no intervalo."/> : <ViewState kind="loading" title="A obter histórico…"/>}</div>}
    </section>}
    {instrument && <div className="asset-price-alerts"><PriceAlerts id={id} currency={instrument.currency}/></div>}
  </div>;
}

'use client';

import Link from 'next/link';
import {useEffect, useRef, useState, type KeyboardEvent, type RefObject} from 'react';
import {api} from './api';
import LiveQuote, {QuoteSummary} from './LiveQuote';
import PriceAlerts from './PriceAlerts';
import PriceAlertMonitor from './PriceAlertMonitor';
import ViewState from './ViewState';
import {useInstrumentSearch, type Instrument} from './useInstrumentSearch';
import {useInstrumentQuotes, type QuoteObservation} from './useInstrumentQuotes';
import {usePageQuery} from './usePageQuery';

const commonQueries = ['AMD', 'META', 'SPY', 'VWCE'];
const recentSearchPath = 'portfolios/preferences/recent-searches';
const instrumentTypeLabels = new Map(Object.entries({
  'common stock': 'Ações', 'ordinary shares': 'Ações ordinárias', adr: 'ADRs', etf: 'ETFs',
  fund: 'Fundos', index: 'Índices', cryptocurrency: 'Criptoativos', unknown: 'Sem classificação',
}));

function instrumentType(item: Instrument) {
  return item.instrument_type?.trim().toLowerCase() || 'unknown';
}

function MarketPage({view, children}: {view: 'search' | 'watchlist'; children: React.ReactNode}) {
  return <div className="market-workspace">
    <nav className="market-switch" aria-label="Área de mercados">
      <Link href="/search" aria-current={view === 'search' ? 'page' : undefined}>Mercados</Link>
      <Link href="/watchlist" aria-current={view === 'watchlist' ? 'page' : undefined}>Watchlist</Link>
    </nav>
    <h1>{view === 'search' ? 'Mercados' : 'Watchlist'}</h1>
    {children}
  </div>;
}

function InstrumentList({assets, action, expanded, marketReturn, onOpen, listRef, onKeys, quotes}: {
  assets: Instrument[];
  action?: (item: Instrument) => React.ReactNode;
  expanded?: (item: Instrument) => React.ReactNode;
  marketReturn?: string;
  onOpen?: () => void;
  listRef?: RefObject<HTMLUListElement | null>;
  onKeys?: (event: KeyboardEvent<HTMLUListElement>) => void;
  quotes?: Record<string, QuoteObservation>;
}) {
  return <ul ref={listRef} onKeyDown={onKeys} className="market-list" aria-label="Ativos">
    {assets.map(item => <li key={item.id}>
      <div className="market-row"><Link className="market-asset" onClick={onOpen}
        href={'/instruments/' + encodeURIComponent(item.id) + (marketReturn ?? '')}>
        <span className="market-symbol" aria-hidden="true">{item.id.split('.')[0].slice(0, 4)}</span>
        <span className="market-name"><strong>{item.name}</strong>
          <span>{item.id}{item.isin && ' · ' + item.isin}{item.instrument_type && ' · ' + item.instrument_type}</span>
          {quotes && <QuoteSummary className="muted" observation={quotes[item.id]}/>}</span>
        <span className="market-listing"><span>{item.exchange}</span><strong>{item.currency}</strong></span>
      </Link>
      {action?.(item)}</div>
      {expanded?.(item)}
    </li>)}
  </ul>;
}

export function Search() {
  const {query: parameters, update} = usePageQuery();
  const savedQuery = (parameters.get('q') ?? '').slice(0, 100);
  const [query, setQuery] = useState(savedQuery);
  const [ready, setReady] = useState(false);
  const [recent, setRecent] = useState<string[]>([]);
  const [recentError, setRecentError] = useState(false);
  const [clearing, setClearing] = useState(false);
  const recentRequest = useRef(0);
  const input = useRef<HTMLInputElement>(null);
  const results = useRef<HTMLUListElement>(null);
  useEffect(() => {
    setQuery((new URLSearchParams(window.location.search).get('q') ?? '').slice(0, 100));
  }, [savedQuery]);
  useEffect(() => {
    setReady(true);
    const controller = new AbortController();
    const request = ++recentRequest.current;
    api(recentSearchPath, {signal: controller.signal}).then(data => {
      if (request === recentRequest.current) setRecent(data);
    }).catch(() => {
      if (!controller.signal.aborted && request === recentRequest.current) setRecentError(true);
    });
    return () => controller.abort();
  }, []);
  const currency = parameters.get('marketCurrency') ?? '';
  const exchange = parameters.get('exchange') ?? '';
  const type = parameters.get('marketType') ?? '';
  const {term, current, retry} = useInstrumentSearch(query);
  const all = current?.assets ?? [];
  const visible = all.filter(item => (!currency || item.currency === currency) && (!exchange || item.exchange === exchange) &&
    (!type || instrumentType(item) === type));
  const currencies = [...new Set([...all.map(item => item.currency), ...(currency ? [currency] : [])])].sort();
  const exchanges = [...new Set([...all.map(item => item.exchange), ...(exchange ? [exchange] : [])])].sort();
  const types = [...new Set([...all.map(instrumentType), ...(type ? [type] : [])])].sort();
  const context = new URLSearchParams({marketQuery: query});
  if (exchange) context.set('marketExchange', exchange);
  if (currency) context.set('marketCurrency', currency);
  if (type) context.set('marketType', type);
  function changeQuery(value: string) {
    setQuery(value);
    update({q: value, marketCurrency: undefined, exchange: undefined, marketType: undefined}, true);
  }
  function clearFilters() {
    update({marketCurrency: undefined, exchange: undefined, marketType: undefined});
  }

  async function clearRecent() {
    const request = ++recentRequest.current;
    setClearing(true);
    setRecentError(false);
    try {
      await api(recentSearchPath, {method: 'DELETE'});
      if (request === recentRequest.current) setRecent([]);
    } catch {
      setRecentError(true);
    } finally {
      setClearing(false);
    }
  }

  function remember() {
    if (!term || clearing) return;
    const request = ++recentRequest.current;
    setRecentError(false);
    api(recentSearchPath, {method: 'POST', headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({term}), keepalive: true}).then(data => {
      if (request === recentRequest.current) setRecent(data);
    }).catch(() => {
      if (request === recentRequest.current) setRecentError(true);
    });
  }

  function links() {
    return Array.from(results.current?.querySelectorAll<HTMLAnchorElement>('a.market-asset') ?? []);
  }

  function handleInputKeys(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'Enter') remember();
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    const items = links();
    const target = event.key === 'ArrowDown' ? items[0] : items.at(-1);
    if (target) {
      event.preventDefault();
      target.focus();
    }
  }

  function handleResultKeys(event: KeyboardEvent<HTMLUListElement>) {
    if (event.key === 'Escape') {
      event.preventDefault();
      input.current?.focus();
      return;
    }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    const items = links();
    const index = items.findIndex(link => link === document.activeElement);
    if (index < 0) return;
    event.preventDefault();
    const next = index + (event.key === 'ArrowDown' ? 1 : -1);
    if (next < 0 || next >= items.length) input.current?.focus();
    else items[next].focus();
  }

  return <MarketPage view="search">
    <div className="market-search">
      <label htmlFor="market-query">Pesquisar ativos</label>
      <input ref={input} id="market-query" autoFocus readOnly={!ready} placeholder="Ticker, nome ou ISIN" maxLength={100}
        value={query} onChange={event => changeQuery(event.target.value)}
        onKeyDown={handleInputKeys}/>
      {!term ? <div className="market-quick" aria-label="Pesquisas rápidas">
        {commonQueries.map(value => <button key={value} onClick={() => changeQuery(value)}>{value}</button>)}
      </div> : null}
      {!term && recent.length > 0 && <section aria-label="Pesquisas recentes">
        <div className="market-tools"><h2>Pesquisas recentes</h2>
          <button type="button" disabled={clearing} onClick={clearRecent}>Limpar pesquisas recentes</button></div>
        <div className="market-quick">{recent.map(value => <button type="button" key={value}
          onClick={() => changeQuery(value)}>{value}</button>)}</div>
      </section>}
      {recentError && <p role="status">Pesquisas recentes indisponíveis.</p>}
    </div>
    {term && <section className="market-results" aria-label="Resultados da pesquisa" aria-busy={!current}>
      {!current ? <ViewState kind="loading" title="A pesquisar…"/> : current.error ?
        <ViewState kind="error" title="Pesquisa indisponível"><p>{current.error}</p>
          <button onClick={retry}>Tentar novamente</button>
        </ViewState> : <>
        {current.warning && <ViewState kind="stale" title="Resultados em cache"><p>{current.warning}</p></ViewState>}
        {all.length > 0 && <div className="market-tools">
          <p role="status">{visible.length} {visible.length === 1 ? 'resultado' : 'resultados'}</p>
          <div className="market-filters">
            <label>Bolsa<select value={exchange} onChange={event => update({exchange: event.target.value})}>
              <option value="">Todas</option>{exchanges.map(value => <option key={value}>{value}</option>)}
            </select></label>
            <label>Moeda<select value={currency} onChange={event => update({marketCurrency: event.target.value})}>
              <option value="">Todas</option>{currencies.map(value => <option key={value}>{value}</option>)}
            </select></label>
            <label>Tipo de ativo<select value={type} onChange={event => update({marketType: event.target.value})}>
              <option value="">Todos</option>{types.map(value => <option key={value} value={value}>
                {instrumentTypeLabels.get(value) ?? value}
              </option>)}
            </select></label>
            {(currency || exchange || type) && <button onClick={clearFilters}>Limpar filtros</button>}
          </div>
        </div>}
        {visible.length ? <InstrumentList assets={visible} marketReturn={'?' + context} onOpen={remember}
          listRef={results} onKeys={handleResultKeys}/> : <ViewState kind="empty"
          title={all.length ? 'Nenhum ativo corresponde aos filtros.' : 'Nenhum resultado para esta pesquisa.'}>
          <p>{all.length ? 'Altera os filtros para alargar os resultados.' : 'Experimenta outro ticker, nome ou ISIN.'}</p>
        </ViewState>}
      </>}
    </section>}
  </MarketPage>;
}

const watchlistOrders = {name: 'Nome', id: 'Símbolo', exchange: 'Bolsa', currency: 'Moeda'} as const;

export function Watchlist() {
  const {query, update} = usePageQuery();
  const filter = query.get('filtro') ?? '';
  const requestedOrder = query.get('ordem') ?? '';
  const order = Object.hasOwn(watchlistOrders, requestedOrder) ? requestedOrder as keyof typeof watchlistOrders : 'name';
  const [items, setItems] = useState<Instrument[]>();
  const [quote, setQuote] = useState<Instrument>();
  const [pending, setPending] = useState('');
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    api('watchlist').then(rows => {if (active) setItems(rows);})
      .catch(failure => {if (active) setError(failure.message);});
    return () => {active = false;};
  }, [attempt]);

  async function remove(item: Instrument) {
    if (pending) return;
    setPending(item.id);
    setError('');
    try {
      await api('watchlist/' + encodeURIComponent(item.id), {method: 'DELETE'});
      setItems(rows => rows?.filter(row => row.id !== item.id));
      if (quote?.id === item.id) setQuote(undefined);
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setPending('');
    }
  }

  const term = filter.trim().toLocaleLowerCase('pt-PT');
  const visible = items?.filter(item => (item.name + ' ' + item.id).toLocaleLowerCase('pt-PT').includes(term))
    .sort((left, right) => left[order].localeCompare(right[order], 'pt-PT') || left.id.localeCompare(right.id, 'pt-PT')) ?? [];
  const quotes = useInstrumentQuotes(items?.map(item => item.id) ?? []);
  return <MarketPage view="watchlist">
    <PriceAlertMonitor/>
    <section className="market-results" aria-label="Ativos em acompanhamento">
      <div className="market-tools">
        {Boolean(items?.length) && <>
          <label>Filtrar watchlist<input value={filter} placeholder="Nome ou ticker"
            onChange={event => update({filtro: event.target.value || undefined}, true)}/></label>
          <label>Ordenar watchlist<select value={order} onChange={event => update({
            ordem: event.target.value === 'name' ? undefined : event.target.value,
          })}>
            {Object.entries(watchlistOrders).map(([field, label]) => <option key={field} value={field}>{label}</option>)}
          </select></label>
        </>}
        <Link className="button market-add" href="/search">Pesquisar ativos</Link>
      </div>
      {error && <ViewState kind="error" title="Watchlist indisponível"><p>{error}</p>
        {!items && <button onClick={() => {setError(''); setAttempt(value => value + 1);}}>Tentar novamente</button>}
      </ViewState>}
      {!items ? !error && <ViewState kind="loading" title="A obter watchlist…"/> : visible.length ? <InstrumentList assets={visible} quotes={quotes} action={item =>
        <div className="market-actions">
          <button aria-expanded={quote?.id === item.id} onClick={() => setQuote(quote?.id === item.id ? undefined : item)}>Cotação</button>
          <button disabled={Boolean(pending)} aria-label={'Remover ' + item.name} title="Remover da watchlist" onClick={() => remove(item)}>×</button>
        </div>}
        expanded={item => quote?.id === item.id && <div className="watch-quote"><LiveQuote id={item.id} compact/>
          <PriceAlerts id={item.id} currency={item.currency}/></div>}/>
        : <ViewState kind="empty" title={items.length ? 'Nenhum ativo corresponde ao filtro.' : 'Ainda não adicionaste ativos à watchlist.'}/>}
    </section>
  </MarketPage>;
}

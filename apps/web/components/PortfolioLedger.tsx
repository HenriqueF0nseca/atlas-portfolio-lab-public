'use client';

import Link from 'next/link';
import {useEffect, useState} from 'react';
import {api} from './api';
import {portfolioLink} from './portfolioLinks';
import {tradeGross} from './cashMovementTotals';
import {chartAmount, chartDate, formatQuantity} from './chartPresentation';
import {useInstrumentNames} from './useInstrumentNames';
import {usePageQuery} from './usePageQuery';
import TradeCorrection, {type TradeEditable} from './TradeCorrection';
import TradeOrderReview from './TradeOrderReview';

type Trade = TradeEditable & {instrument_id: string; side: 'BUY' | 'SELL'; currency: string; is_demo: boolean};
type Dividend = {id: string; kind: 'DIVIDEND'; date: string; instrument_id: string; currency: string; amount: string;
  withheld_tax: string | null};
const cashTypes = {DEPOSIT: 'Depósito', WITHDRAWAL: 'Levantamento', TRANSFER: 'Transferência', CONVERSION: 'Conversão cambial',
  CONVERSION_REVERSAL: 'Anulação de conversão', SPLIT_SETTLEMENT: 'Liquidação de fração'};
type Cash = {id: string; kind: 'CASH'; date: string; instrument_id?: string | null; currency: string; amount: string;
  type: keyof typeof cashTypes; direction: 'in' | 'out' | 'internal'; counter_currency?: string | null;
  counter_amount?: string | null; fee?: string | null};
type Activity = Trade | Dividend | Cash;
type ActivityPage = {data: Activity[]; next_cursor: string | null};

function isTrade(row: Activity): row is Trade {
  return !('kind' in row);
}

function ActivityMark({symbol}: {symbol?: string | null}) {
  return <span className="trade-mark" aria-hidden="true">{symbol ? symbol.split('.')[0].slice(0, 3) : '±'}</span>;
}

function CashOrDividend({row, names, account, currency, formatMoney}: {
  row: Cash | Dividend; names: Record<string, string | undefined>; account: string; currency?: string;
  formatMoney: (amount: string | number, unit: string) => string;
}) {
  const isCash = row.kind === 'CASH';
  const symbol = row.instrument_id;
  const destination = portfolioLink(isCash ? '/movements' : '/dividends', account, currency);
  const title = isCash ? cashTypes[row.type] : 'Dividendo recebido';
  const reverse = isCash && row.type === 'CONVERSION_REVERSAL';
  const amount = formatMoney(row.amount, row.currency);
  const counter = isCash && row.counter_currency && row.counter_amount ? formatMoney(row.counter_amount, row.counter_currency) : undefined;
  return <li>
    <div className="trade-line trade-activity">
      <ActivityMark symbol={symbol}/>
      <div className="trade-asset">
        {symbol ? <Link href={portfolioLink('/instruments/' + encodeURIComponent(symbol), account, currency)}>
          {names[symbol] ?? symbol}</Link> : <Link href={destination}>{title}</Link>}
        {symbol && <p>{title}</p>}
        {isCash && <p>{{in: 'Entrada de caixa', out: 'Saída de caixa', internal: 'Movimento interno'}[row.direction]}</p>}
        {!isCash && <p>Retenção {row.withheld_tax === null ? 'indisponível' : formatMoney(row.withheld_tax, row.currency)}</p>}
        {isCash && row.fee && Number(row.fee) > 0 &&
          <p>{reverse ? 'Comissão devolvida' : 'Comissão'} {formatMoney(row.fee, row.currency)}</p>}
      </div>
      <div className="trade-gross">
        {counter ? <strong>{reverse ? counter : amount} → {reverse ? amount : counter}</strong> : <strong>{amount}</strong>}
      </div>
    </div>
  </li>;
}

const pageSize = 20;

export default function PortfolioLedger({hidden, refresh, account = 'aggregated', currency, full = false, onLedgerChange}: {
  hidden: boolean; refresh: number; account?: string; currency?: string; full?: boolean; onLedgerChange?: () => void;
}) {
  const [localQuery, setLocalQuery] = useState('');
  const [localSide, setLocalSide] = useState('');
  const {query: params, update} = usePageQuery();
  const query = full ? params.get('q') ?? '' : localQuery;
  const rawSide = full ? params.get('side') : localSide;
  const side = rawSide === 'BUY' || rawSide === 'SELL' ? rawSide : '';
  const activity = full && (rawSide === 'DIVIDEND' || rawSide === 'CASH') ? rawSide : 'all';
  const readDate = (key: string) => {
    const value = params.get(key) ?? '';
    return full && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : '';
  };
  const from = readDate('from');
  const to = readDate('to');
  const term = query.trim();
  const [settledTerm, setSettledTerm] = useState(term);
  useEffect(() => {
    const timer = window.setTimeout(() => setSettledTerm(term), 250);
    return () => window.clearTimeout(timer);
  }, [term]);

  const invalidRange = Boolean(from && to && from > to);
  const filters = new URLSearchParams({limit: String(full ? pageSize : 10)});
  if (side) filters.set('side', side);
  else if (full) filters.set('activity', activity);
  if (from) filters.set('start', from);
  if (to) filters.set('end', to);
  if (term) filters.set('q', term);
  const [revision, setRevision] = useState(0);
  const [notice, setNotice] = useState<{account: string; message: string}>();
  const [retry, setRetry] = useState(0);
  const context = JSON.stringify([account, filters.toString(), refresh, revision]);
  const [navigation, setNavigation] = useState<{context: string; cursors: string[]}>();
  const cursors = navigation?.context === context ? navigation.cursors : [];
  const cursor = cursors.at(-1);
  if (cursor) filters.set('cursor', cursor);
  const path = 'portfolios/' + encodeURIComponent(account) + '/transactions/page?' + filters;
  const requestKey = JSON.stringify([context, cursor, retry]);
  const canRequest = !invalidRange && settledTerm === term;
  const page = cursors.length + 1;
  const [result, setResult] = useState<{context: string; requestKey: string; page: number; value: ActivityPage}>();
  const [failure, setFailure] = useState<{requestKey: string; message: string}>();
  useEffect(() => {
    if (!canRequest) return;
    const controller = new AbortController();
    api(path, {signal: controller.signal}).then(value => {
      if (!controller.signal.aborted) {
        setFailure(undefined);
        setResult({context, requestKey, value, page});
      }
    }).catch(error => {
      if (!controller.signal.aborted) setFailure({requestKey, message: error.message});
    });
    return () => controller.abort();
  }, [canRequest, context, page, path, requestKey]);

  const current = result?.context === context ? result : undefined;
  const error = failure?.requestKey === requestKey ? failure.message : undefined;
  const pending = !error && result?.requestKey !== requestKey;
  const visible = current?.value.data ?? [];
  const names = useInstrumentNames(full ? visible.flatMap(row => row.instrument_id ? [row.instrument_id] : []) : []);
  const groups = new Map<string, Map<string, Activity[]>>();
  if (full) for (const row of visible) {
    const month = row.date.slice(0, 7);
    const days = groups.get(month) ?? new Map<string, Activity[]>();
    const trades = days.get(row.date);
    if (trades) trades.push(row);
    else days.set(row.date, [row]);
    groups.set(month, days);
  }
  const monthLabel = new Intl.DateTimeFormat('pt-PT', {month: 'long', year: 'numeric', timeZone: 'UTC'});
  const dayLabel = new Intl.DateTimeFormat('pt-PT', {weekday: 'short', timeZone: 'UTC'});
  const fullDate = new Intl.DateTimeFormat('pt-PT', {dateStyle: 'long', timeZone: 'UTC'});
  function formatMoney(amount: string | number, currency: string) {
    return hidden ? '••••' : chartAmount(amount, currency, {maximumFractionDigits: 8});
  }
  function clear() {
    update({q: undefined, side: undefined, from: undefined, to: undefined});
    setNavigation(undefined);
  }
  const reload = () => {if (onLedgerChange) onLedgerChange(); else setRevision(value => value + 1);};
  const tryAgain = () => setRetry(value => value + 1);
  const advancedFilters = Number(Boolean(side || activity !== 'all')) + Number(Boolean(from)) + Number(Boolean(to));
  const transactionType = <select aria-label="Tipo de transação" value={side || (activity === 'all' ? '' : activity)} onChange={event => {
    const value = event.target.value;
    if (full) update({side: value});
    else setLocalSide(value);
    setNavigation(undefined);
  }}>
    <option value="">Todos</option><option value="BUY">Compras</option><option value="SELL">Vendas</option>
    {full && <><option value="DIVIDEND">Dividendos</option><option value="CASH">Caixa</option></>}
  </select>;
  return <section className={'panel portfolio-ledger' + (full ? ' ledger-full' : '')} aria-label={full ? 'Histórico de transações' : undefined} id="transacoes">
    {!full && <div className="portfolio-section-heading">
      <h2>Transações</h2>
      <Link className="portfolio-action" href={portfolioLink('/transactions', account, currency) + '#registar'}>＋ Adicionar transação</Link>
    </div>}
    <div className="portfolio-ledger-filters">
      <input aria-label="Pesquisar transações por ativo" placeholder="Pesquisar por ativo" maxLength={80}
        value={query} onChange={event => {const value = event.target.value; if (full) update({q: value}, true); else setLocalQuery(value); setNavigation(undefined);}}/>
      {full ? <details className="ledger-filter-options" open={advancedFilters > 0 || undefined}>
        <summary>Filtros{advancedFilters > 0 && ' (' + advancedFilters + ')'}</summary>
        <div className="ledger-filter-fields">
          <label>Tipo de transação{transactionType}</label>
          <label>Data inicial<input type="date" value={from} onChange={event => {update({from: event.target.value}); setNavigation(undefined);}}/></label>
          <label>Data final<input type="date" value={to} onChange={event => {update({to: event.target.value}); setNavigation(undefined);}}/></label>
          {(query || advancedFilters > 0) && <button onClick={clear}>Limpar filtros</button>}
        </div>
      </details> : transactionType}
    </div>
    {notice?.account === account && <p role="status">{notice.message}</p>}
    {full && account !== 'aggregated' && <TradeOrderReview account={account} refresh={refresh + revision} onSaved={reload}/>}
    {invalidRange ? <p role="alert">A data final deve ser igual ou posterior à inicial.</p> :
      !current && error ? <><p role="alert">{error}</p><button onClick={tryAgain}>Tentar novamente</button></> :
      !current && pending ? <p role="status">A obter transações…</p> : <>
      {visible.length ? (full ? <div className="trade-months">
        {[...groups].map(([month, days]) => <section key={month}>
          <h2>{monthLabel.format(new Date(month + '-01T00:00:00Z'))}</h2>
          {[...days].map(([date, items]) => <div className="trade-day" key={date}>
            <h3><time dateTime={date}>
              <span className="sr-only">{fullDate.format(Date.parse(date))}</span>
              <span className="trade-day-number" aria-hidden="true">{date.slice(8)}</span>
              <span aria-hidden="true">{dayLabel.format(Date.parse(date))}</span>
            </time></h3>
            <ul>{items.map(row => !isTrade(row) ? <CashOrDividend key={row.kind + ':' + row.id}
              row={row} names={names} account={account} currency={currency} formatMoney={formatMoney}/> : <li key={'trade:' + row.id}>
              <div className="trade-line">
                <ActivityMark symbol={row.instrument_id}/>
                <div className="trade-asset">
                  <Link href={'/instruments/' + encodeURIComponent(row.instrument_id) + '?' + new URLSearchParams({account, ...(currency ? {currency} : {})})}>
                    {names[row.instrument_id] ?? row.instrument_id}
                  </Link>
                  {names[row.instrument_id] && names[row.instrument_id] !== row.instrument_id &&
                    <small className="trade-ticker">{row.instrument_id}</small>}
                  <p><span className={'trade-side trade-' + row.side.toLowerCase()}>{row.side === 'BUY' ? 'Compra' : 'Venda'}</span>
                    {' · '}{hidden ? '••••' : formatQuantity(row.quantity)}{' un.'}
                    {row.is_demo && <> · <span>Fictícia</span></>}</p>
                </div>
                <div className="trade-gross"><span className="sr-only">Total bruto</span><strong>{formatMoney(tradeGross(row.quantity, row.price), row.currency)}</strong></div>
              </div>
              <details className="trade-extra">
                <summary aria-label={'Detalhes de ' + row.instrument_id + ' em ' + chartDate(Date.parse(row.date))}><span aria-hidden="true">⌄</span></summary>
                <dl><div><dt>Preço unitário</dt><dd>{formatMoney(row.price, row.currency)}</dd></div>
                  <div><dt>Comissões</dt><dd>{formatMoney(row.fees, row.fee_currency ?? row.currency)}</dd></div>
                  {row.fee_fx_date && <div><dt>Câmbio da comissão</dt><dd>EUR/USD · {row.fee_fx_date}</dd></div>}
                  <div><dt>Ordem confirmada</dt><dd>{row.day_order ?? '—'}</dd></div>
                  {!row.executed_at && <div><dt>Hora de execução</dt><dd>Sem hora</dd></div>}
                  {row.executed_at && <div><dt>Execução</dt><dd>{chartDate(Date.parse(row.executed_at), true, true)}</dd></div>}</dl>
                {!hidden && account !== 'aggregated' && !row.is_demo && <TradeCorrection trade={row} account={account}
                  onRefresh={reload} onUpdated={action => {
                    setNotice({account, message: action === 'corrected' ? 'Correção guardada.' : 'Operação anulada.'});
                    reload();
                  }}/>}
              </details>
            </li>)}</ul>
          </div>)}
        </section>)}
      </div> : <div className="market-table" role="region" aria-label="Tabela de transações" tabIndex={0}><table>
        <thead><tr><th scope="col">Título</th><th scope="col">Data</th><th scope="col">Operação</th><th scope="col">Quantidade</th><th scope="col">Preço unitário</th>
        </tr></thead>
        <tbody>{visible.filter(isTrade).map(row => <tr key={row.id}>
          <th scope="row"><Link href={'/instruments/' + encodeURIComponent(row.instrument_id)}>{row.instrument_id}</Link></th>
          <td>{row.date}</td>
          <td>{row.side === 'BUY' ? 'Compra' : 'Venda'}{row.is_demo && ' · Fictícia'}</td>
          <td>{hidden ? '••••' : formatQuantity(row.quantity)}</td>
          <td>{formatMoney(row.price, row.currency)}</td>
        </tr>)}</tbody>
      </table></div>) : <p className="muted">Sem transações para estes filtros.</p>}
      {full && current && (current.page > 1 || current.value.next_cursor || error || pending) &&
      <div className="ledger-pagination" role="group" aria-label="Paginação de transações">
        <p role="status">{pending ? 'A obter página…' : 'Página ' + current.page}</p>
        <button disabled={pending || Boolean(error) || current.page <= 1}
          onClick={() => setNavigation({context, cursors: cursors.slice(0, -1)})}>Anterior</button>
        <button disabled={pending || Boolean(error) || !current.value.next_cursor} onClick={() => {
          const nextCursor = current.value.next_cursor;
          if (nextCursor) setNavigation({context, cursors: [...cursors, nextCursor]});
        }}>Seguinte</button>
        {error && <><p role="alert">{error}</p><button onClick={tryAgain}>Tentar novamente</button></>}
      </div>}
      </>}
    {!full && <Link href={'/transactions?' + new URLSearchParams({account, ...(currency ? {currency} : {})})}>Ver transações</Link>}
  </section>;
}

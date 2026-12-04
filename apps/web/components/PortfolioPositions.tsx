'use client';

import Link from 'next/link';
import {useState} from 'react';
import {portfolioLink} from './portfolioLinks';
import {useInstrumentNames} from './useInstrumentNames';
import {chartAmount, chartDate, formatQuantity} from './chartPresentation';
import {fxPairLabel} from './displayCurrency';
import {sumDecimalAmounts} from './cashMovementTotals';
import OpenPurchaseLots from './OpenPurchaseLots';
import {usePositionQuotes} from './usePositionQuotes';
import type {AccountOption} from './AccountSelect';

export type Position = {quantity: string; cost: string; currency: string; average_cost?: string | null};
export type PositionValuation = {price: string; price_date: string; price_forward_filled: boolean;
  local_value: string; local_currency: string; value: string; currency: string;
  market_cutoff?: {scheduled_at: string; calendar: string; timezone: string; shortened: boolean} | null;
  fx: {pair: string; date: string; rate: string; forward_filled: boolean} | null};
const columns = [['title', 'Ativo'], ['quantity', 'Quantidade'], ['average', 'Custo médio'], ['cost', 'Custo total'],
  ['value', 'Valor'], ['profit', 'Ganho não realizado']] as const;
type SortKey = (typeof columns)[number][0];
const dateFormat = new Intl.DateTimeFormat('pt-PT', {dateStyle: 'medium', timeZone: 'UTC'});
const marketHours = new Intl.DateTimeFormat('pt-PT', {hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Lisbon'});
const returnPercent = new Intl.NumberFormat('pt-PT', {style: 'percent', maximumFractionDigits: 2, signDisplay: 'exceptZero'});

export function MarketValuationCutoff({cutoff}: {cutoff: NonNullable<PositionValuation['market_cutoff']>}) {
  return <><time dateTime={cutoff.scheduled_at}>{marketHours.format(Date.parse(cutoff.scheduled_at))}</time>{' '}
    em Lisboa · {cutoff.calendar}{cutoff.shortened && ' · Sessão reduzida'}</>;
}

function amount(value: string | number | undefined, currency: string, hidden: boolean, signed = false) {
  if (hidden) return '••••';
  if (value === undefined) return '—';
  return chartAmount(value, currency, {signDisplay: signed ? 'exceptZero' : 'auto'});
}

function PositionAssetLink({id, name, account, currency}: {id: string; name?: string; account: string; currency: string}) {
  return <Link className="portfolio-instrument"
    href={'/instruments/' + encodeURIComponent(id) + '?' + new URLSearchParams({account, currency})}>
    <span className="portfolio-initial" aria-hidden="true">{id[0]}</span>
    <span className="portfolio-instrument-label"><strong>{name ?? id}</strong>
      {name && name !== id && <small>{id}</small>}
    </span>
  </Link>;
}

export function PortfolioClosedPositions({positions, account, currency, error}: {
  positions?: Record<string, Position>; account: string; currency: string; error: string;
}) {
  const closed = Object.keys(positions ?? {}).filter(id => Number(positions?.[id].quantity) === 0);
  const names = useInstrumentNames(closed);
  const sales = portfolioLink('/transactions', account, currency);
  const filters = (sales.includes('?') ? '&' : '?') + 'side=SELL&vendas=1#vendas';
  return <section className="panel portfolio-sales" id="vendas">
    <h2>Vendas</h2>
    <Link href={sales + filters}>Ver ganhos realizados</Link>
    {error ? <p role="alert">{error}</p> : !positions ? <p role="status">A obter posições fechadas…</p> : !closed.length ?
      <p>Sem posições fechadas.</p> : <details className="portfolio-closed">
        <summary>Posições fechadas <span>{closed.length}</span></summary>
        <ul>{closed.map(id => <li key={id}>
          <PositionAssetLink id={id} name={names[id]} account={account} currency={currency}/>
          <Link href={sales + (sales.includes('?') ? '&' : '?') + new URLSearchParams({q: id, side: 'SELL', vendas: '1'}) + '#vendas'}
            aria-label={'Ver vendas de ' + id}>Ver vendas</Link>
        </li>)}</ul>
      </details>}
  </section>;
}

export default function PortfolioPositions({positions, values, valuations, account, accounts, currency, hidden, error, refresh}: {
  positions?: Record<string, Position>; values?: Record<string, string>;
  valuations?: Record<string, PositionValuation>;
  account: string; accounts: AccountOption[]; currency: string; hidden: boolean; error: string; refresh: number;
}) {
  const [sort, setSort] = useState<{key: SortKey; ascending: boolean}>({key: 'value', ascending: false});
  const opened = Object.entries(positions ?? {}).filter(([, row]) => Number(row.quantity) !== 0);
  const names = useInstrumentNames(opened.map(([id]) => id));
  const quotes = usePositionQuotes(hidden || error ? [] : opened.map(([id]) => id));
  const rows = opened.map(([id, position]) => {
    const value = values?.[id];
    const cost = Number(position.cost);
    const profit = value !== undefined && position.currency === currency
      ? Number(sumDecimalAmounts(value, '-' + position.cost)) : undefined;
    return {id, position, value, valuation: valuations?.[id], name: names[id], profit,
      change: profit !== undefined && cost > 0 ? profit / cost : undefined};
  });
  const open = rows.sort((left, right) => {
    const nullable = sort.key === 'value' || sort.key === 'profit' ? sort.key : undefined;
    if (nullable && (left[nullable] === undefined || right[nullable] === undefined)) {
      return Number(left[nullable] === undefined) - Number(right[nullable] === undefined);
    }
    const comparison = {
      title: (left.name ?? left.id).localeCompare(right.name ?? right.id, 'pt-PT'),
      quantity: Number(left.position.quantity) - Number(right.position.quantity),
      average: left.position.currency.localeCompare(right.position.currency) ||
        Number(left.position.average_cost ?? 0) - Number(right.position.average_cost ?? 0),
      cost: left.position.currency.localeCompare(right.position.currency) || Number(left.position.cost) - Number(right.position.cost),
      value: Number(left.value ?? 0) - Number(right.value ?? 0),
      profit: (left.profit ?? 0) - (right.profit ?? 0),
    }[sort.key];
    return sort.ascending ? comparison : -comparison;
  });

  return <section className="panel portfolio-positions" id="posicoes">
    <div className="portfolio-section-heading">
      <h2>Posições</h2>
      <Link className="portfolio-action" href={portfolioLink('/transactions', account, currency) + '#registar'}>＋ Adicionar transação</Link>
    </div>
    {error ? <p role="alert">{error}</p> : !positions ? <p role="status">A obter posições…</p> : <>
      <h3>Posições abertas <span>{open.length}</span></h3>
      {!hidden && open.length > 0 && <p className="muted">Os valores e ganhos usam a avaliação de fecho. A última cotação tem a hora do fornecedor e pode ter atraso.</p>}
      {open.length ? <table className="position-table">
        <colgroup><col className="position-asset-column"/><col/><col/><col/><col/><col/></colgroup>
        <thead><tr>{columns.map(([key, label]) =>
          <th key={key} scope="col" className={'position-' + key}
            aria-sort={sort.key === key ? (sort.ascending ? 'ascending' : 'descending') : undefined}>
            <button onClick={() => setSort({key, ascending: sort.key !== key || !sort.ascending})}>
              {label} {sort.key === key && (sort.ascending ? '↑' : '↓')}
            </button>
          </th>)}</tr></thead>
        <tbody>{open.map(row => <tr key={row.id}>
          <th scope="row" className="position-title">
            <PositionAssetLink id={row.id} name={row.name} account={account} currency={currency}/>
            <details className="position-mobile-details">
              <summary aria-label={'Detalhes de ' + row.id}>Detalhes</summary>
              <dl><div><dt>Quantidade</dt><dd>{hidden ? '••••' : formatQuantity(row.position.quantity)}</dd></div>
                <div><dt>Custo médio</dt><dd>{amount(row.position.average_cost ?? undefined, row.position.currency, hidden)}</dd></div>
                <div><dt>Custo total</dt><dd>{amount(row.position.cost, row.position.currency, hidden)}</dd></div></dl>
            </details>
            {row.valuation && <details className="position-valuation-details">
              <summary aria-label={'Avaliação de ' + row.id}>Avaliação</summary>
              <PositionValuationDetail valuation={row.valuation} hidden={hidden}/>
            </details>}
          </th>
          <td className="position-quantity">{hidden ? '••••' : formatQuantity(row.position.quantity)}</td>
          <td className="position-average">{amount(row.position.average_cost ?? undefined, row.position.currency, hidden)}</td>
          <td className="position-cost">{amount(row.position.cost, row.position.currency, hidden)}</td>
          <td className="position-value">
            {amount(row.value, currency, hidden)}
            {row.valuation && <small className="position-secondary">
              {amount(row.valuation.price, row.valuation.local_currency, hidden)} por unidade · Fecho
            </small>}
            {!hidden && <PositionQuote observation={quotes[row.id]}/>}
          </td>
          <td className={'position-profit ' + (hidden || !row.profit ? '' : row.profit < 0 ? 'portfolio-loss' : 'portfolio-gain')}>
            {amount(row.profit, currency, hidden, true)}
            {row.change !== undefined && <small className="position-secondary">
              {hidden ? '••••' : returnPercent.format(row.change)}
            </small>}
          </td>
        </tr>)}</tbody>
      </table> : <p>Sem posições abertas.</p>}
      {open.length > 0 && <OpenPurchaseLots account={account} accounts={accounts} hidden={hidden} refresh={refresh}/>}
    </>}
  </section>;
}

function PositionQuote({observation}: {observation?: ReturnType<typeof usePositionQuotes>[string]}) {
  const quote = observation?.quote;
  const last = quote?.data[0];
  if (!quote || !last) return <small className="position-secondary">
    {observation?.failed ? 'Cotação indisponível' : 'A obter cotação…'}
  </small>;
  return <small className="position-secondary">
    Última cotação · {chartAmount(last.price, quote.currency)} por unidade<br/>
    <time dateTime={last.as_of}>{chartDate(Date.parse(last.as_of), true, true)}</time> · {quote.source}
    {(observation.failed || quote.stale) && ' · Sem atualização'}
  </small>;
}

function PositionValuationDetail({valuation, hidden}: {valuation: PositionValuation; hidden: boolean}) {
  const {fx} = valuation;
  return <dl>
    <div><dt>Cotação de fecho</dt><dd>{amount(valuation.price, valuation.local_currency, hidden)}</dd></div>
    <div><dt>Data da cotação</dt><dd><time dateTime={valuation.price_date}>{dateFormat.format(Date.parse(valuation.price_date))}</time>
      {valuation.price_forward_filled && ' · Última disponível'}</dd></div>
    {valuation.market_cutoff && <div><dt>Horário de referência do mercado</dt>
      <dd><MarketValuationCutoff cutoff={valuation.market_cutoff}/></dd></div>}
    <div><dt>Valor em {valuation.local_currency}</dt>
      <dd>{amount(valuation.local_value, valuation.local_currency, hidden)}</dd></div>
    {fx && <>
      <div><dt>Valor convertido em {valuation.currency}</dt><dd>{amount(valuation.value, valuation.currency, hidden)}</dd></div>
      <div><dt>Taxa {fxPairLabel(fx.pair)}</dt><dd>{hidden ? '••••' : formatQuantity(fx.rate) + ' ' +
        fxPairLabel(fx.pair).split('/').reverse().join(' por ')}
        {' · '}<time dateTime={fx.date}>{dateFormat.format(Date.parse(fx.date))}</time>
        {fx.forward_filled && ' · Última disponível'}</dd></div>
    </>}
  </dl>;
}

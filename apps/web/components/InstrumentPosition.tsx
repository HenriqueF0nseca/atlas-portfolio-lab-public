'use client';

import Link from 'next/link';
import {useEffect, useState} from 'react';
import {api} from './api';
import {chartAmount, formatQuantity} from './chartPresentation';
import {fxPairLabel} from './displayCurrency';
import {dividendDate, dividendMoney} from './DividendPresentation';
import {portfolioLink} from './portfolioLinks';
import ViewState from './ViewState';
import type {PositionValuation} from './PortfolioPositions';

type PositionReport = {
  active_listing: string; exchange: string; listing_currency: string; instrument_type?: string;
  as_of: string; position: {quantity: string; cost: string; currency: string} | null;
  valuation: PositionValuation | null; valuation_source: string | null; valuation_stale: boolean;
  converted: {value: string; currency: string; fx: NonNullable<PositionValuation['fx']>} | null;
  fx_issue: string | null; unrealized: string | null; realized: Record<string, string>; dividends: Record<string, string>;
  transactions: {id: string; date: string; instrument: string; side: 'BUY' | 'SELL'; quantity: string; price: string; currency: string}[];
};

const amount = (value: string, unit: string) => dividendMoney(value, unit, false);
const percent = new Intl.NumberFormat('pt-PT', {style: 'percent', signDisplay: 'exceptZero', maximumFractionDigits: 2});

function totals(values: Record<string, string>) {
  const entries = Object.entries(values).sort(([left], [right]) => left.localeCompare(right));
  return entries.length ? entries.map(([unit, value]) => amount(value, unit)).join(' · ') : '—';
}

export default function InstrumentPosition({id, account, currency}: {id: string; account: string; currency?: string}) {
  const [report, setReport] = useState<PositionReport>();
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const path = `portfolios/${encodeURIComponent(account)}/instruments/${encodeURIComponent(id)}/position`;
  const query = new URLSearchParams({currency: currency ?? 'USD'});
  const url = `${path}?${query}`;
  useEffect(() => {
    const controller = new AbortController();
    api(url, {signal: controller.signal}).then(data => {if (!controller.signal.aborted) setReport(data);})
      .catch(failure => {if (!controller.signal.aborted) setError(failure.message);});
    return () => controller.abort();
  }, [url, attempt]);

  const position = report?.position;
  const valuation = report?.valuation;
  const converted = report?.converted;
  const quantity = Number(position?.quantity);
  const hasOpenPosition = Boolean(quantity);
  const gain = report?.unrealized;
  const gainDirection = gain == null ? 0 : Math.sign(Number(gain));
  const cost = Number(position?.cost);
  const transactions = portfolioLink('/transactions', account, currency);
  return <section className="panel instrument-position" aria-labelledby="instrument-position-title">
    <h2 id="instrument-position-title">Posição na carteira</h2>
    {error ? <ViewState kind="error" title="Posição indisponível"><p>{error}</p>
      <button type="button" onClick={() => {setError(''); setAttempt(value => value + 1);}}>Tentar novamente</button></ViewState> :
      !report ? <ViewState kind="loading" title="A obter a posição…"/> : <>
        {position && hasOpenPosition ? <>
          <dl className="instrument-position-summary">
            <div><dt>Custo de compra</dt><dd>{amount(position.cost, position.currency)}</dd>
              <dd className="muted">{formatQuantity(position.quantity)} {quantity === 1 ? 'unidade' : 'unidades'} em carteira</dd></div>
            <div><dt>Valor de mercado</dt><dd>{valuation ? amount(valuation.local_value, valuation.local_currency) : '—'}</dd>
              <dd className="muted">{valuation ? 'Avaliação de fecho' : 'Fecho indisponível'}</dd></div>
            <div><dt>Valorização desde a compra</dt>
              <dd className={gainDirection > 0 ? 'portfolio-gain' : gainDirection < 0 ? 'portfolio-loss' : undefined}>
                {gain == null ? '—' : <>{chartAmount(gain, position.currency, {signDisplay: 'exceptZero', maximumFractionDigits: 4})}
                  {cost > 0 && <small>{percent.format(Number(gain) / cost)}</small>}</>}
              </dd>
            </div>
          </dl>
          {valuation && (report.valuation_stale || valuation.price_forward_filled) && <p className="muted">
            {report.valuation_stale ? 'Cotação em cache desatualizada' : 'Último fecho disponível'} · {dividendDate(valuation.price_date)}
          </p>}
        </> : <>
          <p>{position ? 'Posição fechada.' : 'Sem posição registada neste ativo.'}</p>
          {Object.keys(report.realized).length > 0 && <p>Ganho realizado · {totals(report.realized)}</p>}
          {Object.keys(report.dividends).length > 0 && <p>Dividendos líquidos registados · {totals(report.dividends)}</p>}
        </>}
        <details className="asset-technical instrument-position-details">
          <summary>Detalhes da posição e da avaliação</summary>
          <p className="muted">{report.active_listing} · {report.exchange} · {report.listing_currency}
            {report.instrument_type && ' · ' + report.instrument_type} · {dividendDate(report.as_of)}</p>
          {hasOpenPosition && <dl className="instrument-facts">
            {valuation && <div><dt>Fecho usado na avaliação</dt><dd>{dividendDate(valuation.price_date)}
              {report.valuation_source && <><br/><small>{report.valuation_source}</small></>}</dd></div>}
            {converted && <div><dt>Valor em {converted.currency}</dt><dd>{amount(converted.value, converted.currency)}
              <br/><small>{fxPairLabel(converted.fx.pair)} · {formatQuantity(converted.fx.rate)} · {dividendDate(converted.fx.date)}
                {converted.fx.forward_filled && ' · Última taxa disponível'}</small></dd></div>}
            <div><dt>Ganho realizado</dt><dd>{totals(report.realized)}<br/><small>Custo médio ponderado</small></dd></div>
            <div><dt>Dividendos líquidos registados</dt><dd>{totals(report.dividends)}</dd></div>
          </dl>}
          {report.fx_issue && <p role="status">{report.fx_issue}</p>}
        </details>
        <h3>Últimas transações</h3>
        {report.transactions.length ? <div className="market-table" role="region" aria-label="Transações do ativo" tabIndex={0}>
          <table><thead><tr><th scope="col">Data</th><th scope="col">Operação</th><th scope="col">Quantidade</th><th scope="col">Preço unitário</th></tr></thead>
            <tbody>{report.transactions.map(row => <tr key={row.id}><th scope="row">{dividendDate(row.date)}</th>
              <td>{row.side === 'BUY' ? 'Compra' : 'Venda'} · {row.instrument}</td><td>{formatQuantity(row.quantity)}</td>
              <td>{amount(row.price, row.currency)}</td></tr>)}</tbody>
          </table></div> : <p>Sem transações registadas.</p>}
        <Link href={transactions + (transactions.includes('?') ? '&' : '?') + new URLSearchParams({q: id})}>Ver transações do ativo</Link>
      </>}
  </section>;
}

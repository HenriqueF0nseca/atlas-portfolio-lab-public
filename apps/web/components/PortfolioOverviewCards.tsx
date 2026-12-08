'use client';

import Link from 'next/link';
import {Fragment, useEffect, useState} from 'react';
import {allocationGroups} from './allocation';
import {api} from './api';
import {chartAmount, chartDate} from './chartPresentation';
import {tradeGross} from './cashMovementTotals';
import {portfolioLink} from './portfolioLinks';
import type {DashboardCard} from './DashboardCardSettings';
import type {Position} from './PortfolioPositions';

const percent = new Intl.NumberFormat('pt-PT', {style: 'percent', maximumFractionDigits: 2});
type Payments = {totals?: Record<string, string>};
type RecentTrade = {id: string; date: string; instrument_id: string; side: 'BUY' | 'SELL';
  quantity: string; price: string; currency: string};

export default function PortfolioOverviewCards({account, currency, hidden, positions, positionsError,
  values, performance, loading, failed, refresh, cards, links}: {
  account: string; currency: string; hidden: boolean; values?: Record<string, string>;
  positions?: Record<string, Position>; positionsError: string;
  performance?: string | null; loading: boolean; failed: boolean; refresh: number; cards: DashboardCard[];
  links: Record<'positions' | 'sales' | 'transactions', string>;
}) {
  const year = new Date().getFullYear();
  const showDividends = cards.includes('dividends');
  const showTransactions = cards.includes('transactions');
  const [payments, setPayments] = useState<{refresh: number; data?: Payments; failed?: boolean}>();
  const [trades, setTrades] = useState<{refresh: number; data?: RecentTrade[]}>();
  useEffect(() => {
    if (!showDividends) return;
    let active = true;
    api('portfolios/' + encodeURIComponent(account) + '/dividend-payments?start=' + year + '-01-01')
      .then(data => {if (active) setPayments({refresh, data});})
      .catch(() => {if (active) setPayments({refresh, failed: true});});
    return () => {active = false;};
  }, [account, year, refresh, showDividends]);

  useEffect(() => {
    if (!showTransactions) return;
    const request = new AbortController();
    api('portfolios/' + encodeURIComponent(account) + '/transactions/page?limit=3', {signal: request.signal})
      .then(result => {if (!request.signal.aborted) setTrades({refresh, data: result.data});})
      .catch(() => {if (!request.signal.aborted) setTrades({refresh});});
    return () => request.abort();
  }, [account, refresh, showTransactions]);

  const recent = trades?.refresh === refresh ? trades : undefined;
  const dividends = payments?.refresh === refresh ? payments : undefined;
  const totals = Object.entries(dividends?.data?.totals ?? {}).sort(([left], [right]) => left.localeCompare(right));
  const allocations = allocationGroups('positions', values);
  const total = allocations.reduce((sum, row) => sum + row.amount, 0);
  const missing = loading ? 'A obter avaliação…' : failed ? 'Avaliação indisponível.' : undefined;
  const listings = Object.entries(positions ?? {});
  const opened = listings.filter(([, row]) => Number(row.quantity) !== 0)
    .sort(([left], [right]) => Number(values?.[right] ?? 0) - Number(values?.[left] ?? 0));
  const closed = listings.filter(([, row]) => Number(row.quantity) === 0);

  function positionSummary(rows: typeof listings, kind: 'positions' | 'sales') {
    const open = kind === 'positions';
    const state = open ? 'aberta' : 'fechada';
    if (positionsError) return <p>Posições {state}s indisponíveis.</p>;
    if (!positions) return <p role="status">A obter posições…</p>;
    if (!rows.length) return <p>Sem posições {state}s.</p>;
    return <>
      <p className="overview-metric">{rows.length === 1 ? '1 posição ' + state : rows.length + ' posições ' + state + 's'}</p>
      <ul className="overview-list">{rows.slice(0, 3).map(([id]) => <li key={id}>
        <strong>{id}</strong>
        {open && values?.[id] !== undefined && <span>{hidden ? '••••' : chartAmount(values[id], currency)}</span>}
      </li>)}</ul>
    </>;
  }

  const content = {
    positions: <section className="overview-section">
      <h2>Posições</h2>
      {positionSummary(opened, 'positions')}
      <Link href={links.positions + '#posicoes'}>Ver posições abertas <span aria-hidden="true">→</span></Link>
    </section>,
    sales: <section className="overview-section">
      <h2>Vendas</h2>
      {positionSummary(closed, 'sales')}
      <Link href={links.sales + '#vendas'}>Ver posições fechadas <span aria-hidden="true">→</span></Link>
    </section>,
    transactions: <section className="overview-section">
      <h2>Transações</h2>
      {!recent ? <p role="status">A obter transações…</p> :
        !recent.data ? <p>Transações indisponíveis.</p> :
        recent.data.length === 0 ? <p>Sem compras ou vendas registadas.</p> :
        <ul className="overview-list" aria-label="Compras e vendas recentes">
          {recent.data.map(row => <li key={row.id}>
            <div>
              <strong>{row.instrument_id}</strong>
              <small><span>{row.side === 'BUY' ? 'Compra' : 'Venda'}</span> {' · '}
                <time dateTime={row.date}>{chartDate(Date.parse(row.date))}</time></small>
            </div>
            <span>{hidden ? '••••' : chartAmount(tradeGross(row.quantity, row.price), row.currency)}</span>
          </li>)}
        </ul>}
      <Link href={links.transactions + '#transacoes'}>Ver histórico <span aria-hidden="true">→</span></Link>
    </section>,
    allocation: <section id="atribuicao" className="overview-section">
      <h2>Atribuição</h2>
      {total > 0 ? <ul className="overview-list overview-allocation" aria-label="Maiores posições por valor">
        {allocations.slice(0, 3).map(row => <li key={row.label}>
          <strong>{row.label}</strong>
          {!hidden && <div className="overview-weight" aria-hidden="true"><div style={{width: (row.amount / total) * 100 + '%'}}/></div>}
          <span>{hidden ? '••••' : percent.format(row.amount / total)}</span>
        </li>)}
      </ul> : <p role={loading ? 'status' : undefined}>{missing ?? 'Sem posições avaliadas.'}</p>}
      <Link href={portfolioLink('/analysis', account, currency)}>Ver análise <span aria-hidden="true">→</span></Link>
    </section>,
    dividends: <section id="dividendos" className="overview-section">
      <h2>Dividendos</h2>
      {totals.length ? <ul className="overview-amounts" aria-label={'Dividendos recebidos em ' + year}>
        {totals.map(([unit, value]) => <li key={unit} className="overview-metric">
          {hidden ? '•••• ' + unit : new Intl.NumberFormat('pt-PT', {style: 'currency', currency: unit,
            maximumFractionDigits: 4}).format(Number(value))}
        </li>)}
      </ul> : <p role={!dividends ? 'status' : undefined}>{!dividends ? 'A obter pagamentos…' :
        dividends.failed ? 'Pagamentos indisponíveis.' : 'Sem pagamentos registados.'}</p>}
      <p className="muted">Recebidos em {year}</p>
      <Link href={portfolioLink('/dividends', account, currency)}>Ver dividendos <span aria-hidden="true">→</span></Link>
    </section>,
    performance: <section id="desempenho" className="overview-section">
      <h2>Desempenho</h2>
      {performance != null ? <>
        <strong className="overview-metric">{hidden ? '••••' : percent.format(Number(performance))}</strong>
        <p className="muted">Rentabilidade estimada desde o início</p>
      </> : <p role={loading ? 'status' : undefined}>{missing ?? 'Sem dados suficientes para calcular.'}</p>}
      <Link href={portfolioLink('/performance', account, currency)}>Ver desempenho <span aria-hidden="true">→</span></Link>
    </section>,
  };
  return cards.length ? <div className="portfolio-overview-cards">{cards.map(card =>
    <Fragment key={card}>{content[card]}</Fragment>)}</div> : null;
}

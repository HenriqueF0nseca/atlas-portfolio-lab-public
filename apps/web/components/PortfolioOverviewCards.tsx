'use client';

import Link from 'next/link';
import {Fragment, useEffect, useState} from 'react';
import {allocationGroups} from './allocation';
import {api} from './api';
import {portfolioLink} from './portfolioLinks';
import type {DashboardCard} from './DashboardCardSettings';

const percent = new Intl.NumberFormat('pt-PT', {style: 'percent', maximumFractionDigits: 2});
type Payments = {totals?: Record<string, string>};

export default function PortfolioOverviewCards({account, currency, hidden, values, performance, loading, failed, refresh, cards, links}: {
  account: string; currency: string; hidden: boolean; values?: Record<string, string>;
  performance?: string | null; loading: boolean; failed: boolean; refresh: number; cards: DashboardCard[];
  links: Record<'positions' | 'sales' | 'transactions', string>;
}) {
  const year = new Date().getFullYear();
  const showDividends = cards.includes('dividends');
  const [payments, setPayments] = useState<{refresh: number; data?: Payments; failed?: boolean}>();
  useEffect(() => {
    if (!showDividends) return;
    let active = true;
    api('portfolios/' + encodeURIComponent(account) + '/dividend-payments?start=' + year + '-01-01')
      .then(data => {if (active) setPayments({refresh, data});})
      .catch(() => {if (active) setPayments({refresh, failed: true});});
    return () => {active = false;};
  }, [account, year, refresh, showDividends]);

  const dividends = payments?.refresh === refresh ? payments : undefined;
  const totals = Object.entries(dividends?.data?.totals ?? {}).sort(([left], [right]) => left.localeCompare(right));
  const allocations = allocationGroups('positions', values);
  const total = allocations.reduce((sum, row) => sum + row.amount, 0);
  const leader = allocations[0];
  const missing = loading ? 'A obter avaliação…' : failed ? 'Avaliação indisponível.' : undefined;

  const content = {
    positions: <section className="panel overview-card">
      <h2>Posições</h2>
      <Link href={links.positions + '#posicoes'}>Ver posições abertas ›</Link>
    </section>,
    sales: <section className="panel overview-card">
      <h2>Vendas</h2>
      <Link href={links.sales + '#vendas'}>Ver posições fechadas ›</Link>
    </section>,
    transactions: <section className="panel overview-card">
      <h2>Transações</h2>
      <Link href={links.transactions + '#transacoes'}>Ver histórico ›</Link>
    </section>,
    allocation: <section key="allocation" id="atribuicao" className="panel overview-card">
      <h2>Atribuição</h2>
      {leader && total > 0 ? <>
        <strong className="overview-metric">{hidden ? '••••' : percent.format(leader.amount / total)}</strong>
        <p className="muted">Maior posição · {leader.label}</p>
      </> : <p role={loading ? 'status' : undefined}>{missing ?? 'Sem posições avaliadas.'}</p>}
      <Link href={portfolioLink('/analysis', account, currency)}>Ver análise ›</Link>
    </section>,
    dividends: <section key="dividends" id="dividendos" className="panel overview-card">
      <h2>Dividendos</h2>
      {totals.length ? <ul className="overview-amounts" aria-label={'Dividendos recebidos em ' + year}>
        {totals.map(([unit, value]) => <li key={unit} className="overview-metric">
          {hidden ? '•••• ' + unit : new Intl.NumberFormat('pt-PT', {style: 'currency', currency: unit,
            maximumFractionDigits: 4}).format(Number(value))}
        </li>)}
      </ul> : <p role={!dividends ? 'status' : undefined}>{!dividends ? 'A obter pagamentos…' :
        dividends.failed ? 'Pagamentos indisponíveis.' : 'Sem pagamentos registados.'}</p>}
      <p className="muted">Recebidos em {year}</p>
      <Link href={portfolioLink('/dividends', account, currency)}>Ver dividendos ›</Link>
    </section>,
    performance: <section key="performance" id="desempenho" className="panel overview-card">
      <h2>Desempenho</h2>
      {performance != null ? <>
        <strong className="overview-metric">{hidden ? '••••' : percent.format(Number(performance))}</strong>
        <p className="muted">Rentabilidade estimada desde o início</p>
      </> : <p role={loading ? 'status' : undefined}>{missing ?? 'Sem dados suficientes para calcular.'}</p>}
      <Link href={portfolioLink('/performance', account, currency)}>Ver desempenho ›</Link>
    </section>,
  };
  return cards.length ? <div className="portfolio-overview-cards">{cards.map(card =>
    <Fragment key={card}>{content[card]}</Fragment>)}</div> : null;
}

'use client';

import Link from 'next/link';
import PageHeading from './PageHeading';
import {useEffect, useState} from 'react';
import {api} from './api';
import {cashMovementSummary, type CashConversion, type CashEntry, type CashPayment, type CashTrade, type SplitSettlement} from './cashMovementTotals';
import AccountRouteSelect from './AccountRouteSelect';
import {portfolioLink} from './portfolioLinks';
import CashEntryForm from './CashEntryForm';
import CashImport from './CashImport';
import {chartAmount} from './chartPresentation';
import CashBalances from './CashBalances';
import CashStatement from './CashStatement';
import CashEntryCorrection from './CashEntryCorrection';
import CashConversionReversal from './CashConversionReversal';
import SplitSettlementForm from './SplitSettlementForm';

const manualLabels: Record<string, string> = {deposits: 'Depósitos', withdrawals: 'Levantamentos',
  transfersIn: 'Transferências recebidas', transfersOut: 'Transferências enviadas',
  conversionsIn: 'Entradas de conversões', conversionsOut: 'Saídas de conversões', conversionFees: 'Comissões de câmbio',
  foreignFees: 'Comissões de operações noutra moeda', splitPayments: 'Frações de splits liquidadas',
  reversalIn: 'Entradas por anulação', reversalOut: 'Saídas por anulação'};
const outflows = new Set(['withdrawals', 'transfersOut', 'conversionsOut', 'conversionFees', 'foreignFees', 'reversalOut']);
const rateFormat = new Intl.NumberFormat('pt-PT', {maximumFractionDigits: 8});

export default function CashMovements({account = 'aggregated', currency}: {account?: string; currency?: string}) {
  const currentYear = new Date().getFullYear();
  const [year, setYear] = useState(currentYear);
  const [result, setResult] = useState<{year: number; data?: ReturnType<typeof cashMovementSummary>;
    entries?: CashEntry[]; conversions?: CashConversion[]; settlements?: SplitSettlement[]; error?: string}>();
  const [selectedCurrency, setSelectedCurrency] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [corrected, setCorrected] = useState(false);
  const [reversed, setReversed] = useState(false);
  useEffect(() => {
    let active = true;
    const path = 'portfolios/' + encodeURIComponent(account);
    const dates = new URLSearchParams({start: year + '-01-01'});
    if (year < currentYear) dates.set('end', year + '-12-31');
    Promise.all([api(path + '/transactions'), api(path + '/dividend-payments?' + dates),
      api(path + '/cash-entries?' + dates), api(path + '/cash-conversions?' + dates), api(path + '/split-settlements?' + dates)])
      .then(([trades, payments, entries, conversions, settlements]: [
        CashTrade[], {data: CashPayment[]}, CashEntry[], CashConversion[], SplitSettlement[],
      ]) => {
        if (active) setResult({year,
          data: cashMovementSummary(trades, payments.data, year, entries, account, conversions, settlements),
          entries, conversions, settlements});
      }).catch(error => {if (active) setResult({year, error: error.message});});
    return () => {active = false;};
  }, [account, year, currentYear, attempt]);

  const current = result?.year === year ? result : undefined;
  const currencies = current?.data?.annual.map(row => row.currency) ?? [];
  const matchesCurrency = (row: {currency: string}) => !selectedCurrency || row.currency === selectedCurrency;
  const rows = current?.data?.monthly.filter(matchesCurrency) ?? [];
  const annual = current?.data?.annual.filter(matchesCurrency) ?? [];
  function selectYear(offset: number) {
    setSelectedCurrency('');
    setYear(value => value + offset);
  }
  const monthLabel = new Intl.DateTimeFormat('pt-PT', {month: 'long', timeZone: 'UTC'});
  function format(value: number, unit: string) {
    return chartAmount(value, unit, {signDisplay: 'exceptZero'});
  }
  return <>
    <PageHeading title="Movimentos de caixa" back={portfolioLink('/portfolio', account, currency)}>
      <Link className="button" href={portfolioLink('/transactions', account, currency)}>Ver operações</Link>
    </PageHeading>
    <AccountRouteSelect account={account} route="/movements" currency={currency}/>
    <CashBalances account={account} refresh={attempt} onSaved={() => setAttempt(value => value + 1)}/>
    <CashStatement account={account} refresh={attempt}/>
    {account !== 'aggregated' && <CashImport key={account} account={account} onSaved={() => {
      setResult(undefined); setAttempt(value => value + 1);
    }}/>}
    <section className="panel cash-movements">
      <div className="dividend-year">
        <button aria-label="Ano anterior" disabled={year <= currentYear - 9} onClick={() => selectYear(-1)}>‹</button>
        <strong>{year}</strong>
        <button aria-label="Ano seguinte" disabled={year >= currentYear} onClick={() => selectYear(1)}>›</button>
      </div>
      <p className="muted">Líquido dos movimentos registados no período. A vista Aggregated inclui movimentos externos e o efeito das transferências internas é neutro.</p>
      {!current ? <p role="status">A obter movimentos…</p> : current.error ? <>
        <p className="error" role="alert">{current.error}</p>
        <button onClick={() => {setResult(undefined); setAttempt(value => value + 1);}}>Tentar novamente</button>
      </> : current.data?.monthly.length ? <>
        {currencies.length > 1 && <label className="ledger-account-picker">Moeda
          <select value={selectedCurrency} onChange={event => setSelectedCurrency(event.target.value)}>
            <option value="">Todas</option>{currencies.map(value => <option key={value}>{value}</option>)}
          </select>
        </label>}
        <h2>Líquido anual por moeda</h2>
        <dl className="cash-annual">{annual.map(row => <div key={row.currency}>
          <dt>{row.currency}</dt><dd>{format(row.net, row.currency)}</dd>
        </div>)}</dl>
        <h2>Movimentos por mês</h2>
        <ul className="cash-months">{rows.map(row => <li key={row.month + ':' + row.currency}>
          <h3>{monthLabel.format(new Date(row.month + '-01T00:00:00Z'))} <span>{row.currency}</span></h3>
          <dl>
            <div><dt>Saídas · compras</dt><dd className="portfolio-loss">{format(-row.purchases, row.currency)}</dd></div>
            <div><dt>Vendas líquidas</dt><dd>{format(row.sales, row.currency)}</dd></div>
            <div><dt>Entradas · dividendos</dt><dd>{format(row.dividends, row.currency)}</dd></div>
            {Object.entries(row.manual).map(([kind, amount]) => <div key={kind}><dt>{manualLabels[kind]}</dt>
              <dd>{format(outflows.has(kind) ? -amount : amount, row.currency)}</dd></div>)}
            <div className="cash-net"><dt>Líquido</dt><dd>{format(row.net, row.currency)}</dd></div>
          </dl>
        </li>)}</ul>
      </> : <p>Sem movimentos registados neste ano.</p>}
    </section>
    {!!current?.entries?.length && <section className="panel">
      <h2>Depósitos, levantamentos e transferências</h2>
      {corrected && <p role="status">Correção de caixa guardada.</p>}
      <ul className="cash-months">{current.entries.filter(matchesCurrency).map(row => <li key={row.id}>
        <h3>{row.kind === 'DEPOSIT' ? 'Depósito' : row.kind === 'WITHDRAWAL' ? 'Levantamento' :
          account === 'aggregated' ? 'Transferência interna' : row.to_portfolio_id === account ? 'Transferência recebida' : 'Transferência enviada'}</h3>
        <time dateTime={row.date}>{row.date}</time> · {format(Number(row.amount), row.currency)}
        <CashEntryCorrection entry={row} onSaved={() => {setCorrected(true); setAttempt(value => value + 1);}}/>
      </li>)}</ul>
    </section>}
    {!!current?.conversions?.length && <section className="panel">
      <h2>Conversões de moeda</h2>
      {reversed && <p role="status">Anulação registada.</p>}
      <ul className="cash-months">{current.conversions.filter(row => !selectedCurrency ||
        row.from_currency === selectedCurrency || row.to_currency === selectedCurrency).map(row => <li key={row.id}>
        <h3>{row.from_currency} → {row.to_currency}</h3>
        <p><time dateTime={row.date}>{row.date}</time> · {chartAmount(Number(row.from_amount), row.from_currency)}
          {' → '}{chartAmount(Number(row.to_amount), row.to_currency)}</p>
        <p className="muted">Taxa efetiva {rateFormat.format(Number(row.rate))} {row.to_currency} por {row.from_currency}
          {' · Comissão '}{chartAmount(Number(row.fee), row.from_currency)}</p>
        {row.reference && <p className="muted">{`Taxa de referência ${rateFormat.format(Number(row.reference.rate))} ${row.to_currency} por ${row.from_currency} · `}
          <time dateTime={row.reference.date}>{row.reference.date}</time>
          {' · '}{row.reference.source}</p>}
        <CashConversionReversal conversion={row} onSaved={() => {setReversed(true); setAttempt(value => value + 1);}}/>
      </li>)}</ul>
    </section>}
    {!!current?.settlements?.length && <section className="panel">
      <h2>Frações de splits liquidadas</h2>
      <ul className="cash-months">{current.settlements.filter(matchesCurrency).map(row => <li key={row.id}>
        <h3>{row.instrument_id} · {chartAmount(row.amount, row.currency)}</h3>
        <p>Split {row.split_date} · Pagamento {row.payment_date} · Fração {rateFormat.format(Number(row.quantity))}</p>
        <p className="muted">Referência · {row.reference}</p>
      </li>)}</ul>
    </section>}
    <CashEntryForm account={account} onSaved={() => {setResult(undefined); setAttempt(value => value + 1);}}/>
    {account !== 'aggregated' && <SplitSettlementForm account={account} onSaved={() => setAttempt(value => value + 1)}/>}
  </>;
}

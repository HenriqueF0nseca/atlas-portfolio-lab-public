'use client';

import {useEffect, useState} from 'react';
import {useSearchParams} from 'next/navigation';
import Link from 'next/link';
import {api} from './api';
import {dividendDate, dividendDistributionLabel, dividendMoney, dividendPaymentHref, focusDividendAnchor,
  DividendEstimateChanges, DividendIssuerNotices, type DistributionType, type DividendEstimateChange,
  type DividendIssuerNotice} from './DividendPresentation';
import ViewState from './ViewState';
import Chart from './Chart';
import {sumDecimalAmounts} from './cashMovementTotals';
import {formatQuantity} from './chartPresentation';

type Observations = {
  from: string; through: string; unclassified_currency: number;
  annual: {year: number; currency: string; amount_per_share: string | null; events: number; missing_amounts: number}[];
  frequency: {currency: string; events: number; first: string; last: string; min_gap: number | null; max_gap: number | null}[];
};

type ProviderRevision = {
  instrument: string; source: string; date: string; currency: string;
  field: 'payment_date' | 'amount_per_share';
  previous: string; current: string; observed_at: string; previous_observed_at: string;
};

type Report = {
  data: {date: string; payment_date: string | null; record_date?: string | null; event_key?: string;
    payment_records?: {id: string; payment_date: string; portfolio_id: string}[];
    currency: string | null; amount_per_share: string | null;
    quantity?: string | null;
    gross_estimate: string | null; received_amount: string | null; withheld_tax: string | null; period?: string;
    distribution_type?: DistributionType;
    recorded_gross?: string | null; gross_difference?: string | null;
    recorded_by_currency?: Record<string, {net: string; known_tax: string; gross: string | null; missing_tax: number}>}[];
  unmatched_payments: {id: string; payment_date: string; currency: string; received_amount: string; withheld_tax: string | null}[];
  projection: {currency: string; quantity: string; annual_estimate: string}[];
  observations?: Observations | null;
  changes?: DividendEstimateChange[];
  issuer_notices?: DividendIssuerNotice[];
  revisions?: ProviderRevision[];
  source: string; issues: string[]; stale: boolean; from: string; through: string; projection_start: string;
};

function money(value: string | null, currency: string | null, hidden = false) {
  return value !== null && currency ? dividendMoney(value, currency, hidden) : '—';
}

function DistributionObservations({observations}: {observations: Observations}) {
  return <details>
    <summary>Distribuições anuais e frequência observada</summary>
    <p className="muted">Período analisado de {dividendDate(observations.from)} a {dividendDate(observations.through)}.</p>
    <h3>Totais anuais por ação</h3>
    <p className="muted">Valores brutos declarados, sem ajuste por splits, separados por moeda e pelo ano da data ex-dividendo.</p>
    {observations.unclassified_currency > 0 && <p>Eventos excluídos por falta de moeda · {observations.unclassified_currency}.</p>}
    {observations.annual.length ? <div className="market-table" tabIndex={0} role="region" aria-label="Totais anuais por ação">
      <table><thead><tr><th scope="col">Ano</th><th scope="col">Moeda</th><th scope="col">Total conhecido por ação</th>
        <th scope="col">Eventos</th><th scope="col">Eventos sem valor</th></tr></thead>
        <tbody>{observations.annual.map(row => <tr key={row.year + ':' + row.currency}>
          <th scope="row">{row.year}{String(row.year) === observations.through.slice(0, 4) ? ' até à data' : ''}</th>
          <td>{row.currency}</td><td>{money(row.amount_per_share, row.currency)}</td><td>{row.events}</td>
          <td>{row.missing_amounts}</td>
        </tr>)}</tbody></table>
    </div> : <p>Sem distribuições com moeda identificada.</p>}
    <h3>Frequência observada</h3>
    <p className="muted">Intervalos entre datas ex-dividendo com uma distribuição identificada como regular na fonte.</p>
    {observations.frequency.length ? <ul>{observations.frequency.map(row => <li key={row.currency}>
      <strong>{row.currency}</strong> · {row.events === 1 ? '1 data' : row.events + ' datas'} ·{' '}
      {row.first === row.last ? dividendDate(row.first) : dividendDate(row.first) + ' a ' + dividendDate(row.last)} ·{' '}
      {row.min_gap == null ? 'Intervalo por determinar' : row.min_gap === row.max_gap ? row.min_gap + ' dias entre datas' :
        row.min_gap + ' a ' + row.max_gap + ' dias entre datas'}
    </li>)}</ul> : <p>Sem datas classificadas como regulares no período.</p>}
  </details>;
}

export default function InstrumentDividends({id, account}: {id: string; account: string}) {
  const query = useSearchParams();
  const start = query.get('dividendFrom');
  const [state, setState] = useState<{data?: Report; error?: string}>();
  const [attempt, setAttempt] = useState(0);
  const [currency, setCurrency] = useState('');
  useEffect(() => {
    let active = true;
    const range = start && /^\d{4}-\d{2}-\d{2}$/.test(start) ? '?start=' + start : '';
    api(`portfolios/${encodeURIComponent(account)}/instruments/${encodeURIComponent(id)}/dividends` + range)
      .then(data => {if (active) setState({data});})
      .catch(error => {if (active) setState({error: error.message});});
    return () => {active = false;};
  }, [id, account, attempt, start]);
  const data = state?.data;
  useEffect(focusDividendAnchor, [data]);
  const units = [...new Set(data?.data.flatMap(row => row.amount_per_share != null && row.currency ? [row.currency] : []))];
  const chartUnit = units.includes(currency) ? currency : units[0];
  const chartRows = data?.data.filter(row => row.currency === chartUnit && row.amount_per_share != null)
    .map(row => ({date: row.date, amount: row.amount_per_share!})).sort((a, b) => a.date.localeCompare(b.date)) ?? [];
  return <section className="panel">
    <h2>Dividendos do ativo</h2>
    {!state ? <ViewState kind="loading" title="A obter dividendos…"/> : state.error ?
      <ViewState kind="error" title="Dividendos indisponíveis"><p>{state.error}</p>
        <button onClick={() => {setState(undefined); setAttempt(value => value + 1);}}>Tentar novamente</button>
      </ViewState> : data && <>
      <p className="muted">{data.source} · {dividendDate(data.from)} a {dividendDate(data.through)}</p>
      {(data.stale || data.issues.length > 0) && <ViewState kind="stale" title={data.stale ? 'Inclui dados em cache desatualizados' : 'Cobertura parcial'}>
        {data.issues.map(issue => <p key={issue}>{issue}</p>)}
      </ViewState>}
      {chartRows.length > 0 && <details>
        <summary>Evolução do dividendo por ação</summary>
        {units.length > 1 && <label>Moeda do dividendo<select value={chartUnit} onChange={event => setCurrency(event.target.value)}>
          {units.map(unit => <option key={unit}>{unit}</option>)}
        </select></label>}
        <Chart rows={chartRows} field="amount" currency={chartUnit}/>
      </details>}
      {data.observations && <DistributionObservations observations={data.observations}/>}
      {!!data.revisions?.length && <details>
        <summary>Revisões do fornecedor</summary>
        <p className="muted">Alterações observadas entre respostas da fonte para a mesma data ex-dividendo e moeda.</p>
        <ul>{data.revisions.map(revision => {
          const amount = revision.field === 'amount_per_share';
          const previous = amount ? money(revision.previous, revision.currency) : dividendDate(revision.previous);
          const current = amount ? money(revision.current, revision.currency) : dividendDate(revision.current);
          return <li key={JSON.stringify(revision)}>
            {revision.instrument} · Ex-dividendo {dividendDate(revision.date)} ·{' '}
            {amount ? 'Valor por ação' : 'Data de pagamento'} de {previous} para {current} ·{' '}
            {revision.source}, observado em {dividendDate(revision.observed_at.slice(0, 10))}
          </li>;
        })}</ul>
      </details>}
      <h3>Histórico e pagamentos associados</h3>
      {data.data.length ? <div className="market-table" tabIndex={0} role="region" aria-label="Histórico de dividendos"><table>
        <thead><tr><th scope="col">Ex-dividendo</th><th scope="col">Data de registo</th><th scope="col">Pagamento declarado</th>
          <th scope="col">Por ação</th><th scope="col">Quantidade elegível</th><th scope="col">Tipo</th><th scope="col">Bruto estimado</th>
          <th scope="col">Bruto registado</th><th scope="col">Imposto retido</th><th scope="col">Líquido recebido</th>
          <th scope="col">Diferença de bruto</th></tr></thead>
        <tbody>{data.data.map((row, index) => <tr key={row.date + ':' + index}
          id={row.event_key ? 'dividend-event-' + row.event_key : undefined} tabIndex={row.event_key ? -1 : undefined}>
          <th scope="row">{dividendDate(row.date)}</th><td>{dividendDate(row.record_date)}</td><td>{dividendDate(row.payment_date)}</td>
          <td>{money(row.amount_per_share, row.currency)}</td>
          <td>{row.quantity == null ? '—' : formatQuantity(row.quantity)}</td>
          <td>{dividendDistributionLabel(row.distribution_type, row.period)}</td>
          <td>{money(row.gross_estimate, row.currency)}</td><td>{money(row.recorded_gross ?? null, row.currency)}</td>
          <td>{row.received_amount != null && row.withheld_tax == null ? 'Desconhecido' : money(row.withheld_tax, row.currency)}</td>
          <td>{money(row.received_amount, row.currency)}
            {row.payment_records?.map((payment, index) => <div key={payment.id}>
              <Link href={dividendPaymentHref(payment.portfolio_id, payment.payment_date, payment.id)}>Registo de pagamento {index + 1}</Link>
            </div>)}
            {Object.entries(row.recorded_by_currency ?? {}).filter(([unit]) => unit !== row.currency).map(([unit, amounts]) =>
              <div key={unit}>Pagamento noutra moeda · {money(amounts.net, unit)}</div>)}</td>
          <td>{row.gross_estimate != null && row.recorded_gross != null ?
            money(row.gross_difference ?? sumDecimalAmounts(row.recorded_gross, '-' + row.gross_estimate), row.currency) : '—'}</td>
        </tr>)}</tbody>
      </table></div> : <p>Sem eventos disponíveis no período.</p>}
      {data.unmatched_payments.length > 0 && <>
        <h3>Pagamentos sem evento correspondente</h3>
        <ul>{data.unmatched_payments.map(row => <li key={row.id}>{dividendDate(row.payment_date)} · Recebido {money(row.received_amount, row.currency)} · Imposto retido {money(row.withheld_tax, row.currency)}</li>)}</ul>
      </>}
      <h3>Estimativa anual</h3>
      <DividendEstimateChanges changes={data.changes ?? []}/>
      <DividendIssuerNotices notices={data.issuer_notices ?? []}/>
      {data.projection.length ? <ul>{data.projection.map(row => <li key={row.currency}>{money(row.annual_estimate, row.currency)}</li>)}</ul> :
        <p>Sem estimativa para a posição atual.</p>}
      <p className="muted">A estimativa usa a posição atual e as distribuições desde {dividendDate(data.projection_start)}.</p>
    </>}
  </section>;
}

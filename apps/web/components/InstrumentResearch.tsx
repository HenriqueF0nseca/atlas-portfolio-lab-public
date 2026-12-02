'use client';

import {useEffect, useState, type ReactNode} from 'react';
import Link from 'next/link';
import {api} from './api';
import ViewState from './ViewState';

type SourceReport<T> = {data: T; source: string; fetched_at?: string; stale?: boolean};
type ListingClass = 'ordinary' | 'adr';
type Statement = {period_end: string; filing_date: string | null; currency: string | null;
  cadence: 'quarterly' | 'yearly'; values: Record<string, string | null>};
type Ratio = {value: string; currency: string | null; period: 'ttm' | 'snapshot'; reference_quarter: string | null};
type Financials = {statements: Record<string, Statement[]>; listing_class: ListingClass | null;
  metrics?: Record<string, Ratio>;
  identity?: {primary_ticker?: string; sector?: string; industry?: string; description?: string; updated_at?: string};
  related_listings: {id: string; name: string; exchange: string; classification: ListingClass | null;
    registered: boolean; currency: string | null}[]};
type Result = {report_date: string; period_end: string | null; actual_eps: string | null;
  estimated_eps: string | null; currency: string | null; status: 'reported' | 'estimated' | 'scheduled'};

const date = new Intl.DateTimeFormat('pt-PT', {dateStyle: 'short', timeZone: 'UTC'});
const fetched = new Intl.DateTimeFormat('pt-PT', {dateStyle: 'short', timeStyle: 'short', timeZone: 'Europe/Lisbon'});
const number = new Intl.NumberFormat('pt-PT', {maximumFractionDigits: 4});
const classes: Record<ListingClass, string> = {ordinary: 'Ação ordinária', adr: 'ADR'};
const metricNames = {market_cap: 'Capitalização de mercado', trailing_pe: 'Preço / lucro (P/E)',
  diluted_eps: 'Lucro diluído por ação (EPS)', revenue: 'Receita'} as const;
const statements = {
  Income_Statement: ['Demonstração de resultados', {totalRevenue: 'Receita', grossProfit: 'Lucro bruto',
    operatingIncome: 'Resultado operacional', ebitda: 'EBITDA', netIncome: 'Resultado líquido'}],
  Balance_Sheet: ['Balanço', {totalAssets: 'Ativo', totalLiab: 'Passivo', totalStockholderEquity: 'Capital próprio', cash: 'Caixa'}],
  Cash_Flow: ['Fluxos de caixa', {totalCashFromOperatingActivities: 'Fluxo operacional', capitalExpenditures: 'Investimento',
    freeCashFlow: 'Fluxo livre', dividendsPaid: 'Dividendos pagos'}],
} as const;

function showDate(value: string | null) {
  return value ? <time dateTime={value}>{date.format(Date.parse(value))}</time> : '—';
}

function showAmount(value: string | null) {
  return value == null ? 'Indisponível' : number.format(Number(value));
}

function ResearchPanel<T>({path, label, children}: {path: string; label: string; children: (data: T) => ReactNode}) {
  const [open, setOpen] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<{report?: SourceReport<T>; error?: string}>();
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    api(path, {signal: controller.signal})
      .then(report => {if (!controller.signal.aborted) setState({report});})
      .catch(error => {if (!controller.signal.aborted) setState({error: error.message});});
    return () => controller.abort();
  }, [path, open, attempt]);
  return <details onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>{label}</summary>
    {open && (!state ? <ViewState kind="loading" title="A consultar o fornecedor…"/> : state.error ?
      <ViewState kind="error" title={label + ' · indisponível'}><p>{state.error}</p>
        <button type="button" onClick={() => {setState(undefined); setAttempt(value => value + 1);}}>Tentar novamente</button>
      </ViewState> : state.report && <>
        <p className="muted">{state.report.source}{state.report.stale && ' · Cache desatualizada'}
          {state.report.fetched_at && <> · Última consulta <time dateTime={state.report.fetched_at}>
            {fetched.format(Date.parse(state.report.fetched_at))}
          </time> em Lisboa</>}</p>
        {children(state.report.data)}
      </>)}
  </details>;
}

function StatementTables({data}: {data: Financials}) {
  const [cadence, setCadence] = useState<Statement['cadence']>('quarterly');
  const identity = data.identity;
  return <>
    {identity && Object.keys(identity).length > 0 && <section aria-label="Empresa e listagem">
      <h3>Empresa e listagem</h3>
      <dl className="instrument-facts">
        <div><dt>Ticker principal indicado</dt><dd>{identity.primary_ticker ?? 'Indisponível'}</dd></div>
        <div><dt>Setor</dt><dd>{identity.sector ?? 'Indisponível'}</dd></div>
        <div><dt>Indústria</dt><dd>{identity.industry ?? 'Indisponível'}</dd></div>
        {identity.updated_at && <div><dt>Atualização da empresa</dt><dd>{showDate(identity.updated_at)}</dd></div>}
      </dl>
      {identity.description && <p>{identity.description}</p>}
    </section>}
    {data.listing_class && <p>Classe do listing · {classes[data.listing_class]}
      {data.listing_class === 'adr' && ' · Rácio de conversão por confirmar'}</p>}
    <section aria-label="Rácios e indicadores">
      <h3>Rácios e indicadores</h3>
      <dl className="instrument-facts">{Object.entries(metricNames).map(([key, label]) => {
        const metric = data.metrics?.[key];
        return <div key={key}><dt>{label}</dt><dd>{metric ? <>
          {showAmount(metric.value)} {key === 'trailing_pe' ? '×' : metric.currency ?? '· Moeda indisponível'}
          <br/><small>{metric.period === 'ttm' ? 'Últimos 12 meses (TTM)' : 'Valor na consulta do fornecedor'}
            {metric.reference_quarter && <> · Trimestre de referência {showDate(metric.reference_quarter)}</>}</small>
        </> : 'Indisponível'}</dd></div>;
      })}</dl>
    </section>
    <label>Período fiscal<select value={cadence} onChange={event => setCadence(event.target.value as Statement['cadence'])}>
      <option value="quarterly">Trimestral</option><option value="yearly">Anual</option>
    </select></label>
    {Object.entries(statements).map(([key, [name, fields]]) => {
      const rows = (data.statements[key] ?? []).filter(row => row.cadence === cadence);
      return <section key={key} aria-label={name}>
        <h3>{name}</h3>
        {rows.length ? <div className="market-table" tabIndex={0} role="region" aria-label={'Tabela · ' + name}>
          <table><thead><tr><th scope="col">Fim do período fiscal</th><th scope="col">Publicação</th><th scope="col">Moeda</th>
            {Object.values(fields).map(field => <th scope="col" key={field}>{field}</th>)}</tr></thead>
            <tbody>{rows.map(row => <tr key={row.period_end}>
              <th scope="row">{showDate(row.period_end)}</th><td>{showDate(row.filing_date)}</td><td>{row.currency ?? 'Indisponível'}</td>
              {Object.keys(fields).map(field => <td key={field}>{showAmount(row.values[field])}</td>)}
            </tr>)}</tbody></table>
        </div> : <p>Sem dados para este período fiscal.</p>}
      </section>;
    })}
    {data.related_listings.length > 0 && <section aria-label="Listings relacionados">
      <h3>Listings relacionados</h3>
      <ul>{data.related_listings.map(row => <li key={row.id}>
        <Link href={row.registered ? '/instruments/' + encodeURIComponent(row.id) : '/search?' + new URLSearchParams({q: row.id})}>
          {row.name} · {row.id}
        </Link>{' · '}{row.exchange}{row.currency && ' · ' + row.currency}
        {' · '}{row.classification ? classes[row.classification] : 'Classe por confirmar'}
      </li>)}</ul>
    </section>}
  </>;
}

export default function InstrumentResearch({id}: {id: string}) {
  const path = 'instruments/' + encodeURIComponent(id);
  return <>
    <ResearchPanel<Financials> path={path + '/financial-statements'} label="Fundamentais">
      {data => <StatementTables data={data}/>}
    </ResearchPanel>
    <ResearchPanel<Result[]> path={path + '/results-calendar'} label="Resultados anunciados">
      {data => data.length ? <div className="market-table" tabIndex={0} role="region" aria-label="Calendário de resultados">
        <table><thead><tr><th scope="col">Data de anúncio</th><th scope="col">Fim do período fiscal</th><th scope="col">Estado</th>
          <th scope="col">EPS publicado</th><th scope="col">EPS estimado</th><th scope="col">Moeda</th></tr></thead>
          <tbody>{data.map((row, index) => <tr key={row.report_date + ':' + index}>
            <th scope="row">{showDate(row.report_date)}</th><td>{showDate(row.period_end)}</td>
            <td>{row.status === 'reported' ? 'Confirmado pelo fornecedor' : row.status === 'estimated' ? 'Estimado' : 'Data na fonte'}</td>
            <td>{showAmount(row.actual_eps)}</td><td>{showAmount(row.estimated_eps)}</td><td>{row.currency ?? 'Indisponível'}</td>
          </tr>)}</tbody></table>
      </div> : <p>Sem resultados no intervalo do calendário.</p>}
    </ResearchPanel>
  </>;
}

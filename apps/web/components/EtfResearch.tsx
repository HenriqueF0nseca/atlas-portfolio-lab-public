'use client';

import {useEffect, useState} from 'react';
import {api} from './api';
import TransactionInstrument from './TransactionInstrument';
import type {Instrument} from './useInstrumentSearch';
import ViewState from './ViewState';

type Fund = {instrument: string; name: string; isin: string | null; index?: string | null; fetched_at: string;
  expense?: {type: string; percent: string; source: string; effective_on: string | null} | null;
  distribution?: {type: 'accumulating' | 'distributing'; source: string; url?: string} | null;
  snapshots: string[]; inconsistent?: boolean; stale?: boolean};
const number = new Intl.NumberFormat('pt-PT', {maximumFractionDigits: 4});
const classification = {accumulating: 'Acumulação', distributing: 'Distribuição'};

function Expense({fund}: {fund: Fund}) {
  const expense = fund.expense;
  return expense ? <>{number.format(Number(expense.percent))}% · {expense.type} · {expense.source}<br/>
    {expense.effective_on ? 'Em vigor em ' + expense.effective_on : 'Data efetiva indisponível'}
    {' · Consulta em '}{fund.fetched_at.slice(0, 10)}</> : <>Indisponível</>;
}

function Distribution({fund}: {fund: Fund}) {
  const policy = fund.distribution;
  return policy ? <>{classification[policy.type]} · {policy.url ? <a href={policy.url}>{policy.source}</a> : policy.source}</> :
    <>Por confirmar</>;
}

function FundComparison({symbols, profile = false}: {symbols: string[]; profile?: boolean}) {
  const key = JSON.stringify(symbols);
  const [result, setResult] = useState<{key: string; funds?: Fund[]; error?: string}>();
  useEffect(() => {
    const controller = new AbortController();
    Promise.all((JSON.parse(key) as string[]).map(id => api('instruments/' + encodeURIComponent(id) + '/etf-profile',
      {signal: controller.signal})))
      .then(funds => {if (!controller.signal.aborted) setResult({key, funds});})
      .catch(error => {if (!controller.signal.aborted) setResult({key, error: error.message});});
    return () => controller.abort();
  }, [key]);
  const current = result?.key === key ? result : undefined;
  if (!current) return <ViewState kind="loading" title="A obter informação dos ETFs…"/>;
  if (current.error) return <ViewState kind="error" title="Informação indisponível"><p>{current.error}</p></ViewState>;
  const funds = current.funds!;
  const primary = funds[0];
  return <>
    {profile && primary ? <section aria-label="Características dos ETFs">
      <dl className="instrument-facts etf-profile-facts">
        <div><dt>Índice</dt><dd>{primary.index ?? 'Indisponível'}</dd></div>
        <div><dt>Despesa anual</dt><dd>{primary.expense ? number.format(Number(primary.expense.percent)) + '%' : 'Indisponível'}</dd></div>
        <div><dt>Dividendos</dt><dd>{primary.distribution ? classification[primary.distribution.type] : 'Por confirmar'}</dd></div>
      </dl>
      <details className="asset-technical">
        <summary>Fontes da despesa e dos dividendos</summary>
        <dl className="instrument-facts">
          {primary.isin && <div><dt>ISIN</dt><dd>{primary.isin}</dd></div>}
          <div><dt>Despesa anual</dt><dd><Expense fund={primary}/></dd></div>
          <div><dt>Política de dividendos</dt><dd><Distribution fund={primary}/></dd></div>
        </dl>
      </details>
    </section> : <div className="market-table" role="region" aria-label="Características dos ETFs" tabIndex={0}>
      <table><thead><tr><th scope="col">ETF</th><th scope="col">ISIN</th><th scope="col">Índice declarado</th>
        <th scope="col">Despesa anual</th><th scope="col">Política de dividendos</th></tr></thead>
        <tbody>{funds.map(fund => <tr key={fund.instrument}><th scope="row">{fund.name} · {fund.instrument}</th>
          <td>{fund.isin ?? 'Indisponível'}</td><td>{fund.index ?? 'Indisponível'}</td>
          <td><Expense fund={fund}/></td><td><Distribution fund={fund}/></td>
        </tr>)}</tbody></table>
    </div>}
    {funds.some(item => item.stale) && <p>Inclui dados em cache desatualizados.</p>}
    {funds.length === 1 && <>
      <SnapshotHoldings key={funds[0].instrument} fund={funds[0]}/>
      <SnapshotComparison fund={funds[0]}/>
    </>}
    {funds.length === 2 && <FundOverlap left={funds[0]} right={funds[1]}/>}
  </>;
}

type Holdings = {observed_on: string; source: string; reported: number; total: number | null; scope: string | null;
  known_weight: string; unclassified: string; next_offset: number | null;
  data: {ticker: string; name: string | null; weight: string}[]};
const holdingsPageSize = 20;

function SnapshotHoldings({fund}: {fund: Fund}) {
  const [open, setOpen] = useState(false);
  const [chosen, setChosen] = useState<string>();
  const [offset, setOffset] = useState(0);
  const [retry, setRetry] = useState(0);
  const [state, setState] = useState<{key: string; data?: Holdings; error?: string}>();
  const observed = chosen ?? fund.snapshots[0];
  const query = new URLSearchParams({observed_on: observed ?? '', offset: String(offset), limit: String(holdingsPageSize)});
  const path = 'instruments/' + encodeURIComponent(fund.instrument) + '/etf-holdings?' + query;
  const key = path + ':' + retry;
  useEffect(() => {
    if (!observed || !open) return;
    const controller = new AbortController();
    api(path, {signal: controller.signal}).then(data => {
      if (!controller.signal.aborted) setState({key, data});
    }).catch(error => {if (!controller.signal.aborted) setState({key, error: error.message});});
    return () => controller.abort();
  }, [key, observed, open, path]);
  const current = state?.key === key ? state : undefined;
  if (!observed) return <p>Sem composição arquivada para este ETF.</p>;
  const report = current?.data;
  return <details onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>Constituintes e cobertura</summary>
    <label>Data da composição<select value={observed} onChange={event => {
      setChosen(event.target.value);
      setOffset(0);
    }}>
      {fund.snapshots.map(day => <option key={day}>{day}</option>)}
    </select></label>
    {open && (!current ? <p role="status">A obter constituintes…</p> : current.error ? <>
      <p role="alert">{current.error}</p><button type="button" onClick={() => setRetry(value => value + 1)}>Tentar novamente</button>
    </> : report && <>
      <p>{report.source} · <time dateTime={report.observed_on}>{report.observed_on}</time>
        {' · '}{report.reported}{report.total != null ? ' de ' + report.total : ''} constituintes reportados
        {report.scope === 'top_10' && ' · Seleção dos maiores pesos'}</p>
      <p>Peso reportado {number.format(Number(report.known_weight))}% · Por classificar {number.format(Number(report.unclassified))}%</p>
      {report.data.length ? <div className="market-table" role="region" aria-label="Constituintes do ETF" tabIndex={0}>
        <table><thead><tr><th scope="col">Constituinte</th><th scope="col">Peso reportado</th></tr></thead>
          <tbody>{report.data.map(row => <tr key={row.ticker}>
            <th scope="row">{row.name && row.name !== row.ticker ? row.name + ' · ' : ''}{row.ticker}</th>
            <td>{number.format(Number(row.weight))}%</td>
          </tr>)}</tbody></table>
      </div> : <p>Sem pesos reportados para esta composição.</p>}
      {(offset > 0 || report.next_offset != null) && <div className="portfolio-controls" role="group" aria-label="Paginação dos constituintes">
        <button type="button" disabled={offset === 0} onClick={() => setOffset(offset - holdingsPageSize)}>Anterior</button>
        <button type="button" disabled={report.next_offset == null}
          onClick={() => setOffset(report.next_offset ?? offset)}>Seguinte</button>
      </div>}
    </>)}
  </details>;
}

type Overlap = {source: string; overlap: string | null;
  coverage: {instrument: string; observed_on: string; reported: string; unclassified: string}[];
  data: {ticker: string; left: string; right: string; common: string}[]};

function FundOverlap({left, right}: {left: Fund; right: Fund}) {
  const [result, setResult] = useState<{data?: Overlap; error?: string}>();
  const [retry, setRetry] = useState(0);
  const leftDate = left.snapshots[0], rightDate = right.snapshots[0];
  const query = new URLSearchParams({left: left.instrument, right: right.instrument,
    left_on: leftDate ?? '', right_on: rightDate ?? ''}).toString();
  useEffect(() => {
    if (!leftDate || !rightDate) return;
    const controller = new AbortController();
    api('instruments/etf-overlap?' + query, {signal: controller.signal})
      .then(data => {if (!controller.signal.aborted) setResult({data});})
      .catch(error => {if (!controller.signal.aborted) setResult({error: error.message});});
    return () => controller.abort();
  }, [leftDate, rightDate, query, retry]);

  const report = result?.data;
  const percent = (value: string) => number.format(Number(value)) + '%';
  return <section aria-label="Sobreposição dos ETFs">
    <h3>Sobreposição dos ETFs</h3>
    {!leftDate || !rightDate ? <p>É necessária uma composição observada para cada ETF.</p> :
      !result ? <p role="status">A comparar composições…</p> : result.error ? <>
        <p role="alert">{result.error}</p><button type="button" onClick={() => {
          setResult(undefined);
          setRetry(value => value + 1);
        }}>Repetir comparação</button>
      </> : report && <>
        {leftDate !== rightDate && <p>As composições foram observadas em datas diferentes.</p>}
        <ul>{report.coverage.map(item => <li key={item.instrument}>{item.instrument} · <time dateTime={item.observed_on}>{item.observed_on}</time>
          {' · Peso reportado '}{percent(item.reported)}{' · Por classificar '}{percent(item.unclassified)}</li>)}</ul>
        <p>{report.source} · Comparação pelo código de listagem. O contributo comum é o menor dos dois pesos reportados.</p>
        {report.overlap === null ? <p>Composição insuficiente para calcular a sobreposição.</p> :
          <p>Sobreposição identificada <strong>{percent(report.overlap)}</strong></p>}
        {report.data.length ? <div className="market-table" role="region" aria-label="Constituintes comuns" tabIndex={0}>
          <table><thead><tr><th scope="col">Constituinte</th><th scope="col">{left.instrument}</th>
            <th scope="col">{right.instrument}</th><th scope="col">Peso comum</th></tr></thead>
            <tbody>{report.data.map(row => <tr key={row.ticker}><th scope="row">{row.ticker}</th>
              <td>{percent(row.left)}</td><td>{percent(row.right)}</td><td>{percent(row.common)}</td></tr>)}</tbody>
          </table>
        </div> : report.overlap !== null && <p>Sem constituintes comuns nos pesos reportados.</p>}
      </>}
  </section>;
}

type SnapshotChange = {ticker: string; before: string; after: string; change: string; status: 'added' | 'removed' | 'changed'};
const changeLabels = {added: 'Entrada', removed: 'Saída', changed: 'Mudança de peso'};
function SnapshotComparison({fund}: {fund: Fund}) {
  const [result, setResult] = useState<{data?: SnapshotChange[]; error?: string; before?: string; after?: string}>();
  const [busy, setBusy] = useState(false);
  return <>
    {fund.inconsistent && <p>Composição excluída por pesos inconsistentes. Limite total de 100,1%.</p>}
    {fund.snapshots.length < 2 ? <p>São necessárias duas composições observadas para comparar os pesos.</p> : <details>
      <summary>Comparar composições observadas</summary>
      <form className="investment-filters" onSubmit={async event => {
        event.preventDefault();
        const fields = new FormData(event.currentTarget);
        setBusy(true);
        try {
          const query = new URLSearchParams({start: String(fields.get('start')), end: String(fields.get('end'))});
          const report = await api('instruments/' + encodeURIComponent(fund.instrument) + '/etf-snapshots?' + query);
          setResult({data: report.data, before: report.known_before, after: report.known_after});
        } catch (error) {setResult({error: (error as Error).message});}
        finally {setBusy(false);}
      }}>
        <label>Composição anterior<select name="start" defaultValue={fund.snapshots[1]}>
          {fund.snapshots.map(day => <option key={day}>{day}</option>)}
        </select></label>
        <label>Composição posterior<select name="end" defaultValue={fund.snapshots[0]}>
          {fund.snapshots.map(day => <option key={day}>{day}</option>)}
        </select></label>
        <button disabled={busy}>Comparar pesos</button>
      </form>
      {busy ? <p role="status">A comparar…</p> : result?.error ? <p role="alert">{result.error}</p> : result?.data &&
        <><p>Peso reportado · {number.format(Number(result.before))}% → {number.format(Number(result.after))}%</p>
          {result.data.length ? <div className="market-table" role="region" aria-label="Mudanças nos constituintes" tabIndex={0}>
            <table><thead><tr><th scope="col">Constituinte</th><th scope="col">Estado</th><th scope="col">Antes</th>
              <th scope="col">Depois</th><th scope="col">Variação</th></tr></thead>
              <tbody>{result.data.map(row => <tr key={row.ticker}><th scope="row">{row.ticker}</th>
                <td>{changeLabels[row.status]}</td><td>{number.format(Number(row.before))}%</td>
                <td>{number.format(Number(row.after))}%</td><td>{number.format(Number(row.change))} p.p.</td>
              </tr>)}</tbody></table>
          </div> : <p>Sem diferenças nos pesos reportados.</p>}</>}
    </details>}
  </>;
}

export function EtfDetails({symbol}: {symbol: string}) {
  return <section className="asset-etf" aria-label="Dados e composição do ETF">
    <h3>Dados e composição do ETF</h3>
    <FundComparison symbols={[symbol]} profile/>
  </section>;
}

export function CompareEtfs() {
  const [left, setLeft] = useState<Instrument>();
  const [right, setRight] = useState<Instrument>();
  const [symbols, setSymbols] = useState<string[]>();
  function select(set: (item?: Instrument) => void, item?: Instrument) {set(item); setSymbols(undefined);}
  return <details><summary>Comparar ETFs</summary>
    <fieldset><legend>Primeiro ETF</legend><TransactionInstrument selection={left} onSelect={item => select(setLeft, item)}/></fieldset>
    <fieldset><legend>Segundo ETF</legend><TransactionInstrument selection={right} onSelect={item => select(setRight, item)}/></fieldset>
    <button type="button" disabled={!left || !right || left.id === right.id}
      onClick={() => {if (left && right) setSymbols([left.id, right.id]);}}>Comparar ETFs selecionados</button>
    {symbols && <FundComparison symbols={symbols}/>}
  </details>;
}

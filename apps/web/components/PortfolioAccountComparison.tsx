'use client';

import {useEffect, useState} from 'react';
import {api} from './api';
import BenchmarkChart, {type BenchmarkSeries} from './BenchmarkChart';
import type {AccountOption} from './AccountSelect';

type IndexDay = {date: string; factor: string};
type ComparisonHistory = {end_of_day_twr_series?: IndexDay[];
  data: {date: string; missing_sessions?: string[]}[]; series?: {stale?: boolean}[]};

export default function PortfolioAccountComparison({accounts, account, currency, start, end, rows}: {
  accounts: AccountOption[]; account: string; currency: string; start: string; end: string; rows: BenchmarkSeries['rows'];
}) {
  const [selected, setSelected] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{key: string; history?: ComparisonHistory; error?: string}>();
  const key = selected + ':' + attempt;
  const options = accounts.filter(item => item.id !== account && !item.archived_at);
  const other = options.find(item => item.id === selected);
  useEffect(() => {
    if (!selected) return;
    const request = new AbortController();
    const query = new URLSearchParams({currency, start, end});
    api('portfolios/' + encodeURIComponent(selected) + '/history?' + query, {signal: request.signal})
      .then(history => {if (!request.signal.aborted) setResult({key, history});})
      .catch(error => {if (!request.signal.aborted) setResult({key, error: error.message});});
    return () => request.abort();
  }, [selected, currency, start, end, key]);
  if (!options.length || rows.length < 2) return null;
  const current = result?.key === key ? result : undefined;
  const otherHistory = current?.history;
  const gaps = new Set(otherHistory?.data.filter(row => row.missing_sessions?.length).map(row => row.date));
  const compared = (otherHistory?.end_of_day_twr_series ?? []).filter(row => !gaps.has(row.date))
    .map(row => ({date: row.date, value: Number(row.factor)}));
  const method = {method: 'Rentabilidade estimada ao fecho', dividends: 'Carteira de títulos · exclui caixa e dividendos'};
  const baseName = accounts.find(item => item.id === account)?.name ?? (account === 'aggregated' ? 'Aggregated' : 'Carteira atual');
  const extraName = other && other.name === baseName ? other.name + ' · comparação' : other?.name;
  return <details className="account-comparison">
    <summary>Comparar com outra carteira</summary>
    <label>Carteira a comparar · {currency}<select value={selected} onChange={event => {
      setSelected(event.target.value);
      setAttempt(value => value + 1);
    }}>
      <option value="">Escolher carteira</option>
      {options.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
    </select></label>
    {other && (!current ? <p role="status">A obter a segunda carteira…</p> :
      current.error ? <p role="alert">{current.error}{' '}
        <button type="button" onClick={() => setAttempt(value => value + 1)}>Tentar novamente</button></p> : <>
        <BenchmarkChart series={[{label: baseName, rows, ...method}, {label: extraName ?? selected, rows: compared, ...method}]}/>
        {otherHistory?.series?.some(item => item.stale) && <p className="muted">A carteira comparada inclui cotações em cache desatualizadas.</p>}
      </>)}
  </details>;
}

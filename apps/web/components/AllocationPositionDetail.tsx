'use client';

import {useEffect, useState} from 'react';
import {api} from './api';
import Chart from './Chart';
import ViewState from './ViewState';

const effects = [['change', 'Variação'], ['price', 'Preço'], ['fx', 'Câmbio'], ['movements', 'Operações'],
  ['unattributed', 'Diferença']] as const;
type Effect = (typeof effects)[number][0];
type Detail = {
  as_of: string; source: string; stale?: boolean;
  accounts: {account: string; name: string; quantity: string; weight: string; value: string | null}[];
  weights: {date: string; weight: string | null; coverage: 'complete' | 'carried' | 'missing' | 'empty';
    source_dates?: string[]; effects?: Record<Effect, string> | null}[];
};

const coverageNames = {complete: 'Completa', carried: 'Observação anterior', missing: 'Em falta', empty: 'Sem valor total'};
const percentage = new Intl.NumberFormat('pt-PT', {style: 'percent', maximumFractionDigits: 2});
const points = new Intl.NumberFormat('pt-PT', {maximumFractionDigits: 4, signDisplay: 'exceptZero'});
const quantity = new Intl.NumberFormat('pt-PT', {maximumFractionDigits: 8});

export default function AllocationPositionDetail({symbol, account, currency, asOf}: {
  symbol: string; account: string; currency: string; asOf: string;
}) {
  const [result, setResult] = useState<{data?: Detail; error?: string}>();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const days = new Date(asOf + 'T00:00:00Z');
    days.setUTCDate(days.getUTCDate() - 89);
    const query = new URLSearchParams({start: days.toISOString().slice(0, 10), end: asOf, currency});
    const path = 'portfolios/' + encodeURIComponent(account) + '/instruments/' + encodeURIComponent(symbol);
    const controller = new AbortController();
    api(path + '/allocation-detail?' + query, {signal: controller.signal})
      .then(data => {if (!controller.signal.aborted) setResult({data});})
      .catch(error => {if (!controller.signal.aborted) setResult({error: error.message});});
    return () => controller.abort();
  }, [account, asOf, attempt, currency, symbol]);
  if (!result) return <ViewState kind="loading" title="A obter pesos e exposição…"/>;
  if (result.error) return <ViewState kind="error" title="Detalhe indisponível"><p>{result.error}</p>
    <button type="button" onClick={() => {setResult(undefined); setAttempt(value => value + 1);}}>Tentar novamente</button>
  </ViewState>;
  const data = result.data!;
  const rows = data.weights.flatMap(row => row.weight === null ? [] : [{date: row.date, value: String(Number(row.weight) * 100)}]);
  const missing = data.weights.filter(row => row.weight === null).map(row => row.date);
  const amount = new Intl.NumberFormat('pt-PT', {style: 'currency', currency});
  return <section aria-label={'Detalhe da posição ' + symbol}>
    <p className="muted">{data.source} · Avaliação em <time dateTime={data.as_of}>{data.as_of}</time>
      {data.stale && ' · Cache desatualizada'}</p>
    {account === 'aggregated' && <>
      <h3>Exposição por conta</h3>
      {data.accounts.length ? <div className="market-table" role="region" aria-label="Exposição por conta" tabIndex={0}>
        <table><thead><tr><th scope="col">Conta</th><th scope="col">Quantidade</th>
          <th scope="col">Peso no ativo</th><th scope="col">Valor</th></tr></thead>
          <tbody>{data.accounts.map(row => <tr key={row.account}>
            <th scope="row">{row.name}</th><td>{quantity.format(Number(row.quantity))}</td>
            <td>{percentage.format(Number(row.weight))}</td>
            <td>{row.value === null ? 'Indisponível' : amount.format(Number(row.value))}</td>
          </tr>)}</tbody></table>
      </div> : <p>Sem posições abertas nesta data.</p>}
    </>}
    <h3>Histórico do peso na carteira</h3>
    <p className="muted">Peso da posição direta no valor dos títulos. A variação aplica preço, câmbio e operações por esta ordem, entre duas avaliações consecutivas com cobertura.</p>
    {rows.length ? <Chart rows={rows} field="value" currency="%" missingDates={missing} zoomable/> :
      <p>Sem avaliações completas neste intervalo.</p>}
    {data.weights.length > 0 && <details><summary>Datas e cobertura dos pesos</summary>
      <div className="market-table" role="region" aria-label="Pesos por data" tabIndex={0}>
        <table><thead><tr><th scope="col">Data</th><th scope="col">Peso</th><th scope="col">Cobertura</th>
          <th scope="col">Datas dos fechos</th>{effects.map(([key, label]) => <th key={key} scope="col">{label}</th>)}</tr></thead>
          <tbody>{[...data.weights].reverse().map(row => <tr key={row.date}>
            <th scope="row"><time dateTime={row.date}>{row.date}</time></th>
            <td>{row.weight === null ? '—' : percentage.format(Number(row.weight))}</td>
            <td>{coverageNames[row.coverage]}</td>
            <td>{row.source_dates?.join(' · ') || '—'}</td>
            {effects.map(([key]) => <td key={key}>{row.effects ? points.format(Number(row.effects[key]) * 100) + ' p.p.' : '—'}</td>)}
          </tr>)}</tbody></table>
      </div>
    </details>}
  </section>;
}

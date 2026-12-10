'use client';

import {useEffect, useState} from 'react';
import {api} from './api';
import ViewState from './ViewState';
import {sumDecimalAmounts} from './cashMovementTotals';

const columns = {price: 'Preço', fx: 'Câmbio', dividends: 'Dividendos líquidos', movements: 'Movimentos', total: 'Total'};
type Report = {assets: Record<string, Record<keyof typeof columns, string>>; known_total: string;
  observed_total: string | null; unattributed: string | null; source: string; stale?: boolean;
  missing_dates: string[]; carried_dates: string[]; unconverted_dividends: Record<string, string>};

export default function AllocationContributions({account, currency, start, end}: {
  account: string; currency: string; start?: string; end: string;
}) {
  const initial = new Date(end + 'T00:00:00Z');
  initial.setUTCDate(initial.getUTCDate() - 30);
  const earliest = new Date(Date.parse(end) - 366 * 86400000).toISOString().slice(0, 10);
  const [range, setRange] = useState({start: start ? (start < earliest ? earliest : start) : initial.toISOString().slice(0, 10), end});
  const [open, setOpen] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{key: string; data?: Report; error?: string}>();
  const query = new URLSearchParams({...range, currency});
  const key = account + ':' + query + ':' + attempt;
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    api('portfolios/' + encodeURIComponent(account) + '/allocation-contributions?' + new URLSearchParams({...range, currency}),
      {signal: controller.signal})
      .then(data => {if (!controller.signal.aborted) setResult({key, data});})
      .catch(error => {if (!controller.signal.aborted) setResult({key, error: error.message});});
    return () => controller.abort();
  }, [account, currency, key, open, range]);
  const current = result?.key === key ? result : undefined;
  const data = current?.data;
  const drivers = Object.entries(data?.assets ?? {}).map(([ticker, row]) => ({
    ticker, amount: [row.price, row.fx, row.dividends].reduce(sumDecimalAmounts, '0'),
  })).filter(item => Number(item.amount) !== 0)
    .sort((left, right) => Math.abs(Number(right.amount)) - Math.abs(Number(left.amount))).slice(0, 3);
  const money = (value: string | null, unit = currency) => value === null ? 'Indisponível' :
    new Intl.NumberFormat('pt-PT', {style: 'currency', currency: unit}).format(Number(value));
  return <details onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>Contribuição para a variação da carteira</summary>
    {open && <>
      <p className="muted">Variação entre fechos, acrescida dos dividendos líquidos registados. Os movimentos refletem mudanças de quantidade ao fecho.</p>
      <button type="button" onClick={() => setRange({start: new Date(Date.parse(end) - 7 * 86400000).toISOString().slice(0, 10), end})}>
        Últimos 7 dias
      </button>
      <form key={range.start + ':' + range.end} className="investment-filters" onSubmit={event => {
        event.preventDefault();
        const fields = new FormData(event.currentTarget);
        setRange({start: String(fields.get('start')), end: String(fields.get('end'))});
      }}>
        <label>Data inicial<input name="start" type="date" defaultValue={range.start} max={end} required/></label>
        <label>Data final<input name="end" type="date" defaultValue={range.end} max={end} required/></label>
        <button>Aplicar intervalo</button>
      </form>
      {!current ? <ViewState kind="loading" title="A calcular contribuições…"/> : current.error ?
        <ViewState kind="error" title="Contribuições indisponíveis"><p>{current.error}</p>
          <button type="button" onClick={() => setAttempt(value => value + 1)}>Tentar novamente</button>
        </ViewState> : data && <>
          <p className="muted">{data.source}{data.stale && ' · Cache desatualizada'}</p>
          {drivers.length > 0 && <section aria-label="Maiores contributos do período">
            <h3>Maiores contributos do período</h3>
            <p className="muted">Preço, câmbio e dividendos líquidos. Pode incluir cobertura parcial.</p>
            <ol className="overview-list">{drivers.map(item => <li key={item.ticker}>
              <strong>{item.ticker}</strong><span>{money(item.amount)}</span>
            </li>)}</ol>
          </section>}
          <dl className="performance-period-dates">
            <div><dt>Variação observada</dt><dd>{money(data.observed_total)}</dd></div>
            <div><dt>Total atribuído</dt><dd>{money(data.known_total)}</dd></div>
            <div><dt>Sem atribuição</dt><dd>{money(data.unattributed)}</dd></div>
          </dl>
          {data.unattributed !== null && <p className="muted">A parcela sem atribuição é a diferença entre a variação observada e o total atribuído, antes do arredondamento.</p>}
          {data.missing_dates.length > 0 && <p>Sessões sem contribuição calculável · {data.missing_dates.join(', ')}</p>}
          {data.carried_dates.length > 0 && <p>Datas com fecho ou FX anterior · {data.carried_dates.length}</p>}
          {Object.entries(data.unconverted_dividends).map(([unit, value]) => <p key={unit}>
            Dividendos sem FX correspondente · {money(value, unit)}
          </p>)}
          {Object.keys(data.assets).length ? <div className="market-table" role="region" aria-label="Contribuições por posição" tabIndex={0}>
            <table><thead><tr><th scope="col">Posição</th>{Object.values(columns).map(label => <th key={label} scope="col">{label}</th>)}</tr></thead>
              <tbody>{Object.entries(data.assets).sort(([, left], [, right]) => Math.abs(Number(right.total)) - Math.abs(Number(left.total)))
                .map(([ticker, row]) => <tr key={ticker}><th scope="row">{ticker}</th>
                {(Object.keys(columns) as (keyof typeof columns)[]).map(field => <td key={field}>{money(row[field])}</td>)}
              </tr>)}</tbody></table>
          </div> : <p>Sem contribuições calculáveis neste intervalo.</p>}
        </>}
    </>}
  </details>;
}

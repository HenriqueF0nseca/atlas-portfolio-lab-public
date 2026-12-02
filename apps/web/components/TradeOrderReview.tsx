'use client';

import {useEffect, useState} from 'react';
import {api} from './api';
import {chartAmount, chartDate} from './chartPresentation';

type ReviewRow = {id: string; version: number; side: 'BUY' | 'SELL'; quantity: string; price: string;
  currency: string; executed_at?: string | null};
type Review = {instrument_id: string; date: string; rows: ReviewRow[]};

function ReviewGroup({group, endpoint, saved}: {group: Review; endpoint: string; saved: () => void}) {
  const [rows, setRows] = useState(group.rows);
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  function move(index: number, direction: -1 | 1) {
    const ordered = rows.slice();
    const next = index + direction;
    [ordered[index], ordered[next]] = [ordered[next], ordered[index]];
    setRows(ordered);
    setTouched(false);
  }

  async function confirm() {
    if (busy || !touched) return;
    setBusy(true);
    setError('');
    try {
      await api(endpoint, {method: 'PUT', headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({instrument_id: group.instrument_id, date: group.date, ids: rows.map(row => row.id),
          versions: Object.fromEntries(rows.map(row => [row.id, row.version]))})});
      saved();
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return <details>
    <summary>Rever {group.instrument_id} · {group.date}</summary>
    <ol>{rows.map((row, index) => <li key={row.id}>
      {row.side === 'BUY' ? 'Compra' : 'Venda'} · {row.quantity} un. · {chartAmount(row.price, row.currency)}
      {' · '}{row.executed_at ? chartDate(Date.parse(row.executed_at), true, true) : 'Sem hora'}
      <div className="trade-order-controls">
        <button type="button" disabled={!index || busy} onClick={() => move(index, -1)} aria-label={'Subir operação ' + (index + 1)}>↑</button>
        <button type="button" disabled={index === rows.length - 1 || busy} onClick={() => move(index, 1)} aria-label={'Descer operação ' + (index + 1)}>↓</button>
      </div>
    </li>)}</ol>
    <label className="transaction-clear-time"><input type="checkbox" disabled={busy} checked={touched}
      onChange={event => setTouched(event.target.checked)}/>Confirmo que esta é a ordem de execução.</label>
    <button type="button" disabled={!touched || busy} onClick={confirm}>{busy ? 'A guardar…' : 'Guardar ordem'}</button>
    {error && <p role="alert">{error}</p>}
  </details>;
}

export default function TradeOrderReview({account, refresh, onSaved}: {account: string; refresh: number; onSaved: () => void}) {
  const endpoint = 'portfolios/' + encodeURIComponent(account) + '/trade-order-review';
  const [groups, setGroups] = useState<Review[]>([]);
  const [connectionError, setConnectionError] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    api(endpoint, {signal: controller.signal}).then(result => {
      if (!controller.signal.aborted && Array.isArray(result)) {
        setGroups(result);
        setConnectionError(false);
      }
    }).catch(() => {if (!controller.signal.aborted) setConnectionError(true);});
    return () => controller.abort();
  }, [endpoint, refresh]);
  if (connectionError) return <p role="status">Não foi possível verificar se há operações por ordenar.</p>;
  if (!groups.length) return null;
  return <section aria-label="Operações a rever">
    <h2>Operações a rever</h2>
    <p>Há compras e vendas do mesmo dia sem uma ordem verificável. Organiza cada lista da primeira operação para a última.</p>
    {groups.map(group => <ReviewGroup key={group.date + ':' + group.instrument_id + ':' + group.rows.map(row => row.version).join(',')}
      group={group} endpoint={endpoint} saved={onSaved}/>)}
  </section>;
}

'use client';

import Link from 'next/link';
import {useEffect, useState, type FormEvent} from 'react';
import {api} from './api';
import {chartDate} from './chartPresentation';
import {portfolioLink} from './portfolioLinks';

type Batch = {portfolio_id: string; request_id: string; imported_at: string; transactions: number; payments: number;
  reversed_at?: string | null; reversal_reason?: string | null};
type BatchHistory = {data: Batch[]; more: boolean};
type ReversalPreview = {allowed: boolean; reasons: string[]};
type BatchEntry = {id: string; kind: 'transaction' | 'dividend-payment'; status: 'active' | 'voided' | 'unavailable';
  instrument?: string | null; operation_date?: string | null; currency?: string | null; version?: number | null;
  side?: 'BUY' | 'SELL' | null};

function BatchEntries({batch, refresh}: {batch: Batch; refresh: number}) {
  const [open, setOpen] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<{key: string; data?: BatchEntry[]; error?: string}>();
  const path = 'portfolios/' + encodeURIComponent(batch.portfolio_id) + '/imports/' + encodeURIComponent(batch.request_id) + '/entries';
  const key = JSON.stringify([path, refresh, attempt]);
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    api(path, {signal: controller.signal})
      .then(({data}: {data: BatchEntry[]}) => {if (!controller.signal.aborted) setState({key, data});})
      .catch(error => {if (!controller.signal.aborted) setState({key, error: error.message});});
    return () => controller.abort();
  }, [key, open, path]);

  const current = state?.key === key ? state : undefined;
  return <details onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>Operações do lote</summary>
    {open && (!current ? <p role="status">A obter operações…</p> : current.error ? <>
      <p role="alert">{current.error}</p>
      <button type="button" onClick={() => setAttempt(value => value + 1)}>Tentar novamente</button>
    </> : current.data?.length ? <div className="table-scroll" role="region" aria-label="Operações do lote" tabIndex={0}>
      <table><thead><tr><th scope="col">Tipo</th><th scope="col">Ativo</th><th scope="col">Data</th>
        <th scope="col">Moeda</th><th scope="col">Versão</th><th scope="col">Estado</th></tr></thead>
        <tbody>{current.data.map(entry => <tr key={entry.id}>
          <th scope="row">{entry.kind === 'dividend-payment' ? 'Dividendo' : entry.side === 'BUY' ? 'Compra' :
            entry.side === 'SELL' ? 'Venda' : 'Transação'}</th>
          <td>{entry.instrument ? <Link href={portfolioLink('/instruments/' + encodeURIComponent(entry.instrument),
            batch.portfolio_id)}>{entry.instrument}</Link> : '—'}</td>
          <td>{entry.operation_date ? <time dateTime={entry.operation_date}>{chartDate(Date.parse(entry.operation_date), false, true)}</time> : '—'}</td>
          <td>{entry.currency ?? '—'}</td><td>{entry.version ?? '—'}</td>
          <td>{{active: 'Ativa', voided: 'Anulada', unavailable: 'Indisponível'}[entry.status]}</td>
        </tr>)}</tbody>
      </table>
    </div> : <p>Sem operações no lote.</p>)}
  </details>;
}

function BatchReversal({batch, onReversed}: {batch: Batch; onReversed: () => void}) {
  const [result, setResult] = useState<ReversalPreview>();
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [pending, setPending] = useState<'preview' | 'reversal'>();
  const path = 'portfolios/' + encodeURIComponent(batch.portfolio_id) + '/imports/' +
    encodeURIComponent(batch.request_id) + '/reversal';

  async function inspect() {
    setPending('preview');
    setResult(undefined);
    setError('');
    try {
      setResult(await api(path + '-preview'));
    } catch (failure) {
      setError((failure as Error).message);
    } finally {setPending(undefined);}
  }

  async function reverse(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || !result?.allowed || !reason.trim()) return;
    setPending('reversal');
    setError('');
    try {
      await api(path, {method: 'PUT', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({reason: reason.trim()})});
      onReversed();
    } catch (failure) {
      setError((failure as Error).message);
    } finally {setPending(undefined);}
  }

  if (batch.reversed_at) return <>
    <p>Anulado em <time dateTime={batch.reversed_at}>{chartDate(Date.parse(batch.reversed_at), true, true)}</time></p>
    <p>Motivo · {batch.reversal_reason}</p>
  </>;

  return <>
    <button type="button" disabled={Boolean(pending)} onClick={inspect}>{pending === 'preview' ? 'A verificar…' : 'Simular anulação'}</button>
    {error && <p role="alert">{error}</p>}
    {result && <div role="status">
      <p>{result.allowed ? 'Nenhum impedimento encontrado na simulação.' : 'A anulação ficaria bloqueada.'}</p>
      {result.reasons.length > 0 && <ul>{result.reasons.map(reason => <li key={reason}>{reason}</li>)}</ul>}
    </div>}
    {result?.allowed && <form onSubmit={reverse}>
      <label>Motivo da anulação <input required maxLength={240} value={reason}
        onChange={event => setReason(event.target.value)} disabled={Boolean(pending)}/></label>
      <button type="submit" disabled={Boolean(pending) || !reason.trim()}>
        {pending === 'reversal' ? 'A anular…' : 'Confirmar anulação'}
      </button>
    </form>}
  </>;
}

export default function ImportHistory({account, accounts, refresh, onReversed}: {
  account: string; accounts?: {id: string; name: string}[]; refresh: number; onReversed: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<{version: string; history?: BatchHistory; error?: string}>();
  const [reversedAccount, setReversedAccount] = useState<string>();
  const version = JSON.stringify([account, refresh, attempt]);

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    api('portfolios/' + encodeURIComponent(account) + '/imports', {signal: controller.signal})
      .then(history => {if (!controller.signal.aborted) setState({version, history});})
      .catch(error => {if (!controller.signal.aborted) setState({version, error: error.message});});
    return () => controller.abort();
  }, [account, open, version]);

  const history = state?.version === version ? state.history : undefined;
  const error = state?.version === version ? state.error : undefined;
  return <details className="panel import-history" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>Histórico de importações</summary>
    {open && reversedAccount === account && <p role="status">Anulação registada.</p>}
    {open && (error ? <><p role="alert">{error}</p>
      <button type="button" onClick={() => setAttempt(value => value + 1)}>Tentar novamente</button></> : !history ?
      <p role="status">A obter importações…</p> : history.data.length === 0 ? <p>Sem lotes registados.</p> : <>
      {history.more && <p>A mostrar os 50 lotes mais recentes.</p>}
      <ul>{history.data.map(batch => <li key={batch.portfolio_id + ':' + batch.request_id}>
        {account === 'aggregated' && <strong>{accounts?.find(item => item.id === batch.portfolio_id)?.name ?? batch.portfolio_id} · </strong>}
        <time dateTime={batch.imported_at}>{chartDate(Date.parse(batch.imported_at), true, true)}</time>
        <p>{batch.transactions} {batch.transactions === 1 ? 'transação' : 'transações'} · {' '}
          {batch.payments} {batch.payments === 1 ? 'pagamento' : 'pagamentos'}</p>
        <p>Lote <code>{batch.request_id}</code></p>
        <BatchEntries batch={batch} refresh={refresh}/>
        <BatchReversal batch={batch} onReversed={() => {
          setReversedAccount(account);
          onReversed();
        }}/>
      </li>)}</ul>
    </>)}
  </details>;
}

'use client';

import {useEffect, useState} from 'react';
import {api} from './api';
import {dividendDate, dividendDistributionLabel, dividendMoney, type DistributionType} from './DividendPresentation';

type Candidate = {event_key: string; date: string; payment_date: string | null; currency: string | null;
  amount_per_share: string | null; period?: string; distribution_type?: DistributionType; same_date: boolean; same_currency: boolean;
  eligible_quantity?: string; eligible_as_of?: string};
type Review = {
  payment: {id: string; portfolio_id: string; instrument_id: string; payment_date: string; currency: string; received_amount: string};
  state: 'linked' | 'review';
  candidates?: Candidate[];
  stale?: boolean;
  issue?: string;
  link?: {event_key: string; reviewer: string; matched_at: string; event: Candidate};
  revocation?: {revoked_at: string; reason: string} | null;
};

function ReviewPayment({row, hidden, onSaved}: {row: Review; hidden: boolean; onSaved: () => void}) {
  const [selected, setSelected] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const candidates = row.candidates ?? [];
  const candidate = candidates.find(item => item.event_key === selected);
  const payment = row.payment;
  const path = `portfolios/${encodeURIComponent(payment.portfolio_id)}/dividend-reconciliation/${encodeURIComponent(payment.id)}`;

  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !candidate) return;
    const reviewer = new FormData(event.currentTarget).get('reviewer');
    setError('');
    setBusy(true);
    try {
      await api(path,
        {method: 'PUT', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({event_key: selected, reviewer})});
      onSaved();
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function revoke(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !row.link) return;
    const reason = new FormData(event.currentTarget).get('reason');
    setError('');
    setBusy(true);
    try {
      await api(path + '/revoke', {method: 'POST', headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({event_key: row.link.event_key, matched_at: row.link.matched_at, reason})});
      setSelected('');
      onSaved();
    } catch (failure) {setError((failure as Error).message);}
    finally {setBusy(false);}
  }

  return <li>
    <h3>{payment.instrument_id} · {dividendDate(payment.payment_date)}</h3>
    <p>{dividendMoney(payment.received_amount, payment.currency, hidden)} · {row.issue ?? 'Associação confirmada'}</p>
    {row.link && <p>Evento de {dividendDate(row.link.event.date)} · Confirmado por {row.link.reviewer}
      {' em '}{dividendDate(row.link.matched_at.slice(0, 10))}</p>}
    {row.link && <details><summary>Desfazer associação</summary>
      <form onSubmit={revoke}><label>Motivo para desfazer<input name="reason" maxLength={240} required/></label>
        <button disabled={busy}>Devolver à fila de revisão</button></form>
    </details>}
    {row.revocation && !row.link && <p>Associação desfeita em {dividendDate(row.revocation.revoked_at.slice(0, 10))} · {row.revocation.reason}</p>}
    {row.state === 'review' && !row.stale && candidates.length > 0 && <form onSubmit={save}>
      <label>Evento declarado<select value={selected} onChange={event => setSelected(event.target.value)} required>
        <option value="">Selecionar evento</option>
        {candidates.map((item, index) => <option key={item.event_key + ':' + index} value={item.event_key}>
          Ex-dividendo {dividendDate(item.date)} · Pagamento {dividendDate(item.payment_date)}
          {' · '}{item.currency ?? 'Moeda em falta'}{!hidden && item.amount_per_share != null && ' · ' + item.amount_per_share + ' por ação'}
          {' · ' + dividendDistributionLabel(item.distribution_type, item.period)}
        </option>)}
      </select></label>
      <label>Responsável pela associação<input name="reviewer" maxLength={80} required/></label>
      {candidate && (!candidate.same_date || !candidate.same_currency) &&
        <p className="muted">{!candidate.same_date && 'Datas divergentes. '}{!candidate.same_currency && 'Moedas divergentes.'}</p>}
      {candidate?.eligible_quantity && <p className="muted">Quantidade elegível · {hidden ? '••••' : candidate.eligible_quantity}
        {candidate.eligible_as_of && <> · {dividendDate(candidate.eligible_as_of)}</>}</p>}
      <button disabled={busy || !selected}>{busy ? 'A guardar…' : 'Confirmar associação'}</button>
    </form>}
    {error && <p role="alert">{error}</p>}
  </li>;
}

export default function DividendReconciliation({account, year, hidden, refresh, onSaved}: {
  account: string; year: number; hidden: boolean; refresh: number; onSaved: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [result, setResult] = useState<Review[]>();
  const [error, setError] = useState('');
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    const query = new URLSearchParams({start: year + '-01-01'});
    if (year < new Date().getFullYear()) query.set('end', year + '-12-31');
    api(`portfolios/${encodeURIComponent(account)}/dividend-reconciliation?${query}`, {signal: controller.signal})
      .then(data => {if (!controller.signal.aborted) {setResult(data); setError('');}})
      .catch(failure => {if (!controller.signal.aborted) setError(failure.message);});
    return () => controller.abort();
  }, [open, account, year, refresh]);
  return <details className="dividend-payment-form" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>Reconciliação de pagamentos</summary>
    {error ? <p role="alert">{error}</p> : !result ? <p role="status">A consultar os eventos…</p> :
      result.length ? <ul className="cash-months">{result.map(row => <ReviewPayment key={row.payment.id} row={row} hidden={hidden}
        onSaved={onSaved}/>)}</ul> : <p>Sem pagamentos a rever neste período.</p>}
  </details>;
}

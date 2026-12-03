'use client';

import {useEffect, useState, type FormEvent} from 'react';
import {api} from './api';
import {dividendDate, dividendMoney} from './DividendPresentation';

export type EditablePayment = {id: string; portfolio_id: string; payment_date: string; currency: string;
  received_amount: string; withheld_tax: string | null; version?: number};
type Revision = {version: number; changed_at: string; reason: string; previous: EditablePayment; updated: EditablePayment};

export default function DividendPaymentCorrection({payment, onSaved}: {payment: EditablePayment; onSaved: () => void}) {
  const path = `portfolios/${encodeURIComponent(payment.portfolio_id)}/dividend-payments/${encodeURIComponent(payment.id)}`;
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [history, setHistory] = useState<{rows?: Revision[]; error?: string}>();
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    api(path + '/revisions', {signal: controller.signal})
      .then(rows => {if (!controller.signal.aborted) setHistory({rows});})
      .catch(failure => {if (!controller.signal.aborted) setHistory({error: failure.message});});
    return () => controller.abort();
  }, [open, path, payment.version]);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const fields = Object.fromEntries(new FormData(event.currentTarget));
    setError('');
    setBusy(true);
    try {
      await api(path, {method: 'PATCH', headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({...fields, currency: String(fields.currency).toUpperCase(),
          withheld_tax: fields.withheld_tax || null, version: payment.version ?? 1})});
      onSaved();
    } catch (failure) {setError((failure as Error).message);}
    finally {setBusy(false);}
  }

  function snapshot(row: EditablePayment) {
    return <>{dividendDate(row.payment_date)} · Líquido {dividendMoney(row.received_amount, row.currency, false)} · Retenção {' '}
      {row.withheld_tax == null ? 'desconhecida' : dividendMoney(row.withheld_tax, row.currency, false)}</>;
  }

  return <details onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>Corrigir pagamento</summary>
    {open && <>
      <p>Alterar a data ou a moeda devolve uma associação manual à fila de reconciliação.</p>
      <form key={payment.version ?? 1} onSubmit={save}>
        <label>Data corrigida<input name="payment_date" type="date" required defaultValue={payment.payment_date}/></label>
        <label>Moeda corrigida<input name="currency" pattern="[A-Za-z]{3}" maxLength={3} required defaultValue={payment.currency}/></label>
        <label>Líquido corrigido<input name="received_amount" type="number" inputMode="decimal" step="0.00000001" min="0.00000001"
          required defaultValue={payment.received_amount}/></label>
        <label>Retenção corrigida<input name="withheld_tax" type="number" inputMode="decimal" step="0.00000001" min="0" defaultValue={payment.withheld_tax ?? ''}/></label>
        <label>Motivo da correção<input name="reason" maxLength={240} required/></label>
        <button disabled={busy}>{busy ? 'A guardar…' : 'Guardar correção de dividendo'}</button>
      </form>
      {(error || history?.error) && <p role="alert">{error || history?.error}</p>}
      {!!history?.rows?.length && <section aria-label="Histórico de versões do dividendo"><h5>Histórico de versões</h5>
        <ol>{history.rows.map(row => <li key={row.version}>
          <p>{row.reason} · {dividendDate(row.changed_at.slice(0, 10))}</p>
          <p>{snapshot(row.previous)} → {snapshot(row.updated)}</p>
        </li>)}</ol></section>}
    </>}
  </details>;
}

'use client';

import {useEffect, useState, type FormEvent} from 'react';
import {api} from './api';
import {chartAmount, chartDate} from './chartPresentation';
import type {CashEntry} from './cashMovementTotals';

type Revision = {version: number; reason: string; changed_at: string; previous: CashEntry; updated: CashEntry};

export default function CashEntryCorrection({entry, onSaved}: {entry: CashEntry; onSaved: () => void}) {
  const path = 'cash-entries/' + encodeURIComponent(entry.id);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [history, setHistory] = useState<Revision[]>();
  const [historyError, setHistoryError] = useState('');
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    api(path + '/revisions', {signal: controller.signal})
      .then(data => {if (!controller.signal.aborted) {setHistory(data); setHistoryError('');}})
      .catch(failure => {if (!controller.signal.aborted) setHistoryError(failure.message);});
    return () => controller.abort();
  }, [open, path, entry.version]);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = new FormData(event.currentTarget);
    setError('');
    setBusy(true);
    try {
      await api(path, {method: 'PATCH', headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({...Object.fromEntries(form), version: entry.version ?? 1})});
      onSaved();
    } catch (failure) {setError((failure as Error).message);}
    finally {setBusy(false);}
  }

  return <details onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>Corrigir movimento</summary>
    {open && <>
      {entry.kind === 'TRANSFER' && <p>O valor e a data são atualizados na conta de origem e na de destino.</p>}
      <form key={entry.version ?? 1} onSubmit={save}>
        <label>Data corrigida<input type="date" name="date" defaultValue={entry.date} max={new Date().toISOString().slice(0, 10)} required/></label>
        <label>Valor corrigido<input type="number" inputMode="decimal" name="amount" defaultValue={entry.amount} required min="0.00000001" step="0.00000001"/></label>
        <label>Motivo da correção<input name="reason" required maxLength={240}/></label>
        <button disabled={busy}>{busy ? 'A guardar…' : 'Guardar correção de caixa'}</button>
      </form>
      {error && <p role="alert">{error}</p>}
      {historyError && <p role="alert">{historyError}</p>}
      {history?.length ? <section aria-label="Revisões de caixa">
        <h4>Histórico de correções</h4>
        <ol>{history.map(revision => <li key={revision.version}>
          <p><strong>{revision.reason}</strong> · <time dateTime={revision.changed_at}>{chartDate(Date.parse(revision.changed_at), true, true)}</time></p>
          <p>{revision.previous.date} · {chartAmount(revision.previous.amount, entry.currency)} → {' '}
            {revision.updated.date} · {chartAmount(revision.updated.amount, entry.currency)}</p>
        </li>)}</ol>
      </section> : null}
    </>}
  </details>;
}

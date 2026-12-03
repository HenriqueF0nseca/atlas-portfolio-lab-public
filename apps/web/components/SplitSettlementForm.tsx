'use client';

import {useRef, useState} from 'react';
import {api} from './api';
import type {Instrument} from './useInstrumentSearch';
import TransactionInstrument from './TransactionInstrument';

export default function SplitSettlementForm({account, onSaved}: {account: string; onSaved: () => void}) {
  const [asset, setAsset] = useState<Instrument>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{text: string; error: boolean}>();
  const request = useRef<{payload: string; id: string} | undefined>(undefined);

  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!asset || busy) return;
    const form = event.currentTarget;
    const payload = {...Object.fromEntries(new FormData(form)), instrument_id: asset.id, currency: asset.currency};
    const fingerprint = JSON.stringify([account, payload]);
    if (request.current?.payload !== fingerprint) request.current = {payload: fingerprint, id: crypto.randomUUID()};
    setBusy(true);
    setMessage(undefined);
    try {
      await api('portfolios/' + encodeURIComponent(account) + '/split-settlements', {
        method: 'POST', headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({...payload, request_id: request.current.id}),
      });
      request.current = undefined;
      form.reset();
      setAsset(undefined);
      setMessage({text: 'Liquidação registada.', error: false});
      onSaved();
    } catch (failure) {
      setMessage({text: (failure as Error).message, error: true});
    } finally {
      setBusy(false);
    }
  }

  return <details className="panel">
    <summary>Registar fração de reverse split</summary>
    <p className="muted">Indica a fração e o pagamento do extrato. A quantidade é ajustada na data do split e o caixa na data do pagamento.</p>
    <form onSubmit={save}>
      <TransactionInstrument selection={asset} onSelect={setAsset}/>
      <label>Data do reverse split<input name="split_date" type="date" required/></label>
      <label>Data do pagamento<input name="payment_date" type="date" required/></label>
      <label>Fração liquidada<input name="quantity" type="number" inputMode="decimal" min="0.00000001" max="0.99999999" step="0.00000001" required/></label>
      <label>Valor recebido{asset && ' · ' + asset.currency}<input name="amount" type="number" inputMode="decimal" min="0.00000001" step="0.00000001" required/></label>
      <label>Referência do evento<input name="reference" maxLength={160} required/></label>
      <button disabled={!asset || busy}>{busy ? 'A guardar…' : 'Guardar liquidação'}</button>
    </form>
    {message && <p role={message.error ? 'alert' : 'status'}>{message.text}</p>}
  </details>;
}

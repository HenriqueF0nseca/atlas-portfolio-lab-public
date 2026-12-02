'use client';

import {useRef, useState, type FormEvent} from 'react';
import {api} from './api';
import {chartAmount} from './chartPresentation';
import {sumDecimalAmounts, type CashConversion} from './cashMovementTotals';

export default function CashConversionReversal({conversion, onSaved}: {conversion: CashConversion; onSaved: () => void}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const request = useRef<{key: string; id: string} | undefined>(undefined);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const {date, reason} = Object.fromEntries(new FormData(event.currentTarget));
    const key = JSON.stringify([date, reason]);
    if (request.current?.key !== key) request.current = {key, id: crypto.randomUUID()};
    setBusy(true);
    setError('');
    try {
      await api('cash-conversions/' + encodeURIComponent(conversion.id) + '/reversal', {
        method: 'PUT', headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({date, reason, request_id: request.current.id}),
      });
      onSaved();
    } catch (failure) {setError((failure as Error).message);}
    finally {setBusy(false);}
  }

  if (conversion.reversal_date) return <p>Anulação · <time dateTime={conversion.reversal_date}>{conversion.reversal_date}</time>
    {' · '}{conversion.reversal_reason}</p>;

  return <details>
    <summary>Anular conversão</summary>
    <p>A origem recebe {chartAmount(sumDecimalAmounts(conversion.from_amount, conversion.fee), conversion.from_currency)},
      incluindo a comissão. O destino devolve {chartAmount(conversion.to_amount, conversion.to_currency)}.</p>
    <form onSubmit={save}>
      <label>Data da anulação<input name="date" type="date" min={conversion.date} max={new Date().toISOString().slice(0, 10)} required/></label>
      <label>Motivo da anulação<input name="reason" maxLength={240} required/></label>
      <button disabled={busy}>{busy ? 'A guardar…' : 'Registar anulação'}</button>
    </form>
    {error && <p role="alert">{error}</p>}
  </details>;
}

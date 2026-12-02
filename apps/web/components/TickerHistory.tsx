'use client';

import Link from 'next/link';
import {useEffect, useState} from 'react';
import {api} from './api';
import TransactionInstrument from './TransactionInstrument';
import type {Instrument} from './useInstrumentSearch';

type Change = {old_symbol: string; new_symbol: string; effective: string; source: string};
type History = {data: Change[]; current: string};

export default function TickerHistory({instrument, account, currency}: {instrument: Instrument; account?: string; currency?: string}) {
  const endpoint = 'instruments/' + encodeURIComponent(instrument.id) + '/ticker-history';
  const query = new URLSearchParams({...account && {account}, ...currency && {currency}});
  const [history, setHistory] = useState<History>();
  const [replacement, setReplacement] = useState<Instrument>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [readError, setReadError] = useState('');
  const [refresh, setRefresh] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    api(endpoint, {signal: controller.signal}).then(result => {
      if (!controller.signal.aborted) setHistory(result);
    }).catch(failure => {if (!controller.signal.aborted) setReadError(failure.message);});
    return () => controller.abort();
  }, [endpoint, refresh]);

  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !replacement) return;
    const form = event.currentTarget;
    const effective = new FormData(form).get('effective');
    setBusy(true);
    setError('');
    try {
      await api(endpoint, {method: 'POST', headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({new_symbol: replacement.id, effective})});
      form.reset();
      setReplacement(undefined);
      setRefresh(value => value + 1);
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return <section aria-label="Histórico de ticker">
    <h3>Histórico de ticker</h3>
    {readError ? <p role="alert">{readError}</p> : !history ? <p role="status">A obter o histórico…</p> :
      history.data.length ? <ul>{history.data.map(change => <li key={change.old_symbol}>
        <time dateTime={change.effective}>{change.effective}</time> · {change.old_symbol} → {change.new_symbol} · {change.source}
      </li>)}</ul> : <p>Sem mudanças confirmadas.</p>}
    {history && history.current !== instrument.id && <Link href={'/instruments/' + encodeURIComponent(history.current) + '?' + query}>
      Abrir ticker atual · {history.current}
    </Link>}
    {history?.current === instrument.id && instrument.isin && instrument.exchange === 'US' && <details>
      <summary>Confirmar mudança de ticker</summary>
      <p>A EODHD tem de confirmar a data da mudança. Os dois tickers têm de ter o mesmo ISIN e moeda.</p>
      <form onSubmit={save}>
        <TransactionInstrument selection={replacement} onSelect={setReplacement}/>
        <label>Data efetiva<input name="effective" type="date" required/></label>
        <button disabled={!replacement || busy}>{busy ? 'A confirmar…' : 'Confirmar mudança'}</button>
      </form>
      {error && <p role="alert">{error}</p>}
    </details>}
  </section>;
}

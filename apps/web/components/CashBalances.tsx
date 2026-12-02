'use client';

import {useEffect, useRef, useState} from 'react';
import Link from 'next/link';
import {api} from './api';
import {chartAmount} from './chartPresentation';
import {portfolioLink} from './portfolioLinks';
import {sumDecimalAmounts} from './cashMovementTotals';
import {fxPairLabel} from './displayCurrency';

type Balances = {
  data: {portfolio_id: string; account_name?: string; currency: string; balance: string | null; opening_date: string | null;
    last_reconciled_date?: string | null}[];
  statements: {portfolio_id: string; currency: string; date: string; observed: string;
    calculated: string | null; difference: string | null; review_from: string | null; account_name?: string}[];
  converted?: {value: string | null; currency: string; warning?: string; fx_date?: string;
    fx_rates?: {pair: string; date: string}[]};
};

function useBalances(account: string, asOf?: string, currency?: string, refresh = 0) {
  const query = new URLSearchParams();
  if (asOf) query.set('as_of', asOf);
  if (currency) query.set('currency', currency);
  const path = 'portfolios/' + encodeURIComponent(account) + '/cash-balances?' + query;
  const [result, setResult] = useState<{path: string; value?: Balances; error?: string}>();
  useEffect(() => {
    const controller = new AbortController();
    api(path, {signal: controller.signal})
      .then(value => {if (!controller.signal.aborted) setResult({path, value});})
      .catch(error => {if (!controller.signal.aborted) setResult({path, error: error.message});});
    return () => controller.abort();
  }, [path, refresh]);
  return result?.path === path ? result : undefined;
}

export function PortfolioWealth({account, asOf, value, currency, hidden, refresh}: {
  account: string; asOf: string; value: string; currency: string; hidden: boolean; refresh: number;
}) {
  const result = useBalances(account, asOf, currency, refresh);
  const converted = result?.value?.converted;
  const cash = converted?.value;
  const format = (amount: string) => hidden ? '••••' : chartAmount(amount, currency);
  return <section className="panel wealth-overview" aria-label="Composição do património">
    <div className="portfolio-section-heading"><h2>Património · {asOf}</h2>
      <Link className="portfolio-action" href={portfolioLink('/movements', account, currency)}>Ver caixa</Link></div>
    <dl>
      <div><dt>Títulos</dt><dd>{format(value)}</dd></div>
      <div><dt>Caixa</dt><dd>{cash == null ? '—' : format(cash)}</dd></div>
      <div><dt>Total</dt><dd>{cash == null ? '—' : format(sumDecimalAmounts(cash, value))}</dd></div>
    </dl>
    {!result && <p role="status">A obter saldos…</p>}
    {result?.error && <p role="alert">{result.error}</p>}
    {result?.value && cash == null && <p className="muted">{converted?.warning ?? 'Regista os saldos de abertura para calcular o património total.'}</p>}
    {converted?.fx_rates?.map(rate => <p className="muted" key={rate.pair}>Conversão de caixa · taxa {fxPairLabel(rate.pair)} de {rate.date}</p>)}
    {converted?.fx_date && !converted.fx_rates && <p className="muted">Conversão de caixa · taxa EUR/USD de {converted.fx_date}</p>}
  </section>;
}

export default function CashBalances({account, refresh, onSaved}: {account: string; refresh: number; onSaved: () => void}) {
  const result = useBalances(account, undefined, undefined, refresh);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{error: boolean; text: string}>();
  const submission = useRef<{fingerprint: string; id: string} | undefined>(undefined);
  const format = (amount: string | null, currency: string) => amount == null ? '—' : chartAmount(Number(amount), currency);

  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || account === 'aggregated') return;
    const form = event.currentTarget;
    const payload = Object.fromEntries(new FormData(form));
    payload.currency = String(payload.currency).toUpperCase();
    const fingerprint = JSON.stringify([account, payload]);
    if (submission.current?.fingerprint !== fingerprint) submission.current = {fingerprint, id: crypto.randomUUID()};
    setBusy(true);
    setMessage(undefined);
    try {
      await api('portfolios/' + encodeURIComponent(account) + '/cash-checkpoints', {
        method: 'POST', headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({...payload, request_id: submission.current.id}),
      });
      submission.current = undefined;
      form.reset();
      setMessage({error: false, text: 'Saldo guardado.'});
      onSaved();
    } catch (failure) {
      setMessage({error: true, text: (failure as Error).message});
    } finally {
      setBusy(false);
    }
  }

  return <section className="panel cash-balances">
    <h2>Saldos e reconciliação</h2>
    {result?.error && <p role="alert">{result.error}</p>}
    {!result && <p role="status">A obter saldos…</p>}
    {result?.value && <>
      {result.value.data.length ? <dl>{result.value.data.map(row => <div key={row.portfolio_id + ':' + row.currency}>
        <dt>{row.account_name && row.account_name + ' · '}{row.currency}{row.opening_date && ' · abertura em ' + row.opening_date}
          {row.last_reconciled_date && <> · última reconciliação em <time dateTime={row.last_reconciled_date}>{row.last_reconciled_date}</time></>}
        </dt>
        <dd>{row.balance == null ? 'Falta saldo de abertura' : format(row.balance, row.currency)}</dd>
      </div>)}</dl> : <p>Sem saldos de caixa registados.</p>}
      {result.value.statements.map(row => <section key={row.portfolio_id + ':' + row.currency + ':' + row.date}>
        <h3>Extrato · {row.account_name && row.account_name + ' · '}{row.currency} · {row.date}</h3>
        <dl>
          <div><dt>Saldo observado</dt><dd>{format(row.observed, row.currency)}</dd></div>
          <div><dt>Saldo calculado</dt><dd>{format(row.calculated, row.currency)}</dd></div>
          <div><dt>Diferença</dt><dd>{format(row.difference, row.currency)}</dd></div>
        </dl>
        {row.review_from && <p>Revê os movimentos entre {row.review_from} e {row.date}.</p>}
      </section>)}
    </>}
    {account === 'aggregated' ? <p>Seleciona uma conta para registar saldos ou extratos.</p> : <details>
      <summary>Registar saldo ou extrato</summary>
      <form onSubmit={save}>
        <label>Tipo de saldo<select name="kind">
          <option value="OPENING">Saldo de abertura</option><option value="STATEMENT">Saldo de fecho do extrato</option>
        </select></label>
        <label>Data do saldo<input type="date" name="date" required max={new Date().toISOString().slice(0, 10)}/></label>
        <label>Moeda do saldo<input name="currency" pattern="[A-Za-z]{3}" maxLength={3} required/></label>
        <label>Valor do saldo<input type="number" name="amount" step="0.00000001" required/></label>
        <p className="muted">O saldo de abertura precede os movimentos dessa data. O saldo do extrato inclui os movimentos do próprio dia.</p>
        <button disabled={busy}>{busy ? 'A guardar…' : 'Guardar saldo'}</button>
      </form>
      {message && <p role={message.error ? 'alert' : 'status'}>{message.text}</p>}
    </details>}
  </section>;
}

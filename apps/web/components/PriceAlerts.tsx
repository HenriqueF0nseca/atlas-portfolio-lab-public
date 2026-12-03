'use client';

import {useEffect, useRef, useState, type FormEvent} from 'react';
import {api} from './api';
import {chartDate} from './chartPresentation';
import {dividendMoney} from './DividendPresentation';
import {quoteSessionLabels} from './LiveQuote';

const directions = {above: 'Maior ou igual a', below: 'Menor ou igual a'} as const;
type Alert = {direction: keyof typeof directions; currency: string; threshold: string; met: boolean | null};
type Report = {status: keyof typeof states; market_status?: string; source?: string;
  observation?: {price: string; as_of: string}; alerts: Alert[]};

const states = {
  available: 'Verificação com a última observação do fornecedor.',
  last_close: 'Verificação com a cotação do último fecho.',
  unavailable: 'Sem cotação para verificar o limite.',
  delayed: 'Cotação atrasada ou em cache desatualizada.',
  no_confirmed_session: 'Sem observação recente numa sessão confirmada.',
  empty: 'Sem limites guardados para este ativo.',
};

export default function PriceAlerts({id, currency}: {id: string; currency: string}) {
  const [open, setOpen] = useState(false);
  const [version, setVersion] = useState(0);
  const [report, setReport] = useState<Report>();
  const [error, setError] = useState('');
  const [checking, setChecking] = useState(false);
  const [saving, setSaving] = useState(false);
  const pendingWrite = useRef(false);
  const path = 'price-alerts/' + encodeURIComponent(id);
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    setChecking(true);
    setReport(undefined);
    setError('');
    api(path + '/check', {signal: controller.signal})
      .then(data => {if (!controller.signal.aborted) setReport(data);})
      .catch(error => {if (!controller.signal.aborted) setError(error.message);})
      .finally(() => {if (!controller.signal.aborted) setChecking(false);});
    return () => controller.abort();
  }, [open, path, version]);

  async function save(direction: string, method: 'PUT' | 'DELETE', threshold?: string) {
    if (pendingWrite.current) return;
    pendingWrite.current = true;
    setSaving(true);
    setError('');
    try {
      await api(path + '/' + encodeURIComponent(direction), method === 'DELETE' ? {method} : {
        method, headers: {'Content-Type': 'application/json'}, body: JSON.stringify({threshold}),
      });
      setVersion(n => n + 1);
    } catch (error) {
      setError((error as Error).message);
    } finally {
      setSaving(false);
      pendingWrite.current = false;
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    void save(String(data.get('direction')), 'PUT', String(data.get('threshold')));
  }

  const quote = report?.observation;
  const market = report?.market_status && quoteSessionLabels[report.market_status];
  return <details onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>Alertas de preço</summary>
    {open && <>
      <p className="muted">Os limites são verificados ao abrir este painel ou ao pedir uma atualização.</p>
      <form onSubmit={submit}>
        <label>Condição<select name="direction">{Object.entries(directions).map(([key, label]) =>
          <option key={key} value={key}>{label}</option>)}</select></label>
        <label>Preço-alvo em {currency}<input name="threshold" type="number" inputMode="decimal" min="0.00000001" step="0.00000001" required/></label>
        <button disabled={saving}>Guardar limite de preço</button>
      </form>
      {error && <p role="alert">{error}</p>}
      {checking && <p role="status">A verificar cotações…</p>}
      {report && <>
        <p role="status">{states[report.status]}</p>
        {market && <p className="muted">{market}</p>}
        {quote && <p>{dividendMoney(quote.price, currency, false)} · {chartDate(Date.parse(quote.as_of), true, true)} · {report.source}</p>}
        {report.alerts.length > 0 && <ul>{report.alerts.map(alert => <li key={alert.direction}>
          <p>{directions[alert.direction]} {dividendMoney(alert.threshold, alert.currency, false)}</p>
          {alert.currency !== currency ? <p>Guarda novamente o limite na moeda atual da listagem.</p> : alert.met !== null &&
            <p>{alert.met ? 'Limite atingido na observação.' : 'Limite por atingir na observação.'}</p>}
          <button type="button" disabled={saving} aria-label={'Remover limite ' + directions[alert.direction]}
            onClick={() => void save(alert.direction, 'DELETE')}>Remover limite</button>
        </li>)}</ul>}
      </>}
      <button type="button" disabled={checking || saving} onClick={() => setVersion(n => n + 1)}>Verificar cotações</button>
    </>}
  </details>;
}

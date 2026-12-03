'use client';

import {useEffect, useRef, useState, type FormEvent} from 'react';
import {api} from './api';
import {dividendDate, dividendMoney} from './DividendPresentation';
import PageHeading from './PageHeading';
import {usePageQuery} from './usePageQuery';

const types = {real_estate: 'Imóvel', private_asset: 'Ativo privado', custom_asset: 'Bem personalizado', liability: 'Dívida'} as const;
type Asset = {id: string; name: string; kind: keyof typeof types; currency: string;
  valuation: {date: string; amount: string; source: 'manual'} | null};
type Wealth = {assets: Asset[]; totals: Record<string, {assets: string; liabilities: string; net: string | null; missing: number}>};
const amount = (value: string, currency: string) => dividendMoney(value, currency, false);

function ValuationForm({asset, day, onSaved}: {asset: Asset; day: string; onSaved: () => void}) {
  const [status, setStatus] = useState<{error: boolean; message: string}>();
  const [busy, setBusy] = useState(false);
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const values = new FormData(event.currentTarget);
    setBusy(true);
    setStatus(undefined);
    try {
      await api(`manual-wealth/assets/${encodeURIComponent(asset.id)}/valuations/${encodeURIComponent(String(values.get('date')))}`,
        {method: 'PUT', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({amount: values.get('amount')})});
      setStatus({error: false, message: 'Avaliação manual guardada.'});
      onSaved();
    } catch (error) {
      setStatus({error: true, message: (error as Error).message});
    } finally {
      setBusy(false);
    }
  }
  return <details><summary>Registar avaliação</summary>
    <form onSubmit={save}>
      <label>Data da avaliação<input name="date" type="date" defaultValue={day} max={new Date().toISOString().slice(0, 10)} required/></label>
      <label>Valor em {asset.currency}<input name="amount" type="number" inputMode="decimal" min="0" step="0.00000001" required/></label>
      <p className="muted">Guardar na mesma data atualiza a avaliação desse dia.</p>
      <button disabled={busy}>{busy ? 'A guardar…' : 'Guardar avaliação'}</button>
    </form>
    {status && <p role={status.error ? 'alert' : 'status'}>{status.message}</p>}
  </details>;
}

export default function ManualWealth() {
  const {query, update} = usePageQuery();
  const today = new Date().toISOString().slice(0, 10);
  const requested = query.get('as_of') ?? '';
  const day = /^\d{4}-\d{2}-\d{2}$/.test(requested) ? requested : today;
  const [result, setResult] = useState<{day: string; data?: Wealth; error?: string}>();
  const [attempt, setAttempt] = useState(0);
  const [status, setStatus] = useState<{error: boolean; message: string}>();
  const [busy, setBusy] = useState(false);
  const pending = useRef<{key: string; id: string} | undefined>(undefined);
  const refresh = () => setAttempt(value => value + 1);
  useEffect(() => {
    const controller = new AbortController();
    api(`manual-wealth?as_of=${encodeURIComponent(day)}`, {signal: controller.signal})
      .then(data => {if (!controller.signal.aborted) setResult({day, data});})
      .catch(error => {if (!controller.signal.aborted) setResult({day, error: error.message});});
    return () => controller.abort();
  }, [day, attempt]);

  async function addAsset(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = event.currentTarget;
    const input = Object.fromEntries(new FormData(form));
    input.currency = String(input.currency).toUpperCase();
    const key = JSON.stringify(input);
    if (pending.current?.key !== key) pending.current = {key, id: crypto.randomUUID()};
    setBusy(true);
    setStatus(undefined);
    try {
      await api('manual-wealth/assets', {method: 'POST', headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({...input, id: pending.current.id})});
      pending.current = undefined;
      form.reset();
      setStatus({error: false, message: 'Ativo guardado.'});
      refresh();
    } catch (error) {
      setStatus({error: true, message: (error as Error).message});
    } finally {
      setBusy(false);
    }
  }

  const current = result?.day === day ? result : undefined;
  return <>
    <PageHeading title="Património manual" back="/portfolio"/>
    <section className="panel">
      <h2>Ativos e dívidas</h2>
      <p className="muted">Avaliações introduzidas por ti. Cada ativo usa a última avaliação registada até à data escolhida.</p>
      <label>Data do património<input type="date" value={day} max={today} onChange={event => update({as_of: event.target.value || undefined})}/></label>
      <details><summary>Adicionar ativo ou dívida</summary>
        <form onSubmit={addAsset}>
          <label>Nome<input name="name" maxLength={100} required/></label>
          <label>Tipo<select name="kind">{Object.entries(types).map(([kind, label]) => <option key={kind} value={kind}>{label}</option>)}</select></label>
          <label>Moeda<input name="currency" pattern="[A-Za-z]{3}" maxLength={3} defaultValue="EUR" required/></label>
          <button disabled={busy}>{busy ? 'A guardar…' : 'Adicionar'}</button>
        </form>
        {status && <p role={status.error ? 'alert' : 'status'}>{status.message}</p>}
      </details>
      {!current ? <p role="status">A obter avaliações…</p> : current.error ?
        <><p role="alert">{current.error}</p><button onClick={refresh}>Tentar novamente</button></> : current.data && <>
          {current.data.assets.length ? <>
            <div className="market-table" role="region" tabIndex={0} aria-label="Património manual por moeda">
              <table><thead><tr><th scope="col">Moeda</th><th scope="col">Ativos avaliados</th><th scope="col">Dívidas avaliadas</th>
                <th scope="col">Líquido</th><th scope="col">Sem avaliação</th></tr></thead>
                <tbody>{Object.entries(current.data.totals).sort().map(([unit, total]) => <tr key={unit}><th scope="row">{unit}</th>
                  <td>{amount(total.assets, unit)}</td><td>{amount(total.liabilities, unit)}</td>
                  <td>{total.net == null ? 'Indisponível' : amount(total.net, unit)}</td><td>{total.missing}</td></tr>)}</tbody>
              </table></div>
            <ul className="cash-months">{current.data.assets.map(asset => <li key={asset.id}>
              <h3>{asset.name}</h3><p>{types[asset.kind]} · {asset.currency}</p>
              {asset.valuation ? <p>{amount(asset.valuation.amount, asset.currency)} · Avaliação manual em {dividendDate(asset.valuation.date)}</p> :
                <p>Sem avaliação nesta data.</p>}
              <ValuationForm key={asset.id + ':' + day} asset={asset} day={day} onSaved={refresh}/>
            </li>)}</ul>
          </> : <p>Sem ativos ou dívidas registados.</p>}
        </>}
    </section>
  </>;
}

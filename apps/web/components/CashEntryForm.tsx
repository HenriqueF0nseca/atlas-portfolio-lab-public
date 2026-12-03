'use client';

import {useEffect, useId, useRef, useState} from 'react';
import {api, ApiError} from './api';
import type {CashEntry} from './cashMovementTotals';
type MovementKind = CashEntry['kind'] | 'FX';

export default function CashEntryForm({account, onSaved}: {account: string; onSaved: () => void}) {
  const [kind, setKind] = useState<MovementKind>('DEPOSIT');
  const [accounts, setAccounts] = useState<{id: string; name: string; archived_at?: string | null}[]>();
  const [status, setStatus] = useState<{text: string; error?: boolean}>();
  const [busy, setBusy] = useState(false);
  const [issues, setIssues] = useState<Record<string, string>>({});
  const formRef = useRef<HTMLFormElement>(null);
  const issueId = useId();
  const issueProps = (name: string) => issues[name]
    ? {'aria-invalid': true as const, 'aria-describedby': issueId + '-' + name} : {};
  const pending = useRef(false);
  const request = useRef<{payload: string; id: string} | null>(null);
  useEffect(() => {
    let active = true;
    api('portfolios').then(rows => {if (active) setAccounts(rows);})
      .catch(error => {if (active) setStatus({text: error.message, error: true});});
    return () => {active = false;};
  }, []);

  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending.current) return;
    const form = event.currentTarget;
    setIssues({});
    setStatus(undefined);
    const fields = new FormData(form);
    const common = {date: fields.get('date'), from_portfolio_id: fields.get('from_portfolio_id'),
      to_portfolio_id: fields.get('to_portfolio_id')};
    const payload = kind === 'FX' ? {...common, from_currency: fields.get('from_currency'), to_currency: fields.get('to_currency'),
      from_amount: fields.get('from_amount'), to_amount: fields.get('to_amount'), fee: fields.get('fee')} :
      {...common, kind, amount: fields.get('amount'), currency: fields.get('currency')};
    if ((kind === 'TRANSFER' || kind === 'FX') && common.from_portfolio_id === common.to_portfolio_id) {
      setIssues({to_portfolio_id: 'Escolhe uma conta de destino diferente da conta de origem.'});
      return;
    }
    if (kind === 'FX' && fields.get('from_currency') === fields.get('to_currency')) {
      setIssues({to_currency: 'Escolhe uma moeda de destino diferente da moeda de origem.'});
      return;
    }
    const fingerprint = JSON.stringify([kind, payload]);
    if (request.current?.payload !== fingerprint) request.current = {payload: fingerprint, id: crypto.randomUUID()};
    pending.current = true;
    setBusy(true);
    setStatus(undefined);
    try {
      await api(kind === 'FX' ? 'cash-conversions' : 'cash-entries', {method: 'POST', headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({...payload, request_id: request.current.id})});
      request.current = null;
      form.reset();
      setStatus({text: 'Movimento guardado.'});
      onSaved();
    } catch (error) {
      const fields = error instanceof ApiError ? error.validation.flatMap(({loc, msg}) => {
        const name = String(loc.at(-1));
        return form.elements.namedItem(name) ? [[name, msg]] : [];
      }) : [];
      if (fields.length) setIssues(Object.fromEntries(fields));
      else setStatus({text: (error as Error).message, error: true});
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  const accountOptions = <><option value="">Selecionar conta</option>
    {accounts?.filter(row => !row.archived_at || row.id === account).map(row => <option key={row.id} value={row.id}>{row.name}</option>)}</>;

  return <details className="panel">
    <summary>Registar movimento de caixa</summary>
    <p className="muted">Registo manual de depósitos, levantamentos, transferências e conversões já efetuadas.</p>
    {Object.keys(issues).length > 0 && <section aria-label="Campos a corrigir">
      <ul className="transaction-errors">{Object.entries(issues).map(([name, message]) => <li key={name}>
        <button type="button" id={issueId + '-' + name} onClick={() => {
          const field = formRef.current?.elements.namedItem(name);
          if (field instanceof HTMLElement) field.focus();
        }}>{message}</button>
      </li>)}</ul>
    </section>}
    {!accounts ? !status && <p role="status">A obter contas…</p> : <form ref={formRef} onSubmit={save} onChange={() => setIssues({})} onReset={() => {
      setStatus(undefined);
      setIssues({});
      request.current = null;
    }}>
      <label>Tipo<select value={kind} onChange={event => setKind(event.target.value as MovementKind)}>
        <option value="DEPOSIT">Depósito</option><option value="WITHDRAWAL">Levantamento</option><option value="TRANSFER">Transferência</option>
        <option value="FX">Conversão de moeda</option>
      </select></label>
      <label>Data<input type="date" name="date" required {...issueProps('date')}/></label>
      {kind !== 'DEPOSIT' && <label>Conta de origem<select key="from" name="from_portfolio_id" required defaultValue={account === 'aggregated' ? '' : account} {...issueProps('from_portfolio_id')}>{accountOptions}</select></label>}
      {kind !== 'WITHDRAWAL' && <label>Conta de destino<select key="to" name="to_portfolio_id" required defaultValue={kind === 'DEPOSIT' && account !== 'aggregated' ? account : ''} {...issueProps('to_portfolio_id')}>{accountOptions}</select></label>}
      {kind === 'FX' ? <>
        <label>Montante enviado<input name="from_amount" type="number" inputMode="decimal" min="0.00000001" step="0.00000001" required {...issueProps('from_amount')}/></label>
        <label>Moeda de origem<input name="from_currency" pattern="[A-Z]{3}" maxLength={3} required {...issueProps('from_currency')}/></label>
        <label>Montante recebido<input name="to_amount" type="number" inputMode="decimal" min="0.00000001" step="0.00000001" required {...issueProps('to_amount')}/></label>
        <label>Moeda de destino<input name="to_currency" pattern="[A-Z]{3}" maxLength={3} required {...issueProps('to_currency')}/></label>
        <label>Comissão na moeda de origem<input name="fee" type="number" inputMode="decimal" min="0" step="0.00000001" defaultValue="0" required {...issueProps('fee')}/></label>
      </> : <>
        <label>Montante<input name="amount" type="number" inputMode="decimal" min="0.00000001" step="any" required {...issueProps('amount')}/></label>
        <label>Moeda<input name="currency" pattern="[A-Z]{3}" maxLength={3} required {...issueProps('currency')}/></label>
      </>}
      <button disabled={busy || !accounts?.length}>{busy ? 'A guardar…' : 'Guardar movimento'}</button>
      <button type="reset" disabled={busy}>Limpar movimento</button>
    </form>}
    {status && <p role={status.error ? 'alert' : 'status'}>{status.text}</p>}
  </details>;
}

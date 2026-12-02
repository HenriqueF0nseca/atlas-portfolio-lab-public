'use client';

import {useEffect, useState} from 'react';
import {api} from './api';
import {chartAmount} from './chartPresentation';
import {usePageQuery} from './usePageQuery';

const kinds = {BUY: 'Compra', SELL: 'Venda', FEE: 'Comissão', DIVIDEND: 'Dividendo', DEPOSIT: 'Depósito',
  WITHDRAWAL: 'Levantamento', TRANSFER: 'Transferência', CONVERSION: 'Conversão',
  CONVERSION_REVERSAL: 'Anulação de conversão', SPLIT_SETTLEMENT: 'Fração liquidada'};
const statuses = {calculated: 'Saldo calculado', reconciled: 'Saldo reconciliado',
  missing_opening: 'Abertura por confirmar', difference: 'Diferenças no período'};
type Movement = {source_id: string; instrument_id?: string | null; date: string; kind: keyof typeof kinds;
  amount: string; daily_balance: string | null; difference: string | null};
type AccountStatement = {portfolio_id: string; account_name?: string; currency: string;
  last_reconciled_date?: string | null;
  opening_balance: string | null; closing_balance: string | null; status: keyof typeof statuses; movements: Movement[];
  reconciliation: {date: string; review_from: string; difference: string; movement_id: string | null}[]};

function balance(value: string | null, currency: string, signed = false) {
  return value == null ? '—' : chartAmount(value, currency, {maximumFractionDigits: 8, signDisplay: signed ? 'exceptZero' : 'auto'});
}

export default function CashStatement({account, refresh}: {account: string; refresh: number}) {
  const {query, update} = usePageQuery();
  const today = new Date().toISOString().slice(0, 10);
  const start = query.get('cashFrom') || today.slice(0, 4) + '-01-01';
  const end = query.get('cashTo') || today;
  const selected = query.get('cashKind') ?? '';
  const kind = Object.hasOwn(kinds, selected) ? selected : '';
  const [open, setOpen] = useState(() => ['cashFrom', 'cashTo', 'cashKind'].some(key => query.has(key)));
  const [retry, setRetry] = useState(0);
  const [result, setResult] = useState<{key: string; groups?: AccountStatement[]; error?: string}>();
  const params = new URLSearchParams({start, end});
  if (kind) params.set('kind', kind);
  const path = 'portfolios/' + encodeURIComponent(account) + '/cash-statement?' + params;
  const valid = /^\d{4}-\d{2}-\d{2}$/.test(start) && /^\d{4}-\d{2}-\d{2}$/.test(end) && start <= end && end <= today;
  const key = JSON.stringify([path, refresh, retry]);
  useEffect(() => {
    if (!open || !valid) return;
    const controller = new AbortController();
    api(path, {signal: controller.signal})
      .then(response => {if (!controller.signal.aborted) setResult({key, groups: response.data});})
      .catch(error => {if (!controller.signal.aborted) setResult({key, error: error.message});});
    return () => controller.abort();
  }, [open, valid, key, path]);

  const current = result?.key === key ? result : undefined;
  return <section className="panel" aria-label="Extrato de caixa">
    <details open={open} onToggle={event => setOpen(event.currentTarget.open)}>
      <summary>Extrato de caixa</summary>
      {open && <>
        <div className="portfolio-ledger-filters">
          <label>Data inicial<input type="date" max={today} value={start} onChange={event => update({cashFrom: event.target.value})}/></label>
          <label>Data final<input type="date" max={today} value={end} onChange={event => update({cashTo: event.target.value})}/></label>
          <label>Tipo de movimento<select value={kind} onChange={event => update({cashKind: event.target.value})}>
            <option value="">Todos</option>{Object.entries(kinds).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select></label>
        </div>
        {!valid ? <p role="alert">Escolhe um intervalo válido até hoje.</p> : !current ? <p role="status">A obter extrato…</p> : current.error ?
          <><p role="alert">{current.error}</p><button type="button" onClick={() => setRetry(value => value + 1)}>Tentar novamente</button></> :
          current.groups?.length ? <>
            <a download href={'/api/v1/' + path + '&format=csv'}>Descarregar extrato CSV</a>
            {kind && <p>Os saldos incluem todos os movimentos do intervalo.</p>}
            {current.groups.map(group => <section key={group.portfolio_id + ':' + group.currency}>
              <h2>{group.account_name ? group.account_name + ' · ' : ''}{group.currency}</h2>
              <p>{statuses[group.status]}</p>
              {group.last_reconciled_date && <p>Última reconciliação · {' '}
                <time dateTime={group.last_reconciled_date}>{group.last_reconciled_date}</time></p>}
              <dl className="cash-annual">
                <div><dt>Saldo inicial</dt><dd>{balance(group.opening_balance, group.currency)}</dd></div>
                <div><dt>Saldo final</dt><dd>{balance(group.closing_balance, group.currency)}</dd></div>
              </dl>
              {group.movements.length > 0 ? <div className="market-table" role="region" aria-label={'Movimentos em ' + group.currency} tabIndex={0}><table>
                <thead><tr><th scope="col">Data</th><th scope="col">Movimento</th><th scope="col">Valor</th><th scope="col">Saldo ao fecho do dia</th></tr></thead>
                <tbody>{group.movements.map((row, index) => <tr key={row.kind + ':' + row.source_id + ':' + index}>
                  <td><time dateTime={row.date}>{row.date}</time></td>
                  <th scope="row">{kinds[row.kind]}{row.instrument_id && ' · ' + row.instrument_id}
                    {row.difference && <p>Diferença no extrato · {balance(row.difference, group.currency, true)}</p>}
                  </th>
                  <td>{balance(row.amount, group.currency, true)}</td><td>{balance(row.daily_balance, group.currency)}</td>
                </tr>)}</tbody>
              </table></div> : <p>Sem movimentos para estes filtros.</p>}
              {group.reconciliation.length > 0 && <ul>{group.reconciliation.map((row, index) => <li key={row.date + ':' + index}>
                Diferença de {balance(row.difference, group.currency, true)} no extrato de {row.date}. {' '}
                {row.movement_id ? 'Rever o movimento do dia.' : `Rever o intervalo de ${row.review_from} a ${row.date}.`}
              </li>)}</ul>}
            </section>)}
          </> : <p>Sem dados de caixa no intervalo.</p>}
      </>}
    </details>
  </section>;
}

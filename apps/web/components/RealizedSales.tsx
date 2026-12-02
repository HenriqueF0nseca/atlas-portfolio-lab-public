'use client';

import Link from 'next/link';
import {useEffect, useState} from 'react';
import {api} from './api';
import {chartAmount, chartDate} from './chartPresentation';
import type {AccountOption} from './AccountSelect';

type Sale = {id: string; portfolio_id: string; instrument_id: string; date: string; cost_as_of: string;
  currency: string; cost_basis: string; fees?: string; net_proceeds: string; gain: string};

export default function RealizedSales({account, accounts, start, end, refresh, initialOpen, ticker}: {
  account: string; accounts?: AccountOption[]; start: string | null; end: string | null; refresh: number;
  initialOpen: boolean; ticker: string | null;
}) {
  const [open, setOpen] = useState(initialOpen);
  const [retry, setRetry] = useState(0);
  const [result, setResult] = useState<{version: string; rows?: Sale[]; error?: string}>();
  const params = new URLSearchParams();
  if (start) params.set('start', start);
  if (end) params.set('end', end);
  const path = 'portfolios/' + encodeURIComponent(account) + '/realized-sales' + (params.size ? '?' + params : '');
  const version = JSON.stringify([path, refresh, retry]);

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    api(path, {signal: controller.signal}).then(data => {
      if (!controller.signal.aborted) setResult({version, rows: data.data});
    }).catch(error => {if (!controller.signal.aborted) setResult({version, error: error.message});});
    return () => controller.abort();
  }, [open, path, version]);

  const current = result?.version === version ? result : undefined;
  const term = ticker?.trim().toUpperCase();
  const sales = current?.rows?.filter(row => !term || row.instrument_id.toUpperCase().includes(term));
  return <details className="panel" id="vendas" open={open} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>Ganhos realizados por venda</summary>
    {open && (!current ? <p role="status">A obter vendas…</p> : current.error ? <>
      <p role="alert">{current.error}</p>
      <button type="button" onClick={() => setRetry(value => value + 1)}>Tentar novamente</button>
    </> : sales?.length ? <>
      <p>Custo médio ponderado por conta. Valores na moeda da venda.</p>
      <div className="market-table" role="region" aria-label="Ganhos realizados por venda" tabIndex={0}><table>
        <thead><tr><th scope="col">Ativo</th>{account === 'aggregated' && <th scope="col">Conta</th>}
          <th scope="col">Data da venda</th><th scope="col">Data do custo aplicado</th>
          <th scope="col">Custo aplicado</th><th scope="col">Comissões</th>
          <th scope="col">Valor líquido</th><th scope="col">Ganho realizado</th></tr></thead>
        <tbody>{sales.map(row => <tr key={row.id}>
          <th scope="row"><Link href={'/instruments/' + encodeURIComponent(row.instrument_id) + '?account=' +
            encodeURIComponent(row.portfolio_id)}>{row.instrument_id}</Link></th>
          {account === 'aggregated' && <td>{accounts?.find(item => item.id === row.portfolio_id)?.name ?? row.portfolio_id}</td>}
          <td><time dateTime={row.date}>{chartDate(Date.parse(row.date))}</time></td>
          <td><time dateTime={row.cost_as_of}>{chartDate(Date.parse(row.cost_as_of))}</time></td>
          <td>{chartAmount(row.cost_basis, row.currency)}</td>
          <td>{row.fees === undefined ? '—' : chartAmount(row.fees, row.currency)}</td>
          <td>{chartAmount(row.net_proceeds, row.currency)}</td>
          <td>{chartAmount(row.gain, row.currency, {signDisplay: 'exceptZero'})}</td>
        </tr>)}</tbody>
      </table></div>
    </> : <p>Sem vendas no período.</p>)}
  </details>;
}

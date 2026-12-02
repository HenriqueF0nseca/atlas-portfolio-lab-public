'use client';

import Link from 'next/link';
import {useEffect, useState} from 'react';
import {api} from './api';
import {chartAmount, chartDate} from './chartPresentation';
import type {AccountOption} from './AccountSelect';

type Lot = {id: string; portfolio_id: string; instrument_id: string; purchase_date: string;
  quantity: string; cost: string; fees: string; currency: string};
const quantities = new Intl.NumberFormat('pt-PT', {maximumFractionDigits: 8});

export default function OpenPurchaseLots({account, accounts, refresh, hidden}: {
  account: string; accounts: AccountOption[]; refresh: number; hidden: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{scope: string; lots?: Lot[]; error?: string}>();
  const scope = JSON.stringify([account, refresh, attempt]);

  useEffect(() => {
    if (!open || hidden) return;
    const controller = new AbortController();
    api('portfolios/' + encodeURIComponent(account) + '/open-lots', {signal: controller.signal})
      .then(data => {if (!controller.signal.aborted) setResult({scope, lots: data.data});})
      .catch(error => {if (!controller.signal.aborted) setResult({scope, error: error.message});});
    return () => controller.abort();
  }, [account, hidden, open, scope]);

  const current = result?.scope === scope ? result : undefined;
  return <details onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>Lotes de compra em aberto</summary>
    {open && (hidden ? <p>Valores ocultos.</p> : !current ? <p role="status">A obter lotes…</p> : current.error ? <>
      <p role="alert">{current.error}</p><button onClick={() => setAttempt(value => value + 1)}>Tentar novamente</button>
    </> : current.lots?.length ? <>
      <p>O custo médio ponderado distribui cada venda proporcionalmente pelas compras em aberto da mesma conta.</p>
      <div className="market-table" role="region" aria-label="Compras em aberto" tabIndex={0}><table>
        <thead><tr><th scope="col">Ativo</th>{account === 'aggregated' && <th scope="col">Conta</th>}
          <th scope="col">Data da compra</th><th scope="col">Quantidade remanescente</th>
          <th scope="col">Custo remanescente</th><th scope="col">Comissões incluídas</th></tr></thead>
        <tbody>{current.lots.map(row => <tr key={row.id}>
          <th scope="row"><Link href={'/instruments/' + encodeURIComponent(row.instrument_id) + '?account=' +
            encodeURIComponent(row.portfolio_id)}>{row.instrument_id}</Link></th>
          {account === 'aggregated' && <td>{accounts.find(item => item.id === row.portfolio_id)?.name ?? row.portfolio_id}</td>}
          <td><time dateTime={row.purchase_date}>{chartDate(Date.parse(row.purchase_date))}</time></td>
          <td>{quantities.format(Number(row.quantity))}</td><td>{chartAmount(Number(row.cost), row.currency)}</td>
          <td>{chartAmount(Number(row.fees), row.currency)}</td>
        </tr>)}</tbody>
      </table></div>
    </> : <p>Sem compras em aberto.</p>)}
  </details>;
}

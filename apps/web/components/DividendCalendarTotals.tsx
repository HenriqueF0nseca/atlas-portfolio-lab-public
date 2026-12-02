'use client';

import {useEffect, useState} from 'react';
import {api} from './api';
import {annualDividendTotals, dividendMoney, dividendMonthKey, dividendMonthName, DividendTotals,
  selectDividendCurrency, type MonthlyDividends} from './DividendPresentation';
import {sumDecimalAmounts} from './cashMovementTotals';

type Result = {key: string; received?: Record<string, string>; expected?: Record<string, string>;
  unknown: number; receivedError: boolean; forecastError: boolean; partial: boolean};

export function DividendMonthComparison({year, month, account, unit, hidden}: {
  year: number; month: number; account: string; unit: string; hidden: boolean;
}) {
  const key = dividendMonthKey(year, month);
  const path = 'portfolios/' + encodeURIComponent(account);
  const today = new Date().toISOString().slice(0, 10);
  const start = key + '-01';
  const end = new Date(Date.UTC(year, month + 1, 0)).toISOString().slice(0, 10);
  const period = JSON.stringify([key, account]);
  const [state, setState] = useState<Result>();
  useEffect(() => {
    const controller = new AbortController();
    const options = {signal: controller.signal};
    const received = today < start ? Promise.resolve({totals: {}}) :
      api(path + '/dividend-payments?' + new URLSearchParams({start, end: end < today ? end : today}), options);
    const forecast = today > end ? Promise.resolve({scheduled: []}) : api(path + '/dividend-projection', options);
    Promise.allSettled([received, forecast]).then(([payments, predictions]) => {
      if (controller.signal.aborted) return;
      const expected: Record<string, string> = {};
      let unknown = 0;
      if (predictions.status === 'fulfilled') {
        for (const row of predictions.value.scheduled ?? []) {
          if (row.payment_date?.startsWith(key) && row.amount != null && row.currency) {
            expected[row.currency] = sumDecimalAmounts(expected[row.currency] ?? '0', row.amount);
          } else if ((row.payment_date ?? row.ex_date)?.startsWith(key)) unknown += 1;
        }
      }
      setState({key: period, received: payments.status === 'fulfilled' ? payments.value.totals : undefined,
        expected, unknown, receivedError: payments.status === 'rejected', forecastError: predictions.status === 'rejected',
        partial: predictions.status === 'fulfilled' && Boolean(predictions.value.calendar_unavailable?.length || predictions.value.stale)});
    });
    return () => controller.abort();
  }, [end, key, path, period, start, today]);

  const current = state?.key === period ? state : undefined;
  const units = [...new Set([...Object.keys(current?.received ?? {}), ...Object.keys(current?.expected ?? {})])]
    .filter(currency => !unit || currency === unit).sort();
  return <section aria-label="Recebido e previsto no mês">
    <h3>Recebido e previsto · {dividendMonthName(year, month)}</h3>
    {!current ? <p role="status">A obter totais do mês…</p> : <>
      {units.length > 0 ? <div className="market-table" role="region" aria-label="Dividendos por mês e moeda" tabIndex={0}><table>
        <thead><tr><th scope="col">Moeda</th><th scope="col">Líquido recebido</th><th scope="col">Bruto previsto</th></tr></thead>
        <tbody>{units.map(currency => <tr key={currency}><th scope="row">{currency}</th>
          <td>{current.received?.[currency] != null ? dividendMoney(current.received[currency], currency, hidden) : '—'}</td>
          <td>{current.expected?.[currency] != null ? dividendMoney(current.expected[currency], currency, hidden) : '—'}</td>
        </tr>)}</tbody>
      </table></div> : <p>Sem pagamentos com valor para este mês.</p>}
      {current.receivedError && <p role="alert">Pagamentos recebidos indisponíveis.</p>}
      {current.forecastError && <p role="alert">Previsão mensal indisponível.</p>}
      {current.partial && <p>Cobertura parcial dos pagamentos previstos.</p>}
      {current.unknown > 0 && <p>Eventos do mês com data de pagamento ou montante em falta · {current.unknown}</p>}
    </>}
  </section>;
}

export function DividendQuarters({year, totals, unit, hidden, onMonth}: {
  year: number; totals?: MonthlyDividends; unit: string; hidden: boolean; onMonth: (month: number) => void;
}) {
  const [open, setOpen] = useState(false);
  if (!totals || !Object.keys(totals).length) return null;
  return <details onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>Totais trimestrais</summary>
    {open && Array.from({length: 4}, (_, quarter) => {
      const months = [quarter * 3, quarter * 3 + 1, quarter * 3 + 2];
      const amounts = Object.fromEntries(months.map(month => [dividendMonthKey(year, month), totals[dividendMonthKey(year, month)] ?? {}]));
      return <section key={quarter} aria-label={`${quarter + 1}.º trimestre`}>
        <DividendTotals title={`${quarter + 1}.º trimestre`} totals={selectDividendCurrency(annualDividendTotals(amounts), unit)} hidden={hidden}/>
        <div className="portfolio-ledger-filters">{months.map(month => <button type="button" key={month}
          onClick={() => onMonth(month)}>Abrir {dividendMonthName(year, month)}</button>)}</div>
      </section>;
    })}
  </details>;
}

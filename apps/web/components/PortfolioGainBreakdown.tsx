'use client';

import {useEffect, useState} from 'react';
import {api} from './api';
import {chartAmount, chartDate} from './chartPresentation';
import {sumDecimalAmounts} from './cashMovementTotals';

type Sale = {currency: string; gain: string; fees: string};
type Totals = Record<string, string>;
type Reports = {sales?: Sale[]; dividends?: Totals; salesError?: boolean; dividendsError?: boolean};

function sumSales(rows: Sale[], field: 'gain' | 'fees') {
  const grouped: Totals = {};
  for (const row of rows) {
    if (row[field] != null) grouped[row.currency] = sumDecimalAmounts(grouped[row.currency] ?? '0', row[field]);
  }
  return grouped;
}

function Amounts({values, empty}: {values?: Totals; empty: string}) {
  const units = Object.entries(values ?? {}).sort(([left], [right]) => left.localeCompare(right));
  return units.length ? units.map(([unit, amount]) => <span key={unit}>{chartAmount(amount, unit, {signDisplay: 'exceptZero'})}</span>) : empty;
}

export default function PortfolioGainBreakdown({account, currency, start, end, asOf, gain, fx, partialFx}: {
  account: string; currency: string; start: string; end: string; asOf?: string; gain?: string | null;
  fx?: string; partialFx: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [reports, setReports] = useState<Reports>();
  const path = 'portfolios/' + encodeURIComponent(account) + '/';
  const query = new URLSearchParams({start, end}).toString();
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    const options = {signal: controller.signal};
    setReports(undefined);
    void Promise.allSettled([
      api(path + 'realized-sales?' + query, options) as Promise<{data: Sale[]}>,
      api(path + 'dividend-payments?' + query, options) as Promise<{totals: Totals}>,
    ]).then(([sales, dividends]) => {
      if (controller.signal.aborted) return;
      setReports({
        sales: sales.status === 'fulfilled' ? sales.value.data : undefined,
        dividends: dividends.status === 'fulfilled' ? dividends.value.totals : undefined,
        salesError: sales.status === 'rejected',
        dividendsError: dividends.status === 'rejected',
      });
    });
    return () => controller.abort();
  }, [open, path, query, attempt]);
  return <details className="performance-gains" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>De onde vêm os ganhos</summary>
    <dl className="performance-gain-metrics">
      <div><dt>Valorização das posições abertas</dt><dd>{gain == null ? 'Indisponível' :
        chartAmount(gain, currency, {signDisplay: 'exceptZero'})}</dd>
        <small>Desde a compra{asOf && ' · Avaliação de ' + chartDate(Date.parse(asOf))}</small></div>
      <div><dt>Ganhos realizados nas vendas</dt><dd><Amounts values={reports?.sales && sumSales(reports.sales, 'gain')}
        empty={!reports ? 'A obter vendas…' : reports.salesError ? 'Indisponíveis' : 'Sem vendas no período'}/></dd>
        <small>Após comissões da venda</small></div>
      <div><dt>Dividendos líquidos recebidos</dt><dd><Amounts values={reports?.dividends}
        empty={!reports ? 'A obter pagamentos…' : reports.dividendsError ? 'Indisponíveis' : 'Sem pagamentos no período'}/></dd></div>
      <div><dt>Comissões nas vendas</dt><dd><Amounts values={reports?.sales && sumSales(reports.sales, 'fees')}
        empty={!reports ? 'A obter comissões…' : reports.salesError ? 'Indisponíveis' : 'Sem vendas no período'}/></dd></div>
      {fx !== undefined && <div><dt>Efeito do câmbio nas avaliações</dt>
        <dd>{chartAmount(fx, currency, {signDisplay: 'exceptZero'})}</dd>
        {partialFx && <small>Parcial · há sessões sem decomposição</small>}</div>}
    </dl>
    <p className="muted">Vendas e dividendos de {chartDate(Date.parse(start))} a {chartDate(Date.parse(end))}, nas moedas registadas.</p>
    {(reports?.salesError || reports?.dividendsError) && <button type="button" onClick={() => setAttempt(value => value + 1)}>
      Tentar novamente
    </button>}
  </details>;
}

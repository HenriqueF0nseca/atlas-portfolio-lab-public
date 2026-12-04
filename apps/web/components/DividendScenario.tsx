'use client';

import {useState, type FormEvent} from 'react';
import {api} from './api';
import {dividendMoney} from './DividendPresentation';

const exclusionLabels = {
  unavailable: 'Histórico indisponível', incomplete: 'Histórico incompleto',
  currency_change: 'Mudança de moeda', distribution_cut: 'Corte detetado',
  issuer_suspension: 'Suspensão confirmada pelo emitente',
  issuer_schedule_change: 'Alteração de frequência confirmada pelo emitente',
} as const;
type Scenario = {
  annual: {year: number; totals: Record<string, string>}[];
  growth_percent: string;
  reinvestment_yield_percent: string;
  excluded: Record<string, keyof typeof exclusionLabels>;
};
const percent = new Intl.NumberFormat('pt-PT', {maximumFractionDigits: 2});

export default function DividendScenario({account, hidden, unit}: {account: string; hidden: boolean; unit: string}) {
  const [scenario, setScenario] = useState<Scenario>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function calculate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const parameters = new URLSearchParams();
    new FormData(event.currentTarget).forEach((value, key) => parameters.set(key, String(value)));
    setError('');
    setBusy(true);
    setScenario(undefined);
    try {
      const report = await api('portfolios/' + encodeURIComponent(account) + '/dividend-projection?' + parameters);
      setScenario(report.scenario);
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const rows = scenario?.annual ?? [];
  const currencies = Object.keys(rows[0]?.totals ?? {}).filter(currency => !unit || currency === unit);
  return <details>
    <summary>Cenário plurianual</summary>
    <p className="muted">O primeiro ano usa a estimativa bruta. Nos anos seguintes, a variação anual e o rendimento do reinvestimento integral incidem sobre o total do ano anterior. Os pagamentos anunciados mantêm-se no calendário.</p>
    <form onSubmit={calculate} aria-label="Hipóteses do cenário de dividendos">
      <label>Anos<input name="scenario_years" type="number" inputMode="numeric" min="1" max="10" defaultValue="5" required/></label>
      <label>Variação anual (%)<input name="growth_percent" type="number" min="-100" max="100" step="0.01" defaultValue="0" required/></label>
      <label>Rendimento do reinvestimento (%)<input name="reinvestment_yield_percent" type="number" inputMode="decimal" min="0" max="100"
        step="0.01" defaultValue="0" required/></label>
      <button disabled={busy}>{busy ? 'A calcular…' : 'Calcular cenário'}</button>
    </form>
    {error && <p role="alert">{error}</p>}
    {scenario && <>
      <p role="status">Variação anual {percent.format(Number(scenario.growth_percent))}% · Reinvestimento a {percent.format(Number(scenario.reinvestment_yield_percent))}%</p>
      {currencies.length > 0 ? <div className="market-table" role="region" aria-label="Cenário de dividendos por ano" tabIndex={0}>
        <table><thead><tr><th scope="col">Ano</th>{currencies.map(currency => <th key={currency} scope="col">{currency}</th>)}</tr></thead>
          <tbody>{rows.map(row => <tr key={row.year}><th scope="row">Ano {row.year}</th>
            {currencies.map(currency => <td key={currency}>{dividendMoney(row.totals[currency], currency, hidden)}</td>)}</tr>)}</tbody>
        </table></div> : <p>Sem estimativa elegível para este cenário.</p>}
      {Object.keys(scenario.excluded).length > 0 && <><h3>Ativos excluídos do cenário</h3>
        <ul>{Object.entries(scenario.excluded).map(([symbol, reason]) => <li key={symbol}>{symbol} · {exclusionLabels[reason]}</li>)}</ul></>}
    </>}
  </details>;
}

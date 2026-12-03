'use client';

import {useState, type FormEvent} from 'react';
import {api} from './api';
import {displayCurrencies} from './displayCurrency';
import {dividendMoney} from './DividendPresentation';
import PageHeading from './PageHeading';

const names = ['Cenário A', 'Cenário B', 'Cenário C'];
const percent = new Intl.NumberFormat('pt-PT', {maximumFractionDigits: 2});
type PlanYear = {year: number; nominal: string; real: string};
type Plan = {assumptions: {currency: string; target: string; years: number; inflation_percent: string};
  total_contributed: string; scenarios: {return_percent: string; first_target_month: number | null; observations: PlanYear[]}[]};

function goal(month: number | null) {
  if (month === null) return 'Fora do horizonte';
  if (month === 0) return 'No início';
  return month === 1 ? 'Ao fim de 1 mês' : `Ao fim de ${month} meses`;
}

export default function InvestmentPlanning() {
  const [result, setResult] = useState<Plan>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function calculate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const data = new FormData(event.currentTarget);
    const assumptions = Object.fromEntries(data);
    delete assumptions.return_percent;
    setBusy(true);
    setError('');
    setResult(undefined);
    try {
      setResult(await api('planning/scenarios', {method: 'POST', headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({...assumptions, returns_percent: data.getAll('return_percent')})}));
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const amount = (value: string) => dividendMoney(value, result!.assumptions.currency, false);
  return <>
    <PageHeading title="Planeamento" back="/portfolio"/>
    <section className="panel">
      <h2>Objetivo e hipóteses</h2>
      <p className="muted">Introduz um objetivo em dinheiro de hoje e três hipóteses de retorno para comparar o efeito da inflação e dos reforços.</p>
      <form aria-label="Hipóteses do planeamento" onSubmit={calculate}>
        <label>Moeda<select name="currency" defaultValue="EUR">{displayCurrencies.map(unit => <option key={unit}>{unit}</option>)}</select></label>
        <label>Objetivo em dinheiro de hoje<input name="target" type="number" inputMode="decimal" required min="0.01" max="1000000000000" step="0.01"/></label>
        <label>Montante inicial<input name="initial" type="number" inputMode="decimal" required min="0" max="1000000000000" step="0.01" defaultValue="0"/></label>
        <label>Reforço mensal<input name="monthly" type="number" inputMode="decimal" required min="0" max="1000000000000" step="0.01" defaultValue="0"/></label>
        <label>Horizonte em anos<input name="years" type="number" inputMode="numeric" required min="1" max="50" defaultValue="10"/></label>
        <label>Inflação anual (%)<input name="inflation_percent" type="number" inputMode="decimal" required min="0" max="50" step="0.01"/></label>
        {names.map(name => <label key={name}>{name} · Retorno anual (%)
          <input name="return_percent" type="number" required min="-99.99" max="50" step="0.01"/>
        </label>)}
        <button type="submit" disabled={busy}>{busy ? 'A calcular…' : 'Comparar cenários'}</button>
      </form>
      {error && <p role="alert">{error}</p>}
    </section>
    {result && <section className="panel" aria-label="Cenários do objetivo">
      <h2>Cenários do objetivo</h2>
      <p>Objetivo {amount(result.assumptions.target)} · {result.assumptions.years} anos · Inflação anual {percent.format(Number(result.assumptions.inflation_percent))}%.</p>
      <p>Montante inicial e reforços ao longo do período · {amount(result.total_contributed)}.</p>
      <div className="market-table" role="region" aria-label="Comparação de cenários" tabIndex={0}>
        <table><thead><tr><th scope="col">Cenário</th><th scope="col">Retorno anual</th><th scope="col">Valor final nominal</th>
          <th scope="col">Valor em dinheiro de hoje</th><th scope="col">Objetivo atingido</th></tr></thead>
          <tbody>{result.scenarios.map((item, index) => {
            const final = item.observations.at(-1)!;
            return <tr key={names[index]}><th scope="row">{names[index]}</th><td>{percent.format(Number(item.return_percent))}%</td>
              <td>{amount(final.nominal)}</td><td>{amount(final.real)}</td><td>{goal(item.first_target_month)}</td></tr>;
          })}</tbody></table>
      </div>
      <p className="muted">Simulação com capitalização mensal e reforços fixos no fim de cada mês. O valor real desconta a inflação. Impostos e custos ficam fora da simulação.</p>
      <details><summary>Valores por ano</summary>
        {result.scenarios.map((item, index) => <section key={names[index]} aria-label={names[index]}>
          <h3>{names[index]}</h3>
          <div className="market-table" role="region" aria-label={'Ano a ano · ' + names[index]} tabIndex={0}>
            <table><thead><tr><th scope="col">Ano</th><th scope="col">Nominal</th><th scope="col">Em dinheiro de hoje</th></tr></thead>
              <tbody>{item.observations.map(row => <tr key={row.year}><th scope="row">{row.year}</th>
                <td>{amount(row.nominal)}</td><td>{amount(row.real)}</td></tr>)}</tbody></table>
          </div>
        </section>)}
      </details>
    </section>}
  </>;
}

'use client';

import {useEffect, useState} from 'react';
import {api} from './api';
import {dividendDate, dividendMoney} from './DividendPresentation';

type Yield = {instrument: string; currency?: string; annual_estimate?: string; cost?: string | null;
  cost_currency?: string; market_value?: string | null; market_currency?: string; market_date?: string | null;
  market_source?: string | null; market_stale?: boolean; market_issue?: string | null; basis_issue?: string;
  yield_on_cost?: string | null; current_yield?: string | null};
type Metrics = {as_of: string; yields: Yield[]; growth: {current_start: string; current_end: string;
  previous_start: string; previous_end: string; inception: string | null; complete: boolean;
  rows: {currency: string; current_net: string; previous_net: string; growth: string | null}[]}};

const basisIssues: Record<string, string> = {
  unavailable: 'Histórico indisponível', incomplete: 'Histórico incompleto', currency_change: 'Mudança de moeda',
  distribution_cut: 'Corte detetado', issuer_suspension: 'Suspensão confirmada pelo emitente',
  issuer_schedule_change: 'Alteração de frequência confirmada pelo emitente',
  no_estimate: 'Sem estimativa anual disponível',
};
const percent = new Intl.NumberFormat('pt-PT', {style: 'percent', maximumFractionDigits: 2});

export default function DividendMetrics({account, hidden}: {account: string; hidden: boolean}) {
  const [result, setResult] = useState<{metrics: Metrics; stale: boolean}>();
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    api('portfolios/' + encodeURIComponent(account) + '/dividend-projection?include_metrics=true', {signal: controller.signal})
      .then(data => {if (!controller.signal.aborted) setResult(data);})
      .catch(failure => {if (!controller.signal.aborted) setError(failure.message);});
    return () => controller.abort();
  }, [account, attempt]);

  const rate = (value?: string | null) => value == null ? '—' : hidden ? '••••' : percent.format(Number(value));
  return <>
    <h2>Métricas de dividendos</h2>
    {error ? <><p role="alert">{error}</p><button onClick={() => {setError(''); setAttempt(value => value + 1);}}>Tentar novamente</button></> :
      !result?.metrics ? <p role="status">A calcular métricas…</p> : <>
        <h3>Rendimento estimado por posição</h3>
        <p className="muted">Estimativa bruta EODHD dividida pelo custo remanescente ou pelo valor ao último fecho, com todos os montantes na mesma moeda.</p>
        {result.stale && <p role="status">O histórico de dividendos inclui dados em cache desatualizados.</p>}
        {result.metrics.yields.length ? <div className="market-table" role="region" tabIndex={0} aria-label="Rendimento de dividendos por posição">
          <table><thead><tr><th scope="col">Posição</th><th scope="col">Estimativa anual</th><th scope="col">Custo e rendimento</th>
            <th scope="col">Valor de mercado e rendimento</th></tr></thead>
            <tbody>{result.metrics.yields.map(row => <tr key={row.instrument}><th scope="row">{row.instrument}</th>
              {row.currency && row.annual_estimate != null ? <>
                <td>{dividendMoney(row.annual_estimate, row.currency, hidden)}</td>
                <td>{row.cost == null ? <>Moeda do custo {row.cost_currency}</> :
                  <>{dividendMoney(row.cost, row.currency, hidden)} · {rate(row.yield_on_cost)}</>}</td>
                <td>{row.market_value == null ? row.market_issue === 'currency_mismatch' ? 'Moeda de cotação ' + row.market_currency :
                  'Último fecho indisponível' : <>{dividendMoney(row.market_value, row.currency, hidden)} · {rate(row.current_yield)}
                    <br/><small>{row.market_source} · {dividendDate(row.market_date)}{row.market_stale && ' · Cache desatualizada'}</small></>}</td>
              </> : <td colSpan={3}>{basisIssues[row.basis_issue ?? 'no_estimate']}</td>}</tr>)}</tbody>
          </table></div> : <p>Sem posições abertas.</p>}
        <h3>Crescimento dos dividendos recebidos</h3>
        <p className="muted">Líquido registado por data de pagamento, incluindo ativos vendidos. Os totais refletem a cobertura dos registos da carteira.</p>
        {!result.metrics.growth.complete && <p>Duas janelas de 365 dias requerem um histórico de carteira mais longo.</p>}
        {result.metrics.growth.rows.length ? <div className="market-table" role="region" tabIndex={0} aria-label="Crescimento dos dividendos por moeda">
          <table><thead><tr><th scope="col">Moeda</th>
            <th scope="col">{dividendDate(result.metrics.growth.previous_start)} a {dividendDate(result.metrics.growth.previous_end)}</th>
            <th scope="col">{dividendDate(result.metrics.growth.current_start)} a {dividendDate(result.metrics.growth.current_end)}</th>
            <th scope="col">Variação</th></tr></thead>
            <tbody>{result.metrics.growth.rows.map(row => <tr key={row.currency}><th scope="row">{row.currency}</th>
              <td>{dividendMoney(row.previous_net, row.currency, hidden)}</td><td>{dividendMoney(row.current_net, row.currency, hidden)}</td>
              <td>{rate(row.growth)}</td></tr>)}</tbody>
          </table></div> : <p>Sem pagamentos registados nestas janelas.</p>}
      </>}
  </>;
}

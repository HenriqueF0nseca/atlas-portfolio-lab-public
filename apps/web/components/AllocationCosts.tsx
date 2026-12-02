'use client';

import {useEffect, useState} from 'react';
import {api} from './api';
import {dividendDate, dividendMoney} from './DividendPresentation';
import ViewState from './ViewState';
import PortfolioRiskSummary from './PortfolioRiskSummary';

type Costs = {as_of: string; currency: string; coverage: 'complete' | 'carried' | 'missing' | 'empty';
  source: string; stale: boolean; total: string | null; largest: {instrument: string; weight: string} | null;
  commissions: Record<string, string>; exchange_exposure: Record<string, {value: string; weight: string}>;
  fund_total?: string; fund_coverage?: string; annual_estimate?: string | null; unknown_kind: string[];
  funds: {instrument: string; value: string; annual_estimate: string | null; fetched_at?: string; observed_on?: string;
    stale: boolean; expense: {percent: string; source: string; type: string; effective_on: string | null} | null}[]};

const percent = new Intl.NumberFormat('pt-PT', {style: 'percent', maximumFractionDigits: 2});
const ratio = new Intl.NumberFormat('pt-PT', {maximumFractionDigits: 4});
const amount = (value: string, currency: string) => dividendMoney(value, currency, false);

export default function AllocationCosts({account, currency, asOf}: {account: string; currency: string; asOf?: string}) {
  const [open, setOpen] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<{report?: Costs; error?: string}>();
  const route = 'portfolios/' + encodeURIComponent(account) + '/allocation-costs?' + new URLSearchParams({
    currency, ...(asOf ? {as_of: asOf} : {}),
  });
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    api(route, {signal: controller.signal}).then(report => {if (!controller.signal.aborted) setState({report});})
      .catch(error => {if (!controller.signal.aborted) setState({error: error.message});});
    return () => controller.abort();
  }, [route, open, attempt]);
  const report = state?.report;
  return <details onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>Concentração, moedas e custos</summary>
    {open && (state?.error ? <ViewState kind="error" title="Custos indisponíveis"><p>{state.error}</p>
      <button type="button" onClick={() => {setState(undefined); setAttempt(value => value + 1);}}>Tentar novamente</button>
    </ViewState> : !report ? <ViewState kind="loading" title="A obter custos e cobertura…"/> : <>
      <p className="muted">Até {dividendDate(report.as_of)} · Avaliação em {report.currency} · {report.source}
        {report.coverage === 'carried' && ' · Com últimos fechos disponíveis'}{report.stale && ' · Cache desatualizada'}</p>
      <h3>Comissões registadas</h3>
      {Object.keys(report.commissions).length ? <ul>{Object.entries(report.commissions).sort().map(([unit, value]) =>
        <li key={unit}>{amount(value, unit)}</li>)}</ul> : <p>Sem comissões registadas.</p>}
      <h3>Concentração e moedas de cotação</h3>
      {report.largest && report.total != null ? <>
        <p>Maior posição · {report.largest.instrument} · {percent.format(Number(report.largest.weight))} de {amount(report.total, report.currency)}</p>
        <ul>{Object.entries(report.exchange_exposure).map(([unit, exposure]) => <li key={unit}>
          {unit} · {percent.format(Number(exposure.weight))} · {amount(exposure.value, report.currency)}
        </li>)}</ul>
        <p className="muted">As moedas dos listings medem a exposição de cotação da carteira. A exposição económica subjacente depende da composição de cada ativo.</p>
      </> : <p>{report.coverage === 'missing' ? 'Avaliação sem cobertura completa.' : 'Sem posições valorizadas.'}</p>}
      <h3>Despesas anuais dos ETFs</h3>
      {report.unknown_kind.length > 0 && <p>Tipo de ativo por confirmar · {report.unknown_kind.join(', ')}.</p>}
      {report.funds.length ? <>
        <p>{report.annual_estimate == null ? 'Sem taxas disponíveis para estimar despesas.' :
          'Estimativa nas posições cobertas · ' + amount(report.annual_estimate, report.currency)}
          {report.fund_total && report.fund_coverage && <> · Cobertura {amount(report.fund_coverage, report.currency)} de {amount(report.fund_total, report.currency)}</>}</p>
        <p className="muted">Valor da posição multiplicado pela taxa anual publicada. As comissões registadas aparecem em separado.</p>
        <ul>{report.funds.map(fund => <li key={fund.instrument}>{fund.instrument} · {fund.expense ? <>
          {ratio.format(Number(fund.expense.percent))}% · {fund.expense.type} · {fund.expense.source}
          {fund.expense.effective_on && ' · Em vigor desde ' + dividendDate(fund.expense.effective_on)}
          {fund.observed_on ? ' · Observado em ' + dividendDate(fund.observed_on) :
            fund.fetched_at && ' · Consulta em ' + dividendDate(fund.fetched_at.slice(0, 10))}
          {fund.stale && ' · Cache desatualizada'}
        </> : 'Taxa anual indisponível'}</li>)}</ul>
      </> : <p>{report.coverage === 'missing' ? 'Avaliação incompleta para identificar ETFs e estimar despesas.' : 'Sem ETFs identificados na avaliação.'}</p>}
      <PortfolioRiskSummary account={account} currency={currency} end={report.as_of}/>
    </>)}
  </details>;
}

'use client';

import Link from 'next/link';
import {useEffect, useState} from 'react';
import {api} from './api';
import ViewState from './ViewState';

type Risk = {
  source: string;
  stale: boolean;
  missing_dates: string[];
  volatility: {value: string | null; samples: number; minimum_samples: number; from: string | null; through: string | null};
};

const dayLabel = new Intl.DateTimeFormat('pt-PT', {day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC'});
const percent = new Intl.NumberFormat('pt-PT', {style: 'percent', maximumFractionDigits: 2});

function DateRange({start, end}: {start: string; end: string}) {
  return <><time dateTime={start}>{dayLabel.format(Date.parse(start))}</time>
    {' a '}<time dateTime={end}>{dayLabel.format(Date.parse(end))}</time></>;
}

function Volatility({risk}: {risk: Risk}) {
  const {value, samples, minimum_samples: minimum, from, through} = risk.volatility;
  const missing = risk.missing_dates.length;
  if (missing) return <p>Volatilidade indisponível. Faltam dados para {missing} {missing === 1 ? 'data' : 'datas'}.</p>;
  if (value === null) return <p>Volatilidade indisponível. {samples} {samples === 1 ? 'variação observada' : 'variações observadas'}, de um mínimo de {minimum}.</p>;
  return <>
    <p><strong>Volatilidade diária observada · {percent.format(Number(value))}</strong></p>
    <p>{samples} variações entre fechos{from && through && <> · <DateRange start={from} end={through}/></>}.</p>
  </>;
}

export default function PortfolioRiskSummary({account, currency, end}: {account: string; currency: string; end: string}) {
  const [open, setOpen] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<{risk?: Risk; error?: string}>();
  const endTime = Date.parse(end + 'T00:00:00Z');
  const start = new Date(Math.max(Date.parse('0001-01-01'), endTime - 89 * 86_400_000)).toISOString().slice(0, 10);
  const parameters = new URLSearchParams({currency, start, end});
  const route = `portfolios/${encodeURIComponent(account)}/performance-analytics?${parameters}`;

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    api(route, {signal: controller.signal}).then(risk => {if (!controller.signal.aborted) setState({risk});})
      .catch(error => {if (!controller.signal.aborted) setState({error: error.message});});
    return () => controller.abort();
  }, [open, route, attempt]);

  return <details className="portfolio-risk-summary" onToggle={event => {
    const expanded = event.currentTarget.open;
    if (!expanded) setState(undefined);
    setOpen(expanded);
  }}>
    <summary>Risco histórico em 90 dias</summary>
    {open && (state?.error ? <ViewState kind="error" title="Risco indisponível">
      <p>{state.error}</p><button type="button" onClick={() => {setState(undefined); setAttempt(value => value + 1);}}>Tentar novamente</button>
    </ViewState> : state?.risk ? <>
      <p className="muted"><DateRange start={start} end={end}/> · {currency} · {state.risk.source}{state.risk.stale && ' · Cache desatualizada'}</p>
      <Volatility risk={state.risk}/>
      <Link href={'/performance?' + new URLSearchParams({account, currency, start, end})}>Ver período no desempenho</Link>
    </> : <ViewState kind="loading" title="A obter risco histórico…"/>)}
  </details>;
}

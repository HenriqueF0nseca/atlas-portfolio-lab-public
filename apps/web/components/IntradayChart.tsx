'use client';

import {useEffect, useState} from 'react';
import {api} from './api';
import Chart from './Chart';
import ViewState from './ViewState';
import {chartDate} from './chartPresentation';

type Intraday = {
  data: Record<string, string>[];
  currency: string;
  source: string;
  stale?: boolean;
  sampled?: boolean;
  fetched_at?: string | null;
  routing?: string[];
  delay: string;
  exchange?: string;
  coverage?: {first: string | null; last: string | null; points: number};
};

export default function IntradayChart({id}: {id: string}) {
  const [state, setState] = useState<{id: string; result?: Intraday; error?: string}>();
  const [range, setRange] = useState<'1D' | '1W'>('1D');
  useEffect(() => {
    let active = true;
    let pending = false;
    async function update() {
      if (pending || document.hidden) return;
      pending = true;
      try {
        const result = await api('instruments/' + encodeURIComponent(id) + '/intraday');
        if (active) setState({id, result});
      } catch (error) {
        if (active) setState({id, error: (error as Error).message});
      } finally {
        pending = false;
      }
    }
    void update();
    const timer = window.setInterval(update, 300000);
    document.addEventListener('visibilitychange', update);
    return () => {
      active = false;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', update);
    };
  }, [id]);
  const current = state?.id === id ? state : undefined;
  const result = current?.result;
  const lastDay = result?.data.at(-1)?.date.slice(0, 10);
  const rows = result?.data.filter(row => range === '1W' || row.date.startsWith(lastDay ?? '')) ?? [];
  return <section className="panel">
    <div className="portfolio-section-heading">
      <h2>Intradiário{result ? (result.sampled ? ' · Cotações observadas' : ' · Barras de 1 minuto') : ''}</h2>
      <div role="group" aria-label="Período intradiário">
        {(['1D', '1W'] as const).map(period => <button key={period} aria-pressed={period === range}
          onClick={() => setRange(period)}>{period}</button>)}
      </div>
    </div>
    {Boolean(result?.routing?.length) && <details className="intraday-source">
      <summary>Como foi escolhida a fonte</summary>
      <ul>{result?.routing?.map(reason => <li key={reason}>{reason}</li>)}</ul>
    </details>}
    {result && rows.length ? <><Chart rows={rows} field="close" currency={result.currency} intraday/>
        <p className="muted">{result.source}{result.exchange && ' · ' + result.exchange} · {rows.length} observações · Hora de Lisboa</p>
        <dl className="quote-timestamps">
          <div><dt>Última observação na vista</dt><dd><time dateTime={rows.at(-1)!.date}>{chartDate(Date.parse(rows.at(-1)!.date), true, true)}</time></dd></div>
          {result.fetched_at && <div><dt>Última consulta com dados</dt><dd><time dateTime={result.fetched_at}>{chartDate(Date.parse(result.fetched_at), true, true)}</time></dd></div>}
        </dl>
        <p className="muted">{result.delay}</p>
        {result.stale && <ViewState kind="stale" title="Cache desatualizada"/>}</> :
      <div className="chart-placeholder">{current?.error ? <ViewState kind="error" title="Intradiário indisponível"><p>{current.error}</p></ViewState> :
        result ? <ViewState kind="empty" title="Sem observações intradiárias disponíveis nos últimos sete dias."/> :
          <ViewState kind="loading" title="A obter histórico intradiário…"/>}</div>}
  </section>;
}

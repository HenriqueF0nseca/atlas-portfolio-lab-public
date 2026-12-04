'use client';

import {useEffect, useState} from 'react';
import {api} from './api';
import Chart from './Chart';
import ViewState from './ViewState';
import {chartDate} from './chartPresentation';

type Result = {data: Record<string, string>[]; source: string; policy: string;
  skipped_minutes: number; sampled?: boolean; series: {stale: boolean}[]};

export default function PortfolioIntraday({account, currency, period, hidden, refresh}: {
  account: string; currency: string; period: '1D' | '1W'; hidden: boolean; refresh: number;
}) {
  const key = account + ':' + currency;
  const [state, setState] = useState<{key: string; result?: Result; error?: string}>();
  useEffect(() => {
    let active = true;
    let pending = false;
    async function update() {
      if (pending || document.hidden) return;
      pending = true;
      try {
        const result = await api('portfolios/' + account + '/intraday?currency=' + currency);
        if (active) setState({key, result});
      } catch (error) {
        if (active) setState({key, error: (error as Error).message});
      } finally {
        pending = false;
      }
    }
    void update();
    const timer = window.setInterval(update, 300000);
    document.addEventListener('visibilitychange', update);
    return () => { active = false; clearInterval(timer); document.removeEventListener('visibilitychange', update); };
  }, [account, currency, key, refresh]);
  const current = state?.key === key ? state : undefined;
  const result = current?.result;
  const lastDay = result?.data.at(-1)?.date.slice(0, 10);
  const rows = result?.data.filter(row => period === '1W' || row.date.startsWith(lastDay ?? '')) ?? [];
  if (hidden) return <ViewState kind="empty" title="Histórico intradiário oculto."/>;
  if (current?.error) return <ViewState kind="error" title="Avaliação intradiária indisponível"><p>{current.error}</p></ViewState>;
  if (!result) return <ViewState kind="loading" title="A obter avaliação intradiária…"/>;
  return <>
    {rows.length ? <Chart rows={rows} field="value" currency={currency} variant="portfolio" intraday/> :
      <ViewState kind="empty" title="Sem observações intradiárias comuns aos ativos para este período."/>}
    <p className="muted">{result.source}{result.sampled ? ' · Intervalos variáveis' : ' · 1 minuto'}
      {rows.length > 0 && ' · ' + chartDate(Date.parse(rows.at(-1)!.date), true, true)}
      {result.series.some(item => item.stale) && ' · Cache desatualizada'}</p>
    <details><summary>Cobertura intradiária</summary><p className="muted">{result.policy}
      {' '}{result.skipped_minutes} instantes excluídos por dados incompletos ou transações sem hora.</p></details>
  </>;
}

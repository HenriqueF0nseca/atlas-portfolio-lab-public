'use client';

import {useEffect, useState} from 'react';
import {api} from './api';
import {chartAmount, chartDate} from './chartPresentation';

type Snapshot = {as_of: string; currency: string; source: string; value: string};
type Recovery = {as_of: string | null; currency: string; value: string | null; partial: boolean;
  positions: {instrument: string; price_date: string; price: string; local_currency: string; value: string;
    basis: string; source: string; fx: {date: string; source: string} | null}[];
  missing: {instrument: string; reason: string}[]; unverified_splits: string[]};

export function useRecovery(account: string, currency: string, enabled: boolean) {
  const [report, setReport] = useState<{key: string; data: Recovery}>();
  const key = 'portfolios/' + encodeURIComponent(account) + '/recovered-valuation?' + new URLSearchParams({currency});
  useEffect(() => {
    setReport(undefined);
    if (!enabled) return;
    const controller = new AbortController();
    api(key, {signal: controller.signal}).then(data => {
      if (!controller.signal.aborted && data?.currency === currency && Array.isArray(data.positions)) {
        setReport({key, data});
      }
    }).catch(() => {});
    return () => controller.abort();
  }, [key, currency, enabled]);
  return enabled && report?.key === key ? report.data : undefined;
}

export function RecoveryDetails({report}: {report: Recovery}) {
  return <section className="recovered-valuation" aria-label="Avaliação com preços guardados">
    {report.value != null && report.as_of && <p>
      {report.partial ? 'Subtotal estimado' : 'Valor estimado'} · <strong>{chartAmount(report.value, report.currency)}</strong>
      {' · '}<time dateTime={report.as_of}>{chartDate(Date.parse(report.as_of))}</time>
    </p>}
    {!!report.missing.length && <p>Fora do cálculo · {report.missing.map(row => row.instrument).join(', ')}</p>}
    {!!report.unverified_splits.length && <p>Histórico de desdobramentos por confirmar · {report.unverified_splits.join(', ')}</p>}
    <details><summary>Preços e fontes por posição</summary>
      <ul>{report.positions.map(row => <li key={row.instrument}>
        <strong>{row.instrument} · {chartAmount(row.value, report.currency)}</strong>
        <small>{row.basis === 'close' ? 'Fecho' : 'Cotação'} · {chartAmount(row.price, row.local_currency)}
          {' · '}{chartDate(Date.parse(row.price_date))} · {row.source}
          {row.fx && <> · Câmbio de {chartDate(Date.parse(row.fx.date))} · {row.fx.source}</>}</small>
      </li>)}
      {report.missing.map(row => <li key={row.instrument}>{row.instrument} · {row.reason}</li>)}</ul>
    </details>
  </section>;
}

export default function SavedPortfolioValuation({account, currency, recover = false}: {account: string; currency: string; recover?: boolean}) {
  const estimate = useRecovery(account, currency, recover);
  const [snapshot, setSnapshot] = useState<Snapshot | null>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const request = new AbortController();
    api('portfolios/' + encodeURIComponent(account) + '/saved-valuation?' + new URLSearchParams({currency}),
      {signal: request.signal}).then(value => {
      if (!request.signal.aborted) setSnapshot(value?.currency === currency && value.value != null ? value : null);
    }).catch(() => {if (!request.signal.aborted) setFailed(true);});
    return () => request.abort();
  }, [account, currency]);
  if (estimate?.value != null && !estimate.partial) return <RecoveryDetails report={estimate}/>;
  if (failed || snapshot === null) return estimate ? <RecoveryDetails report={estimate}/> : null;
  if (snapshot === undefined) return <p className="muted" role="status">A procurar a última avaliação guardada…</p>;
  return <>{estimate && <RecoveryDetails report={estimate}/>}<section className="saved-valuation" aria-label="Última avaliação guardada">
    <div><h3>Última avaliação guardada</h3><strong>{chartAmount(snapshot.value, snapshot.currency)}</strong></div>
    <p><time dateTime={snapshot.as_of}>{chartDate(Date.parse(snapshot.as_of))}</time> · {snapshot.source}<br/>
      Valor histórico. Pode anteceder movimentos recentes.</p>
  </section></>;
}

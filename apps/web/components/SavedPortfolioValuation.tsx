'use client';

import {useEffect, useState} from 'react';
import {api} from './api';
import {chartAmount, chartDate} from './chartPresentation';

type Snapshot = {as_of: string; currency: string; source: string; value: string};

export default function SavedPortfolioValuation({account, currency}: {account: string; currency: string}) {
  const [snapshot, setSnapshot] = useState<Snapshot | null>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const request = new AbortController();
    api('portfolios/' + encodeURIComponent(account) + '/saved-valuation?' + new URLSearchParams({currency}),
      {signal: request.signal}).then(value => {
      if (!request.signal.aborted) setSnapshot(value);
    }).catch(() => {if (!request.signal.aborted) setFailed(true);});
    return () => request.abort();
  }, [account, currency]);
  if (failed || snapshot === null) return null;
  if (snapshot === undefined) return <p className="muted" role="status">A procurar a última avaliação guardada…</p>;
  return <section className="saved-valuation" aria-label="Última avaliação guardada">
    <div><h3>Última avaliação guardada</h3><strong>{chartAmount(snapshot.value, snapshot.currency)}</strong></div>
    <p><time dateTime={snapshot.as_of}>{chartDate(Date.parse(snapshot.as_of))}</time> · {snapshot.source}<br/>
      Valor histórico. Pode anteceder movimentos recentes.</p>
  </section>;
}

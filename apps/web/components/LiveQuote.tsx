'use client';

import {useEffect, useState} from 'react';
import {api} from './api';
import {chartAmount, chartDate} from './chartPresentation';
import {quoteObservationLag} from './quoteTiming';
import type {QuoteObservation} from './useInstrumentQuotes';

export type Quote = {
  data: {price: string; as_of: string}[];
  currency: string;
  source: string;
  delay: string;
  stale?: boolean;
  fetched_at?: string | null;
  refresh_after_seconds?: number;
  session?: {status: string; calendar?: string; shortened?: boolean; quote_state?: 'at_close' | 'delayed'};
};

export const quoteSessionLabels: Record<string, string> = {
  open: 'Sessão regular em curso',
  closed: 'Sessão regular encerrada',
  before_open: 'Sessão regular ainda por abrir',
  holiday: 'Feriado da bolsa',
  weekend: 'Fim de semana',
};
function quoteKind(session: Quote['session']) {
  if (session?.quote_state === 'at_close') return 'Fecho';
  if (session?.quote_state === 'delayed') return 'Com atraso';
  if (session?.status === 'open') return 'Intradiária';
}

export function QuoteSummary({observation, className}: {observation?: QuoteObservation; className?: string}) {
  const quote = observation?.quote;
  const last = quote?.data[0];
  if (!quote || !last) return <small className={className}>
    {observation?.failed ? 'Cotação indisponível' : 'A obter cotação…'}
  </small>;
  const lag = quoteObservationLag(last.as_of, quote.fetched_at, quote.session?.status);
  const kind = quoteKind(quote.session);
  return <small className={className}>
    Última cotação · {chartAmount(last.price, quote.currency)} por unidade<br/>
    <time dateTime={last.as_of}>{chartDate(Date.parse(last.as_of), true, true)}</time> · {quote.source}
    {kind && ' · ' + kind}
    {quote.session?.calendar && ' · ' + quote.session.calendar}
    {lag && <><br/>{lag}</>}
    {(observation.failed || quote.stale) && ' · Sem atualização'}
  </small>;
}

export default function LiveQuote({id, compact = false}: {id: string; compact?: boolean}) {
  const [state, setState] = useState<{id: string; quote?: Quote; error?: string}>();
  useEffect(() => {
    let active = true;
    let pending = false;
    let timer: number | undefined;
    async function refresh() {
      if (pending || document.hidden) return;
      clearTimeout(timer);
      pending = true;
      let seconds = 60;
      try {
        const quote: Quote = await api('instruments/' + encodeURIComponent(id) + '/quote');
        seconds = quote.refresh_after_seconds ?? seconds;
        if (active) setState({id, quote});
      } catch (error) {
        if (active) setState(previous => ({id, quote: previous?.id === id ? previous.quote : undefined,
          error: (error as Error).message}));
      } finally {
        pending = false;
        if (active) timer = window.setTimeout(refresh, seconds * 1000);
      }
    }
    void refresh();
    document.addEventListener('visibilitychange', refresh);
    return () => {
      active = false;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [id]);
  const current = state?.id === id ? state : undefined;
  const quote = current?.quote;
  const observation = quote?.data[0];
  const session = quote?.session;
  const kind = quoteKind(session);
  const sessionLabel = session && quoteSessionLabels[session.status];
  const lag = observation && quoteObservationLag(observation.as_of, quote?.fetched_at, session?.status);
  const timing = observation && <dl className="quote-timestamps">
    <div><dt>{session?.quote_state === 'at_close' ? 'Cotação no último fecho' : 'Observação do fornecedor'}</dt><dd><time dateTime={observation.as_of}>{chartDate(Date.parse(observation.as_of), true, true)}</time></dd></div>
    {quote?.fetched_at && <div><dt>Última consulta com dados</dt><dd><time dateTime={quote.fetched_at}>{chartDate(Date.parse(quote.fetched_at), true, true)}</time></dd></div>}
    {lag && <div><dt>Idade da cotação na consulta</dt><dd>{lag}</dd></div>}
  </dl>;
  const sessionDetails = <>{sessionLabel && <p className="muted">{sessionLabel}{session?.shortened && ' · Sessão abreviada'}
    {session?.quote_state === 'delayed' && ' · Última observação há mais de 20 minutos'}
    {session?.calendar && ' · ' + session.calendar}</p>}
    <p className="muted">{quote?.delay}</p></>;
  return <section className={compact ? 'live-quote live-quote-compact' : 'panel live-quote'} aria-label="Última cotação">
    <h2>Última cotação</h2>
    {observation && quote ?
      <><strong>{chartAmount(Number(observation.price), quote.currency)}</strong>
        {!compact && timing}
        <p className="muted">{quote.source}{compact && <> · <time dateTime={observation.as_of}>
          {chartDate(Date.parse(observation.as_of), true, true)}</time></>}
          {quote.stale && ' · Cache desatualizada'}
          {kind && ' · ' + kind}
          {!compact && ' · Hora de Lisboa'}</p>
        {compact ? <details className="asset-technical"><summary>Detalhes da cotação</summary>
          {timing}{sessionDetails}
        </details> : sessionDetails}</> :
      !current?.error && <p role="status">{quote ? 'Sem cotação disponível.' : 'A obter cotação…'}</p>}
    {current?.error && <p className="muted" role="status">
      {observation ? `Atualização indisponível. ${current.error}` : current.error}
    </p>}
  </section>;
}

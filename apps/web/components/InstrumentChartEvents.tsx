'use client';

import {useEffect, useState} from 'react';
import {api} from './api';
import {chartDate} from './chartPresentation';
import type {ChartMarker} from './Chart';

type Event = {date: string; source: string} & (
  {type: 'split'; new: string; old: string} | {type: 'ticker_change'; old_symbol: string; new_symbol: string; checked_at?: string | null}
);
type EventReport = {data: Event[]; stale: boolean; warning?: string | null; splits_checked_at?: string | null};

function label(event: Event) {
  return event.type === 'split' ? 'Split ' + event.new + ':' + event.old
    : event.old_symbol + ' → ' + event.new_symbol;
}

export function useInstrumentChartEvents(id: string, start?: string, end?: string) {
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<{key: string; report?: EventReport; error?: string}>();
  const key = start && end ? new URLSearchParams({start, end}).toString() : '';
  useEffect(() => {
    if (!open || !key) return;
    const controller = new AbortController();
    api('instruments/' + encodeURIComponent(id) + '/chart-events?' + key, {signal: controller.signal})
      .then(report => {if (!controller.signal.aborted) setState({key, report});})
      .catch(error => {if (!controller.signal.aborted) setState({key, error: error.message});});
    return () => controller.abort();
  }, [id, key, open]);
  const current = state?.key === key ? state : undefined;
  const markers: ChartMarker[] = open ? (current?.report?.data ?? []).map(event => ({date: event.date, label: label(event)})) : [];
  return {open, setOpen, current, markers};
}

export default function InstrumentChartEvents({events, currency, rows}: {
  events: ReturnType<typeof useInstrumentChartEvents>; currency?: string; rows: Record<string, string>[];
}) {
  const report = events.current?.report;
  return <details open={events.open} onToggle={event => events.setOpen(event.currentTarget.open)}>
    <summary>Eventos no gráfico</summary>
    {events.open && (!events.current ? <p role="status">A consultar eventos…</p> : events.current.error ?
      <p role="alert">{events.current.error}</p> : report && <>
        {report.warning && <p>Histórico de splits indisponível · {report.warning}</p>}
        {report.stale && <p>Inclui eventos em cache desatualizada.</p>}
        {report.splits_checked_at && <p>Histórico de splits verificado em <time dateTime={report.splits_checked_at}>
          {chartDate(Date.parse(report.splits_checked_at), true, true)}</time>.</p>}
        {report.data.length ? <ul>{report.data.map(event => <li key={event.date + ':' + label(event)}>
          <time dateTime={event.date}>{event.date}</time> · {label(event)} · {event.source}
          {event.type === 'split' && <SplitCloses rows={rows} day={event.date} currency={currency}/>}
          {event.type === 'ticker_change' && event.checked_at && <> · verificado em <time dateTime={event.checked_at}>
            {chartDate(Date.parse(event.checked_at), true, true)}</time></>}
        </li>)}</ul> : !report.warning && <p>Sem eventos confirmados no intervalo.</p>}
      </>)}
  </details>;
}

function SplitCloses({rows, day, currency}: {rows: Record<string, string>[]; day: string; currency?: string}) {
  const before = rows.findLast(row => row.date < day);
  const after = rows.find(row => row.date >= day);
  return before && after ? <p>Fechos brutos observados · {before.date} {before.close}{currency && ' ' + currency}
    {' · '}{after.date} {after.close}{currency && ' ' + currency}</p> : null;
}

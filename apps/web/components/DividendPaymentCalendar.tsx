'use client';

import Link from 'next/link';
import {useEffect, useState} from 'react';
import {api} from './api';
import {dividendDate, dividendEventHref, dividendMoney, dividendMonthName, dividendPaymentHref} from './DividendPresentation';
import {formatQuantity} from './chartPresentation';

type Payment = {id: string; instrument_id: string; payment_date: string; received_amount: string; currency: string};
type Announcement = {instrument: string; ex_date: string; payment_date: string | null;
  amount: string | null; currency: string | null; event_key?: string; quantity?: string; quantity_basis?: string};
type Revision = {instrument: string; date: string; currency: string; field: 'payment_date' | 'amount_per_share';
  previous: string; current: string; observed_at: string};
type Forecast = {scheduled?: Announcement[]; stale?: boolean; calendar_unavailable?: string[]; revisions?: Revision[]};
type Event = {key: string; instrument: string; date: string; href: string; predicted?: boolean;
  amount: string | null; currency: string | null; quantity?: string; exDate?: string};

const weekdays = ['Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb', 'Dom'];
const monthKey = (date: Date) => date.toISOString().slice(0, 7);
const lisbonDay = () => new Date().toLocaleDateString('sv-SE', {timeZone: 'Europe/Lisbon'});

function useCalendarReport<T>(path: string | undefined, attempt: number) {
  const [report, setReport] = useState<{path: string; attempt: number; data?: T; error?: boolean}>();
  useEffect(() => {
    if (!path) return;
    const request = new AbortController();
    api(path, {signal: request.signal}).then(data => {
      if (!request.signal.aborted) setReport({path, attempt, data});
    }).catch(() => {
      if (!request.signal.aborted) setReport({path, attempt, error: true});
    });
    return () => request.abort();
  }, [path, attempt]);
  return report?.path === path && report?.attempt === attempt ? report : undefined;
}

export default function DividendPaymentCalendar({account, hidden, requestedMonth, onMonth}: {
  account: string; hidden: boolean; requestedMonth: string | null; onMonth: (month?: string) => void;
}) {
  const today = lisbonDay();
  const currentMonth = today.slice(0, 7);
  const currentYear = Number(today.slice(0, 4));
  const firstMonth = (currentYear - 9) + '-01';
  const lastMonth = monthKey(new Date(Date.UTC(currentYear, Number(currentMonth.slice(5)) + 11, 1)));
  const selected = requestedMonth && /^\d{4}-(0[1-9]|1[0-2])$/.test(requestedMonth) &&
    requestedMonth >= firstMonth && requestedMonth <= lastMonth ? requestedMonth : currentMonth;
  const year = Number(selected.slice(0, 4));
  const month = Number(selected.slice(5)) - 1;
  const title = dividendMonthName(year, month) + ' de ' + year;
  const range = new URLSearchParams({start: year + '-01-01'});
  if (year < currentYear) range.set('end', year + '-12-31');
  const root = 'portfolios/' + encodeURIComponent(account) + '/';
  const [attempt, setAttempt] = useState(0);
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  const paid = useCalendarReport<{data: Payment[]}>(year <= currentYear ? root + 'dividend-payments?' + range : undefined, attempt);
  const forecast = useCalendarReport<Forecast>(root + 'dividend-projection', attempt);
  const events: Event[] = (paid?.data?.data ?? []).map(row => ({
    key: 'paid:' + row.id, instrument: row.instrument_id, date: row.payment_date,
    href: dividendPaymentHref(account, row.payment_date, row.id), amount: row.received_amount, currency: row.currency,
  }));
  const upcoming = (forecast?.data?.scheduled ?? []).flatMap((row, index): Event[] =>
    row.payment_date && row.payment_date >= today ? [{
      key: 'announced:' + row.instrument + ':' + (row.event_key ?? index), instrument: row.instrument, date: row.payment_date,
      href: dividendEventHref(row.instrument, account, row.ex_date, row.event_key),
      predicted: true, amount: row.amount, currency: row.currency,
      quantity: row.quantity_basis === 'eligible_position' ? row.quantity : undefined, exDate: row.ex_date,
    }] : []).sort((left, right) => left.date.localeCompare(right.date));
  const latest = [...events].sort((left, right) => right.date.localeCompare(left.date))[0];
  const next = upcoming[0];
  const agendaEnd = new Date(Date.parse(today) + 90 * 86400000).toISOString().slice(0, 10);
  const nextNinetyDays = upcoming.filter(event => event.date <= agendaEnd);
  const days = new Map<string, Event[]>();
  for (const event of [...events, ...upcoming]) {
    if (!event.date.startsWith(selected + '-')) continue;
    const day = days.get(event.date) ?? [];
    day.push(event);
    days.set(event.date, day);
  }
  const offset = (new Date(Date.UTC(year, month, 1)).getUTCDay() + 6) % 7;
  const dayCount = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  const cells = Math.ceil((offset + dayCount) / 7) * 7;
  const loading = (year <= currentYear && !paid) || !forecast;
  const hasError = paid?.error || forecast?.error;
  const amount = (event: Event) => event.amount != null && event.currency
    ? dividendMoney(event.amount, event.currency, hidden) : 'Montante por confirmar';
  const status = (event: Event) => event.predicted ? 'Anunciado · bruto estimado' : 'Recebido · líquido';
  function revisionsFor(event: Event) {
    if (!event.predicted) return [];
    const matches = (forecast?.data?.revisions ?? []).filter(row =>
      row.instrument === event.instrument && row.date === event.exDate && row.currency === event.currency);
    return (['payment_date', 'amount_per_share'] as const).flatMap(field => {
      const latest = matches.filter(row => row.field === field)
        .sort((left, right) => right.observed_at.localeCompare(left.observed_at))[0];
      return latest ? [latest] : [];
    });
  }
  function agendaEntry(event: Event, includeMonth = false) {
    return <li key={event.key} data-predicted={Boolean(event.predicted)}>
      <time dateTime={event.date}>{includeMonth ? dividendDate(event.date) : event.date.slice(8)}</time>
      <div><Link href={event.href}>{event.instrument}</Link><small>{status(event)}</small>
        {event.quantity !== undefined && <small>Quantidade elegível · {hidden ? '••••' : formatQuantity(event.quantity)}</small>}
        {revisionsFor(event).map(revision => <small className="dividend-agenda-revision" key={revision.field}>
          {revision.field === 'payment_date' ? <>Data revista · {dividendDate(revision.previous)} → {dividendDate(revision.current)}</> :
            <>Montante por ação revisto · {dividendMoney(revision.previous, revision.currency, hidden)} →{' '}
              {dividendMoney(revision.current, revision.currency, hidden)}</>}
        </small>)}
      </div>
      <strong>{amount(event)}</strong>
    </li>;
  }
  function move(delta: number) {
    onMonth(monthKey(new Date(Date.UTC(year, month + delta, 1))));
  }

  return <section className="payment-calendar" aria-label="Calendário de pagamentos">
    <div className="payment-calendar-top">
      <h2 aria-live="polite">{title}</h2>
      <div className="payment-calendar-navigation" role="group" aria-label="Navegar por mês">
        <button type="button" aria-label="Mês anterior" disabled={selected <= firstMonth} onClick={() => move(-1)}>‹</button>
        <button type="button" onClick={() => onMonth()} disabled={selected === currentMonth}>Este mês</button>
        <button type="button" aria-label="Mês seguinte" disabled={selected >= lastMonth} onClick={() => move(1)}>›</button>
      </div>
    </div>
    {(latest || next) && <div className="payment-calendar-highlights">
      {([[latest, 'Último recebido em ' + year], [next, 'Próximo anunciado']] as const).map(([event, label]) => event &&
        <button type="button" key={label} onClick={() => onMonth(event.date.slice(0, 7))}
          className="payment-highlight" data-predicted={Boolean(event.predicted)}>
          <span>{label}</span>
          <strong>{event.instrument}</strong>
          <span><time dateTime={event.date}>{event.date.split('-').reverse().join('/')}</time> · {amount(event)}</span>
        </button>)}
    </div>}
    {forecast?.data && <details className="payment-agenda upcoming-dividend-agenda">
      <summary>Próximos 90 dias · {nextNinetyDays.length} {nextNinetyDays.length === 1 ? 'pagamento' : 'pagamentos'}</summary>
      {nextNinetyDays.length > 0 ? <ul>{nextNinetyDays.map(event => agendaEntry(event, true))}</ul> :
        <p>Sem datas de pagamento anunciadas para este intervalo.</p>}
      {!!forecast.data.calendar_unavailable?.length && <p className="muted">Cobertura parcial dos anúncios.</p>}
    </details>}
    <div className="payment-calendar-legend">
      <span data-predicted="false">Recebido</span><span data-predicted="true">Anunciado</span>
    </div>
    <div className="payment-calendar-grid" aria-hidden="true">
      {weekdays.map(day => <span className="payment-weekday" key={day}>{day}</span>)}
      {Array.from({length: cells}, (_, index) => {
        const day = index - offset + 1;
        if (day < 1 || day > dayCount) return <div key={index} className="payment-day payment-day-outside"/>;
        const date = selected + '-' + String(day).padStart(2, '0');
        const items = days.get(date) ?? [];
        return <div key={index} className="payment-day" data-today={mounted && date === today}>
          <span className="payment-day-number">{day}</span>
          {items.slice(0, 2).map(event => <span key={event.key} className="payment-day-event"
            data-predicted={Boolean(event.predicted)}>
            <span>{event.instrument}</span>
            {event.amount != null && event.currency && <small>{amount(event)}</small>}
          </span>)}
          {items.length > 2 && <small className="payment-day-more">+{items.length - 2}</small>}
        </div>;
      })}
    </div>
    <section className="payment-agenda" aria-label="Pagamentos do mês">
      <h3>Pagamentos do mês</h3>
      {loading && <p role="status">A obter pagamentos…</p>}
      {hasError && <p role="status">{paid?.error && 'Recebidos indisponíveis. '}
        {forecast?.error && 'Anúncios indisponíveis. '}
        <button type="button" onClick={() => setAttempt(value => value + 1)}>Tentar novamente</button></p>}
      {forecast?.data?.stale && <p className="muted">Anúncios em cache desatualizados.</p>}
      {!!forecast?.data?.calendar_unavailable?.length && <p className="muted">Cobertura parcial dos anúncios.</p>}
      {!days.size && !loading && !hasError && <p className="muted">Sem pagamentos registados ou anunciados neste mês.</p>}
      {!!days.size && <ul>
        {[...days].sort(([left], [right]) => left.localeCompare(right)).flatMap(([, items]) => items.map(event => agendaEntry(event)))}
      </ul>}
    </section>
  </section>;
}

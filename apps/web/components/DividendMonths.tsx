'use client';

import {useEffect, useRef, type KeyboardEvent} from 'react';
import {dividendMonthKey, dividendMonthName, type MonthlyDividends} from './DividendPresentation';

const monthNames = Array.from({length: 12}, (_, index) =>
  new Intl.DateTimeFormat('pt-PT', {month: 'short', timeZone: 'UTC'})
    .format(new Date(Date.UTC(2020, index, 1))));

export default function DividendMonths({year, totals, month, onMonth, label, incomplete = false, incompleteMonths, onMoveYear, focusMonth, eventMonths}: {
  year: number; totals?: MonthlyDividends;
  month?: number; onMonth: (value?: number) => void; label: string; incomplete?: boolean; incompleteMonths?: Set<number>;
  onMoveYear?: (year: number, month: number) => void; focusMonth?: number;
  eventMonths?: Set<number>;
}) {
  const monthKeys = monthNames.map((_, index) => dividendMonthKey(year, index));
  const today = new Date();
  const grid = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (focusMonth !== undefined) grid.current?.querySelector<HTMLButtonElement>(`[data-month="${focusMonth}"]`)?.focus();
  }, [year, focusMonth]);

  function move(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const columns = grid.current ? getComputedStyle(grid.current).gridTemplateColumns.split(' ').length : 1;
    const changes: Record<string, number> = {ArrowLeft: -1, ArrowRight: 1, ArrowUp: -columns, ArrowDown: columns,
      Home: -index, End: 11 - index};
    if (!Object.hasOwn(changes, event.key)) return;
    event.preventDefault();
    const target = new Date(Date.UTC(year, index + changes[event.key], 1));
    const next = target.getUTCMonth();
    if (target.getUTCFullYear() !== year) {
      onMoveYear?.(target.getUTCFullYear(), next);
    } else {
      onMonth(next);
      grid.current?.querySelector<HTMLButtonElement>(`[data-month="${next}"]`)?.focus();
    }
  }

  return <div className="dividend-months" role="group" aria-label={label}>
    <div className="dividend-month-heading"><strong>{label}</strong>
      <button type="button" aria-pressed={month === undefined} onClick={() => onMonth(undefined)}>Ano completo</button>
    </div>
    {year === today.getFullYear() && <p className="muted dividend-year-note">Ano em curso</p>}
    <div className="dividend-month-grid" ref={grid}>
      {monthNames.map((name, index) => {
        const hasAmount = Object.values(totals?.[monthKeys[index]] ?? {}).some(amount => Number(amount) !== 0);
        const future = year === today.getFullYear() && index > today.getMonth();
        const partial = incomplete || incompleteMonths?.has(index);
        const hasEvents = eventMonths?.has(index) ?? false;
        const state = partial && (!future || hasAmount || hasEvents) ? 'Parcial' :
          hasEvents ? 'Com eventos' : hasAmount ? 'Com valores' : future ? 'Futuro' : eventMonths ? 'Sem eventos' : 'Sem valores';
        return <button type="button" key={name} className="dividend-month"
          data-has-amount={hasAmount} data-has-events={hasEvents} data-month={index} onKeyDown={event => move(event, index)}
          aria-label={dividendMonthName(year, index) + ' · ' + state}
          aria-pressed={month === index} onClick={() => onMonth(month === index ? undefined : index)}>
          <strong>{name}</strong>
          <span>{state}</span>
        </button>;
      })}
    </div>
  </div>;
}

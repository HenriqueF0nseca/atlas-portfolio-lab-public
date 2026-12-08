'use client';

import Link from 'next/link';
import {useEffect, useRef, useState, type CSSProperties, type ReactNode} from 'react';
import {api} from './api';
import {dividendDate, dividendEventHref, dividendMoney, dividendMonthName, dividendPaymentHref} from './DividendPresentation';
import {dashboardYield, dividendCagr, dividendSum, type DividendYieldRow} from './dividendDashboardMath';
import {useInstrumentNames} from './useInstrumentNames';

type Payment = {id: string; instrument_id: string; payment_date: string; received_amount: string;
  currency: string; reconciled_ex_date?: string | null};
type Announcement = {instrument: string; ex_date: string; payment_date: string | null; event_key?: string;
  amount: string | null; currency: string | null; quantity?: string};
type Projection = {scheduled?: Announcement[]; stale?: boolean; calendar_unavailable?: string[];
  metrics?: {yields: DividendYieldRow[]; growth: {inception?: string | null}}};
type Event = {key: string; id: string; date: string; exDate?: string | null; href: string; announced: boolean;
  amount: string | null; unit: string | null; quantity?: string};

const colors = ['var(--accent)', 'var(--positive)', '#5977b8', '#b86b43', '#ad688d', '#54868a'];
const percentage = new Intl.NumberFormat('pt-PT', {style: 'percent', maximumFractionDigits: 2});
const signedPercent = new Intl.NumberFormat('pt-PT', {style: 'percent', maximumFractionDigits: 1, signDisplay: 'exceptZero'});
const shortMonth = new Intl.DateTimeFormat('pt-PT', {month: 'short', timeZone: 'UTC'});
const monthKey = (year: number, month: number) => new Date(Date.UTC(year, month, 1)).toISOString().slice(0, 7);
function assetColor(id: string) {
  const index = [...id].reduce((hash, char) => (hash * 31 + char.charCodeAt(0)) % colors.length, 0);
  return {'--dividend-asset': colors[index]} as CSSProperties;
}

function useReport<T>(path: string, attempt: number) {
  const [state, setState] = useState<{path: string; attempt: number; data?: T; error?: boolean}>();
  useEffect(() => {
    const controller = new AbortController();
    api(path, {signal: controller.signal}).then(data => {
      if (!controller.signal.aborted) setState({path, attempt, data});
    }).catch(() => {
      if (!controller.signal.aborted) setState({path, attempt, error: true});
    });
    return () => controller.abort();
  }, [path, attempt]);
  return state?.path === path && state.attempt === attempt ? state : undefined;
}

export default function DividendDashboard({account, currency, hidden, requestedPeriod, selectedMonth, selectedUnit, update, advancedViews}: {
  account: string; currency?: string; hidden: boolean; requestedPeriod: string | null;
  selectedMonth: string | null; selectedUnit: string; update: (values: Record<string, string | undefined>) => void;
  advancedViews: ReactNode;
}) {
  const today = new Date().toLocaleDateString('sv-SE', {timeZone: 'Europe/Lisbon'});
  const currentYear = Number(today.slice(0, 4));
  const currentMonth = Number(today.slice(5, 7)) - 1;
  const earliest = currentYear - 9;
  const requestedYear = Number(requestedPeriod);
  const history = requestedPeriod === 'history';
  const future = requestedPeriod === 'future';
  const year = Number.isInteger(requestedYear) && requestedYear >= earliest && requestedYear <= currentYear + 1
    ? requestedYear : currentYear;
  const root = 'portfolios/' + encodeURIComponent(account) + '/';
  const [attempt, setAttempt] = useState(0);
  const paid = useReport<{data: Payment[]}>(root + 'dividend-payments?start=' + earliest + '-01-01', attempt);
  const projection = useReport<Projection>(root + 'dividend-projection?include_metrics=true', attempt);
  const received = (paid?.data?.data ?? []).map<Event>(row => ({
    key: 'paid:' + row.id, id: row.instrument_id, date: row.payment_date, exDate: row.reconciled_ex_date,
    href: dividendPaymentHref(account, row.payment_date, row.id), announced: false, amount: row.received_amount, unit: row.currency,
  }));
  const announcements = (projection?.data?.scheduled ?? []).flatMap<Event>(row => row.payment_date ? [{
    key: 'announced:' + row.instrument + ':' + (row.event_key ?? row.ex_date + ':' + row.payment_date),
    id: row.instrument, date: row.payment_date, exDate: row.ex_date, quantity: row.quantity,
    href: dividendEventHref(row.instrument, account, row.ex_date, row.event_key),
    announced: true, amount: row.amount, unit: row.currency,
  }] : []);
  const units = [...new Set([...received, ...announcements].flatMap(row => row.unit ? [row.unit] : [])
    .concat(projection?.data?.metrics?.yields.flatMap(row => row.currency ? [row.currency] : []) ?? []))].sort();
  const unit = units.includes(selectedUnit) ? selectedUnit : currency && units.includes(currency) ? currency : units[0] ?? currency ?? 'EUR';
  const periods = history ? Array.from({length: 10}, (_, index) => String(earliest + index)) :
    Array.from({length: 12}, (_, index) => future ? monthKey(currentYear, currentMonth + index) : monthKey(year, index));
  const activeMonth = selectedMonth && periods.includes(selectedMonth) && !history ? selectedMonth : undefined;
  const barScroll = useRef<HTMLDivElement>(null);
  const [barBounds, setBarBounds] = useState({before: false, after: false});
  const focusPeriod = activeMonth ?? (history ? String(currentYear) : future ? periods[0] :
    monthKey(year, year === currentYear ? currentMonth : year < currentYear ? 11 : 0));
  useEffect(() => {
    const scroll = barScroll.current;
    if (!scroll) return;
    const target = scroll.querySelector<HTMLElement>(`[data-period="${focusPeriod}"]`);
    if (target && scroll.scrollWidth > scroll.clientWidth) {
      scroll.scrollLeft = target.offsetLeft - (scroll.clientWidth - target.offsetWidth) / 2;
    }
    const measure = () => setBarBounds({
      before: scroll.scrollLeft > 1, after: scroll.scrollLeft + scroll.clientWidth < scroll.scrollWidth - 1,
    });
    measure();
    const resize = new ResizeObserver(measure);
    resize.observe(scroll);
    scroll.addEventListener('scroll', measure, {passive: true});
    return () => {resize.disconnect(); scroll.removeEventListener('scroll', measure);};
  }, [focusPeriod]);
  const scoped = (history ? received : future ? announcements : [...received, ...announcements])
    .filter(row => (row.unit === unit || row.unit === null) && periods.includes(row.date.slice(0, history ? 4 : 7)));
  const onlyReceipts = received.filter(row => row.unit === unit);
  const buckets = periods.map(key => {
    const events = scoped.filter(row => row.date.startsWith(key));
    const sums = new Map<string, {id: string; announced: boolean; amount: string}>();
    for (const row of events) {
      if (row.amount == null) continue;
      const segmentKey = row.id + ':' + row.announced;
      const previous = sums.get(segmentKey);
      sums.set(segmentKey, {id: row.id, announced: row.announced, amount: dividendSum([previous?.amount ?? '0', row.amount])});
    }
    return {key, events, segments: [...sums.values()].sort((a, b) => Number(a.announced) - Number(b.announced) || a.id.localeCompare(b.id)),
      net: dividendSum(events.filter(row => !row.announced && row.amount != null).map(row => row.amount!)),
      gross: dividendSum(events.filter(row => row.announced && row.amount != null).map(row => row.amount!))};
  });
  const peak = Math.max(0, ...buckets.map(bucket => Number(bucket.net) + Number(bucket.gross)));
  const timeline = scoped.filter(row => !activeMonth || row.date.startsWith(activeMonth))
    .sort((left, right) => future ? left.date.localeCompare(right.date) : right.date.localeCompare(left.date));
  const rowsByMonth = new Map<string, Event[]>();
  for (const row of timeline) {
    const key = row.date.slice(0, 7);
    const group = rowsByMonth.get(key) ?? [];
    group.push(row);
    rowsByMonth.set(key, group);
  }
  const names = useInstrumentNames(timeline.map(row => row.id));
  const selectedData = activeMonth ? buckets.filter(bucket => bucket.key === activeMonth) : buckets;
  const totalNet = dividendSum(selectedData.map(bucket => bucket.net));
  const totalGross = dividendSum(selectedData.map(bucket => bucket.gross));
  const metrics = projection?.data?.metrics;
  const cagr = paid?.data ? dividendCagr(onlyReceipts.flatMap(row => row.amount == null ? [] : [{date: row.date, amount: row.amount}]),
    metrics?.growth?.inception, currentYear, earliest) : undefined;
  const money = (amount: string) => dividendMoney(amount, unit, hidden);
  const rate = (value?: number) => value === undefined ? '—' : hidden ? '••••' : percentage.format(value);
  const loadError = paid?.error || projection?.error;
  const changePeriod = (period: string) => update({divPeriod: period, divMonth: undefined});
  const yearOptions = Array.from({length: 11}, (_, index) => currentYear + 1 - index);
  const periodTitle = history ? 'Desde ' + earliest : future ? 'Próximos 12 meses' : String(year);
  const titleFor = (key: string) => key.length === 4 ? key : dividendMonthName(Number(key.slice(0, 4)), Number(key.slice(5)) - 1) + ' de ' + key.slice(0, 4);

  return <section className="dividend-dashboard" aria-label="Painel de dividendos">
    <dl className="dividend-dashboard-metrics">
      <div><dt>Total líquido recebido</dt><dd>{paid?.data ? money(dividendSum(onlyReceipts.map(row => row.amount!))) : '—'}</dd>
        <small>Desde {earliest}</small></div>
      <div><dt>Rendibilidade estimada</dt><dd>{rate(metrics && dashboardYield(metrics.yields, unit, 'market_value'))}</dd><small>Valor de mercado</small></div>
      <div><dt>YoC estimado</dt><dd>{rate(metrics && dashboardYield(metrics.yields, unit, 'cost'))}</dd><small>Custo das posições</small></div>
      <div><dt>CAGR dos recebidos</dt><dd>{rate(cagr)}</dd><small>Anos completos</small></div>
    </dl>
    <div className="dividend-dashboard-toolbar">
      <div className="dividend-dashboard-periods" role="group" aria-label="Período dos dividendos">
        <button type="button" aria-pressed={future} onClick={() => changePeriod('future')}>Previsão</button>
        <button type="button" aria-pressed={history} onClick={() => changePeriod('history')}>Histórico</button>
        <label>Ano<select aria-label="Ano dos dividendos" value={future || history ? '' : year} onChange={event => changePeriod(event.target.value)}>
          <option value="" disabled>Escolher ano</option>
          {yearOptions.map(option => <option key={option}>{option}</option>)}
        </select></label>
      </div>
      <div className="dividend-dashboard-periods">
        {units.length > 1 && <label>Moeda<select aria-label="Moeda do gráfico" value={unit}
          onChange={event => update({divCurrency: event.target.value})}>{units.map(option => <option key={option}>{option}</option>)}</select></label>}
        <button type="button" onClick={() => update({view: 'calendar', paymentMonth: activeMonth})}>Calendário</button>
      </div>
    </div>
    <div className="dividend-dashboard-chart">
      <header><h2>{periodTitle}</h2><div className="dividend-dashboard-key">
        <span>Recebido líquido <strong>{paid?.data ? money(totalNet) : '—'}</strong></span>
        <span data-announced="true">Anunciado bruto <strong>{projection?.data ? money(totalGross) : '—'}</strong></span>
      </div></header>
      {(barBounds.before || barBounds.after) && <div className="dividend-bars-navigation" role="group" aria-label="Percorrer o gráfico">
        <button type="button" disabled={!barBounds.before} aria-label="Ver períodos anteriores"
          onClick={() => barScroll.current?.scrollBy(-240, 0)}>‹</button>
        <button type="button" disabled={!barBounds.after} aria-label="Ver períodos seguintes"
          onClick={() => barScroll.current?.scrollBy(240, 0)}>›</button>
      </div>}
      <div ref={barScroll} className="dividend-bars" role="group" aria-label={history ? 'Dividendos por ano' : 'Dividendos por mês'}
        style={{gridTemplateColumns: `repeat(${periods.length}, minmax(58px, 1fr))`}}>
        {buckets.map(bucket => {
          const label = titleFor(bucket.key);
          const previousKey = (year - 1) + bucket.key.slice(4);
          const comparable = !future && !history && paid?.data && year > earliest && bucket.key < today.slice(0, 7);
          const previous = comparable ? Number(dividendSum(onlyReceipts.filter(row => row.date.startsWith(previousKey)).map(row => row.amount!))) : 0;
          const change = previous > 0 ? (Number(bucket.net) - previous) / previous : undefined;
          const displayTotal = Number(bucket.net) || !Number(bucket.gross) ? bucket.net : bucket.gross;
          return <button key={bucket.key} type="button" data-period={bucket.key} aria-pressed={activeMonth === bucket.key}
            aria-label={hidden ? label : `${label} · Recebido ${paid?.data ? money(bucket.net) : 'indisponível'} · Anunciado ${projection?.data ? money(bucket.gross) : 'indisponível'}`}
            onClick={() => history ? changePeriod(bucket.key) : update({divMonth: activeMonth === bucket.key ? undefined : bucket.key})}>
            <span className="dividend-bar-track" aria-hidden="true">
              {!hidden && peak > 0 && bucket.segments.map(segment => <span key={segment.id + ':' + segment.announced}
                className="dividend-bar-segment" data-announced={segment.announced}
                style={{...assetColor(segment.id), height: (Number(segment.amount) / peak) * 100 + '%'}}/>)}
            </span>
            <span>{history ? bucket.key : shortMonth.format(new Date(bucket.key + '-01T00:00:00Z'))}</span>
            <strong>{hidden ? '••••' : !paid?.data && !Number(bucket.gross) ? '—' : money(displayTotal)}</strong>
            {!!Number(bucket.net) && !!Number(bucket.gross) && <small className="dividend-announced-amount">+ {money(bucket.gross)}</small>}
            {!hidden && change !== undefined && <small data-change={Math.sign(change)} title="Recebido face ao mesmo mês do ano anterior">{signedPercent.format(change)}</small>}
          </button>;
        })}
      </div>
    </div>
    <details className="dividend-advanced-views"><summary>Mais vistas</summary>{advancedViews}</details>
    <section className="dividend-timeline" aria-label="Pagamentos de dividendos">
      <header><h2>{activeMonth ? titleFor(activeMonth) : 'Pagamentos'}</h2>
        {activeMonth && <button type="button" onClick={() => update({divMonth: undefined})}>Todos os meses</button>}</header>
      {(!paid || !projection) && <p role="status">A obter dividendos…</p>}
      {loadError && <p role="status">{paid?.error && 'Recebidos indisponíveis. '}{projection?.error && 'Anúncios indisponíveis. '}
        <button type="button" onClick={() => setAttempt(value => value + 1)}>Tentar novamente</button></p>}
      {projection?.data?.stale && <p className="muted">Anúncios em cache desatualizados.</p>}
      {!!projection?.data?.calendar_unavailable?.length && <p className="muted">Cobertura parcial dos anúncios.</p>}
      {!timeline.length && paid?.data && projection?.data && <p className="muted">Sem pagamentos neste período.</p>}
      {!!timeline.length && <div className="dividend-timeline-columns" aria-hidden="true">
        <span>Ativo</span><span>Estado</span><div><span>Ex-dividendo</span><span>Pagamento</span></div><span>Montante</span>
      </div>}
      {[...rowsByMonth].map(([key, events]) => <section key={key} className="dividend-timeline-month" aria-label={titleFor(key)}>
        <h3>{titleFor(key)}</h3>
        <ul>{events.map(row => <li key={row.key} className="dividend-timeline-row" style={assetColor(row.id)}>
          <div className="dividend-timeline-asset"><span aria-hidden="true"/><div><Link href={row.href}>{names[row.id] ?? row.id}</Link>
            {(names[row.id] || (row.quantity && !hidden)) && <small>{[names[row.id] && row.id,
              row.quantity && !hidden && '×' + Number(row.quantity).toLocaleString('pt-PT')].filter(Boolean).join(' · ')}</small>}</div></div>
          <span className="dividend-timeline-status" data-announced={row.announced}>{row.announced ? 'Anunciado' : 'Recebido'}</span>
          <dl><div><dt>Ex-dividendo</dt><dd>{dividendDate(row.exDate)}</dd></div><div><dt>Pagamento</dt>
            <dd><time dateTime={row.date}>{dividendDate(row.date)}</time></dd></div></dl>
          <strong>{row.amount != null && row.unit ? dividendMoney(row.amount, row.unit, hidden) : 'Por confirmar'}</strong>
        </li>)}</ul>
      </section>)}
    </section>
  </section>;
}

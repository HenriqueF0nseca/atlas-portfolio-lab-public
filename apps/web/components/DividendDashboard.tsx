'use client';

import Link from 'next/link';
import {useEffect, useId, useRef, useState, type CSSProperties, type ReactNode} from 'react';
import {api} from './api';
import {dividendDate, dividendEventHref, dividendMoney, dividendMonthName, dividendPaymentHref} from './DividendPresentation';
import {dashboardYield, dividendCagr, dividendSum, type DividendYieldRow} from './dividendDashboardMath';
import {useInstrumentNames} from './useInstrumentNames';

type Payment = {id: string; instrument_id: string; payment_date: string; received_amount: string;
  currency: string; reconciled_ex_date?: string | null};
type Announcement = {instrument: string; ex_date: string; payment_date: string | null; event_key?: string;
  amount: string | null; currency: string | null; quantity?: string};
type Projection = {scheduled?: Announcement[]; stale?: boolean; calendar_unavailable?: string[];
  data?: {instrument: string; currency: string; annual_estimate: string}[];
  unavailable?: string[]; incomplete?: string[];
  totals?: Record<string, string>;
  metrics?: {yields: DividendYieldRow[]; growth: {inception?: string | null}}};
type Event = {key: string; id: string; date: string; exDate?: string | null; href: string; announced: boolean;
  amount: string | null; unit: string | null; quantity?: string};
type EligibleDistribution = {quantity: string; payment_records?: {id: string}[]};

const colors = ['var(--accent)', 'var(--positive)', '#5977b8', '#b86b43', '#ad688d', '#54868a'];
const percentage = new Intl.NumberFormat('pt-PT', {style: 'percent', maximumFractionDigits: 2});
const signedPercent = new Intl.NumberFormat('pt-PT', {style: 'percent', maximumFractionDigits: 1, signDisplay: 'exceptZero'});
const shortMonth = new Intl.DateTimeFormat('pt-PT', {month: 'short', timeZone: 'UTC'});
const monthKey = (year: number, month: number) => new Date(Date.UTC(year, month, 1)).toISOString().slice(0, 7);
function assetColor(id: string) {
  const index = [...id].reduce((hash, char) => (hash * 31 + char.charCodeAt(0)) % colors.length, 0);
  return {'--dividend-asset': colors[index]} as CSSProperties;
}

function useReport<T>(path: string | undefined, attempt: number) {
  const [state, setState] = useState<{path: string; attempt: number; data?: T; error?: boolean}>();
  useEffect(() => {
    if (!path) return;
    const controller = new AbortController();
    api(path, {signal: controller.signal}).then(data => {
      if (!controller.signal.aborted) setState({path, attempt, data});
    }).catch(() => {
      if (!controller.signal.aborted) setState({path, attempt, error: true});
    });
    return () => controller.abort();
  }, [path, attempt]);
  return state?.path === path && state?.attempt === attempt ? state : undefined;
}

function dateSpan(dates: (string | null | undefined)[]) {
  const known = dates.filter((date): date is string => Boolean(date)).sort();
  const first = known[0], last = known.at(-1);
  return first === last ? dividendDate(first) : dividendDate(first) + ' a ' + dividendDate(last);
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
  const [tooltip, setTooltip] = useState<{key: string; left: number; top: number}>();
  const tooltipId = useId();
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
  const needsQuantities = !history && !future && timeline.some(row => !row.announced);
  const eligibilityStart = new Date(Date.UTC(year - 1, 9, 1)).toISOString().slice(0, 10);
  const eligible = useReport<{data: EligibleDistribution[]; stale?: boolean}>(needsQuantities ?
    root + 'dividends?start=' + eligibilityStart + (year < currentYear ? '&end=' + year + '-12-31' : '') : undefined, attempt);
  const eligibleByPayment = new Map<string, EligibleDistribution | null>();
  if (!eligible?.data?.stale) {
    for (const event of eligible?.data?.data ?? []) {
      for (const record of event.payment_records ?? []) {
        eligibleByPayment.set(record.id, eligibleByPayment.has(record.id) ? null : event);
      }
    }
  }
  const rowsByMonth = new Map<string, Map<string, Event[]>>();
  for (const row of timeline) {
    const month = row.date.slice(0, 7);
    const groups = rowsByMonth.get(month) ?? new Map<string, Event[]>();
    const linked = row.announced ? undefined : eligibleByPayment.get(row.key.slice(5));
    const linkedPayment = linked?.payment_records?.[0]?.id;
    const groupKey = row.announced ? row.key : JSON.stringify(
      linkedPayment ? [row.id, 'event', linkedPayment] : [row.id, row.date, row.exDate],
    );
    const group = groups.get(groupKey) ?? [];
    group.push(row);
    groups.set(groupKey, group);
    rowsByMonth.set(month, groups);
  }
  const nextPayment = announcements.filter(row => row.date >= today && (row.unit === unit || !row.unit))
    .sort((left, right) => left.date.localeCompare(right.date))[0];
  const estimates = future ? (projection?.data?.data ?? []).filter(row => row.currency === unit)
    .sort((left, right) => Number(right.annual_estimate) - Number(left.annual_estimate)) : [];
  const names = useInstrumentNames([...scoped.map(row => row.id), ...estimates.map(row => row.instrument),
    ...(nextPayment ? [nextPayment.id] : [])]);
  const selectedData = activeMonth ? buckets.filter(bucket => bucket.key === activeMonth) : buckets;
  const totalNet = dividendSum(selectedData.map(bucket => bucket.net));
  const totalGross = dividendSum(selectedData.map(bucket => bucket.gross));
  const metrics = projection?.data?.metrics;
  const cagr = paid?.data ? dividendCagr(onlyReceipts.flatMap(row => row.amount == null ? [] : [{date: row.date, amount: row.amount}]),
    metrics?.growth?.inception, currentYear, earliest) : undefined;
  const money = (amount: string) => dividendMoney(amount, unit, hidden);
  const thisMonth = today.slice(0, 7);
  const monthNet = dividendSum(onlyReceipts.filter(row => row.date.startsWith(thisMonth))
    .map(row => row.amount!));
  const rate = (value?: number) => value === undefined ? '—' : hidden ? '••••' : percentage.format(value);
  const loadError = paid?.error || projection?.error;
  const changePeriod = (period: string) => update({divPeriod: period, divMonth: undefined});
  const yearOptions = Array.from({length: 11}, (_, index) => currentYear + 1 - index);
  const periodTitle = history ? 'Desde ' + earliest : future ? 'Próximos 12 meses' : String(year);
  const titleFor = (key: string) => key.length === 4 ? key : dividendMonthName(Number(key.slice(0, 4)), Number(key.slice(5)) - 1) + ' de ' + key.slice(0, 4);
  const tooltipBucket = hidden ? undefined : buckets.find(bucket => bucket.key === tooltip?.key);
  const tooltipPayments = tooltipBucket?.segments.filter(segment => segment.announced === future) ?? [];
  const activeBucket = buckets.find(bucket => bucket.key === activeMonth);
  const selectedAssets = new Map<string, {paid?: string; announced?: string; pending?: boolean}>();
  for (const segment of activeBucket?.segments ?? []) {
    const amounts = selectedAssets.get(segment.id) ?? {};
    selectedAssets.set(segment.id, {...amounts, [segment.announced ? 'announced' : 'paid']: segment.amount});
  }
  for (const event of activeBucket?.events ?? []) {
    if (event.announced && event.amount == null) {
      selectedAssets.set(event.id, {...selectedAssets.get(event.id), pending: true});
    }
  }
  function showTooltip(key: string, target: HTMLButtonElement) {
    if (hidden) return;
    const chart = target.closest('.dividend-dashboard-chart')?.getBoundingClientRect();
    if (!chart) return;
    const bar = target.getBoundingClientRect();
    setTooltip({key, left: bar.left + bar.width / 2 - chart.left, top: bar.top - chart.top});
  }

  return <section className="dividend-dashboard" aria-label="Painel de dividendos">
    <section className="dividend-month-snapshot" aria-label="Este mês em dividendos">
      <div><h2>{titleFor(thisMonth)}</h2>
        <p>Recebido líquido <strong>{paid?.data ? money(monthNet) : '—'}</strong></p>
      </div>
      <div><h3>Próximo pagamento anunciado</h3>
        {nextPayment ? <p><Link href={nextPayment.href}>{names[nextPayment.id] ?? nextPayment.id}</Link>
          {' · '}<time dateTime={nextPayment.date}>{dividendDate(nextPayment.date)}</time>
          {nextPayment.amount != null && nextPayment.unit && <> · <strong>{money(nextPayment.amount)}</strong> bruto</>}</p> :
          <p>{projection?.data ? 'Sem data anunciada nesta moeda.' : projection?.error ? 'Anúncios indisponíveis.' : 'A obter anúncios…'}</p>}
      </div>
    </section>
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
      <div ref={barScroll} className="dividend-bars" role="group" onScroll={() => setTooltip(undefined)}
        onKeyDown={event => {if (event.key === 'Escape') setTooltip(undefined);}}
        aria-label={history ? 'Dividendos por ano' : 'Dividendos por mês'}
        style={{gridTemplateColumns: `repeat(${periods.length}, minmax(58px, 1fr))`}}>
        {buckets.map(bucket => {
          const label = titleFor(bucket.key);
          const previousKey = (year - 1) + bucket.key.slice(4);
          const comparable = !future && !history && paid?.data && year > earliest && bucket.key < today.slice(0, 7);
          const previous = comparable ? Number(dividendSum(onlyReceipts.filter(row => row.date.startsWith(previousKey)).map(row => row.amount!))) : 0;
          const change = previous > 0 ? (Number(bucket.net) - previous) / previous : undefined;
          const displayTotal = Number(bucket.net) || !Number(bucket.gross) ? bucket.net : bucket.gross;
          return <button key={bucket.key} type="button" data-period={bucket.key} aria-pressed={activeMonth === bucket.key}
            aria-describedby={tooltipBucket?.key === bucket.key ? tooltipId : undefined}
            aria-label={hidden ? label : `${label} · Recebido ${paid?.data ? money(bucket.net) : 'indisponível'} · Anunciado ${projection?.data ? money(bucket.gross) : 'indisponível'}`}
            onMouseEnter={event => showTooltip(bucket.key, event.currentTarget)} onMouseLeave={() => setTooltip(undefined)}
            onFocus={event => showTooltip(bucket.key, event.currentTarget)} onBlur={() => setTooltip(undefined)}
            onClick={() => {
              setTooltip(undefined);
              if (history) changePeriod(bucket.key);
              else update({divMonth: activeMonth === bucket.key ? undefined : bucket.key});
            }}>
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
      {tooltip && tooltipBucket && <div id={tooltipId} role="tooltip" className="dividend-bar-tooltip"
        style={{'--tooltip-x': tooltip.left + 'px', top: tooltip.top} as CSSProperties}>
        <strong>{titleFor(tooltipBucket.key)}</strong>
        <span>{future ? 'Anunciado bruto por ativo' : 'Recebido líquido por ativo'}</span>
        {tooltipPayments.length ? <ul>
          {tooltipPayments.map(row => <li key={row.id}><span>{names[row.id] ?? row.id}</span><b>{money(row.amount)}</b></li>)}
        </ul> : <span>{future ? projection?.data ? 'Sem montantes anunciados' : 'Anúncios indisponíveis' :
          paid?.data ? 'Sem pagamentos recebidos' : 'Pagamentos indisponíveis'}</span>}
      </div>}
      {activeBucket && !hidden && <section className="dividend-month-breakdown" aria-label="Totais por ativo no mês selecionado">
        <h3>{titleFor(activeBucket.key)}</h3>
        {selectedAssets.size ? <ul>{[...selectedAssets].map(([id, amounts]) => <li key={id}>
          <strong>{names[id] ?? id}</strong>
          <div>
            {amounts.paid !== undefined && <span>Recebido líquido <b>{money(amounts.paid)}</b></span>}
            {amounts.announced !== undefined && <span>Anunciado bruto <b>{money(amounts.announced)}</b></span>}
            {amounts.pending && <span>Anúncio com montante por confirmar</span>}
          </div>
        </li>)}</ul> : <p>{!paid || !projection ? 'A obter pagamentos…' : loadError ?
          'Dados de pagamentos indisponíveis.' : 'Sem pagamentos registados ou anunciados neste mês.'}</p>}
      </section>}
      {future && <section className="dividend-month-breakdown" aria-label="Estimativa a 12 meses por ativo">
        <h3>Estimativa a 12 meses</h3>
        <p>Estimativa bruta com as posições atuais e as distribuições dos últimos 365 dias.</p>
        {projection?.data?.totals?.[unit] != null && <p>Total estimado · <strong>{money(projection.data.totals[unit])}</strong></p>}
        {estimates.length > 0 ? <ul>{estimates.map(row => <li key={row.instrument}>
          <strong>{names[row.instrument] ?? row.instrument}</strong>
          <span>{money(row.annual_estimate)}</span>
        </li>)}</ul> : <p>{!projection ? 'A obter estimativas…' : projection.error ?
          'Estimativas indisponíveis.' : 'Sem estimativas nesta moeda.'}</p>}
        {!!projection?.data?.unavailable?.length && <p>Histórico indisponível · {projection.data.unavailable.join(', ')}.</p>}
        {!!projection?.data?.incomplete?.length && <p>Histórico parcial · {projection.data.incomplete.join(', ')}.</p>}
      </section>}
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
      {[...rowsByMonth].map(([key, instruments]) => <section key={key} className="dividend-timeline-month" aria-label={titleFor(key)}>
        <h3>{titleFor(key)}</h3>
        <ul>{[...instruments].map(([groupKey, events]) => {
          const id = events[0].id;
          const receipts = events.filter(row => !row.announced);
          const upcoming = events.filter(row => row.announced);
          const linked = receipts.length ? eligibleByPayment.get(receipts[0].key.slice(5)) : undefined;
          const quantity = receipts.length ? (linked && receipts.every(row => eligibleByPayment.get(row.key.slice(5)) === linked)
            ? linked.quantity : undefined) : upcoming.length === 1 ? upcoming[0].quantity : undefined;
          const quantityText = !hidden && quantity && Number(quantity) > 0
            ? new Intl.NumberFormat('pt-PT', {maximumFractionDigits: 8}).format(Number(quantity)) +
              (Number(quantity) === 1 ? ' ação elegível' : ' ações elegíveis') : undefined;
          const description = [names[id] && id, quantityText ?? (events.length > 1 ? events.length + ' pagamentos' : undefined)].filter(Boolean);
          const net = receipts.length ? money(dividendSum(receipts.map(row => row.amount!))) : undefined;
          const knownGross = upcoming.flatMap(row => row.amount == null || !row.unit ? [] : [row.amount]);
          const gross = knownGross.length ? money(dividendSum(knownGross)) : undefined;
          const unconfirmed = knownGross.length < upcoming.length;
          return <li key={groupKey} className="dividend-timeline-row" data-forecast-only={!receipts.length} style={assetColor(id)}>
            <div className="dividend-timeline-asset"><span aria-hidden="true"/><div><Link href={(receipts[0] ?? events[0]).href}>{names[id] ?? id}</Link>
              {!!description.length && <small>{description.join(' · ')}</small>}</div></div>
            <div className="dividend-timeline-statuses">
              {!!receipts.length && <span className="dividend-timeline-status">Recebido</span>}
              {!!upcoming.length && <span className="dividend-timeline-status" data-announced="true">Anunciado</span>}
            </div>
            <dl><div><dt>Ex-dividendo</dt><dd>{dateSpan(events.map(row => row.exDate))}</dd></div>
              <div><dt>Pagamento</dt><dd>{dateSpan(events.map(row => row.date))}</dd></div></dl>
            <div className="dividend-timeline-amounts">
              {net && <strong aria-label={'Recebido líquido ' + net}>{net}</strong>}
              {gross && <strong aria-label={'Anunciado bruto ' + gross} data-announced="true">{gross}</strong>}
              {unconfirmed && <small>Por confirmar</small>}
            </div>
          </li>;
        })}</ul>
      </section>)}
    </section>
  </section>;
}

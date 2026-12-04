import Link from 'next/link';
import {useEffect, useState, type ReactNode} from 'react';
import {sumDecimalAmounts} from './cashMovementTotals';
import {api} from './api';

export type MonthlyDividends = Record<string, Record<string, string>>;
export type DistributionType = 'regular' | 'special' | 'unknown';
export type DividendEstimateChange = {instrument: string; currency: string; declared_at: string; previous_declared_at: string;
  previous_per_share: string; new_per_share: string; stale: boolean};
export type DividendIssuerNotice = {instrument: string; action: 'suspended' | 'schedule_changed'; published_on: string;
  source_reference: string; source_url: string; cancelled_payment_date?: string | null};

export function DividendIssuerNotices({notices}: {notices: DividendIssuerNotice[]}) {
  if (!notices.length) return null;
  return <section aria-label="Alterações confirmadas pelos emitentes">
    <h3>Alterações confirmadas pelos emitentes</h3>
    <ul>{notices.map(notice => <li key={notice.instrument + ':' + notice.source_reference}>
      {notice.instrument} · {notice.action === 'suspended' ? 'Suspensão de dividendos' : 'Alteração da frequência de pagamento'}.
      {' '}Estimativa anual retirada após comunicado de {dividendDate(notice.published_on)}.
      {notice.cancelled_payment_date && <> Pagamento de {dividendDate(notice.cancelled_payment_date)} cancelado.</>}
      {' '}<a href={notice.source_url}>Comunicado SEC {notice.source_reference}</a>
    </li>)}</ul>
  </section>;
}

export function dividendDistributionLabel(type?: DistributionType, period?: string | null) {
  if (type === 'regular') return 'Regular';
  if (type === 'special' || period?.trim().toLowerCase() === 'special') return 'Extraordinária';
  return period ? 'Categoria desconhecida (' + period + ')' : 'Categoria desconhecida';
}

export function DividendEstimateChanges({changes}: {changes: DividendEstimateChange[]}) {
  if (!changes.length) return null;
  return <section aria-label="Estimativas retiradas após corte declarado">
    <h3>Estimativas retiradas após corte declarado</h3>
    <p className="muted">Os montantes referem-se a distribuições regulares comparáveis por ação, ajustadas a splits.</p>
    <ul>{changes.map(change => <li key={change.instrument + ':' + change.currency}>
      {change.instrument} · {change.currency} · {dividendMoney(change.previous_per_share, change.currency, false)}
      {' ('}{dividendDate(change.previous_declared_at)}{') → '}
      {dividendMoney(change.new_per_share, change.currency, false)} ({dividendDate(change.declared_at)})
      {' · EODHD'}{change.stale && ' · Dados em cache desatualizados'}
    </li>)}</ul>
  </section>;
}

export function selectDividendCurrency<T>(totals: Record<string, T> | undefined, currency: string) {
  if (!currency) return totals;
  return totals?.[currency] === undefined ? {} : {[currency]: totals[currency]};
}

export function dividendMonthsForEvents(rows: {date: string; currency: string | null; gross_estimate: string | null}[]) {
  const months: MonthlyDividends = {};
  for (const row of rows) {
    if (!row.currency || row.gross_estimate == null) continue;
    const totals = months[row.date.slice(0, 7)] ??= {};
    totals[row.currency] = sumDecimalAmounts(totals[row.currency] ?? '0', row.gross_estimate);
  }
  return months;
}

export function DividendFilters({currency, currencies, status, update}: {
  currency: string; currencies: string[]; status?: string; update: (value: Record<string, string | undefined>) => void;
}) {
  const options = [...new Set([...currencies, ...(currency ? [currency] : [])])].sort();
  return <div className="portfolio-ledger-filters">
    <label>Moeda dos dividendos<select value={currency} onChange={event => update({divCurrency: event.target.value})}>
      <option value="">Todas</option>{options.map(unit => <option key={unit}>{unit}</option>)}
    </select></label>
    {status !== undefined && <label>Estado do pagamento<select value={status} onChange={event => update({divStatus: event.target.value})}>
      <option value="">Todos</option><option value="dated">Com data de pagamento</option><option value="undated">Sem data de pagamento</option>
    </select></label>}
  </div>;
}

export function dividendMoney(value: string | number, currency: string, hidden: boolean) {
  return hidden ? '••••' : new Intl.NumberFormat('pt-PT', {style: 'currency', currency,
    maximumFractionDigits: 4}).format(Number(value));
}

export function dividendMonthName(year: number, month: number) {
  return new Intl.DateTimeFormat('pt-PT', {month: 'long', timeZone: 'UTC'}).format(new Date(Date.UTC(year, month, 1)));
}

export function dividendMonthKey(year: number, month: number) {
  return year + '-' + String(month + 1).padStart(2, '0');
}

export function annualDividendTotals(months: MonthlyDividends = {}) {
  const totals = new Map<string, {units: bigint; scale: number}>();
  for (const amounts of Object.values(months)) {
    for (const [currency, value] of Object.entries(amounts)) {
      const [decimal, exponent = '0'] = value.toLowerCase().split('e');
      const [integer, fraction = ''] = decimal.split('.');
      const scale = fraction.length - Number(exponent);
      const units = BigInt(integer + fraction);
      const previous = totals.get(currency) ?? {units: 0n, scale};
      const common = Math.max(scale, previous.scale);
      totals.set(currency, {scale: common, units: previous.units * 10n ** BigInt(common - previous.scale)
        + units * 10n ** BigInt(common - scale)});
    }
  }
  return Object.fromEntries([...totals].map(([currency, {units, scale}]) => [currency, `${units}e${-scale}`]));
}

export function dividendDate(value?: string | null) {
  return value ? new Intl.DateTimeFormat('pt-PT', {dateStyle: 'short', timeZone: 'UTC'})
    .format(new Date(value + 'T00:00:00Z')) : '—';
}

export function dividendEventHref(instrument: string, account: string, date: string, key?: string) {
  const query = new URLSearchParams({account, view: 'dividends', dividendFrom: date});
  return '/instruments/' + encodeURIComponent(instrument) + '?' + query + (key ? '#dividend-event-' + key : '');
}

export function dividendPaymentHref(account: string, date: string, id: string) {
  return '/dividends?' + new URLSearchParams({account, view: 'received', year: date.slice(0, 4)}) + '#dividend-payment-' + id;
}

export function focusDividendAnchor() {
  const key = window.location.hash.slice(1);
  if (!/^dividend-(event|payment)-[a-z0-9-]+$/i.test(key)) return;
  const row = document.getElementById(key);
  if (row) {row.scrollIntoView({block: 'nearest'}); row.focus({preventScroll: true});}
}

export function DividendTotals({title, totals, hidden}: {
  title: string; totals?: Record<string, string | number>; hidden: boolean;
}) {
  return <dl className="dividend-totals">
    <dt>{title}</dt>
    {totals && Object.keys(totals).length ? Object.entries(totals).sort(([left], [right]) => left.localeCompare(right))
      .map(([currency, amount]) => <dd key={currency}><strong>{dividendMoney(amount, currency, hidden)}</strong><small>{currency}</small></dd>)
      : <dd className="dividend-total-empty">—</dd>}
  </dl>;
}

export function DividendCoverage({issues, stale}: {issues: string[]; stale?: boolean}) {
  if (!issues.length && !stale) return null;
  return <div className="dividend-coverage" role="note" aria-label="Cobertura dos dados">
    <strong>{issues.length ? 'Cobertura parcial' : 'Dados em cache desatualizados'}</strong>
    {issues.map(issue => <p key={issue}>{issue}</p>)}
    {issues.length > 0 && stale && <p>Inclui dados em cache desatualizados.</p>}
  </div>;
}

export type DividendEntry = {key: string; anchor?: string; instrument: string; amount: string; amountLabel: string;
  fields: readonly (readonly [string, ReactNode])[]};

type Issuer = {key: string; name: string; source: 'CIK' | 'ISIN' | 'listing'};

function PaymentRows({records}: {records: DividendEntry[]}) {
  return <ul>{records.map(record => <li key={record.key} id={record.anchor} tabIndex={record.anchor ? -1 : undefined}>
    <dl>
      <div className="dividend-entry-amount"><dt>{record.amountLabel}</dt><dd>{record.amount}</dd></div>
      {record.fields.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
    </dl>
  </li>)}</ul>;
}

export function DividendEntries({title, entries, companyGrouping = false}: {
  title: string; entries: DividendEntry[]; companyGrouping?: boolean;
}) {
  const anchors = entries.map(entry => entry.anchor ?? '').join(',');
  useEffect(focusDividendAnchor, [anchors]);
  const [grouped, setGrouped] = useState(false);
  const [identities, setIdentities] = useState<{key: string; data?: Record<string, Issuer>; error?: string}>();
  const symbolsKey = JSON.stringify([...new Set(entries.map(entry => entry.instrument))].sort());
  useEffect(() => {
    if (!grouped) return;
    const controller = new AbortController();
    const symbols = JSON.parse(symbolsKey) as string[];
    const queries = [];
    for (let index = 0; index < symbols.length; index += 50) {
      const params = new URLSearchParams();
      symbols.slice(index, index + 50).forEach(symbol => params.append('symbols', symbol));
      queries.push(api('instruments/issuer-groups?' + params, {signal: controller.signal}));
    }
    Promise.all(queries).then(results => {
      if (!controller.signal.aborted) setIdentities({key: symbolsKey, data: Object.assign({}, ...results.map(row => row.data))});
    }).catch(error => {if (!controller.signal.aborted) setIdentities({key: symbolsKey, error: error.message});});
    return () => controller.abort();
  }, [grouped, symbolsKey]);

  const groups = new Map<string, DividendEntry[]>();
  for (const entry of entries) {
    const group = groups.get(entry.instrument);
    if (group) group.push(entry);
    else groups.set(entry.instrument, [entry]);
  }
  const sorted = [...groups].sort(([left], [right]) => left.localeCompare(right));
  const current = grouped && identities?.key === symbolsKey ? identities : undefined;
  const companies = new Map<string, {name: string; source: Issuer['source']; listings: typeof sorted}>();
  if (current?.data) {
    for (const pair of sorted) {
      const [symbol] = pair;
      const identity = current.data[symbol] ?? {key: 'listing:' + symbol, name: symbol, source: 'listing'};
      const company = companies.get(identity.key) ?? {name: identity.name, source: identity.source, listings: []};
      company.listings.push(pair);
      companies.set(identity.key, company);
    }
  }

  return <div className="dividend-entries">
    <h3>{current?.data ? 'Pagamentos por empresa' : title}</h3>
    {companyGrouping && <button type="button" aria-pressed={grouped} onClick={() => setGrouped(value => !value)}>Agrupar por empresa</button>}
    {grouped && !current && <p role="status">A identificar empresas…</p>}
    {current?.error && <p role="alert">{current.error}</p>}
    {current?.data ? <>
      {[...companies].map(([key, company]) => <section className="dividend-asset" key={key}>
        <h4>{company.name}</h4>
        {company.source === 'listing' && <p className="muted">Identidade da empresa por confirmar.</p>}
        {company.listings.map(([symbol, records]) => <details key={symbol}>
          <summary>{symbol}</summary><PaymentRows records={records}/>
        </details>)}
      </section>)}
    </> : sorted.map(([instrument, records]) => <section className="dividend-asset" key={instrument}>
      <h4><Link href={'/instruments/' + encodeURIComponent(instrument)}>{instrument}</Link></h4>
      <PaymentRows records={records}/>
    </section>)}
  </div>;
}

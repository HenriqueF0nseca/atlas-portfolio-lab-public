const day = new Intl.DateTimeFormat('pt-PT', {day: '2-digit', month: 'short', year: '2-digit', timeZone: 'UTC'});
const time = new Intl.DateTimeFormat('pt-PT', {hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Lisbon'});
const localDateTime = new Intl.DateTimeFormat('pt-PT', {dateStyle: 'short', timeStyle: 'short', timeZone: 'Europe/Lisbon'});
const number = new Intl.NumberFormat('pt-PT', {maximumFractionDigits: 2});
const quantity = new Intl.NumberFormat('pt-PT', {maximumFractionDigits: 8});

export type ChartDateSelection = {stamp?: number; onChange: (stamp?: number) => void};
export type ChartPeriodMetric = 'return' | 'value' | 'price';

export function chartPeriodChange(first: number, last: number, metric: ChartPeriodMetric) {
  if (!Number.isFinite(first) || !Number.isFinite(last)) return undefined;
  if (metric === 'value') return last - first;
  if (metric === 'price') return first > 0 && last > 0 ? (last / first - 1) * 100 : undefined;
  if (first <= -100 || last < -100) return undefined;
  return ((100 + last) / (100 + first) - 1) * 100;
}

export function observationAtOrBefore<T>(rows: readonly T[], stamp: number, timeOf: (row: T) => number) {
  let start = 0;
  let end = rows.length;
  while (start < end) {
    const middle = Math.floor((start + end) / 2);
    if (timeOf(rows[middle]) <= stamp) start = middle + 1;
    else end = middle;
  }
  return start - 1;
}

export function nearestObservation<T>(rows: readonly T[], stamp: number, timeOf: (row: T) => number) {
  const earlier = observationAtOrBefore(rows, stamp, timeOf);
  if (earlier < 0) return 0;
  const next = earlier + 1;
  if (next === rows.length || stamp - timeOf(rows[earlier]) <= timeOf(rows[next]) - stamp) return earlier;
  return next;
}

export function formatQuantity(value: string) {
  return (quantity.format as (amount: string) => string)(value);
}

export function chartDate(timestamp: number, intraday = false, withTime = false) {
  if (!Number.isFinite(timestamp)) return '';
  return (intraday ? (withTime ? localDateTime : time) : day).format(timestamp);
}

export function chartAmount(value: number | string, currency?: string, options?: Intl.NumberFormatOptions) {
  const formatter = currency && currency !== '%' ? new Intl.NumberFormat('pt-PT', {style: 'currency', currency, ...options}) :
    options ? new Intl.NumberFormat('pt-PT', {maximumFractionDigits: 2, ...options}) : number;
  const format = formatter.format as (amount: number | string) => string;
  return format(value) + (currency === '%' ? '%' : '');
}

export function chartTheme(node: HTMLElement) {
  const style = getComputedStyle(node);
  const color = (name: string) => style.getPropertyValue(name).trim();
  const axisLabel = {color: color('--text-muted'), hideOverlap: true};
  const splitLine = {lineStyle: {color: color('--border')}};
  const tooltip = {trigger: 'axis' as const, renderMode: 'richText' as const,
    backgroundColor: color('--input'), borderColor: color('--border'), textStyle: {color: color('--text')}};
  return {color, axisLabel, splitLine, tooltip};
}

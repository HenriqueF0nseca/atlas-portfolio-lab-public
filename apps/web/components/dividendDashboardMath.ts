import {sumDecimalAmounts} from './cashMovementTotals';

export type DividendYieldRow = {currency?: string; annual_estimate?: string; cost?: string | null;
  market_value?: string | null; cost_currency?: string; market_currency?: string};

export function dividendSum(values: string[]) {
  return values.reduce((total, value) => sumDecimalAmounts(total, value), '0');
}

export function dashboardYield(rows: DividendYieldRow[], unit: string, basis: 'cost' | 'market_value') {
  const currency = basis === 'cost' ? 'cost_currency' : 'market_currency';
  if (rows.some(row => !row.currency || (row[currency] === unit && row.currency !== unit))) return undefined;
  const selected = rows.filter(row => row.currency === unit);
  if (!selected.length || selected.some(row => row.annual_estimate == null || row[basis] == null)) return undefined;
  const denominator = Number(dividendSum(selected.map(row => row[basis]!)));
  return denominator > 0 ? Number(dividendSum(selected.map(row => row.annual_estimate!))) / denominator : undefined;
}

export function dividendCagr(payments: {date: string; amount: string}[], inception: string | null | undefined,
  currentYear: number, earliestYear: number) {
  if (!inception) return undefined;
  const firstYear = Math.max(earliestYear, Number(inception.slice(0, 4)) + (inception.endsWith('-01-01') ? 0 : 1));
  const endYear = currentYear - 1;
  if (firstYear >= endYear) return undefined;
  const total = (year: number) => Number(dividendSum(payments.filter(row => row.date.startsWith(String(year))).map(row => row.amount)));
  const first = total(firstYear);
  return first > 0 ? (total(endYear) / first) ** (1 / (endYear - firstYear)) - 1 : undefined;
}

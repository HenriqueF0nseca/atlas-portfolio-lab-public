export const portfolioPeriods = ['1D', '1W', '1M', 'YTD', '1Y', 'Máximo'] as const;
type Period = (typeof portfolioPeriods)[number];

export function portfolioRangeStart(period: Period, asOf: string) {
  if (period === 'Máximo') return undefined;
  const date = new Date(asOf + 'T00:00:00Z');
  if (period === '1D' || period === '1W') {
    date.setUTCDate(date.getUTCDate() - (period === '1D' ? 1 : 7));
  } else if (period === 'YTD') {
    date.setUTCMonth(0, 1);
  } else {
    const endDay = date.getUTCDate();
    date.setUTCDate(1);
    date.setUTCMonth(date.getUTCMonth() - (period === '1M' ? 1 : 12));
    const lastOfMonth = new Date(date);
    lastOfMonth.setUTCMonth(lastOfMonth.getUTCMonth() + 1, 0);
    date.setUTCDate(Math.min(endDay, lastOfMonth.getUTCDate()));
  }
  return date.toISOString().slice(0, 10);
}

import {expect, test} from 'vitest';
import {chartAmount, chartDate, formatQuantity} from './chartPresentation';

test('pt-PT formatting preserves decimal strings and distinguishes dates and timestamps', () => {
  expect(formatQuantity('9999999999999999.12345678').replace(/\s/g, '')).toBe('9999999999999999,12345678');
  expect(chartAmount('1.12345678', 'EUR', {maximumFractionDigits: 8})).toMatch(/^1,12345678\s+€$/);
  const timestamp = Date.UTC(2026, 6, 10, 20, 30);
  expect(chartDate(timestamp, true)).toBe('21:30');
  expect(chartDate(timestamp, false)).toMatch(/10.*(?:jul|07).*26/i);
});

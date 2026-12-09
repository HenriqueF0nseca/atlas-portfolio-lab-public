import {expect, test} from 'vitest';
import {chartAmount, chartDate, chartPeriodChange, formatQuantity} from './chartPresentation';

test('pt-PT formatting preserves decimal strings and distinguishes dates and timestamps', () => {
  expect(formatQuantity('9999999999999999.12345678').replace(/\s/g, '')).toBe('9999999999999999,12345678');
  expect(chartAmount('1.12345678', 'EUR', {maximumFractionDigits: 8})).toMatch(/^1,12345678\s+€$/);
  const timestamp = Date.UTC(2026, 6, 10, 20, 30);
  expect(chartDate(timestamp, true)).toBe('21:30');
  expect(chartDate(timestamp, false)).toMatch(/10.*(?:jul|07).*26/i);
});

test('intervals rebase cumulative returns and report price changes separately', () => {
  expect(chartPeriodChange(20, 44, 'return')).toBeCloseTo(20);
  expect(chartPeriodChange(44, 20, 'return')).toBeCloseTo(-16.6666667);
  expect(chartPeriodChange(20, 8, 'return')).toBeCloseTo(-10);
  expect(chartPeriodChange(20, -100, 'return')).toBe(-100);
  expect(chartPeriodChange(-100, 10, 'return')).toBeUndefined();
  expect(chartPeriodChange(120, 144, 'value')).toBe(24);
  expect(chartPeriodChange(144, 120, 'value')).toBe(-24);
  expect(chartPeriodChange(120, 144, 'price')).toBeCloseTo(20);
  expect(chartPeriodChange(144, 120, 'price')).toBeCloseTo(-16.6666667);
  expect(chartPeriodChange(0, 144, 'price')).toBeUndefined();
});

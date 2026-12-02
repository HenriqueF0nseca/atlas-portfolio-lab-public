import {describe, expect, it} from 'vitest';
import {portfolioRangeStart} from './portfolioRange';

describe('portfolioRangeStart', () => {
  it('uses civil months and years and clamps month ends', () => {
    expect(portfolioRangeStart('1M', '2024-03-31')).toBe('2024-02-29');
    expect(portfolioRangeStart('1M', '2025-03-31')).toBe('2025-02-28');
    expect(portfolioRangeStart('1Y', '2024-02-29')).toBe('2023-02-28');
    expect(portfolioRangeStart('1Y', '2024-03-01')).toBe('2023-03-01');
  });

  it('handles days, weeks, the civil year and the entire available series', () => {
    expect(portfolioRangeStart('1D', '2026-01-01')).toBe('2025-12-31');
    expect(portfolioRangeStart('1W', '2026-01-01')).toBe('2025-12-25');
    expect(portfolioRangeStart('YTD', '2026-12-28')).toBe('2026-01-01');
    expect(portfolioRangeStart('Máximo', '2026-12-28')).toBeUndefined();
  });
});

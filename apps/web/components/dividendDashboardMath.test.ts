import {describe, expect, it} from 'vitest';
import {dashboardYield, dividendCagr, dividendSum} from './dividendDashboardMath';

describe('dividend dashboard metrics', () => {
  it('sums amounts exactly and weights yield by market value within one currency', () => {
    expect(dividendSum(['0.1', '0.2', '1e-3'])).toBe('0.301');
    const rows = [{currency: 'USD', annual_estimate: '10', market_value: '100'},
      {currency: 'USD', annual_estimate: '9', market_value: '900'},
      {currency: 'EUR', annual_estimate: '80', market_value: '100'}];
    expect(dashboardYield(rows, 'USD', 'market_value')).toBeCloseTo(0.019);
    expect(dashboardYield([...rows, {cost_currency: 'USD'}], 'USD', 'market_value')).toBeUndefined();
  });

  it('uses complete calendar years for CAGR and leaves an unknown baseline empty', () => {
    const payments = [{date: '2021-08-03', amount: '99'}, {date: '2022-05-04', amount: '10'},
      {date: '2024-06-07', amount: '40'}, {date: '2025-01-02', amount: '100'}];
    expect(dividendCagr(payments, '2021-02-01', 2025, 2020)).toBe(1);
    expect(dividendCagr(payments, '2022-02-01', 2025, 2020)).toBeUndefined();
  });
});

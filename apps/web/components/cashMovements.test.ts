import {expect, test} from 'vitest';
import {cashMovementSummary, monthlyCashMovements, sumDecimalAmounts} from './cashMovementTotals';

test('monthly movements include fees and group currencies without conversion', () => {
  expect(monthlyCashMovements([
    {date: '2026-01-03', side: 'BUY', currency: 'USD', quantity: '0.5', price: '12.3456', fees: '0.01'},
    {date: '2026-01-04', side: 'SELL', currency: 'USD', quantity: '0.25', price: '10', fees: '0.02'},
    {date: '2026-01-04', side: 'BUY', currency: 'EUR', quantity: '2', price: '3', fees: '0E-8'},
  ], [{payment_date: '2026-01-05', currency: 'USD', received_amount: '0.005'}], 2026)).toEqual([
    {month: '2026-01', currency: 'EUR', purchases: 6, sales: 0, dividends: 0, net: -6},
    {month: '2026-01', currency: 'USD', purchases: 6.1828, sales: 2.48, dividends: 0.005, net: -3.6978},
  ]);
});

test('annual sums keep currencies separate across months', () => {
  const {annual} = cashMovementSummary([
    {date: '2026-01-03', side: 'BUY', currency: 'USD', quantity: '0.5', price: '10', fees: '0.01'},
    {date: '2026-02-03', side: 'SELL', currency: 'USD', quantity: '0.5', price: '12', fees: '0.02'},
  ], [
    {payment_date: '2026-03-05', currency: 'USD', received_amount: '0.1'},
    {payment_date: '2026-03-05', currency: 'EUR', received_amount: '0.2'},
    {payment_date: '2025-12-05', currency: 'EUR', received_amount: '0.3'},
  ], 2026);
  expect(annual).toEqual([
    {currency: 'EUR', purchases: 0, sales: 0, dividends: 0.2, net: 0.2, manual: {}},
    {currency: 'USD', purchases: 5.01, sales: 5.98, dividends: 0.1, net: 1.07, manual: {}},
  ]);
});

test('a transfer is one inflow, one outflow and neutral in Aggregated', () => {
  const entries = [{id: 'test', date: '2026-02-01', currency: 'USD', amount: '10.15', kind: 'TRANSFER' as const,
    from_portfolio_id: 'origin', to_portfolio_id: 'destination'}];
  expect(cashMovementSummary([], [], 2026, entries, 'origin').annual[0].net).toBe(-10.15);
  expect(cashMovementSummary([], [], 2026, entries, 'destination').annual[0].net).toBe(10.15);
  expect(cashMovementSummary([], [], 2026, entries).annual).toEqual([]);
});

test('an FX conversion records both original currencies and applies the fee once', () => {
  const conversions = [{id: 'test', date: '2026-02-01', from_currency: 'USD', to_currency: 'EUR',
    from_amount: '100', to_amount: '93.125', fee: '1.15', rate: '0.93125',
    from_portfolio_id: 'origin', to_portfolio_id: 'destination'}];
  expect(cashMovementSummary([], [], 2026, [], 'origin', conversions).annual.map(row => row.net)).toEqual([-101.15]);
  expect(cashMovementSummary([], [], 2026, [], 'destination', conversions).annual.map(row => row.net)).toEqual([93.125]);
  expect(cashMovementSummary([], [], 2026, [], 'aggregated', conversions).annual.map(row => [row.currency, row.net]))
    .toEqual([['EUR', 93.125], ['USD', -101.15]]);
});

test('wealth adds Decimal strings without rounding a large holdings value', () => {
  expect(sumDecimalAmounts('9999999999999999.9585', '0.0004')).toBe('9999999999999999.9589');
  expect(sumDecimalAmounts('2E-8', '-3E-8')).toBe('-0.00000001');
});

test('the currency of a foreign trade fee remains separate in cash movements', () => {
  const {annual} = cashMovementSummary([{
    date: '2026-01-03', side: 'BUY', currency: 'USD', quantity: '1', price: '100', fees: '1.25', fee_currency: 'EUR',
  }], [], 2026);
  expect(annual.map(row => [row.currency, row.net])).toEqual([['EUR', -1.25], ['USD', -100]]);
});

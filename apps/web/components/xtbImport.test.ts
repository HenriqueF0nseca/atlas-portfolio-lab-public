import {describe, expect, it, vi} from 'vitest';
import {parseXtbWorkbook, resolveXtbListings, xtbTransactions} from './xtbImport';

const workbook = [{sheet: 'Closed Positions', data: [['Symbol', 'Volume'], ['AMD.US', '25']]},
  {sheet: 'Cash Operations', data: [
    ['Account', 'demo'],
    ['Type', 'Ticker', 'Time', 'ID', 'Comment', 'Amount', 'Product'],
    ['Stock sell', 'AMD.US', new Date('2026-01-03T10:00:00Z'), 'sale-1', 'CLOSE BUY 0.125/1 @ 224.75', '25', 'Stock'],
    ['Dividend', 'AMD.US', '2026-01-03 10:00:00', 'div-1', '', '2', 'Stock'],
    ['Stock purchase', 'AMD.US', '2026-01-02 10:00:00', 'buy-1', 'OPEN BUY 0.25/1 @ 223.4700', '-50', 'Stock'],
    ['Total', null, null, null, null, '-23', null],
  ]}];

describe('XTB cash operations workbook', () => {
  it('uses the executed fraction, records signs from the operation, and orders the trades', () => {
    const report = parseXtbWorkbook(workbook);
    expect(report.ignored).toBe(1);
    expect(xtbTransactions(report, {'AMD.US': {id: 'AMD.US', currency: 'USD'}})).toEqual([
      {instrument_id: 'AMD.US', date: '2026-01-02', side: 'BUY', quantity: '0.25', price: '223.4700', currency: 'USD',
        import_source: 'XTB', external_reference: 'buy-1'},
      {instrument_id: 'AMD.US', date: '2026-01-03', side: 'SELL', quantity: '0.125', price: '224.75', currency: 'USD',
        import_source: 'XTB', external_reference: 'sale-1'},
    ]);
  });

  it('supports Portuguese labels and comma decimals, and ignores explicit CFDs', () => {
    const report = parseXtbWorkbook([{sheet: 'Operações em numerário', data: [
      ['Tipo', 'Símbolo', 'Hora', 'ID', 'Comentário', 'Montante', 'Produto'],
      ['Compra de ações', 'AMD.US', '02.01.2026 10:00:00', 'ref-1', 'OPEN BUY 0,25 @ 223,4700', '-25', 'Ações'],
      ['Compra de ações', 'X.US', '02.01.2026 10:00:00', 'cfd', 'OPEN BUY 1 @ 10', '-10', 'CFD'],
    ]}]);
    expect(report.trades).toMatchObject([{symbol: 'AMD.US', quantity: '0.25', price: '223.4700', date: '2026-01-02'}]);
    expect(report.ignored).toBe(1);
  });

  it('rejects missing statements, malformed trades, and repeated execution IDs', () => {
    expect(() => parseXtbWorkbook(workbook.slice(0, 1))).toThrow(/Operações em numerário/);
    const [closed, sheet] = workbook;
    const bad = ['Stock purchase', 'AMD.US', '2026-01-02 10:00:00', 'buy-1', 'OPEN BUY @ 223.47', '-50', 'Stock'];
    expect(() => parseXtbWorkbook([closed, {...sheet, data: [...sheet.data, bad]}])).toThrow(/Linha 7/);
    expect(() => parseXtbWorkbook([closed, {...sheet, data: [...sheet.data, sheet.data[4]]}])).toThrow(/repetida/);
  });

  it('rejects a conflicting order on the same listing at the same reported time', () => {
    const [closed, sheet] = workbook;
    const sameTime = ['Stock sell', 'AMD.US', '2026-01-02 10:00:00', 'sale-2', 'CLOSE SELL 1 @ 223.47', '50', 'Stock'];
    expect(() => parseXtbWorkbook([closed, {...sheet, data: [...sheet.data, sameTime]}])).toThrow(/mesma hora/);
  });

  it('uses exact matching for the listing and lets the user correct a broker code', async () => {
    const get = vi.fn(async (path: string) => path.startsWith('instruments/metadata')
      ? {data: {'AMD.US': {id: 'AMD.US', currency: 'USD', instrument_type: 'Common Stock'}}}
      : {data: [{id: 'VWCE.XETRA', currency: 'EUR', instrument_type: 'ETF'}]});
    const first = await resolveXtbListings(['AMD.US', 'VWCE.DE'], {}, get);
    expect(first).toMatchObject({listings: {'AMD.US': {currency: 'USD'}}, missing: ['VWCE.DE']});
    const corrected = await resolveXtbListings(['AMD.US', 'VWCE.DE'], {'VWCE.DE': 'VWCE.XETRA'}, get);
    expect(corrected).toMatchObject({listings: {'VWCE.DE': {currency: 'EUR'}}, missing: []});
  });
});

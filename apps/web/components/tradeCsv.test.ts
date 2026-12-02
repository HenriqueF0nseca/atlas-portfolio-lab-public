import {describe, expect, it} from 'vitest';
import {defaultTradeMapping, parseTradeCsv, tradesFromCsv} from './tradeCsv';

describe('portfolio trade CSV', () => {
  it('detects the separator and previews the first record including quoted separators', () => {
    const csv = parseTradeCsv('\ufeffTicker;Data;Operação;Quantidade;Preço;Moeda;Nota\r\nAMD.US;2026-01-02;Compra;1,25;223,47;USD;"Teste; ""um"""');
    expect(csv.delimiter).toBe(';');
    expect(csv.rows[0]).toEqual({line: 2, cells: ['AMD.US', '2026-01-02', 'Compra', '1,25', '223,47', 'USD', 'Teste; "um"']});
    const mapping = {instrument_id: 0, date: 1, side: 2, quantity: 3, price: 4, currency: 5};
    expect(tradesFromCsv(csv, mapping, ',')[0]).toEqual({instrument_id: 'AMD.US', date: '2026-01-02',
      side: 'BUY', quantity: '1.25', price: '223.47', currency: 'USD'});
    expect(() => tradesFromCsv(csv, mapping, '.')).toThrow(/Linha 2.*quantity/);
  });

  it('maps exported headers and round-trips exact decimals', () => {
    const csv = parseTradeCsv('id,instrument_id,date,side,quantity,price,currency,fees\r\n1,AMD.US,2026-01-02,BUY,1.23456789,223.47,USD,0.05');
    expect(csv.delimiter).toBe(',');
    expect(tradesFromCsv(csv, defaultTradeMapping(csv.headers), '.')[0]).toMatchObject({quantity: '1.23456789', fees: '0.05'});
  });

  it('normalizes equivalent Portuguese and English trades without inferring the side', () => {
    const pt = parseTradeCsv('instrument_id;date;side;quantity;price;currency;fees\n' +
      'AMD.US;2026-01-02;Compra;+1,23456789;223,47;USD;+0,05\nAMD.US;2026-01-05;Venda;-0,25;224,12;USD;0,05');
    const en = parseTradeCsv('instrument_id,date,side,quantity,price,currency,fees\n' +
      'AMD.US,2026-01-02,BUY,1.23456789,223.47,USD,0.05\nAMD.US,2026-01-05,SELL,0.25,224.12,USD,0.05');
    const [buy, sale] = tradesFromCsv(pt, defaultTradeMapping(pt.headers), ',');
    expect([buy, sale]).toEqual(tradesFromCsv(en, defaultTradeMapping(en.headers), '.'));
    expect(sale).toMatchObject({side: 'SELL', quantity: '0.25', price: '224.12', fees: '0.05'});
    pt.rows[1].cells[2] = 'Compra';
    expect(() => tradesFromCsv(pt, defaultTradeMapping(pt.headers), ',')).toThrow(/Linha 3.*quantity/);
  });

  it('requires a mapping for each mandatory field and rejects ambiguous grouping', () => {
    const csv = parseTradeCsv('instrument_id;date;side;quantity;price;currency\nAMD.US;2026-01-02;BUY;1;1.234,56;USD');
    expect(() => tradesFromCsv(csv, {}, ',')).toThrow(/instrument_id/);
    expect(() => tradesFromCsv(csv, defaultTradeMapping(csv.headers), ',')).toThrow(/Linha 2.*price/);
  });

  it('rejects inconsistent columns and supports a manually selected tab', () => {
    expect(() => parseTradeCsv('ticker,date\nAMD.US,2026-01-02,extra', ',')).toThrow(/Linha 2/);
    expect(() => parseTradeCsv('ticker;date\n"AMD.US;2026-01-02', ';')).toThrow(/aspas/);
    const csv = parseTradeCsv('Ticker\tData\n"AMD\n.US"\t2026-01-02\nNEXT.US\t2026-01-03', '\t');
    expect(csv.rows.map(row => row.line)).toEqual([2, 4]);
  });
});

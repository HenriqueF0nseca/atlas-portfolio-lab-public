import {describe, expect, it, vi} from 'vitest';
import {readBrokerSheets, recognizeBrokerTable, resolveBrokerTrades} from './brokerImport';
import {parseTradeCsv} from './tradeCsv';

describe('broker file import', () => {
  it('reads Trading 212 trades with stable references and skips known cash rows visibly', async () => {
    const report = recognizeBrokerTable(parseTradeCsv([
      'Action,Time,ISIN,Ticker,No. of shares,Price / share,Currency (Price / share),ID,Currency conversion fee (EUR)',
      'Dividend (Dividend),2026-01-03,US0000000001,FAKE,,,,,',
      'Market buy,2026-01-02 12:00:00,US0000000001,FAKE,0.5,20.5,USD,trade-a,0.15',
    ].join('\n')));
    expect(report?.ignored).toBe(1);
    const get = vi.fn(async () => ({data: [
      {id: 'FAKE.F', currency: 'EUR', isin: 'US0000000001'},
      {id: 'FAKE.US', currency: 'USD', isin: 'US0000000001'},
    ]}));
    await expect(resolveBrokerTrades(report!, get)).resolves.toMatchObject([
      {instrument_id: 'FAKE.US', date: '2026-01-02', side: 'BUY', quantity: '0.5', price: '20.5',
        currency: 'USD', external_reference: 'trade-a', import_source: 'trading212', fees: '0.15', fee_currency: 'EUR'},
    ]);
  });

  it('uses the DEGIRO reference exchange and distinguishes execution currency from fee currency', () => {
    const report = recognizeBrokerTable(parseTradeCsv([
      'Date;Time;Product;ISIN;Reference exchange;Venue;Quantity;Price;;Transaction and/or third party fees EUR;Order ID',
      '02-01-2026;14:00;Fixture;IE0000000001;XET;XOFF;-2;10,25;EUR;-0,50;fake-order',
    ].join('\n')));
    expect(report?.trades).toMatchObject([{ticker: '', isin: 'IE0000000001', exchange: 'XETRA', line: 2,
      date: '2026-01-02', side: 'SELL', price: '10.25', quantity: '2', currency: 'EUR', fees: '0.5', fee_currency: 'EUR'}]);
    expect(report?.trades[0]).not.toHaveProperty('external_reference');
  });

  it('reads a Flex trades export and rejects an ambiguous listing', async () => {
    const report = recognizeBrokerTable(parseTradeCsv([
      'TradeDate,Symbol,Buy/Sell,Quantity,TradePrice,CurrencyPrimary,TradeID',
      '20260102,FAKE,SELL,-1,100,EUR,T-1',
    ].join('\n')));
    expect(report?.trades[0]).toMatchObject({date: '2026-01-02', import_source: 'ibkr', external_reference: 'T-1'});
    await expect(resolveBrokerTrades(report!, async () => ({data: [
      {id: 'FAKE.PA', currency: 'EUR'}, {id: 'FAKE.XETRA', currency: 'EUR'},
    ]}))).rejects.toThrow(/Linha 2.*listagem única/i);
  });

  it('recognizes localized headings below an Excel title and preserves the worksheet row number', () => {
    const report = readBrokerSheets([{sheet: 'Extrato', data: [
      ['Relatório de transações'],
      ['Símbolo', 'Data', 'Operação', 'Quantidade', 'Preço unitário', 'Moeda'],
      ['SAMPLE.US', new Date('2026-01-02T00:00:00Z'), 'Compra', '0,5', '12,4', 'USD'],
    ]}]);
    expect(report.trades).toMatchObject([{line: 3, ticker: 'SAMPLE.US', date: '2026-01-02', quantity: '0.5', price: '12.4'}]);
  });
});

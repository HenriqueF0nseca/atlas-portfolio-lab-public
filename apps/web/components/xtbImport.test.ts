import {describe, expect, it, vi} from 'vitest';
import {parseXtbCashWorkbook, parseXtbWorkbook, resolveXtbListings, xtbCashCsv, xtbPayments, xtbTransactions} from './xtbImport';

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
  it('reads the account currency from the Open Positions summary and prefers it to the filename', () => {
    const sheets = [{sheet: 'Cash Operations', data: [
      ['Type', 'Ticker', 'Time', 'ID', 'Comment', 'Amount'],
      ['Dividend', 'EXAMPLE.US', '2026-02-02', 'payment', '', '2'],
      ['Deposit', '', '2026-02-03', 'deposit', '', '10'],
    ]}, {sheet: 'Open Positions', data: [
      ['Product', 'Metric', 'Amount', 'Currency'],
      ['My Trades', 'Open position value', '0', 'EUR'],
    ]}];
    const name = 'USD_123_2026-01-01_2026-02-28.xlsx';
    expect(parseXtbWorkbook(sheets, name).accountCurrency).toBe('EUR');
    expect(parseXtbCashWorkbook(sheets, name).accountCurrency).toBe('EUR');
    expect(parseXtbWorkbook(sheets.slice(0, 1), name).accountCurrency).toBe('USD');
    expect(parseXtbWorkbook(sheets.slice(0, 1), 'EUR_portfolio.xlsx').accountCurrency).toBeUndefined();
    expect(parseXtbWorkbook([{...sheets[0], data: [['Currency', 'USD'], ...sheets[0].data]}, sheets[1]], name)
      .accountCurrency).toBeUndefined();
  });

  it('reports zero-value dividend and tax entries without creating payments for them', () => {
    const report = parseXtbWorkbook([{sheet: 'Cash Operations', data: [
      ['Account currency: EUR'],
      ['Type', 'Ticker', 'Time', 'ID', 'Comment', 'Amount'],
      ['Dividend', 'EXAMPLE.US', '2026-02-02 12:00:00', 'zero-dividend', '', '0.0'],
      ['Dividend tax', 'EXAMPLE.US', '2026-02-02 12:00:00', 'zero-tax', '', '-0,00'],
      ['Dividend', 'EXAMPLE.US', '2026-02-03 12:00:00', 'paid-dividend', '', '0.05'],
      ['Dividend tax', 'EXAMPLE.US', '2026-02-03 12:00:00', 'paid-tax', '', '-0.01'],
    ]}]);
    expect(report.warnings).toEqual([
      expect.stringMatching(/Linha 3.*dividendo.*zero/i),
      expect.stringMatching(/Linha 4.*retenção.*zero/i),
    ]);
    expect(xtbPayments(report, {'EXAMPLE.US': {id: 'EXAMPLE.US', currency: 'USD'}}, report.accountCurrency)).toMatchObject([
      {external_reference: 'paid-dividend', received_amount: '0.04', withheld_tax: '0.01', currency: 'EUR'},
    ]);
  });

  it('finds the same running-balance discrepancy with either statement order', () => {
    const header = ['Type', 'Time', 'ID', 'Amount', 'Balance', 'Currency'];
    const rows = [
      ['Deposit', '2026-01-02 10:00:00', 'opening', '10', '10', 'USD'],
      ['Withdrawal', '2026-01-03 10:00:00', 'out', '-10.10', '-0.10', 'USD'],
      ['Transfer', '2026-01-04 10:00:00', 'transfer', '-1.10', '-1.30', 'USD'],
    ];
    for (const [statement, line] of [[rows, 4], [[...rows].reverse(), 2]] as const) {
      const report = parseXtbCashWorkbook([{sheet: 'Cash Operations', data: [header, ...statement]}]);
      expect(report.balanceAudit).toEqual({compared: 2, differences: [
        {line, expected: '-1.2', reported: '-1.30', currency: 'USD'},
      ]});
    }
  });

  it('converts only completed deposits and withdrawals to stable cash records', () => {
    const report = parseXtbCashWorkbook([{sheet: 'Operações em numerário', data: [
      ['Moeda da conta: EUR'],
      ['Tipo', 'Hora', 'ID', 'Montante', 'Moeda', 'Estado'],
      ['Depósito', '03.01.2026 10:00:00', 'dep-1', '250,12345678', null, 'Concluído'],
      ['Withdrawal', '2026-02-01 10:00:00', 'out-1', '-21.50', 'USD', 'Completed'],
      ['Depósito', '03.01.2026 10:00:00', 'pending', '10', 'EUR', 'Pendente'],
      ['Transfer', '2026-02-01', 'internal', '20', 'EUR', 'Completed'],
      ['Dividend', '2026-02-01', 'income', '20', 'EUR', 'Completed'],
      ['Total', null, null, '100'],
    ]}]);
    expect(report.ignored).toBe(3);
    expect(xtbCashCsv(report)).toEqual({
      csv: 'referencia;data;tipo;moeda;valor\n"XTB:dep-1";2026-01-03;DEPOSIT;EUR;250.12345678\n"XTB:out-1";2026-02-01;WITHDRAWAL;USD;21.50',
      lines: [3, 4],
    });
  });

  it('requires a cash currency and rejects a withdrawal with a credit sign', () => {
    const header = ['Type', 'Time', 'ID', 'Amount'];
    const sheet = {sheet: 'Cash Operations', data: [header, ['Withdrawal', '2026-02-01', 'out-1', '-21.50']]};
    const report = parseXtbCashWorkbook([sheet]);
    expect(() => xtbCashCsv(report)).toThrow(/moeda da conta XTB/i);
    expect(xtbCashCsv(report, 'GBP').csv).toContain(';WITHDRAWAL;GBP;21.50');
    expect(() => parseXtbCashWorkbook([{...sheet, data: [header, ['Withdrawal', '2026-02-01', 'out-1', '21.50']]}]))
      .toThrow(/Linha 2/);
  });

  it('uses the executed fraction, records signs from the operation, and orders the trades', () => {
    const report = parseXtbWorkbook(workbook);
    expect(report.ignored).toBe(0);
    expect(xtbTransactions(report, {'AMD.US': {id: 'AMD.US', currency: 'USD'}})).toEqual([
      {instrument_id: 'AMD.US', date: '2026-01-02', side: 'BUY', quantity: '0.25', price: '223.4700', currency: 'USD',
        import_source: 'XTB', external_reference: 'buy-1'},
      {instrument_id: 'AMD.US', date: '2026-01-03', side: 'SELL', quantity: '0.125', price: '224.75', currency: 'USD',
        import_source: 'XTB', external_reference: 'sale-1'},
    ]);
  });

  it('accepts a matching ticker in the execution comment on the first data row', () => {
    const report = parseXtbWorkbook([{sheet: 'Cash Operations', data: [[], [], [], [],
      ['Type', 'Ticker', 'Time', 'ID', 'Comment'],
      ['Stock purchase', 'EXAMPLE.US', '2026-01-02 10:00:00', 'buy-1', 'OPEN BUY EXAMPLE.US 0.125/1 @ 42.50'],
      ['Stock sell', 'EXAMPLE.US', '2026-01-03 10:00:00', 'sale-1', 'CLOSE BUY EXAMPLE.US 0.125 @ 43.50'],
    ]}]);
    expect(report.trades).toMatchObject([{line: 6, quantity: '0.125', price: '42.50', side: 'BUY'},
      {quantity: '0.125', price: '43.50', side: 'SELL'}]);
    expect(() => parseXtbWorkbook([{sheet: 'Cash Operations', data: [
      ['Type', 'Ticker', 'Time', 'ID', 'Comment'],
      ['Stock purchase', 'EXAMPLE.US', '2026-01-02 10:00:00', 'buy-1', 'OPEN BUY OTHER.US 1 @ 42.50'],
    ]}])).toThrow(/ticker.*comentário/i);
  });

  it('matches XTB withholding by position and reconciles explicit dividend and tax reversals', () => {
    const report = parseXtbWorkbook([{sheet: 'Cash Operations', data: [
      ['Currency: USD'], ['Type', 'Ticker', 'Time', 'ID', 'Comment', 'Amount', 'Position ID'],
      ['Withholding tax', 'EXAMPLE.US', '2026-01-08 10:01:00', 'tax-return', 'corr EXAMPLE.US USD WHT 15% from 2026-01-02', '0.30', 'p1'],
      ['Dividend', 'EXAMPLE.US', '2026-01-08 10:00:00', 'reverse', 'corr EXAMPLE.US USD 2/ SHR from 2026-01-02', '-2', 'p1'],
      ['Dividend', 'EXAMPLE.US', '2026-01-08 10:00:00', 'corrected', '', '3', 'p1'],
      ['Withholding tax', 'EXAMPLE.US', '2026-01-08 10:02:00', 'corrected-tax', '', '-0.45', 'p1'],
      ['Dividend', 'EXAMPLE.US', '2026-01-02 10:00:00', 'reversed-original', '', '2', 'p1'],
      ['Withholding tax', 'EXAMPLE.US', '2026-01-02 10:00:00', 'reversed-tax', '', '-0.30', 'p1'],
      ['Dividend', 'EXAMPLE.US', '2026-01-02 10:00:00', 'kept-original', '', '5', 'p2'],
      ['Withholding tax', 'EXAMPLE.US', '2026-01-02 10:00:00', 'kept-tax', '', '-0.75', 'p2'],
    ]}]);
    const listings = {'EXAMPLE.US': {id: 'EXAMPLE.US', currency: 'USD'}};
    expect(xtbPayments(report, listings, report.accountCurrency)).toMatchObject([
      {external_reference: 'kept-original', received_amount: '4.25', withheld_tax: '0.75'},
      {external_reference: 'corrected', received_amount: '2.55', withheld_tax: '0.45'},
    ]);
    expect(report.warnings).toEqual([expect.stringMatching(/2 correções/i)]);
  });

  it('imports dividends in the account currency and subtracts a linked withholding from the credit', () => {
    const report = parseXtbWorkbook([{sheet: 'Cash Operations', data: [
      ['Currency: EUR'],
      ['Type', 'Ticker', 'Time', 'ID', 'Comment', 'Amount'],
      ['Dividend', 'AMD.US', '2026-01-03 10:00:00', 'div-1', '', '2,00000001'],
      ['Dividend tax', 'AMD.US', '2026-01-03 10:01:00', 'tax-1', '', '-0,3'],
      ['Dividend', 'AMD.US', '2026-02-03 10:00:00', 'div-2', '', '4'],
    ]}]);
    expect(xtbPayments(report, {'AMD.US': {id: 'AMD.US', currency: 'USD'}}, report.accountCurrency)).toEqual([
      {instrument_id: 'AMD.US', payment_date: '2026-01-03', currency: 'EUR', received_amount: '1.70000001',
        withheld_tax: '0.3', import_source: 'XTB', external_reference: 'div-1'},
      {instrument_id: 'AMD.US', payment_date: '2026-02-03', currency: 'EUR', received_amount: '4',
        import_source: 'XTB', external_reference: 'div-2'},
    ]);
  });

  it('uses the broker currency for commissions and excludes an unmatched debit', () => {
    const report = parseXtbWorkbook([{sheet: 'Cash Operations', data: [
      ['Type', 'Ticker', 'Time', 'ID', 'Comment', 'Amount', 'Trade ID', 'Currency'],
      ['Stock purchase', 'AMD.US', '2026-01-02 10:00:00', 'buy-1', 'OPEN BUY 0.25 @ 223.47', '-50'],
      ['Commission', 'AMD.US', '2026-01-02 10:01:00', 'fee-1', '', '-2', 'buy-1', 'EUR'],
      ['Stock commission', 'AMD.US', '2026-01-04 10:00:00', 'fee-2', '', '-2', null, 'EUR'],
    ]}]);
    expect(xtbTransactions(report, {'AMD.US': {id: 'AMD.US', currency: 'USD'}})).toMatchObject([
      {fees: '2', fee_currency: 'EUR', currency: 'USD'},
    ]);
    expect(report.warnings).toEqual([expect.stringMatching(/Linha 4.*comissão/i)]);
  });

  it('only assigns a next-day SEC fee to a uniquely identified sale', () => {
    const report = parseXtbWorkbook([{sheet: 'Cash Operations', data: [
      ['Type', 'Ticker', 'Time', 'ID', 'Comment', 'Amount', 'Position ID'],
      ['Stock sell', 'EXAMPLE.US', '2026-01-03 10:00:00', 'sale-1', 'CLOSE BUY 1 @ 42', '42', 'p1'],
      ['SEC fee', 'EXAMPLE.US', '2026-01-04 10:01:00', 'fee-1', '', '-0.03', 'p1'],
      ['Stock sell', 'EXAMPLE.US', '2026-01-03 10:00:00', 'sale-2', 'CLOSE BUY 1 @ 42', '42', 'p2'],
      ['Stock sell', 'EXAMPLE.US', '2026-01-03 10:00:00', 'sale-3', 'CLOSE BUY 2 @ 42', '84', 'p2'],
      ['SEC fee', 'EXAMPLE.US', '2026-01-04 10:01:00', 'fee-2', '', '-0.03', 'p2'],
    ]}]);
    expect(report.trades.map(trade => trade.fees.length)).toEqual([1, 0, 0]);
    expect(report.warnings).toEqual([expect.stringMatching(/Linha 6.*sem correspondência única/i)]);
  });

  it('uses explicit references for simultaneous dividends and combines distinct fees in one currency', () => {
    const report = parseXtbWorkbook([{sheet: 'Cash Operations', data: [
      ['Currency', 'EUR'],
      ['Type', 'Ticker', 'Time', 'ID', 'Comment', 'Amount', 'Related operation ID'],
      ['Dividend', 'AMD.US', '2026-01-03', 'div-1', '', '2'],
      ['Dividend', 'AMD.US', '2026-01-03', 'div-2', '', '3'],
      ['Dividend tax', 'AMD.US', '2026-01-03', 'tax-1', '', '-0.3', 'div-2'],
      ['Stock purchase', 'AMD.US', '2026-01-02', 'buy-1', 'OPEN BUY 1 @ 223.47', '-223.47'],
      ['Commission', 'AMD.US', '2026-01-02', 'fee-1', '', '-0.03', 'buy-1'],
      ['Commission', 'AMD.US', '2026-01-02', 'fee-2', '', '-0.12', 'buy-1'],
    ]}]);
    const listings = {'AMD.US': {id: 'AMD.US', currency: 'USD'}};
    expect(xtbPayments(report, listings, report.accountCurrency)).toMatchObject([
      {external_reference: 'div-1', received_amount: '2'}, {external_reference: 'div-2', received_amount: '2.7', withheld_tax: '0.3'},
    ]);
    expect(xtbTransactions(report, listings, report.accountCurrency)).toMatchObject([{fees: '0.15', fee_currency: 'EUR'}]);
  });

  it('supports Portuguese labels and comma decimals, and ignores explicit CFDs', () => {
    const report = parseXtbWorkbook([{sheet: 'Operações em numerário', data: [
      ['Tipo', 'Símbolo', 'Hora', 'ID', 'Comentário', 'Montante', 'Produto'],
      ['Compra de ações', 'AMD.US', '02.01.2026 10:00:00', 'ref-1', 'OPEN BUY 0,25 @ 223,4700', '-25', 'Ações'],
      ['Compra de ações', 'X.US', '02.01.2026 10:00:00', 'cfd', 'OPEN BUY 1 @ 10', '-10', 'CFD'],
    ]}]);
    expect(report.trades).toMatchObject([{symbol: 'AMD.US', quantity: '0.25', price: '223.4700', date: '2026-01-02'}]);
    expect(report.ignored).toBe(1);
    expect(report.ignoredByReason).toEqual({unsupportedProduct: 1});
  });

  it('explains why non-dividend cash movements are excluded from the transaction import', () => {
    const report = parseXtbWorkbook([{sheet: 'Cash Operations', data: [
      ['Type', 'Ticker', 'Time', 'ID', 'Comment', 'Amount'],
      ['Deposit', '', '', '', '', '100'], ['Levantamento', '', '', '', '', '-20'],
      ['Transfer', '', '', '', '', '15'], ['Free funds interest', '', '', '', '', '1'],
      ['Free funds interest tax', '', '', '', '', '-0.25'], ['Another movement', '', '', '', '', '2'],
      ['Dividend', 'EXAMPLE.US', '2026-01-03', 'div-1', '', '2'], ['Total', '', '', '', '', '100'],
    ]}]);
    expect(report.ignored).toBe(6);
    expect(report.ignoredByReason).toEqual({depositsAndWithdrawals: 2, transfers: 1, interest: 2, other: 1});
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

  it('resolves broker market codes and a verified ticker alias, without picking another market or currency', async () => {
    const get = vi.fn(async (path: string) => path.startsWith('instruments/metadata')
      ? {data: {'AMD.US': {id: 'AMD.US', currency: 'USD', instrument_type: 'Common Stock'}}}
      : {data: [
        {id: 'VWCE.F', currency: 'EUR', instrument_type: 'ETF'},
        {id: 'VWCE.XETRA', currency: 'EUR', instrument_type: 'ETF'},
        {id: 'TL0.XETRA', currency: 'EUR', isin: 'US88160R1014'},
        {id: 'IMAE.AS', currency: 'EUR'}, {id: 'LQQ.PA', currency: 'EUR'},
        {id: 'BTCF.XETRA', currency: 'EUR'}, {id: 'MISSING.US', currency: 'USD'},
      ]});
    const resolved = await resolveXtbListings(['AMD.US', 'VWCE.DE', 'TSLA.DE', 'IMAE.NL', 'LQQ.FR', 'BTCF.DE', 'MISSING.DE'], get);
    expect(resolved).toMatchObject({listings: {
      'AMD.US': {id: 'AMD.US'}, 'VWCE.DE': {id: 'VWCE.XETRA'}, 'TSLA.DE': {id: 'TL0.XETRA'},
      'IMAE.NL': {id: 'IMAE.AS'}, 'LQQ.FR': {id: 'LQQ.PA'},
    }, missing: ['BTCF.DE', 'MISSING.DE']});
    expect(get).toHaveBeenCalledWith('instruments/search?q=TL0&exchange=XETRA');
  });
});

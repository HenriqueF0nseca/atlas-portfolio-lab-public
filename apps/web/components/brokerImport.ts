import {type ParsedTradeCsv, type TradeCsvMapping, defaultTradeMapping, requiredTradeFields} from './tradeCsv';
import {resolveXtbListings} from './xtbImport';
import type {Sheet} from 'read-excel-file/universal';

type Broker = 'trading212' | 'ibkr' | 'degiro';
type Trade = {
  line: number; ticker: string; isin: string; exchange?: string; atlasCode: boolean; date: string; time: string;
  side: 'BUY' | 'SELL'; quantity: string; price: string; currency: string;
  fees?: string; fee_currency?: string; import_source?: string; external_reference?: string;
  executed_at?: string; day_order?: string;
};
type Listing = {id: string; currency: string; isin?: string | null; instrument_type?: string | null};
type Lookup = (path: string) => Promise<{data: Listing[] | Record<string, Listing>}>;
export type BrokerReport = {trades: Trade[]; ignored: number};

const markets = new Map([
  ['XET', 'XETRA'], ['XETR', 'XETRA'], ['XETRA', 'XETRA'], ['XPAR', 'PA'], ['EPA', 'PA'],
  ['XAMS', 'AS'], ['EAM', 'AS'], ['XLIS', 'LS'], ['XLON', 'LSE'], ['LSE', 'LSE'],
  ['XNAS', 'US'], ['XNYS', 'US'], ['XASE', 'US'], ['NDQ', 'US'], ['NYS', 'US'], ['NASDAQ', 'US'], ['NYSE', 'US'],
  ['XTSE', 'TO'], ['XSWX', 'SW'], ['XMIL', 'MI'], ['XMAD', 'MC'], ['XBRU', 'BR'],
]);

const aliases = {
  instrument_id: ['ticker', 'symbol', 'simbolo', 'codigo do ativo'],
  date: ['trade date', 'tradedate', 'data', 'data da transacao', 'datetime', 'time'],
  side: ['action', 'acao', 'operacao', 'tipo', 'buy/sell', 'buy sell'],
  quantity: ['shares', 'quantidade', 'volume', 'no. of shares', 'n. de acoes'],
  price: ['tradeprice', 'trade price', 'price / share', 'price per share', 'preco', 'preco unitario'],
  currency: ['currencyprimary', 'currency (price / share)', 'trade currency', 'price currency', 'moeda'],
  fees: ['commission', 'ibcommission', 'comissao', 'transaction fees'],
  fee_currency: ['ibcommissioncurrency', 'commission currency', 'moeda da comissao'],
};
const qualifiedTicker = /\.[A-Z0-9]{2,12}$/;
const trading212Fee = /^(currency conversion fee|stamp duty(?: reserve tax)?|transaction fee|finra fee|french transaction tax|charge amount)(?: \(([a-z]{3})\))?$/;

function headerKey(value: string) {
  return value.normalize('NFD').replace(/\p{Diacritic}/gu, '').trim().toLowerCase().replace(/\s+/g, ' ');
}

function decimal(value: string) {
  const raw = value.trim().replace(/^\+/, '');
  if (!/^-?\d{1,16}(?:[.,]\d{1,8})?$/.test(raw)) return;
  return raw.replace(',', '.');
}

function operationDate(value: string) {
  const match = /^(\d{4})-?(\d{2})-?(\d{2})(?:[T ;].*)?$/.exec(value);
  const local = /^(\d{2})[./-](\d{2})[./-](\d{4})(?:\s.*)?$/.exec(value);
  const text = match ? match.slice(1).join('-') : local ? local.slice(1).reverse().join('-') : '';
  const parsed = Date.parse(text + 'T00:00:00Z');
  if (Number.isFinite(parsed) && new Date(parsed).toISOString().slice(0, 10) === text) return text;
}

export function recognizeBrokerTable(table: ParsedTradeCsv): BrokerReport | undefined {
  const headers = table.headers.map(headerKey);
  const exact = (name: string) => headers.indexOf(name);
  const broker: Broker | undefined = headers.includes('currency (price / share)') && headers.includes('no. of shares') ? 'trading212'
    : headers.includes('tradeprice') && headers.includes('buy/sell') ? 'ibkr'
      : headers.includes('isin') && (headers.includes('order id') || headers.includes('orderid')) &&
        (headers.includes('reference exchange') || headers.includes('exchange')) ? 'degiro' : undefined;
  const mapping: TradeCsvMapping = defaultTradeMapping(headers);
  for (const [field, names] of Object.entries(aliases) as [keyof typeof aliases, string[]][]) {
    if (mapping[field] !== undefined) continue;
    const matches = headers.flatMap((header, index) => names.includes(header) ? [index] : []);
    if (matches.length === 1) mapping[field] = matches[0];
  }
  const isinIndex = exact('isin');
  const exchangeIndex = [exact('reference exchange'), exact('listingexchange'), exact('listing exchange'),
    exact('exchange'), exact('bolsa'), exact('mic')].find(index => index >= 0);
  if (broker === 'degiro' && mapping.currency === undefined && mapping.price !== undefined &&
      headers[mapping.price + 1] === '') mapping.currency = mapping.price + 1;
  const missing = requiredTradeFields.filter(field => mapping[field] === undefined &&
    !(field === 'side' && broker === 'degiro') && !(field === 'instrument_id' && isinIndex >= 0));
  if (missing.length) {
    if (!broker) return;
    throw new Error('Este relatório não inclui as colunas necessárias para importar as transações.');
  }
  if (table.rows.length > 1000) throw new Error('O ficheiro pode conter até 1 000 linhas. Exporta um período mais curto.');
  const feeColumns = broker === 'trading212' ? headers.flatMap((header, index) => {
    const fee = trading212Fee.exec(header);
    return fee ? [{index, currency: fee[2]?.toUpperCase(), currencyColumn: exact('currency (' + fee[1] + ')')}] : [];
  }) : [];

  const trades: Trade[] = [];
  let ignored = 0;
  for (const {line, cells} of table.rows) {
    const get = (field: keyof TradeCsvMapping) => cells[mapping[field] ?? -1] ?? '';
    const rawQuantity = decimal(get('quantity'));
    const action = headerKey(get('side'));
    const side = broker === 'degiro' && !action ? rawQuantity?.startsWith('-') ? 'SELL' : 'BUY'
      : /^(?:(?:market|limit|stop|stop limit) )?(buy|compra)$/.test(action) ? 'BUY'
        : /^(?:(?:market|limit|stop|stop limit) )?(sell|venda)$/.test(action) ? 'SELL' : undefined;
    if (!side && broker === 'trading212' &&
        /^(dividend|deposit|withdrawal|interest on cash|lending interest|currency conversion)(?:\s|$)/.test(action)) {
      ignored++;
      continue;
    }
    const date = operationDate(get('date'));
    const price = decimal(get('price'));
    const rawCurrency = get('currency');
    const currency = rawCurrency.toUpperCase();
    const ticker = get('instrument_id').toUpperCase();
    const isin = (cells[isinIndex] ?? '').toUpperCase();
    if (!side || !date || !rawQuantity || !/[1-9]/.test(rawQuantity) || (side === 'BUY' && rawQuantity.startsWith('-')) ||
        !price || price.startsWith('-') || !/[1-9]/.test(price) || !/^[A-Z]{3}$/.test(currency) ||
        currency === 'GBX' || rawCurrency === 'GBp' ||
        (ticker && !/^[A-Z0-9^_.-]{1,80}$/.test(ticker)) || (isin && !/^[A-Z]{2}[A-Z0-9]{9}\d$/.test(isin)) || (!ticker && !isin)) {
      throw new Error('Linha ' + line + ' · Confirma a operação, a data, o ativo, a quantidade, o preço e a moeda no extrato.');
    }
    const venue = (cells[exchangeIndex ?? -1] ?? '').toUpperCase();
    const feesColumn = broker === 'degiro' ? headers.findIndex(header => /^(?:transaction.*fees? eur|feeeur)$/.test(header)) : -1;
    const rawFee = feesColumn >= 0 ? cells[feesColumn] ?? '' : get('fees');
    const feeIsDebit = broker === 'degiro' || broker === 'ibkr';
    const fees = [{raw: rawFee, code: feesColumn >= 0 ? 'EUR' : get('fee_currency')},
      ...feeColumns.filter(fee => fee.index !== mapping.fees).map(fee => ({
        raw: cells[fee.index] ?? '', code: fee.currency ?? cells[fee.currencyColumn] ?? '',
      }))];
    let feeCurrency: string | undefined;
    let amount = 0n;
    for (const {raw, code} of fees.filter(fee => fee.raw)) {
      const fee = decimal(raw);
      if (fee && !/[1-9]/.test(fee)) continue;
      const unit = code.toUpperCase();
      if (!fee || !/^[A-Z]{3}$/.test(unit) || code === 'GBp' || unit === 'GBX' ||
          fee.startsWith('-') !== feeIsDebit || (feeCurrency && feeCurrency !== unit)) {
        throw new Error('Linha ' + line + ' · As comissões precisam de valores e de uma moeda compatível no ficheiro.');
      }
      const [whole, fraction = ''] = fee.replace(/^-/, '').split('.');
      amount += BigInt(whole + fraction.padEnd(8, '0'));
      feeCurrency = unit;
    }
    const feeText = amount.toString().padStart(9, '0').replace(/(\d{8})$/, '.$1').replace(/\.?0+$/, '');
    const reference = broker === 'trading212' ? cells[exact('id')] : broker === 'ibkr' ? cells[exact('tradeid')] : undefined;
    const timestamp = get('date') + ' ' + (cells[exact('time')] ?? '');
    const time = /\b(\d{2}:\d{2}(?::\d{2})?)\b/.exec(timestamp)?.[1] ?? '';
    const atlasCode = headers[mapping.instrument_id ?? -1] === 'instrument_id' && qualifiedTicker.test(ticker) && !isin && !venue;
    trades.push({line, ticker, isin, atlasCode, exchange: markets.get(venue) ?? (venue === 'SMART' ? undefined : venue || undefined), date, time, side,
      quantity: rawQuantity.replace(/^-/, ''), price, currency,
      ...(get('executed_at') ? {executed_at: get('executed_at')} : {}),
      ...(get('day_order') ? {day_order: get('day_order')} : {}),
      ...(feeCurrency ? {fees: feeText, fee_currency: feeCurrency} : {}),
      ...(reference ? {external_reference: reference, import_source: broker} :
        get('external_reference') ? {external_reference: get('external_reference'), import_source: get('import_source') || undefined} : {}),
    });
  }
  if (!trades.length) throw new Error('O ficheiro não contém compras ou vendas reconhecidas.');
  trades.sort((a, b) => a.date.localeCompare(b.date) || a.time.localeCompare(b.time) || a.line - b.line);
  return {trades, ignored};
}

export function readBrokerSheets(sheets: Sheet<string>[]) {
  const detected: BrokerReport[] = [];
  for (const {data} of sheets) {
    const cell = (value: string | Date | boolean | null) => value instanceof Date
      ? value.toISOString() : String(value ?? '').trim();
    for (let index = 0; index < Math.min(15, data.length); index++) {
      const headers = data[index].map(cell);
      if (headers.filter(Boolean).length < 5) continue;
      const rows = data.slice(index + 1).map((row, offset) => ({line: index + offset + 2, cells: row.map(cell)}))
        .filter(row => row.cells.some(Boolean));
      const report = recognizeBrokerTable({delimiter: ',', headers, rows});
      if (report) {detected.push(report); break;}
    }
  }
  if (detected.length !== 1) throw new Error('O Atlas precisa de uma única folha com as transações. Exporta esse separador para CSV ou Excel.');
  return detected[0];
}

export async function resolveBrokerTrades(report: BrokerReport, get: Lookup) {
  const exactCode = ({ticker, exchange}: Trade) => qualifiedTicker.test(ticker) ? ticker :
    ticker && exchange && [...markets.values()].includes(exchange) ? ticker + '.' + exchange : undefined;
  const toResolve = report.trades.filter(trade => !trade.atlasCode);
  const explicit = [...new Set(toResolve.map(exactCode).filter((code): code is string => Boolean(code)))];
  const {listings} = await resolveXtbListings(explicit, get);
  const keyOf = ({ticker, isin, exchange, currency}: Trade) => JSON.stringify([ticker, isin, exchange, currency]);
  const unresolved = new Map(toResolve.filter(trade => !listings[exactCode(trade) ?? ''])
    .map(trade => [keyOf(trade), trade]));
  const unique = new Map<string, Listing>();
  const lookups = [...unresolved.entries()];
  for (let index = 0; index < lookups.length; index += 4) {
    await Promise.all(lookups.slice(index, index + 4).map(async ([key, trade]) => {
      const {isin, ticker, exchange, currency} = trade;
      const code = exactCode(trade);
      if (code && !isin) return;
      const query = new URLSearchParams({q: isin || ticker});
      if (exchange && /^[A-Z0-9]{2,12}$/.test(exchange)) query.set('exchange', exchange);
      const {data} = await get('instruments/search?' + query);
      const eligible = Object.values(data).filter(item => item.currency === currency &&
        !/\b(?:cfd|forex|crypto(?:currency)?|futures?|options?|indices|commodities)\b/i.test(item.instrument_type ?? '') &&
        (!isin || item.isin === isin) && (!ticker || Boolean(exchange && isin) ||
          qualifiedTicker.test(ticker) || item.id.slice(0, item.id.lastIndexOf('.')) === ticker) &&
        (!qualifiedTicker.test(ticker) || item.id === ticker) && (!exchange || item.id.endsWith('.' + exchange)));
      const candidates = new Map(eligible.map(item => [item.id, item]));
      if (candidates.size === 1) unique.set(key, [...candidates.values()][0]);
    }));
  }
  return report.trades.map(trade => {
    const {line, ticker, isin, currency, exchange, time, atlasCode, ...operation} = trade;
    if (atlasCode) return {...operation, instrument_id: ticker, currency};
    const listing = listings[exactCode(trade) ?? ''] ?? unique.get(keyOf(trade));
    if (!listing || listing.currency !== currency || (isin && listing.isin && listing.isin !== isin) ||
        (exchange && !listing.id.endsWith('.' + exchange))) {
      throw new Error('Linha ' + line + ' · O fornecedor não confirmou uma listagem única para ' + (ticker || isin) + '.');
    }
    return {...operation, instrument_id: listing.id, currency};
  });
}

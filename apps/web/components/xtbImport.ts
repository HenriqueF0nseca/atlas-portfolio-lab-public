import type {Sheet} from 'read-excel-file/universal';

type Listing = {id: string; currency: string; instrument_type?: string | null};
type Trade = {symbol: string; line: number; time: string; date: string; side: 'BUY' | 'SELL';
  quantity: string; price: string; reference: string};
type Report = {trades: Trade[]; ignored: number};
type Lookup = (path: string) => Promise<{data: Listing[] | Record<string, Listing>}>;
const symbolPattern = /^[A-Z0-9^_.-]{1,80}$/;
const unsupported = /\b(?:cfds?|forex|crypto(?:currency)?|futures?|options?|indices|commodities)\b/i;
const cashSheets = new Set(['cash operations', 'cash operation', 'cash operation history', 'cash operations history',
  'operacoes em numerario', 'operacoes em dinheiro', 'historico de operacoes em numerario']);
const buyTypes = new Set(['stock purchase', 'stock buy', 'etf purchase', 'etf buy', 'compra de acoes',
  'compra de acao', 'compra de etf', 'compra de etfs']);
const sellTypes = new Set(['stock sale', 'stock sell', 'etf sale', 'etf sell', 'venda de acoes',
  'venda de acao', 'venda de etf', 'venda de etfs']);
const headers = {
  type: ['type', 'tipo', 'tipo de operacao'],
  symbol: ['ticker', 'symbol', 'simbolo', 'codigo'],
  time: ['time', 'date', 'date/time', 'data', 'hora', 'data e hora'],
  reference: ['id', 'operation id', 'transaction id', 'id da operacao'],
  comment: ['comment', 'comentario', 'observacao'],
  product: ['product', 'produto'],
};

function normalized(value: unknown) {
  return String(value ?? '').normalize('NFD').replace(/\p{Diacritic}/gu, '').trim().toLowerCase().replace(/\s+/g, ' ');
}

function timestamp(cell: unknown) {
  const value = cell instanceof Date && Number.isFinite(cell.getTime()) ? cell.toISOString().slice(0, 23) : String(cell ?? '').trim();
  const local = /^(\d{2})[./](\d{2})[./](\d{4})(.*)$/.exec(value);
  const stamp = (local ? local[3] + '-' + local[2] + '-' + local[1] + local[4] : value).replace(' ', 'T');
  const match = /^(\d{4}-\d{2}-\d{2})(?:T(\d{2}:\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(?:Z)?)?$/.exec(stamp);
  if (!match) return;
  const full = match[1] + 'T' + (match[2] ?? '00:00') + ':' + (match[3] ?? '00') + '.' + (match[4] ?? '').padEnd(3, '0');
  const instant = new Date(full + 'Z');
  if (Number.isFinite(instant.getTime()) && instant.toISOString().slice(0, 23) === full) return full;
}

export async function readXtbFile(file: File) {
  if (file.size > 5_000_000) throw new Error('O relatório Excel pode ter até 5 MB.');
  const [{default: readWorkbook}, {unzipSync}] = await Promise.all([import('read-excel-file/universal'), import('fflate')]);
  const bytes = new Uint8Array(await file.arrayBuffer());
  let contents: Sheet<string>[];
  let expanded = 0;
  let entries = 0;
  try {
    unzipSync(bytes, {filter: ({originalSize}) => {
      expanded += originalSize;
      entries++;
      return false;
    }});
    if (expanded > 20_000_000 || entries > 256) throw new Error();
    contents = await readWorkbook(bytes, {parseNumber: value => value});
  } catch {
    throw new Error('Não foi possível ler o Excel. Escolhe um relatório .xlsx da xStation com até 5 MB.');
  }
  return parseXtbWorkbook(contents);
}

export function parseXtbWorkbook(sheets: Sheet<string>[]): Report {
  const cash = sheets.filter(item => cashSheets.has(normalized(item.sheet)));
  if (cash.length !== 1) throw new Error('Exporta da xStation um relatório Excel com a folha Operações em numerário.');
  const rows = cash[0].data;
  const header = rows.slice(0, 15).findIndex(row => ['type', 'symbol', 'time', 'reference', 'comment'].every(field =>
    row.some(cell => headers[field as keyof typeof headers].includes(normalized(cell)))));
  if (header < 0) throw new Error('O cabeçalho das operações em numerário da XTB não foi reconhecido.');
  const column = (key: keyof typeof headers) => rows[header].findIndex(cell => headers[key].includes(normalized(cell)));
  const [typeColumn, symbolColumn, timeColumn, referenceColumn, commentColumn, productColumn] =
    (['type', 'symbol', 'time', 'reference', 'comment', 'product'] as const).map(column);
  const trades: Trade[] = [];
  const references = new Set<string>();
  const sidesAtTime = new Map<string, Trade['side']>();
  let ignored = 0;
  rows.slice(header + 1).forEach((row, index) => {
    const type = normalized(row[typeColumn]);
    if (!type || type === 'total') return;
    const side = buyTypes.has(type) ? 'BUY' : sellTypes.has(type) ? 'SELL' : undefined;
    if (!side || unsupported.test(normalized(row[productColumn]))) {
      ignored++;
      return;
    }
    const line = header + index + 2;
    const symbol = String(row[symbolColumn] ?? '').trim().toUpperCase();
    const time = timestamp(row[timeColumn]);
    const reference = String(row[referenceColumn] ?? '').trim();
    const fill = /^(OPEN|CLOSE)\s+(BUY|SELL)\s+(\d{1,16}(?:[.,]\d{1,8})?)(?:\s*\/\s*\d+(?:[.,]\d+)?)?\s*@\s*(\d{1,16}(?:[.,]\d{1,8})?)$/i
      .exec(String(row[commentColumn] ?? '').trim());
    const direction = fill?.slice(1, 3).join(' ').toUpperCase();
    const consistent = side === 'BUY' ? direction === 'OPEN BUY' : direction === 'CLOSE BUY' || direction === 'CLOSE SELL';
    const quantity = fill?.[3].replace(',', '.');
    const price = fill?.[4].replace(',', '.');
    if (!time || !symbolPattern.test(symbol) || !reference || reference.length > 120 || !consistent ||
        !quantity || !price || Number(quantity) <= 0 || Number(price) <= 0) {
      throw new Error('Linha ' + line + ' da XTB · Falta o código, a data, a referência, a quantidade ou o preço de execução, ou a operação tem um formato inválido.');
    }
    if (references.has(reference)) throw new Error('Linha ' + line + ' da XTB · Referência de operação repetida.');
    const key = symbol + ' ' + time;
    if (sidesAtTime.has(key) && sidesAtTime.get(key) !== side) {
      throw new Error('Linha ' + line + ' da XTB · Há uma compra e uma venda do mesmo ativo à mesma hora. Confirma a sequência pelo CSV ou pelo registo manual.');
    }
    references.add(reference);
    sidesAtTime.set(key, side);
    trades.push({symbol, line, time, date: time.slice(0, 10), side, quantity, price, reference});
  });
  if (!trades.length) throw new Error('O relatório da XTB não contém compras ou vendas de ações ou ETFs reconhecidas pelo Atlas.');
  if (trades.length > 1000) throw new Error('O lote pode conter até 1 000 operações. Reduz o intervalo de datas do relatório.');
  trades.sort((left, right) => left.time.localeCompare(right.time) || left.line - right.line);
  return {trades, ignored};
}

export async function resolveXtbListings(symbols: string[], overrides: Record<string, string>, get: Lookup) {
  const listingCodes = [...new Set(symbols.map(symbol => overrides[symbol]?.trim().toUpperCase() || symbol))];
  if (listingCodes.some(code => !symbolPattern.test(code))) throw new Error('Indica códigos de listagem válidos para os ativos da XTB.');
  const listingsById = new Map<string, Listing>();
  for (let index = 0; index < listingCodes.length; index += 60) {
    const batch = listingCodes.slice(index, index + 60);
    const response = await get('instruments/metadata?' + new URLSearchParams(batch.map(code => ['symbols', code])));
    for (const item of Object.values(response.data)) listingsById.set(item.id, item);
  }
  const absent = listingCodes.filter(code => !listingsById.has(code));
  const searches = new Map<string, Listing[]>();
  for (const code of absent) {
    const ticker = code.split('.').slice(0, -1).join('.') || code;
    if (!searches.has(ticker)) {
      const {data} = await get('instruments/search?q=' + encodeURIComponent(ticker));
      searches.set(ticker, Object.values(data));
    }
    const match = searches.get(ticker)?.find(item => item.id === code);
    if (match) listingsById.set(code, match);
  }
  const listings: Record<string, Listing> = Object.create(null);
  const missing: string[] = [];
  for (const symbol of symbols) {
    const listing = listingsById.get(overrides[symbol]?.trim().toUpperCase() || symbol);
    if (listing && /^[A-Z]{3}$/.test(listing.currency) && !unsupported.test(listing.instrument_type ?? '')) listings[symbol] = listing;
    else missing.push(symbol);
  }
  return {listings, missing};
}

export function xtbTransactions(report: Report, listings: Record<string, Listing>) {
  return report.trades.map(row => {
    const listing = listings[row.symbol];
    if (!listing) throw new Error('Confirma a listagem do Atlas para ' + row.symbol + '.');
    return {instrument_id: listing.id, date: row.date, side: row.side, quantity: row.quantity, price: row.price,
      currency: listing.currency, import_source: 'XTB', external_reference: row.reference};
  });
}

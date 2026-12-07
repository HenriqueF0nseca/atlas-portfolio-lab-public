import type {Sheet} from 'read-excel-file/universal';

type Listing = {id: string; currency: string; isin?: string | null; instrument_type?: string | null};
type Entry = {symbol: string; line: number; time: string; date: string; reference: string; position?: string};
type Cash = {amount: string; currency?: string};
type Trade = Entry & {side: 'BUY' | 'SELL'; quantity: string; price: string; fees: Cash[]};
type Payment = Entry & Cash & {taxes: Cash[]};
type Charge = Entry & Cash & {relatedReference?: string; tradeSpecific: boolean; saleFee?: boolean};
type Reversal = Entry & Cash & {originalDate: string; kind: 'dividend' | 'tax'};
export type XtbExclusion = 'depositsAndWithdrawals' | 'transfers' | 'interest' | 'unsupportedProduct' | 'other';
export type XtbBalanceAudit = {compared: number; differences: {
  line: number; expected: string; reported: string; currency: string;
}[]};
type Report = {trades: Trade[]; payments: Payment[]; ignored: number; ignoredByReason: Partial<Record<XtbExclusion, number>>;
  warnings: string[]; accountCurrency?: string; balanceAudit?: XtbBalanceAudit};
type CashReport = {moves: (Cash & {reference: string; date: string; kind: 'DEPOSIT' | 'WITHDRAWAL'; line: number})[];
  ignored: number; accountCurrency?: string; balanceAudit?: XtbBalanceAudit};
type Lookup = (path: string) => Promise<{data: Listing[] | Record<string, Listing>}>;
const symbolPattern = /^[A-Z0-9^_.-]{1,80}$/;
const unsupported = /\b(?:cfds?|forex|crypto(?:currency)?|futures?|options?|indices|commodities)\b/i;
const cashSheets = new Set(['cash operations', 'cash operation', 'cash operation history', 'cash operations history',
  'operacoes em numerario', 'operacoes em dinheiro', 'historico de operacoes em numerario']);
const positionSheets = new Set(['open positions', 'posicoes abertas']);
const positionValueMetrics = new Set(['open position value', 'open positions value', 'valor da posicao aberta', 'valor das posicoes abertas']);
const brokerExchanges = new Map([
  ['DE', 'XETRA'], ['FR', 'PA'], ['NL', 'AS'], ['UK', 'LSE'], ['PT', 'LS'],
]);
// Tesla's XTB code uses its US ticker. Deutsche Börse lists the same share as TL0 on Xetra.
const verifiedListings = new Map([
  ['TSLA.DE', {id: 'TL0.XETRA', currency: 'EUR', isin: 'US88160R1014'}],
  ['BTCF.DE', {id: 'BTCF.XETRA', currency: 'USD', isin: 'DE000A27Z304'}],
]);
const buyTypes = new Set(['stock purchase', 'stock buy', 'etf purchase', 'etf buy', 'compra de acoes',
  'compra de acao', 'compra de etf', 'compra de etfs']);
const sellTypes = new Set(['stock sale', 'stock sell', 'etf sale', 'etf sell', 'venda de acoes',
  'venda de acao', 'venda de etf', 'venda de etfs']);
const dividendTypes = new Set(['dividend', 'stock dividend', 'etf dividend', 'dividendo', 'dividendos', 'pagamento de dividendo']);
const taxTypes = new Set(['dividend tax', 'dividend withholding tax', 'withholding tax', 'imposto sobre dividendos', 'retencao na fonte sobre dividendos']);
const tradeCommissionTypes = new Set(['stock commission', 'stock purchase commission', 'stock sale commission', 'etf commission',
  'trade commission', 'comissao de negociacao', 'comissao de compra', 'comissao de venda']);
const depositTypes = new Set(['deposit', 'deposito', 'deposit of funds', 'deposito de fundos']);
const withdrawalTypes = new Set(['withdrawal', 'levantamento', 'withdrawal of funds', 'levantamento de fundos']);
const transferTypes = new Set(['transfer', 'transfer of funds', 'transferencia', 'transferencia de fundos']);
const interestTypes = new Set(['free funds interest', 'free funds interest tax', 'juros sobre fundos livres',
  'imposto sobre juros de fundos livres']);
const completedStatuses = new Set(['completed', 'executed', 'processed', 'booked', 'settled', 'success', 'successful',
  'concluido', 'concluida', 'executado', 'executada', 'processado', 'processada', 'liquidado', 'liquidada']);
const headers = {
  type: ['type', 'tipo', 'tipo de operacao'],
  symbol: ['ticker', 'symbol', 'simbolo', 'codigo'],
  time: ['time', 'date', 'date/time', 'data', 'hora', 'data e hora'],
  reference: ['id', 'operation id', 'transaction id', 'id da operacao'],
  comment: ['comment', 'comentario', 'observacao'],
  product: ['product', 'produto'],
  amount: ['amount', 'montante', 'valor'],
  balance: ['balance', 'cash balance', 'running balance', 'saldo', 'saldo em numerario'],
  currency: ['currency', 'cash currency', 'moeda'],
  commission: ['commission', 'trade commission', 'comissao'],
  commissionCurrency: ['commission currency', 'moeda da comissao'],
  relatedReference: ['trade id', 'trade reference', 'dividend id', 'related operation id', 'id da transacao', 'id da operacao associada'],
  position: ['position id', 'id da posicao'],
  status: ['status', 'estado'],
};

function normalized(value: unknown) {
  return String(value ?? '').normalize('NFD').replace(/\p{Diacritic}/gu, '').trim().toLowerCase().replace(/\s+/g, ' ');
}

function currencyCode(cell: unknown) {
  const code = String(cell ?? '').trim().toUpperCase();
  return /^[A-Z]{3}$/.test(code) ? code : undefined;
}

function reportCurrency(rows: Sheet<string>['data']) {
  const currencies = new Set<string>();
  for (const row of rows) {
    row.forEach((value, index) => {
      const match = /^(?:(?:account )?currency|moeda(?: da conta)?)(?:\s*:\s*|\s+)?([a-z]{3})?$/i
        .exec(normalized(value));
      const code = match && currencyCode(match[1] ?? row[index + 1]);
      if (code) currencies.add(code);
    });
  }
  return currencies;
}

function positionsCurrency(sheets: Sheet<string>[]) {
  const currencies = new Set<string>();
  for (const sheet of sheets.filter(item => positionSheets.has(normalized(item.sheet)))) {
    const rows = sheet.data.slice(0, 15);
    const header = rows.findIndex(row => row.some(cell => ['metric', 'metrica', 'indicador'].includes(normalized(cell))) &&
      row.some(cell => headers.currency.includes(normalized(cell))));
    if (header < 0) continue;
    const currencyColumn = rows[header].findIndex(cell => headers.currency.includes(normalized(cell)));
    for (const row of rows.slice(header + 1)) {
      if (!row.some(cell => positionValueMetrics.has(normalized(cell)))) continue;
      const code = currencyCode(row[currencyColumn]);
      if (code) currencies.add(code);
    }
  }
  return currencies;
}

function decimal(cell: unknown) {
  const value = String(cell ?? '').trim().replace(',', '.');
  return /^[+-]?\d{1,16}(?:\.\d{1,8})?$/.test(value) ? value.replace(/^\+/, '') : undefined;
}

const scale = 100_000_000n;
function minor(amount: string) {
  const [whole, fraction = ''] = amount.split('.');
  return BigInt(whole) * scale + (amount.startsWith('-') ? -1n : 1n) * BigInt(fraction.padEnd(8, '0'));
}

function decimalText(value: bigint): string {
  if (value < 0n) return '-' + decimalText(-value);
  const fraction = String(value % scale).padStart(8, '0').replace(/0+$/, '');
  return String(value / scale) + (fraction ? '.' + fraction : '');
}

function checkCashCurrency(cash: Cash, account?: string) {
  const currency = cash.currency ?? currencyCode(account);
  if (!currency) throw new Error('Indica a moeda da conta XTB para os valores sem moeda.');
  return currency;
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

export async function readTradeWorkbook(file: File) {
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
    throw new Error('Não foi possível ler o Excel. Escolhe um ficheiro .xlsx com até 5 MB.');
  }
  return contents;
}

export async function readXtbFile(file: File) {
  return parseXtbWorkbook(await readTradeWorkbook(file), file.name);
}

export async function readXtbCashFile(file: File) {
  return parseXtbCashWorkbook(await readTradeWorkbook(file), file.name);
}

export function isXtbWorkbook(sheets: Sheet<string>[]) {
  return sheets.some(sheet => cashSheets.has(normalized(sheet.sheet)));
}

function cashSheet(sheets: Sheet<string>[], required: (keyof typeof headers)[], filename?: string) {
  const cash = sheets.filter(item => cashSheets.has(normalized(item.sheet)));
  if (cash.length !== 1) throw new Error('Exporta da xStation um relatório Excel com a folha Operações em numerário.');
  const rows = cash[0].data;
  const header = rows.slice(0, 15).findIndex(row => required.every(field =>
    row.some(cell => headers[field].includes(normalized(cell)))));
  if (header < 0) throw new Error('O cabeçalho das operações em numerário da XTB não foi reconhecido.');
  const column = (key: keyof typeof headers) => rows[header].findIndex(cell => headers[key].includes(normalized(cell)));
  const columns = Object.fromEntries((Object.keys(headers) as (keyof typeof headers)[]).map(key => [key, column(key)])) as
    Record<keyof typeof headers, number>;
  const exportCurrency = /^([a-z]{3})_\d+_\d{4}-\d{2}-\d{2}_\d{4}-\d{2}-\d{2}\.xlsx$/i.exec(filename ?? '')?.[1];
  const currencies = new Set([...reportCurrency(rows.slice(0, header)), ...positionsCurrency(sheets)]);
  const accountCurrency = currencies.size === 1 ? [...currencies][0] : currencies.size === 0 ? currencyCode(exportCurrency) : undefined;
  return {rows, header, columns, accountCurrency};
}

function auditBalances({rows, header, columns, accountCurrency}: ReturnType<typeof cashSheet>): XtbBalanceAudit | undefined {
  if (columns.balance < 0 || columns.amount < 0) return;
  const entries = rows.slice(header + 1).map((row, index) => {
    const type = normalized(row[columns.type]);
    const rawCurrency = String(row[columns.currency] ?? '').trim();
    const status = normalized(row[columns.status]);
    if (!type || type === 'total' || (status && !completedStatuses.has(status))) return null;
    return {line: header + index + 2, time: timestamp(row[columns.time]),
      amount: decimal(row[columns.amount]), balance: decimal(row[columns.balance]),
      currency: rawCurrency ? currencyCode(rawCurrency) : accountCurrency};
  });
  let ascending = false;
  let descending = false;
  let previousTime: string | undefined;
  for (const entry of entries) {
    if (!entry?.time) continue;
    if (previousTime && previousTime < entry.time) ascending = true;
    if (previousTime && previousTime > entry.time) descending = true;
    previousTime = entry.time;
  }
  if (ascending === descending) return;
  if (descending) entries.reverse();
  const result: XtbBalanceAudit = {compared: 0, differences: []};
  for (let index = 1; index < entries.length; index++) {
    const previous = entries[index - 1];
    const entry = entries[index];
    if (!entry?.time || !previous?.time || entry.time === previous.time ||
        previous.time === entries[index - 2]?.time || entry.time === entries[index + 1]?.time ||
        !entry.currency || entry.currency !== previous.currency || !entry.amount || !entry.balance || !previous.balance) continue;
    const expected = minor(previous.balance) + minor(entry.amount);
    result.compared++;
    if (expected !== minor(entry.balance)) result.differences.push({
      line: entry.line, currency: entry.currency, expected: decimalText(expected), reported: entry.balance,
    });
  }
  return result;
}

export function parseXtbCashWorkbook(sheets: Sheet<string>[], filename?: string): CashReport {
  const sheet = cashSheet(sheets, ['type', 'time', 'reference', 'amount'], filename);
  const {rows, header, columns, accountCurrency} = sheet;
  const moves: CashReport['moves'] = [];
  let ignored = 0;
  for (const [index, row] of rows.slice(header + 1).entries()) {
    const type = normalized(row[columns.type]);
    if (!type || type === 'total') continue;
    const kind = depositTypes.has(type) ? 'DEPOSIT' : withdrawalTypes.has(type) ? 'WITHDRAWAL' : undefined;
    const status = normalized(row[columns.status]);
    if (!kind || (status && !completedStatuses.has(status))) {
      ignored++;
      continue;
    }
    const line = header + index + 2;
    const time = timestamp(row[columns.time]);
    const amount = decimal(row[columns.amount]);
    const reference = String(row[columns.reference] ?? '').trim();
    const rawCurrency = String(row[columns.currency] ?? '').trim();
    const currency = currencyCode(rawCurrency);
    if (!time || !amount || !reference || reference.length > 116 || /[\u0000-\u001f\u007f]/.test(reference) ||
        (rawCurrency && !currency) || (kind === 'DEPOSIT' ? minor(amount) <= 0n : minor(amount) >= 0n)) {
      throw new Error('Linha ' + line + ' da XTB · Verifica a referência, a data, a moeda e o sinal do montante.');
    }
    moves.push({reference, date: time.slice(0, 10), kind, amount: amount.replace(/^-/, ''), currency, line});
  }
  if (!moves.length) throw new Error('O relatório da XTB não contém depósitos ou levantamentos concluídos.');
  if (moves.length > 500) throw new Error('O extrato pode conter até 500 registos. Reduz o intervalo de datas.');
  return {moves, accountCurrency, ignored, balanceAudit: auditBalances(sheet)};
}

export function xtbCashCsv(report: CashReport, fallbackCurrency?: string) {
  const rows = report.moves.map(row => {
    const currency = checkCashCurrency(row, report.accountCurrency ?? fallbackCurrency);
    return ['"XTB:' + row.reference.replaceAll('"', '""') + '"', row.date, row.kind, currency, row.amount].join(';');
  });
  return {csv: ['referencia;data;tipo;moeda;valor', ...rows].join('\n'), lines: report.moves.map(row => row.line)};
}

function reconcileReversals(payments: Payment[], taxes: Charge[], reversals: Reversal[], accountCurrency?: string) {
  for (const {kind, originalDate, ...reversal} of reversals) {
    const originals = kind === 'tax' ? taxes : payments;
    const matches = originals.flatMap((row, index) => row.symbol === reversal.symbol && row.position === reversal.position &&
      row.date === originalDate && (row.currency ?? accountCurrency) === (reversal.currency ?? accountCurrency) &&
      minor(row.amount) === minor(reversal.amount) ? [index] : []);
    if (matches.length !== 1) {
      throw new Error('Linha ' + reversal.line + ' da XTB · A correção não tem um lançamento original único no ficheiro. Exporta um período que inclua ' + originalDate + '.');
    }
    originals.splice(matches[0], 1);
  }
}

function exclusionReason(type: string, unsupportedProduct: boolean): XtbExclusion {
  if (unsupportedProduct) return 'unsupportedProduct';
  if (depositTypes.has(type) || withdrawalTypes.has(type)) return 'depositsAndWithdrawals';
  if (transferTypes.has(type)) return 'transfers';
  return interestTypes.has(type) ? 'interest' : 'other';
}

export function parseXtbWorkbook(sheets: Sheet<string>[], filename?: string): Report {
  const sheet = cashSheet(sheets, ['type', 'symbol', 'time', 'reference', 'comment'], filename);
  const {rows, header, columns, accountCurrency} = sheet;
  const trades: Trade[] = [];
  const payments: Payment[] = [];
  const commissions: Charge[] = [];
  const taxes: Charge[] = [];
  const reversals: Reversal[] = [];
  const warnings: string[] = [];
  const references = new Set<string>();
  const sidesAtTime = new Map<string, Trade['side']>();
  const ignoredByReason: Report['ignoredByReason'] = {};
  let ignored = 0;
  rows.slice(header + 1).forEach((row, index) => {
    const type = normalized(row[columns.type]);
    if (!type || type === 'total') return;
    const side = buyTypes.has(type) ? 'BUY' : sellTypes.has(type) ? 'SELL' : undefined;
    const dividend = dividendTypes.has(type);
    const tax = taxTypes.has(type);
    const tradeSpecific = tradeCommissionTypes.has(type);
    const commission = tradeSpecific || type === 'commission' || type === 'comissao' || type === 'sec fee';
    const unsupportedProduct = unsupported.test(normalized(row[columns.product]));
    if ((!side && !dividend && !tax && !commission) || unsupportedProduct) {
      const reason = exclusionReason(type, unsupportedProduct);
      ignoredByReason[reason] = (ignoredByReason[reason] ?? 0) + 1;
      ignored++;
      return;
    }
    const line = header + index + 2;
    const symbol = String(row[columns.symbol] ?? '').trim().toUpperCase();
    const time = timestamp(row[columns.time]);
    const reference = String(row[columns.reference] ?? '').trim();
    const error = 'Linha ' + line + ' da XTB · ';
    if (commission && (!time || !symbolPattern.test(symbol))) {
      warnings.push(error + 'Comissão sem operação identificada.');
      return;
    }
    if (!time || !symbolPattern.test(symbol) || !reference || reference.length > 120) {
      throw new Error(error + 'Falta um código, uma data ou uma referência válida.');
    }
    if (references.has(reference)) throw new Error(error + 'Referência de operação repetida.');
    references.add(reference);
    const position = String(row[columns.position] ?? '').trim() || undefined;
    const entry = {symbol, line, time, date: time.slice(0, 10), reference, position};
    const comment = String(row[columns.comment] ?? '').trim();
    if (!side) {
      const amount = decimal(row[columns.amount]);
      if (amount && minor(amount) === 0n) {
        if (!commission) warnings.push(error + (dividend ? 'Dividendo' : 'Retenção') + ' a zero, sem movimento de caixa.');
        return;
      }
      const currency = currencyCode(row[columns.currency]);
      const originalDate = /^corr\s+\S+ .+\bfrom (\d{4}-\d{2}-\d{2})$/i.exec(comment)?.[1];
      const reversed = amount && (dividend && minor(amount) < 0n || tax && minor(amount) > 0n);
      if (reversed && originalDate && position && timestamp(originalDate) && originalDate <= entry.date) {
        reversals.push({...entry, amount: amount.replace(/^-/, ''), currency, originalDate, kind: tax ? 'tax' : 'dividend'});
        return;
      }
      if (!amount || (dividend ? minor(amount) <= 0n : minor(amount) >= 0n)) {
        throw new Error(error + 'O montante de dividendo, retenção ou comissão não corresponde a um crédito ou débito válido.');
      }
      if (dividend) payments.push({...entry, amount, currency, taxes: []});
      else (tax ? taxes : commissions).push({...entry, amount: amount.slice(1), currency,
        relatedReference: String(row[columns.relatedReference] ?? '').trim(), tradeSpecific, saleFee: type === 'sec fee'});
      return;
    }
    const fill = /^(OPEN|CLOSE)\s+(BUY|SELL)\s+(?:([A-Z0-9^_.-]{1,80})\s+)?(\d{1,16}(?:[.,]\d{1,8})?)(?:\s*\/\s*\d+(?:[.,]\d+)?)?\s*@\s*(\d{1,16}(?:[.,]\d{1,8})?)$/i
      .exec(comment);
    if (fill?.[3] && fill[3].toUpperCase() !== symbol) throw new Error(error + 'O ticker do comentário difere do ticker da operação.');
    const direction = fill?.slice(1, 3).join(' ').toUpperCase();
    const consistent = side === 'BUY' ? direction === 'OPEN BUY' : direction === 'CLOSE BUY' || direction === 'CLOSE SELL';
    const quantity = fill?.[4].replace(',', '.');
    const price = fill?.[5].replace(',', '.');
    if (!consistent || !quantity || !price || minor(quantity) <= 0n || minor(price) <= 0n) {
      throw new Error(error + 'Falta a quantidade ou o preço de execução, ou a operação tem um formato inválido.');
    }
    const key = symbol + ' ' + time;
    if (sidesAtTime.has(key) && sidesAtTime.get(key) !== side) {
      throw new Error('Linha ' + line + ' da XTB · Há uma compra e uma venda do mesmo ativo à mesma hora. Confirma a sequência pelo CSV ou pelo registo manual.');
    }
    sidesAtTime.set(key, side);
    const feeCell = row[columns.commission];
    const fee = decimal(feeCell);
    if (String(feeCell ?? '').trim() && !fee) throw new Error(error + 'Comissão inválida.');
    trades.push({...entry, side, quantity, price, fees: fee && minor(fee) !== 0n
      ? [{amount: fee.replace(/^-/, ''), currency: currencyCode(row[columns.commissionCurrency])}] : []});
  });
  reconcileReversals(payments, taxes, reversals, accountCurrency);
  if (reversals.length) warnings.push(`${reversals.length} correções da XTB reconciliadas com os lançamentos originais.`);
  if (!trades.length && !payments.length) throw new Error('O relatório da XTB não contém compras, vendas ou dividendos reconhecidos pelo Atlas.');
  if (trades.length > 1000 || payments.length > 1000) throw new Error('O lote pode conter até 1 000 linhas por tipo. Reduz o intervalo de datas do relatório.');
  const inlineFees = new Set(trades.filter(trade => trade.fees.length).map(trade => trade.reference));
  for (const charge of commissions) {
    const priorDay = new Date(Date.parse(charge.date) - 86_400_000).toISOString().slice(0, 10);
    const matching = trades.filter(trade => trade.symbol === charge.symbol && (charge.relatedReference
      ? trade.reference === charge.relatedReference : charge.saleFee
        ? Boolean(charge.position && trade.position === charge.position && trade.side === 'SELL' && trade.date === priorDay)
        : charge.tradeSpecific && trade.time === charge.time));
    if (matching.length !== 1 || inlineFees.has(matching[0].reference)) {
      warnings.push('Linha ' + charge.line + ' da XTB · Comissão sem correspondência única ou já indicada na transação.');
    } else matching[0].fees.push(charge);
  }
  for (const tax of taxes) {
    const candidates = payments.filter(payment => payment.symbol === tax.symbol && (tax.relatedReference
      ? payment.reference === tax.relatedReference : payment.date === tax.date && (!tax.position || tax.position === payment.position)));
    const sameTime = tax.relatedReference ? [] : candidates.filter(payment => payment.time === tax.time);
    const matching = sameTime.length ? sameTime : candidates;
    if (matching.length > 1) throw new Error('Linha ' + tax.line + ' da XTB · A retenção corresponde a vários dividendos do mesmo dia.');
    if (matching.length === 1) matching[0].taxes.push(tax);
    else warnings.push('Linha ' + tax.line + ' da XTB · Retenção sem dividendo correspondente.');
  }
  trades.sort((left, right) => left.time.localeCompare(right.time) || left.line - right.line);
  payments.sort((left, right) => left.time.localeCompare(right.time) || left.line - right.line);
  return {trades, payments, ignored, ignoredByReason, warnings, accountCurrency, balanceAudit: auditBalances(sheet)};
}

function brokerListingCode(symbol: string) {
  const verified = verifiedListings.get(symbol);
  if (verified) return verified.id;
  const dot = symbol.lastIndexOf('.');
  const exchange = dot >= 0 ? brokerExchanges.get(symbol.slice(dot + 1)) : undefined;
  return exchange ? symbol.slice(0, dot + 1) + exchange : symbol;
}

export async function resolveXtbListings(symbols: string[], get: Lookup) {
  const codes = new Map(symbols.map(symbol => [symbol, brokerListingCode(symbol)]));
  const listingCodes = [...new Set(codes.values())];
  if (listingCodes.some(code => !symbolPattern.test(code))) throw new Error('O relatório contém um código de ativo inválido.');
  const listingsById = new Map<string, Listing>();
  for (let index = 0; index < listingCodes.length; index += 60) {
    const batch = listingCodes.slice(index, index + 60);
    const query = new URLSearchParams(batch.map(code => ['symbols', code]));
    query.set('discover', 'true');
    const response = await get('instruments/metadata?' + query);
    for (const item of Object.values(response.data)) listingsById.set(item.id, item);
  }
  const absent = listingCodes.filter(code => !listingsById.has(code));
  for (let index = 0; index < absent.length; index += 4) {
    await Promise.all(absent.slice(index, index + 4).map(async code => {
      const dot = code.lastIndexOf('.');
      const query = new URLSearchParams({q: dot > 0 ? code.slice(0, dot) : code});
      const exchange = dot > 0 ? code.slice(dot + 1) : '';
      if (/^[A-Z0-9]{2,12}$/.test(exchange)) query.set('exchange', exchange);
      const {data} = await get('instruments/search?' + query);
      const match = Object.values(data).find(item => item.id === code);
      if (match) listingsById.set(code, match);
    }));
  }
  const listings: Record<string, Listing> = Object.create(null);
  const missing: string[] = [];
  for (const [symbol, code] of codes) {
    const listing = listingsById.get(code);
    const verified = verifiedListings.get(symbol);
    if (listing && /^[A-Z]{3}$/.test(listing.currency) && listing.currency !== 'GBX' &&
        !unsupported.test(listing.instrument_type ?? '') &&
        (!verified || (listing.currency === verified.currency && (!listing.isin || listing.isin === verified.isin)))) listings[symbol] = listing;
    else missing.push(symbol);
  }
  return {listings, missing};
}

export function xtbTransactions(report: Report, listings: Record<string, Listing>, account?: string) {
  return report.trades.map(row => {
    const listing = listings[row.symbol];
    if (!listing) throw new Error('Confirma a listagem do Atlas para ' + row.symbol + '.');
    const feeCurrency = row.fees[0] && checkCashCurrency(row.fees[0], account);
    if (row.fees.some(fee => checkCashCurrency(fee, account) !== feeCurrency)) {
      throw new Error('Linha ' + row.line + ' da XTB · A transação tem comissões em moedas diferentes.');
    }
    return {instrument_id: listing.id, date: row.date, side: row.side, quantity: row.quantity, price: row.price,
      currency: listing.currency, import_source: 'XTB', external_reference: row.reference,
      ...(feeCurrency && {fees: decimalText(row.fees.reduce((total, fee) => total + minor(fee.amount), 0n)),
        fee_currency: feeCurrency})};
  });
}

export function xtbPayments(report: Report, listings: Record<string, Listing>, account?: string) {
  return report.payments.map(row => {
    const listing = listings[row.symbol];
    if (!listing) throw new Error('Confirma a listagem do Atlas para ' + row.symbol + '.');
    const currency = checkCashCurrency(row, account);
    if (row.taxes.some(tax => checkCashCurrency(tax, account) !== currency)) {
      throw new Error('Linha ' + row.line + ' da XTB · O dividendo e a retenção têm moedas diferentes.');
    }
    const tax = row.taxes.reduce((total, entry) => total + minor(entry.amount), 0n);
    const net = minor(row.amount) - tax;
    if (net <= 0n) throw new Error('Linha ' + row.line + ' da XTB · O dividendo líquido tem de ser positivo.');
    return {instrument_id: listing.id, payment_date: row.date, currency, received_amount: decimalText(net),
      ...(row.taxes.length && {withheld_tax: decimalText(tax)}), import_source: 'XTB', external_reference: row.reference};
  });
}

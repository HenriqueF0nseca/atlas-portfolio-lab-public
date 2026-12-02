export type CashTrade = {
  date: string; side: 'BUY' | 'SELL'; currency: string; quantity: string; price: string; fees: string;
  fee_currency?: string | null;
};
export type CashPayment = {payment_date: string; currency: string; received_amount: string};
export type CashEntry = {id: string; date: string; currency: string; amount: string;
  kind: 'DEPOSIT' | 'WITHDRAWAL' | 'TRANSFER'; from_portfolio_id: string | null; to_portfolio_id: string | null; version?: number};
export type CashConversion = {id: string; date: string; from_currency: string; to_currency: string;
  from_amount: string; to_amount: string; fee: string; rate: string; from_portfolio_id: string; to_portfolio_id: string;
  reversal_date?: string | null; reversal_reason?: string | null; reference?: {rate: string; date: string; source: string}};
export type SplitSettlement = {id: string; payment_date: string; split_date: string; portfolio_id: string;
  instrument_id: string; amount: string; currency: string; quantity: string; reference: string};

const scale = 100000000n;
const displayScale = 1e16;

function scaledAmount(value: string) {
  const match = /^(\d+)(?:\.(\d*))?(?:e([+-]?\d+))?$/i.exec(value);
  if (!match) throw new Error('Valor monetário inválido.');
  const fraction = match[2] ?? '';
  const digits = BigInt(match[1] + fraction);
  if (digits === 0n) return 0n;
  const exponent = Number(match[3] ?? 0) + 8 - fraction.length;
  if (exponent < 0 || exponent > 24) throw new Error('Precisão monetária fora do intervalo.');
  return digits * 10n ** BigInt(exponent);
}

export function tradeGross(quantity: string, price: string) {
  return Number(scaledAmount(quantity) * scaledAmount(price)) / displayScale;
}

function decimalParts(value: string) {
  const match = /^(-?)(\d+)(?:\.(\d*))?(?:e([+-]?\d+))?$/i.exec(value);
  if (!match) throw new Error('Valor monetário inválido.');
  const fraction = match[3] ?? '';
  return {coefficient: BigInt(match[1] + match[2] + fraction), scale: fraction.length - Number(match[4] ?? 0)};
}

export function sumDecimalAmounts(left: string, right: string) {
  const a = decimalParts(left);
  const b = decimalParts(right);
  const digits = Math.max(0, a.scale, b.scale);
  const sum = a.coefficient * 10n ** BigInt(digits - a.scale) + b.coefficient * 10n ** BigInt(digits - b.scale);
  const unit = 10n ** BigInt(digits);
  const absolute = sum < 0n ? -sum : sum;
  return (sum < 0n ? '-' : '') + String(absolute / unit) +
    (digits ? '.' + String(absolute % unit).padStart(digits, '0') : '');
}

type Amounts = {purchases: bigint; sales: bigint; dividends: bigint; deposits?: bigint; withdrawals?: bigint;
  transfersIn?: bigint; transfersOut?: bigint; conversionsIn?: bigint; conversionsOut?: bigint; conversionFees?: bigint;
  foreignFees?: bigint; splitPayments?: bigint; reversalIn?: bigint; reversalOut?: bigint};

function displayAmounts({purchases, sales, dividends, deposits = 0n, withdrawals = 0n, transfersIn = 0n,
  transfersOut = 0n, conversionsIn = 0n, conversionsOut = 0n, conversionFees = 0n, foreignFees = 0n, splitPayments = 0n,
  reversalIn = 0n, reversalOut = 0n}: Amounts) {
  return {purchases: Number(purchases) / displayScale, sales: Number(sales) / displayScale,
    dividends: Number(dividends) / displayScale,
    net: Number(sales + dividends + deposits + transfersIn + conversionsIn + splitPayments + reversalIn - purchases -
      withdrawals - transfersOut - conversionsOut - conversionFees - foreignFees - reversalOut) / displayScale,
    manual: Object.fromEntries(Object.entries({deposits, withdrawals, transfersIn, transfersOut, conversionsIn, conversionsOut,
      conversionFees, foreignFees, splitPayments, reversalIn, reversalOut})
      .filter(([, value]) => value !== 0n).map(([key, value]) => [key, Number(value) / displayScale]))};
}

const manualKinds = ['deposits', 'withdrawals', 'transfersIn', 'transfersOut', 'conversionsIn', 'conversionsOut',
  'conversionFees', 'foreignFees', 'splitPayments', 'reversalIn', 'reversalOut'] as const;

export function cashMovementSummary(trades: CashTrade[], payments: CashPayment[], year: number,
  entries: CashEntry[] = [], account = 'aggregated', conversions: CashConversion[] = [], settlements: SplitSettlement[] = []) {
  const groups = new Map<string, Amounts & {month: string; currency: string}>();
  function monthGroup(date: string, currency: string) {
    const month = date.slice(0, 7);
    const key = month + ':' + currency;
    const group = groups.get(key) ?? {month, currency, purchases: 0n, sales: 0n, dividends: 0n};
    groups.set(key, group);
    return group;
  }
  for (const row of trades) {
    if (!row.date.startsWith(year + '-')) continue;
    const group = monthGroup(row.date, row.currency);
    const tradeValue = scaledAmount(row.quantity) * scaledAmount(row.price);
    const fees = scaledAmount(row.fees) * scale;
    const otherCurrency = row.fee_currency && row.fee_currency !== row.currency ? row.fee_currency : undefined;
    const feeInGroup = otherCurrency ? 0n : fees;
    if (row.side === 'BUY') group.purchases += tradeValue + feeInGroup;
    else group.sales += tradeValue - feeInGroup;
    if (otherCurrency && fees) {
      const feesGroup = monthGroup(row.date, otherCurrency);
      feesGroup.foreignFees = (feesGroup.foreignFees ?? 0n) + fees;
    }
  }
  for (const row of payments) {
    if (!row.payment_date.startsWith(year + '-')) continue;
    monthGroup(row.payment_date, row.currency).dividends += scaledAmount(row.received_amount) * scale;
  }
  for (const row of entries) {
    if (!row.date.startsWith(year + '-')) continue;
    const incoming = row.to_portfolio_id === account || account === 'aggregated';
    const outgoing = row.from_portfolio_id === account || account === 'aggregated';
    if (row.kind === 'TRANSFER' && account === 'aggregated') continue;
    const kind = row.kind === 'DEPOSIT' && incoming ? 'deposits' : row.kind === 'WITHDRAWAL' && outgoing ? 'withdrawals' :
      row.kind === 'TRANSFER' && incoming ? 'transfersIn' : row.kind === 'TRANSFER' && outgoing ? 'transfersOut' : undefined;
    if (!kind) continue;
    const group = monthGroup(row.date, row.currency);
    group[kind] = (group[kind] ?? 0n) + scaledAmount(row.amount) * scale;
  }
  for (const row of conversions) {
    const origin = row.from_portfolio_id === account || account === 'aggregated';
    const destination = row.to_portfolio_id === account || account === 'aggregated';
    if (row.date.startsWith(year + '-')) {
      if (origin) {
        const group = monthGroup(row.date, row.from_currency);
        group.conversionsOut = (group.conversionsOut ?? 0n) + scaledAmount(row.from_amount) * scale;
        group.conversionFees = (group.conversionFees ?? 0n) + scaledAmount(row.fee) * scale;
      }
      if (destination) {
        const group = monthGroup(row.date, row.to_currency);
        group.conversionsIn = (group.conversionsIn ?? 0n) + scaledAmount(row.to_amount) * scale;
      }
    }
    if (row.reversal_date?.startsWith(year + '-')) {
      if (origin) {
        const group = monthGroup(row.reversal_date, row.from_currency);
        group.reversalIn = (group.reversalIn ?? 0n) + (scaledAmount(row.from_amount) + scaledAmount(row.fee)) * scale;
      }
      if (destination) {
        const group = monthGroup(row.reversal_date, row.to_currency);
        group.reversalOut = (group.reversalOut ?? 0n) + scaledAmount(row.to_amount) * scale;
      }
    }
  }
  for (const row of settlements) {
    if (!row.payment_date.startsWith(year + '-') || (account !== 'aggregated' && row.portfolio_id !== account)) continue;
    const group = monthGroup(row.payment_date, row.currency);
    group.splitPayments = (group.splitPayments ?? 0n) + scaledAmount(row.amount) * scale;
  }
  const totals = new Map<string, Amounts>();
  for (const row of groups.values()) {
    const total = totals.get(row.currency) ?? {purchases: 0n, sales: 0n, dividends: 0n};
    total.purchases += row.purchases;
    total.sales += row.sales;
    total.dividends += row.dividends;
    for (const kind of manualKinds) total[kind] = (total[kind] ?? 0n) + (row[kind] ?? 0n);
    totals.set(row.currency, total);
  }
  return {
    monthly: [...groups.values()].sort((a, b) => b.month.localeCompare(a.month) || a.currency.localeCompare(b.currency))
      .map(row => ({month: row.month, currency: row.currency, ...displayAmounts(row)})),
    annual: [...totals].sort(([a], [b]) => a.localeCompare(b))
      .map(([currency, total]) => ({currency, ...displayAmounts(total)})),
  };
}

export function monthlyCashMovements(trades: CashTrade[], payments: CashPayment[], year: number) {
  return cashMovementSummary(trades, payments, year).monthly.map(({manual, ...row}) => row);
}

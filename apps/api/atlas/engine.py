"""Trade-date positions. No cash/account return assumptions. Decimal throughout."""
from bisect import bisect_right
from collections import defaultdict
from datetime import date, timedelta
from dataclasses import dataclass
from decimal import Decimal
from .corporate_actions import FractionDisposal
from .trade_order import explicit_order, needs_review, precise_times, trade_groups

class IncompleteData(ValueError):
    pass


class AmbiguousTradeOrder(IncompleteData):
    pass


def fee_in_trade_currency(trade):
    if not trade.fees or (getattr(trade, 'fee_currency', None) or trade.currency) == trade.currency:
        return trade.fees
    rate = getattr(trade, 'fee_fx_rate', None)
    if rate is None or rate <= 0:
        raise IncompleteData(f'{trade.instrument_id}: falta o câmbio da comissão de {trade.date}.')
    return trade.fees * rate

def positions(transactions, as_of, *, splits=None):
    return next(position_snapshots(transactions, as_of, as_of, splits=splits))[1]


def position_snapshots(transactions, start, end, *, splits=None, reader=None):
    accounts = defaultdict(list)
    for trade in transactions:
        accounts[getattr(trade, 'portfolio_id', 'demo')].append(trade)
    readers = [reader(account, ledger, end, splits or {}) if reader else account_position_reader(ledger, end, splits=splits)
               for account, ledger in accounts.items()]
    day = start
    while day <= end:
        result = {}
        for read in readers:
            for symbol, position in read(day).items():
                combined = result.setdefault(symbol, {'quantity': Decimal(0), 'cost': Decimal(0),
                                                      'currency': position['currency']})
                if combined['currency'] != position['currency']:
                    raise ValueError('Moedas incompatíveis no mesmo listing')
                combined['quantity'] += position['quantity']
                combined['cost'] += position['cost']
        yield day, result
        day += timedelta(days=1)

def account_positions(transactions, as_of, *, splits=None):
    return account_position_reader(transactions, as_of, splits=splits)(as_of)


def account_position_reader(transactions, end, *, splits=None, on_sale=None, lots=None, checkpoint=None):
    result = {}
    events = splits or {}
    applied = defaultdict(int)
    if checkpoint:
        through, positions_at_close = checkpoint
        result = {symbol: row.copy() for symbol, row in positions_at_close.items()}
        for symbol in result:
            applied[symbol] = bisect_right(events.get(symbol, ()), through, key=lambda event: event[0])
    eligible = [trade for trade in transactions if trade.date <= end]
    groups = {(symbol, day): rows for (_, symbol, day), rows in trade_groups(eligible).items()}
    for (symbol, day), rows in groups.items():
        if needs_review(rows):
            raise AmbiguousTradeOrder(f'{symbol}: confirma a ordem das operações de {day} no histórico de Transações.')
    order = {(symbol, day): 'explicit' if explicit_order(rows) else 'time' if precise_times(rows) else 'id'
             for (symbol, day), rows in groups.items()}

    def apply_splits(symbol, through):
        schedule = events.get(symbol, ())
        index = applied[symbol]
        while index < len(schedule) and schedule[index][0] <= through:
            ratio = schedule[index][1]
            result[symbol]['quantity'] *= ratio
            if lots is not None:
                lots.apply_split(symbol, ratio, result[symbol]['quantity'])
            index += 1
        applied[symbol] = index

    def trade_order(trade):
        if isinstance(trade, FractionDisposal):
            return trade.date, trade.instrument_id, 0, None, trade.id
        mode = order[trade.instrument_id, trade.date]
        position = trade.day_order if mode == 'explicit' else trade.executed_at if mode == 'time' else None
        return trade.date, trade.instrument_id, 1, position, trade.id

    def apply_trade(t):
        p = result.setdefault(t.instrument_id, {'quantity': Decimal(0), 'cost': Decimal(0), 'currency': t.currency})
        apply_splits(t.instrument_id, t.date)
        if t.currency != p['currency']:
            raise ValueError('Moedas incompatíveis no mesmo listing')
        if t.side == 'BUY':
            fees = fee_in_trade_currency(t)
            p['quantity'] += t.quantity
            p['cost'] += t.quantity * t.price + fees
            if lots is not None:
                lots.purchase(t, fees)
        else:
            quantity = t.quantity
            if isinstance(t, FractionDisposal):
                confirmed = any(day == t.date and ratio < 1 for day, ratio in events.get(t.instrument_id, ()))
                quantity = p['quantity'] % 1
                if not confirmed or not quantity or abs(quantity - t.quantity) > Decimal('0.00000001'):
                    raise IncompleteData(f'{t.instrument_id}: a fração liquidada em {t.date} não coincide com o split e a posição registados.')
            if quantity > p['quantity']:
                raise ValueError('Venda excede posição disponível na data')
            remaining_cost = Decimal(0) if quantity == p['quantity'] else p['cost'] * (p['quantity'] - quantity) / p['quantity']
            if on_sale and not isinstance(t, FractionDisposal):
                on_sale(t, p['cost'] - remaining_cost)
            if lots is not None:
                lots.reduce(t.instrument_id, p['quantity'], p['quantity'] - quantity, remaining_cost)
            p['cost'] = remaining_cost
            p['quantity'] -= quantity
    ordered = sorted(eligible, key=trade_order)
    cursor = 0

    def read(as_of):
        nonlocal cursor
        while cursor < len(ordered) and ordered[cursor].date <= as_of:
            apply_trade(ordered[cursor])
            cursor += 1
        for symbol in result:
            apply_splits(symbol, as_of)
        return result

    return read


class PriceLookup:
    def __init__(self, bars):
        self.bars = sorted(bars, key=lambda row: row['date'])
        self.days = [row['date'] for row in self.bars]

    def at(self, day):
        index = bisect_right(self.days, day.isoformat()) - 1
        if index < 0:
            raise IncompleteData(f'Sem preço na data {day}')
        bar = self.bars[index]
        age = (day - date.fromisoformat(bar['date'])).days
        if age > 4:
            raise IncompleteData(f'Cotação demasiado antiga em {day}')
        return Decimal(str(bar['close'])), bar['date'], age > 0


def dated_value(bars, day):
    return PriceLookup(bars).at(day)

def position_close(lookup, symbol, day, splits):
    price, price_date, filled = lookup.at(day)
    if filled and any(date.fromisoformat(price_date) < split_day <= day for split_day, _ in splits.get(symbol, ())):
        raise IncompleteData(f'{symbol}: falta cotação após o split em {day}')
    return price, price_date, filled


@dataclass(frozen=True)
class FxQuote:
    pair: str
    rate: Decimal
    date: str
    carried: bool

    def convert(self, amount, target):
        return amount * self.rate if target == self.pair[3:] else amount / self.rate

    def details(self):
        return {'pair': self.pair, 'date': self.date, 'rate': str(self.rate), 'forward_filled': self.carried}


class FxLookup:
    pairs = {frozenset(('EUR', 'USD')): 'EURUSD', frozenset(('EUR', 'GBP')): 'EURGBP',
             frozenset(('USD', 'GBP')): 'USDGBP'}

    def __init__(self, rates=None):
        if not isinstance(rates, dict):
            rates = {'EURUSD': rates or []}
        self.series = {pair: PriceLookup(rows) for pair, rows in rates.items()}

    def quote(self, day, origin, target, *, exact=False):
        pair = self.pairs.get(frozenset((origin, target)))
        lookup = self.series.get(pair)
        if lookup is None:
            raise IncompleteData(f'Sem conversão de {origin} para {target} em {day}.')
        rate, stamp, carried = lookup.at(day)
        if not rate.is_finite() or rate <= 0 or (exact and carried):
            raise IncompleteData(f'Sem taxa cambial válida em {day}.')
        return FxQuote(pair, rate, stamp, carried)


def history(transactions, prices, start, end, currency='USD', fx=None, *, include_positions=False, splits=None, coverage=None,
            expected_missing=None, tracked_symbol=None, snapshots=position_snapshots):
    if not transactions:
        return []
    start = max(start, min(t.date for t in transactions))
    result = []
    splits = splits or {}
    expected_missing = expected_missing or {}
    lookups = {symbol: PriceLookup(bars) for symbol, bars in prices.items()}
    empty = PriceLookup([])
    fx_lookup = FxLookup(fx)
    for day, holdings in snapshots(transactions, start, end, splits=splits):
        value, carried, observed_close = Decimal(0), False, False
        dates = []
        snapshot = {}
        position_valuations = {}
        conversions = {}
        missing_prices = {}
        missing_sessions = []
        tracked_value = Decimal(0)
        fx_error = None
        for symbol,p in holdings.items():
            if not p['quantity']:
                continue
            try:
                price, price_date, fill = position_close(lookups.get(symbol, empty), symbol, day, splits)
            except IncompleteData as error:
                if coverage is None:
                    raise
                missing_prices[symbol] = str(error)
                continue
            local_amount = amount = p['quantity'] * price
            position_fx = None
            if p['currency'] != currency:
                try:
                    quote = fx_lookup.quote(day, p['currency'], currency)
                except IncompleteData as error:
                    if coverage is None:
                        raise
                    fx_error = str(error)
                    continue
                amount = quote.convert(amount, currency)
                dates.append(quote.date)
                carried |= quote.carried
                position_fx = quote.details()
                conversions[quote.pair] = position_fx
            value += amount
            if symbol == tracked_symbol:
                tracked_value = amount
            if coverage is not None or (include_positions and day == end):
                snapshot[symbol] = str(amount)
            if include_positions and day == end:
                position_valuations[symbol] = {
                    'price': str(price), 'price_date': price_date, 'price_forward_filled': fill,
                    'local_value': format(local_amount, 'f'), 'local_currency': p['currency'],
                    'value': format(amount, 'f'), 'currency': currency, 'fx': position_fx,
                }
            carried |= fill
            observed_close |= not fill
            dates.append(price_date)
            if fill and day in expected_missing.get(symbol, ()):
                missing_sessions.append(symbol)
        if coverage is not None:
            if day == end:
                coverage.update(missing_prices=missing_prices, fx_error=fx_error)
            if missing_prices or fx_error:
                continue
            coverage['last_complete'] = {'date': day.isoformat(), 'value': str(value), 'positions': snapshot,
                                         'forward_filled': carried}
        result.append({'date':day.isoformat(), 'value':str(value), 'currency':currency, 'forward_filled':carried,
                       'observed_close': observed_close, 'source_dates':dates})
        if missing_sessions:
            result[-1]['missing_sessions'] = sorted(missing_sessions)
        if tracked_symbol is not None:
            result[-1]['tracked_value'] = str(tracked_value)
        if conversions:
            result[-1]['fx'] = next(iter(conversions.values()))
            if len(conversions) > 1:
                result[-1]['fx_rates'] = list(conversions.values())
        if include_positions and day == end:
            result[-1]['positions'] = snapshot
            result[-1]['position_valuations'] = position_valuations
    return result

def valuation_components(transactions, prices, start, end, currency, fx=None, *, splits=None, include_positions=False,
                         expected_missing=None, snapshots=position_snapshots):
    splits = splits or {}
    lookups = {symbol: PriceLookup(bars) for symbol, bars in prices.items()}
    missing = PriceLookup([])
    fx_lookup = FxLookup(fx)
    previous, previous_day = {}, None
    rows = []
    carried = False
    expected_missing = expected_missing or {}

    def value(quantity, price, unit, day):
        nonlocal carried
        total = quantity * price
        if unit == currency:
            return total
        quote = fx_lookup.quote(day, unit, currency)
        carried |= quote.carried
        return quote.convert(total, currency)

    for day, holdings in snapshots(transactions, start, end, splits=splits):
        current = {symbol: (row['quantity'], row['currency']) for symbol, row in holdings.items() if row['quantity']}
        if previous_day is not None:
            price_effect = fx_effect = movement = opening = closing = Decimal(0)
            per_position = {}
            carried = False
            try:
                for symbol in sorted(previous.keys() | current.keys()):
                    old_quantity, unit = previous.get(symbol) or (Decimal(0), current[symbol][1])
                    new_quantity = current.get(symbol, (Decimal(0), unit))[0]
                    gaps = expected_missing.get(symbol, ())
                    if day in gaps or old_quantity and previous_day in gaps:
                        raise IncompleteData(f'{symbol}: sessão sem fecho observado.')
                    lookup = lookups.get(symbol, missing)
                    close, _, filled = position_close(lookup, symbol, day, splits)
                    carried |= filled
                    end_value = value(new_quantity, close, unit, day) if new_quantity else Decimal(0)
                    closing += end_value
                    if not old_quantity:
                        movement += end_value
                        if include_positions:
                            per_position[symbol] = {'price': '0', 'fx': '0', 'movements': str(end_value)}
                        continue
                    open_price, _, filled = position_close(lookup, symbol, previous_day, splits)
                    carried |= filled
                    base = value(old_quantity, open_price, unit, previous_day)
                    opening += base
                    for split_day, ratio in splits.get(symbol, ()):
                        if previous_day < split_day <= day:
                            old_quantity *= ratio
                    repriced = value(old_quantity, close, unit, previous_day)
                    converted = value(old_quantity, close, unit, day)
                    price_effect += repriced - base
                    fx_effect += converted - repriced
                    movement += end_value - converted
                    if include_positions:
                        per_position[symbol] = {'price': str(repriced - base), 'fx': str(converted - repriced),
                                                'movements': str(end_value - converted)}
            except IncompleteData as error:
                rows.append({'date': day.isoformat(), 'reason': str(error)})
            else:
                rows.append({'date': day.isoformat(), 'price': format(price_effect, 'f'), 'fx': format(fx_effect, 'f'),
                             'movements': format(movement, 'f'), 'total': format(closing - opening, 'f'),
                             'forward_filled': carried})
                if include_positions:
                    rows[-1]['positions'] = per_position
        previous, previous_day = current, day
    return rows


def end_of_day_twr_series(rows, transactions, currency, fx=None):
    """Chain daily returns for a securities-only ledger with no cash balance.

    Purchases contribute capital at the start of the day. Sale proceeds leave
    at the end of the day. Intraday cash-flow valuations are unavailable.
    """
    from collections import defaultdict
    from datetime import date

    if not rows or not transactions:
        return []
    first = date.fromisoformat(rows[0]['date'])
    last = date.fromisoformat(rows[-1]['date'])
    flows = defaultdict(lambda: [Decimal(0), Decimal(0)])
    fx_lookup = FxLookup(fx)
    try:
        for trade in transactions:
            if not first <= trade.date <= last:
                continue
            amount = trade.amount if isinstance(trade, FractionDisposal) else trade.price * trade.quantity
            index = 0 if trade.side == 'BUY' else 1
            fee = fee_in_trade_currency(trade)
            amount += fee if index == 0 else -fee
            if trade.currency != currency:
                amount = fx_lookup.quote(trade.date, trade.currency, currency).convert(amount, currency)
            if amount < 0:
                return []
            flows[trade.date][index] += amount
    except IncompleteData:
        return []

    previous = Decimal(0)
    factor = Decimal(1)
    series = []
    starts_mid_ledger = any(trade.date < first for trade in transactions)
    for index, row in enumerate(rows):
        current = Decimal(row['value'])
        if index == 0 and starts_mid_ledger:
            previous = current
            if current > 0:
                series.append({'date': row['date'], 'factor': str(factor)})
            continue
        inflow, outflow = flows[date.fromisoformat(row['date'])]
        opening = previous + inflow
        closing = current + outflow
        if opening > 0:
            factor *= closing / opening
        elif closing != 0:
            return []
        if opening > 0 or series:
            series.append({'date': row['date'], 'factor': str(factor)})
        previous = current
    return series

def end_of_day_twr(rows, transactions, currency, fx=None):
    series = end_of_day_twr_series(rows, transactions, currency, fx)
    return Decimal(series[-1]['factor']) - 1 if series else None

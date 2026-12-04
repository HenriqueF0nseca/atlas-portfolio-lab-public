"""Intraday valuation using observations shared by all active listings."""
from bisect import bisect_right
from datetime import datetime, timedelta
from decimal import Decimal

from .engine import positions, IncompleteData, AmbiguousTradeOrder


SAMPLED_MAX_AGE = timedelta(minutes=2)


class Observations:
    def __init__(self, rows):
        self.prices = {datetime.fromisoformat(row['date']): row['close'] for row in rows}
        self.stamps = sorted(self.prices)

    def price_at(self, instant, sampled):
        if not sampled:
            return self.prices.get(instant)
        index = bisect_right(self.stamps, instant)
        if not index:
            return None
        observed = self.stamps[index - 1]
        if observed.date() != instant.date() or instant - observed > SAMPLED_MAX_AGE:
            return None
        return self.prices[observed]


def portfolio_minutes(ledger, series, currency, fx=None, *, splits=None, sampled=False):
    indexed = {symbol: Observations(rows) for symbol, rows in series.items()}
    fx_index = Observations(fx or [])
    timestamps = sorted({stamp for observations in indexed.values() for stamp in observations.stamps})
    result = []
    skipped = 0
    for instant in timestamps:
        day = instant.date()
        missing_time = any(trade.date == day and not getattr(trade, 'executed_at', None) for trade in ledger)
        if missing_time:
            skipped += 1
            continue
        executed = [trade for trade in ledger if not getattr(trade, 'executed_at', None) or trade.executed_at <= instant]
        try:
            holdings = {symbol: position for symbol, position in positions(executed, day, splits=splits).items()
                        if position['quantity']}
        except AmbiguousTradeOrder:
            skipped += 1
            continue
        if not holdings:
            continue
        value = Decimal(0)
        complete = True
        for symbol, position in holdings.items():
            observations = indexed.get(symbol)
            price = observations.price_at(instant, sampled) if observations else None
            if price is None:
                complete = False
                break
            amount = position['quantity'] * Decimal(price)
            if position['currency'] != currency:
                if {position['currency'], currency} != {'USD', 'EUR'}:
                    raise IncompleteData('Conversão intradiária indisponível para esta moeda')
                rate = fx_index.price_at(instant, sampled)
                if rate is None or Decimal(rate) <= 0:
                    complete = False
                    break
                amount = amount / Decimal(rate) if currency == 'EUR' else amount * Decimal(rate)
            value += amount
        if complete:
            result.append({'date': instant.isoformat(), 'value': str(value)})
        else:
            skipped += 1
    return result, skipped

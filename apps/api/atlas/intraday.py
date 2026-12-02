"""Intraday valuation using observations shared by all active listings."""
from datetime import datetime
from decimal import Decimal

from .engine import positions, IncompleteData, AmbiguousTradeOrder


def portfolio_minutes(ledger, series, currency, fx=None, *, splits=None):
    indexed = {symbol: {row['date']: row['close'] for row in rows}
               for symbol, rows in series.items()}
    fx_index = {row['date']: row['close'] for row in fx or []}
    timestamps = sorted({stamp for rows in indexed.values() for stamp in rows})
    result = []
    skipped = 0
    for stamp in timestamps:
        instant = datetime.fromisoformat(stamp)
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
            price = indexed.get(symbol, {}).get(stamp)
            if price is None:
                complete = False
                break
            amount = position['quantity'] * Decimal(price)
            if position['currency'] != currency:
                if {position['currency'], currency} != {'USD', 'EUR'}:
                    raise IncompleteData('Conversão intradiária indisponível para esta moeda')
                rate = fx_index.get(stamp)
                if rate is None or Decimal(rate) <= 0:
                    complete = False
                    break
                amount = amount / Decimal(rate) if currency == 'EUR' else amount * Decimal(rate)
            value += amount
        if complete:
            result.append({'date': stamp, 'value': str(value)})
        else:
            skipped += 1
    return result, skipped

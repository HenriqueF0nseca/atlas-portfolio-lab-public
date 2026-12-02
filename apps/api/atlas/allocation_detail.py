from collections import defaultdict
from datetime import timedelta
from decimal import Decimal

from .engine import FxLookup, FxQuote, IncompleteData, positions
from .market_prices import optional_decimal


def exposure_by_account(ledger, symbol, day, splits, valuation, currency):
    grouped = defaultdict(list)
    for trade in ledger:
        grouped[trade.portfolio_id].append(trade)
    quantities = {account: positions(trades, day, splits=splits).get(symbol, {}).get('quantity', Decimal(0))
                  for account, trades in grouped.items()}
    total = sum(quantities.values(), Decimal(0))
    rows = []
    for account, quantity in sorted(quantities.items()):
        if not quantity:
            continue
        amount = None
        if valuation:
            amount = quantity * Decimal(valuation['price'])
            if valuation.get('fx'):
                fx = valuation['fx']
                quote = FxQuote(fx.get('pair', 'EURUSD'), Decimal(fx['rate']), fx.get('date', ''), False)
                amount = quote.convert(amount, currency)
        rows.append({'account': account, 'quantity': quantity, 'weight': quantity / total, 'value': amount})
    return rows


def weight_history(rows, start, end, *, components=(), symbol=None):
    by_date = {row['date']: row for row in rows}
    by_change = {row['date']: row for row in components if not row.get('reason')}
    data = []
    for offset in range((end - start).days + 1):
        stamp = (start + timedelta(days=offset)).isoformat()
        row = by_date.get(stamp)
        if not row or row.get('missing_sessions'):
            data.append({'date': stamp, 'weight': None, 'coverage': 'missing'})
            continue
        total = Decimal(row['value'])
        weight = Decimal(row['tracked_value']) / total if total > 0 else None
        previous = by_date.get((start + timedelta(days=offset - 1)).isoformat())
        effects = weight_change(previous, weight, by_change.get(stamp), symbol)
        data.append({'date': stamp, 'weight': weight, 'coverage': (
            'empty' if weight is None else 'carried' if row['forward_filled'] else 'complete'),
            'source_dates': sorted(set(row.get('source_dates', []))), 'effects': effects})
    return data


def weight_change(previous, weight, change, symbol):
    if not previous or weight is None or not change or previous.get('missing_sessions'):
        return None
    total = Decimal(previous['value'])
    if total <= 0:
        return None
    position = Decimal(previous['tracked_value'])
    old_weight = position / total
    baseline = old_weight
    tracked = change['positions'].get(symbol, {})
    effects = {}
    for field in ('price', 'fx', 'movements'):
        total += Decimal(change[field])
        position += Decimal(tracked.get(field, '0'))
        if total <= 0:
            return None
        new_weight = position / total
        effects[field] = new_weight - baseline
        baseline = new_weight
    return {**effects, 'change': weight - old_weight, 'unattributed': weight - baseline}


def allocation_cost_profile(valuation, profiles, as_of):
    total = sum((Decimal(row['value']) for row in valuation.values()), Decimal(0))
    if total <= 0:
        return {'total': None, 'largest': None, 'exchange_exposure': {}, 'funds': [], 'unknown_kind': []}
    exchange_exposure = defaultdict(Decimal)
    funds = []
    unknown_kind = []
    largest = max(valuation, key=lambda symbol: (Decimal(valuation[symbol]['value']), symbol))
    for symbol, row in sorted(valuation.items()):
        value = Decimal(row['value'])
        exchange_exposure[row['local_currency']] += value
        profile = profiles['profiles'].get(symbol, {})
        kind = (profile.get('kind') or profiles['listings'].get(symbol, {}).get('kind') or '').casefold()
        if not kind:
            unknown_kind.append(symbol)
        if kind != 'etf':
            continue
        expense = (profile.get('fund_terms') or {}).get('expense')
        percent = optional_decimal(expense.get('percent')) if expense else None
        estimated = (value * percent / 100 if percent is not None and 0 <= percent <= 100
                     and (not expense.get('effective_on') or expense['effective_on'] <= as_of.isoformat()) else None)
        funds.append({'instrument': symbol, 'value': value, 'expense': expense if estimated is not None else None,
                      'annual_estimate': estimated, 'fetched_at': profile.get('fetched_at'),
                      'observed_on': profile.get('observed_on'), 'stale': symbol in profiles['stale']})
    measured = [row for row in funds if row['annual_estimate'] is not None]
    return {'total': total, 'largest': {'instrument': largest, 'weight': Decimal(valuation[largest]['value']) / total},
            'exchange_exposure': {unit: {'value': value, 'weight': value / total}
                                  for unit, value in sorted(exchange_exposure.items())},
            'funds': funds, 'unknown_kind': unknown_kind,
            'fund_coverage': sum((row['value'] for row in measured), Decimal(0)),
            'fund_total': sum((row['value'] for row in funds), Decimal(0)),
            'annual_estimate': sum((row['annual_estimate'] for row in measured), Decimal(0)) if measured else None}


def contribution_report(daily, dividends, currency, fx, *, opening, closing, canonical=lambda symbol: symbol):
    fields = ('price', 'fx', 'movements', 'dividends')
    assets = defaultdict(lambda: dict.fromkeys(fields, Decimal(0)))
    missing = []
    carried = []
    for row in daily:
        if row.get('reason'):
            missing.append(row['date'])
            continue
        if row.get('forward_filled'):
            carried.append(row['date'])
        for symbol, contributions in row['positions'].items():
            for field, value in contributions.items():
                assets[symbol][field] += Decimal(value)
    unconverted = defaultdict(Decimal)
    lookup = FxLookup(fx)
    for payment in dividends:
        value = payment.received_amount
        if payment.currency != currency:
            try:
                quote = lookup.quote(payment.payment_date, payment.currency, currency)
                value = quote.convert(value, currency)
                if quote.carried:
                    carried.append(payment.payment_date.isoformat())
            except IncompleteData:
                unconverted[payment.currency] += value
                continue
        assets[canonical(payment.instrument_id)]['dividends'] += value
    for contribution in assets.values():
        contribution['total'] = sum(contribution.values(), Decimal(0))
    known = sum((row['total'] for row in assets.values()), Decimal(0))
    amounts = None if opening is None or closing is None or unconverted else (
        Decimal(closing) - Decimal(opening) + sum((row['dividends'] for row in assets.values()), Decimal(0)))
    return {'assets': dict(assets), 'known_total': known, 'observed_total': amounts,
            'unattributed': amounts - known if amounts is not None else None,
            'missing_dates': missing, 'carried_dates': sorted(set(carried)), 'unconverted_dividends': dict(unconverted)}

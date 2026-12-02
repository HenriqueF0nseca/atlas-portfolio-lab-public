from collections import defaultdict
from datetime import date, timedelta
from decimal import Decimal

from sqlalchemy import func

from .db import DividendPayment, Instrument
from .dividend_payment_routes import active_dividend_payments
from .engine import IncompleteData, PriceLookup, position_close
from .market_services import get_prices
from .provider import ProviderError


def recorded_dividend_growth(end, inception, payments):
    current_start = end - timedelta(days=364)
    previous_start = current_start - timedelta(days=365)
    previous_end = current_start - timedelta(days=1)
    complete = inception is not None and inception <= previous_start
    current, previous = defaultdict(Decimal), defaultdict(Decimal)
    for day, unit, net in payments:
        if current_start <= day <= end:
            current[unit] += net
        elif previous_start <= day <= previous_end:
            previous[unit] += net
    rows = []
    for unit in sorted(current.keys() | previous.keys()):
        received, baseline = current[unit], previous[unit]
        rows.append({'currency': unit, 'current_net': received, 'previous_net': baseline,
                     'growth': (received - baseline) / baseline if complete and baseline > 0 else None})
    return {'current_start': current_start, 'current_end': end, 'previous_start': previous_start,
            'previous_end': previous_end, 'inception': inception, 'complete': complete, 'rows': rows}


def dividend_yields(estimate, cost, market_value):
    return {'yield_on_cost': estimate / cost if cost is not None and cost > 0 else None,
            'current_yield': estimate / market_value if market_value is not None and market_value > 0 else None}


async def personal_dividend_metrics(db, pid, end, ledger, holdings, projections, exclusions, timeline, splits):
    payments = active_dividend_payments().where(DividendPayment.payment_date <= end)
    if pid != 'aggregated':
        payments = payments.where(DividendPayment.portfolio_id == pid)
    first_payment = db.scalar(payments.with_only_columns(func.min(DividendPayment.payment_date)))
    genesis = [trade.date for trade in ledger if trade.date <= end]
    if first_payment is not None:
        genesis.append(first_payment)
    recent = payments.where(DividendPayment.payment_date >= end - timedelta(days=729)).with_only_columns(
        DividendPayment.payment_date, DividendPayment.currency, DividendPayment.received_amount)
    growth = recorded_dividend_growth(end, min(genesis, default=None), db.execute(recent))

    by_listing = {row['instrument']: row for row in projections}
    yields = []
    for root, position in sorted(holdings.items()):
        quantity = position['quantity']
        if quantity <= 0:
            continue
        symbol = timeline.active(root, end)
        exclusion = exclusions.get(symbol)
        estimate = by_listing.get(symbol)
        if exclusion or not estimate:
            yields.append({'instrument': symbol, 'basis_issue': exclusion or 'no_estimate'})
            continue
        unit = estimate['currency']
        annual = Decimal(estimate['annual_estimate'])
        cost = position['cost'] if position['currency'] == unit else None
        listing = db.get(Instrument, symbol)
        market_value = price_date = source = market_issue = None
        stale = False
        if not listing or listing.currency != unit:
            market_issue = 'currency_mismatch' if listing else 'unavailable'
        else:
            try:
                start = end - timedelta(days=4)
                if symbol in timeline.previous:
                    start = max(start, timeline.previous[symbol].effective)
                prices = await get_prices(db, symbol, start, end)
                price, observed, _ = position_close(PriceLookup(prices['data']), root, end, splits)
                if any(day > date.fromisoformat(observed) for day in prices['coverage']['missing_sessions']):
                    raise IncompleteData('Falta o último fecho de mercado.')
                market_value, price_date, source, stale = quantity * price, observed, prices['source'], prices['stale']
            except (IncompleteData, ProviderError):
                market_issue = 'unavailable'
        yields.append({'instrument': symbol, 'currency': unit, 'annual_estimate': annual,
                       'cost': cost, 'cost_currency': position['currency'], 'market_value': market_value,
                       'market_currency': listing.currency if listing else None, 'market_date': price_date,
                       'market_source': source, 'market_stale': stale, 'market_issue': market_issue,
                       **dividend_yields(annual, cost, market_value)})
    return {'as_of': end, 'yields': yields, 'growth': growth}

"""Calculate estimated dividend entitlements from dated ledger positions."""
from collections import Counter, defaultdict, deque
from csv import DictWriter
from datetime import date, timedelta
from decimal import Decimal
from hashlib import sha256
import json
import re
from io import StringIO

from .engine import positions


COMPARABLE_GAPS = {'monthly': (20, 45), 'quarterly': (65, 115), 'semi-annual': (140, 225),
                   'annual': (270, 450), 'interim': (270, 450), 'final': (270, 450)}


def normalized_period(period):
    value = (period or '').strip().casefold()
    return 'semi-annual' if value == 'semi-annul' else value


def distribution_type(period):
    value = normalized_period(period)
    if value == 'special':
        return 'special'
    return 'regular' if value in COMPARABLE_GAPS else 'unknown'


def distribution_observations(distributions, start, end):
    totals = {}
    regular_dates = defaultdict(set)
    without_currency = 0
    for row in distributions:
        day = date.fromisoformat(row['date'])
        if not start <= day <= end:
            continue
        currency = row['currency']
        if not currency:
            without_currency += 1
            continue
        annual = totals.setdefault((day.year, currency), {'events': 0, 'missing_amounts': 0, 'amount': Decimal(0)})
        annual['events'] += 1
        amount = row['amount_per_share']
        if amount is None:
            annual['missing_amounts'] += 1
        else:
            annual['amount'] += Decimal(amount)
        if distribution_type(row.get('period')) == 'regular':
            regular_dates[currency].add(day)
    frequency = []
    for currency, dates in sorted(regular_dates.items()):
        days = sorted(dates)
        gaps = [(later - earlier).days for earlier, later in zip(days, days[1:])]
        frequency.append({'currency': currency, 'events': len(days), 'first': days[0].isoformat(), 'last': days[-1].isoformat(),
                          'min_gap': min(gaps, default=None), 'max_gap': max(gaps, default=None)})
    annual = [{'year': year, 'currency': currency, 'events': total['events'], 'missing_amounts': total['missing_amounts'],
               'amount_per_share': str(total['amount']) if total['events'] > total['missing_amounts'] else None}
              for (year, currency), total in sorted(totals.items(), key=lambda item: (-item[0][0], item[0][1]))]
    return {'from': start.isoformat(), 'through': end.isoformat(), 'annual': annual, 'frequency': frequency,
            'unclassified_currency': without_currency}


def declared_dividend_cuts(distributions):
    regular = defaultdict(list)
    for event in distributions:
        period = normalized_period(event.get('period'))
        if event['currency'] and period in COMPARABLE_GAPS:
            regular[event['currency'], period].append(event)
    cuts = {}
    for (currency, period), rows in regular.items():
        rows.sort(key=lambda event: event['date'])
        earliest, latest_gap = COMPARABLE_GAPS[period]
        for previous, latest in zip(rows, rows[1:]):
            current, before = latest.get('adjusted_per_share'), previous.get('adjusted_per_share')
            declared_at, previous_declared_at = latest.get('declared_at'), previous.get('declared_at')
            if current is None or before is None or not declared_at or not previous_declared_at:
                continue
            gap = (date.fromisoformat(latest['date']) - date.fromisoformat(previous['date'])).days
            if not earliest <= gap <= latest_gap or not previous_declared_at < declared_at <= latest['date']:
                continue
            if Decimal(current) < Decimal(before) and declared_at > cuts.get(currency, {}).get('declared_at', ''):
                cuts[currency] = {'currency': currency, 'period': latest['period'], 'declared_at': declared_at,
                                  'previous_declared_at': previous_declared_at, 'previous_per_share': before,
                                  'new_per_share': current}
    return [cuts[currency] for currency in sorted(cuts)]


def payment_duplicates(payments, limit=100):
    groups = defaultdict(deque)
    pairs = []
    for payment in sorted(payments, key=lambda row: (row['payment_date'], row['id'])):
        key = (payment['portfolio_id'], payment['instrument_id'], payment['currency'], Decimal(payment['received_amount']))
        day = date.fromisoformat(payment['payment_date'])
        previous = groups[key]
        while previous and (day - previous[0][0]).days > 7:
            previous.popleft()
        for _, earlier in previous:
            if len(pairs) == limit:
                return pairs, True
            pairs.append({'first': earlier, 'second': payment})
        previous.append((day, payment))
    return pairs, False


def dividend_payments_csv(payments, *, include_header=True):
    columns = ('id', 'portfolio_id', 'instrument_id', 'payment_date', 'currency', 'gross', 'withheld_tax',
               'received_amount', 'tax_status', 'origin')
    with StringIO(newline='') as output:
        writer = DictWriter(output, columns, extrasaction='ignore')
        if include_header:
            writer.writeheader()
        for row in payments:
            tax = row['withheld_tax']
            gross = None if tax is None else format(Decimal(row['received_amount']) + Decimal(tax), 'f')
            writer.writerow({**row, 'gross': gross, 'tax_status': 'unknown' if tax is None else 'recorded'})
        return output.getvalue()


def dividend_issuers(listings, identities):
    verified, by_isin = {}, defaultdict(set)
    for symbol, row in listings.items():
        cik = identities.get(symbol)
        kind = (row.get('type') or '').casefold()
        if cik and re.fullmatch(r'sec-cik:[1-9]\d*', cik) and not any(unit in kind for unit in ('etf', 'fund')):
            verified[symbol] = cik
            if row.get('isin'):
                by_isin[row['isin']].add(cik)
    output = {}
    for symbol, row in listings.items():
        isin = row.get('isin')
        matches = by_isin.get(isin, set())
        cik = verified.get(symbol) or (next(iter(matches)) if len(matches) == 1 else None)
        key = cik or ('isin:' + isin if isin else 'listing:' + symbol)
        output[symbol] = {'key': key, 'name': row.get('name') or symbol,
                          'source': 'CIK' if cik else 'ISIN' if isin else 'listing'}
    return output


def event_key(event):
    amount = event.get('amount_per_share')
    data = [event.get('date'), event['payment_date'], event['currency'],
            format(Decimal(amount).normalize(), 'f') if amount is not None else None, event.get('period')]
    return sha256(json.dumps(data, separators=(',', ':'), ensure_ascii=False).encode()).hexdigest()


def candidates_for_payment(payment, events):
    payment_date = date.fromisoformat(payment['payment_date'])
    candidates = []
    for event in events:
        reference = date.fromisoformat(event['payment_date'] or event['date'])
        if abs((payment_date - reference).days) <= 90:
            candidates.append({**event, 'event_key': event_key(event),
                               'same_date': payment['payment_date'] == event['payment_date'],
                               'same_currency': payment['currency'] == event['currency']})
    return sorted(candidates, key=lambda row: (not row['same_date'], not row['same_currency'],
                                                abs((payment_date - date.fromisoformat(row['payment_date'] or row['date'])).days)))


def payment_amounts(rows):
    totals = {}
    for row in rows:
        group = totals.setdefault(row['currency'], {'net': Decimal(0), 'known_tax': Decimal(0), 'missing_tax': 0})
        group['net'] += Decimal(row['received_amount'])
        if row['withheld_tax'] is None:
            group['missing_tax'] += 1
        else:
            group['known_tax'] += Decimal(row['withheld_tax'])
    return {currency: {**data, 'gross': data['net'] + data['known_tax'] if not data['missing_tax'] else None}
            for currency, data in sorted(totals.items())}


def dividend_events(ledger, symbol, rows, *, splits=None):
    events = []
    for row in rows:
        ex_date = date.fromisoformat(row['date'])
        position = positions(ledger, ex_date - timedelta(days=1), splits=splits).get(symbol)
        if not position or not position['quantity']:
            continue
        per_share = row['amount_per_share']
        quantity = position['quantity']
        for split_date, ratio in (splits or {}).get(symbol, ()):
            if split_date == ex_date:
                quantity *= ratio
        amount = Decimal(per_share) * quantity if per_share is not None else None
        events.append({**row, 'instrument': symbol, 'quantity': str(quantity), 'eligible_as_of': (ex_date - timedelta(days=1)).isoformat(),
                       'gross_estimate': str(amount) if amount is not None and row['currency'] else None})
    return events


def reconcile_dividends(events, payments, explicit=None):
    explicit = explicit or {}
    def key(event):
        return event['payment_date'], event['currency']

    counts = Counter(key(event) for event in events)
    by_key = defaultdict(list)
    by_event = defaultdict(list)
    event_counts = Counter(event_key(event) for event in events)
    for payment in payments:
        if payment['id'] in explicit:
            by_event[explicit[payment['id']]].append(payment)
        else:
            by_key[key(payment)].append(payment)
    matched_ids = set()
    comparisons = []
    for event in events:
        payment_key = key(event)
        matched = by_key[payment_key] if all(payment_key) and counts[payment_key] == 1 else []
        target = event_key(event)
        if event_counts[target] == 1:
            matched = matched + by_event[target]
        matched_ids.update(row['id'] for row in matched)
        amounts = payment_amounts(matched)
        equivalent = amounts.get(event['currency'])
        gross = equivalent['gross'] if equivalent else None
        estimated = event.get('gross_estimate')
        comparisons.append({**event, 'event_key': target, 'payment_ids': [row['id'] for row in matched],
                            'payment_records': [{key: row[key] for key in ('id', 'payment_date', 'portfolio_id') if key in row}
                                                for row in matched],
                            'received_amount': str(equivalent['net']) if equivalent else None,
                            'withheld_tax': str(equivalent['known_tax']) if equivalent and not equivalent['missing_tax'] else None,
                            'recorded_gross': str(gross) if gross is not None else None,
                            'gross_difference': str(gross - Decimal(estimated)) if gross is not None and estimated is not None else None,
                            'recorded_by_currency': {unit: {key: str(value) if isinstance(value, Decimal) else value for key, value in values.items()}
                                                     for unit, values in amounts.items()}})
    return comparisons, [row for row in payments if row['id'] not in matched_ids]


def monthly_dividends(events):
    totals = {}
    for row in events:
        if row['gross_estimate'] is None:
            continue
        # The calendar filters by ex-date across all listings, including
        # listings for which the provider has no payment date.
        month = totals.setdefault(row['date'][:7], {})
        currency = row['currency']
        month[currency] = month.get(currency, Decimal(0)) + Decimal(row['gross_estimate'])
    return {month: {currency: str(total) for currency, total in currencies.items()}
            for month, currencies in totals.items()}


def trailing_projection(symbol, quantity, distributions, *, changes=()):
    per_currency = {}
    suppressed_units = {row['currency'] for row in changes}
    for event in distributions:
        if (event.get('adjusted_per_share') is None or not event['currency'] or event['currency'] in suppressed_units
            or distribution_type(event.get('period')) == 'special'):
            continue
        currency = event['currency']
        per_currency[currency] = per_currency.get(currency, Decimal(0)) + Decimal(event['adjusted_per_share'])
    return [{'instrument': symbol, 'currency': currency, 'quantity': str(quantity),
             'trailing_per_share': str(amount), 'annual_estimate': str(quantity * amount)}
            for currency, amount in sorted(per_currency.items()) if amount > 0]


def dividend_totals(rows, amount_field):
    totals = {}
    for row in rows:
        currency = row['currency']
        totals[currency] = totals.get(currency, Decimal(0)) + Decimal(row[amount_field])
    return {currency: str(amount) for currency, amount in sorted(totals.items())}


def dividend_scenario(rows, excluded, years: int, growth: Decimal, reinvest_yield: Decimal):
    totals = dividend_totals((row for row in rows if row['instrument'] not in excluded), 'annual_estimate')
    amounts = {unit: Decimal(amount) for unit, amount in totals.items()}
    factor = 1 + (growth + reinvest_yield) / 100
    annual = []
    if amounts:
        for year in range(1, years + 1):
            annual.append({'year': year, 'totals': amounts})
            amounts = {unit: amount * factor for unit, amount in amounts.items()}
    return {'annual': annual, 'excluded': excluded, 'years': years,
            'growth_percent': growth, 'reinvestment_yield_percent': reinvest_yield}

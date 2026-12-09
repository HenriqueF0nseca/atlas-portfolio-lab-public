"""Validate and export daily provider observations."""
from csv import DictWriter
from datetime import date, timedelta
from decimal import Decimal, InvalidOperation
from io import StringIO
from re import fullmatch


def optional_decimal(value):
    try:
        result = Decimal(str(value))
    except InvalidOperation:
        return None
    return result if result.is_finite() else None


def daily_bar(row):
    close = optional_decimal(row.get('close'))
    adjusted = optional_decimal(row.get('adjusted_close'))
    if close is None or adjusted is None or close <= 0 or adjusted <= 0:
        raise ValueError('Invalid provider close')
    result = {'date': row['date'], 'close': format(close, 'f'), 'adjusted_close': format(adjusted, 'f')}
    currency = row.get('currency')
    if currency is not None:
        if not isinstance(currency, str) or not fullmatch(r'[A-Z]{3}', currency):
            raise ValueError('Invalid provider currency')
        result['currency'] = currency
    opening, high, low = (optional_decimal(row.get(field)) for field in ('open', 'high', 'low'))
    if opening is not None and high is not None and low is not None and 0 < low <= min(opening, close) <= max(opening, close) <= high:
        result.update(open=format(opening, 'f'), high=format(high, 'f'), low=format(low, 'f'))
    volume = optional_decimal(row.get('volume'))
    if volume is not None and volume >= 0:
        result['volume'] = format(volume, 'f')
    return result


def describe_price_coverage(coverage, *, access_limited=False, ticker_since=None):
    observed = date.fromisoformat(coverage['first']) if coverage['first'] else None
    requested = coverage['requested_start']
    if access_limited:
        status = 'provider_limited'
    elif coverage['partial']:
        status = 'partial_cache'
    elif observed is None:
        status = 'no_observations'
    elif ticker_since and requested < ticker_since <= observed:
        status = 'ticker_changed'
    elif (observed - requested).days > 7:
        status = 'unknown_start'
    else:
        status = 'observed'
    last = date.fromisoformat(coverage['last']) if coverage['last'] else None
    missing = coverage['missing_sessions']
    after_last = sum(day > last for day in missing) if last else 0
    return {**coverage, 'start_status': status, 'ticker_since': ticker_since,
            'missing_between': len(missing) - after_last, 'missing_after_last': after_last}


def price_ranges(result, end):
    rows = result['data']
    if not rows:
        return {'session': None, 'trailing': None}
    latest = rows[-1]
    session = {'date': latest['date'], 'low': latest.get('low'), 'high': latest.get('high')}
    start = end - timedelta(days=min(363, end.toordinal() - date.min.toordinal()))
    day_from, day_to = start.isoformat(), end.isoformat()
    window = [row for row in rows if day_from <= row['date'] <= day_to]
    complete_bars = [row for row in window if 'low' in row and 'high' in row]
    if len(complete_bars) < 2:
        return {'session': session, 'trailing': None}
    first, last = (date.fromisoformat(row['date']) for row in (complete_bars[0], complete_bars[-1]))
    coverage = result.get('coverage', {})
    requested = coverage.get('requested_start')
    partial = (not coverage or len(window) != len(complete_bars) or first - start > timedelta(days=7) or
               end - last > timedelta(days=7) or requested is not None and str(requested) > day_from or
               any(day_from <= str(day) <= day_to for day in coverage.get('missing_sessions', ())) or
               any(str(row['before']) > day_from and str(row['after']) < day_to
                   for row in coverage.get('gaps', ())))
    return {'session': session, 'trailing': {
        'low': str(min(Decimal(row['low']) for row in complete_bars)), 'high': str(max(Decimal(row['high']) for row in complete_bars)),
        'from': first.isoformat(), 'through': last.isoformat(), 'observations': len(complete_bars), 'partial': partial,
    }}


def price_series_csv(rows, *, currency, source, basis, stale):
    columns = ('date', 'price', 'currency', 'basis', 'source', 'stale_cache')
    field = 'adjusted_close' if basis == 'adjusted' else 'close'
    with StringIO(newline='') as output:
        writer = DictWriter(output, columns)
        writer.writeheader()
        for row in rows:
            writer.writerow({'date': row['date'], 'price': row[field], 'currency': currency, 'basis': basis,
                             'source': source, 'stale_cache': str(stale).lower()})
        return output.getvalue()

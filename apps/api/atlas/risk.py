"""Performance statistics for dated, coverage-aware portfolio series."""
from calendar import monthrange
from collections import defaultdict
from datetime import date, timedelta
from decimal import Decimal

MIN_VOLATILITY_SAMPLES = 20
MIN_BETA_SAMPLES = 60


def daily_index(rows, factors):
    valuations = {date.fromisoformat(row['date']): row for row in rows}
    returns = {date.fromisoformat(row['date']): Decimal(row['factor']) for row in factors}
    return valuations, returns


def monthly_returns(valuations, returns, start, end):
    return calendar_returns(valuations, returns, start, end, annual=False)


def annual_returns(valuations, returns, start, end):
    return calendar_returns(valuations, returns, start, end, annual=True)


def calendar_returns(valuations, returns, start, end, *, annual):
    def period(day):
        return day.replace(month=1 if annual else day.month, day=1)

    by_period = defaultdict(list)
    for day in sorted(returns):
        if start <= day <= end:
            by_period[period(day)].append(day)
    first = period(start)
    output = []
    accumulated_base = None
    accumulated_through = None
    gap = False
    while first <= end:
        last = first.replace(month=12, day=31) if annual else first.replace(day=monthrange(first.year, first.month)[1])
        days = by_period[first]
        row = {('year' if annual else 'month'): first.isoformat()[:4 if annual else 7], 'return': None, 'status': 'unavailable',
               'from': days[0] if days else None, 'through': days[-1] if days else None, 'reasons': [],
               'observations': len(days), 'accumulated': None}
        if days:
            lower, upper = max(start, first), min(end, last)
            previous = days[0] - timedelta(days=1) if days[0] > date.min else None
            anchor = returns.get(previous)
            reasons = []
            if lower > first or upper < last or days[0] > lower or days[-1] < upper:
                reasons.append('segment')
            if len(days) != (days[-1] - days[0]).days + 1 or any(
                day not in valuations or valuations[day].get('missing_sessions') for day in days
            ):
                reasons.append('missing')
            if anchor is None or anchor <= 0:
                reasons.append('baseline')
                anchor = returns[days[0]]
            if anchor > 0 and (previous in returns or len(days) >= 2):
                row['return'] = returns[days[-1]] / anchor - 1
                row['status'] = 'partial' if reasons else 'complete'
                if accumulated_base is None:
                    accumulated_base = anchor
                elif accumulated_through != previous:
                    gap = True
                if 'missing' in reasons:
                    gap = True
                if not gap:
                    row['accumulated'] = returns[days[-1]] / accumulated_base - 1
                accumulated_through = days[-1]
            row['reasons'] = reasons
        output.append(row)
        if last >= end:
            break
        first = last + timedelta(days=1)
    return output


def max_drawdown(returns):
    peak_date = peak = None
    best = None
    for day, factor in sorted(returns.items()):
        if peak is None or factor > peak:
            peak_date, peak = day, factor
        if best and best['recovered_at'] is None and factor >= best['peak_value']:
            best['recovered_at'] = day
        if peak <= 0:
            continue
        drop = factor / peak - 1
        if drop < 0 and (best is None or drop < best['drawdown']):
            best = {'drawdown': drop, 'peak': peak_date, 'trough': day, 'recovered_at': None, 'peak_value': peak}
    if best:
        del best['peak_value']
        return best
    return {'drawdown': Decimal(0), 'peak': None, 'trough': None, 'recovered_at': None}


def observed_returns(returns, dates, missing):
    result = []
    for previous, day in zip(dates, dates[1:]):
        span = (day - previous).days
        if span <= 7 and returns[previous] > 0 and not any(
            previous + timedelta(days=offset) in missing for offset in range(span + 1)
        ):
            result.append((previous, day, returns[day] / returns[previous] - 1))
    return result


def sample_statistics(samples, series_name, minimum):
    return {'series': series_name, 'samples': len(samples), 'minimum_samples': minimum,
            'from': samples[0][0] if samples else None, 'through': samples[-1][1] if samples else None}


def performance_risk(valuations, returns, start, end, benchmark=None, reference_missing=()):
    period = {day: value for day, value in returns.items() if start <= day <= end and value.is_finite()}
    days = sorted(period)
    missing = []
    if valuations:
        first, last = max(start, min(valuations)), min(end, max(valuations))
        for offset in range((last - first).days + 1):
            day = first + timedelta(days=offset)
            if day not in period or day not in valuations or valuations[day].get('missing_sessions'):
                missing.append(day)
    fresh = [day for day in days if valuations.get(day, {}).get('observed_close')]
    samples = observed_returns(period, fresh, set(missing))
    volatility = {**sample_statistics(samples, 'observed_sessions', MIN_VOLATILITY_SAMPLES), 'value': None}
    if len(samples) >= MIN_VOLATILITY_SAMPLES and not missing:
        mean = sum(row[2] for row in samples) / len(samples)
        volatility['value'] = (sum((row[2] - mean) ** 2 for row in samples) / (len(samples) - 1)).sqrt()

    beta = None
    if benchmark is not None:
        common = [day for day in fresh if day in benchmark]
        portfolio_samples = observed_returns(period, common, {*missing, *reference_missing})
        pairs = [(previous, day, value, benchmark[day] / benchmark[previous] - 1)
                 for previous, day, value in portfolio_samples if benchmark[previous] > 0]
        beta = {**sample_statistics(pairs, 'common_sessions', MIN_BETA_SAMPLES), 'value': None}
        if len(pairs) >= MIN_BETA_SAMPLES and not missing:
            portfolio_mean = sum(row[2] for row in pairs) / len(pairs)
            reference_mean = sum(row[3] for row in pairs) / len(pairs)
            variance = sum((row[3] - reference_mean) ** 2 for row in pairs)
            if variance > 0:
                beta['value'] = sum((row[2] - portfolio_mean) * (row[3] - reference_mean) for row in pairs) / variance
            else:
                beta['reason'] = 'flat_benchmark'

    return {'drawdown': max_drawdown(period) if len(days) >= 2 and any(value > 0 for value in period.values()) and not missing else None,
            'volatility': volatility, 'beta': beta, 'missing_dates': missing}

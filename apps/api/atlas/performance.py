"""Daily total-wealth performance and dated investor cash flows."""
from collections import defaultdict
from csv import DictWriter
from datetime import date, timedelta
from decimal import Decimal, localcontext
from io import StringIO

from .engine import FxLookup, IncompleteData

ZERO = Decimal(0)
ONE = Decimal(1)


def change_currency(amount, unit, target, day, fx_lookup):
    if not amount or unit == target:
        return amount
    return fx_lookup.quote(day, unit, target).convert(amount, target)


def external_legs(account, entries, conversions):
    for row in entries:
        if account == 'aggregated' and row.kind == 'TRANSFER':
            continue
        if row.from_portfolio_id and account in (row.from_portfolio_id, 'aggregated'):
            yield row.date, row.currency, -row.amount
        if row.to_portfolio_id and account in (row.to_portfolio_id, 'aggregated'):
            yield row.date, row.currency, row.amount
    if account != 'aggregated':
        for row in conversions:
            reversal_date = getattr(row, 'reversal_date', None)
            if row.from_portfolio_id == account:
                yield row.date, row.from_currency, -row.from_amount
                if reversal_date:
                    yield reversal_date, row.from_currency, row.from_amount
            if row.to_portfolio_id == account:
                yield row.date, row.to_currency, row.to_amount
                if reversal_date:
                    yield reversal_date, row.to_currency, -row.to_amount


def total_wealth(openings, legs, security_rows, start, end, currency, fx):
    balances = {key: row.amount for key, row in openings.items()}
    daily_movements = defaultdict(list)
    for key, day, amount in legs:
        if day < openings[key].date or day > end:
            continue
        if day < start:
            balances[key] += amount
        else:
            daily_movements[day].append((key, amount))

    securities = {date.fromisoformat(row['date']): row for row in security_rows}
    fx_lookup = FxLookup(fx)
    result = []
    day = start
    while day <= end:
        for key, amount in daily_movements[day]:
            balances[key] += amount
        cash = sum((change_currency(balance, unit, currency, day, fx_lookup)
                    for (_, unit), balance in balances.items()), ZERO)
        security = securities.get(day, {})
        assets = Decimal(security['value']) if security else ZERO
        provenance = {key: security[key] for key in ('forward_filled', 'source_dates', 'missing_sessions', 'fx', 'fx_rates',
                                                   'observed_close') if key in security}
        foreign = sorted({unit for (_, unit), balance in balances.items() if unit != currency and balance})
        if foreign:
            rates = [fx_lookup.quote(day, unit, currency) for unit in foreign]
            provenance['cash_fx'] = rates[0].details()
            if len(rates) > 1:
                provenance['cash_fx_rates'] = [rate.details() for rate in rates]
            provenance['source_dates'] = sorted(set(provenance.get('source_dates', ())) | {rate.date for rate in rates})
            provenance['forward_filled'] = provenance.get('forward_filled', False) or any(rate.carried for rate in rates)
            provenance['observed_close'] = provenance.get('observed_close', False) or any(not rate.carried for rate in rates)
        result.append({'date': day, 'value': cash + assets, 'cash': cash, 'securities': assets, **provenance})
        day += timedelta(days=1)
    return result


def valuation_csv(rows, currency, scope, source, *, stale=False):
    method = 'raw_close_and_cash_ledger' if scope == 'total' else 'raw_close'
    columns = ('date', 'value', 'currency', 'method', 'source', 'source_dates', 'forward_filled', 'missing_sessions',
               'fx_date', 'fx_rate', 'cash_fx_date', 'cash_fx_rate', 'stale_cache', 'fx_pair', 'cash_fx_pair',
               'fx_rates', 'cash_fx_rates')
    with StringIO(newline='') as output:
        writer = DictWriter(output, columns)
        writer.writeheader()
        for row in rows:
            fx, cash_fx = row.get('fx', {}), row.get('cash_fx', {})
            writer.writerow({'date': row['date'], 'value': format(Decimal(row['value']), 'f'), 'currency': currency,
                             'method': method, 'source': source, 'source_dates': '|'.join(sorted(set(row.get('source_dates', [])))),
                             'forward_filled': str(bool(row.get('forward_filled'))).lower(),
                             'missing_sessions': '|'.join(row.get('missing_sessions', [])),
                             'fx_date': fx.get('date'), 'fx_rate': fx.get('rate'), 'cash_fx_date': cash_fx.get('date'),
                             'cash_fx_rate': cash_fx.get('rate'), 'stale_cache': str(stale).lower(),
                             'fx_pair': fx.get('pair'), 'cash_fx_pair': cash_fx.get('pair'),
                             'fx_rates': '|'.join(f"{rate['pair']} {rate['date']} {rate['rate']}" for rate in row.get('fx_rates', ())),
                             'cash_fx_rates': '|'.join(f"{rate['pair']} {rate['date']} {rate['rate']}" for rate in row.get('cash_fx_rates', ()))})
        return output.getvalue()


def benchmark_values(prices, original, currency, fx):
    if original != currency and frozenset((original, currency)) not in FxLookup.pairs:
        raise IncompleteData(f'Sem conversão de {original} para {currency}.')
    rates = FxLookup(fx)
    values, missing_fx = [], []
    for row in prices:
        day = row['date']
        adjusted = Decimal(str(row['adjusted_close']))
        if not adjusted.is_finite() or adjusted <= 0:
            continue
        data = {'date': day, 'value': format(adjusted, 'f')}
        if original != currency:
            try:
                rate = rates.quote(date.fromisoformat(day), original, currency, exact=True)
            except IncompleteData:
                missing_fx.append(day)
                continue
            data.update(value=format(rate.convert(adjusted, currency), 'f'), fx_date=day, fx_rate=format(rate.rate, 'f'))
        values.append(data)
    return values, missing_fx


def weighted_time_return(wealth, flows):
    if not wealth:
        return []
    factor = ONE
    points = [{'date': wealth[0]['date'], 'factor': factor}]
    previous = wealth[0]['value']
    if previous < 0:
        return []
    for row in wealth[1:]:
        incoming, outgoing = flows.get(row['date'], (ZERO, ZERO))
        baseline = previous + incoming
        ending = row['value'] + outgoing
        if baseline < 0 or ending < 0 or (baseline == 0 and ending != 0):
            return []
        if baseline:
            factor *= ending / baseline
        points.append({'date': row['date'], 'factor': factor})
        previous = row['value']
    return points


def simple_return(wealth, flows, *, partial_period=False):
    if len(wealth) < 2:
        return {'rate': None, 'reason': 'São necessárias avaliações em pelo menos duas datas.'}
    if partial_period or any(row.get('missing_sessions') for row in wealth):
        return {'rate': None, 'reason': 'A cobertura do período está incompleta.'}
    if any(incoming or outgoing for incoming, outgoing in flows.values()):
        return {'rate': None, 'reason': 'Há fluxos externos no período. Consulte a TWR ou a XIRR.'}
    start, end = wealth[0]['value'], wealth[-1]['value']
    if start <= ZERO or end < ZERO:
        return {'rate': None, 'reason': 'O cálculo exige um valor inicial positivo e um valor final não negativo.'}
    return {'rate': end / start - ONE, 'reason': None}


def money_weighted_return(wealth, flows):
    if len(wealth) < 2:
        return {'rate': None, 'reason': 'São necessárias avaliações em pelo menos duas datas.', 'flows': []}
    start, end = wealth[0]['date'], wealth[-1]['date']
    amounts = defaultdict(lambda: ZERO)
    amounts[start] = -wealth[0]['value']
    amounts[end] = wealth[-1]['value']
    for day, (incoming, outgoing) in flows.items():
        if start < day <= end:
            amounts[day] += outgoing - incoming
    points = [(day, value) for day, value in sorted(amounts.items()) if value]
    reported = [{'date': day, 'amount': value} for day, value in points]
    if wealth[0].get('missing_sessions') or wealth[-1].get('missing_sessions'):
        return {'rate': None, 'reason': 'Falta uma avaliação inicial ou final com cobertura completa.', 'flows': reported}
    if wealth[0]['value'] < ZERO or wealth[-1]['value'] < ZERO:
        return {'rate': None, 'reason': 'A XIRR requer avaliações inicial e final não negativas.', 'flows': reported}
    return {**solve_xirr(points, start), 'flows': reported}


def solve_xirr(points, start):
    signs = [value > 0 for _, value in points]
    changes = sum(left != right for left, right in zip(signs, signs[1:]))
    if changes == 0:
        return {'rate': None, 'reason': 'O cálculo exige entradas e saídas de capital em datas distintas.'}
    if changes > 1:
        return {'rate': None, 'reason': 'Os fluxos admitem mais de uma solução possível para a XIRR.'}
    with localcontext() as context:
        context.prec = 38
        duration = [(Decimal((day - start).days) / 365, value) for day, value in points]

        def npv(log_factor):
            return sum((value * (-log_factor * years).exp() for years, value in duration), ZERO)

        lower, upper = Decimal(-16), Decimal(16)
        low_value, high_value = npv(lower), npv(upper)
        if (low_value > 0) == (high_value > 0):
            return {'rate': None, 'reason': 'A XIRR não tem uma solução estável no intervalo de cálculo.'}
        for _ in range(90):
            middle = (lower + upper) / 2
            current = npv(middle)
            if current == 0:
                return {'rate': middle.exp() - ONE, 'reason': None}
            if (current > 0) == (low_value > 0):
                lower = middle
            else:
                upper = middle
        return {'rate': ((lower + upper) / 2).exp() - ONE, 'reason': None}

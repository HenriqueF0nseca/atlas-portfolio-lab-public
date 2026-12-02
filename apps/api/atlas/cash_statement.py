from collections import defaultdict
from csv import DictWriter
from datetime import timedelta
from decimal import Decimal
from io import StringIO

from .cash import cash_movements


def statement_group(opening, observed, movements, start, end, kind):
    opening_day = opening.date if opening else None
    balance = opening_balance = None
    last_matched = None
    records, reconciliation = [], []
    closes_matched = False
    dates = {start, end, *movements, *observed}
    if opening_day:
        dates.add(opening_day)
    for day in sorted(dates):
        daily = movements.get(day, [])
        if day == opening_day:
            balance = opening.amount
        if day == start:
            opening_balance = balance
        if balance is not None:
            balance += sum((entry.amount for entry in daily), Decimal(0))

        difference = None
        statements = observed.get(day, [])
        if statements and balance is not None:
            review_from = last_matched + timedelta(days=1) if last_matched else opening_day
            differences = [row.amount - balance for row in statements]
            if all(value == 0 for value in differences):
                last_matched = day
                closes_matched = day == end
            elif day >= start:
                localized = len(statements) == len(daily) == 1 and review_from == day
                if localized:
                    difference = differences[0]
                reconciliation.extend({'date': day, 'difference': value, 'review_from': review_from,
                                       'movement_id': daily[0].source_id if localized else None}
                                      for value in differences if value)
        if day >= start:
            records.extend({'source_id': row.source_id, 'instrument_id': row.instrument_id, 'date': day,
                            'kind': row.kind, 'amount': row.amount, 'daily_balance': balance,
                            'difference': difference} for row in daily if not kind or row.kind == kind)

    status = ('difference' if reconciliation else 'missing_opening' if opening_balance is None else
              'reconciled' if closes_matched else 'calculated')
    return {'opening_balance': opening_balance, 'closing_balance': balance, 'status': status,
            'last_reconciled_date': last_matched, 'reconciliation': reconciliation, 'movements': records}


def cash_statement(checkpoints, trades, payments, entries, conversions, settlements, start, end, account=None, kind=None):
    openings, observed, movements = {}, defaultdict(lambda: defaultdict(list)), defaultdict(lambda: defaultdict(list))
    for checkpoint in checkpoints:
        if checkpoint.date > end:
            continue
        key = checkpoint.portfolio_id, checkpoint.currency
        if checkpoint.kind == 'OPENING':
            openings[key] = checkpoint
        else:
            observed[key][checkpoint.date].append(checkpoint)
    for movement in cash_movements(trades, payments, entries, conversions, settlements):
        if movement.day <= end:
            movements[movement.key][movement.day].append(movement)
    return [{'portfolio_id': pid, 'currency': currency,
             **statement_group(openings.get((pid, currency)), observed[(pid, currency)], movements[(pid, currency)], start, end, kind)}
            for pid, currency in sorted(openings.keys() | observed.keys() | movements.keys())
            if account in (None, 'aggregated', pid)]


def statement_csv(groups, start, end):
    columns = ('record', 'portfolio_id', 'currency', 'date', 'kind', 'source_id', 'instrument_id', 'amount',
               'daily_balance', 'difference', 'review_from', 'status', 'last_reconciled_date')
    with StringIO(newline='') as output:
        writer = DictWriter(output, columns, extrasaction='ignore')
        writer.writeheader()
        for group in groups:
            base = {field: group[field] for field in ('portfolio_id', 'currency', 'status')}
            writer.writerow({**base, 'record': 'OPENING', 'date': start, 'daily_balance': group['opening_balance']})
            writer.writerows({**base, **row, 'record': 'MOVEMENT'} for row in group['movements'])
            writer.writerows({**base, **row, 'record': 'RECONCILIATION', 'source_id': row['movement_id']}
                             for row in group['reconciliation'])
            writer.writerow({**base, 'record': 'CLOSING', 'date': end, 'daily_balance': group['closing_balance'],
                             'last_reconciled_date': group['last_reconciled_date']})
        return output.getvalue()

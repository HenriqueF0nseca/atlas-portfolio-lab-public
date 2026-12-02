from collections import defaultdict

from .corporate_actions import FractionDisposal


def trade_groups(ledger):
    groups = defaultdict(list)
    for row in ledger:
        if not isinstance(row, FractionDisposal):
            groups[getattr(row, 'portfolio_id', 'demo'), row.instrument_id, row.date].append(row)
    return groups


def explicit_order(rows):
    sequence = [getattr(row, 'day_order', None) for row in rows]
    return None not in sequence and len(sequence) == len(set(sequence))


def precise_times(rows):
    stamps = [getattr(row, 'executed_at', None) for row in rows]
    return None not in stamps and len(stamps) == len(set(stamps))


def needs_review(rows):
    return len({row.side for row in rows}) > 1 and not (explicit_order(rows) or precise_times(rows))

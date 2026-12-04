from datetime import timedelta
from decimal import Decimal

from sqlalchemy import select

from .db import Cache


REVISION_RETENTION = timedelta(days=90)
REVISION_LIMIT = 20


def _index_events(events):
    indexed = {}
    for row in events:
        identity = row.get('date'), row.get('currency')
        if all(identity):
            indexed[identity] = None if identity in indexed else row
    return indexed


def _compare_events(previous, current):
    if not previous or not current:
        return []
    changes = []
    for field in ('payment_date', 'amount_per_share'):
        before, after = previous.get(field), current.get(field)
        if before is None or after is None:
            continue
        if field == 'amount_per_share' and Decimal(before) == Decimal(after):
            continue
        if before != after:
            changes.append({'date': current['date'], 'currency': current['currency'],
                            'field': field, 'previous': before, 'current': after})
    return changes


def compare_dividend_observations(previous, current):
    previous_by_event = _index_events(previous)
    return [change for identity, row in _index_events(current).items()
            for change in _compare_events(previous_by_event.get(identity), row)]


def recent_dividend_revisions(revisions):
    unique = {}
    for change in sorted(revisions, key=lambda row: row['observed_at'], reverse=True):
        key = tuple(change[field] for field in ('instrument', 'source', 'date', 'currency', 'field',
                                                'previous', 'current', 'previous_observed_at'))
        unique.setdefault(key, change)
    return list(unique.values())[:REVISION_LIMIT]


def collect_dividend_revisions(snapshots, current, listing, source, now):
    remaining = _index_events(current)
    cutoff = (now - REVISION_RETENTION).isoformat()
    observed_at = now.isoformat()
    changes = []
    for snapshot in snapshots:
        if snapshot.payload.get('source') != source:
            continue
        changes.extend(row for row in snapshot.payload.get('revisions', []) if row['observed_at'] >= cutoff)
        for identity, prior in _index_events(snapshot.payload.get('data', [])).items():
            row = remaining.pop(identity, None)
            changes.extend({**change, 'instrument': listing, 'source': source, 'observed_at': observed_at,
                            'previous_observed_at': snapshot.fetched_at}
                           for change in _compare_events(prior, row))
    return recent_dividend_revisions(changes)


def dividend_snapshot_revisions(db, listing, source, current, now):
    snapshots = db.scalars(select(Cache)
                           .where(Cache.key.startswith(f'div-v2:{listing}:', autoescape=True),
                                  Cache.fetched_at >= (now - REVISION_RETENTION).isoformat(),
                                  Cache.fetched_at < now.isoformat())
                           .order_by(Cache.fetched_at.desc(), Cache.key)
                           .limit(12))
    return collect_dividend_revisions(snapshots, current, listing, source, now)

from datetime import datetime, timezone
from types import SimpleNamespace

from atlas.dividend_revisions import collect_dividend_revisions, compare_dividend_observations


def event(**changes):
    return {'date': '2026-03-02', 'currency': 'USD', 'payment_date': '2026-03-15',
            'amount_per_share': '0.50', 'record_date': None, **changes}


def test_compares_raw_amount_and_payment_date_and_ignores_formatting():
    previous = [event(), event(date='2026-01-02')]
    current = [event(payment_date='2026-03-16', amount_per_share='0.45', record_date='2026-03-03'),
               event(date='2026-01-02', amount_per_share='0.5000', adjusted_per_share='0.25')]
    assert compare_dividend_observations(previous, current) == [
        {'date': '2026-03-02', 'currency': 'USD', 'field': 'payment_date',
         'previous': '2026-03-15', 'current': '2026-03-16'},
        {'date': '2026-03-02', 'currency': 'USD', 'field': 'amount_per_share',
         'previous': '0.50', 'current': '0.45'},
    ]


def test_disappearing_rows_and_ambiguous_dates_cannot_be_compared():
    revised = event(amount_per_share='0.45')
    assert compare_dividend_observations([event()], []) == []
    assert compare_dividend_observations([event(), event(amount_per_share='0.10')], [revised]) == []
    assert compare_dividend_observations([event()], [revised, event()]) == []
    assert compare_dividend_observations([event(currency=None)], [event(currency=None, amount_per_share='0.45')]) == []


def test_uses_previous_comparable_snapshot_and_retains_observed_revision():
    def snapshot(day, data, source='EODHD', **payload):
        return SimpleNamespace(fetched_at=f'2026-03-{day:02d}T12:00:00+00:00',
                               payload={'data': data, 'source': source, **payload})

    now = datetime(2026, 3, 10, 12, tzinfo=timezone.utc)
    revised = event(amount_per_share='0.45')
    snapshots = [snapshot(9, [event(amount_per_share='0.99')], source='other'),
                 snapshot(8, [event(date='2026-01-02')]), snapshot(7, [event()]),
                 snapshot(6, [event(amount_per_share='0.75')])]
    revisions = collect_dividend_revisions(snapshots, [revised], 'TEST.US', 'EODHD', now)
    assert revisions == [{'date': '2026-03-02', 'currency': 'USD', 'instrument': 'TEST.US', 'source': 'EODHD',
                          'field': 'amount_per_share', 'previous': '0.50', 'current': '0.45',
                          'previous_observed_at': snapshots[2].fetched_at, 'observed_at': now.isoformat()}]
    latest = snapshot(10, [revised], revisions=revisions)
    assert collect_dividend_revisions([latest, *snapshots], [revised], 'TEST.US', 'EODHD',
                                      now.replace(day=11)) == revisions
    assert collect_dividend_revisions([latest], [], 'TEST.US', 'EODHD', now.replace(month=7)) == []

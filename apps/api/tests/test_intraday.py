from datetime import date
from decimal import Decimal
from types import SimpleNamespace
from atlas.intraday import portfolio_minutes


def trade():
    return SimpleNamespace(id='1', portfolio_id='demo', instrument_id='AMD.US',
                           date=date(2026, 1, 2), side='BUY', quantity=Decimal('2'),
                           price=Decimal('100'), fees=Decimal('0'), currency='USD')


def test_intraday_keeps_minutes_and_requires_matching_fx():
    series = {'AMD.US': [
        {'date': '2026-01-05T14:30:00+00:00', 'close': '120'},
        {'date': '2026-01-05T14:31:00+00:00', 'close': '121'},
    ]}
    fx = [{'date': '2026-01-05T14:30:00+00:00', 'close': '1.2'}]
    rows, skipped = portfolio_minutes([trade()], series, 'EUR', fx)
    assert len(rows) == 1 and skipped == 1
    assert Decimal(rows[0]['value']) == Decimal('200')
    usd, skipped = portfolio_minutes([trade()], series, 'USD')
    assert len(usd) == 2 and skipped == 0
    assert Decimal(usd[1]['value']) == Decimal('242')


def test_trade_day_is_excluded_without_execution_time():
    series = {'AMD.US': [{'date': '2026-01-02T14:30:00+00:00', 'close': '120'}]}
    assert portfolio_minutes([trade()], series, 'USD') == ([], 1)


def test_intraday_includes_a_timed_trade_only_after_execution():
    from datetime import datetime
    item = trade()
    item.executed_at = datetime.fromisoformat('2026-01-02T14:31:30+00:00')
    prices = [{'date': '2026-01-02T14:31:00+00:00', 'close': '120'},
              {'date': '2026-01-02T14:32:00+00:00', 'close': '121'}]
    rows, skipped = portfolio_minutes([item], {'AMD.US': prices}, 'USD')
    assert skipped == 0
    assert rows == [{'date': '2026-01-02T14:32:00+00:00', 'value': '242'}]

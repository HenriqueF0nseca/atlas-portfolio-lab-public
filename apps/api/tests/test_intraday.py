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


def test_sampled_portfolio_uses_recent_past_prices_and_fx_only():
    european = trade()
    european.id, european.instrument_id, european.currency = '2', 'OTHER.XETRA', 'EUR'
    series = {
        'AMD.US': [{'date': '2026-01-05T14:30:15+00:00', 'close': '120'},
                   {'date': '2026-01-05T14:32:31+00:00', 'close': '130'}],
        'OTHER.XETRA': [{'date': '2026-01-05T14:30:30+00:00', 'close': '50'},
                        {'date': '2026-01-05T14:32:01+00:00', 'close': '52'}],
    }
    fx = [{'date': '2026-01-05T14:29:59+00:00', 'close': '1.2'},
          {'date': '2026-01-05T14:32:10+00:00', 'close': '1.25'}]
    assert portfolio_minutes([trade(), european], series, 'EUR', fx) == ([], 4)
    rows, skipped = portfolio_minutes([trade(), european], series, 'EUR', fx, sampled=True)
    assert rows == [{'date': '2026-01-05T14:30:30+00:00', 'value': '300'},
                    {'date': '2026-01-05T14:32:31+00:00', 'value': '312'}]
    assert skipped == 2


def test_sampled_portfolio_never_carries_over_a_day_boundary():
    series = {'AMD.US': [{'date': '2026-01-06T00:00:15+00:00', 'close': '120'}]}
    fx = [{'date': '2026-01-05T23:59:59+00:00', 'close': '1.2'}]
    assert portfolio_minutes([trade()], series, 'EUR', fx, sampled=True) == ([], 1)

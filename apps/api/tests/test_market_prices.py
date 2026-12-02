from datetime import date

from atlas.market_prices import daily_bar, price_ranges


def test_price_ranges_preserve_raw_extremes_dates_and_incomplete_coverage():
    def bar(day, low, high):
        return daily_bar({'date': day, 'open': '10', 'close': '10', 'adjusted_close': '8', 'low': low, 'high': high})

    rows = [
        bar('2025-02-01', '1', '100'),
        bar('2025-08-22', '7.123456789', '12.123456789'),
        bar('2026-07-31', '8.1', '11.2'),
        bar('2026-08-03', '11.1', '9.2'),
    ]
    ranges = price_ranges({'data': rows, 'coverage': {'requested_start': date(2025, 2, 1),
                                                     'missing_sessions': [date(2026, 7, 30)]}}, date(2026, 8, 3))
    assert ranges['session'] == {'date': '2026-08-03', 'low': None, 'high': None}
    assert ranges['trailing'] == {
        'low': '7.123456789', 'high': '12.123456789', 'from': '2025-08-22', 'through': '2026-07-31',
        'observations': 2, 'partial': True,
    }
    complete = price_ranges({'data': rows[:-1], 'coverage': {'requested_start': date(2025, 2, 1)}},
                            date(2026, 7, 31))
    assert complete['session'] == {'date': '2026-07-31', 'low': '8.1', 'high': '11.2'}
    assert price_ranges({'data': rows[-1:]}, date(2026, 8, 3))['trailing'] is None

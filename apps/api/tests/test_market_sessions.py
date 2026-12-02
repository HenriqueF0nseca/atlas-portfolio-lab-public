from datetime import date, datetime
from atlas.market_sessions import market_session, missing_sessions, valuation_cutoff, valid_session_close


def at(stamp):
    return datetime.fromisoformat(stamp + '+00:00')


def test_lse_session_checks_holiday_half_day_and_dst_before_use():
    assert market_session('VWRL.LSE', at('2026-12-25T15:00:00'))['status'] == 'holiday'
    half = valuation_cutoff('VWRL.LSE', date(2026, 12, 24))
    assert half['scheduled_at'] == at('2026-12-24T12:30:00') and half['shortened']
    assert valuation_cutoff('VWRL.LSE', date(2026, 3, 27))['scheduled_at'] == at('2026-03-27T16:30:00')
    assert valuation_cutoff('VWRL.LSE', date(2026, 3, 30))['scheduled_at'] == at('2026-03-30T15:30:00')
    assert valid_session_close('VWRL.LSE', date(2026, 3, 30), at('2026-03-30T15:35:00'))
    assert not valid_session_close('VWRL.LSE', date(2026, 3, 30), at('2026-03-31T15:35:00'))
    assert valid_session_close('TEST.OTHER', date(2026, 3, 30), at('2026-03-30T15:35:00')) is None


def test_weekend_retains_friday_close_and_uses_shortened_session():
    stamp = at('2026-11-27T18:00:00')
    closed = market_session('AMD.US', at('2026-11-28T18:00:00'), stamp)
    assert closed['status'] == 'weekend'
    assert closed['previous_close'] == stamp
    assert closed['quote_state'] == 'at_close'
    assert market_session('AMD.US', at('2026-11-26T18:00:00'))['status'] == 'holiday'
    session = market_session('AMD.US', at('2026-11-27T17:20:00'), at('2026-11-27T16:50:00'))
    assert session['status'] == 'open' and session['shortened'] and session['quote_state'] == 'delayed'


def test_missing_sessions_skip_weekends_and_holidays():
    days = [date(2026, 11, 25), date(2026, 11, 30)]
    dates = missing_sessions('AMD.US', days, days[0], days[-1], at('2026-12-01T10:00:00'))
    assert dates == [date(2026, 11, 27)]
    xetra = market_session('SAP.XETRA', at('2026-12-30T13:30:00'))
    assert xetra['status'] == 'closed' and xetra['shortened']
    assert market_session('EURUSD.FOREX', at('2026-11-27T17:00:00'))['status'] == 'unknown'


def test_valuation_cutoff_uses_each_observation_market_and_shortened_session():
    day = date(2026, 11, 27)
    us = valuation_cutoff('AMD.US', day)
    xetra = valuation_cutoff('SAP.XETRA', day)
    assert us['scheduled_at'].isoformat() == '2026-11-27T13:00:00-05:00'
    assert us['shortened'] is True and us['timezone'] == 'America/New_York'
    assert xetra['scheduled_at'].isoformat() == '2026-11-27T17:30:00+01:00'
    assert us['scheduled_at'] != xetra['scheduled_at']
    assert valuation_cutoff('EURUSD.FOREX', day) is None
    assert valuation_cutoff('AMD.US', date(2026, 11, 28)) is None


def test_published_2028_calendars_keep_holidays_and_short_sessions_separate():
    juneteenth = at('2028-06-19T15:00:00')
    assert market_session('AMD.US', juneteenth)['status'] == 'holiday'
    assert market_session('SAP.XETRA', juneteenth)['status'] == 'open'
    assert market_session('VWRL.LSE', juneteenth)['status'] == 'open'
    early_july = valuation_cutoff('AMD.US', date(2028, 7, 3))
    assert early_july['scheduled_at'] == at('2028-07-03T17:00:00') and early_july['shortened']
    last_london = valuation_cutoff('VWRL.LSE', date(2028, 12, 29))
    assert last_london['scheduled_at'] == at('2028-12-29T12:30:00') and last_london['shortened']
    assert market_session('SAP.XETRA', at('2027-12-30T16:00:00'))['status'] == 'unknown'

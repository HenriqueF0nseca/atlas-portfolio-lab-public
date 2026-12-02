from datetime import date, timedelta
from decimal import Decimal as D

from atlas.performance import weighted_time_return
from atlas.risk import annual_returns, max_drawdown, monthly_returns, performance_risk


def test_full_month_without_trades_and_deposit_in_closing_wealth():
    opening = date(2026, 1, 31)
    days = [opening + timedelta(days=offset) for offset in range(29)]
    wealth = [{'date': day, 'value': D('1000') if day < days[10] else D('1200')} for day in days]
    factors = {row['date']: row['factor'] for row in weighted_time_return(wealth, {days[10]: (D(200), D(0))})}
    valuations = {day: {} for day in days}
    [month] = monthly_returns(valuations, factors, days[1], days[-1])
    assert month['status'] == 'complete' and month['return'] == 0
    [partial] = monthly_returns(valuations, factors, days[2], days[-2])
    assert partial['status'] == 'partial' and partial['reasons'] == ['segment']


def test_drawdown_recovery_and_known_missing_observation():
    start = date(2026, 1, 1)
    days = [start + timedelta(days=offset) for offset in range(5)]
    factors = dict(zip(days, map(D, ['1', '1.2', '0.9', '1.1', '1.2'])))
    assert max_drawdown(factors) == {'drawdown': D('-0.25'), 'peak': days[1], 'trough': days[2], 'recovered_at': days[4]}
    valuations = {day: {'observed_close': True} for day in days if day != days[2]}
    report = performance_risk(valuations, factors, days[0], days[-1])
    assert report['drawdown'] is None and report['missing_dates'] == [days[2]]
    assert report['volatility']['samples'] == 2
    complete = performance_risk({day: {'observed_close': True} for day in days},
                                dict.fromkeys(days, D(1)), days[0], days[-1])
    assert complete['drawdown']['drawdown'] == 0


def test_annual_returns_chain_precise_periods_and_stop_accumulating_after_a_gap():
    start = date(2024, 12, 31)
    end = date(2026, 1, 2)
    calendar = [start + timedelta(days=offset) for offset in range((end - start).days + 1)]
    factors = {day: D('1.034567891') if day.year == 2025 else D('1.06813579') for day in calendar}
    factors[start] = D(1)
    valuations = {day: {} for day in calendar}
    first, second = annual_returns(valuations, factors, start + timedelta(days=1), end)
    assert (first['year'], first['status'], first['observations'], first['return'], first['accumulated']) == (
        '2025', 'complete', 365, D('.034567891'), D('.034567891'),
    )
    assert second['status'] == 'partial' and second['accumulated'] == D('.06813579')
    del valuations[date(2025, 9, 10)]
    first, second = annual_returns(valuations, factors, start + timedelta(days=1), end)
    assert first['status'] == 'partial' and first['accumulated'] is None and second['accumulated'] is None


def test_observed_volatility_and_beta_with_compatible_non_constant_reference():
    start = date(2026, 1, 1)
    days = [start + timedelta(days=offset) for offset in range(61)]
    portfolio, reference = D(1), D(1)
    valuations, factors, benchmark = {}, {}, {}
    for index, day in enumerate(days):
        valuations[day] = {'observed_close': True}
        factors[day], benchmark[day] = portfolio, reference
        gain = D('.01') if index % 2 == 0 else D('-.01')
        reference *= 1 + gain
        portfolio *= 1 + 2 * gain
    report = performance_risk(valuations, factors, days[0], days[-1], benchmark)
    expected = (D(60) * D('.02') ** 2 / D(59)).sqrt()
    assert report['volatility']['samples'] == 60
    assert abs(report['volatility']['value'] - expected) < D('1e-23')
    assert report['beta']['samples'] == 60
    assert abs(report['beta']['value'] - D(2)) < D('1e-23')
    short = performance_risk(valuations, factors, days[0], days[10], benchmark)
    assert short['volatility']['value'] is None and short['beta']['value'] is None
    del benchmark[days[30]]
    incomplete = performance_risk(valuations, factors, days[0], days[-1], benchmark, [days[30]])
    assert incomplete['beta']['samples'] == 58 and incomplete['beta']['value'] is None

from datetime import date, timedelta
from decimal import Decimal as D
from types import SimpleNamespace

from atlas.performance import benchmark_values, external_legs, money_weighted_return, simple_return, total_wealth, weighted_time_return


def test_cash_deposit_is_neutral_and_dividend_counts_as_performance():
    start = date(2026, 1, 5)
    deposit, dividend = start + timedelta(days=1), start + timedelta(days=2)
    account = ('test', 'USD')
    openings = {account: SimpleNamespace(date=start, amount=D('1000'))}
    cash = [(account, deposit, D('200')), (account, dividend, D('12'))]
    wealth = total_wealth(openings, cash, [], start, dividend, 'USD', [])
    flows = {deposit: (D('200'), D(0))}
    factors = weighted_time_return(wealth, flows)
    assert [row['factor'] for row in factors] == [D(1), D(1), D('1.01')]
    assert [row['cash'] for row in wealth] == [D('1000'), D('1200'), D('1212')]


def test_exchange_transfer_is_external_only_to_the_individual_account():
    day = date(2026, 1, 5)
    conversion = SimpleNamespace(date=day, from_portfolio_id='one', to_portfolio_id='two',
                                 from_currency='USD', from_amount=D('100'), to_currency='EUR', to_amount=D('90'), fee=D('1'))
    assert list(external_legs('aggregated', [], [conversion])) == []
    assert list(external_legs('one', [], [conversion])) == [(day, 'USD', D('-100'))]
    assert list(external_legs('two', [], [conversion])) == [(day, 'EUR', D('90'))]


def test_wealth_uses_both_gbp_pairs_and_preserves_reference_dates():
    day = date(2026, 7, 14)
    openings = {('demo', 'USD'): SimpleNamespace(date=day, amount=D(250)),
                ('demo', 'EUR'): SimpleNamespace(date=day, amount=D(100))}
    fx = {'EURGBP': [{'date': '2026-07-14', 'close': '0.9'}],
          'USDGBP': [{'date': '2026-07-13', 'close': '0.64'}]}
    [row] = total_wealth(openings, [], [], day, day, 'GBP', fx)
    assert row['value'] == D(250)
    assert row['forward_filled']
    assert row['source_dates'] == ['2026-07-13', '2026-07-14']
    assert [quote['pair'] for quote in row['cash_fx_rates']] == ['EURGBP', 'USDGBP']


def test_xirr_matches_known_one_year_returns_and_declines_possible_multiple_roots():
    start = date(2025, 1, 1)
    mid, end = start + timedelta(days=365), start + timedelta(days=730)
    one_year = [{'date': start, 'value': D('1000')}, {'date': mid, 'value': D('1100')}]
    assert abs(money_weighted_return(one_year, {})['rate'] - D('.1')) < D('1e-20')
    two_years = one_year[:1] + [{'date': end, 'value': D('1320')}]
    flows = {mid: (D(0), D('10')), end: (D('110'), D(0))}
    simple = [{'date': start, 'value': D('1000')}, {'date': end, 'value': D('1210')}]
    assert abs(money_weighted_return(simple, {})['rate'] - D('.1')) < D('1e-20')
    result = money_weighted_return(two_years, flows)
    assert result['rate'] is not None
    assert result['flows'] == [
        {'date': start, 'amount': D('-1000')},
        {'date': mid, 'amount': D('10')},
        {'date': end, 'amount': D('1210')},
    ]
    ambiguous = [{'date': start, 'value': D('100')}, {'date': end, 'value': D(0)}]
    assert money_weighted_return(ambiguous, {mid: (D(0), D('230')), end: (D('132'), D(0))})['rate'] is None


def test_benchmark_converts_adjusted_prices_using_only_same_date_fx():
    bars = [
        {'date': '2026-01-02', 'close': '245', 'adjusted_close': '240'},
        {'date': '2026-01-05', 'close': '270', 'adjusted_close': '260'},
        {'date': '2026-01-06', 'close': '280', 'adjusted_close': '265'},
    ]
    fx = [{'date': '2026-01-02', 'close': '1.2'}, {'date': '2026-01-05', 'close': '1.3'}]
    rows, missing = benchmark_values(bars, 'USD', 'EUR', fx)
    assert [D(row['value']) for row in rows] == [D(200), D(200)]
    assert [row['fx_date'] for row in rows] == ['2026-01-02', '2026-01-05']
    assert missing == ['2026-01-06']


def test_simple_and_flow_weighted_returns_distinguish_deposits_and_withdrawals_on_one_day():
    first = date(2026, 1, 5)
    movement = first + timedelta(days=1)
    last = first + timedelta(days=365)
    start = {'date': first, 'value': D(100)}
    end = {'date': last, 'value': D(143)}
    flows = {movement: (D(50), D(20))}
    wealth = [start, {'date': movement, 'value': D(130)}, end]
    assert simple_return([start, {**end, 'value': D(110)}], {}) == {'rate': D('.1'), 'reason': None}
    assert simple_return(wealth, flows)['rate'] is None
    assert simple_return(wealth, {}, partial_period=True)['rate'] is None
    assert weighted_time_return(wealth, flows)[1]['factor'] == D(1)
    assert money_weighted_return(wealth, flows)['flows'][1] == {'date': movement, 'amount': D(-30)}
    assert money_weighted_return([start, {**end, 'missing_sessions': ['AMD.US']}], {})['rate'] is None
    negative_start = {**start, 'value': D(-1)}
    assert simple_return([negative_start, end], {})['rate'] is None
    assert weighted_time_return([negative_start, end], {}) == []
    assert money_weighted_return([negative_start, end], {})['rate'] is None

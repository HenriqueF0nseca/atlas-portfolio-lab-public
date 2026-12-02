from datetime import date
from decimal import Decimal
from types import SimpleNamespace

from atlas.allocation_detail import allocation_cost_profile, contribution_report, exposure_by_account, weight_history


def test_exposure_keeps_each_account_and_the_same_dated_fx():
    day = date(2026, 1, 2)
    ledger = [SimpleNamespace(portfolio_id=account, instrument_id='TEST.US', date=day, side='BUY',
                             quantity=Decimal(quantity), price=Decimal(100), fees=Decimal(0), currency='USD',
                             id=account) for account, quantity in [('a', '1'), ('b', '3')]]
    valuation = {'price': '120', 'fx': {'rate': '1.2'}}
    rows = exposure_by_account(ledger, 'TEST.US', day, {}, valuation, 'EUR')
    assert [(row['account'], row['weight'], row['value']) for row in rows] == [
        ('a', Decimal('.25'), Decimal(100)), ('b', Decimal('.75'), Decimal(300)),
    ]
    assert exposure_by_account(ledger, 'TEST.US', day, {}, None, 'EUR')[0]['value'] is None


def test_weight_gaps_keep_the_date_and_never_divide_by_a_partial_total():
    rows = [
        {'date': '2026-01-02', 'value': '200', 'tracked_value': '50', 'forward_filled': False},
        {'date': '2026-01-03', 'value': '200', 'tracked_value': '50', 'forward_filled': True},
        {'date': '2026-01-04', 'value': '200', 'tracked_value': '50', 'missing_sessions': ['B.US']},
    ]
    weights = weight_history(rows, date(2026, 1, 2), date(2026, 1, 5))
    assert [row['weight'] for row in weights] == [Decimal('.25'), Decimal('.25'), None, None]
    assert [row['coverage'] for row in weights] == ['complete', 'carried', 'missing', 'missing']


def test_weight_change_attributes_price_fx_and_trades_without_crossing_a_gap():
    rows = [
        {'date': '2026-01-02', 'value': '100', 'tracked_value': '40', 'forward_filled': False},
        {'date': '2026-01-03', 'value': '180', 'tracked_value': '90', 'forward_filled': False,
         'source_dates': ['2026-01-03']},
        {'date': '2026-01-05', 'value': '180', 'tracked_value': '90', 'forward_filled': True},
    ]
    components = [
        {'date': '2026-01-03', 'price': '20', 'fx': '30', 'movements': '30',
         'positions': {'A.US': {'price': '20', 'fx': '0', 'movements': '30'}}},
        {'date': '2026-01-05', 'price': '0', 'fx': '0', 'movements': '0', 'positions': {}},
    ]
    result = weight_history(rows, date(2026, 1, 2), date(2026, 1, 5), components=components, symbol='A.US')
    assert result[0]['effects'] is None and 'effects' not in result[2] and result[3]['effects'] is None
    assert result[1]['source_dates'] == ['2026-01-03']
    assert result[1]['effects'] == {'price': Decimal('.1'), 'fx': Decimal('-.1'), 'movements': Decimal('.1'),
                                    'change': Decimal('.1'), 'unattributed': Decimal(0)}


def test_allocation_costs_use_evaluated_weights_and_report_missing_etf_rates():
    marks = {'A.US': {'value': '750', 'local_currency': 'USD'}, 'B.XETRA': {'value': '200', 'local_currency': 'EUR'},
             'C.US': {'value': '50', 'local_currency': 'USD'}}
    profiles = {'profiles': {'B.XETRA': {'kind': 'ETF', 'observed_on': '2026-01-02', 'fund_terms': {'expense': {
        'type': 'OCF', 'percent': '0.25', 'source': 'EODHD', 'effective_on': '2025-06-01'}}}},
        'listings': {'A.US': {'kind': 'Common Stock'}, 'C.US': {'kind': 'ETF'}}, 'stale': []}
    report = allocation_cost_profile(marks, profiles, date(2026, 1, 2))
    assert report['largest'] == {'instrument': 'A.US', 'weight': Decimal('.75')}
    assert report['exchange_exposure']['USD'] == {'value': Decimal(800), 'weight': Decimal('.80')}
    assert (report['fund_total'], report['fund_coverage'], report['annual_estimate']) == (Decimal(250), Decimal(200), Decimal('.50'))
    assert report['funds'][1]['annual_estimate'] is None
    assert allocation_cost_profile(marks, profiles, date(2025, 5, 31))['annual_estimate'] is None


def test_contribution_residual_reconciles_covered_movements_and_known_dividends():
    daily = [
        {'date': '2026-01-03', 'positions': {'A.US': {'price': '8', 'fx': '-3', 'movements': '10'}}},
        {'date': '2026-01-04', 'reason': 'missing'},
    ]
    payment = SimpleNamespace(instrument_id='A.US', payment_date=date(2026, 1, 3),
                              currency='USD', received_amount=Decimal('12'))
    result = contribution_report(daily, [payment], 'EUR', [{'date': '2026-01-03', 'close': '1.2'}],
                                 opening='100', closing='130')
    assert result['assets']['A.US'] == {'price': Decimal(8), 'fx': Decimal(-3), 'movements': Decimal(10),
                                      'dividends': Decimal(10), 'total': Decimal(25)}
    assert result['unattributed'] == Decimal(15)
    assert result['missing_dates'] == ['2026-01-04']
    missing_fx = contribution_report(daily, [payment], 'EUR', [], opening='100', closing='130')
    assert missing_fx['unattributed'] is None and missing_fx['unconverted_dividends'] == {'USD': Decimal(12)}

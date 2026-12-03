from datetime import date
from decimal import Decimal
from types import SimpleNamespace

from atlas.dividends import dividend_events, monthly_dividends, trailing_projection, dividend_totals


def test_dividend_scenario_keeps_currencies_and_applies_growth_and_reinvestment_after_year_one():
    from atlas.dividends import dividend_scenario

    rows = [
        {'instrument': 'USD.TEST', 'currency': 'USD', 'annual_estimate': '100'},
        {'instrument': 'EUR.TEST', 'currency': 'EUR', 'annual_estimate': '80'},
        {'instrument': 'CUT.TEST', 'currency': 'USD', 'annual_estimate': '500'},
        {'instrument': 'CHANGED.TEST', 'currency': 'EUR', 'annual_estimate': '200'},
    ]
    excluded = {'CUT.TEST': 'distribution_cut', 'CHANGED.TEST': 'currency_change', 'NEW.TEST': 'incomplete'}
    result = dividend_scenario(rows, excluded, 3, Decimal('5'), Decimal('3'))
    assert result['excluded'] == excluded
    assert result['annual'] == [
        {'year': 1, 'totals': {'EUR': Decimal('80'), 'USD': Decimal('100')}},
        {'year': 2, 'totals': {'EUR': Decimal('86.4'), 'USD': Decimal('108')}},
        {'year': 3, 'totals': {'EUR': Decimal('93.312'), 'USD': Decimal('116.64')}},
    ]
    assert dividend_scenario([], {'UNKNOWN.TEST': 'unavailable'}, 3, Decimal(0), Decimal(0))['annual'] == []
    assert dividend_scenario(rows[:1], {}, 2, Decimal('-100'), Decimal(0))['annual'][-1]['totals'] == {'USD': Decimal(0)}


def test_personal_dividend_growth_includes_recorded_payments_from_closed_positions():
    from atlas.dividend_metrics import dividend_yields, recorded_dividend_growth

    day = date(2026, 12, 31)
    payments = [(date(2025, 1, 1), 'USD', Decimal('2')),
                (date(2026, 2, 3), 'USD', Decimal('3')),
                (date(2026, 2, 3), 'EUR', Decimal('4')),
                (date(2024, 12, 31), 'USD', Decimal('100'))]
    report = recorded_dividend_growth(day, date(2025, 1, 1), payments)
    assert report['previous_start'] == date(2025, 1, 1)
    assert report['current_start'] == date(2026, 1, 1)
    assert report['rows'] == [{'currency': 'EUR', 'current_net': Decimal(4), 'previous_net': Decimal(0), 'growth': None},
                              {'currency': 'USD', 'current_net': Decimal(3), 'previous_net': Decimal(2), 'growth': Decimal('.5')}]
    [eur, usd] = recorded_dividend_growth(day, date(2025, 6, 1), payments)['rows']
    assert eur['growth'] is None and usd['growth'] is None
    assert dividend_yields(Decimal(8), Decimal(100), Decimal(200)) == {
        'yield_on_cost': Decimal('.08'), 'current_yield': Decimal('.04')}
    assert dividend_yields(Decimal(8), Decimal(0), None) == {'yield_on_cost': None, 'current_yield': None}


def test_duplicate_candidates_keep_dates_amounts_and_account_scope():
    from atlas.dividends import payment_duplicates

    first = {'id': '1', 'portfolio_id': 'a', 'instrument_id': 'AMD.US', 'currency': 'USD',
             'payment_date': '2026-02-01', 'received_amount': '1.01000000'}
    second = {**first, 'id': '2', 'payment_date': '2026-02-05', 'received_amount': '1.01'}
    pairs, more = payment_duplicates([first, second, {**second, 'id': '3', 'portfolio_id': 'b'},
                                       {**second, 'id': '4', 'payment_date': '2026-03-01'}])
    assert not more and len(pairs) == 1
    assert pairs[0] == {'first': first, 'second': second}


def test_fictional_multi_account_dividend_calendar():
    def trade(account, symbol, day, side, quantity, currency):
        return SimpleNamespace(id=day + symbol + side, portfolio_id=account, instrument_id=symbol,
                               date=date.fromisoformat(day), side=side, quantity=Decimal(quantity),
                               currency=currency, price=Decimal('100'), fees=Decimal('0'))

    ledger = [
        trade('usd', 'MONTHLY.TEST', '2026-01-04', 'BUY', '10', 'USD'),
        trade('usd', 'MONTHLY.TEST', '2026-02-10', 'SELL', '4', 'USD'),
        trade('usd', 'QUARTERLY.TEST', '2026-01-04', 'BUY', '4', 'USD'),
        trade('eur', 'ETF.TEST', '2026-02-01', 'BUY', '3', 'EUR'),
    ]

    def distribution(day, cash, currency, payment=None):
        return {'date': day, 'amount_per_share': cash, 'currency': currency, 'payment_date': payment}

    monthly = dividend_events(ledger, 'MONTHLY.TEST', [
        distribution('2026-01-03', '0.25', 'USD'),
        distribution('2026-01-10', '0.25', 'USD', '2026-01-18'),
        distribution('2026-02-10', '0.25', 'USD', '2026-02-18'),
        distribution('2026-03-10', '0.25', 'USD', '2026-03-18'),
    ])
    quarterly = dividend_events(ledger, 'QUARTERLY.TEST', [distribution('2026-03-10', '0.50', 'USD')])
    etf = dividend_events(ledger, 'ETF.TEST', [distribution('2026-03-10', '0.40', 'EUR')])

    assert [event['quantity'] for event in monthly] == ['10', '10', '6']
    assert etf[0]['payment_date'] is None
    assert monthly_dividends(monthly + quarterly + etf) == {
        '2026-01': {'USD': '2.50'},
        '2026-02': {'USD': '2.50'},
        '2026-03': {'USD': '3.50', 'EUR': '1.20'},
    }


def test_annual_projection_preserves_currencies_and_uses_current_quantity():
    rows = trailing_projection('TEST.US', Decimal('2.5'), [
        {'adjusted_per_share': '0.25', 'currency': 'USD'},
        {'adjusted_per_share': '0.5', 'currency': 'USD'},
        {'adjusted_per_share': '0.2', 'currency': 'EUR'},
        {'adjusted_per_share': None, 'currency': 'USD'},
    ])
    assert [(row['currency'], row['annual_estimate']) for row in rows] == [
        ('EUR', '0.50'), ('USD', '1.875'),
    ]
    assert dividend_totals(rows + [{'currency': 'USD', 'annual_estimate': '0.025'}], 'annual_estimate') == {
        'EUR': '0.50', 'USD': '1.900',
    }


def test_observed_dividends_separate_years_and_currencies_and_count_only_known_regular_dates():
    from atlas.dividends import distribution_observations

    rows = [
        {'date': '2025-12-30', 'period': 'Quarterly', 'currency': 'USD', 'amount_per_share': '0.25'},
        {'date': '2026-03-31', 'period': ' Quarterly ', 'currency': 'USD', 'amount_per_share': '0.30'},
        {'date': '2026-04-08', 'period': 'Special', 'currency': 'USD', 'amount_per_share': '2.15'},
        {'date': '2026-06-30', 'period': 'quarterly', 'currency': 'USD', 'amount_per_share': '0.35'},
        {'date': '2026-06-30', 'period': 'Other', 'currency': 'USD', 'amount_per_share': '0.10'},
        {'date': '2026-07-01', 'period': 'Interim', 'currency': 'EUR', 'amount_per_share': '0.04'},
        {'date': '2026-09-28', 'currency': 'EUR', 'amount_per_share': None},
        {'date': '2026-09-29', 'currency': None, 'amount_per_share': '1.25'},
    ]
    findings = distribution_observations(rows, date(2025, 1, 1), date(2026, 11, 19))
    assert findings['annual'] == [
        {'year': 2026, 'currency': 'EUR', 'amount_per_share': '0.04', 'events': 2, 'missing_amounts': 1},
        {'year': 2026, 'currency': 'USD', 'amount_per_share': '2.90', 'events': 4, 'missing_amounts': 0},
        {'year': 2025, 'currency': 'USD', 'amount_per_share': '0.25', 'events': 1, 'missing_amounts': 0},
    ]
    assert findings['unclassified_currency'] == 1
    assert findings['frequency'] == [
        {'currency': 'EUR', 'events': 1, 'first': '2026-07-01', 'last': '2026-07-01', 'min_gap': None, 'max_gap': None},
        {'currency': 'USD', 'events': 3, 'first': '2025-12-30', 'last': '2026-06-30', 'min_gap': 91, 'max_gap': 91},
    ]


def test_confirmed_cut_requires_comparable_declarations_and_suppresses_only_affected_currency():
    from atlas.dividends import declared_dividend_cuts

    rows = [
        {'date': '2026-01-02', 'declared_at': '2025-12-01', 'period': 'Quarterly',
         'currency': 'USD', 'adjusted_per_share': '0.40', 'amount_per_share': '0.80'},
        {'date': '2026-04-02', 'declared_at': '2026-03-02', 'period': 'Quarterly',
         'currency': 'USD', 'adjusted_per_share': '0.30', 'amount_per_share': '0.30'},
        {'date': '2026-05-03', 'period': 'Special', 'currency': 'USD',
         'adjusted_per_share': '0.01', 'amount_per_share': '0.01'},
        {'date': '2026-04-03', 'period': 'Quarterly', 'currency': 'EUR',
         'adjusted_per_share': '0.10', 'amount_per_share': '0.10'},
    ]
    changes = declared_dividend_cuts(rows)
    assert changes == [{'currency': 'USD', 'period': 'Quarterly', 'declared_at': '2026-03-02',
                        'previous_declared_at': '2025-12-01', 'previous_per_share': '0.40', 'new_per_share': '0.30'}]
    assert [row['currency'] for row in trailing_projection('TEST.US', Decimal('2'), rows, changes=changes)] == ['EUR']
    assert not declared_dividend_cuts([{**row, 'declared_at': None} for row in rows])
    assert not declared_dividend_cuts([rows[0], {**rows[1], 'date': '2026-01-03'}])
    assert not declared_dividend_cuts([rows[0], {**rows[1], 'adjusted_per_share': '0.4'}])


def test_unchanged_payout_after_cut_does_not_restore_the_trailing_estimate():
    from atlas.dividends import declared_dividend_cuts

    rows = [
        {'date': '2026-01-02', 'declared_at': '2025-12-01', 'adjusted_per_share': '0.40'},
        {'date': '2026-04-02', 'declared_at': '2026-03-02', 'adjusted_per_share': '0.30'},
        {'date': '2026-07-02', 'declared_at': '2026-06-02', 'adjusted_per_share': '0.30'},
        {'date': '2026-10-02', 'declared_at': '2026-09-02', 'adjusted_per_share': '0.20'},
        {'date': '2026-12-31', 'declared_at': '2026-12-01', 'adjusted_per_share': '0.20'},
    ]
    rows = [{**row, 'currency': 'USD', 'period': 'Quarterly'} for row in rows]
    [first_cut] = declared_dividend_cuts(rows[:3])
    assert first_cut['declared_at'] == '2026-03-02'
    assert trailing_projection('TEST.US', Decimal(2), rows[:3], changes=[first_cut]) == []
    [latest_cut] = declared_dividend_cuts(reversed(rows))
    assert latest_cut['declared_at'] == '2026-09-02'
    assert latest_cut['previous_per_share'] == '0.30'


def test_reconciliation_preserves_unmatched_and_ambiguous_payments():
    from atlas.dividends import reconcile_dividends

    event = {'payment_date': '2026-04-03', 'currency': 'USD', 'gross_estimate': '2.00'}
    paid = {'id': 'a', 'payment_date': '2026-04-03', 'currency': 'USD', 'received_amount': '1.70', 'withheld_tax': '0.30'}
    different_currency = {**paid, 'id': 'b', 'currency': 'EUR'}
    rows, unresolved = reconcile_dividends([event], [paid, different_currency])
    assert rows[0]['gross_estimate'] == '2.00'
    assert rows[0]['received_amount'] == '1.70' and rows[0]['withheld_tax'] == '0.30'
    assert unresolved == [different_currency]
    rows, unresolved = reconcile_dividends([event, event], [paid])
    assert all(row['received_amount'] is None for row in rows)
    assert unresolved == [paid]


def test_manual_dividend_link_preserves_original_currency_and_unknown_tax():
    from atlas.dividends import event_key, payment_amounts, reconcile_dividends

    event = {'date': '2026-05-01', 'payment_date': '2026-05-12', 'currency': 'USD', 'amount_per_share': '0.50'}
    other = {**event, 'period': 'Special'}
    payment = {'id': 'payment', 'payment_date': '2026-05-13', 'currency': 'EUR',
               'received_amount': '9.52', 'withheld_tax': None}
    rows, unlinked = reconcile_dividends([event, other], [payment], {'payment': event_key(other)})
    assert unlinked == []
    assert rows[0]['payment_ids'] == []
    assert rows[1]['payment_ids'] == ['payment']
    assert rows[1]['received_amount'] is None
    assert rows[1]['recorded_by_currency']['EUR'] == {'net': '9.52', 'known_tax': '0', 'missing_tax': 1, 'gross': None}
    assert payment_amounts([{**payment, 'withheld_tax': '0.48'}])['EUR']['gross'] == Decimal('10')


def test_recurring_estimate_excludes_provider_flagged_special_events_and_scales_with_quantity():
    from atlas.dividends import trailing_projection

    events = [{'currency': 'USD', 'adjusted_per_share': '0.25', 'period': 'Quarterly'},
              {'currency': 'USD', 'adjusted_per_share': '5', 'period': 'Special'}]
    assert trailing_projection('AMD.US', Decimal('10'), events)[0]['annual_estimate'] == '2.50'
    assert trailing_projection('AMD.US', Decimal('20'), events)[0]['annual_estimate'] == '5.00'

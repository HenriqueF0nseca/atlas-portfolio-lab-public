from datetime import date
from decimal import Decimal as D
from types import SimpleNamespace as Row

from atlas.cash_statement import cash_statement
from atlas.cash_statement import statement_csv
from atlas.performance import external_legs
from atlas.engine import positions


def day(value):
    return date(2026, 1, value)


def checkpoint(kind, value, amount, *, currency='USD', account='a'):
    return Row(portfolio_id=account, currency=currency, kind=kind, date=day(value), amount=D(amount))


def entry(identifier, value, amount, *, kind='DEPOSIT', origin=None, target='a', currency='USD'):
    return Row(id=identifier, date=day(value), amount=D(amount), kind=kind, from_portfolio_id=origin,
               to_portfolio_id=target, currency=currency)


def test_opening_uses_prior_movements_and_filtered_rows_keep_actual_daily_close():
    checkpoints = [checkpoint('OPENING', 1, '100'), checkpoint('STATEMENT', 5, '125')]
    entries = [entry('before', 2, '20'), entry('deposit', 3, '10'),
               entry('withdrawal', 3, '5', kind='WITHDRAWAL', origin='a', target=None)]
    [group] = cash_statement(checkpoints, [], [], entries, [], [], day(3), day(5), 'a', 'DEPOSIT')
    assert group['opening_balance'] == D('120') and group['closing_balance'] == D('125')
    assert group['status'] == 'reconciled'
    assert group['last_reconciled_date'] == day(5)
    assert [row['source_id'] for row in group['movements']] == ['deposit']
    assert group['movements'][0]['daily_balance'] == D('125')


def test_difference_is_localized_only_with_an_anchor_and_unique_movement_that_day():
    points = [checkpoint('OPENING', 1, '100'), checkpoint('STATEMENT', 2, '110'),
              checkpoint('STATEMENT', 3, '118'), checkpoint('STATEMENT', 5, '125')]
    entries = [entry('prior', 2, '10'), entry('single', 3, '5'), entry('later', 5, '3')]
    [group] = cash_statement(points, [], [], entries, [], [], day(2), day(5), 'a')
    rows = {row['source_id']: row for row in group['movements']}
    assert rows['single']['difference'] == D('3')
    assert rows['prior']['difference'] is None and rows['later']['difference'] is None
    assert group['reconciliation'][-1]['review_from'] == day(3)
    assert group['last_reconciled_date'] == day(2)
    assert group['status'] == 'difference'
    [ambiguous] = cash_statement(points, [], [], entries + [entry('other', 3, '1')], [], [], day(2), day(5), 'a')
    assert all(row['difference'] is None for row in ambiguous['movements'])
    [later_period] = cash_statement(points, [], [], entries, [], [], day(4), day(5), 'a')
    assert later_period['last_reconciled_date'] == day(2)


def test_late_opening_and_transfer_preserve_distinct_accounts_and_currencies():
    points = [checkpoint('OPENING', 3, '50'), checkpoint('OPENING', 1, '8', currency='EUR', account='b')]
    entries = [entry('early', 2, '10'), entry('move', 3, '5', kind='TRANSFER', origin='a', target='b')]
    groups = {(row['portfolio_id'], row['currency']): row for row in cash_statement(points, [], [], entries, [], [], day(2), day(4))}
    assert groups['a', 'USD']['opening_balance'] is None
    assert groups['a', 'USD']['closing_balance'] == D('45')
    assert groups['a', 'USD']['movements'][0]['daily_balance'] is None
    assert groups['b', 'USD']['closing_balance'] is None
    assert groups['b', 'EUR']['opening_balance'] == D('8')


def test_conversion_reversal_restores_both_balances_on_its_own_date():
    points = [checkpoint('OPENING', 1, '100'), checkpoint('OPENING', 1, '20', currency='EUR', account='b')]
    conversion = Row(id='conversion', date=day(2), from_portfolio_id='a', to_portfolio_id='b',
                     from_amount=D('30'), from_currency='USD', to_amount=D('26'), to_currency='EUR', fee=D('1'),
                     reversal_date=day(4), reversal_id='reversal')
    groups = {(row['portfolio_id'], row['currency']): row for row in cash_statement(points, [], [], [], [conversion], [], day(3), day(5))}
    assert (groups['a', 'USD']['opening_balance'], groups['a', 'USD']['closing_balance']) == (D('69'), D('100'))
    assert (groups['b', 'EUR']['opening_balance'], groups['b', 'EUR']['closing_balance']) == (D('46'), D('20'))
    assert groups['a', 'USD']['movements'][0]['source_id'] == 'reversal'
    assert list(external_legs('a', [], [conversion])) == [(day(2), 'USD', D('-30')), (day(4), 'USD', D('30'))]
    assert list(external_legs('aggregated', [], [conversion])) == []
    csv = statement_csv(list(groups.values()), day(3), day(5))
    assert 'OPENING,a,USD,2026-01-03' in csv and 'CLOSING,b,EUR,2026-01-05' in csv


def test_internal_transfer_has_one_movement_per_side_and_no_aggregate_external_flow():
    checkpoints = [checkpoint('OPENING', 1, '100'), checkpoint('OPENING', 1, '20', account='b')]
    transfer = entry('transfer', 2, '15.25', kind='TRANSFER', origin='a', target='b')
    a, b = cash_statement(checkpoints, [], [], [transfer], [], [], day(1), day(3))
    assert [(row['source_id'], row['amount']) for row in a['movements']] == [('transfer', D('-15.25'))]
    assert [(row['source_id'], row['amount']) for row in b['movements']] == [('transfer', D('15.25'))]
    assert a['closing_balance'] + b['closing_balance'] == D('120')
    assert list(external_legs('aggregated', [transfer], [])) == []


def test_same_month_cash_and_positions_reconcile_without_mixing_currencies():
    points = [checkpoint('OPENING', 1, '1000'), checkpoint('OPENING', 1, '50', currency='EUR'),
              checkpoint('OPENING', 1, '20', currency='EUR', account='b')]
    common = {'portfolio_id': 'a', 'currency': 'USD', 'instrument_id': 'AMD.US'}
    trades = [Row(**common, id='buy', side='BUY', date=day(2), quantity=D('2'), price=D('100'),
                  fees=D('3'), fee_currency='EUR', fee_fx_rate=D('1.2')),
              Row(**common, id='sell', side='SELL', date=day(3), quantity=D('1'), price=D('150'), fees=D('2'))]
    payments = [Row(**common, id='payment', payment_date=day(4), received_amount=D('5'))]
    entries = [entry('funding', 4, '100')]
    conversions = [Row(id='conversion', date=day(5), from_portfolio_id='a', to_portfolio_id='b', from_currency='USD',
                       to_currency='EUR', from_amount=D('100'), to_amount=D('90'), fee=D('1'))]
    groups = cash_statement(points, trades, payments, entries, conversions, [], day(1), day(7))
    assert {(row['portfolio_id'], row['currency']): row['closing_balance'] for row in groups} == {
        ('a', 'USD'): D('952'), ('a', 'EUR'): D('47'), ('b', 'EUR'): D('110'),
    }
    assert positions(trades, day(7))['AMD.US'] == {'quantity': D('1'), 'cost': D('101.8'), 'currency': 'USD'}

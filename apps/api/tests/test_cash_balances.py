from datetime import date
from decimal import Decimal as D
from types import SimpleNamespace
from atlas.cash import cash_balance_summary


def day(value):
    return date(2026, 2, value)


def row(**fields):
    return SimpleNamespace(portfolio_id='demo', currency='USD', **fields)


def test_cash_balance_reconciles_by_currency_and_reports_missing_deposit():
    opening = row(kind='OPENING', date=day(1), amount=D('1000.00'))
    previous = row(kind='STATEMENT', date=day(2), amount=D('899.50'))
    statement = row(kind='STATEMENT', date=day(4), amount=D('1051.275'))
    trade = row(date=day(2), side='BUY', quantity=D('1'), price=D('100'), fees=D('.50'))
    sale = row(date=day(3), side='SELL', quantity=D('1'), price=D('120'), fees=D('.25'))
    payment = row(payment_date=day(4), received_amount=D('1.025'))
    result = cash_balance_summary([opening, previous, statement], [trade, sale], [payment], [], day(5))
    assert result['data'][0]['balance'] == D('1020.275')
    assert result['data'][0]['last_reconciled_date'] == day(2)
    assert result['statements'][-1]['difference'] == D('31')
    assert result['statements'][-1]['review_from'] == day(3)


def test_no_balance_without_opening_checkpoint():
    buy = row(date=day(2), side='BUY', quantity=D('1'), price=D('100'), fees=D('0'))
    result = cash_balance_summary([], [buy], [], [], day(3))
    assert result['data'][0]['status'] == 'missing_opening'
    assert result['data'][0]['balance'] is None
    assert result['data'][0]['last_reconciled_date'] is None


def test_foreign_fee_is_debited_from_its_own_cash_currency():
    usd = row(kind='OPENING', date=day(1), amount=D('200'))
    eur = SimpleNamespace(portfolio_id='demo', currency='EUR', kind='OPENING', date=day(1), amount=D('5'))
    buy = row(date=day(1), side='BUY', quantity=D('1'), price=D('100'), fees=D('1.25'), fee_currency='EUR')
    balances = cash_balance_summary([usd, eur], [buy], [], [], day(1))['data']
    assert {item['currency']: item['balance'] for item in balances} == {'EUR': D('3.75'), 'USD': D(100)}

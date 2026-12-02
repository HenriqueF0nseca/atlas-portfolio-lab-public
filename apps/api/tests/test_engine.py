from datetime import date
from decimal import Decimal as D
from types import SimpleNamespace as T
import pytest
from atlas.engine import positions, history, end_of_day_twr, IncompleteData

def trade(day=date(2026,1,2),side='BUY',qty='1',price='223.47',fees='0'):
    return T(id=str(day)+side,date=day,side=side,quantity=D(qty),price=D(price),fees=D(fees),instrument_id='AMD.US',currency='USD')

def test_boundary_and_cost():
    t=trade()
    assert positions([t],date(2026,1,1))=={}
    assert positions([t],t.date)['AMD.US']=={'quantity':D(1),'cost':D('223.47'),'currency':'USD'}


def test_foreign_fee_is_usd_cost_at_the_recorded_rate():
    buy = trade(qty='2', price='100', fees='1.50')
    buy.fee_currency = 'EUR'
    with pytest.raises(IncompleteData):
        positions([buy], buy.date)
    buy.fee_fx_rate = D('1.2')
    assert positions([buy], buy.date)['AMD.US']['cost'] == D('201.80')

def test_split_preserves_cost_and_uses_post_split_trade_units():
    opening = trade(qty='2', price='100')
    sale = trade(date(2026, 1, 5), 'SELL', '3', '50')
    split = {'AMD.US': [(sale.date, D(2))]}
    assert positions([opening, sale], opening.date, splits=split)['AMD.US']['quantity'] == D(2)
    assert positions([opening, sale], sale.date, splits=split)['AMD.US'] == {
        'quantity': D(1), 'cost': D(50), 'currency': 'USD',
    }

def test_same_day_execution_time_overrides_legacy_identifier_order():
    from datetime import datetime, timezone
    buy = trade(qty='2')
    sale = trade(side='SELL')
    buy.id, sale.id = 'z', 'a'
    buy.executed_at = datetime(2026, 1, 2, 14, 40, tzinfo=timezone.utc)
    sale.executed_at = datetime(2026, 1, 2, 14, 50, tzinfo=timezone.utc)
    assert positions([sale, buy], buy.date)['AMD.US']['quantity'] == D(1)

def test_accounts_keep_their_own_cost_basis_when_aggregated():
    first = trade(price='100')
    first.portfolio_id = 'one'
    second = trade(price='200')
    second.portfolio_id = 'two'
    sale = trade(date(2026, 1, 3), side='SELL', price='150')
    sale.portfolio_id = 'one'
    result = positions([first, second, sale], sale.date)
    assert result['AMD.US']['cost'] == D('200')
    assert result['AMD.US']['quantity'] == D('1')

def test_eur_listing_can_be_valued_in_usd():
    item = trade(price='100')
    item.currency = 'EUR'
    rows = history([item], {'AMD.US': [{'date': '2026-01-02', 'close': '120'}]},
                   item.date, item.date, 'USD', [{'date': '2026-01-02', 'close': '1.2'}])
    assert D(rows[0]['value']) == D('144')
    assert rows[0]['fx'] == {'pair': 'EURUSD', 'date': '2026-01-02', 'rate': '1.2', 'forward_filled': False}

def test_sale_average_cost_and_oversell():
    rows=[trade(qty='2',price='100',fees='2'),trade(date(2026,1,3),'SELL','1','150')]
    assert positions(rows,date(2026,1,3))['AMD.US']['cost']==D('101')
    with pytest.raises(ValueError):
        positions([trade(side='SELL')],date(2026,1,3))


def test_realized_sales_use_average_cost_and_sale_fees_in_the_listing_currency():
    from atlas.gains import realized_sales

    opening = trade(price='100', fees='2')
    addition = trade(date(2026, 1, 3), price='160', fees='2')
    sale = trade(date(2026, 1, 4), side='SELL', price='165', fees='5')
    sale.fee_currency = 'EUR'
    sale.fee_fx_rate = D('1.2')
    other = trade(price='999')
    other.portfolio_id = 'other'
    [result] = realized_sales([opening, addition, sale, other], sale.date, sale.date)
    assert result['cost_basis'] == D('132')
    assert result['net_proceeds'] == D('159')
    assert result['gain'] == D('27')
    assert result['currency'] == 'USD' and result['cost_as_of'] == sale.date
    assert result['portfolio_id'] == 'demo'
    remaining = positions([opening, addition, sale], sale.date)['AMD.US']
    assert remaining['quantity'] == D('1') and remaining['cost'] == D('132')
    assert remaining['quantity'] * D('160') - remaining['cost'] == D('28')
    assert realized_sales([opening, addition, sale], None, addition.date) == []


def test_remaining_purchase_lots_reconcile_with_average_cost_and_splits():
    from atlas.gains import open_purchase_lots

    opening = trade(price='100', fees='2')
    addition = trade(date(2026, 1, 3), price='160', fees='2')
    sale = trade(date(2026, 1, 4), side='SELL')
    end = date(2026, 1, 5)
    ledger = [opening, addition, sale]
    splits = {'AMD.US': [(end, D(3))]}
    lots = open_purchase_lots(ledger, end, splits=splits)
    assert [(lot['purchase_date'], lot['quantity'], lot['cost'], lot['fees']) for lot in lots] == [
        (opening.date, D('1.5'), D('51'), D('1')),
        (addition.date, D('1.5'), D('81'), D('1')),
    ]
    position = positions(ledger, end, splits=splits)['AMD.US']
    assert sum(lot['quantity'] for lot in lots) == position['quantity']
    assert sum(lot['cost'] for lot in lots) == position['cost']

def test_history_fx_and_weekend_no_pretrade_series():
    prices={'AMD.US':[{'date':'2026-01-02','close':'240'}]}
    fx=[{'date':'2026-01-02','close':'1.2'}]
    rows=history([trade()],prices,date(2025,12,1),date(2026,1,4),'EUR',fx)
    assert len(rows)==3 and rows[0]['date']=='2026-01-02'
    assert D(rows[0]['value'])==D('200')
    assert rows[1]['forward_filled']
    assert rows[1]['fx']['date'] == '2026-01-02' and rows[1]['fx']['forward_filled']
    with pytest.raises(IncompleteData):
        history([trade()],prices,date(2026,1,2),date(2026,1,8))
    marked = history([trade()], prices, date(2026, 1, 2), date(2026, 1, 5),
                     expected_missing={'AMD.US': {date(2026, 1, 5)}, 'B.TEST': {date(2026, 1, 4)}})
    assert [row['date'] for row in marked if row.get('missing_sessions')] == ['2026-01-05']
    assert marked[-1]['missing_sessions'] == ['AMD.US']
    assert D(marked[-1]['value']) == D('240')

def test_regional_holiday_uses_new_european_close_with_friday_fx():
    from atlas.market_sessions import missing_sessions
    from datetime import datetime, timezone

    friday, monday = date(2026, 9, 4), date(2026, 9, 7)
    euro_trade = trade(friday)
    euro_trade.instrument_id, euro_trade.currency = 'TEST.XETRA', 'EUR'
    closes = [{'date': str(friday), 'close': '100'}, {'date': str(monday), 'close': '105'}]
    fx = [{'date': str(friday), 'close': '1.2'}]
    rows = history([euro_trade], {'TEST.XETRA': closes}, friday, monday, 'USD', fx)
    assert D(rows[1]['value']) == D('120')
    assert D(rows[-1]['value']) == D('126')
    assert rows[-1]['fx']['date'] == str(friday) and rows[-1]['fx']['forward_filled']
    now = datetime(2026, 9, 8, tzinfo=timezone.utc)
    assert missing_sessions('TEST.XETRA', [friday], friday, monday, now) == [monday]
    assert missing_sessions('TEST.US', [friday], friday, monday, now) == []


def test_missing_prices_and_fx_fail_closed():
    with pytest.raises(IncompleteData):
        history([trade()],{'AMD.US':[]},date(2026,1,2),date(2026,1,2))
    with pytest.raises(IncompleteData):
        history([trade()],{'AMD.US':[{'date':'2026-01-02','close':'200'}]},date(2026,1,2),date(2026,1,2),'EUR')
    with pytest.raises(IncompleteData):
        history([trade()], {'AMD.US': [{'date': '2026-01-07', 'close': '200'}]}, date(2026, 1, 7), date(2026, 1, 7),
                'EUR', [{'date': '2026-01-02', 'close': '1.2'}])

def test_latest_valuation_breakdown_uses_the_same_fx_as_total():
    prices = {'AMD.US': [{'date': '2026-01-02', 'close': '240'}]}
    fx = [{'date': '2026-01-02', 'close': '1.2'}]
    rows = history([trade()], prices, date(2026, 1, 2), date(2026, 1, 3),
                   'EUR', fx, include_positions=True)
    assert 'positions' not in rows[0]
    assert set(rows[-1]['positions']) == {'AMD.US'}
    assert D(rows[-1]['positions']['AMD.US']) == D('200')
    assert sum(map(D, rows[-1]['positions'].values())) == D(rows[-1]['value'])
    assert 'position_valuations' not in rows[0]
    assert rows[-1]['position_valuations']['AMD.US'] == {
        'price': '240', 'price_date': '2026-01-02', 'price_forward_filled': True,
        'local_value': '240', 'local_currency': 'USD', 'value': '200', 'currency': 'EUR',
        'fx': {'pair': 'EURUSD', 'date': '2026-01-02', 'rate': '1.2', 'forward_filled': True},
    }


def test_valuation_coverage_keeps_last_complete_weights_when_one_price_is_missing():
    second = T(**{**vars(trade()), 'id': 'second', 'instrument_id': 'B.TEST'})
    first = date(2026, 1, 2)
    end = date(2026, 1, 7)
    data = {
        'AMD.US': [{'date': first.isoformat(), 'close': '240'}, {'date': end.isoformat(), 'close': '300'}],
        'B.TEST': [{'date': first.isoformat(), 'close': '80'}],
    }
    coverage = {}
    history([trade(), second], data, first, end, coverage=coverage)
    assert set(coverage['missing_prices']) == {'B.TEST'}
    complete = coverage['last_complete']
    assert complete['date'] == '2026-01-06'
    assert D(complete['value']) == D('320')
    assert D(complete['positions']['B.TEST']) / D(complete['value']) == D('0.25')
    with pytest.raises(IncompleteData):
        history([trade(), second], data, first, end)


def test_daily_attribution_separates_price_fx_and_quantity_after_a_split():
    from atlas.engine import valuation_components

    start, end = date(2026, 1, 2), date(2026, 1, 3)
    ledger = [trade(start, qty='1'), trade(end, qty='2')]
    prices = {'AMD.US': [{'date': start.isoformat(), 'close': '120'}, {'date': end.isoformat(), 'close': '66'}]}
    fx = [{'date': start.isoformat(), 'close': '1.20'}, {'date': end.isoformat(), 'close': '1.10'}]
    splits = {'AMD.US': [(end, D('2'))]}
    [change] = valuation_components(ledger, prices, start, end, 'EUR', fx, splits=splits)
    assert change['date'] == end.isoformat()
    assert [D(change[field]) for field in ('price', 'fx', 'movements', 'total')] == [D(10), D(10), D(120), D(140)]

    sold = [trade(start, qty='1'), trade(end, qty='1', side='SELL')]
    prices = {'AMD.US': [{'date': start.isoformat(), 'close': '120'}, {'date': end.isoformat(), 'close': '132'}]}
    [change] = valuation_components(sold, prices, start, end, 'USD')
    assert [D(change[field]) for field in ('price', 'fx', 'movements', 'total')] == [D(12), D(0), D(-132), D(-120)]

def test_daily_return_excludes_capital_contributions_and_withdrawals():
    trades = [
        trade(date(2026, 1, 2), price='100'),
        trade(date(2026, 1, 3), price='120'),
        trade(date(2026, 1, 4), side='SELL', price='130'),
    ]
    rows = [{'date':f'2026-01-0{day}', 'value':value}
            for day, value in [(2, '110'), (3, '240'), (4, '130')]]
    expected = D('1.1') * (D(240) / D(230)) * (D(260) / D(240)) - 1
    assert end_of_day_twr(rows, trades, 'USD') == expected


def test_large_ledger_valuation_reuses_positions_and_keeps_end_balances():
    from datetime import timedelta
    from time import perf_counter

    start = date(2026, 1, 2)
    end = start + timedelta(days=364)
    bars = [{'date': (start + timedelta(days=index)).isoformat(), 'close': '100'} for index in range(365)]
    ledger = []
    for index in range(4000):
        item = trade(start + timedelta(days=index % 365), price='100')
        item.id = str(index)
        item.portfolio_id = 'account-' + str(index % 12)
        item.instrument_id = 'SYNTHETIC' + str(index % 30)
        ledger.append(item)
    began = perf_counter()
    rows = history(ledger, {item.instrument_id: bars for item in ledger}, start, end, include_positions=True)
    seconds = perf_counter() - began
    assert seconds < 8
    assert len(rows) == 365
    assert D(rows[-1]['value']) == D('400000')
    assert sum(map(D, rows[-1]['positions'].values())) == D('400000')

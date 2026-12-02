from datetime import date, datetime, timezone
from decimal import Decimal
from uuid import uuid4

from fastapi.testclient import TestClient
from sqlalchemy import delete

from atlas.db import CashConversion, CashEntry, DividendPayment, Portfolio, Session, Transaction
from atlas.main import app


def test_activity_paginates_mixed_entries_and_keeps_native_currency_and_scope():
    account, other = str(uuid4()), str(uuid4())
    trade, payment, voided, deposit, conversion, reversal = (str(uuid4()) for _ in range(6))
    day = date(2026, 5, 12)
    next_day = date(2026, 5, 13)
    with Session.begin() as db:
        db.add_all([Portfolio(id=account, name='Atividade fictícia'), Portfolio(id=other, name='Outra conta fictícia')])
        db.flush()
        db.add_all([
            Transaction(id=trade, portfolio_id=account, date=day, side='BUY', instrument_id='AMD.US', currency='USD',
                        quantity=Decimal('0.12345678'), price=Decimal('102'), fees=Decimal('0')),
            DividendPayment(id=payment, portfolio_id=account, instrument_id='AMD.US', payment_date=day,
                            currency='USD', received_amount=Decimal('0.11223344')),
            DividendPayment(id=voided, portfolio_id=account, instrument_id='AMD.US', payment_date=day, currency='USD',
                            received_amount=Decimal('2'), voided_at=datetime.now(timezone.utc)),
            CashEntry(id=deposit, date=day, kind='DEPOSIT', to_portfolio_id=account, currency='EUR', amount=Decimal('100')),
            CashConversion(id=conversion, date=day, from_portfolio_id=account, to_portfolio_id=other, from_currency='EUR',
                           to_currency='USD', from_amount=Decimal('5'), to_amount=Decimal('6'), fee=Decimal('0.01'),
                           reversal_id=reversal, reversal_date=next_day, reversal_reason='Conversão fictícia'),
        ])
    path = f'/api/v1/portfolios/{account}/transactions/page'
    try:
        with TestClient(app, client=('portfolio-activity-test', 5000)) as client:
            all_data = []
            query = {'activity': 'all', 'limit': 1}
            for _ in range(5):
                page = client.get(path, params=query).raise_for_status().json()
                all_data.extend(page['data'])
                if page['next_cursor']:
                    query['cursor'] = page['next_cursor']
                else:
                    break
            assert not page['next_cursor']
            assert [row['id'] for row in all_data] == [reversal, trade, payment, conversion, deposit]
            assert all_data[0]['direction'] == 'in' and all_data[0]['type'] == 'CONVERSION_REVERSAL'
            assert all_data[1]['quantity'] == '0.12345678'
            assert all_data[2]['amount'] == '0.11223344' and all_data[2]['withheld_tax'] is None
            assert (all_data[3]['currency'], all_data[3]['counter_currency'], all_data[3]['direction']) == ('EUR', 'USD', 'out')
            assert all_data[4]['currency'] == 'EUR'
            assert client.get(path, params={**query, 'activity': 'DIVIDEND'}).status_code == 422
            assert [row['id'] for row in client.get(path, params={'activity': 'all', 'q': 'AMD'}).json()['data']] == [trade, payment]
            assert [row['id'] for row in client.get(path, params={'activity': 'CASH', 'start': next_day}).json()['data']] == [reversal]
            other_data = client.get(path.replace(account, other), params={'activity': 'all'}).json()['data']
            assert [(row['id'], row['direction']) for row in other_data] == [(reversal, 'out'), (conversion, 'in')]
    finally:
        with Session.begin() as db:
            db.execute(delete(CashConversion).where(CashConversion.id == conversion))
            db.execute(delete(CashEntry).where(CashEntry.id == deposit))
            db.execute(delete(DividendPayment).where(DividendPayment.id.in_([payment, voided])))
            db.execute(delete(Transaction).where(Transaction.id == trade))
            db.execute(delete(Portfolio).where(Portfolio.id.in_([account, other])))

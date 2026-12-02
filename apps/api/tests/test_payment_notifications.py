from datetime import date
from uuid import uuid4

from fastapi.testclient import TestClient
from sqlalchemy import delete

from atlas.db import DividendPayment, PaymentNotification, Portfolio, PortfolioPreference, Session, seed
from atlas.main import app


def test_payment_notifications_can_be_enabled_read_and_refreshed_without_duplicates():
    seed()
    account, payment = str(uuid4()), str(uuid4())
    root = '/api/v1/notifications'
    try:
        with Session.begin() as db:
            db.add(Portfolio(id=account, name='Notificação fictícia'))
        with TestClient(app, client=(account, 5000)) as client:
            verdict = client.post(f'/api/v1/portfolios/{account}/dividend-payments', json={'request_id': payment,
                'instrument_id': 'AMD.US', 'payment_date': date.today().isoformat(), 'currency': 'USD', 'received_amount': '1.25'})
            assert verdict.status_code == 201
            assert client.post(root + '/refresh').json()['inserted'] == 0
            assert client.put(root + '/preferences', json={'payments': True}).json() == {'payments': True}
            client.post(root + '/refresh').raise_for_status()
            [row] = [row for row in client.get(root).json()['data'] if row['payment_id'] == payment]
            assert row['read_at'] is None and row['currency'] == 'USD'
            assert client.post(root + '/refresh').json()['inserted'] == 0
            assert client.put(root + f'/{payment}/read').status_code == 204
            observed = next(row for row in client.get(root).json()['data'] if row['payment_id'] == payment)
            assert observed['read_at']
            assert client.put(root + '/preferences', json={'payments': False}).status_code == 200
            assert client.get(root).json()['data']
    finally:
        with Session.begin() as db:
            db.execute(delete(PaymentNotification).where(PaymentNotification.payment_id == payment))
            db.execute(delete(DividendPayment).where(DividendPayment.id == payment))
            db.execute(delete(Portfolio).where(Portfolio.id == account))
            preference = db.get(PortfolioPreference, 1)
            if preference:
                preference.payment_notifications = None

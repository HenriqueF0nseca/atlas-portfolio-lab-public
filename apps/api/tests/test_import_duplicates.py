from uuid import uuid4

from fastapi.testclient import TestClient
from sqlalchemy import delete

from atlas.db import DividendPayment, ImportBatch, Portfolio, Session, Transaction, seed
from atlas.main import app


def test_import_matches_external_references_but_keeps_equal_trades_with_distinct_ids():
    seed()
    account = str(uuid4())
    path = f'/api/v1/portfolios/{account}/imports'
    trade = {'instrument_id': 'AMD.US', 'date': '2026-01-02', 'currency': 'USD', 'side': 'BUY',
             'quantity': '1', 'price': '200', 'import_source': 'Corretora fictícia', 'external_reference': 'trade-a'}
    payment = {'instrument_id': 'AMD.US', 'payment_date': '2026-01-03', 'currency': 'USD',
               'received_amount': '2', 'import_source': 'Corretora fictícia', 'external_reference': 'payment-a'}

    def batch(row, payments=()):
        return {'request_id': str(uuid4()), 'transactions': [row], 'payments': list(payments)}

    with Session.begin() as db:
        db.add(Portfolio(id=account, name='Referências fictícias de importação'))
    with TestClient(app, client=(account, 5000)) as client:
        try:
            original = batch(trade, [payment])
            token = client.post(path + '/preview', json=original).raise_for_status().json()['preview_token']
            accepted = client.post(path, json={**original, 'preview_token': token})
            assert accepted.status_code == 201
            assert client.post(path, json={**original, 'preview_token': token}).json() == accepted.json()

            duplicate = batch({**trade, 'date': '2026-01-03'}, [payment])
            preview = client.post(path + '/preview', json=duplicate).raise_for_status().json()
            assert {item['category'] for item in preview['errors']} == {'transactions', 'payments'}
            assert all(item['field'] == 'external_reference' and item['line'] == 1 for item in preview['errors'])
            assert client.post(path, json={**duplicate, 'preview_token': preview['preview_token']}).status_code == 422

            ambiguous = batch({**trade, 'import_source': None, 'external_reference': None})
            preview = client.post(path + '/preview', json=ambiguous).raise_for_status().json()
            assert not preview['errors'] and preview['warnings'][0]['line'] == 1

            distinct = batch({**trade, 'external_reference': 'trade-b'})
            preview = client.post(path + '/preview', json=distinct).raise_for_status().json()
            assert not preview['errors'] and not preview['warnings']
            assert client.post(path, json={**distinct, 'preview_token': preview['preview_token']}).status_code == 201
            records = client.get(path.removesuffix('/imports') + '/transactions').raise_for_status().json()
            assert {row['external_reference'] for row in records} == {'trade-a', 'trade-b'}
        finally:
            with Session.begin() as db:
                for model in (ImportBatch, DividendPayment, Transaction):
                    db.execute(delete(model).where(model.portfolio_id == account))
                db.execute(delete(Portfolio).where(Portfolio.id == account))

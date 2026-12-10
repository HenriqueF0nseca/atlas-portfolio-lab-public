from decimal import Decimal
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import delete

from atlas.db import DividendPayment, ImportBatch, Portfolio, Session, Transaction, seed
from atlas.main import app


@pytest.mark.parametrize('broker', ['XTB', 'trading212', 'ibkr'])
def test_broker_reimport_skips_exact_matches_and_keeps_new_rows_reversible(broker):
    seed()
    account = str(uuid4())
    path = f'/api/v1/portfolios/{account}/imports'
    trade = {'instrument_id': 'AMD.US', 'date': '2026-01-02', 'currency': 'USD', 'side': 'BUY',
             'quantity': '1', 'price': '200', 'import_source': broker, 'external_reference': 'test-buy'}
    payment = {'instrument_id': 'AMD.US', 'payment_date': '2026-01-03', 'currency': 'USD',
               'received_amount': '2', 'import_source': broker, 'external_reference': 'test-dividend'}

    def batch(transactions, payments):
        return {'request_id': str(uuid4()), 'transactions': transactions, 'payments': payments}

    with Session.begin() as db:
        db.add(Portfolio(id=account, name='Relatório XTB de teste'))
    with TestClient(app, client=(account, 5000)) as client:
        try:
            def preview(body):
                return client.post(path + '/preview', json=body).raise_for_status().json()

            def submit(body, report):
                return client.post(path, json={**body, 'preview_token': report['preview_token']})

            original = batch([trade], [payment])
            assert submit(original, preview(original)).status_code == 201
            extended = batch([trade, {**trade, 'external_reference': 'test-buy-2'}], [payment])
            report = preview(extended)
            assert not report['errors']
            assert report['ready'] == {'transactions': 1, 'payments': 0}
            assert [(row['category'], row['line']) for row in report['duplicates']] == [('transactions', 1), ('payments', 1)]
            assert submit(extended, report).raise_for_status().json()['transactions'] == 1
            entries = client.get(f"{path}/{extended['request_id']}/entries").raise_for_status().json()['data']
            assert len(entries) == 1 and entries[0]['status'] == 'active'

            sale = {**trade, 'date': '2026-01-05', 'side': 'SELL', 'quantity': '0.5',
                    'external_reference': 'test-sale', 'price': '220'}
            following = batch([trade, sale], [payment])
            report = preview(following)
            assert report['ready'] == {'transactions': 1, 'payments': 0}
            assert len(report['duplicates']) == 2
            impact, = report['position_impact']
            assert impact['instrument'] == 'AMD.US'
            assert Decimal(impact['before']) == Decimal('2') and Decimal(impact['after']) == Decimal('1.5')
            assert submit(following, report).raise_for_status().json()['transactions'] == 1
            repeated_sale = preview(batch([sale], []))
            assert repeated_sale['ready']['transactions'] == 0 and len(repeated_sale['duplicates']) == 1

            repeat = batch([trade], [payment])
            assert submit(repeat, preview(repeat)).status_code == 409
            conflict = preview(batch([{**trade, 'fees': '1'}], [{**payment, 'withheld_tax': '0.5'}]))
            assert len(conflict['errors']) == 2 and not conflict['duplicates']
            assert preview(batch([trade, trade], []))['errors'][0]['line'] == 2
        finally:
            with Session.begin() as db:
                for model in (ImportBatch, DividendPayment, Transaction):
                    db.execute(delete(model).where(model.portfolio_id == account))
                db.execute(delete(Portfolio).where(Portfolio.id == account))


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

"""Verify the protected image against a disposable PostgreSQL fixture."""

import os
from csv import DictReader
from datetime import date
from decimal import Decimal
from io import StringIO
from uuid import uuid4

import httpx
from sqlalchemy import create_engine, text
from sqlalchemy.engine import make_url


def check_fresh_database(db):
    accounts = db.execute(text('SELECT id FROM portfolios')).scalars().all()
    trades = db.execute(text(
        'SELECT portfolio_id, instrument_id, date, quantity, price, currency, is_demo FROM transactions'
    )).all()
    if accounts != ['demo'] or trades != [
        ('demo', 'AMD.US', date(2026, 1, 2), Decimal(1), Decimal('223.47'), 'USD', True),
    ]:
        raise RuntimeError('A base de aceitação deve conter apenas a compra de demonstração inicial.')


def exercise_gateway(client):
    def send(method, path, **options):
        return client.request(method, '/api/v1/portfolios' + path, **options).raise_for_status()

    account = send('POST', '', json={'name': 'Hosting fixture'}).json()['id']
    trades = f'/{account}/transactions'
    trade = {'instrument_id': 'AMD.US', 'currency': 'USD', 'side': 'BUY',
             'date': '2026-01-02', 'quantity': '1', 'price': '100'}
    created = send('POST', trades, json=trade).json()
    correction = 'Quantity corrected for acceptance test'
    corrected = send('PATCH', f'{trades}/{created["id"]}', json={
        'version': 1, 'reason': correction, 'date': trade['date'], 'quantity': '2', 'price': '100', 'fees': '0',
    }).json()
    assert corrected['version'] == 2 and Decimal(corrected['quantity']) == 2

    request_id = str(uuid4())
    imports = f'/{account}/imports'
    batch = {'request_id': request_id, 'transactions': [{**trade, 'date': '2026-01-03'}]}
    preview = send('POST', imports + '/preview', json=batch).json()
    assert preview['errors'] == [] and preview['ready']['transactions'] == 1
    reviewed = {**batch, 'preview_token': preview['preview_token']}
    receipt = send('POST', imports, json=reviewed).json()
    assert receipt['transactions'] == 1
    assert send('POST', imports, json=reviewed).json() == receipt

    exports = f'/{account}/exports/transactions'
    before = send('GET', exports).json()['data']
    assert len(before) == 2 and sum(Decimal(row['quantity']) for row in before) == 3
    reversal_path = f'{imports}/{request_id}/reversal'
    reason = 'Fixture statement imported twice'
    assert send('GET', reversal_path + '-preview').json()['allowed']
    reversed_batch = send('PUT', reversal_path, json={'reason': reason}).json()
    assert send('PUT', reversal_path, json={'reason': reason}).json() == reversed_batch
    [reversed_row] = reversed_batch['rows']
    assert reversed_row['kind'] == 'transaction' and reversed_row['status'] == 'voided'

    positions = send('GET', f'/{account}/positions', params={'as_of': '2026-01-03'}).json()
    assert Decimal(positions['AMD.US']['quantity']) == 2 and Decimal(positions['AMD.US']['cost']) == 200
    [row] = send('GET', exports).json()['data']
    assert row['id'] == corrected['id'] and Decimal(row['quantity']) == 2
    csv = send('GET', exports, params={'format': 'csv'})
    [row] = DictReader(StringIO(csv.text))
    assert csv.headers['content-type'].startswith('text/csv')
    assert row['id'] == corrected['id'] and row['version'] == '2' and Decimal(row['quantity']) == 2

    return account, request_id, reason, {corrected['id']: correction, reversed_row['id']: reason}


def check_persisted_result(db, account, request_id, reason, revisions):
    batch = db.execute(text(
        'SELECT transactions, reversed_at IS NOT NULL, reversal_reason FROM import_batches '
        'WHERE portfolio_id = :account AND request_id = :request_id'
    ), {'account': account, 'request_id': request_id}).one()
    assert batch == (1, True, reason)
    rows = db.execute(text(
        'SELECT trade.id, trade.version, trade.voided_at IS NOT NULL, trade.quantity, audit.reason '
        'FROM transactions AS trade '
        'JOIN transaction_revisions AS audit ON audit.transaction_id = trade.id AND audit.version = trade.version '
        'WHERE trade.portfolio_id = :account'
    ), {'account': account}).all()
    assert {row.id: row.reason for row in rows} == revisions
    assert {(version, voided, quantity) for _, version, voided, quantity, _ in rows} == {
        (2, False, Decimal(2)), (2, True, Decimal(1)),
    }


def main():
    url = make_url(os.environ['DATABASE_URL'])
    if (url.database != 'atlas_acceptance' or url.host != 'atlas-hosting-db' or
            os.environ.get('ATLAS_VERIFY_WRITES') != '1'):
        raise RuntimeError('O ensaio exige o PostgreSQL descartável do CI.')
    engine = create_engine(url)
    with engine.connect() as db:
        check_fresh_database(db)

    with httpx.Client(base_url='http://127.0.0.1:8080', trust_env=False,
                      auth=(os.environ['PREVIEW_USER'], os.environ['PREVIEW_PASSWORD']), timeout=30) as client:
        result = exercise_gateway(client)

    with engine.connect() as db:
        check_persisted_result(db, *result)
    print('ATLAS_VERIFY_WRITES passed: correction, idempotent import and reversal, JSON/CSV, PostgreSQL audit')


if __name__ == '__main__':
    main()

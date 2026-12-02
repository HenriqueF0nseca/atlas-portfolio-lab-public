from decimal import Decimal
from uuid import uuid4

from fastapi.testclient import TestClient
from sqlalchemy import delete, or_

from atlas.db import CashCheckpoint, CashEntry, Portfolio, Session
from atlas.main import app


def test_cash_import_previews_atomically_and_reconciles_each_currency():
    account = str(uuid4())
    with Session.begin() as db:
        db.add(Portfolio(id=account, name='Extrato fictício'))
    path = f'/api/v1/portfolios/{account}'
    csv = ('referencia;data;tipo;moeda;valor\n'
           ';2026-01-02;OPENING;USD;100\n'
           'a;2026-01-03;DEPOSIT;USD;12,25\n'
           'b;2026-01-04;WITHDRAWAL;USD;2\n'
           'c;2026-01-04;DEPOSIT;EUR;5\n'
           ';2026-01-04;STATEMENT;USD;110,25\n')
    try:
        with TestClient(app, client=(account, 5000)) as client:
            endpoint = path + '/cash-imports'
            invalid = csv + 'extra;2026-01-05;TRANSFER;USD;10\n'
            report = client.post(endpoint + '/preview', json={'csv': invalid}).raise_for_status().json()
            assert len(report['issues']) == 1 and report['issues'][0]['line'] == 7
            assert client.post(endpoint, json={'csv': invalid, 'preview_token': report['preview_token']}).status_code == 422
            assert client.get(path + '/cash-balances').json()['data'] == []

            report = client.post(endpoint + '/preview', json={'csv': csv}).raise_for_status().json()
            assert report['ready'] == 5 and report['duplicates'] == 0
            assert client.post(endpoint, json={'csv': csv.replace('12,25', '12,50'),
                'preview_token': report['preview_token']}).status_code == 409
            payload = {'csv': csv, 'preview_token': report['preview_token']}
            assert client.post(endpoint, json=payload).raise_for_status().json() == {'inserted': 5, 'duplicates': 0}
            assert client.post(endpoint, json=payload).raise_for_status().json() == {'inserted': 0, 'duplicates': 5}
            conflict = csv.replace('12,25', '12,50')
            preview = client.post(endpoint + '/preview', json={'csv': conflict}).raise_for_status().json()
            assert preview['issues'][0]['line'] == 3
            opening = client.post(endpoint + '/preview', json={'csv': csv.replace('01-02;OPENING', '01-01;OPENING')}).json()
            assert opening['issues'][0]['line'] == 2
            data = client.get(path + '/cash-balances?as_of=2026-01-04').raise_for_status().json()
            balances = {row['currency']: row['balance'] for row in data['data']}
            assert Decimal(balances['USD']) == Decimal('110.25') and balances['EUR'] is None
            assert Decimal(data['statements'][0]['difference']) == 0
    finally:
        with Session.begin() as db:
            db.execute(delete(CashEntry).where(or_(CashEntry.from_portfolio_id == account, CashEntry.to_portfolio_id == account)))
            db.execute(delete(CashCheckpoint).where(CashCheckpoint.portfolio_id == account))
            db.execute(delete(Portfolio).where(Portfolio.id == account))

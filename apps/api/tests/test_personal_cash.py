from uuid import uuid4

from fastapi.testclient import TestClient
from sqlalchemy import text

from atlas.db import engine
from atlas.main import app
from atlas.workspaces import quoted_schema


def test_personal_month_budget_and_repeated_occurrence_do_not_change_investments():
    base = '/api/v1/personal-cash'
    original = str(uuid4())
    income = str(uuid4())
    with TestClient(app) as client:
        investment = client.get('/api/v1/portfolios/aggregated/transactions').raise_for_status().json()
        expenses = {'id': original, 'day': '2026-01-31', 'kind': 'expense', 'category': 'Casa',
                    'currency': 'EUR', 'amount': '100.12345678', 'repeat_monthly': True}
        try:
            assert client.post(base + '/entries', json=expenses).status_code == 201
            assert client.post(base + '/entries', json=expenses).status_code == 201
            assert client.post(base + '/entries', json={**expenses, 'amount': '101'}).status_code == 409
            income_fields = {'id': income, 'day': '2026-02-01', 'kind': 'income', 'category': 'Ordenado',
                             'currency': 'USD', 'amount': '1200'}
            assert client.post(base + '/entries', json=income_fields).status_code == 201
            assert client.put(base + '/budgets', json={'month': '2026-02-01', 'currency': 'EUR', 'category': 'Casa',
                                                     'amount': '100'}).status_code == 200
            february = base + '?month=2026-02-01'
            before = client.get(february).raise_for_status().json()
            assert [r['day'] for r in before['scheduled']] == ['2026-02-28']
            occurrence = base + f'/recurrences/{original}/2026-02-01'
            first = client.put(occurrence).raise_for_status().json()
            assert client.put(occurrence).raise_for_status().json() == first
            after = client.get(february).raise_for_status().json()
            assert after['scheduled'] == []
            assert after['totals']['EUR']['net'] == '-100.12345678'
            assert after['totals']['USD']['net'] == '1200.00000000'
            assert after['budgets'][0]['remaining'] == '-0.12345678'
            assert client.patch(base + '/entries/' + first['id'], json={'category': 'Habitação'}).status_code == 200
            corrected = client.get(february).raise_for_status().json()
            assert corrected['budgets'][0]['remaining'] == '100.00000000'
            assert any(row['category'] == 'Habitação' for row in corrected['categories'])
            assert client.get('/api/v1/portfolios/aggregated/transactions').json() == investment
            assert client.delete(base + '/entries/' + first['id']).status_code == 204
            assert client.put(occurrence).status_code == 409
        finally:
            with engine.begin() as connection:
                connection.execute(text('DELETE FROM personal_cash_entries WHERE repeat_source = :id'), {'id': original})
                connection.execute(text('DELETE FROM personal_cash_entries WHERE id IN (:id, :income)'), {'id': original, 'income': income})
                connection.execute(text("DELETE FROM personal_cash_budgets WHERE category = 'Casa' AND currency = 'EUR' AND month = '2026-02-01'"))


def test_personal_cash_is_private_to_the_signed_in_workspace(monkeypatch):
    monkeypatch.setenv('ATLAS_INVITES', '1')
    monkeypatch.setenv('ATLAS_PUBLIC_SIGNUP', '1')
    users = [f'cash-{uuid4().hex}'[:20] for _ in range(2)]
    host = 'https://atlas.example.test'
    origin = {'Origin': host}
    path = '/api/v1/personal-cash'
    identifier = str(uuid4())
    try:
        with TestClient(app, base_url=host) as first, TestClient(app, base_url=host) as second:
            for client, user in zip((first, second), users):
                assert client.post('/registar', data={'username': user, 'password': 'fixture-only-123'},
                                   headers=origin, follow_redirects=False).status_code == 303
            sample = {'id': identifier, 'day': '2026-02-01', 'category': 'Teste', 'kind': 'expense',
                      'currency': 'EUR', 'amount': '12.30'}
            assert first.post(path + '/entries', headers=origin, json=sample).status_code == 201
            assert first.get(path + '?month=2026-02-01').json()['entries'][0]['id'] == identifier
            assert second.get(path + '?month=2026-02-01').json()['entries'] == []
            assert second.patch(path + '/entries/' + identifier, headers=origin, json={'category': 'Outro'}).status_code == 404
    finally:
        with engine.begin() as connection:
            for name in users:
                schema = connection.scalar(text('DELETE FROM public.atlas_users WHERE username = :name RETURNING workspace'), {'name': name})
                if schema:
                    connection.exec_driver_sql(f'DROP SCHEMA {quoted_schema(schema)} CASCADE')

import base64
import re
from collections import deque
from time import monotonic
from uuid import uuid4

from fastapi.testclient import TestClient
from sqlalchemy import text

from atlas.db import engine, seed
from atlas.main import app, requests
from atlas.private_access import SESSION_COOKIE, digest
from atlas.workspaces import quoted_schema


ORIGIN = 'https://atlas.example.test'
OWNER_PASSWORD = 'owner-password-only-for-test'
GUEST_PASSWORD = 'guest-password-only-for-test'


def test_guest_recovery_and_owner_revocation_preserve_workspace(monkeypatch):
    monkeypatch.setenv('ATLAS_INVITES', '1')
    monkeypatch.setenv('ATLAS_PUBLIC_SIGNUP', '1')
    monkeypatch.setenv('PREVIEW_USER', 'atlas')
    monkeypatch.setenv('PREVIEW_PASSWORD', OWNER_PASSWORD)
    name = f'recovery-{uuid4().hex[:12]}'
    origin = {'Origin': ORIGIN}
    root = '/api/v1/portfolios'
    original = {'username': name, 'password': GUEST_PASSWORD}
    owner = {'Authorization': 'Basic ' + base64.b64encode(f'atlas:{OWNER_PASSWORD}'.encode()).decode()}
    try:
        with TestClient(app, base_url=ORIGIN) as first, TestClient(app, base_url=ORIGIN) as second:
            assert 'href="/recuperar"' in first.get('/entrar').text
            assert first.post('/registar', data=original, headers=origin, follow_redirects=False).status_code == 303
            assert second.post('/entrar', data=original, headers=origin, follow_redirects=False).status_code == 303
            ids = first.get(root).json()
            issue = '/acesso/recuperacao'
            assert first.post(issue, data={'password': GUEST_PASSWORD}).status_code == 403
            assert first.post(issue, data={'password': 'wrong'}, headers=origin).status_code == 403
            assert first.post('/acesso/utilizadores', data={'username': name, 'action': 'suspend'}, headers=origin).status_code == 403
            codes = []
            for _ in range(2):
                result = first.post(issue, data={'password': GUEST_PASSWORD}, headers=origin)
                assert result.headers['Cache-Control'] == 'no-store'
                codes.append(re.search(r'id="recovery-code"[^>]+value="([A-Za-z0-9_-]{43})"', result.text).group(1))
            assert codes[0] != codes[1]
            replacement = {**original, 'password': 'replacement-fake-password'}
            assert second.post('/recuperar', data={**replacement, 'code': codes[0]}, headers=origin).status_code == 400
            assert second.post('/recuperar', data={**replacement, 'code': codes[1]}, headers=origin, follow_redirects=False).status_code == 303
            assert first.get(root).status_code == second.get(root).status_code == 401
            assert first.post('/recuperar', data={**replacement, 'code': codes[1]}, headers=origin).status_code == 400
            assert first.post('/entrar', data=original, headers=origin).status_code == 401
            assert first.post('/entrar', data=replacement, headers=origin, follow_redirects=False).status_code == 303
            assert first.get(root).json() == ids
            admin = '/acesso/utilizadores'
            assert name in second.get(admin, headers=owner).text
            code_before_suspension = re.search(r'id="recovery-code"[^>]+value="([A-Za-z0-9_-]{43})"',
                first.post(issue, data={'password': replacement['password']}, headers=origin).text).group(1)
            assert second.post(admin, data={'username': name, 'action': 'suspend'}, headers={**owner, **origin}, follow_redirects=False).status_code == 303
            assert first.get(root).status_code == 401
            assert first.post('/entrar', data=replacement, headers=origin).status_code == 401
            assert first.post('/recuperar', data={**replacement, 'code': code_before_suspension}, headers=origin).status_code == 400
            assert second.post(admin, data={'username': name, 'action': 'restore'}, headers={**owner, **origin}, follow_redirects=False).status_code == 303
            assert first.post('/entrar', data=replacement, headers=origin, follow_redirects=False).status_code == 303
            assert first.get(root).json() == ids
    finally:
        with engine.begin() as connection:
            schema = connection.scalar(text('DELETE FROM public.atlas_users WHERE username = :name RETURNING workspace'), {'name': name})
            if schema:
                connection.exec_driver_sql(f'DROP SCHEMA {quoted_schema(schema)} CASCADE')


def test_public_registration_provisions_isolated_accounts(monkeypatch):
    monkeypatch.setenv('ATLAS_INVITES', '1')
    monkeypatch.setenv('PREVIEW_USER', 'atlas')
    names = [f'public-{uuid4().hex[:12]}' for _ in range(2)]
    origin = {'Origin': ORIGIN}
    root = '/api/v1/portfolios'
    try:
        with TestClient(app, base_url=ORIGIN) as first, TestClient(app, base_url=ORIGIN) as second:
            monkeypatch.setenv('ATLAS_PUBLIC_SIGNUP', '0')
            assert first.get('/registar').status_code == 404
            assert 'href="/registar"' not in first.get('/entrar').text
            monkeypatch.setenv('ATLAS_PUBLIC_SIGNUP', '1')
            assert 'href="/registar"' in first.get('/entrar').text
            assert first.get(root).status_code == 401
            body = {'username': names[0], 'password': GUEST_PASSWORD}
            assert first.post('/registar', data=body).status_code == 403
            assert first.post('/registar', data={**body, 'username': 'ATLAS'}, headers=origin).status_code == 409
            assert first.post('/registar', data={**body, 'password': 'curta'}, headers=origin).status_code == 400
            ids = []
            for client, name in zip((first, second), names):
                signup = client.post('/registar', data={**body, 'username': name}, headers=origin, follow_redirects=False)
                assert signup.status_code == 303 and signup.headers['Location'] == '/portfolio'
                assert 'Secure' in signup.headers['Set-Cookie'] and 'HttpOnly' in signup.headers['Set-Cookie']
                [account] = client.get(root).raise_for_status().json()
                ids.append(account['id'])
                assert client.get(root + '/aggregated/transactions').json() == []
            assert ids[0] != ids[1]
            assert second.get(f'{root}/{ids[0]}/transactions').status_code == 404
            with engine.connect() as connection:
                workspace_name = connection.scalar(text('SELECT workspace FROM public.atlas_users WHERE username = :name'),
                                                   {'name': names[0]})
            key = ('workspace', workspace_name)
            requests[key] = deque([monotonic()] * 120)
            try:
                assert first.get(root).status_code == 429
                assert second.get(root).status_code == 200
            finally:
                requests.pop(key, None)
            assert second.get('/convites').status_code == 403
            assert second.post('/registar', data=body, headers=origin).status_code == 409
            first.post('/sair', headers=origin)
            assert first.get(root).status_code == 401
            assert first.post('/entrar', data=body, headers=origin, follow_redirects=False).status_code == 303
            assert [account['id'] for account in first.get(root).json()] == [ids[0]]
    finally:
        with engine.begin() as connection:
            schemas = connection.execute(text(
                'DELETE FROM public.atlas_users WHERE username IN (:a, :b) RETURNING workspace'
            ), dict(zip(('a', 'b'), names))).scalars().all()
            for schema in schemas:
                connection.exec_driver_sql(f'DROP SCHEMA {quoted_schema(schema)} CASCADE')


def test_invites_are_single_use_and_guest_ledgers_are_private(monkeypatch):
    monkeypatch.setenv('ATLAS_INVITES', '1')
    monkeypatch.setenv('PREVIEW_USER', 'atlas')
    monkeypatch.setenv('PREVIEW_PASSWORD', OWNER_PASSWORD)
    seed()
    owner = {'Authorization': 'Basic ' + base64.b64encode(f'atlas:{OWNER_PASSWORD}'.encode()).decode()}
    origin = {'Origin': ORIGIN}
    alpha, beta = (prefix + uuid4().hex[:12] for prefix in ('alpha', 'beta'))
    root = '/api/v1/portfolios'

    with TestClient(app, base_url=ORIGIN) as browser:
        assert browser.get(root).status_code == 401
        assert browser.get(root, headers={'X-Atlas-Workspace': 'public'}).status_code == 401
        assert browser.post('/convites', headers=origin).status_code == 403
        assert browser.post('/convites', headers={**owner, 'Origin': 'https://example.com'}).status_code == 403
        tokens = []
        for _ in range(2):
            response = browser.post('/convites', headers={**owner, **origin})
            token = re.search(r'/convite#([A-Za-z0-9_-]{43})', response.raise_for_status().text)
            assert token
            tokens.append(token.group(1))
        assert len(set(tokens)) == 2

    try:
        with TestClient(app, base_url=ORIGIN) as first, TestClient(app, base_url=ORIGIN) as second:
            for client, user, invite in zip((first, second), (alpha, beta), tokens):
                credentials = {'token': invite, 'username': user, 'password': GUEST_PASSWORD}
                response = client.post('/convite', data=credentials, headers=origin, follow_redirects=False)
                assert response.status_code == 303
                assert 'Secure' in response.headers['Set-Cookie'] and 'HttpOnly' in response.headers['Set-Cookie']
                assert client.post('/convite', data=credentials, headers=origin).status_code == 400
                assert client.get(root + '/demo/transactions').status_code == 404
                assert client.get(root + '/aggregated/transactions').json() == []
                assert client.get('/convites').status_code == 403
                assert client.get('/api/v1/market-cache').status_code == 404

            account = first.post(root, json={'name': 'Private fixture'}, headers=origin).json()['id']
            with engine.begin() as connection:
                schema = connection.execute(text(
                    'SELECT workspace FROM public.atlas_users WHERE username = :username'
                ), {'username': alpha}).scalar_one()
                assert re.fullmatch(r'atlas_guest_[0-9a-f]{32}', schema)
                connection.execute(text(f'INSERT INTO "{schema}".instruments (id, name, currency, exchange) '
                                        "VALUES ('AMD.US', 'AMD fixture', 'USD', 'US')"))
            trade = {'instrument_id': 'AMD.US', 'date': '2026-01-02', 'currency': 'USD',
                     'side': 'BUY', 'quantity': '1', 'price': '12.34'}
            assert first.post(f'{root}/{account}/transactions', json=trade, headers=origin).status_code == 201
            assert second.get(f'{root}/{account}/transactions').status_code == 404
            assert second.get(f'{root}/{account}/exports/transactions').status_code == 404
            assert second.post(f'{root}/{account}/transactions', json=trade, headers=origin).status_code == 404
            [exported] = first.get(f'{root}/{account}/exports/transactions').json()['data']
            assert exported['portfolio_id'] == account
            assert second.get(f'{root}/aggregated/exports/transactions').json()['data'] == []
            assert first.get(root + '/preferences').status_code == 200
            layout = root + '/preferences/dashboard'
            default_cards = ['positions', 'sales', 'allocation', 'dividends', 'performance', 'transactions']
            assert second.get(layout).json() == {'cards': default_cards}
            with engine.begin() as connection:
                schema = connection.scalar(text('SELECT workspace FROM public.atlas_users WHERE username = :name'), {'name': alpha})
                connection.exec_driver_sql(f'SET LOCAL search_path TO {quoted_schema(schema)}')
                connection.execute(text("INSERT INTO portfolio_preferences (id, dashboard_cards) VALUES (1, '[\"performance\"]')"))
            assert first.get(layout).json() == {'cards': ['positions', 'sales', 'performance', 'transactions']}
            assert first.put(layout, headers=origin, json={'cards': ['allocation', 'allocation']}).status_code == 422
            first_cards = ['transactions', 'performance', 'allocation', 'positions']
            assert first.put(layout, headers=origin, json={'cards': first_cards}).status_code == 200
            assert first.get(layout).json() == {'cards': first_cards}
            assert second.get(layout).json() == {'cards': default_cards}
            assert first.get(layout, headers=owner).json() == {'cards': default_cards}
            recent = root + '/preferences/recent-searches'
            assert first.post(recent, headers=origin, json={'term': '  '}).status_code == 422
            assert first.post(recent, headers=origin, json={'term': ' TESTE.US '}).json() == ['TESTE.US']
            assert first.post(recent, headers=origin, json={'term': 'teste.us'}).json() == ['teste.us']
            assert first.get(recent).json() == ['teste.us']
            assert second.get(recent).json() == []
            assert first.get(recent, headers=owner).json() == []
            assert second.delete(recent, headers=origin).status_code == 204
            assert first.get(recent).json() == ['teste.us']
            assert first.post('/sair', headers=origin, follow_redirects=False).status_code == 303
            assert first.get(root).status_code == 401
            assert first.post('/entrar', headers=origin, follow_redirects=False,
                              data={'username': alpha, 'password': GUEST_PASSWORD}).status_code == 303
            assert any(row['id'] == account for row in first.get(root).json())
            assert first.get(recent).json() == ['teste.us']
            assert first.delete(recent, headers=origin).status_code == 204
            assert first.get(recent).json() == []
            assert first.get(layout).json() == {'cards': first_cards}
            manual = '/api/v1/manual-wealth'
            asset = str(uuid4())
            assert first.post(manual + '/assets', headers=origin, json={'id': asset, 'name': 'Imóvel fictício',
                'kind': 'real_estate', 'currency': 'EUR'}).status_code == 201
            assert second.get(manual).json()['assets'] == []
            valuation = manual + f'/assets/{asset}/valuations/2026-01-02'
            assert second.put(valuation, headers=origin, json={'amount': '1'}).status_code == 404
            assert first.put(valuation, headers=origin, json={'amount': '123'}).status_code == 200
            notifications = '/api/v1/notifications/preferences'
            assert first.put(notifications, headers=origin, json={'payments': True}).json() == {'payments': True}
            assert second.get(notifications).json() == {'payments': False}
            assert all(row['id'] != account for row in first.get(root, headers=owner).json())
            with engine.begin() as connection:
                connection.execute(text(
                    "UPDATE public.atlas_sessions SET expires_at = now() - interval '1 second' WHERE digest = :digest"
                ), {'digest': digest(first.cookies[SESSION_COOKIE])})
            assert first.get(root).status_code == 401
            assert second.get(root).status_code == 200
    finally:
        with engine.begin() as connection:
            schemas = connection.execute(text(
                'DELETE FROM public.atlas_users WHERE username IN (:a, :b) RETURNING workspace'
            ), {'a': alpha, 'b': beta}).scalars().all()
            for schema in schemas:
                if re.fullmatch(r'atlas_guest_[0-9a-f]{32}', schema):
                    connection.execute(text(f'DROP SCHEMA "{schema}" CASCADE'))

import json
import os
import secrets
import socket
import subprocess
import sys
import time
from contextlib import ExitStack, contextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path
from uuid import uuid4

import httpx
import psycopg
import pytest
from psycopg import sql
from sqlalchemy.engine import make_url


ROOT = Path(__file__).resolve().parents[3]
API = ROOT / 'apps' / 'api'
WEB = ROOT / 'apps' / 'web'
PREFIX = '/api/v1'


def available_port():
    with socket.socket() as listener:
        listener.bind(('127.0.0.1', 0))
        return listener.getsockname()[1]


@contextmanager
def running(args, directory, env):
    with subprocess.Popen(args, cwd=directory, env={**os.environ, **env}) as process:
        try:
            yield process
        finally:
            process.terminate()
            try:
                process.wait(timeout=8)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait()


def wait_ready(process, url):
    for _ in range(80):
        if process.poll() is not None:
            pytest.fail('O processo de aceitação terminou antes de estar pronto.')
        try:
            if httpx.get(url, timeout=1).is_success:
                return
        except httpx.TransportError:
            pass
        time.sleep(0.1)
    pytest.fail('O processo de aceitação não respondeu ao healthcheck.')


@contextmanager
def workspace(admin, base, label):
    name = f'atlas_isolation_{uuid4().hex}'
    password = secrets.token_urlsafe(32)
    identifier = sql.Identifier(name)
    admin.execute(sql.SQL('CREATE ROLE {} LOGIN PASSWORD {}').format(identifier, sql.Literal(password)))
    try:
        admin.execute(sql.SQL('CREATE DATABASE {} OWNER {}').format(identifier, identifier))
        try:
            admin.execute(sql.SQL('REVOKE CONNECT ON DATABASE {} FROM PUBLIC').format(identifier))
            database = base.set(username=name, password=password, database=name)
            env = {'DATABASE_URL': database.render_as_string(hide_password=False), 'EODHD_API_KEY': '',
                   'TWELVEDATA_API_KEY': '', 'ATLAS_OWNER_WORKSPACE': '1'}
            subprocess.run([sys.executable, '-m', 'alembic', 'upgrade', 'head'], cwd=API,
                           env={**os.environ, **env}, check=True)
            subprocess.run([sys.executable, '-c', 'from atlas.db import seed; seed()'], cwd=API,
                           env={**os.environ, **env}, check=True)
            port = available_port()
            origin = f'http://127.0.0.1:{port}'
            with running([sys.executable, '-m', 'uvicorn', 'atlas.main:app', '--host', '127.0.0.1',
                          '--port', str(port), '--no-access-log'], API, env) as process:
                wait_ready(process, origin + PREFIX + '/health')
                yield database, {
                    'username': label, 'password': secrets.token_urlsafe(32),
                    'expiresAt': (datetime.now(timezone.utc) + timedelta(minutes=5)).isoformat(),
                    'nextOrigin': f'http://127.0.0.1:{available_port()}', 'apiOrigin': origin,
                }
        finally:
            admin.execute(sql.SQL('DROP DATABASE {}').format(identifier))
    finally:
        admin.execute(sql.SQL('DROP ROLE {}').format(identifier))


def pg(url):
    return url.set(drivername='postgresql').render_as_string(hide_password=False)


def test_two_owner_workspaces_isolate_reads_writes_exports_and_cash():
    raw = os.getenv('ATLAS_ISOLATION_TEST_DATABASE_URL')
    if not raw:
        pytest.skip('Requer o PostgreSQL descartável de aceitação.')
    base = make_url(raw)
    if base.host not in {'127.0.0.1', 'localhost'} or base.database not in {'atlas_ci', 'atlas_isolation_test'}:
        pytest.fail('Use um PostgreSQL de teste local com base atlas_ci ou atlas_isolation_test.')
    if base.query:
        pytest.fail('Use um DSN TCP direto e sem opções adicionais.')

    trade_body = {'instrument_id': 'AMD.US', 'side': 'BUY', 'currency': 'USD',
                  'date': '2026-01-02', 'quantity': '1', 'price': '223.47'}
    with ExitStack() as stack:
        admin = stack.enter_context(psycopg.connect(pg(base), autocommit=True))
        workspaces = [stack.enter_context(workspace(admin, base, owner)) for owner in ('owner-a', 'owner-b')]
        port = available_port()
        origin = f'http://127.0.0.1:{port}'
        gateway = stack.enter_context(running(['node', 'preview-server.mjs'], WEB, {
            'PORT': str(port), 'ATLAS_OWNER_WORKSPACES': json.dumps([owner for _, owner in workspaces]),
        }))
        wait_ready(gateway, origin + '/_preview/health')
        clients = [stack.enter_context(httpx.Client(base_url=origin + PREFIX,
                   auth=(owner['username'], owner['password']))) for _, owner in workspaces]
        accounts, trades = [], []
        for client, (_, owner) in zip(clients, workspaces, strict=True):
            account = client.post('/portfolios', json={'name': owner['username']}).raise_for_status().json()['id']
            trade = client.post(f'/portfolios/{account}/transactions', json=trade_body).raise_for_status().json()['id']
            accounts.append(account)
            trades.append(trade)

        for own, other in ((0, 1), (1, 0)):
            client, own_account, other_account = clients[own], accounts[own], accounts[other]
            other_transaction = f'/portfolios/{own_account}/transactions/{trades[other]}'
            assert {row['id'] for row in client.get('/portfolios').raise_for_status().json()} == {own_account, 'demo'}
            assert client.get(f'/portfolios/{other_account}/transactions').status_code == 404
            assert client.patch(f'/portfolios/{other_account}', json={'name': 'Test cross-owner'}).status_code == 404
            assert client.post(f'/portfolios/{other_account}/transactions', json=trade_body).status_code == 404
            assert client.get(other_transaction + '/revisions').status_code == 404
            correction = {'date': '2026-01-02', 'quantity': '2', 'price': '223.47', 'version': 1, 'reason': 'Test cross-owner'}
            assert client.patch(other_transaction, json=correction).status_code == 404
            assert client.post('/cash-entries', json={
                'request_id': str(uuid4()), 'kind': 'TRANSFER', 'date': '2026-01-02', 'currency': 'USD',
                'amount': '10', 'from_portfolio_id': own_account, 'to_portfolio_id': other_account,
            }).status_code == 404
            assert client.get(f'/portfolios/{other_account}/exports/transactions?format=csv').status_code == 404
            export = client.get('/portfolios/aggregated/exports/transactions').raise_for_status()
            assert export.headers['cache-control'] == 'private, no-store'
            assert {row['id'] for row in export.json()['data']} == {trades[own], 'demo-amd-20260102'}
            csv = client.get('/portfolios/aggregated/exports/transactions?format=csv').raise_for_status()
            assert own_account in csv.text and other_account not in csv.text
            assert client.get('/market-cache').status_code == 404
            assert client.get('/market-health').status_code == 404

            database, owner = workspaces[own]
            with httpx.Client(base_url=owner['apiOrigin'] + PREFIX) as upstream:
                assert upstream.get('/market-cache').status_code == 404
                assert upstream.delete('/market-cache/eod').status_code == 404
                assert upstream.get('/market-health').status_code == 404
            with psycopg.connect(pg(database)) as connection:
                assert connection.execute('SELECT id FROM transactions WHERE portfolio_id = %s',
                                          (own_account,)).fetchall() == [(trades[own],)]
                assert connection.execute('SELECT count(*) FROM cash_entries').fetchone() == (0,)
            with pytest.raises(psycopg.OperationalError, match='permission denied for database'):
                psycopg.connect(pg(database.set(database=workspaces[other][0].database)))

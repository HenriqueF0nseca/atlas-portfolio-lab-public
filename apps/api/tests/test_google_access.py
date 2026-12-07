import json
import time
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from urllib.parse import parse_qs, urlsplit
from uuid import uuid4

import httpx
import pytest
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from fastapi.testclient import TestClient
from google.auth import crypt, jwt
from sqlalchemy import text

from atlas import google_access, private_access
from atlas.db import engine
from atlas.main import app
from atlas.workspaces import quoted_schema

ORIGIN = 'https://atlas.example.test'
PASSWORD = 'atlas-test-password'


def test_google_token_checks_signature_audience_and_nonce(monkeypatch):
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    issuer = x509.Name([x509.NameAttribute(x509.NameOID.COMMON_NAME, 'Atlas fixture')])
    now = datetime.now(timezone.utc)
    cert = (x509.CertificateBuilder().subject_name(issuer).issuer_name(issuer).public_key(key.public_key())
            .serial_number(x509.random_serial_number()).not_valid_before(now - timedelta(minutes=1))
            .not_valid_after(now + timedelta(minutes=10)).sign(key, hashes.SHA256()))
    certs = json.dumps({'test-key': cert.public_bytes(serialization.Encoding.PEM).decode()}).encode()
    signer = crypt.RSASigner.from_string(key.private_bytes(
        serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()), key_id='test-key')
    monkeypatch.setattr(google_access, 'GoogleRequest',
                        lambda session: lambda url, **kwargs: SimpleNamespace(status=200, data=certs))
    config = google_access.GoogleConfig('atlas-test-client', 'atlas-test-secret', ORIGIN)
    flow = google_access.GoogleFlow.start('login')
    claims = {'iss': 'https://accounts.google.com', 'aud': config.client_id, 'sub': 'test-identifier',
              'iat': int(time.time()) - 1, 'exp': int(time.time()) + 600, 'nonce': flow.nonce()}

    def exchange(url, *, timeout, data):
        assert url == 'https://oauth2.googleapis.com/token' and timeout == 8
        assert data['code_verifier'] == flow.verifier and data['redirect_uri'] == config.redirect_uri
        return httpx.Response(200, request=httpx.Request('POST', url), json={'id_token': jwt.encode(signer, claims).decode()})

    monkeypatch.setattr(google_access.httpx, 'post', exchange)
    assert google_access.google_subject(config, 'artificial-code', flow) == 'test-identifier'
    for field, invalid in [('aud', 'other-client'), ('nonce', 'different-challenge'), ('iss', 'https://other.invalid')]:
        correct = claims[field]
        claims[field] = invalid
        with pytest.raises(google_access.GoogleAccessError):
            google_access.google_subject(config, 'artificial-code', flow)
        claims[field] = correct
def test_google_login_registers_an_isolated_account_and_checks_state(monkeypatch):
    subject = uuid4().hex
    username = google_settings(monkeypatch, subject)
    root = '/api/v1/portfolios'
    try:
        with TestClient(app, base_url=ORIGIN) as first, TestClient(app, base_url=ORIGIN) as second:
            login_page = first.get('/entrar')
            assert 'Continuar com Google' in login_page.text
            assert "form-action 'self' https://accounts.google.com;" in login_page.headers['Content-Security-Policy']
            embedded = first.get('/entrar', headers={'User-Agent': 'Android; wv)'})
            assert 'Continuar com Google' not in embedded.text
            assert "form-action 'self';" in embedded.headers['Content-Security-Policy']
            assert first.post('/entrar/google', data={}).status_code == 403
            state = start(first)
            assert callback(second, state).status_code == 400
            assert callback(first, 'invalid').status_code == 400
            state = start(first)
            assert callback(first, state).headers['Location'] == '/portfolio'
            assert callback(first, state).status_code == 400
            [portfolio] = first.get(root).raise_for_status().json()
            assert first.get(root + '/aggregated/transactions').json() == []
            assert second.get(root).status_code == 401
            assert callback(second, start(second)).headers['Location'] == '/portfolio'
            assert second.get(root).json() == [portfolio]
            with engine.begin() as connection:
                connection.execute(text('UPDATE public.atlas_users SET disabled_at = now() WHERE google_subject = :subject'),
                                   {'subject': subject})
            assert second.get(root).status_code == 401
            assert callback(second, start(second)).status_code == 403
    finally:
        cleanup(username, subject)


def test_link_requires_password_and_same_session_and_preserves_existing_portfolio(monkeypatch):
    subject = uuid4().hex
    username = google_settings(monkeypatch, subject)
    credentials = {'username': username, 'password': PASSWORD}
    root = '/api/v1/portfolios'
    try:
        with TestClient(app, base_url=ORIGIN) as first, TestClient(app, base_url=ORIGIN) as second:
            assert first.post('/registar', data=credentials, headers={'Origin': ORIGIN},
                              follow_redirects=False).status_code == 303
            original = first.get(root).raise_for_status().json()
            assert first.post('/acesso/google', data={'password': 'wrong'}, headers={'Origin': ORIGIN}).status_code == 403
            state = start(first, link=True)
            first.post('/sair', headers={'Origin': ORIGIN}, follow_redirects=False)
            assert callback(first, state).status_code == 400
            first.post('/entrar', data=credentials, headers={'Origin': ORIGIN}, follow_redirects=False)
            assert callback(first, start(first, link=True)).headers['Location'] == '/acesso'
            assert callback(second, start(second)).headers['Location'] == '/portfolio'
            assert second.get(root).json() == original
    finally:
        cleanup(username, subject)


def google_settings(monkeypatch, subject):
    for key, value in {'ATLAS_INVITES': '1', 'ATLAS_PUBLIC_SIGNUP': '1', 'PREVIEW_USER': 'atlas',
                       'ATLAS_GOOGLE_CLIENT_ID': 'client.apps.googleusercontent.com',
                       'ATLAS_GOOGLE_CLIENT_SECRET': 'test-only-secret', 'ATLAS_GOOGLE_ORIGIN': ORIGIN}.items():
        monkeypatch.setenv(key, value)
    monkeypatch.setattr(private_access, 'google_subject', lambda config, code, flow: subject)
    return 'test-' + uuid4().hex[:12]


def start(client, *, link=False):
    path = '/acesso/google' if link else '/entrar/google'
    form = {'password': PASSWORD} if link else {}
    response = client.post(path, data=form, headers={'Origin': ORIGIN}, follow_redirects=False)
    url = urlsplit(response.headers['Location'])
    params = parse_qs(url.query)
    assert url.netloc == 'accounts.google.com'
    assert params['scope'] == ['openid email'] and params['code_challenge_method'] == ['S256']
    assert 'HttpOnly' in response.headers['Set-Cookie'] and 'Secure' in response.headers['Set-Cookie']
    return params['state'][0]


def callback(client, state):
    return client.get('/entrar/google/retorno', params={'state': state, 'code': 'artificial-code'}, follow_redirects=False)


def cleanup(username, subject):
    with engine.begin() as connection:
        schemas = connection.execute(text(
            'DELETE FROM public.atlas_users WHERE username = :username OR google_subject = :subject RETURNING workspace'
        ), {'username': username, 'subject': subject}).scalars().all()
        for schema in schemas:
            connection.exec_driver_sql(f'DROP SCHEMA {quoted_schema(schema)} CASCADE')

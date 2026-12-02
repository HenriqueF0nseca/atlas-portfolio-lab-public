import base64
import hashlib
import os
import re
import secrets
import time
from collections import deque
from datetime import datetime, timedelta, timezone
from threading import Lock, Semaphore
from urllib.parse import parse_qs

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse, RedirectResponse
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError
from starlette.concurrency import run_in_threadpool

from .access_pages import credentials_page, invite_page, page
from .db import engine
from .workspaces import provision_workspace, workspace

router = APIRouter(include_in_schema=False)
SESSION_COOKIE = '__Host-atlas_session'
_token_pattern = re.compile(r'[A-Za-z0-9_-]{43}')
_name_pattern = re.compile(r'[a-z0-9][a-z0-9._-]{2,31}')
_public_paths = {'/api/v1/health', '/entrar', '/convite', '/registar'}
_access_paths = {'/entrar', '/convite', '/registar', '/convites', '/sair', '/acesso'}
_session_lifetime = timedelta(days=7)
_password_slots = Semaphore(2)
_provision_lock = Lock()
_registration_lock = Lock()
_registrations = deque()


def enabled():
    return os.getenv('ATLAS_INVITES') == '1'


def public_signup_enabled():
    return enabled() and os.getenv('ATLAS_PUBLIC_SIGNUP') == '1'


def registration_retry_after():
    with _registration_lock:
        now = time.monotonic()
        while _registrations and now - _registrations[0] >= 60:
            _registrations.popleft()
        if len(_registrations) >= 12:
            return max(1, int(60 - (now - _registrations[0])) + 1)
        _registrations.append(now)
    return None


def digest(value):
    return hashlib.sha256(value.encode()).hexdigest()


def matches(left, right):
    return secrets.compare_digest(digest(left), digest(right))


def owner_session_digest(token):
    secret = os.getenv('PREVIEW_PASSWORD', '')
    return hashlib.sha256(f'owner:{secret}:{token}'.encode()).hexdigest()


def password_key(password, salt):
    with _password_slots:
        return hashlib.scrypt(password.encode(), salt=salt, n=32768, r=8, p=1, maxmem=48 * 1024**2).hex()


# Fixed salt and dummy digest make unknown usernames perform the same key derivation as known usernames.
_dummy_key = '0' * 32 + ':' + '0' * 128


def authenticate(request):
    authorization = request.headers.get('authorization', '')
    name, password = os.getenv('PREVIEW_USER', ''), os.getenv('PREVIEW_PASSWORD', '')
    if name and password and authorization:
        expected = 'Basic ' + base64.b64encode(f'{name}:{password}'.encode()).decode()
        if matches(authorization, expected):
            return True, None
    token = request.cookies.get(SESSION_COOKIE, '')
    if not _token_pattern.fullmatch(token):
        return False, None
    with engine.connect() as connection:
        result = connection.execute(text(
            'SELECT s.username, u.workspace FROM public.atlas_sessions s '
            'LEFT JOIN public.atlas_users u ON u.username = s.username '
            'WHERE s.expires_at > now() AND ((s.username IS NULL AND s.digest = :owner) '
            'OR (s.username IS NOT NULL AND s.digest = :guest))'
        ), {'owner': owner_session_digest(token), 'guest': digest(token)}).one_or_none()
    if result is None:
        return False, None
    return result.username is None, result.workspace


class PrivateWorkspaceMiddleware:
    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope['type'] != 'http' or not enabled():
            await self.app(scope, receive, send)
            return
        path = scope['path']
        if path == '/api/v1/health':
            await self.app(scope, receive, send)
            return
        request = Request(scope, receive)
        owner, name = await run_in_threadpool(authenticate, request)
        request.state.owner = owner
        request.state.signed_in = owner or bool(name)
        if path in _access_paths and request.method == 'POST':
            origin = request.headers.get('origin', '')
            original_host = request.headers.get('x-atlas-origin-host', request.headers.get('host', ''))
            if not original_host or origin not in {f'https://{original_host}', f'http://{original_host}'}:
                await page('Pedido recusado', '<p>Abre o formulário no Atlas e tenta novamente.</p>', status=403)(scope, receive, send)
                return
        if name and path.split('/')[3:4] in (['market-cache'], ['market-health']):
            await JSONResponse({'detail': 'Recurso indisponível.'}, status_code=404)(scope, receive, send)
            return
        if path not in _public_paths and path not in _access_paths and not request.state.signed_in:
            await JSONResponse({'detail': 'Entra no Atlas para continuar.'}, status_code=401)(scope, receive, send)
            return
        marker = workspace.set(name)
        try:
            await self.app(scope, receive, send)
        finally:
            workspace.reset(marker)


async def fields(request):
    if request.headers.get('content-type', '').split(';')[0] != 'application/x-www-form-urlencoded':
        return {}
    body = bytearray()
    async for piece in request.stream():
        if len(body) + len(piece) > 4096:
            return {}
        body.extend(piece)
    try:
        values = parse_qs(body.decode(), max_num_fields=5)
    except (ValueError, UnicodeError):
        return {}
    return {name: entries[0] for name, entries in values.items() if len(entries) == 1}


def new_session(connection, username):
    token = secrets.token_urlsafe(32)
    connection.execute(text('DELETE FROM public.atlas_sessions WHERE expires_at <= now()'))
    connection.execute(text(
        'INSERT INTO public.atlas_sessions (digest, username, expires_at) VALUES (:digest, :username, :expires)'
    ), {'digest': digest(token) if username else owner_session_digest(token), 'username': username,
        'expires': datetime.now(timezone.utc) + _session_lifetime})
    return token


def signed_in(token, destination='/portfolio'):
    response = RedirectResponse(destination, status_code=303, headers={'Cache-Control': 'no-store'})
    response.set_cookie(SESSION_COOKIE, token, max_age=int(_session_lifetime.total_seconds()),
                        httponly=True, secure=True, samesite='lax')
    return response


def sign_in(username, password):
    owner = os.getenv('PREVIEW_USER', '')
    owner_password = os.getenv('PREVIEW_PASSWORD', '')
    if username == owner and owner_password and matches(password, owner_password):
        with engine.begin() as connection:
            return new_session(connection, None)
    with engine.connect() as connection:
        stored = connection.execute(text(
            'SELECT password_hash FROM public.atlas_users WHERE username = :username'
        ), {'username': username}).scalar_one_or_none()
    salt, expected = (stored or _dummy_key).split(':')
    if matches(password_key(password, bytes.fromhex(salt)), expected) and stored:
        with engine.begin() as connection:
            return new_session(connection, username)
    return None


class UnavailableInvite(Exception):
    pass


class UnavailableUsername(Exception):
    pass


def register(username, password, token=None):
    with _provision_lock, engine.begin() as connection:
        if token is not None:
            active = connection.execute(text(
                'UPDATE public.atlas_invites SET used_at = now() '
                'WHERE digest = :digest AND used_at IS NULL AND expires_at > now() RETURNING digest'
            ), {'digest': digest(token)}).scalar_one_or_none()
            if active is None:
                raise UnavailableInvite
        if connection.scalar(text('SELECT 1 FROM public.atlas_users WHERE username = :username'), {'username': username}):
            raise UnavailableUsername
        salt = secrets.token_bytes(16)
        password_hash = f'{salt.hex()}:{password_key(password, salt)}'
        name = provision_workspace(connection)
        connection.execute(text(
            'INSERT INTO public.atlas_users (username, password_hash, workspace) VALUES (:username, :password, :workspace)'
        ), {'username': username, 'password': password_hash, 'workspace': name})
        return new_session(connection, username)


def unavailable():
    return page('Página indisponível', '<p>O acesso por convite está desativado.</p>', status=404)


@router.get('/entrar')
def login_page():
    return credentials_page(show_signup=public_signup_enabled()) if enabled() else unavailable()


@router.post('/entrar')
async def login(request: Request):
    if not enabled():
        return unavailable()
    values = await fields(request)
    submitted_name = values.get('username', '').strip()
    username = submitted_name if submitted_name == os.getenv('PREVIEW_USER') else submitted_name.lower()
    password = values.get('password', '')
    token = None
    if 1 <= len(username) <= 32 and 1 <= len(password) <= 128:
        token = await run_in_threadpool(sign_in, username, password)
    if not token:
        return credentials_page(show_signup=public_signup_enabled(), error='Confirma o utilizador e a palavra-passe.', status=401)
    return signed_in(token, '/acesso' if username == os.getenv('PREVIEW_USER') else '/portfolio')


@router.get('/convite')
def join_page():
    return credentials_page(join=True) if enabled() else unavailable()


@router.post('/convite')
async def join(request: Request):
    if not enabled():
        return unavailable()
    values = await fields(request)
    token = values.get('token', '')
    username = values.get('username', '').strip().lower()
    password = values.get('password', '')
    if not _token_pattern.fullmatch(token):
        return credentials_page(join=True, error='Abre o link completo do convite.', status=400)
    if not _name_pattern.fullmatch(username) or not 12 <= len(password) <= 128:
        return credentials_page(join=True, token=token, status=400,
                                error='Usa 3 a 32 caracteres no utilizador (letras, números, ponto, hífen ou sublinhado) e pelo menos 12 na palavra-passe.')
    try:
        if username == os.getenv('PREVIEW_USER', '').lower():
            return credentials_page(join=True, token=token, error='Escolhe outro nome de utilizador.', status=409)
        session = await run_in_threadpool(register, username, password, token)
    except UnavailableInvite:
        return credentials_page(join=True, error='O convite expirou ou já foi usado.', status=400)
    except (IntegrityError, UnavailableUsername):
        return credentials_page(join=True, token=token, error='Escolhe outro nome de utilizador.', status=409)
    return signed_in(session)


@router.get('/registar')
def signup_page():
    if not public_signup_enabled():
        return page('Registo indisponível', '<p><a href="/entrar">Entrar no Atlas</a></p>', status=404)
    return credentials_page(signup=True)


@router.post('/registar')
async def signup(request: Request):
    if not public_signup_enabled():
        return signup_page()
    values = await fields(request)
    username = values.get('username', '').strip().lower()
    password = values.get('password', '')
    if not _name_pattern.fullmatch(username) or not 12 <= len(password) <= 128:
        return credentials_page(signup=True, status=400,
                                error='Usa 3 a 32 caracteres no utilizador e pelo menos 12 na palavra-passe.')
    if username == os.getenv('PREVIEW_USER', '').lower():
        return credentials_page(signup=True, error='Escolhe outro nome de utilizador.', status=409)
    retry = registration_retry_after()
    if retry is not None:
        response = credentials_page(signup=True, error='Há demasiadas tentativas de registo. Tenta novamente daqui a um minuto.', status=429)
        response.headers['Retry-After'] = str(retry)
        return response
    try:
        token = await run_in_threadpool(register, username, password)
    except (IntegrityError, UnavailableUsername):
        return credentials_page(signup=True, error='Escolhe outro nome de utilizador.', status=409)
    return signed_in(token)


@router.get('/acesso')
def access(request: Request):
    if not enabled():
        return unavailable()
    if not request.state.signed_in:
        return RedirectResponse('/entrar', status_code=303)
    invites = '<p><a href="/convites">Gerir convites</a></p>' if request.state.owner else ''
    return page('O teu acesso', f"""{invites}<p><a href="/portfolio">Abrir carteira</a></p>
<form method="post" action="/sair"><button>Terminar sessão</button></form>""")


@router.get('/convites')
@router.post('/convites')
def invites(request: Request):
    if not enabled():
        return unavailable()
    if not request.state.owner:
        return page('Área privada', '<p>Entra com o acesso do proprietário.</p>', status=403)
    if request.method == 'GET':
        return invite_page()
    token = secrets.token_urlsafe(32)
    with engine.begin() as connection:
        connection.execute(text('DELETE FROM public.atlas_invites WHERE expires_at <= now()'))
        connection.execute(text('INSERT INTO public.atlas_invites (digest, expires_at) VALUES (:digest, :expires)'),
                           {'digest': digest(token), 'expires': datetime.now(timezone.utc) + timedelta(days=7)})
    return invite_page(token)


@router.post('/sair')
def logout(request: Request):
    if not enabled():
        return unavailable()
    token = request.cookies.get(SESSION_COOKIE, '')
    if _token_pattern.fullmatch(token):
        with engine.begin() as connection:
            connection.execute(text('DELETE FROM public.atlas_sessions WHERE digest IN (:guest, :owner)'),
                               {'guest': digest(token), 'owner': owner_session_digest(token)})
    response = RedirectResponse('/entrar', status_code=303, headers={'Cache-Control': 'no-store'})
    response.delete_cookie(SESSION_COOKIE, secure=True, httponly=True, samesite='lax')
    return response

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

from .access_pages import account_admin_page, credentials_page, invite_page, page, recovery_code_page, recovery_page
from .db import engine
from .google_access import CALLBACK, FLOW_COOKIE, FLOW_TTL, LINK, START, GoogleAccessError, GoogleFlow
from .google_access import embedded_browser, google_config, google_subject
from .workspaces import provision_workspace, workspace

router = APIRouter(include_in_schema=False)
SESSION_COOKIE = '__Host-atlas_session'
_token_pattern = re.compile(r'[A-Za-z0-9_-]{43}')
_name_pattern = re.compile(r'[a-z0-9][a-z0-9._-]{2,31}')
_public_paths = {'/api/v1/health', '/entrar', '/convite', '/registar', '/recuperar', '/privacidade', START, CALLBACK}
_access_paths = {'/entrar', '/convite', '/registar', '/recuperar', '/convites', '/sair', '/acesso',
                 '/acesso/recuperacao', '/acesso/utilizadores', START, CALLBACK, LINK}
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


def password_hash(password):
    salt = secrets.token_bytes(16)
    return f'{salt.hex()}:{password_key(password, salt)}'


# Fixed salt and dummy digest make unknown usernames perform the same key derivation as known usernames.
_dummy_key = '0' * 32 + ':' + '0' * 128


def password_matches(password, stored):
    salt, expected = (stored or _dummy_key).split(':')
    return matches(password_key(password, bytes.fromhex(salt)), expected) and stored is not None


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
            'OR (s.username IS NOT NULL AND s.digest = :guest AND u.disabled_at IS NULL))'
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
            'SELECT password_hash FROM public.atlas_users WHERE username = :username AND disabled_at IS NULL'
        ), {'username': username}).scalar_one_or_none()
    if password_matches(password, stored):
        with engine.begin() as connection:
            unchanged = connection.scalar(text(
                'SELECT 1 FROM public.atlas_users WHERE username = :username '
                'AND password_hash = :stored AND disabled_at IS NULL FOR UPDATE'
            ), {'username': username, 'stored': stored})
            if unchanged:
                return new_session(connection, username)
    return None


def issue_recovery_code(workspace_name, password):
    with engine.begin() as connection:
        stored = connection.scalar(text(
            'SELECT password_hash FROM public.atlas_users WHERE workspace = :workspace AND disabled_at IS NULL FOR UPDATE'
        ), {'workspace': workspace_name})
        if not password_matches(password, stored):
            return None
        code = secrets.token_urlsafe(32)
        connection.execute(text('UPDATE public.atlas_users SET recovery_digest = :digest WHERE workspace = :workspace'),
                           {'digest': digest(code), 'workspace': workspace_name})
        return code


def recover_account(username, code, new_password):
    with engine.begin() as connection:
        active = connection.scalar(text(
            'SELECT username FROM public.atlas_users WHERE username = :username '
            'AND recovery_digest = :digest AND disabled_at IS NULL FOR UPDATE'
        ), {'username': username, 'digest': digest(code)})
        if not active:
            return False
        connection.execute(text(
            'UPDATE public.atlas_users SET password_hash = :password, recovery_digest = NULL WHERE username = :username'
        ), {'username': username, 'password': password_hash(new_password)})
        connection.execute(text('DELETE FROM public.atlas_sessions WHERE username = :username'), {'username': username})
        return True


def change_account_access(username, suspend):
    with engine.begin() as connection:
        changed = connection.scalar(text(
            'UPDATE public.atlas_users SET disabled_at = CASE WHEN :suspend THEN COALESCE(disabled_at, now()) ELSE NULL END '
            'WHERE username = :username RETURNING username'
        ), {'username': username, 'suspend': suspend})
        if changed and suspend:
            connection.execute(text('DELETE FROM public.atlas_sessions WHERE username = :username'), {'username': username})
        return bool(changed)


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
        hashed = password_hash(password)
        name = provision_workspace(connection)
        connection.execute(text(
            'INSERT INTO public.atlas_users (username, password_hash, workspace) VALUES (:username, :password, :workspace)'
        ), {'username': username, 'password': hashed, 'workspace': name})
        return new_session(connection, username)


def unavailable():
    return page('Página indisponível', '<p>O acesso por convite está desativado.</p>', status=404)


def google_option(request):
    if enabled() and google_config(request):
        return 'embedded' if embedded_browser(request) else 'web'
    return None


def google_guest_session(subject):
    with engine.begin() as connection:
        connection.execute(text('SELECT pg_advisory_xact_lock(hashtextextended(:key, 0))'), {'key': 'atlas-google:' + subject})
        account = connection.execute(text(
            'SELECT username, disabled_at FROM public.atlas_users WHERE google_subject = :subject FOR UPDATE'
        ), {'subject': subject}).one_or_none()
        if account:
            if account.disabled_at is None:
                return new_session(connection, account.username), 303
            return None, 403
        if not public_signup_enabled():
            return None, 403
        if registration_retry_after() is not None:
            return None, 429
        username = 'google-' + secrets.token_hex(12)
        name = provision_workspace(connection)
        connection.execute(text(
            'INSERT INTO public.atlas_users (username, workspace, google_subject) VALUES (:username, :workspace, :subject)'
        ), {'username': username, 'workspace': name, 'subject': subject})
        return new_session(connection, username), 303


def google_link_account(subject, workspace_name, session_token):
    with engine.begin() as connection:
        connection.execute(text('SELECT pg_advisory_xact_lock(hashtextextended(:key, 0))'), {'key': 'atlas-google:' + subject})
        return connection.scalar(text(
            'UPDATE public.atlas_users u SET google_subject = :subject WHERE u.workspace = :workspace '
            'AND u.disabled_at IS NULL AND (u.google_subject IS NULL OR u.google_subject = :subject) '
            'AND EXISTS (SELECT 1 FROM public.atlas_sessions s WHERE s.username = u.username '
            'AND s.digest = :digest AND s.expires_at > now()) RETURNING 1'
        ), {'subject': subject, 'workspace': workspace_name, 'digest': digest(session_token)})


def google_access_response(message, status):
    return page('Acesso com Google', f'<p role="alert">{message}</p><p><a href="/entrar">Voltar à entrada</a></p>',
                status=status)


@router.post(START)
@router.post(LINK)
async def start_google(request: Request):
    config = google_config(request) if google_option(request) == 'web' else None
    if not config:
        return google_access_response('O Google está indisponível neste ecrã.', 404)
    linking = request.url.path == LINK
    session_token = request.cookies.get(SESSION_COOKIE, '')
    if linking:
        if not workspace.get() or request.state.owner:
            return google_access_response('Entra na tua conta Atlas para associar o Google.', 403)
        password = (await fields(request)).get('password', '')

        def verify_password():
            with engine.connect() as connection:
                stored = connection.scalar(text(
                    'SELECT password_hash FROM public.atlas_users WHERE workspace = :name AND disabled_at IS NULL'
                ), {'name': workspace.get()})
            return password_matches(password, stored)

        if not 1 <= len(password) <= 128 or not await run_in_threadpool(verify_password):
            return google_access_response('Confirma a palavra-passe da tua conta Atlas.', 403)
    flow = GoogleFlow.start('link' if linking else 'login')
    response = RedirectResponse(flow.authorization_url(config, session_token), status_code=303,
                                headers={'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer'})
    response.set_cookie(FLOW_COOKIE, flow.cookie(), max_age=FLOW_TTL, httponly=True, secure=True, samesite='lax')
    return response


@router.get(CALLBACK)
def finish_google(request: Request):
    config = google_config(request) if enabled() else None
    if not config:
        return google_access_response('O acesso com Google está indisponível.', 404)
    params = request.query_params
    session_token = request.cookies.get(SESSION_COOKIE, '')
    try:
        flow = GoogleFlow.read(request.cookies.get(FLOW_COOKIE, ''), params.get('state', ''), config, session_token)
        code = params.get('code', '')
        if 'error' in params or not 1 <= len(code) <= 2048:
            raise GoogleAccessError
        name = workspace.get()
        if flow.mode == 'link' and (not name or request.state.owner):
            raise GoogleAccessError
        subject = google_subject(config, code, flow)
        if flow.mode == 'link':
            if not google_link_account(subject, name, session_token):
                raise GoogleAccessError
            response = RedirectResponse('/acesso', status_code=303, headers={'Cache-Control': 'no-store'})
        else:
            token, status = google_guest_session(subject)
            response = signed_in(token) if token else google_access_response('O acesso com Google está indisponível.', status)
    except GoogleAccessError:
        response = google_access_response('Não foi possível concluir o acesso com Google. Tenta novamente.', 400)
    except IntegrityError:
        response = google_access_response('Não foi possível associar esta conta Google. Pode já estar associada a outra conta Atlas.', 409)
    response.delete_cookie(FLOW_COOKIE, secure=True, httponly=True, samesite='lax')
    response.headers['Referrer-Policy'] = 'no-referrer'
    return response


@router.get('/entrar')
def login_page(request: Request):
    return credentials_page(show_signup=public_signup_enabled(), google=google_option(request)) if enabled() else unavailable()


@router.get('/privacidade')
def privacy():
    return page('Privacidade no Atlas', """
<p>O Atlas guarda as posições, transações e preferências que registas na tua conta privada.</p>
<h2>Acesso com Google</h2>
<p>Ao entrares com Google, o Atlas usa o identificador da tua conta Google para reconhecer o teu acesso.
O Google inclui o teu e-mail na resposta de autenticação. O Atlas não guarda esse e-mail nem os tokens do Google.</p>
<p>O Atlas usa um cookie de sessão para manter a tua ligação. Em Definições podes exportar os dados da carteira.</p>
<p><a href="/entrar">Voltar à entrada</a></p>""")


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
        return credentials_page(show_signup=public_signup_enabled(), google=google_option(request),
                                error='Confirma o utilizador e a palavra-passe.', status=401)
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
def signup_page(request: Request):
    if not public_signup_enabled():
        return page('Registo indisponível', '<p><a href="/entrar">Entrar no Atlas</a></p>', status=404)
    return credentials_page(signup=True, google=google_option(request))


@router.post('/registar')
async def signup(request: Request):
    if not public_signup_enabled():
        return signup_page(request)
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
    google_redirect = False
    if request.state.owner:
        options = '<p><a href="/convites">Gerir convites</a></p><p><a href="/acesso/utilizadores">Gerir acessos</a></p>'
    else:
        with engine.connect() as connection:
            account = connection.execute(text(
                'SELECT password_hash IS NOT NULL AS has_password, google_subject IS NOT NULL AS has_google '
                'FROM public.atlas_users WHERE workspace = :name'
            ), {'name': workspace.get()}).one_or_none()
        options = '<p><a href="/acesso/recuperacao">Código de recuperação</a></p>' if account and account.has_password else ''
        if account and account.has_google:
            options += '<p>Conta Google associada.</p>'
        elif account and google_option(request) == 'web':
            google_redirect = True
            options += """<form class="google-link" action="/acesso/google" method="post">
<label for="google-password">Palavra-passe do Atlas</label>
<input id="google-password" name="password" type="password" autocomplete="current-password" maxlength="128" required>
<button>Associar conta Google</button></form>"""
    return page('O teu acesso', f"""{options}<p><a href="/portfolio">Abrir carteira</a></p>
<form method="post" action="/sair"><button>Terminar sessão</button></form>""", google_redirect=google_redirect)


@router.get('/acesso/recuperacao')
@router.post('/acesso/recuperacao')
async def guest_recovery(request: Request):
    if not enabled():
        return unavailable()
    if not workspace.get():
        return RedirectResponse('/acesso', status_code=303)
    if request.method == 'GET':
        return recovery_code_page()
    password = (await fields(request)).get('password', '')
    code = await run_in_threadpool(issue_recovery_code, workspace.get(), password) if 1 <= len(password) <= 128 else None
    if code is None:
        return recovery_code_page(error='Confirma a tua palavra-passe atual.', status=403)
    return recovery_code_page(code=code)


@router.get('/recuperar')
@router.post('/recuperar')
async def recover(request: Request):
    if not enabled():
        return unavailable()
    if request.method == 'GET':
        return recovery_page()
    values = await fields(request)
    name = values.get('username', '').strip().lower()
    code = values.get('code', '').strip()
    password = values.get('password', '')
    if not 12 <= len(password) <= 128:
        return recovery_page('Usa uma palavra-passe com 12 a 128 caracteres.', status=400)
    if not (_name_pattern.fullmatch(name) and _token_pattern.fullmatch(code)) or not await run_in_threadpool(
        recover_account, name, code, password
    ):
        return recovery_page('Não foi possível recuperar a conta com esse utilizador e código.', status=400)
    return RedirectResponse('/entrar', status_code=303, headers={'Cache-Control': 'no-store'})


def registered_users(username):
    with engine.connect() as connection:
        return connection.execute(text(
            'SELECT username, disabled_at FROM public.atlas_users WHERE username = COALESCE(:username, username) '
            'ORDER BY username LIMIT 50'
        ).bindparams(username=username)).all()


@router.get('/acesso/utilizadores')
@router.post('/acesso/utilizadores')
async def manage_accounts(request: Request):
    if not enabled():
        return unavailable()
    if not request.state.owner:
        return page('Área privada', '<p>Entra com o acesso do proprietário.</p>', status=403)
    if request.method == 'GET':
        name = request.query_params.get('username', '').strip().lower()[:32]
        return account_admin_page(await run_in_threadpool(registered_users, name or None), name)
    values = await fields(request)
    name, action = values.get('username', ''), values.get('action')
    if not _name_pattern.fullmatch(name) or action not in {'suspend', 'restore'}:
        return page('Pedido inválido', '<p><a href="/acesso/utilizadores">Voltar aos acessos</a></p>', status=400)
    if not await run_in_threadpool(change_account_access, name, action == 'suspend'):
        return page('Conta indisponível', '<p><a href="/acesso/utilizadores">Voltar aos acessos</a></p>', status=404)
    return RedirectResponse(f'/acesso/utilizadores?username={name}', status_code=303, headers={'Cache-Control': 'no-store'})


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

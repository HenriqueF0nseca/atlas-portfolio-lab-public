import base64
import hashlib
import hmac
import os
import re
import secrets
import time
from dataclasses import dataclass
from urllib.parse import urlencode, urlsplit

import httpx
from google.auth.exceptions import GoogleAuthError
from google.auth.transport.requests import Request as GoogleRequest
from google.oauth2.id_token import verify_oauth2_token
from requests import Session


START = '/entrar/google'
LINK = '/acesso/google'
CALLBACK = '/entrar/google/retorno'
FLOW_COOKIE = '__Host-atlas_google'
FLOW_TTL = 600
_cookie = re.compile(r'([A-Za-z0-9_-]{43})\.(\d{10})\.(login|link)')


class GoogleAccessError(Exception):
    pass


@dataclass(frozen=True)
class GoogleConfig:
    client_id: str
    secret: str
    origin: str

    @property
    def redirect_uri(self):
        return self.origin + CALLBACK


def google_config(request):
    client_id = os.getenv('ATLAS_GOOGLE_CLIENT_ID', '')
    secret = os.getenv('ATLAS_GOOGLE_CLIENT_SECRET', '')
    origin = os.getenv('ATLAS_GOOGLE_ORIGIN', '').rstrip('/')
    host = request.headers.get('x-atlas-origin-host', request.headers.get('host'))
    if not client_id or not secret or not host or origin != 'https://' + host:
        return None
    try:
        parsed = urlsplit(origin)
    except ValueError:
        return None
    if not parsed.hostname or parsed.username or parsed.path or parsed.query or parsed.fragment:
        return None
    return GoogleConfig(client_id, secret, origin)


def embedded_browser(request):
    return '; wv' in request.headers.get('user-agent', '').lower()


@dataclass(frozen=True)
class GoogleFlow:
    verifier: str
    expires: int
    mode: str

    def cookie(self):
        return f'{self.verifier}.{self.expires}.{self.mode}'

    def state(self, config, session_token):
        message = f'atlas-google-state:{config.redirect_uri}:{self.cookie()}:{session_token}'
        return hmac.digest(config.secret.encode(), message.encode(), 'sha256').hex()

    def nonce(self):
        return hashlib.sha256(f'atlas-google-nonce:{self.verifier}'.encode()).hexdigest()

    @classmethod
    def start(cls, mode):
        return cls(secrets.token_urlsafe(32), int(time.time()) + FLOW_TTL, mode)

    @classmethod
    def read(cls, cookie, state, config, session_token):
        match = _cookie.fullmatch(cookie)
        if not match or not re.fullmatch(r'[0-9a-f]{64}', state):
            raise GoogleAccessError
        verifier, expires, mode = match.groups()
        flow = cls(verifier, int(expires), mode)
        now = int(time.time())
        if not now < flow.expires <= now + FLOW_TTL or not hmac.compare_digest(flow.state(config, session_token), state):
            raise GoogleAccessError
        return flow

    def authorization_url(self, config, session_token):
        challenge = base64.urlsafe_b64encode(hashlib.sha256(self.verifier.encode()).digest()).decode().rstrip('=')
        return 'https://accounts.google.com/o/oauth2/v2/auth?' + urlencode({
            'response_type': 'code', 'client_id': config.client_id, 'redirect_uri': config.redirect_uri,
            'scope': 'openid email', 'state': self.state(config, session_token), 'nonce': self.nonce(),
            'code_challenge': challenge, 'code_challenge_method': 'S256', 'prompt': 'select_account',
        })


def google_subject(config, code, flow):
    try:
        response = httpx.post('https://oauth2.googleapis.com/token', timeout=8, data={
            'code': code, 'grant_type': 'authorization_code', 'redirect_uri': config.redirect_uri,
            'client_id': config.client_id, 'client_secret': config.secret, 'code_verifier': flow.verifier,
        })
        response.raise_for_status()
        token = response.json()['id_token']
        if not isinstance(token, str):
            raise GoogleAccessError
        with Session() as session:
            transport = GoogleRequest(session=session)

            def google_request(url, **kwargs):
                return transport(url, **{**kwargs, 'timeout': 8})

            claims = verify_oauth2_token(token, google_request, audience=config.client_id, clock_skew_in_seconds=15)
    except (httpx.HTTPError, GoogleAuthError, KeyError, TypeError, ValueError):
        raise GoogleAccessError from None
    subject = claims.get('sub')
    if (claims.get('nonce') != flow.nonce() or claims.get('azp', config.client_id) != config.client_id or
            not isinstance(subject, str) or not re.fullmatch(r'[A-Za-z0-9_-]{1,255}', subject)):
        raise GoogleAccessError
    return subject

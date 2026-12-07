from html import escape
from secrets import token_urlsafe

from fastapi.responses import HTMLResponse


STYLE = """
:root{color-scheme:dark;background:#141413;color:#eeeae3;font:16px system-ui,sans-serif}
*{box-sizing:border-box}
body{margin:0;padding:40px 20px;min-height:100svh;display:grid;place-items:center}
main{width:min(100%,390px);border-top:2px solid #e8c28a;padding-top:20px}
.brand{font-size:.875rem;font-weight:600;color:#e8c28a;margin:0 0 28px}
h1{font-size:2rem;letter-spacing:-.04em;line-height:1.05;margin:0 0 12px}
p{color:#b8b3aa;line-height:1.5;margin:0 0 20px}
label{display:block;margin:0 0 6px;font-weight:600}
input,button{width:100%;min-height:44px;border-radius:6px;font:inherit;padding:10px 12px}
input{background:#262624;color:#fffcf5;border:1px solid #77746b;margin-bottom:16px}
button{border:0;background:#eae1d2;color:#191613;font-weight:700;cursor:pointer}
.google-login{margin:0 0 20px}
.google-login button{display:flex;align-items:center;justify-content:center;gap:10px;background:#fff;color:#1f1f1f;border:1px solid #747775;font-size:14px;line-height:20px;font-weight:500}
.google-link{margin:16px 0 20px}
:focus-visible{outline:2px solid #e8c28a;outline-offset:3px}
a{color:#e8c28a;text-underline-offset:3px}
.links{margin-top:18px}
.error{color:#f18d88}
"""

PAGE_SCRIPT = """
const token = document.getElementById('token');
if (token && /^#[A-Za-z0-9_-]{43}$/.test(location.hash)) {
    token.value = location.hash.slice(1);
    token.parentElement.hidden = true;
    history.replaceState(null, '', location.pathname);
}
if (token) {
    token.form.addEventListener('submit', () => {
        document.getElementById('wait').textContent = 'A preparar a tua carteira…';
    });
}
const output = document.getElementById('invite-url');
if (output) {
    output.value = new URL(output.value, location.origin).href;
    document.getElementById('copy').onclick = async () => {
        output.select();
        try {
            await navigator.clipboard.writeText(output.value);
            document.getElementById('copied').textContent = 'Link copiado.';
        } catch {
            document.getElementById('copied').textContent = 'Usa Ctrl+C para copiar o link selecionado.';
        }
    };
}
"""


def page(title, contents, *, status=200, google_redirect=False):
    nonce = token_urlsafe(16)
    form_targets = "'self' https://accounts.google.com" if google_redirect else "'self'"
    return HTMLResponse(f"""<!doctype html><html lang="pt-PT"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<link rel="manifest" href="/manifest.webmanifest"><link rel="apple-touch-icon" href="/atlas-192.png">
<title>{title} · Atlas</title><style nonce="{nonce}">{STYLE}</style></head>
<body><main><p class="brand">Atlas Portfolio Lab</p><h1>{title}</h1>{contents}</main>
<script nonce="{nonce}">{PAGE_SCRIPT}</script></body></html>""", status_code=status, headers={
        'Cache-Control': 'no-store',
        'Content-Security-Policy': f"default-src 'none'; script-src 'nonce-{nonce}'; style-src 'nonce-{nonce}'; "
                                   f"manifest-src 'self'; img-src 'self'; form-action {form_targets}; base-uri 'none'; frame-ancestors 'none'",
        'Referrer-Policy': 'same-origin',
    })


def credentials_page(*, join=False, signup=False, show_signup=False, error='', token='', status=200, google=None):
    creating = join or signup
    action = '/convite' if join else '/registar' if signup else '/entrar'
    title = 'Criar conta no Atlas' if signup else 'Criar o teu acesso' if join else 'Entrar no Atlas'
    description = 'A tua carteira começa vazia e é privada.' if creating else 'Usa o teu nome de utilizador e a tua palavra-passe.'
    button = 'Criar conta' if signup else 'Criar utilizador' if join else 'Entrar'
    password_mode = 'new-password' if creating else 'current-password'
    minlength = ' minlength="12"' if creating else ''
    fields = ''
    if join:
        fields = f"""<div><label for="token">Código de convite</label><input id="token" name="token"
value="{escape(token, quote=True)}" required maxlength="43" autocomplete="off"></div>"""
    issue = f'<p class="error" role="alert">{escape(error)}</p>' if error else ''
    links = '<p class="links"><a href="/entrar">Já tenho conta</a></p>' if creating else ''
    if not creating and show_signup:
        links = '<p class="links"><a href="/registar">Criar conta</a></p>'
    if not creating:
        links += '<p class="links"><a href="/recuperar">Esqueci-me da palavra-passe</a></p><p><a href="/privacidade">Privacidade</a></p>'
    google_button = ''
    if google == 'web':
        google_button = """<form class="google-login" action="/entrar/google" method="post">
<button><img src="/google-g.png" width="18" height="18" alt="">Continuar com Google</button></form>"""
        if not creating:
            google_button += '<p>Se já tens conta no Atlas, entra com a tua palavra-passe para associar o Google.</p>'
    elif google == 'embedded':
        google_button = '<p>Para entrar com Google, abre o Atlas no navegador do telemóvel.</p>'
    intro = '<p>Acompanha a tua carteira, transações e dividendos.</p>' if not creating else ''
    return page(title, f"""{intro}{issue}{google_button}<p>{description}</p><form action="{action}" method="post">{fields}
<label for="username">Utilizador</label><input id="username" name="username" required maxlength="32"
autocomplete="username" autocapitalize="none" spellcheck="false">
<label for="password">Palavra-passe</label>{'<p id="rules">Usa pelo menos 12 caracteres.</p>' if creating else ''}
<input id="password" name="password" type="password" required maxlength="128" autocomplete="{password_mode}"
{'aria-describedby="rules"' if creating else ''}{minlength}>
<button>{button}</button>{'<p id="wait" aria-live="polite"></p>' if join else ''}</form>
{links}""", status=status, google_redirect=google == 'web')


def recovery_page(error='', status=200):
    issue = f'<p class="error" role="alert">{escape(error)}</p>' if error else ''
    return page('Recuperar a conta', f"""<p>Usa o código de recuperação que guardaste na página de acesso.</p>{issue}
<form action="/recuperar" method="post">
<label for="username">Utilizador</label><input id="username" name="username" required maxlength="32" autocomplete="username">
<label for="code">Código de recuperação</label><input id="code" name="code" required maxlength="43" autocomplete="off" spellcheck="false">
<label for="password">Nova palavra-passe</label><input id="password" name="password" type="password" required minlength="12" maxlength="128" autocomplete="new-password">
<button>Alterar palavra-passe</button></form><p class="links"><a href="/entrar">Voltar à entrada</a></p>""", status=status)


def recovery_code_page(code=None, error='', status=200):
    if code:
        return page('Guarda o código de recuperação', f"""<p>Guarda este código num local seguro. Só aparece agora e pode ser usado uma vez.</p>
<label for="recovery-code">Código de recuperação</label><input id="recovery-code" readonly value="{escape(code, quote=True)}">
<p><a href="/acesso">Voltar ao acesso</a></p>""")
    issue = f'<p class="error" role="alert">{escape(error)}</p>' if error else ''
    return page('Código de recuperação', f"""<p>Ao gerar um novo código, o anterior deixa de funcionar.</p>{issue}
<form method="post" action="/acesso/recuperacao">
<label for="password">Palavra-passe atual</label><input id="password" name="password" type="password" maxlength="128" autocomplete="current-password" required>
<button>Gerar código</button></form><p class="links"><a href="/acesso">Voltar ao acesso</a></p>""", status=status)


def account_admin_page(users, query=''):
    rows = []
    for user in users:
        username = escape(user.username, quote=True)
        action, label = ('restore', 'Reativar acesso') if user.disabled_at else ('suspend', 'Suspender acesso')
        rows.append(f'<form method="post" action="/acesso/utilizadores"><p>{username}</p>'
                    f'<input type="hidden" name="username" value="{username}"><input type="hidden" name="action" value="{action}">'
                    f'<button>{label}</button></form>')
    listing = ''.join(rows) or '<p>Nenhuma conta encontrada.</p>'
    return page('Gerir acessos', f"""<p>Suspender termina as sessões da conta. A carteira fica guardada e o acesso pode ser reativado.</p>
<form method="get" action="/acesso/utilizadores"><label for="username">Pesquisar pelo nome exato</label>
<input id="username" name="username" value="{escape(query, quote=True)}" maxlength="32"><button>Pesquisar</button></form>
{listing}<p class="links"><a href="/acesso">Voltar ao acesso</a></p>""")


def invite_page(token=None):
    new_link = ''
    if token:
        new_link = f"""<label for="invite-url">Link de uso único</label>
<input id="invite-url" readonly value="/convite#{token}"><button type="button" id="copy">Copiar link</button>
<p id="copied" aria-live="polite"></p>"""
    return page('Convites privados', f"""<p>Cada link permite criar um utilizador e expira em 7 dias.</p>{new_link}
<form action="/convites" method="post"><button>Gerar convite</button></form>
<p class="links"><a href="/portfolio">Voltar à carteira</a></p>""")

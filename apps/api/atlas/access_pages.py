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


def page(title, contents, *, status=200):
    nonce = token_urlsafe(16)
    return HTMLResponse(f"""<!doctype html><html lang="pt-PT"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>{title} · Atlas</title><style nonce="{nonce}">{STYLE}</style></head>
<body><main><p class="brand">Atlas Portfolio Lab</p><h1>{title}</h1>{contents}</main>
<script nonce="{nonce}">{PAGE_SCRIPT}</script></body></html>""", status_code=status, headers={
        'Cache-Control': 'no-store',
        'Content-Security-Policy': f"default-src 'none'; script-src 'nonce-{nonce}'; style-src 'nonce-{nonce}'; "
                                   "form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
        'Referrer-Policy': 'same-origin',
    })


def credentials_page(*, join=False, signup=False, show_signup=False, error='', token='', status=200):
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
    return page(title, f"""<p>{description}</p>{issue}<form action="{action}" method="post">{fields}
<label for="username">Utilizador</label><input id="username" name="username" required maxlength="32"
autocomplete="username" autocapitalize="none" spellcheck="false">
<label for="password">Palavra-passe</label>{'<p id="rules">Usa pelo menos 12 caracteres.</p>' if creating else ''}
<input id="password" name="password" type="password" required maxlength="128" autocomplete="{password_mode}"
{'aria-describedby="rules"' if creating else ''}{minlength}>
<button>{button}</button>{'<p id="wait" aria-live="polite"></p>' if join else ''}</form>
{links}""", status=status)


def invite_page(token=None):
    new_link = ''
    if token:
        new_link = f"""<label for="invite-url">Link de uso único</label>
<input id="invite-url" readonly value="/convite#{token}"><button type="button" id="copy">Copiar link</button>
<p id="copied" aria-live="polite"></p>"""
    return page('Convites privados', f"""<p>Cada link permite criar um utilizador e expira em 7 dias.</p>{new_link}
<form action="/convites" method="post"><button>Gerar convite</button></form>
<p class="links"><a href="/portfolio">Voltar à carteira</a></p>""")

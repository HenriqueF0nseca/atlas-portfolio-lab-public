const atlas = 'https://atlas-portfolio-lab.onrender.com';

const page = `<!doctype html>
<html lang="pt-PT">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>A abrir o Atlas</title>
<style>
  :root {color-scheme:light dark;--background:#f7f5fc;--text:#20132e;--muted:#625471;--accent:#6537b5;--line:#e0d8ed}
  @media (prefers-color-scheme:dark) {
    :root {--background:#181421;--text:#f7efff;--muted:#c1b4d2;--accent:#c5a5fa;--line:#473956}
  }
  * {box-sizing:border-box}
  body {margin:0;min-height:100vh;min-height:100svh;display:grid;place-items:center;padding:24px;
    background:var(--background);color:var(--text);font:1rem/1.5 system-ui,sans-serif}
  main {width:min(100%,25rem);text-align:center}
  .mark {display:inline-block;color:var(--accent);font-size:clamp(3.75rem,12vw,5.25rem);line-height:1;
    animation:pulse 2.4s ease-in-out infinite}
  h1 {margin:.75rem 0 0;font-size:clamp(1.75rem,7vw,2.4rem);line-height:1.15;letter-spacing:-.04em}
  p {min-block-size:3em;margin:.75rem 0 0;color:var(--muted)}
  .actions {display:flex;flex-wrap:wrap;justify-content:center;gap:8px 18px;margin-top:1.5rem;border-top:1px solid var(--line);padding-top:.5rem}
  a,button {display:inline-flex;align-items:center;min-height:44px;color:var(--accent);font:inherit;text-underline-offset:.25em}
  button {border:1px solid var(--accent);border-radius:8px;padding:0 .75rem;background:transparent;cursor:pointer}
  :focus-visible {outline:2px solid var(--accent);outline-offset:3px}
  [hidden] {display:none}
  @keyframes pulse {0%,100% {opacity:.55;transform:scale(.94)} 50% {opacity:1;transform:scale(1.06)}}
  @media (prefers-reduced-motion:reduce) {.mark {animation:none}}
</style>
<script src="/entry.js" defer></script>
</head>
<body>
<main>
  <span class="mark" aria-hidden="true">◈</span>
  <h1>A abrir o Atlas</h1>
  <p id="status" role="status">A ligar à Carteira…</p>
  <div class="actions">
    <button id="retry" type="button" hidden>Tentar novamente</button>
    <a id="direct" href="${atlas}/portfolio">Abrir diretamente</a>
  </div>
  <noscript><p>Usa o link acima para abrir a Carteira.</p></noscript>
</main>
</body>
</html>`;

const script = `
const status = document.getElementById('status');
const retry = document.getElementById('retry');
const destination = document.getElementById('direct').href;

async function openAtlas() {
  const start = performance.now();
  retry.hidden = true;
  status.textContent = 'A ligar à Carteira…';
  let delayed = false;
  while (performance.now() - start < 150000) {
    const request = new AbortController();
    const timeout = setTimeout(() => request.abort(), 14000);
    try {
      const readiness = await fetch('/ready', {cache: 'no-store', signal: request.signal});
      if (readiness.status === 204) {
        window.location.replace(destination);
        return;
      }
    } catch {} finally {
      clearTimeout(timeout);
    }
    if (!delayed && performance.now() - start >= 18000) {
      status.textContent = 'O servidor está a arrancar. A Carteira abre automaticamente.';
      delayed = true;
    }
    await new Promise(resolve => setTimeout(resolve, delayed ? 7000 : 3000));
  }
  status.textContent = 'O Atlas ainda não respondeu. Podes tentar novamente.';
  retry.hidden = false;
}

retry.addEventListener('click', openAtlas);
openAtlas();
`;

async function atlasReady() {
  try {
    const response = await fetch(atlas + '/_preview/health', {
      headers: {Accept: 'text/plain'},
      redirect: 'manual',
      signal: AbortSignal.timeout(12000),
    });
    if (!response.ok || !response.headers.get('content-type')?.startsWith('text/plain')) {
      await response.body?.cancel();
      return false;
    }
    return (await response.text()).trim() === 'ok';
  } catch {
    return false;
  }
}

const headers = {'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff'};

export default {
  async fetch(request) {
    if (request.method !== 'GET') return new Response(null, {status: 405, headers: {...headers, Allow: 'GET'}});
    const path = new URL(request.url).pathname;
    if (path === '/ready') {
      const ready = await atlasReady();
      return new Response(null, {status: ready ? 204 : 503, headers});
    }
    if (path === '/entry.js') {
      return new Response(script, {headers: {...headers, 'Content-Type': 'text/javascript; charset=utf-8'}});
    }
    if (path !== '/') return new Response(null, {status: 404, headers});
    return new Response(page, {headers: {
      ...headers, 'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'",
    }});
  },
};

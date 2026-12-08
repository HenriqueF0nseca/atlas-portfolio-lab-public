import assert from 'node:assert/strict';
import test from 'node:test';
import worker from './worker.mjs';

const request = (path, method = 'GET') => new Request('https://launcher.example' + path, {method});

test('the entry page loads without waiting for Render and offers a direct link', async t => {
  const upstream = t.mock.method(globalThis, 'fetch', () => { throw Error('Render is unavailable'); });
  const response = await worker.fetch(request('/'));
  const html = await response.text();
  assert.equal(response.status, 200);
  assert.match(html, /A abrir o Atlas/);
  assert.match(html, /prefers-reduced-motion/);
  assert.match(html, /href="https:\/\/atlas-portfolio-lab\.onrender\.com\/portfolio"/);
  assert.equal(upstream.mock.callCount(), 0);
});

test('readiness verifies the Render response and never forwards browser credentials', async t => {
  const upstream = t.mock.method(globalThis, 'fetch', async () => new Response('ok'));
  const probe = new Request('https://launcher.example/ready?url=https://example.com', {
    headers: {Cookie: 'session=fake', Authorization: 'Bearer fixture'},
  });
  const response = await worker.fetch(probe);
  assert.equal(response.status, 204);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const [url, options] = upstream.mock.calls[0].arguments;
  assert.equal(String(url), 'https://atlas-portfolio-lab.onrender.com/_preview/health');
  assert.equal(new Headers(options.headers).get('authorization'), null);
  assert.equal(new Headers(options.headers).get('cookie'), null);
  assert.equal(options.redirect, 'manual');
});

test('waiting, unexpected HTML and network errors all return unavailable', async t => {
  const upstream = t.mock.method(globalThis, 'fetch');
  for (const result of [
    () => new Response('starting', {status: 503}),
    () => new Response(null, {status: 302, headers: {location: 'https://example.com'}}),
    () => new Response('<html>Render</html>', {headers: {'content-type': 'text/html'}}),
    () => new Response('not ready'),
    () => { throw Error('Connection failure'); },
  ]) {
    upstream.mock.mockImplementation(result);
    assert.equal((await worker.fetch(request('/ready'))).status, 503);
  }
  assert.equal((await worker.fetch(request('/ready', 'POST'))).status, 405);
  assert.equal((await worker.fetch(request('/unknown'))).status, 404);
});

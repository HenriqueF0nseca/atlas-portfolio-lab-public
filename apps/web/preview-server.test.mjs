import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {once} from 'node:events';
import {createPreviewServer, monitorPreviewReadiness, previewReadiness} from './preview-server.mjs';

test('password gate protects HTML, assets and writes; fixed private API; no credential forwarding',async()=>{
 const calls=[];
 const upstream=http.createServer((req,res)=>{calls.push({url:req.url,auth:req.headers.authorization});res.end(req.url.startsWith('/api/')?'API':'NEXT');});
 upstream.listen(0,'127.0.0.1');await once(upstream,'listening');
 const origin=`http://127.0.0.1:${upstream.address().port}`;
 const gateway=createPreviewServer({username:'atlas',password:'artificial-test-password-123',nextOrigin:origin,apiOrigin:origin});
 gateway.listen(0,'127.0.0.1');await once(gateway,'listening');
 const url=`http://127.0.0.1:${gateway.address().port}`;
 const headers={Authorization:'Basic '+Buffer.from('atlas:artificial-test-password-123').toString('base64')};
 try{
  for(const path of ['/portfolio','/_next/static/app.js','/api/v1/watchlist']) assert.equal((await fetch(url+path)).status,401);
  assert.equal((await fetch(url+'/api/v1/portfolios/demo/transactions',{method:'POST',body:'{}'})).status,401);
  assert.equal(calls.length,0);
  const health=await fetch(url+'/_preview/health');
  assert.equal(health.status,200);
  assert.equal(await health.text(),'ok');
  for(const [path,body] of [['/portfolio','NEXT'],['/_next/static/app.js','NEXT'],['/api/v1/watchlist','API']]){
    const protectedResponse=await fetch(url+path,{headers});
    assert.equal(await protectedResponse.text(),body);
    assert.equal(protectedResponse.headers.get('cache-control'),'private, no-store');
    assert.equal(protectedResponse.headers.get('x-content-type-options'),'nosniff');
    assert.equal(protectedResponse.headers.get('referrer-policy'),'no-referrer');
    assert.match(protectedResponse.headers.get('x-robots-tag'),/\bnoindex\b/);
  }
  assert(calls.every(c=>c.auth===undefined));
  assert.equal((await fetch(url+'/api/v1/watchlist',{method:'POST',headers:{...headers,Origin:'https://external.example'},body:'{}'})).status,403);
  assert.equal((await fetch(url+'//evil.example/',{headers})).status,400);
 }finally{gateway.closeAllConnections();gateway.close();upstream.closeAllConnections();upstream.close();}
});
test('preview refuses to start without strong credentials',()=>{assert.throws(()=>createPreviewServer({username:'atlas',password:'short',nextOrigin:'http://localhost:3000',apiOrigin:'http://localhost:8000'}));});

test('public signup redirects anonymous browsers, keeps the API private and forwards signup to FastAPI', async t => {
  const upstream = http.createServer((req, res) => res.end(JSON.stringify({path: req.url, auth: req.headers.authorization})));
  upstream.listen(0, '127.0.0.1');
  await once(upstream, 'listening');
  t.after(() => { upstream.closeAllConnections(); upstream.close(); });
  const origin = `http://127.0.0.1:${upstream.address().port}`;
  const gateway = createPreviewServer({username:'atlas',password:'artificial-test-password-123',nextOrigin:origin,apiOrigin:origin,
    invites:true,publicSignup:true});
  gateway.listen(0, '127.0.0.1');
  await once(gateway, 'listening');
  t.after(() => { gateway.closeAllConnections(); gateway.close(); });
  const base = `http://127.0.0.1:${gateway.address().port}`;
  for (const path of ['/', '/portfolio', '/dividends']) {
    const response = await fetch(base + path, {redirect:'manual'});
    assert.equal(response.status, 303);
    assert.equal(response.headers.get('location'), '/entrar');
    assert.equal(response.headers.get('www-authenticate'), null);
  }
  const denied = await fetch(base + '/api/v1/portfolios');
  assert.equal(denied.status, 401);
  assert.equal(denied.headers.get('www-authenticate'), null);
  assert.deepEqual(await denied.json(), {detail:'Entra no Atlas para continuar.'});
  for (const path of ['/manifest.webmanifest', '/atlas-192.png', '/atlas-512.png', '/atlas-notifications.js']) {
    assert.deepEqual(await (await fetch(base + path)).json(), {path});
    assert.equal((await fetch(base + path, {method:'HEAD'})).status, 200);
    assert.equal((await fetch(base + path, {method:'POST'})).status, 401);
  }
  assert.equal((await fetch(base + '/atlas-192.png/extra', {redirect:'manual'})).status, 303);
  assert.equal((await fetch(base + '/registar',{method:'POST',headers:{Origin:'https://unrelated.example'}})).status,403);
  assert.deepEqual(await (await fetch(base + '/registar')).json(), {path:'/registar'});
  const callback = '/entrar/google/retorno?code=example&state=example';
  assert.deepEqual(await (await fetch(base + callback)).json(), {path:callback});
  assert.equal((await fetch(base + '/acesso/google',{method:'POST',headers:{Origin:'https://unrelated.example'}})).status,403);
  const authorization = 'Basic ' + Buffer.from('atlas:artificial-test-password-123').toString('base64');
  const cookie = '__Host-atlas_session=' + 'a'.repeat(43);
  assert.deepEqual(await (await fetch(base + '/api/v1/portfolios', {headers:{authorization,cookie}})).json(), {path:'/api/v1/portfolios'});
});

test('preview readiness requires both Next.js and the private API database', async t => {
  let apiStatus = 503;
  const upstream = http.createServer((request, response) => {
    response.statusCode = request.url === '/api/v1/health' ? apiStatus : 200;
    response.end();
  });
  upstream.listen(0, '127.0.0.1');
  await once(upstream, 'listening');
  t.after(() => { upstream.closeAllConnections(); upstream.close(); });
  const origin = `http://127.0.0.1:${upstream.address().port}`;
  assert.equal(await previewReadiness(origin, origin), false);
  apiStatus = 200;
  assert.equal(await previewReadiness(origin, origin), true);
});

test('preview probes immediately and retries startup without waiting for the steady-state interval', async t => {
  const transitions = [];
  let probes = 0;
  const stop = monitorPreviewReadiness(async () => ++probes >= 2, ready => transitions.push(ready),
    {startupInterval: 10, steadyInterval: 5000});
  t.after(stop);
  assert.equal(probes, 1);
  await new Promise(resolve => setTimeout(resolve, 60));
  assert.deepEqual(transitions, [false, true]);
  stop();
  assert.equal(probes, 2);
});

test('isolated owners authenticate only to their configured upstreams', async t => {
  const origins = [];
  for (const label of ['web-a', 'api-a', 'web-b', 'api-b']) {
    const upstream = http.createServer((request, response) =>
      response.end(JSON.stringify({label, authorization: request.headers.authorization})));
    upstream.listen(0, '127.0.0.1');
    await once(upstream, 'listening');
    t.after(() => { upstream.closeAllConnections(); upstream.close(); });
    origins.push(`http://127.0.0.1:${upstream.address().port}`);
  }
  const passwords = ['sample-test-password-alpha', 'sample-test-password-bravo'];
  const expiresAt = new Date(Date.now() + 60_000).toISOString();
  const owners = passwords.map((password, index) => ({
    username: ['owner-a', 'owner-b'][index], password, expiresAt,
    nextOrigin: origins[index * 2], apiOrigin: origins[index * 2 + 1],
  }));
  const gateway = createPreviewServer({owners});
  gateway.listen(0, '127.0.0.1');
  await once(gateway, 'listening');
  t.after(() => { gateway.closeAllConnections(); gateway.close(); });
  const origin = `http://127.0.0.1:${gateway.address().port}`;
  const headersFor = (username, password) => ({Authorization: 'Basic ' + Buffer.from(username + ':' + password).toString('base64')});

  for (const [index, suffix] of ['a', 'b'].entries()) {
    const headers = headersFor(owners[index].username, passwords[index]);
    assert.deepEqual(await (await fetch(origin + '/portfolio', {headers})).json(), {label: 'web-' + suffix});
    const api = await fetch(origin + '/api/v1/portfolios/aggregated/exports/transactions', {
      headers: {...headers, 'X-Atlas-Owner': 'owner-' + (suffix === 'a' ? 'b' : 'a')},
    });
    assert.equal(api.headers.get('cache-control'), 'private, no-store');
    assert.deepEqual(await api.json(), {label: 'api-' + suffix});
    assert.equal((await fetch(origin + '/api/v1/market-cache', {headers})).status, 404);
  }
  assert.equal((await fetch(origin + '/portfolio', {headers: headersFor('owner-a', passwords[1])})).status, 401);
  assert.equal((await fetch(origin + '/api/v1/portfolios')).status, 401);
  assert.throws(() => createPreviewServer({owners: [owners[0], {...owners[1], username: owners[0].username}]}));
  assert.throws(() => createPreviewServer({owners: [owners[0], {...owners[1], nextOrigin: owners[0].nextOrigin}]}));
  assert.throws(() => createPreviewServer({owners: [owners[0], {...owners[1], apiOrigin: origins[0]}]}));
  assert.throws(() => createPreviewServer({owners: [{...owners[0], expiresAt: 'invalid'}]}));
});

test('expired credentials cannot open an owner workspace', async t => {
  const gateway = createPreviewServer({owners: [{
    username: 'owner-a', password: 'sample-test-password-alpha', expiresAt: '2000-01-01T00:00:00Z',
    nextOrigin: 'http://127.0.0.1:3000', apiOrigin: 'http://127.0.0.1:8000',
  }]});
  gateway.listen(0, '127.0.0.1');
  await once(gateway, 'listening');
  t.after(() => { gateway.closeAllConnections(); gateway.close(); });
  const auth = 'Basic ' + Buffer.from('owner-a:sample-test-password-alpha').toString('base64');
  const response = await fetch(`http://127.0.0.1:${gateway.address().port}/portfolio`, {headers: {Authorization: auth}});
  assert.equal(response.status, 401);
});

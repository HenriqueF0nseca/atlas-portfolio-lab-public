/** Password-protected temporary hosted preview. The PostgreSQL API stays private. */
import http from 'node:http';
import https from 'node:https';
import {createHash, timingSafeEqual} from 'node:crypto';
import {spawn} from 'node:child_process';
import {pathToFileURL} from 'node:url';

const hop = new Set(['connection','keep-alive','proxy-authenticate','proxy-authorization','te','trailer','transfer-encoding','upgrade']);
const hash = text => createHash('sha256').update(text).digest();
const accessPaths = new Set(['/entrar', '/convite', '/registar', '/recuperar', '/convites', '/acesso',
  '/acesso/recuperacao', '/acesso/utilizadores', '/sair', '/entrar/google', '/entrar/google/retorno', '/acesso/google', '/privacidade']);
const installAssets = new Set(['/manifest.webmanifest', '/atlas-192.png', '/atlas-512.png', '/atlas-notifications.js', '/google-g.png']);
const sessionCookie = /(?:^|;\s*)__Host-atlas_session=[A-Za-z0-9_-]{43}(?:;|$)/;

function upstreamOrigin(value) {
  const url = new URL(value);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('Origins do servidor inválidas');
  }
  return url;
}

export async function previewReadiness(nextOrigin, apiOrigin) {
  try {
    const urls = [new URL('/portfolio', nextOrigin), new URL('/api/v1/health', apiOrigin)];
    const statuses = await Promise.all(urls.map(async url => {
      const response = await fetch(url, {signal: AbortSignal.timeout(3000)});
      await response.body?.cancel();
      return response.ok;
    }));
    return statuses.every(Boolean);
  } catch {
    return false;
  }
}

export function monitorPreviewReadiness(probe, onResult, {startupInterval = 750, steadyInterval = 5000} = {}) {
  let timer;
  let stopped = false;
  async function check() {
    const ready = await probe();
    if (stopped) return;
    onResult(ready);
    timer = setTimeout(check, ready ? steadyInterval : startupInterval);
    timer.unref();
  }
  void check();
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}

function previewAccounts({owners, username, password, nextOrigin, apiOrigin}) {
  const isolated = owners !== undefined;
  const entries = isolated ? owners : [{username, password, nextOrigin, apiOrigin}];
  if (!Array.isArray(entries) || !entries.length) throw new Error('Configuração de titulares vazia ou inválida.');
  const usernames = new Set();
  const upstreams = new Set();
  return entries.map(entry => {
    if (typeof entry?.username !== 'string' || !entry.username || /[:\r\n]/.test(entry.username) ||
        typeof entry.password !== 'string' || entry.password.length < 20) throw new Error('Credenciais de preview inválidas.');
    const expiresAt = isolated && typeof entry.expiresAt === 'string' ? Date.parse(entry.expiresAt) : Infinity;
    if (isolated && (!Number.isFinite(expiresAt) || usernames.has(entry.username))) {
      throw new Error('Cada titular precisa de nome único e data de expiração.');
    }
    const origins = [upstreamOrigin(entry.nextOrigin), upstreamOrigin(entry.apiOrigin)];
    if (isolated) {
      for (const origin of origins) {
        if (upstreams.has(origin.origin)) throw new Error('Cada serviço de titular requer uma origem exclusiva.');
        upstreams.add(origin.origin);
      }
    }
    usernames.add(entry.username);
    const expected = hash('Basic ' + Buffer.from(entry.username + ':' + entry.password).toString('base64'));
    return {expected, expiresAt, origins};
  });
}

export function createPreviewServer({username,password,nextOrigin,apiOrigin,owners,invites=false,publicSignup=false,ready=()=>true}) {
  const isolated = owners !== undefined;
  if (isolated && invites) throw new Error('Os convites requerem o servidor Atlas com sessões.');
  if (publicSignup && !invites) throw new Error('O registo público requer sessões isoladas.');
  const accounts = previewAccounts({owners, username, password, nextOrigin, apiOrigin});
  return http.createServer((request,response)=>{
    const finish=(status,text,headers={})=>{response.writeHead(status,{'Content-Type':'text/plain; charset=utf-8','Cache-Control':'private, no-store','X-Robots-Tag':'noindex, nofollow',...headers});response.end(text);};
    if(request.url==='/_preview/health'&&request.method==='GET') return finish(ready()?200:503,ready()?'ok':'starting');
    const presented = hash(request.headers.authorization || '');
    const account = accounts.find(entry => timingSafeEqual(presented, entry.expected) && Date.now() < entry.expiresAt);
    if(!request.url?.startsWith('/')||request.url.startsWith('//')||request.url.includes('\\')) return finish(400,'Caminho inválido.');
    const path = request.url.split('?')[0];
    const accessPage = invites && accessPaths.has(path);
    const installAsset = (request.method === 'GET' || request.method === 'HEAD') && installAssets.has(path);
    const hasSession = invites && sessionCookie.test(request.headers.cookie || '');
    if (!account && !accessPage && !hasSession && !installAsset) {
      if (!publicSignup) return finish(401,'Acesso privado ao Atlas Portfolio Lab.',{'WWW-Authenticate':'Basic realm="Atlas Portfolio Lab", charset="UTF-8"'});
      if (!request.url.startsWith('/api/') && !request.url.startsWith('/_next/') && ['GET','HEAD'].includes(request.method)) {
        return finish(303, 'Entrar no Atlas.', {Location: '/entrar'});
      }
      return finish(401, JSON.stringify({detail: 'Entra no Atlas para continuar.'}), {'Content-Type': 'application/json; charset=utf-8'});
    }
    if(!['GET','HEAD','POST','PUT','DELETE','PATCH','OPTIONS'].includes(request.method)) return finish(405,'Método não suportado.');
    if(!['GET','HEAD','OPTIONS'].includes(request.method)&&request.headers.origin){
      try { if(new URL(request.headers.origin).host!==request.headers.host) return finish(403,'Origem inválida.'); }
      catch{return finish(403,'Origem inválida.');}
    }
    if(Number(request.headers['content-length']||0)>1024*1024) return finish(413,'Pedido demasiado grande.');
    if (isolated && /^\/api\/v1\/market-(?:cache|health)(?:[/?]|$)/.test(request.url)) {
      return finish(404, 'Recurso indisponível.');
    }
    const isApi = accessPage || request.url.startsWith('/api/');
    const target=(account || accounts[0]).origins[isApi?1:0];
    const headers={};
    for(const [key,value] of Object.entries(request.headers)) if(!hop.has(key)&&!['authorization','host','forwarded','x-forwarded-for','x-forwarded-host','x-forwarded-proto','x-atlas-origin-host'].includes(key)) headers[key]=value;
    headers.host=target.host;
    if (invites && isApi) {
      headers['x-atlas-origin-host'] = request.headers.host;
      if (account && !(publicSignup && hasSession)) headers.authorization = request.headers.authorization;
    }
    if (invites && !isApi) delete headers.cookie;
    const transport=target.protocol==='https:'?https:http;
    const provisioning = (request.method === 'POST' && ['/convite', '/registar'].includes(path)) ||
      (request.method === 'GET' && path === '/entrar/google/retorno');
    const timeout = accessPage && provisioning ? 90000 : 30000;
    const upstream=transport.request({hostname:target.hostname,port:target.port,method:request.method,path:request.url,headers,timeout},result=>{
      const output={};
      for(const [key,value] of Object.entries(result.headers)) if(!hop.has(key)&&key!=='cache-control'&&value!==undefined) output[key]=value;
      output['cache-control']='private, no-store';output['x-robots-tag']='noindex, nofollow, noarchive';
      output['referrer-policy']=accessPage?(output['referrer-policy'] || 'same-origin'):'no-referrer';
      output['x-content-type-options']='nosniff';
      response.writeHead(result.statusCode||502,output);result.pipe(response);
      result.on('error',()=>response.destroy());
    });
    upstream.on('timeout',()=>upstream.destroy(new Error('timeout')));
    upstream.on('error',()=>{if(!response.headersSent)finish(502,'Aplicação indisponível. Tente novamente.');else response.destroy();});
    let received=0;
    request.on('data',chunk=>{received+=chunk.length;if(received>1024*1024){request.unpipe(upstream);upstream.destroy();if(!response.headersSent)finish(413,'Pedido demasiado grande.');}});
    request.on('aborted',()=>upstream.destroy());
    response.on('close',()=>{if(!response.writableFinished)upstream.destroy();});
    request.pipe(upstream);
  });
}

function startPreview() {
  const port=Number(process.env.PORT||8080);
  const internalPort=Number(process.env.NEXT_INTERNAL_PORT||(port===3000?3001:3000));
  if(!Number.isInteger(port)||!Number.isInteger(internalPort)||port===internalPort||Math.min(port,internalPort)<1||Math.max(port,internalPort)>65535)throw new Error('Portas inválidas');
  let isReady=false;
  const nextOrigin = `http://127.0.0.1:${internalPort}`;
  const apiOrigin = process.env.API_URL || 'http://127.0.0.1:8000';
  const server=createPreviewServer({username:process.env.PREVIEW_USER,password:process.env.PREVIEW_PASSWORD,
    nextOrigin,apiOrigin,invites:process.env.ATLAS_INVITES==='1',
    publicSignup:process.env.ATLAS_INVITES==='1'&&process.env.ATLAS_PUBLIC_SIGNUP==='1',ready:()=>isReady});
  const childEnv = {...process.env, PORT:String(internalPort)};
  delete childEnv.PREVIEW_PASSWORD;
  const child=spawn(process.execPath,['node_modules/next/dist/bin/next','start','--hostname','127.0.0.1','--port',String(internalPort)],{stdio:'inherit',env:childEnv});
  child.on('error',()=>process.exit(1));
  child.on('exit',code=>{server.close();process.exit(code||1);});
  const startedAt = performance.now();
  let reportedReady = false;
  const stopReadiness = monitorPreviewReadiness(() => previewReadiness(nextOrigin, apiOrigin), ready => {
    isReady = ready;
    if (ready && !reportedReady) {
      reportedReady = true;
      console.log(`Atlas web and API ready after ${Math.round(performance.now() - startedAt)} ms`);
    }
  });
  server.listen(port,'0.0.0.0',()=>console.log(`Protected preview listening on port ${port}`));
  const stop=()=>{stopReadiness();server.close();child.kill('SIGTERM');};
  process.on('SIGTERM',stop);process.on('SIGINT',stop);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.env.ATLAS_OWNER_WORKSPACES === undefined) {
    startPreview();
  } else {
    let owners;
    try { owners = JSON.parse(process.env.ATLAS_OWNER_WORKSPACES); }
    catch { throw new Error('ATLAS_OWNER_WORKSPACES não contém JSON válido.'); }
    const server = createPreviewServer({owners});
    server.listen(Number(process.env.PORT || 8080), process.env.ATLAS_OWNER_GATEWAY_HOST || '127.0.0.1');
  }
}

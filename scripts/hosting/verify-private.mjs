import {setTimeout as delay} from 'node:timers/promises';

const origin = `http://127.0.0.1:${process.env.PORT || 8080}`;
const authorization = 'Basic ' + Buffer.from(`${process.env.PREVIEW_USER}:${process.env.PREVIEW_PASSWORD}`).toString('base64');
const publicSignup = process.env.ATLAS_INVITES === '1' && process.env.ATLAS_PUBLIC_SIGNUP === '1';

async function check(path, authenticated = true) {
  const headers = authenticated ? {authorization} : {};
  return fetch(new URL(path, origin), {headers, signal: AbortSignal.timeout(10000), redirect: 'manual'});
}

async function readiness() {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    try {
      const response = await check('/_preview/health', false);
      await response.body?.cancel();
      if (response.ok) return true;
    } catch {}
    await delay(1000);
  }
  return false;
}

async function verify() {
  if (!await readiness()) throw Error('Serviço indisponível');
  const [anonymous, deniedApi, page, accounts, ledger] = await Promise.all([
    check('/portfolio', false),
    check('/api/v1/portfolios', false),
    check('/portfolio'),
    check('/api/v1/portfolios'),
    check('/api/v1/portfolios/aggregated/transactions'),
  ]);
  await anonymous.body?.cancel();
  await deniedApi.body?.cancel();
  await page.body?.cancel();
  const anonymousPageProtected = publicSignup
    ? anonymous.status === 303 && anonymous.headers.get('location') === '/entrar' &&
      !anonymous.headers.has('www-authenticate')
    : anonymous.status === 401;
  if (!anonymousPageProtected || deniedApi.status !== 401 || !page.ok || !accounts.ok || !ledger.ok) {
    throw Error('Falhou a verificação de autenticação ou leitura');
  }
  const portfolios = await accounts.json();
  const trades = await ledger.json();
  if (!Array.isArray(portfolios) || !Array.isArray(trades)) throw Error('Resposta inesperada da API');
  const result = {accounts: portfolios.length, transactions: trades.length};
  if (process.env.ATLAS_VERIFY_EODHD === '1') {
    const quote = await check('/api/v1/instruments/AMD.US/prices?start=2026-01-02&end=2026-01-02');
    const prices = await quote.json();
    result.market_status = quote.status;
    result.market_observed = quote.ok && prices.source === 'EODHD' && prices.as_of === '2026-01-02' &&
      prices.data?.some(row => row.date === '2026-01-02' && Number(row.close) > 0) === true;
  }
  return result;
}

try {
  console.log('ATLAS_VERIFY', JSON.stringify(await verify()));
} catch {
  console.error('ATLAS_VERIFY falhou.');
  process.exitCode = 1;
}

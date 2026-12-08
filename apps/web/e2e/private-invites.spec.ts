import {expect, test} from '@playwright/test';

test.use({ignoreHTTPSErrors: process.env.ATLAS_HOSTING_INVITES === '1'});

test('any visitor can create and use an independent private account', async ({browser, page, baseURL}) => {
  test.skip(process.env.ATLAS_HOSTING_INVITES !== '1', 'Requires the isolated hosted container');
  test.setTimeout(120_000);
  const context = await browser.newContext({baseURL, ignoreHTTPSErrors: true});
  try {
    const second = await context.newPage();
    await second.setViewportSize({width: 390, height: 844});
    const ids: string[] = [];
    const password = 'friend-test-only-password';
    for (const [index, visitor] of [page, second].entries()) {
      const username = `public-${index}-${Date.now()}`;
      await visitor.goto('/portfolio');
      await expect(visitor).toHaveURL(/\/entrar$/);
      expect((await visitor.request.get('/api/v1/portfolios')).status()).toBe(401);
      await visitor.getByRole('link', {name: 'Criar conta', exact: true}).click();
      await expect(visitor.getByRole('heading', {name: 'Criar conta no Atlas'})).toBeVisible();
      await visitor.getByLabel('Utilizador').fill(username);
      await visitor.getByLabel('Palavra-passe').fill(password);
      await visitor.getByRole('button', {name: 'Criar conta', exact: true}).click();
      await expect(visitor).toHaveURL(/\/portfolio$/, {timeout: 45_000});
      const list = await visitor.request.get('/api/v1/portfolios');
      expect(list.ok()).toBe(true);
      const [initial] = await list.json();
      ids.push(initial.id);
      expect(await (await visitor.request.get('/api/v1/portfolios/aggregated/transactions')).json()).toEqual([]);
      const header = visitor.locator('.atlas-header');
      const session = header.locator('.atlas-session > summary');
      await expect(session).toContainText('Sessão');
      await session.press('Enter');
      await expect(header.getByRole('link', {name: 'Gerir o meu acesso'})).toBeVisible();
      const signOut = visitor.waitForResponse(response =>
        new URL(response.url()).pathname === '/sair' && response.request().method() === 'POST');
      await header.getByRole('button', {name: 'Terminar sessão'}).click();
      expect((await signOut).status()).toBe(303);
      await expect(visitor).toHaveURL(/\/entrar$/);
      expect((await visitor.request.get('/api/v1/portfolios')).status()).toBe(401);
      await visitor.getByLabel('Utilizador').fill(username);
      await visitor.getByLabel('Palavra-passe').fill(password);
      await visitor.getByRole('button', {name: 'Entrar', exact: true}).click();
      await expect(visitor).toHaveURL(/\/portfolio$/);
      const [restored] = await (await visitor.request.get('/api/v1/portfolios')).json();
      expect(restored.id).toBe(initial.id);
    }
    expect(ids[0]).not.toBe(ids[1]);
    expect((await second.request.get(`/api/v1/portfolios/${ids[0]}/transactions`)).status()).toBe(404);
    await second.goto('/settings');
    await second.getByRole('link', {name: 'Gerir o meu acesso'}).click();
    await second.getByRole('link', {name: 'Código de recuperação'}).click();
    await second.getByLabel('Palavra-passe atual').fill(password);
    await second.getByRole('button', {name: 'Gerar código'}).click();
    await expect(second.getByRole('heading', {name: 'Guarda o código de recuperação'})).toBeVisible();
    await expect(second.getByLabel('Código de recuperação')).toHaveValue(/^[A-Za-z0-9_-]{43}$/);
  } finally {
    await context.close();
  }
});

test('owner invites two friends into independent empty portfolios', async ({browser, page}) => {
  test.skip(process.env.ATLAS_HOSTING_INVITES !== '1', 'Requires the isolated protected container');
  test.setTimeout(120_000);
  const accounts: string[] = [];
  const links: string[] = [];
  await page.goto('/entrar');
  await page.getByLabel('Utilizador').fill('atlas');
  await page.getByLabel('Palavra-passe').fill('hosting-smoke-test-fixture');
  const signIn = page.waitForResponse(response =>
    response.url().endsWith('/entrar') && response.request().method() === 'POST', {timeout: 10_000});
  await page.getByRole('button', {name: 'Entrar', exact: true}).click();
  expect((await signIn).status(), 'owner sign-in form response').toBe(303);
  await expect(page).toHaveURL(/\/acesso$/, {timeout: 10_000});
  await expect(page.getByRole('link', {name: 'Gerir convites'})).toBeVisible();
  await page.getByRole('link', {name: 'Gerir convites'}).click();
  const origin = new URL(page.url()).origin;
  for (let invite = 0; invite < 2; invite++) {
    await page.getByRole('button', {name: 'Gerar convite'}).click();
    const link = page.getByLabel('Link de uso único');
    await expect(link).toHaveValue(/\/convite#[A-Za-z0-9_-]{43}$/);
    const value = await link.inputValue();
    expect(new URL(value).origin).toBe(origin);
    links.push(value);
  }
  expect(new Set(links).size).toBe(2);
  const friends = await Promise.all(links.map(() => browser.newContext({baseURL: origin, ignoreHTTPSErrors: true})));
  try {
    for (const [index, friend] of friends.entries()) {
      const tab = await friend.newPage();
      await tab.goto(links[index]);
      await expect(tab.getByLabel('Código de convite')).toBeHidden();
      await tab.getByLabel('Utilizador').fill(`friend-${index}-${Date.now()}`);
      await tab.getByLabel('Palavra-passe').fill('friend-test-only-password');
      await tab.getByRole('button', {name: 'Criar utilizador'}).click();
      await expect(tab).toHaveURL(/\/portfolio(?:\?.*)?$/, {timeout: 45_000});
      const list = await tab.request.get('/api/v1/portfolios');
      expect(list.ok()).toBe(true);
      const [initial] = await list.json();
      accounts.push(initial.id);
      expect((await tab.request.get('/api/v1/portfolios/aggregated/transactions')).ok()).toBe(true);
      expect(await (await tab.request.get('/api/v1/portfolios/aggregated/transactions')).json()).toEqual([]);
      expect((await tab.request.get('/convites')).status()).toBe(403);
    }
    expect(accounts[0]).not.toBe(accounts[1]);
    expect((await friends[1].request.get(`/api/v1/portfolios/${accounts[0]}/transactions`)).status()).toBe(404);
  } finally {
    await Promise.all(friends.map(friend => friend.close()));
  }
});

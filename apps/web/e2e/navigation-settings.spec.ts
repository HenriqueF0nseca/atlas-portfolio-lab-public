import {expect, test} from '@playwright/test';

test('settings shows textual health, preserves context and supports keyboard navigation', async ({page}) => {
  const name = 'Conta de demonstração com um nome invulgarmente longo para verificar a quebra de linha';
  await page.route('**/api/v1/portfolios', route => route.fulfill({json: [{id: 'demo', name}]}));
  await page.route('**/api/v1/portfolios/preferences', route => route.fulfill({json: {account: 'aggregated'}}));
  let checks = 0;
  await page.route('**/api/v1/health', route => {
    checks += 1;
    return checks === 1 ? route.fulfill({status: 503, json: {detail: 'Offline'}})
      : route.fulfill({json: {status: 'ok'}});
  });
  await page.goto('/settings?account=demo&currency=EUR');
  await expect(page.locator('.settings-accounts').getByText(name, {exact: true})).toBeVisible();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('link', {name: 'Saltar para o conteúdo'})).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.locator('#atlas-content')).toBeFocused();

  if (page.viewportSize()!.width <= 800) {
    const menu = page.locator('.atlas-mobile-menu');
    const trigger = menu.locator('summary');
    await trigger.focus();
    await page.keyboard.press('Enter');
    await expect(menu.getByRole('link', {name: 'Dividendos'})).toHaveAttribute('href', '/dividends?account=demo&currency=EUR');
    await page.keyboard.press('Escape');
    await expect(trigger).toBeFocused();
    await expect(menu.getByRole('navigation')).toBeHidden();
  }
  await expect(page.getByText('Ligação indisponível')).toBeVisible();
  await page.getByRole('button', {name: 'Verificar ligação'}).click();
  await expect(page.getByText('Operacional')).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth);
  expect(overflow).toBe(false);
  await page.keyboard.press('Control+k');
  await expect(page).toHaveURL(/\/search$/);
  await expect(page.getByRole('textbox', {name: 'Pesquisar ativos'})).toBeFocused();
});

test('mobile shortcuts keep the account and currency and fit a narrow screen', async ({page}) => {
  await page.setViewportSize({width: 320, height: 800});
  await page.route('**/api/v1/**', route => route.fulfill({json: []}));
  await page.goto('/settings?account=demo&currency=EUR');
  const shortcuts = page.getByRole('navigation', {name: 'Acesso rápido'});
  const links = shortcuts.getByRole('link');
  await expect(links).toHaveCount(4);
  for (const link of await links.all()) {
    await expect(link).toBeInViewport({ratio: 1});
    expect((await link.boundingBox())?.height).toBeGreaterThanOrEqual(44);
  }
  await shortcuts.getByRole('link', {name: 'Dividendos'}).click();
  await expect(page).toHaveURL(/\/dividends\?account=demo&currency=EUR$/);
  await expect(shortcuts.getByRole('link', {name: 'Dividendos'})).toHaveAttribute('aria-current', 'page');
});

test('account preferences follow keyboard ordering and explicit portfolio URLs', async ({page}) => {
  let accounts = [{id: 'demo', name: 'Conta A'}, {id: 'other', name: 'Conta B'}];
  let preferred = 'aggregated';
  await page.route('**/api/v1/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/portfolios')) return route.fulfill({json: accounts});
    if (path.endsWith('/portfolios/order')) {
      const ids: string[] = route.request().postDataJSON().ids;
      expect(ids).toEqual(['other', 'demo']);
      accounts = ids.map(id => accounts.find(row => row.id === id)!);
      return route.fulfill({json: accounts});
    }
    if (path.endsWith('/portfolios/preferences')) {
      if (route.request().method() === 'PUT') preferred = route.request().postDataJSON().account;
      return route.fulfill({json: {account: preferred}});
    }
    if (path.endsWith('/market-health')) return route.fulfill({json: {providers: []}});
    if (path.endsWith('/positions')) return route.fulfill({json: {}});
    return route.fulfill({json: {data: [], next_cursor: null}});
  });
  await page.goto('/settings');
  await page.getByRole('button', {name: 'Subir Conta B'}).press('Enter');
  await expect(page.getByText('Ordem das contas guardada.')).toBeVisible();
  const rows = page.locator('.settings-accounts > li > strong');
  await expect(rows).toHaveText(['Conta B', 'Conta A']);
  await page.getByRole('combobox', {name: 'Conta inicial da Carteira'}).selectOption('other');
  await expect(page.getByText('Conta inicial guardada.')).toBeVisible();
  await page.reload();
  await expect(rows).toHaveText(['Conta B', 'Conta A']);
  await page.goto('/portfolio');
  await expect(page.getByRole('combobox', {name: 'Conta', exact: true})).toHaveValue('other');
  await page.goto('/portfolio?account=demo');
  await expect(page.getByRole('combobox', {name: 'Conta', exact: true})).toHaveValue('demo');
});

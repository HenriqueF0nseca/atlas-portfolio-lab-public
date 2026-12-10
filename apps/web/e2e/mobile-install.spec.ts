import {expect, test} from '@playwright/test';

test('Atlas exposes an installable standalone manifest and app icons', async ({page, browserName}) => {
  await page.goto('/portfolio');
  const href = await page.locator('link[rel="manifest"]').getAttribute('href');
  expect(href).toBe('/manifest.webmanifest');
  const standalone = page.locator('meta[name="apple-mobile-web-app-capable"]');
  await expect(standalone).toHaveAttribute('content', 'yes');
  await expect(page.locator('meta[name="viewport"]')).toHaveAttribute('content', /viewport-fit=cover/);
  await expect(page.locator('link[rel="apple-touch-icon"]')).toHaveAttribute('href', '/atlas-192.png');
  const response = await page.request.get(href!);
  expect(response.ok()).toBe(true);
  expect(response.headers()['content-type']).toContain('application/manifest+json');
  const manifest = await response.json();
  expect(manifest).toMatchObject({id: '/', start_url: '/portfolio', scope: '/', display: 'standalone'});
  const sizes = await page.evaluate(async (icons: {src: string}[]) => Promise.all(icons.map(async ({src}) => {
    const icon = new Image();
    icon.src = src;
    await icon.decode();
    return [icon.naturalWidth, icon.naturalHeight];
  })), manifest.icons);
  expect(sizes).toEqual([[192, 192], [512, 512]]);
  if (browserName === 'chromium') {
    const cdp = await page.context().newCDPSession(page);
    const {installabilityErrors} = await cdp.send('Page.getInstallabilityErrors');
    expect(installabilityErrors.filter(error => error.errorId !== 'in-incognito')).toEqual([]);
  }
});

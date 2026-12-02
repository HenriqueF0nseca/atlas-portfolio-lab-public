import {expect, test} from '@playwright/test';

test.describe('local performance profile', () => {
  test.skip(process.env.ATLAS_PROFILE !== '1', 'Executar com ATLAS_PROFILE=1');

  test('renders five years of synthetic sessions and exposes the observation table', async ({page}, info) => {
    test.skip(info.project.name !== 'desktop');
    const sessions: {date: string; value: string}[] = [];
    for (let index = 0; index < 1826; index++) {
      const date = new Date(Date.UTC(2021, 0, 4 + index));
      if (date.getUTCDay() === 0 || date.getUTCDay() === 6) continue;
      sessions.push({date: date.toISOString().slice(0, 10), value: String(500 + sessions.length)});
    }
    await page.route('**/api/v1/portfolios/demo/history?*', route => route.fulfill({json: {
      data: sessions,
      end_of_day_twr_series: sessions.map(row => ({date: row.date, factor: String(Number(row.value) / 500)})),
      source: 'FIXTURE FICTÍCIA PARA MEDIÇÃO',
    }}));
    const start = Date.now();
    await page.goto('/performance?account=demo');
    await expect(page.getByRole('img', {name: 'Histórico em %, ' + sessions.length + ' observações'})).toBeVisible();
    const chartMs = Date.now() - start;
    await page.getByText('Explorar pontos do gráfico', {exact: true}).click();
    const tableStart = Date.now();
    await page.getByText('Tabela de observações', {exact: true}).click();
    await expect(page.getByRole('region', {name: 'Tabela de observações'}).getByRole('rowheader')).toHaveCount(sessions.length);
    console.log(JSON.stringify({profile: 'five_years', sessions: sessions.length, chartMs, tableMs: Date.now() - tableStart}));
  });

  test('measures usable controls on slow mobile network', async ({page, browserName}, info) => {
    test.skip(info.project.name !== 'mobile' || browserName !== 'chromium');
    const client = await page.context().newCDPSession(page);
    await client.send('Network.enable');
    await client.send('Network.emulateNetworkConditions', {
      offline: false, latency: 150, downloadThroughput: 200_000, uploadThroughput: 75_000,
    });
    for (const section of ['portfolio', 'transactions']) {
      await client.send('Network.clearBrowserCache');
      const start = Date.now();
      await page.goto('/' + section + '?account=demo');
      if (section === 'portfolio') {
        const period = page.getByRole('button', {name: '1D', exact: true});
        await expect.poll(async () => {
          await period.click();
          return await period.getAttribute('aria-pressed');
        }).toBe('true');
      } else {
        const trigger = page.getByRole('link', {name: 'Adicionar transação', exact: true});
        await expect.poll(async () => {
          const dialog = page.getByRole('dialog', {name: 'Registo manual'});
          if (await dialog.isVisible()) return true;
          await trigger.click();
          return await dialog.isVisible();
        }).toBe(true);
      }
      console.log(JSON.stringify({profile: 'slow_mobile', section, usableMs: Date.now() - start}));
    }
  });
});

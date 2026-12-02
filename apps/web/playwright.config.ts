import {defineConfig} from '@playwright/test';

const requested = process.env.ATLAS_TEST_BROWSER;
const browserName = requested === 'firefox' || requested === 'webkit' ? requested : 'chromium';

export default defineConfig({
  testDir: './e2e',
  use: {baseURL: process.env.BASE_URL || 'http://127.0.0.1:3000', browserName},
  projects: [
    {name: 'desktop', use: {viewport: {width: 1280, height: 900}}},
    {name: 'mobile', use: {viewport: {width: 390, height: 844}}},
  ],
});

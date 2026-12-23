import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests',
  timeout: 180_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  forbidOnly: Boolean(process.env.CI),
  reporter: [['list'], ['html', { open: 'never' }]],
  use: {
    locale: 'es-ES',
    baseURL: process.env.BASE_URL || 'http://127.0.0.1:18080',
    browserName: 'chromium',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    { name: 'movil', use: { viewport: { width: 390, height: 800 } } },
    { name: 'escritorio', use: { viewport: { width: 1280, height: 800 } } },
  ],
});

import { defineConfig } from '@playwright/test'
const port = Number(process.env.AW_E2E_PORT || 3218)
const chromium = process.env.CHROMIUM_PATH
export default defineConfig({
  testDir: 'tests/e2e',
  fullyParallel: false,
  workers: 1,
  timeout: 45_000,
  reporter: 'list',
  use: {
    baseURL: 'http://127.0.0.1:' + port,
    viewport: { width: 1440, height: 900 },
    trace: 'retain-on-failure',
    launchOptions: chromium
      ? {
          executablePath: chromium,
          args: ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage'],
        }
      : undefined,
  },
  webServer: {
    command: 'node tests/fixtures/browser-server.ts',
    url: 'http://127.0.0.1:' + port + '/',
    env: { AW_E2E_PORT: String(port) },
    reuseExistingServer: false,
    timeout: 120000,
  },
})

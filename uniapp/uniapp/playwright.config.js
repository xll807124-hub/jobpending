import { defineConfig } from '@playwright/test'
process.env.NO_PROXY = [process.env.NO_PROXY, 'localhost', '127.0.0.1'].filter(Boolean).join(',')
export default defineConfig({
  testDir: './e2e', workers: 1, timeout: 30000,
  use: {
    baseURL: 'http://127.0.0.1:5174', timezoneId: 'Asia/Shanghai', viewport: { width: 1440, height: 1100 },
    launchOptions: { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || (process.platform === 'win32' ? 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe' : undefined) },
    trace: 'retain-on-failure',
  },
  webServer: { command: 'npm run dev -- --port 5174 --strictPort', url: 'http://127.0.0.1:5174', reuseExistingServer: false },
})

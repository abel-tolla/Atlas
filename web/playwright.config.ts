import { defineConfig, devices } from '@playwright/test'

// Browser tests for the vertical slices: a real Next.js server, a real
// Postgres and a real signed-in session. They need a database, so they are
// a separate command from `npm test`:
//
//   npm run test:e2e
//
// Required in .env.local (the same values the app uses):
//   DATABASE_URL, DATABASE_URL_UNPOOLED, AUTH_SECRET, TOKEN_ENCRYPTION_KEY
//
// Point these at a throwaway database or a Neon branch. The tests write and
// delete rows for one test user, whose email is in e2e/fixtures.ts.

try {
  process.loadEnvFile('.env.local')
} catch {
  // Already set, as in CI.
}

const PORT = 3100
const baseURL = `http://127.0.0.1:${PORT}`

export default defineConfig({
  testDir: './e2e',
  // A failing browser test is often a slow one. Retry once locally, twice in CI.
  retries: process.env.CI ? 2 : 1,
  workers: 1,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: process.env.CI ? 'github' : 'list',
  globalSetup: './e2e/global-setup.ts',
  globalTeardown: './e2e/global-teardown.ts',
  use: {
    baseURL,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: {
    // Serves the production build, so the test sees what a user would see.
    // The build itself is a separate step in the `test:e2e` script: building
    // here can take longer than any sensible webServer timeout, and a
    // timeout there looks like a test failure instead of a slow build.
    command: `npx next start --port ${PORT}`,
    url: `${baseURL}/api/health`,
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
    stdout: 'pipe',
    stderr: 'pipe',
    env: {
      // The tests run on their own port, so AUTH_URL from .env.local would
      // send every sign-in redirect to the development port instead.
      AUTH_URL: baseURL,
      AUTH_TRUST_HOST: 'true',
    },
  },
})

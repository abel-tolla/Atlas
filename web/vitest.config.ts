import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
    environment: 'node',
    // Many test files each start their own PGlite database. Under load the
    // default 10 seconds is not enough, and the setup fails for no real reason.
    hookTimeout: 30_000,
  },
})

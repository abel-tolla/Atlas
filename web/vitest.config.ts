import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
    environment: 'node',
    // Each database test boots PGlite in beforeEach. On a loaded machine
    // that takes longer than the 10-second default, which looked like
    // random failures.
    hookTimeout: 30_000,
  },
})

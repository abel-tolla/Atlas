import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
    environment: 'node',
    // Each database test boots PGlite in beforeEach. On a loaded machine
    // that takes longer than the 10-second default, which looked like
    // random failures.
    hookTimeout: 30_000,
    // One PGlite per worker per test is memory, not CPU. Vitest defaults to
    // about half the cores, which on a 22-core machine with 23 GB meant the
    // workers fought for memory: three tests timed out at eight minutes each
    // and the whole run took 705 s. Four workers pass all 699 in 165 s.
    // Raise it only with a measurement, not a guess.
    maxWorkers: 4,
  },
})

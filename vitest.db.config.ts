import { defineConfig } from 'vitest/config'

// The database suite: real Postgres, run by `npm run test:db` (scripts/db-test.mjs).
// One database for the run, created and dropped by tests/db/global-setup.ts; files run one at a time.
export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/db/**/*.test.ts'],
    globalSetup: ['tests/db/global-setup.ts'],
    fileParallelism: false,
    testTimeout: 120_000,
    hookTimeout: 120_000,
  },
})

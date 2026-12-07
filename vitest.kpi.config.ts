import { defineConfig } from 'vitest/config';

/**
 * KPI tier. Requires a seeded database (`npm run seed`) and is never run in CI.
 *
 * Separate from the integration tier because the two have incompatible expectations about the
 * database: collector tests wipe what they touch, these tests read a populated dataset.
 */
export default defineConfig({
  test: {
    include: ['packages/*/src/**/*.kpi.test.ts'],
    setupFiles: ['tests/setup.int.ts'],
    environment: 'node',
    testTimeout: 120_000,
    hookTimeout: 120_000,
    fileParallelism: false,
  },
});

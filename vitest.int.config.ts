import { defineConfig } from 'vitest/config';

/**
 * Integration tier. Needs a running SQL Server (`npm run db:up`) and is deliberately never run in
 * CI — see .github/workflows/ci.yml.
 */
export default defineConfig({
  test: {
    include: ['packages/*/src/**/*.int.test.ts'],
    setupFiles: ['tests/setup.int.ts'],
    environment: 'node',
    testTimeout: 60_000,
    hookTimeout: 120_000,
    fileParallelism: false,
  },
});

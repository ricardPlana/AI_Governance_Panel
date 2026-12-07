import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    /* Unit tier only. CI must never require a database or a live API (PLAN.md §8), so both
       database-backed tiers are excluded by filename:
         *.int.test.ts — collector integration, needs the SQL container
         *.kpi.test.ts — KPI views, needs a *seeded* database as well
       Excluding by suffix rather than by directory is what keeps a new database-backed test from
       silently joining the CI tier just because of where it was placed. */
    include: ['packages/*/src/**/*.test.ts', 'apps/*/src/**/*.test.ts'],
    exclude: ['**/node_modules/**', '**/dist/**', '**/*.int.test.ts', '**/*.kpi.test.ts'],
    environment: 'node',
    /* Disables the `.env` loader for this tier — see the file for why. */
    setupFiles: ['./vitest.unit.setup.ts'],
  },
});

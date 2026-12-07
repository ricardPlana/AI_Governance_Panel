/**
 * The run lock against a real SQL Server.
 *
 * Excluded from the CI unit tier — run with `npm run db:up && npm run test:int`.
 */
import { afterAll, describe, expect, it } from 'vitest';

import { closePool, ensureDatabase, tryAppLock } from './client.js';

const RESOURCE = 'aigov-test-applock';

afterAll(async () => {
  await closePool();
});

describe('tryAppLock', () => {
  it('lets one holder in at a time and frees the lock on release', async () => {
    await ensureDatabase();

    const first = await tryAppLock(RESOURCE);
    expect(first).not.toBeNull();

    // A second taker, even in the same process, is refused without waiting.
    const started = Date.now();
    expect(await tryAppLock(RESOURCE)).toBeNull();
    expect(Date.now() - started).toBeLessThan(5_000);

    await first!.release();

    const again = await tryAppLock(RESOURCE);
    expect(again).not.toBeNull();
    await again!.release();
  });

  it('is held across idle time, not just while a statement runs', async () => {
    const held = await tryAppLock(RESOURCE);
    expect(held).not.toBeNull();
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    expect(await tryAppLock(RESOURCE)).toBeNull();
    await held!.release();
  });
});

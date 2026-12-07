import { beforeEach } from 'vitest';

import { clearSecretCache, setEnvFilePath } from './packages/core/src/auth/secrets.js';

/**
 * The unit tier never reads the developer's `.env`.
 *
 * CI has no `.env`, so without this the tier means something different on a configured machine
 * than it does in CI — and the machine that is set up correctly is the one that goes red. It also
 * keeps live tokens away from the runner, which prints resolved values when an assertion fails.
 */
setEnvFilePath(null);
beforeEach(() => {
  setEnvFilePath(null);
  clearSecretCache();
});

import { afterEach, describe, expect, it } from 'vitest';

import {
  SECRETS,
  clearSecretCache,
  getSecret,
  isVaultNotFound,
  setVaultFetch,
  tryGetSecret,
  vaultSecretName,
} from './secrets.js';

afterEach(() => {
  clearSecretCache();
  setVaultFetch(null);
  delete process.env['AIGOV_GITHUB_ORG'];
  delete process.env['AIGOV_KEYVAULT_NAME'];
});

describe('vaultSecretName', () => {
  // Key Vault secret names allow only alphanumerics and dashes.
  it('converts an env var name to a legal Key Vault name', () => {
    expect(vaultSecretName('AIGOV_GITHUB_METRICS_PAT')).toBe('aigov-github-metrics-pat');
  });
});

describe('resolution order', () => {
  it('prefers the environment', async () => {
    process.env['AIGOV_GITHUB_ORG'] = 'from-env';
    setVaultFetch(async () => 'from-vault');
    expect(await tryGetSecret('githubOrg')).toBe('from-env');
  });

  it('falls through to Key Vault when the environment has nothing', async () => {
    setVaultFetch(async (name) => (name === 'aigov-github-org' ? 'from-vault' : null));
    expect(await tryGetSecret('githubOrg')).toBe('from-vault');
  });

  // .env.example ships every key present but empty. A half-filled .env must not mask Key Vault
  // and then fail later as a confusing 401.
  it('treats a blank environment value as absent', async () => {
    process.env['AIGOV_GITHUB_ORG'] = '   ';
    setVaultFetch(async () => 'from-vault');
    expect(await tryGetSecret('githubOrg')).toBe('from-vault');
  });

  it('returns null when no source has the secret', async () => {
    setVaultFetch(async () => null);
    expect(await tryGetSecret('githubOrg')).toBeNull();
  });

  it('memoizes so a Key Vault round trip happens once per process', async () => {
    let calls = 0;
    setVaultFetch(async () => {
      calls += 1;
      return 'v';
    });
    await tryGetSecret('githubOrg');
    await tryGetSecret('githubOrg');
    expect(calls).toBe(1);
  });
});

describe('getSecret', () => {
  it('throws a message naming both the env var and the Key Vault entry', async () => {
    setVaultFetch(async () => null);
    await expect(getSecret('githubMetricsPat')).rejects.toThrow(
      /AIGOV_GITHUB_METRICS_PAT.*aigov-github-metrics-pat/s,
    );
  });
});

describe('registry', () => {
  it('prefixes every secret so ambient environment variables cannot collide', () => {
    for (const envVar of Object.values(SECRETS)) {
      expect(envVar).toMatch(/^AIGOV_/);
    }
  });
});

describe('isVaultNotFound', () => {
  it('recognises the Key Vault answer for a secret that does not exist', () => {
    expect(isVaultNotFound({ statusCode: 404 })).toBe(true);
    expect(isVaultNotFound({ code: 'SecretNotFound', statusCode: 404 })).toBe(true);
  });

  it('leaves every other failure to propagate', () => {
    expect(isVaultNotFound({ statusCode: 403, code: 'Forbidden' })).toBe(false);
    expect(isVaultNotFound(new Error('getaddrinfo ENOTFOUND'))).toBe(false);
    expect(isVaultNotFound(null)).toBe(false);
    expect(isVaultNotFound('404')).toBe(false);
  });
});

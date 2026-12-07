import sql from 'mssql';
import { describe, expect, it } from 'vitest';

import {
  DEFAULT_REQUEST_TIMEOUT_MS,
  assertSupportedAuthentication,
  withDefaultRequestTimeout,
} from './client.js';

const BASE = 'Server=tcp:example.database.windows.net,1433;Database=aigov;Encrypt=true';

/** What the driver itself makes of a connection string — no connection is opened. */
function authenticationType(cs: string): string | undefined {
  const parsed = (
    sql.ConnectionPool as unknown as {
      parseConnectionString(cs: string): { authentication_type?: string };
    }
  ).parseConnectionString(cs);
  return parsed.authentication_type;
}

describe('the mssql driver', () => {
  // These pin the driver behaviour the guard exists for. If an upgrade changes them, the guard's
  // list needs revisiting.
  it('reads Active Directory Integrated as DefaultAzureCredential', () => {
    expect(authenticationType(`${BASE};Authentication=Active Directory Integrated`)).toBe(
      'azure-active-directory-default',
    );
  });

  it('silently reads Active Directory Default as SQL authentication', () => {
    expect(authenticationType(`${BASE};Authentication=Active Directory Default`)).toBe('default');
  });
});

describe('assertSupportedAuthentication', () => {
  it('accepts a string with no Authentication key', () => {
    expect(() => assertSupportedAuthentication(`${BASE};User Id=sa;Password=x`)).not.toThrow();
  });

  it('accepts the Entra modes the driver recognises, in any case', () => {
    for (const mode of ['Active Directory Integrated', 'active directory password', 'NTLM']) {
      expect(() => assertSupportedAuthentication(`${BASE};Authentication=${mode}`)).not.toThrow();
    }
  });

  it('refuses values other drivers accept but mssql would replace with SQL authentication', () => {
    for (const mode of ['Active Directory Default', 'Active Directory Managed Identity']) {
      expect(() => assertSupportedAuthentication(`${BASE};Authentication=${mode}`)).toThrow(
        /Active Directory Integrated/,
      );
    }
  });
});

describe('withDefaultRequestTimeout', () => {
  function requestTimeout(cs: string): number | undefined {
    return (
      sql.ConnectionPool as unknown as {
        parseConnectionString(cs: string): { requestTimeout?: number };
      }
    ).parseConnectionString(cs).requestTimeout;
  }

  it('leaves the driver at 15 seconds when the string says nothing — the reason it exists', () => {
    expect(requestTimeout(BASE)).toBeUndefined();
  });

  it('adds the default to a string without one, in a form the driver reads', () => {
    expect(requestTimeout(withDefaultRequestTimeout(BASE))).toBe(DEFAULT_REQUEST_TIMEOUT_MS);
    expect(requestTimeout(withDefaultRequestTimeout(`${BASE};`))).toBe(DEFAULT_REQUEST_TIMEOUT_MS);
  });

  it('keeps a value the deployment set, in any case', () => {
    const cs = `${BASE};request timeout=30000`;
    expect(withDefaultRequestTimeout(cs)).toBe(cs);
    expect(requestTimeout(withDefaultRequestTimeout(cs))).toBe(30000);
  });
});

import { describe, expect, it } from 'vitest';
import { resolveWebAuthnConfig } from '../src/webauthn-config';

describe('resolveWebAuthnConfig', () => {
  it('keeps the localhost defaults when nothing is set', () => {
    expect(resolveWebAuthnConfig({})).toEqual({
      rpID: 'localhost',
      rpName: 'localhost',
      origin: 'http://localhost:1900',
    });
  });

  it('derives RP ID and origin from PUBLIC_URL', () => {
    expect(resolveWebAuthnConfig({ PUBLIC_URL: 'https://sync.example.com' })).toEqual({
      rpID: 'sync.example.com',
      rpName: 'sync.example.com',
      origin: 'https://sync.example.com',
    });
  });

  it('keeps a non-default port in the origin but not in the RP ID, and drops the path', () => {
    expect(
      resolveWebAuthnConfig({ PUBLIC_URL: 'https://Sync.Example.com:8443/base/' }),
    ).toEqual({
      rpID: 'sync.example.com',
      rpName: 'sync.example.com',
      origin: 'https://sync.example.com:8443',
    });
  });

  it('lets explicit WEBAUTHN_* values win over PUBLIC_URL, each on its own', () => {
    const env = {
      PUBLIC_URL: 'https://sync.example.com',
      WEBAUTHN_RP_ID: 'example.com',
      WEBAUTHN_RP_NAME: 'My Sync',
    };
    expect(resolveWebAuthnConfig(env)).toEqual({
      rpID: 'example.com',
      rpName: 'My Sync',
      origin: 'https://sync.example.com',
    });
    expect(
      resolveWebAuthnConfig({ ...env, WEBAUTHN_ORIGIN: 'https://auth.example.com' })
        .origin,
    ).toBe('https://auth.example.com');
  });

  it('treats empty WEBAUTHN_* values (as Compose and Helm pass them) as unset', () => {
    expect(
      resolveWebAuthnConfig({
        PUBLIC_URL: 'https://sync.example.com',
        WEBAUTHN_RP_ID: '',
        WEBAUTHN_ORIGIN: '',
      }),
    ).toMatchObject({ rpID: 'sync.example.com', origin: 'https://sync.example.com' });
  });

  it('falls back to localhost when PUBLIC_URL is not an http(s) URL', () => {
    expect(resolveWebAuthnConfig({ PUBLIC_URL: 'sync.example.com' })).toMatchObject({
      rpID: 'localhost',
      origin: 'http://localhost:1900',
    });
  });
});

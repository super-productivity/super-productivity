import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Fastify, { FastifyInstance } from 'fastify';

// Stands in for whatever a route calls with the address, e.g. to store a challenge.
const handler = vi.hoisted(() => vi.fn());

vi.mock('../src/auth', () => ({
  registerWithMagicLink: handler,
  requestLoginMagicLink: handler,
}));
vi.mock('../src/passkey', () => ({
  generateRegistrationOptions: handler,
  verifyRegistration: handler,
  generateAuthenticationOptions: handler,
  verifyAuthentication: handler,
  requestPasskeyRecovery: handler,
}));

const DOMAIN = '@example.com';
const addressOfLength = (length: number): string =>
  'a'.repeat(length - DOMAIN.length) + DOMAIN;

describe('email length limit of the unauthenticated routes', () => {
  let app: FastifyInstance;

  beforeEach(() => {
    handler.mockReset().mockRejectedValue(new Error('Not part of this test'));
    app = Fastify();
  });

  afterEach(async () => {
    await app.close();
  });

  it.each([
    { url: '/register/magic-link', privateInstall: false },
    { url: '/register/passkey/options', privateInstall: false },
    { url: '/register/passkey/verify', privateInstall: false },
    { url: '/login/magic-link', privateInstall: false },
    { url: '/login/passkey/options', privateInstall: false },
    { url: '/login/passkey/verify', privateInstall: false },
    { url: '/recover/passkey', privateInstall: false },
    // These two also take an account name on a private install
    { url: '/login/passkey/options', privateInstall: true },
    { url: '/login/passkey/verify', privateInstall: true },
  ])('$url (private install: $privateInstall)', async ({ url, privateInstall }) => {
    const { apiRoutes } = await import('../src/api');
    await app.register(apiRoutes, { requireTermsConsent: false, privateInstall });
    const post = (email: string): Promise<{ statusCode: number }> =>
      app.inject({ method: 'POST', url, payload: { email, credential: {} } });

    expect((await post(addressOfLength(255))).statusCode).toBe(400);
    expect(handler).not.toHaveBeenCalled();

    await post(addressOfLength(254));
    expect(handler).toHaveBeenCalledTimes(1);
    expect(handler.mock.calls[0][0]).toBe(addressOfLength(254));
  });
});

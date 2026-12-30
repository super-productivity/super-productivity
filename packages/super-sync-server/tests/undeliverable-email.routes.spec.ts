import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Fastify, { FastifyInstance } from 'fastify';

const mocks = vi.hoisted(() => ({
  requestLoginMagicLink: vi.fn(),
  registerWithMagicLink: vi.fn(),
  verifyRegistration: vi.fn(),
  generateRegistrationOptions: vi.fn(),
  requestPasskeyRecovery: vi.fn(),
}));

vi.mock('../src/auth', () => ({
  requestLoginMagicLink: mocks.requestLoginMagicLink,
  registerWithMagicLink: mocks.registerWithMagicLink,
}));
vi.mock('../src/passkey', () => ({
  verifyRegistration: mocks.verifyRegistration,
  generateRegistrationOptions: mocks.generateRegistrationOptions,
  requestPasskeyRecovery: mocks.requestPasskeyRecovery,
}));
vi.mock('../src/connect/connect-request.store', async (original) => ({
  ...(await original<object>()),
  pendingConnectRequestId: async () => undefined,
}));

describe('mail domains the server cannot reach (#11801)', () => {
  let app: FastifyInstance;
  const credential = {
    id: 'c',
    rawId: 'c',
    response: { clientDataJSON: 'x', attestationObject: 'x' },
    type: 'public-key',
    clientExtensionResults: {},
  };

  const post = (
    url: string,
    email: string,
  ): Promise<{ statusCode: number; body: string }> =>
    app.inject({ method: 'POST', url: `/api${url}`, payload: { email, credential } });

  beforeEach(async () => {
    vi.stubEnv('UNDELIVERABLE_EMAIL_DOMAINS', 'outlook.com, Hotmail.com');
    for (const mock of Object.values(mocks)) {
      mock.mockReset().mockResolvedValue({ message: 'Sent.' });
    }
    const { apiRoutes } = await import('../src/api');
    app = Fastify();
    await app.register(apiRoutes, { prefix: '/api', requireTermsConsent: false });
    await app.ready();
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await app.close();
  });

  const REGISTER_URLS = [
    '/register/magic-link',
    '/register/passkey/options',
    '/register/passkey/verify',
  ];

  it.each(REGISTER_URLS)('refuses %s and says why', async (url) => {
    const res = await post(url, 'Me@HOTMAIL.com');
    expect(res.statusCode).toBe(422);
    expect(JSON.parse(res.body).error).toContain('do not reach hotmail.com');
    expect(mocks.registerWithMagicLink).not.toHaveBeenCalled();
    expect(mocks.generateRegistrationOptions).not.toHaveBeenCalled();
    expect(mocks.verifyRegistration).not.toHaveBeenCalled();
  });

  it.each(REGISTER_URLS)('lets other domains through %s', async (url) => {
    expect((await post(url, 'me@notoutlook.com')).statusCode).toBeLessThan(300);
  });

  it.each(['/login/magic-link', '/recover/passkey'])(
    'still sends the link for %s, with a warning',
    async (url) => {
      const blocked = await post(url, 'me@outlook.com');
      expect(blocked.statusCode).toBe(200);
      expect(JSON.parse(blocked.body).message).toContain('do not reach outlook.com');

      expect(JSON.parse((await post(url, 'me@example.com')).body).message).toBe('Sent.');
    },
  );

  it('changes nothing when unset', async () => {
    vi.stubEnv('UNDELIVERABLE_EMAIL_DOMAINS', '');
    expect((await post('/register/magic-link', 'me@outlook.com')).statusCode).toBe(201);
  });
});

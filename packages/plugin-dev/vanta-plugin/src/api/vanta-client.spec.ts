import { describe, expect, it } from 'vitest';
import { VantaClient, type VantaRequestJson, type VantaRequestOptions } from './vanta-client';

describe('VantaClient', () => {
  it('shares one OAuth token request across concurrent test calls', async () => {
    let tokenRequestCount = 0;
    const authorizationHeaders: string[] = [];
    const requestJson: VantaRequestJson = async <T>(
      url: string,
      options: VantaRequestOptions,
    ): Promise<T> => {
      if (url === 'https://api.vanta.com/oauth/token') {
        tokenRequestCount += 1;
        await new Promise((resolve) => setTimeout(resolve, 0));
        return { access_token: 'vat-test-token' } as T;
      }

      authorizationHeaders.push(options.headers?.authorization ?? '');
      return { results: { data: [], pageInfo: { hasNextPage: false } } } as T;
    };

    const client = new VantaClient({
      oauthConfig: {
        clientId: 'vci-test',
        clientSecret: 'vcs-test',
        tokenScope: 'vanta-api.all:read',
        tokenUrl: 'https://api.vanta.com/oauth/token',
      },
      requestJson,
    });

    await Promise.all([client.getTests({ maxPages: 1 }), client.getTests({ maxPages: 1 })]);

    expect(tokenRequestCount).toBe(1);
    expect(authorizationHeaders).toEqual(['Bearer vat-test-token', 'Bearer vat-test-token']);
  });
});

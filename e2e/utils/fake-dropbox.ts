import type { BrowserContext, Route } from '@playwright/test';

/* eslint-disable @typescript-eslint/naming-convention */

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': 'authorization, content-type, dropbox-api-arg',
  'access-control-allow-methods': '*',
  'access-control-expose-headers': 'dropbox-api-result, retry-after',
};

interface Session {
  account: string;
  accessToken: string;
}

/**
 * In-memory Dropbox with several accounts, answering the app's requests by
 * interception. The auth code typed into the app is the account to sign in to.
 */
export class FakeDropbox {
  private readonly _files = new Map<string, { rev: string; data: string }>();
  /** By refresh token. An access token that is not the current one gets a 401. */
  private readonly _sessions = new Map<string, Session>();
  private _counter = 0;

  async attach(context: BrowserContext): Promise<void> {
    await context.route(/https:\/\/(api|content)\.dropboxapi\.com\//, (route) =>
      this._handle(route),
    );
  }

  /** Makes every client refresh its access token on the next request. */
  expireAccessTokens(): void {
    for (const session of this._sessions.values()) {
      session.accessToken = '';
    }
  }

  private async _handle(route: Route): Promise<void> {
    const request = route.request();
    const json = (status: number, body: unknown): Promise<void> =>
      route.fulfill({
        status,
        headers: CORS,
        contentType: 'application/json',
        body: JSON.stringify(body),
      });
    if (request.method() === 'OPTIONS') {
      await route.fulfill({ status: 200, headers: CORS });
      return;
    }

    const endpoint = new URL(request.url()).pathname.replace(/^\/(2\/)?/, '');
    const body = request.postData() ?? '';
    if (endpoint === 'oauth2/token') {
      const params = new URLSearchParams(body);
      await json(...this._token(params));
      return;
    }

    const headers = await request.allHeaders();
    const session = [...this._sessions.values()].find(
      ({ accessToken }) =>
        accessToken && headers['authorization'] === `Bearer ${accessToken}`,
    );
    if (!session) {
      await json(401, { error_summary: 'expired_access_token/..' });
      return;
    }
    if (endpoint === 'users/get_current_account') {
      await json(200, { account_id: session.account });
      return;
    }

    const arg = JSON.parse(headers['dropbox-api-arg'] ?? body);
    const key = `${session.account}:${arg.path}`;
    const file = this._files.get(key);
    if (endpoint === 'files/upload') {
      const mode = arg.mode as { '.tag': string; update?: string };
      const isConflict =
        (mode['.tag'] === 'add' && !!file) ||
        (mode['.tag'] === 'update' && file?.rev !== mode.update);
      if (isConflict) {
        await json(409, { error_summary: 'path/conflict/file/..' });
        return;
      }
      const rev = `rev${++this._counter}`;
      this._files.set(key, { rev, data: body });
      await json(200, { rev, size: Buffer.byteLength(body) });
      return;
    }
    if (!file) {
      await json(409, { error_summary: 'path/not_found/..' });
      return;
    }
    const meta = { rev: file.rev, size: Buffer.byteLength(file.data) };
    switch (endpoint) {
      case 'files/get_metadata':
        await json(200, meta);
        return;
      case 'files/download':
        await route.fulfill({
          status: 200,
          headers: { ...CORS, 'dropbox-api-result': JSON.stringify(meta) },
          contentType: 'application/octet-stream',
          body: file.data,
        });
        return;
      case 'files/delete_v2':
        this._files.delete(key);
        await json(200, {});
        return;
      default:
        throw new Error(`FakeDropbox: unexpected request ${endpoint}`);
    }
  }

  private _token(params: URLSearchParams): [number, unknown] {
    const accessToken = `access${++this._counter}`;
    if (params.get('grant_type') === 'authorization_code') {
      const account = params.get('code') as string;
      const refreshToken = `refresh${++this._counter}`;
      this._sessions.set(refreshToken, { account, accessToken });
      return [
        200,
        {
          access_token: accessToken,
          refresh_token: refreshToken,
          expires_in: 14400,
          account_id: account,
        },
      ];
    }
    const session = this._sessions.get(params.get('refresh_token') ?? '');
    if (!session) {
      return [400, { error: 'invalid_grant' }];
    }
    session.accessToken = accessToken;
    // As on the real server, a refresh doesn't name the account.
    return [200, { access_token: accessToken, expires_in: 14400 }];
  }
}

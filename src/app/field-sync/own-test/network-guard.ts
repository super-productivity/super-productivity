/**
 * The app of the self-test holds a copy of somebody's real data, also the settings of their
 * sync and their issue providers. So it talks to nobody but its own files and a server that
 * says of itself that it does field sync. No released server says that.
 */
export interface NetworkGuardOptions {
  isQuiet: () => boolean;
  page: string;
  /** Asks a server who it is. Without any login. */
  ask: (url: string) => Promise<unknown>;
}

export class NotAllowedHereError extends Error {
  constructor(host: string, why: string) {
    super(`The test app does not talk to ${host}: ${why}`);
    this.name = 'NotAllowedHereError';
  }
}

/** What only a SuperSync server is asked. Some of it can delete an account's data. */
const SYNC_PATH =
  /\/api\/(sync|field-sync|replace-token|capture|connect|account|delete|user)/;
const OFFICIAL = /(^|\.)super-productivity\.com$/i;

export class NetworkGuard {
  private readonly _known = new Map<string, Promise<boolean>>();
  private readonly _proven = new Set<string>();

  constructor(private readonly _options: NetworkGuardOptions) {}

  /** Why not, as far as that can be said without asking anybody. */
  private _refusal(url: URL): string | undefined {
    if (OFFICIAL.test(url.hostname)) return 'it is not a server for the test';
    if (this._proven.has(url.origin)) return undefined;
    if (SYNC_PATH.test(url.pathname)) return 'it has not said that it does field sync';
    return this._options.isQuiet()
      ? 'issue providers and other services are switched off here'
      : undefined;
  }

  private _parse(raw: string): URL | undefined {
    const url = new URL(raw.replace(/^ws/i, 'http'), this._options.page);
    const isRemote = /^https?:$/.test(url.protocol);
    return isRemote && url.origin !== new URL(this._options.page).origin
      ? url
      : undefined;
  }

  /** For what cannot wait: a server has to be known already. */
  checkNow(raw: string): void {
    const url = this._parse(raw);
    const why = url && this._refusal(url);
    if (url && why) throw new NotAllowedHereError(url.host, why);
  }

  async check(raw: string): Promise<void> {
    const url = this._parse(raw);
    if (!url || !this._refusal(url)) return;
    if (!OFFICIAL.test(url.hostname)) await this._ask(url.origin);
    this.checkNow(raw);
  }

  private async _ask(origin: string): Promise<void> {
    let answer = this._known.get(origin);
    if (!answer) {
      answer = this._options
        .ask(`${origin}/api/server-info`)
        .then(
          (info) => (info as { isFieldSync?: boolean } | undefined)?.isFieldSync === true,
        );
      this._known.set(origin, answer);
    }
    try {
      if (await answer) this._proven.add(origin);
      // It may be updated while the app is open.
      else this._known.delete(origin);
    } catch (e) {
      // Not reachable now is no answer. The request itself would fail the same way.
      this._known.delete(origin);
      throw e;
    }
  }
}

/** Every way out of a page: requests, sockets, and those that a phone's system makes. */
export const guardNetwork = (isQuiet: () => boolean): void => {
  const page = location.href.startsWith('http') ? location.href : 'http://own.invalid/';
  const realFetch = globalThis.fetch.bind(globalThis);
  const guard = new NetworkGuard({
    isQuiet,
    page,
    ask: async (url) => {
      const response = await realFetch(url, { credentials: 'omit', cache: 'no-store' });
      return response.ok ? response.json().catch(() => undefined) : undefined;
    },
  });
  globalThis.fetch = async (input, init) => {
    await guard.check(input instanceof Request ? input.url : String(input));
    return realFetch(input, init);
  };
  const { open } = XMLHttpRequest.prototype;
  XMLHttpRequest.prototype.open = function (
    this: XMLHttpRequest,
    method: string,
    url: string | URL,
    ...rest: unknown[]
  ): void {
    guard.checkNow(String(url));
    (open as (...args: unknown[]) => void).call(this, method, url, ...rest);
  } as typeof open;
  const RealSocket = globalThis.WebSocket;
  globalThis.WebSocket = new Proxy(RealSocket, {
    construct: (target, args: [string | URL, (string | string[])?]) => {
      guard.checkNow(String(args[0]));
      return new target(...args);
    },
  });
  const native = (globalThis as unknown as { Capacitor?: NativeBridge }).Capacitor;
  const { nativePromise } = native ?? {};
  if (native && nativePromise)
    native.nativePromise = async (plugin, method, options) => {
      if (options?.url && /http/i.test(plugin)) await guard.check(options.url);
      return nativePromise.call(native, plugin, method, options);
    };
};

interface NativeBridge {
  nativePromise?: (
    plugin: string,
    method: string,
    options?: { url?: string },
  ) => Promise<unknown>;
}

/** The hosted Plainspace instance; self-hosted ones are configured per provider. */
export const PLAINSPACE_DEFAULT_HOST = 'https://plainspace.org';

/**
 * The host without surrounding whitespace or trailing slashes: the base every
 * Plainspace URL is built on, so `https://ps.example.com/` never produces
 * `//api/...`.
 */
export const plainspaceOrigin = (host: string): string => host.trim().replace(/\/+$/, '');

/** One key per instance, however a provider or the account spells its host. */
export const plainspaceHostKey = (host: string): string =>
  plainspaceOrigin(host).toLowerCase();

export const isSamePlainspaceHost = (a: string, b: string): boolean =>
  plainspaceHostKey(a) === plainspaceHostKey(b);

/**
 * An absolute http(s) URL. Anything else (`ps.example.com`, `ftp://…`) would be
 * resolved against the app's own origin, so it is never connected to.
 */
export const isPlainspaceHostValid = (host: string): boolean =>
  /^https?:\/\/[^/\s]+/i.test(host.trim());

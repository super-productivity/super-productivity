/** The hosted Plainspace instance; self-hosted ones are configured per provider. */
export const PLAINSPACE_DEFAULT_HOST = 'https://plainspace.org';

/**
 * The host without surrounding whitespace or trailing slashes: the base every
 * Plainspace URL is built on, so `https://ps.example.com/` never produces
 * `//api/...`.
 */
export const plainspaceOrigin = (host: string): string => host.trim().replace(/\/+$/, '');

/**
 * One key per instance, however a provider or the account spells its host:
 * scheme and host are case-insensitive, a path is not.
 */
export const plainspaceHostKey = (host: string): string =>
  plainspaceOrigin(host).replace(/^[^/]*\/\/[^/]*/, (authority) =>
    authority.toLowerCase(),
  );

export const isSamePlainspaceHost = (a: string, b: string): boolean =>
  plainspaceHostKey(a) === plainspaceHostKey(b);

/**
 * An http(s) base URL: scheme, host and port, optionally a path; no
 * credentials, query or fragment. Anything else (`ps.example.com`, `ftp://…`)
 * would resolve against the app's own origin or break the API URLs built on
 * it. Also the host field's `pattern`, so the field and the check agree.
 */
export const PLAINSPACE_HOST_PATTERN = 'https?://[^\\s/?#@]+(/[^\\s?#]*)?';
const HOST_REGEX = new RegExp(`^(?:${PLAINSPACE_HOST_PATTERN})$`);

export const isPlainspaceHostValid = (host: string): boolean =>
  HOST_REGEX.test(host.trim());

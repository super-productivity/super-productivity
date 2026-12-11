/**
 * `<base href>` that only the web app bundled into the SuperSync server image
 * is built with (`ng build --base-href /app/`, packages/super-sync-server/Dockerfile).
 * Every other build keeps `./` from src/index.html.
 */
export const BUNDLED_SYNC_SERVER_BASE_HREF = '/app/';

/**
 * The SuperSync server that serves this app, or `null` when this is not the
 * bundled build (#9400).
 *
 * The signal is the build-time `<base href>`, not the URL path: a plain web
 * bundle self-hosted under `/app/` without a sync server, or the Flatpak
 * renderer installed under `/app/`, must not misfire. An origin that is not
 * http(s) (`file://` → `"null"`, `app://`, `capacitor://`) never becomes the
 * default, since `superSync.baseUrl` is synced to the user's other devices.
 */
export const getBundledSyncServerBaseUrl = (
  baseHref: string | null | undefined,
  origin: string | null | undefined,
): string | null => {
  if (baseHref !== BUNDLED_SYNC_SERVER_BASE_HREF || !origin) {
    return null;
  }
  return /^https?:\/\/[^/]+$/i.test(origin) ? origin : null;
};

/** Evaluated once at load; `null` outside a document (workers) and in other builds. */
export const BUNDLED_SYNC_SERVER_BASE_URL: string | null =
  typeof document === 'undefined'
    ? null
    : getBundledSyncServerBaseUrl(
        document.querySelector('base')?.getAttribute('href'),
        globalThis.location?.origin,
      );

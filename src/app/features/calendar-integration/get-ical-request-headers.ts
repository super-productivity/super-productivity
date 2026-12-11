import { CORS_SKIP_EXTRA_HEADERS, IS_WEB_BROWSER } from '../../app.constants';

/**
 * Headers for fetching an iCal feed. In Electron and Android they force
 * revalidation: Chromium caches a "301 Moved Permanently" indefinitely, so a feed
 * that once redirected (e.g. to an SSO login page) kept failing after the server
 * was fixed (#11510). `max-age=0` rather than `no-cache` so an unchanged feed can
 * still be answered with a 304. Browser builds skip it, as the header would
 * trigger a CORS preflight that most feed servers don't answer.
 */
export const getIcalRequestHeaders = (
  isWebBrowser = IS_WEB_BROWSER,
): Record<string, string> =>
  isWebBrowser
    ? { ...CORS_SKIP_EXTRA_HEADERS }
    : // eslint-disable-next-line @typescript-eslint/naming-convention
      { ...CORS_SKIP_EXTRA_HEADERS, 'Cache-Control': 'max-age=0' };

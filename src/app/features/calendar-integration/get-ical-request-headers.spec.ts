import { getIcalRequestHeaders } from './get-ical-request-headers';

describe('getIcalRequestHeaders', () => {
  // #11510: Chromium replays a cached "301 Moved Permanently" forever, so a feed
  // that once redirected to a login page kept failing after the server was fixed.
  it('asks Electron/Android requests to revalidate instead of replaying the HTTP cache', () => {
    expect(getIcalRequestHeaders(false)['Cache-Control']).toBe('max-age=0');
  });

  // A non-safelisted header forces a CORS preflight, which most feeds don't answer.
  it('adds no cache header in browser builds', () => {
    expect(getIcalRequestHeaders(true)['Cache-Control']).toBeUndefined();
  });
});

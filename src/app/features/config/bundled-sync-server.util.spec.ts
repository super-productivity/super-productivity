import {
  BUNDLED_SYNC_SERVER_BASE_URL,
  getBundledSyncServerBaseUrl,
} from './bundled-sync-server.util';

describe('getBundledSyncServerBaseUrl', () => {
  it('returns the serving origin for the bundled build over https', () => {
    expect(getBundledSyncServerBaseUrl('/app/', 'https://sync.example.com')).toBe(
      'https://sync.example.com',
    );
  });

  it('returns the serving origin for the bundled build over http with a port', () => {
    expect(getBundledSyncServerBaseUrl('/app/', 'http://192.168.1.5:1900')).toBe(
      'http://192.168.1.5:1900',
    );
  });

  it('ignores the default relative base href, even when served under /app/', () => {
    // plain web bundle self-hosted under /app/ without a sync server
    expect(getBundledSyncServerBaseUrl('./', 'https://example.com')).toBeNull();
  });

  it('ignores a missing base element', () => {
    expect(getBundledSyncServerBaseUrl(null, 'https://example.com')).toBeNull();
    expect(getBundledSyncServerBaseUrl(undefined, 'https://example.com')).toBeNull();
  });

  it('ignores other absolute base hrefs', () => {
    expect(getBundledSyncServerBaseUrl('/', 'https://example.com')).toBeNull();
    expect(getBundledSyncServerBaseUrl('/app', 'https://example.com')).toBeNull();
    expect(getBundledSyncServerBaseUrl('/sp/app/', 'https://example.com')).toBeNull();
  });

  it('never returns a non-http(s) origin', () => {
    // file:// (packaged Electron / Flatpak under /app/) has the opaque origin "null"
    expect(getBundledSyncServerBaseUrl('/app/', 'null')).toBeNull();
    expect(getBundledSyncServerBaseUrl('/app/', 'file://')).toBeNull();
    expect(getBundledSyncServerBaseUrl('/app/', 'app://-')).toBeNull();
    expect(getBundledSyncServerBaseUrl('/app/', 'capacitor://localhost')).toBeNull();
    expect(getBundledSyncServerBaseUrl('/app/', '')).toBeNull();
    expect(getBundledSyncServerBaseUrl('/app/', undefined)).toBeNull();
  });

  it('is not the bundled build in the test runner', () => {
    expect(BUNDLED_SYNC_SERVER_BASE_URL).toBeNull();
  });
});

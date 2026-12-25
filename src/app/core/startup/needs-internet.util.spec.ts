import { isInternetNeeded } from './needs-internet.util';
import { SyncProviderId } from '../../op-log/sync-providers/provider.const';

describe('isInternetNeeded', () => {
  it('is false with sync off and no issue providers', () => {
    expect(isInternetNeeded({ isEnabled: false, syncProvider: null }, 0)).toBe(false);
  });

  // #12307: "Disable SuperSync" and the sync toggle keep the provider.
  it('is false when sync is off but a cloud provider is still selected', () => {
    expect(
      isInternetNeeded({ isEnabled: false, syncProvider: SyncProviderId.SuperSync }, 0),
    ).toBe(false);
    expect(
      isInternetNeeded({ isEnabled: false, syncProvider: SyncProviderId.WebDAV }, 0),
    ).toBe(false);
  });

  it('is true when cloud sync is on', () => {
    expect(
      isInternetNeeded({ isEnabled: true, syncProvider: SyncProviderId.Dropbox }, 0),
    ).toBe(true);
  });

  it('is false for local file sync, which works offline', () => {
    expect(
      isInternetNeeded({ isEnabled: true, syncProvider: SyncProviderId.LocalFile }, 0),
    ).toBe(false);
  });

  it('is true with an enabled issue provider, whatever sync does', () => {
    expect(isInternetNeeded({ isEnabled: false, syncProvider: null }, 1)).toBe(true);
  });
});

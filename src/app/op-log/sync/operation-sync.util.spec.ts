import {
  isFileBasedProvider,
  isFileBasedProviderId,
  isOperationSyncCapable,
} from './operation-sync.util';
import {
  SyncProviderBase,
  OperationSyncCapable,
} from '../sync-providers/provider.interface';
import { SyncProviderId } from '../sync-providers/provider.const';

describe('operation-sync utility', () => {
  describe('isFileBasedProvider', () => {
    it('should return true for WebDAV provider', () => {
      const provider = {
        id: SyncProviderId.WebDAV,
      } as unknown as SyncProviderBase<SyncProviderId>;
      expect(isFileBasedProvider(provider)).toBeTrue();
    });

    it('should return true for Dropbox provider', () => {
      const provider = {
        id: SyncProviderId.Dropbox,
      } as unknown as SyncProviderBase<SyncProviderId>;
      expect(isFileBasedProvider(provider)).toBeTrue();
    });

    it('should return true for LocalFile provider', () => {
      const provider = {
        id: SyncProviderId.LocalFile,
      } as unknown as SyncProviderBase<SyncProviderId>;
      expect(isFileBasedProvider(provider)).toBeTrue();
    });

    it('should return true for Nextcloud provider', () => {
      const provider = {
        id: SyncProviderId.Nextcloud,
      } as unknown as SyncProviderBase<SyncProviderId>;
      expect(isFileBasedProvider(provider)).toBeTrue();
    });

    it('should return false for SuperSync provider', () => {
      const provider = {
        id: SyncProviderId.SuperSync,
      } as unknown as SyncProviderBase<SyncProviderId>;
      expect(isFileBasedProvider(provider)).toBeFalse();
    });

    // Regression guard for #7242 (Nextcloud was silently missing from FILE_BASED_PROVIDER_IDS,
    // causing WrappedProviderService to return null and sync to no-op). When a new
    // SyncProviderId is added, it must be explicitly classified below — the `unionCoversEnum`
    // check will fail otherwise, forcing the author to decide which bucket it belongs to.
    it('should classify every SyncProviderId member as file-based or non-file-based', () => {
      const KNOWN_FILE_BASED: ReadonlySet<SyncProviderId> = new Set([
        SyncProviderId.Dropbox,
        SyncProviderId.WebDAV,
        SyncProviderId.OneDrive,
        SyncProviderId.LocalFile,
        SyncProviderId.Nextcloud,
      ]);
      const KNOWN_NON_FILE_BASED: ReadonlySet<SyncProviderId> = new Set([
        SyncProviderId.SuperSync,
      ]);

      const allIds = Object.values(SyncProviderId) as SyncProviderId[];
      const unclassified = allIds.filter(
        (id) => !KNOWN_FILE_BASED.has(id) && !KNOWN_NON_FILE_BASED.has(id),
      );
      expect(unclassified)
        .withContext(
          'New SyncProviderId members must be added to KNOWN_FILE_BASED or KNOWN_NON_FILE_BASED ' +
            'and wired into FILE_BASED_PROVIDER_IDS (see #7242).',
        )
        .toEqual([]);

      for (const id of allIds) {
        const provider = { id } as unknown as SyncProviderBase<SyncProviderId>;
        expect(isFileBasedProvider(provider))
          .withContext(`isFileBasedProvider mismatch for SyncProviderId.${id}`)
          .toBe(KNOWN_FILE_BASED.has(id));
      }
    });
  });

  describe('isFileBasedProviderId', () => {
    it('agrees with isFileBasedProvider for every SyncProviderId member', () => {
      const allIds = Object.values(SyncProviderId) as SyncProviderId[];
      for (const id of allIds) {
        const provider = { id } as unknown as SyncProviderBase<SyncProviderId>;
        expect(isFileBasedProviderId(id))
          .withContext(`isFileBasedProviderId mismatch for SyncProviderId.${id}`)
          .toBe(isFileBasedProvider(provider));
      }
    });

    it('returns true for WebDAV and false for SuperSync', () => {
      expect(isFileBasedProviderId(SyncProviderId.WebDAV)).toBeTrue();
      expect(isFileBasedProviderId(SyncProviderId.SuperSync)).toBeFalse();
    });
  });

  describe('isOperationSyncCapable', () => {
    it('should return true for provider with supportsOperationSync = true', () => {
      const provider = {
        supportsOperationSync: true,
        providerMode: 'superSyncOps',
        downloadOps: jasmine.createSpy(),
        uploadOps: jasmine.createSpy(),
      } as unknown as SyncProviderBase<SyncProviderId> & OperationSyncCapable;

      expect(isOperationSyncCapable(provider)).toBeTrue();
    });

    it('should return false for provider with supportsOperationSync = false', () => {
      const provider = {
        supportsOperationSync: false,
      } as unknown as SyncProviderBase<SyncProviderId>;

      expect(isOperationSyncCapable(provider)).toBeFalse();
    });

    it('should return false for provider without supportsOperationSync property', () => {
      const provider = {
        someOtherProp: true,
      } as unknown as SyncProviderBase<SyncProviderId>;

      expect(isOperationSyncCapable(provider)).toBeFalse();
    });

    it('should return false for empty provider object', () => {
      const provider = {} as unknown as SyncProviderBase<SyncProviderId>;

      expect(isOperationSyncCapable(provider)).toBeFalse();
    });
  });
});

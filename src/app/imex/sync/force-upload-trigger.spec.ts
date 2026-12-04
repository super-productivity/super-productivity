import { forceUploadConfirmKey } from './force-upload-trigger';

describe('forceUploadConfirmKey', () => {
  it('explains freeing up storage when the account is full', () => {
    expect(forceUploadConfirmKey('StorageQuotaExceeded')).toBe(
      'F.SYNC.C.FREE_UP_STORAGE',
    );
  });

  it('keeps the generic overwrite warning for every other trigger', () => {
    expect(forceUploadConfirmKey('unknown')).toBe('F.SYNC.C.FORCE_UPLOAD');
    expect(forceUploadConfirmKey('JsonParseError')).toBe('F.SYNC.C.FORCE_UPLOAD');
  });
});

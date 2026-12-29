import {
  validateDeleteAllDataResponse,
  validateDevicesResponse,
  validateReplaceTokenResponse,
  validateCaptureClaimResponse,
  validateCaptureGrantsResponse,
  validateCaptureTokenResponse,
  validateCaptureConnectCodeResponse,
} from './response-validators';

describe('response-validators', () => {
  it('validates connection codes and rejects malformed responses', () => {
    expect(
      validateCaptureConnectCodeResponse({ code: 'ABCDE-FGHJK', expiresAt: 123 }).code,
    ).toBe('ABCDE-FGHJK');
    expect(() =>
      validateCaptureConnectCodeResponse({ code: 'secret', expiresAt: 123 }),
    ).toThrow();
    expect(() =>
      validateCaptureConnectCodeResponse({ code: 'ABCDE-FGHJK', expiresAt: '123' }),
    ).toThrow();
  });

  describe('validateDevicesResponse', () => {
    const device = { clientId: 'E_abc123', lastSeenAt: 1700000000000 };

    it('should accept a valid response', () => {
      expect(() => validateDevicesResponse({ devices: [device] })).not.toThrow();
    });

    it('should accept an account with no devices', () => {
      expect(() => validateDevicesResponse({ devices: [] })).not.toThrow();
    });

    it('should throw if a clientId violates the SuperSync charset', () => {
      expect(() =>
        validateDevicesResponse({ devices: [{ ...device, clientId: 'bad id!' }] }),
      ).toThrow();
    });

    it('should throw if a timestamp arrives as a string', () => {
      expect(() =>
        validateDevicesResponse({
          devices: [{ ...device, lastSeenAt: '1700000000000' }],
        }),
      ).toThrow();
    });
  });

  describe('validateReplaceTokenResponse', () => {
    const response = { token: 'fresh-token' };

    it('should accept a valid response', () => {
      expect(() => validateReplaceTokenResponse(response)).not.toThrow();
    });

    it('should tolerate fields the client does not consume (e.g. user)', () => {
      expect(() =>
        validateReplaceTokenResponse({ ...response, user: { id: 1, email: 'a@b.c' } }),
      ).not.toThrow();
    });

    it('should throw if the token is missing', () => {
      expect(() => validateReplaceTokenResponse({ user: { id: 1 } })).toThrow();
    });

    it('should throw if the token is empty', () => {
      expect(() => validateReplaceTokenResponse({ ...response, token: '' })).toThrow();
    });

    it('should throw if not an object', () => {
      expect(() => validateReplaceTokenResponse('fresh-token')).toThrow();
    });
  });

  describe('validateDeleteAllDataResponse', () => {
    it('should accept valid response', () => {
      const response = { success: true };
      expect(() => validateDeleteAllDataResponse(response)).not.toThrow();
    });

    it('should accept response with success false', () => {
      const response = { success: false };
      expect(() => validateDeleteAllDataResponse(response)).not.toThrow();
    });

    it('should throw if not an object', () => {
      expect(() => validateDeleteAllDataResponse('success')).toThrow();
    });

    it('should throw if success is not a boolean', () => {
      expect(() => validateDeleteAllDataResponse({ success: 1 })).toThrow();
    });
  });

  describe('capture responses', () => {
    const grant = {
      id: 'g1',
      kind: 'token',
      clientName: 'Claude',
      createdAt: 1,
      lastUsedAt: null,
      expiresAt: 2,
      pendingCount: 0,
    };

    it('accepts claims with items and keyless statuses, unknown ones too', () => {
      const item = { itemId: 'i', taskId: 't', ciphertext: 'c', createdAt: 1 };
      expect(validateCaptureClaimResponse({ status: 'ok', items: [item] }).items).toEqual(
        [item],
      );
      expect(validateCaptureClaimResponse({ status: 'no_key' }).status).toBe('no_key');
      expect(validateCaptureClaimResponse({ status: 'later' }).status).toBe('later');
    });

    it('rejects a claim item without ciphertext', () => {
      expect(() =>
        validateCaptureClaimResponse({
          status: 'ok',
          items: [{ itemId: 'i', taskId: 't', createdAt: 1 }],
        }),
      ).toThrow();
    });

    it('validates grants and new tokens', () => {
      expect(validateCaptureGrantsResponse({ grants: [grant] }).grants).toEqual([grant]);
      expect(validateCaptureTokenResponse({ token: 'sp_cap_x', grant }).token).toBe(
        'sp_cap_x',
      );
      expect(() => validateCaptureTokenResponse({ token: '', grant })).toThrow();
    });
  });
});

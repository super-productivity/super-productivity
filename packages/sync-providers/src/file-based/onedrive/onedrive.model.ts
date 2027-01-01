export interface OneDrivePrivateCfg {
  encryptKey?: string;
  /**
   * Durable per-provider record that the user enabled encryption, kept
   * separately from the key so a silently dropped `encryptKey` stays
   * detectable (GHSA-9544-hjjr-fg8h). Absent on pre-fix configs — read as
   * `isEncryptionEnabled ?? !!encryptKey`.
   */
  isEncryptionEnabled?: boolean;
  useCustomApp?: boolean;
  clientId: string;
  tenantId: string;
  syncFolderPath?: string;
  accessToken?: string;
  refreshToken?: string;
  tokenExpiresAt?: number;
  /**
   * Whose sign-in the tokens belong to, so a new sign-in to the same account is
   * not taken for another sync target (#12731). Must always be written together
   * with them. It is the ID of the app folder, because the scope doesn't cover the
   * user's profile. Absent when unknown, and then asked for at a token refresh.
   */
  accountId?: string;
}

export interface OneDriveTokenResponse {
  access_token: string;
  refresh_token?: string;
  expires_in: number;
}

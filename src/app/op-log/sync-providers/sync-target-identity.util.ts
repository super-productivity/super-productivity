/**
 * Fields that never say WHICH remote is addressed: how content is encrypted, and
 * the WebDAV/Nextcloud password. The password only signs in to the remote that
 * URL, user and folder already name, and those still count. Treating a new one as
 * a move cost users one side of their unsynced changes (#12692).
 *
 * Every other field counts as identity-affecting, so an unrecognised or newly
 * added one errs toward invalidating rather than silently reusing one target's
 * cursor against another. Only add a field here once it provably cannot change
 * which remote is addressed. OAuth tokens can, see `SIGN_IN_CFG_FIELDS`.
 */
const NON_IDENTITY_CFG_FIELDS: ReadonlySet<string> = new Set([
  'encryptKey',
  'isEncryptionEnabled',
  'password',
]);

/**
 * Dropbox and OneDrive: every sign-in replaces these, also one to the same
 * account, which used to cost users one side of their unsynced changes (#12731).
 * They count only while either config lacks the `accountId` that says whose
 * sign-in it is, because then they are the only trace of an account switch.
 */
const SIGN_IN_CFG_FIELDS: ReadonlySet<string> = new Set([
  'accessToken',
  'refreshToken',
  'expiresAt',
  'tokenExpiresAt',
]);
const ACCOUNT_ID_CFG_FIELD = 'accountId';

/**
 * `PROVIDER_FIELD_DEFAULTS` (sync-config.service) is re-merged on every save, so
 * a config predating a default gets that key seeded on its next save — which
 * without this would read as a target move. Attested: `loginName: ''` was added
 * to Nextcloud's defaults after configs existed. Cannot mask a real move —
 * clearing a folder still compares `'/foo'` → absent.
 *
 * Deliberately incomplete: OneDrive's defaults are the only non-`''` ones
 * (`tenantId: 'common'`, `syncFolderPath: 'Super Productivity'`, …), so such a
 * config still reports a spurious move on its first save — one-time and
 * self-correcting. Covering it would drag the imex/sync defaults table into
 * op-log for less than it costs.
 */
const isUnset = (value: unknown): boolean => value === undefined || value === '';

/**
 * Sorted because key order need not survive a persist/load round-trip; flat
 * because every provider privateCfg is `string | boolean | number` throughout.
 */
const toTargetIdentity = (
  cfg: Record<string, unknown>,
  isAccountKnown: boolean,
): string =>
  Object.entries(cfg)
    .filter(
      ([k, v]) =>
        !NON_IDENTITY_CFG_FIELDS.has(k) &&
        !(isAccountKnown ? SIGN_IN_CFG_FIELDS.has(k) : k === ACCOUNT_ID_CFG_FIELD) &&
        !isUnset(v),
    )
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([k, v]) => `${k}=${JSON.stringify(v)}`)
    .join('&');

/**
 * Whether two configs address a DIFFERENT remote (account switch behind the same
 * provider id, folder/URL change) rather than a content-only or password edit or a
 * new sign-in to the same account. Keeps per-target state alive across routine saves — see
 * `FileBasedSyncAdapterService.invalidateAllTargets` for why firing on a
 * content-only save loses data. No previous config (first-time setup) counts as
 * a change; there is no state to keep.
 *
 * Do NOT add a `prevCfg === nextCfg` fast path. It cannot speed up any real
 * input, and the one case it changes the answer it gets wrong:
 * `SyncCredentialStore.load()` returns the live cached object, so a caller that
 * mutates it in place and passes it back would be told "no change" — a silent
 * false negative. Callers must pass a new object (all do today).
 */
export const isSyncTargetChanged = (prevCfg: unknown, nextCfg: object): boolean => {
  if (!prevCfg) {
    return true;
  }
  const prev = prevCfg as Record<string, unknown>;
  const next = nextCfg as Record<string, unknown>;
  const isAccountKnown =
    !isUnset(prev[ACCOUNT_ID_CFG_FIELD]) && !isUnset(next[ACCOUNT_ID_CFG_FIELD]);
  return (
    toTargetIdentity(prev, isAccountKnown) !== toTargetIdentity(next, isAccountKnown)
  );
};

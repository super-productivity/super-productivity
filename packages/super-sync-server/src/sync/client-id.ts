import {
  SUPER_SYNC_CLIENT_ID_REGEX,
  SUPER_SYNC_MAX_CLIENT_ID_LENGTH,
} from '@sp/shared-schema';

/** The length first: a huge one must not reach the regex. */
export const isValidClientId = (cid: unknown): cid is string =>
  typeof cid === 'string' &&
  cid.length <= SUPER_SYNC_MAX_CLIENT_ID_LENGTH &&
  SUPER_SYNC_CLIENT_ID_REGEX.test(cid);

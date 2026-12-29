import { execFileSync } from 'node:child_process';
import path from 'node:path';
import type { SuperSyncConfig } from '../../pages/supersync.page';

const SCRIPT = path.resolve(__dirname, '../../../tools/field-sync/server.sh');
export const sql = (statement: string): string =>
  execFileSync(SCRIPT, ['sql', statement], { encoding: 'utf8' }).trim();

export const userOf = ({ accessToken }: SuperSyncConfig): number =>
  JSON.parse(Buffer.from(accessToken.split('.')[1], 'base64url').toString()).userId;

/** As if every device but these versions had not been there for 50 days. */
export const letOldDevicesFade = (user: number): string =>
  sql(
    `UPDATE sync_devices SET last_seen_at = last_seen_at - 50::bigint * 86400000
     WHERE user_id = ${user} AND app_version IS DISTINCT FROM '20.9.0'`,
  );
export const movedAt = (user: number): string =>
  sql(`SELECT moved_seq FROM user_sync_state WHERE user_id = ${user}`);

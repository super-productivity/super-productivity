import {
  deleteAbandonedUnverifiedUsers,
  deleteExpiredPendingPasskeyRegistrations,
  deviceService,
} from './sync.service';
import { Logger } from '../logger';
import { deleteExpiredConnectRequests } from '../connect/connect-request.store';
import { MS_PER_DAY, RETENTION_MS } from './sync.types';
import {
  deleteDeadCaptureGrants,
  deleteExpiredCaptures,
  pruneCaptureRateLimits,
  pruneRetryWindow,
} from '../capture';

let cleanupTimer: NodeJS.Timeout | null = null;
let initialCleanupTimer: NodeJS.Timeout | null = null;

const INITIAL_CLEANUP_DELAY_MS = 10_000;
// Grace window before an abandoned (never-verified, nothing in flight) account is
// deleted — reuses the unified retention period rather than adding a second knob.
const UNVERIFIED_USER_GRACE_MS = RETENTION_MS;

/**
 * Runs all cleanup tasks in a single daily job.
 * Uses the unified retentionMs for all time-based cleanup.
 */
const runDailyCleanup = async (): Promise<void> => {
  const cutoffTime = Date.now() - RETENTION_MS;

  // 2. Delete stale devices (not seen within retention period)
  try {
    const deleted = await deviceService.deleteStaleDevices(cutoffTime);
    if (deleted > 0) {
      Logger.info(`Cleanup [stale-devices]: removed ${deleted} entries`);
    }
  } catch (error) {
    Logger.error(`Cleanup [stale-devices] failed: ${error}`);
  }

  // 5. Delete expired pending passkey registrations (expiry is otherwise only
  // checked at read time, so abandoned rows would be retained forever)
  try {
    const deleted = await deleteExpiredPendingPasskeyRegistrations(Date.now());
    if (deleted > 0) {
      Logger.info(`Cleanup [pending-passkeys]: removed ${deleted} entries`);
    }
  } catch (error) {
    Logger.error(`Cleanup [pending-passkeys] failed: ${error}`);
  }

  // 6. Delete abandoned unverified users (never verified, no registration still
  // in flight, older than the grace window; verified users can never match)
  try {
    const deleted = await deleteAbandonedUnverifiedUsers(
      Date.now() - UNVERIFIED_USER_GRACE_MS,
    );
    if (deleted > 0) {
      Logger.info(`Cleanup [unverified-users]: removed ${deleted} entries`);
    }
  } catch (error) {
    Logger.error(`Cleanup [unverified-users] failed: ${error}`);
  }

  // 7. Agent task capture: items no device claimed within retention, grants
  // that can never authenticate again, stale retry-window entries and expired
  // rate-limit counters (which hold IP addresses). The
  // tables are empty unless CAPTURE_CONNECTOR_ENABLED, so this is a no-op then.
  try {
    const items = await deleteExpiredCaptures(cutoffTime);
    const grants = await deleteDeadCaptureGrants(Date.now());
    pruneRetryWindow();
    pruneCaptureRateLimits();
    if (items > 0 || grants > 0) {
      Logger.info(`Cleanup [capture]: removed ${items} items, ${grants} grants`);
    }
  } catch (error) {
    Logger.error(`Cleanup [capture] failed: ${error}`);
  }

  // 8. Browser sign-in requests: also pruned on every create, this catches
  // servers where nobody signs in for a while.
  try {
    const requests = await deleteExpiredConnectRequests();
    if (requests > 0) {
      Logger.info(`Cleanup [connect]: removed ${requests} requests`);
    }
  } catch (error) {
    Logger.error(`Cleanup [connect] failed: ${error}`);
  }
};

// Own parser: parsePositiveIntegerEnv rejects 0, a valid hour.
const getCleanupHourUtc = (): number | null => {
  const rawValue = process.env.OLD_OPS_CLEANUP_HOUR_UTC;
  if (rawValue === undefined || rawValue === '') return null;

  const hour = Number(rawValue);
  if (!/^\d{1,2}$/.test(rawValue) || hour > 23) {
    Logger.warn(
      `Invalid OLD_OPS_CLEANUP_HOUR_UTC="${rawValue}" (expected 0-23). ` +
        `Falling back to running ${INITIAL_CLEANUP_DELAY_MS / 1000}s after start.`,
    );
    return null;
  }
  return hour;
};

const msUntilNextUtcHour = (hourUtc: number, now: number): number => {
  const next = new Date(now);
  next.setUTCHours(hourUtc, 0, 0, 0);
  if (next.getTime() <= now) next.setUTCDate(next.getUTCDate() + 1);
  return next.getTime() - now;
};

export const startCleanupJobs = (): void => {
  Logger.info('Starting daily cleanup job...');

  const hourUtc = getCleanupHourUtc();
  // Brief warmup before the first pass; the per-batch/per-run throttles in
  // deleteOldSyncedOpsForAllUsers keep the work bounded so this delay only
  // needs to cover startup tasks, not the cleanup itself.
  const firstRunDelayMs =
    hourUtc === null ? INITIAL_CLEANUP_DELAY_MS : msUntilNextUtcHour(hourUtc, Date.now());
  initialCleanupTimer = setTimeout(() => {
    initialCleanupTimer = null;
    void runDailyCleanup();

    // Schedule recurring daily cleanup from the first run, so it keeps that time of day
    cleanupTimer = setInterval(() => {
      void runDailyCleanup();
    }, MS_PER_DAY);
    cleanupTimer.unref();
  }, firstRunDelayMs);
  initialCleanupTimer.unref();

  Logger.info(
    hourUtc === null
      ? 'Daily cleanup job scheduled'
      : `Daily cleanup job scheduled for ${hourUtc}:00 UTC`,
  );
};

export const stopCleanupJobs = (): void => {
  if (initialCleanupTimer) {
    clearTimeout(initialCleanupTimer);
    initialCleanupTimer = null;
  }
  if (cleanupTimer) {
    clearInterval(cleanupTimer);
    cleanupTimer = null;
  }
  Logger.info('Cleanup jobs stopped');
};

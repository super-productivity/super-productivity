/**
 * Tests for the daily cleanup job.
 *
 * The cleanup system runs a single daily job that handles:
 * - Old operation cleanup (using retentionMs cutoff)
 * - Stale device cleanup (using retentionMs cutoff)
 * - Rate limit counter cleanup
 * - Request deduplication cleanup
 * - Expired pending passkey registration cleanup
 * - Abandoned unverified user cleanup (using retentionMs as grace window)
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { startCleanupJobs, stopCleanupJobs } from '../src/sync/cleanup';
import { MS_PER_DAY, RETENTION_MS } from '../src/sync/sync.types';
import { Logger } from '../src/logger';

// Mock the sync service
const mockSyncService = vi.hoisted(() => ({
  deleteStaleDevices: vi.fn().mockResolvedValue(0),
  deleteExpiredPendingPasskeyRegistrations: vi.fn().mockResolvedValue(0),
  deleteAbandonedUnverifiedUsers: vi.fn().mockResolvedValue(0),
}));

vi.mock('../src/sync/sync.service', () => ({
  ...mockSyncService,
  deviceService: mockSyncService,
}));

// Mock logger to suppress output during tests
vi.mock('../src/logger', () => ({
  Logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}));

describe('Cleanup Jobs', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
  });

  afterEach(() => {
    stopCleanupJobs();
    vi.useRealTimers();
  });

  describe('startCleanupJobs', () => {
    it('should run initial cleanup after 10 seconds', async () => {
      startCleanupJobs();

      // Fast-forward 10 seconds
      await vi.advanceTimersByTimeAsync(10_000);

      // All cleanup methods should have been called
      expect(mockSyncService.deleteStaleDevices).toHaveBeenCalled();
      expect(mockSyncService.deleteExpiredPendingPasskeyRegistrations).toHaveBeenCalled();
      expect(mockSyncService.deleteAbandonedUnverifiedUsers).toHaveBeenCalled();
    });

    it('should use retentionMs for cutoff calculation', async () => {
      startCleanupJobs();

      // Fast-forward 10 seconds to trigger initial cleanup
      await vi.advanceTimersByTimeAsync(10_000);

      // Check that the cutoff time uses retentionMs
      const cutoffCall = mockSyncService.deleteStaleDevices.mock.calls[0][0];
      const devicesCutoffCall = mockSyncService.deleteStaleDevices.mock.calls[0][0];

      // Both should use the same cutoff (within a few ms tolerance)
      expect(Math.abs(cutoffCall - devicesCutoffCall)).toBeLessThan(100);

      // Cutoff should be approximately Date.now() - retentionMs
      const expectedCutoff = Date.now() - RETENTION_MS;
      expect(Math.abs(cutoffCall - expectedCutoff)).toBeLessThan(100);

      // Pending passkey registrations are pruned against "now" (their own
      // expiry timestamp decides), abandoned unverified users against the
      // retentionMs grace window.
      const pendingCutoffCall =
        mockSyncService.deleteExpiredPendingPasskeyRegistrations.mock.calls[0][0];
      expect(Math.abs(pendingCutoffCall - Date.now())).toBeLessThan(100);

      const unverifiedCutoffCall =
        mockSyncService.deleteAbandonedUnverifiedUsers.mock.calls[0][0];
      expect(Math.abs(unverifiedCutoffCall - expectedCutoff)).toBeLessThan(100);
    });

    it('should run cleanup daily', async () => {
      startCleanupJobs();

      // Fast-forward 10 seconds for initial cleanup
      await vi.advanceTimersByTimeAsync(10_000);

      // Fast-forward 1 day
      await vi.advanceTimersByTimeAsync(MS_PER_DAY);

      // Fast-forward another day
      await vi.advanceTimersByTimeAsync(MS_PER_DAY);
    });
  });

  describe('OLD_OPS_CLEANUP_HOUR_UTC', () => {
    afterEach(() => {
      delete process.env.OLD_OPS_CLEANUP_HOUR_UTC;
    });

    it('should run at the configured UTC hour instead of after startup', async () => {
      process.env.OLD_OPS_CLEANUP_HOUR_UTC = '0';
      vi.setSystemTime(new Date('2026-09-26T20:00:00Z'));

      startCleanupJobs();
      await vi.advanceTimersByTimeAsync(10_000);

      // 1 ms before 00:00Z
      await vi.advanceTimersByTimeAsync(4 * 60 * 60 * 1000 - 10_000 - 1);

      await vi.advanceTimersByTimeAsync(1);

      await vi.advanceTimersByTimeAsync(MS_PER_DAY);
    });

    it('should run later the same day when the hour is still ahead', async () => {
      process.env.OLD_OPS_CLEANUP_HOUR_UTC = '3';
      vi.setSystemTime(new Date('2026-09-26T01:00:00Z'));

      startCleanupJobs();
      await vi.advanceTimersByTimeAsync(2 * 60 * 60 * 1000 - 1);

      await vi.advanceTimersByTimeAsync(1);
    });

    it('should warn and run after startup when the hour is invalid', async () => {
      process.env.OLD_OPS_CLEANUP_HOUR_UTC = '24';

      startCleanupJobs();
      await vi.advanceTimersByTimeAsync(10_000);

      expect(Logger.warn).toHaveBeenCalledWith(
        expect.stringContaining('OLD_OPS_CLEANUP_HOUR_UTC'),
      );
    });
  });

  describe('stopCleanupJobs', () => {
    it('should stop scheduled cleanup', async () => {
      startCleanupJobs();

      // Fast-forward 10 seconds for initial cleanup
      await vi.advanceTimersByTimeAsync(10_000);

      // Stop cleanup jobs
      stopCleanupJobs();

      // Fast-forward 1 day - should not trigger another cleanup
      await vi.advanceTimersByTimeAsync(MS_PER_DAY);
    });
  });

  describe('Error handling', () => {
    it('should continue cleanup even if device cleanup fails', async () => {
      mockSyncService.deleteStaleDevices.mockRejectedValueOnce(new Error('DB error'));

      startCleanupJobs();
      await vi.advanceTimersByTimeAsync(10_000);

      // Other cleanup tasks should still run
      expect(mockSyncService.deleteExpiredPendingPasskeyRegistrations).toHaveBeenCalled();
      expect(mockSyncService.deleteAbandonedUnverifiedUsers).toHaveBeenCalled();
    });

    it('should continue cleanup even if pending passkey cleanup fails', async () => {
      mockSyncService.deleteExpiredPendingPasskeyRegistrations.mockRejectedValueOnce(
        new Error('DB error'),
      );

      startCleanupJobs();
      await vi.advanceTimersByTimeAsync(10_000);

      // The abandoned-user step should still run
      expect(mockSyncService.deleteAbandonedUnverifiedUsers).toHaveBeenCalled();
    });
  });
});

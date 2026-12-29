import { BehaviorSubject } from 'rxjs';
import { getSuperSyncSeq, WidgetPushQueue } from './widget-data.service';
import { SyncProviderManager } from '../../op-log/sync-providers/provider-manager.service';
import { SyncProviderId } from '../../op-log/sync-providers/provider.const';

describe('WidgetPushQueue', () => {
  it('runs native snapshot writes sequentially', async () => {
    const queue = new WidgetPushQueue();
    const order: string[] = [];
    let releaseFirst!: (value: boolean) => void;
    const firstGate = new Promise<boolean>((resolve) => {
      releaseFirst = resolve;
    });

    const first = queue.enqueue(async () => {
      order.push('first-start');
      return firstGate;
    });
    const second = queue.enqueue(async () => {
      order.push('second-start');
      return true;
    });
    await Promise.resolve();

    expect(order).toEqual(['first-start']);
    releaseFirst(true);
    await Promise.all([first, second]);
    expect(order).toEqual(['first-start', 'second-start']);
  });

  it('continues after a failed write', async () => {
    const queue = new WidgetPushQueue();
    const second = jasmine.createSpy('second').and.resolveTo(true);

    await expectAsync(
      queue.enqueue(async () => {
        throw new Error('failed');
      }),
    ).toBeRejectedWithError('failed');
    await expectAsync(queue.enqueue(second)).toBeResolvedTo(true);

    expect(second).toHaveBeenCalledTimes(1);
  });
});

describe('getSuperSyncSeq', () => {
  const managerFor = (
    activeId: SyncProviderId | null,
    getLastServerSeq: () => Promise<number>,
    isFromOtherTarget = false,
  ): SyncProviderManager =>
    ({
      activeProviderId$: new BehaviorSubject(activeId),
      getProviderById: async (id: SyncProviderId) => ({ id, getLastServerSeq }),
      isLocalDataFromOtherTarget: async () => isFromOtherTarget,
    }) as unknown as SyncProviderManager;

  it('returns how far this device has applied SuperSync changes', async () => {
    const manager = managerFor(SyncProviderId.SuperSync, async () => 42);
    expect(await getSuperSyncSeq(manager)).toBe(42);
  });

  it('returns null without SuperSync, whose numbers mean nothing elsewhere', async () => {
    expect(await getSuperSyncSeq(managerFor(null, async () => 42))).toBeNull();
    expect(
      await getSuperSyncSeq(managerFor(SyncProviderId.WebDAV, async () => 42)),
    ).toBeNull();
  });

  it('returns null while the tasks here are still those of another account', async () => {
    const manager = managerFor(SyncProviderId.SuperSync, async () => 42, true);
    expect(await getSuperSyncSeq(manager)).toBeNull();
  });

  it('returns null when the read fails, so the snapshot is still pushed', async () => {
    const manager = managerFor(SyncProviderId.SuperSync, async () => {
      throw new Error('no storage');
    });
    expect(await getSuperSyncSeq(manager)).toBeNull();
  });
});

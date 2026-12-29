import { TestBed } from '@angular/core/testing';
import { TranslateService } from '@ngx-translate/core';
import { SyncLocalStateService } from './sync-local-state.service';
import { StateSnapshotService } from '../backup/state-snapshot.service';
import { FieldSyncEngineService } from '../../field-sync/field-sync-engine.service';
import { T } from '../../t.const';

describe('SyncLocalStateService', () => {
  const EMPTY = { ids: [], entities: {} };
  const tasks = (...ids: string[]): object => ({
    ids,
    entities: Object.fromEntries(ids.map((id) => [id, { id, title: id }])),
  });
  let service: SyncLocalStateService;
  let engine: {
    hasSynced: boolean;
    unreadableCount: number;
    exampleTaskIds: ReadonlySet<string>;
  };
  let state: Record<string, unknown>;
  let getStateSnapshotAsync: jasmine.Spy;
  let instant: jasmine.Spy;

  beforeEach(() => {
    engine = { hasSynced: false, unreadableCount: 0, exampleTaskIds: new Set() };
    state = {
      task: EMPTY,
      project: EMPTY,
      tag: EMPTY,
      note: EMPTY,
      archiveYoung: { task: EMPTY },
      archiveOld: { task: EMPTY },
    };
    getStateSnapshotAsync = jasmine
      .createSpy('getStateSnapshotAsync')
      .and.callFake(async () => state);
    instant = jasmine.createSpy('instant').and.callFake((key: string) => key);
    TestBed.configureTestingModule({
      providers: [
        { provide: FieldSyncEngineService, useValue: engine },
        { provide: StateSnapshotService, useValue: { getStateSnapshotAsync } },
        { provide: TranslateService, useValue: { instant } },
      ],
    });
    service = TestBed.inject(SyncLocalStateService);
  });

  describe('hasNothingWorthUploading (#9256)', () => {
    it('is true for a never-synced client with an empty store', async () => {
      expect(await service.hasNothingWorthUploading()).toBeTrue();
    });

    it('is true when the only tasks are onboarding example tasks', async () => {
      state['task'] = tasks('example');
      engine.exampleTaskIds = new Set(['example']);
      expect(await service.hasNothingWorthUploading()).toBeTrue();
    });

    it('is false as soon as one real task exists alongside the example tasks', async () => {
      state['task'] = tasks('example', 'real');
      engine.exampleTaskIds = new Set(['example']);
      expect(await service.hasNothingWorthUploading()).toBeFalse();
    });

    it('is false for a client that has synced before, even with an empty store', async () => {
      engine.hasSynced = true;
      expect(await service.hasNothingWorthUploading()).toBeFalse();
    });

    (['archiveYoung', 'archiveOld'] as const).forEach((key) =>
      it(`is false for a device whose work is only in ${key}`, async () => {
        state[key] = { task: tasks('done') };
        expect(await service.hasNothingWorthUploading()).toBeFalse();
      }),
    );

    it('fails closed when the snapshot cannot be read at all', async () => {
      getStateSnapshotAsync.and.rejectWith(new Error('idb down'));
      await expectAsync(service.hasNothingWorthUploading()).toBeRejected();
    });
  });

  describe('confirmOverwriteOfUndecryptableRemoteOps (#9256)', () => {
    it('passes without a prompt when nothing is unreadable', () => {
      expect(service.confirmOverwriteOfUndecryptableRemoteOps()).toBeTrue();
      expect(window.confirm).not.toHaveBeenCalled();
    });

    it('asks, naming the count, and returns the answer', () => {
      engine.unreadableCount = 3;
      (window.confirm as jasmine.Spy).and.returnValue(false);
      expect(service.confirmOverwriteOfUndecryptableRemoteOps()).toBeFalse();
      expect(instant).toHaveBeenCalledWith(T.F.SYNC.D_UNDECRYPTABLE_REMOTE.MESSAGE, {
        count: 3,
      });
    });
  });
});

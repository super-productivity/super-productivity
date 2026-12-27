import { Injector } from '@angular/core';
import { Action, Store } from '@ngrx/store';
import { ClientIdService } from '../core/util/client-id.service';
import { StateSnapshotService } from '../op-log/backup/state-snapshot.service';
import { BackupService } from '../op-log/backup/backup.service';
import { AppDataComplete } from '../op-log/model/model-config';
import { ArchiveOperationHandler } from '../op-log/apply/archive-operation-handler.service';
import type { AppStateSnapshot } from '../op-log/core/types/backup.types';
import { PersistentAction } from '../op-log/core/persistent-action.interface';
import { AppStateActions } from '../root-store/app-state/app-state.actions';
import { loadAllData } from '../root-store/meta/load-all-data.action';
import { differences } from './core/jumps';
import type { DiaryEntry } from './field-sync.db';

const SWITCH = 'FIELD_SYNC_DIARY';

/** What one device did since its diary began, and what it shows now. */
export interface Diary {
  device: string;
  entries: DiaryEntry[];
  state: AppStateSnapshot;
}

/**
 * What a device did, with the time, on this device only. Put together in the order of time
 * and done again on one device without sync, the diaries of all devices show what should
 * have come out (`tools/field-sync/diary.mjs`).
 */
export class FieldSyncDiary {
  constructor(
    private readonly _injector: Injector,
    private readonly _host: {
      flush(): Promise<void>;
      readDiary(): Promise<DiaryEntry[]>;
      note(action: Action): void;
    },
  ) {}

  get isOn(): boolean {
    return localStorage.getItem(SWITCH) === 'on';
  }

  /** From here on. What is there now is written down as the start. */
  async start(): Promise<void> {
    await this._host.flush();
    const appDataComplete = await this._snapshot();
    localStorage.setItem(SWITCH, 'on');
    this._host.note(
      loadAllData({ appDataComplete: appDataComplete as unknown as AppDataComplete }),
    );
    await this._host.flush();
  }

  stop(): void {
    localStorage.removeItem(SWITCH);
  }

  async read(): Promise<Diary> {
    return {
      device: await this._injector.get(ClientIdService).getOrGenerateClientId(),
      entries: await this._host.readDiary(),
      state: await this._snapshot(),
    };
  }

  /** As a file. In the console of a phone: `copy(JSON.stringify(await fieldSync.diary.read()))`. */
  async save(): Promise<void> {
    const diary = await this.read();
    const link = document.createElement('a');
    link.href = URL.createObjectURL(
      new Blob([JSON.stringify(diary)], { type: 'application/json' }),
    );
    link.download = `diary-${diary.device}.json`;
    link.click();
    URL.revokeObjectURL(link.href);
  }

  /**
   * Does everything again, on a device that is not used otherwise and does not sync, and
   * says for every diary what its device shows differently.
   */
  async replay(diaries: Diary[]): Promise<Record<string, string[]>> {
    const store = this._injector.get(Store);
    const archive = this._injector.get(ArchiveOperationHandler);
    const all = diaries.flatMap(({ entries }) => entries).sort((a, b) => a.at - b.at);
    const isStart = ({ action }: DiaryEntry): boolean =>
      (action as Action).type === loadAllData.type;
    const first = all.findIndex(isStart);
    if (first < 0) throw new Error('None of the diaries says what it started with');
    const { appDataComplete } = all[first].action as ReturnType<typeof loadAllData>;
    await this._injector
      .get(BackupService)
      .importCompleteBackup(appDataComplete as AppDataComplete, true, true, true);
    let today = '';
    for (const { at, day, action } of all.slice(first + 1)) {
      // Where the others started from is what the first one had done.
      if ((action as Action).type === loadAllData.type) continue;
      if (day > today) {
        today = day;
        store.dispatch(
          AppStateActions.setTodayString({ todayStr: day, startOfNextDayDiffMs: 0 }),
        );
      }
      // As something that was done elsewhere, so that no effect does more than was done.
      const { meta } = action as PersistentAction;
      const again = { ...action, meta: { ...meta, isRemote: true } } as PersistentAction;
      // Some reducers look at the clock, for "done at" for example.
      const { now } = Date;
      Date.now = () => at;
      try {
        store.dispatch(again);
      } finally {
        Date.now = now;
      }
      await archive.handleOperation(again);
    }
    const expected = await this._snapshot();
    return Object.fromEntries(
      diaries.map(({ device, state }) => [device, differences(state, expected)]),
    );
  }

  private _snapshot(): Promise<AppStateSnapshot> {
    return this._injector.get(StateSnapshotService).getStateSnapshotAsync();
  }
}

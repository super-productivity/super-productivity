import { inject, Injectable, Injector } from '@angular/core';
import { Action, Store } from '@ngrx/store';
import { first } from 'rxjs/operators';
import { TaskLog } from '../../../core/log';
import { TaskSharedActions } from '../../../root-store/meta/task-shared.actions';
import { TaskService } from '../task.service';
import { selectProjectFeatureState } from '../../project/store/project.selectors';
import { SnackService } from '../../../core/snack/snack.service';
import { T } from '../../../t.const';
import { truncate } from '../../../util/truncate';
import { RecentlyDeletedStoreService } from './recently-deleted-store.service';
import {
  getRecentlyDeletedChanges,
  getRestoreTaskPayload,
  isRecentlyDeletedEntryExpired,
  RecentlyDeletedEntry,
} from './recently-deleted.util';

/**
 * Device-local trash for deleted tasks ("Recently deleted").
 *
 * Fed by the delete ops this client sees — local ones via
 * `RecentlyDeletedEffects`, remote ones via `OperationApplierService` (as its
 * `REMOTE_APPLY_LISTENER`) — and
 * restored through the existing `restoreTask` action, so nothing new goes on
 * the sync wire. Best effort: a failure here is logged, never thrown, because
 * the remote path runs inside sync.
 * See docs/plans/2026-10-18-recently-deleted-tasks.md.
 */
@Injectable({
  providedIn: 'root',
})
export class RecentlyDeletedService {
  private readonly _store = inject(RecentlyDeletedStoreService);
  private readonly _ngrxStore = inject(Store);
  private readonly _injector = inject(Injector);
  private readonly _projectState = this._ngrxStore.selectSignal(
    selectProjectFeatureState,
  );
  // Serializes writes so a delete and its restore are applied in order.
  private _queue: Promise<void> = Promise.resolve();
  // Expired entries are also dropped on the first write of a session, so they
  // go even if the trash is never opened.
  private _isPurgedThisSession = false;

  recordAction(
    action: Action,
    deletedAt: number,
    now: number = Date.now(),
  ): Promise<void> {
    return this._enqueue(() => this._write([{ action, deletedAt }], now));
  }

  /** Non-expired entries, newest first. Drops expired ones as a side effect. */
  async getEntries(now: number = Date.now()): Promise<RecentlyDeletedEntry[]> {
    let entries: RecentlyDeletedEntry[] = [];
    await this._enqueue(async () => {
      const all = await this._store.getAll();
      await this._store.applyChanges(
        [],
        all.filter((entry) => isRecentlyDeletedEntryExpired(entry, now)).map((e) => e.id),
      );
      this._isPurgedThisSession = true;
      entries = all
        .filter((entry) => !isRecentlyDeletedEntryExpired(entry, now))
        .sort((a, b) => b.deletedAt - a.deletedAt);
    });
    return entries;
  }

  /**
   * Restores through the existing `restoreTask` action and confirms with an
   * Undo that deletes it again (back into the trash), so restoring the wrong
   * one of two same-titled tasks is as easy to take back as a delete.
   */
  async restore(entry: RecentlyDeletedEntry): Promise<void> {
    const projects = this._projectState().entities;
    this._ngrxStore.dispatch(
      TaskSharedActions.restoreTask(
        getRestoreTaskPayload(entry, (id) => isActiveProject(projects[id], id)),
      ),
    );
    await this._enqueue(() => this._store.applyChanges([], [entry.id]));
    this._injector.get(SnackService).open({
      type: 'SUCCESS',
      msg: T.F.TASK.D_RECENTLY_DELETED.RESTORED,
      translateParams: { title: truncate(entry.task.title) },
      actionStr: T.G.UNDO,
      actionFn: () => this._deleteAgain(entry.id),
    });
  }

  async empty(now: number = Date.now()): Promise<void> {
    await this._enqueue(() => this._store.clear(now));
  }

  private _deleteAgain(id: string): void {
    // Resolved on use: this service is also reached from the op-log apply path.
    const taskService = this._injector.get(TaskService);
    taskService
      .getByIdWithSubTaskData$(id)
      .pipe(first())
      .subscribe((task) => {
        if (task) taskService.remove(task);
      });
  }

  private async _write(
    recorded: readonly { action: Action; deletedAt: number }[],
    now: number,
  ): Promise<void> {
    const changes = getRecentlyDeletedChanges(recorded, now);
    const { deleteIds } = changes;
    // A USE_REMOTE replay re-applies old deletes: keep emptied ones out.
    const emptiedAt = this._store.getEmptiedAt();
    const puts = changes.puts.filter((entry) => entry.deletedAt > emptiedAt);
    const isPurging =
      !this._isPurgedThisSession && (puts.length > 0 || deleteIds.length > 0);
    if (isPurging) {
      const all = await this._store.getAll();
      // Deletes run after puts, so a re-deleted task must not be purged here.
      const putIds = new Set(puts.map((entry) => entry.id));
      all.forEach((entry) => {
        if (isRecentlyDeletedEntryExpired(entry, now) && !putIds.has(entry.id)) {
          deleteIds.push(entry.id);
        }
      });
    }
    await this._store.applyChanges(puts, deleteIds);
    // Only once it is written: a failed write purges again next time.
    if (isPurging) this._isPurgedThisSession = true;
  }

  private _enqueue(fn: () => Promise<void>): Promise<void> {
    const next = this._queue.then(fn).catch((e) => {
      TaskLog.err('[RecentlyDeleted] Trash storage failed', e);
    });
    this._queue = next;
    return next;
  }
}

// Op-supplied ids index into a plain object: check the hit is really that task.
const isActiveProject = (
  project: { id: string; isArchived?: boolean } | undefined,
  id: string,
): boolean => project?.id === id && !project.isArchived;

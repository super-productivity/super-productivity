import { computed, inject, Injectable } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { Store } from '@ngrx/store';
import { selectNestIndex } from './store/nested-task.selectors';
import { selectTaskEntities } from './store/task.selectors';

/**
 * One shared subscription to the display-only nest index, so task rows and
 * lists read signals instead of each subscribing to the store (hot path).
 */
@Injectable({ providedIn: 'root' })
export class NestedTaskService {
  private readonly _store = inject(Store);
  private readonly _index = toSignal(this._store.select(selectNestIndex), {
    requireSync: true,
  });
  private readonly _entities = this._store.selectSignal(selectTaskEntities);

  /** Nested children per middle task id, in display order. */
  readonly childrenById = computed(() => this._index().childrenById);
  /** Middle task id per nested child id. */
  readonly targetById = computed(() => this._index().targetById);

  /** Stored subtask order of `parentId`, read on demand (e.g. on drop). */
  getStoredSubTaskIds(parentId: string): readonly string[] {
    return this._entities()[parentId]?.subTaskIds ?? [];
  }
}

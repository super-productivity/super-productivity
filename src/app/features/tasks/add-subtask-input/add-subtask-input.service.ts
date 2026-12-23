import { afterNextRender, inject, Injectable, Injector, signal } from '@angular/core';

/**
 * Bus that tells the `TaskComponent` rendering `parentId`'s subtasks to open its
 * inline draft input. The in-list row, its `taskAddSubTask` shortcut, and the
 * task context menu (whose "Add sub-task" entry only shows on rendered `<task>`
 * rows) don't hold a reference to that component, so the request travels through
 * this shared signal. (The detail panel hosts its own input instead, so it works
 * in views like the Planner where no `<task>` row renders the parent — see #8617.)
 *
 * The request lasts for one render: rows on screen have seen it by then. This is
 * deliberate — without it, a row created later whose id matches a stale request
 * (e.g. navigating away from a project and back, or to the project of a subtask
 * that Today lists without its parent) would run its open effect on init and
 * steal focus into the input with no user action.
 */
@Injectable({
  providedIn: 'root',
})
export class AddSubtaskInputService {
  private readonly _injector = inject(Injector);

  /** parentId of the task whose inline subtask input should open, or null. */
  readonly openRequest = signal<string | null>(null);

  requestOpen(parentId: string): void {
    this.openRequest.set(parentId);
    afterNextRender(() => this.openRequest.set(null), { injector: this._injector });
  }
}

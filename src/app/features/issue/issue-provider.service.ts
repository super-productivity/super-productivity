import { inject, Injectable } from '@angular/core';
import { MatDialog } from '@angular/material/dialog';
import { firstValueFrom, Observable } from 'rxjs';
import { IssueProviderKey, IssueProviderTypeMap } from './issue.model';
import { selectIssueProviderById } from './store/issue-provider.selectors';
import { first } from 'rxjs/operators';
import { Store } from '@ngrx/store';
import { DialogConfirmComponent } from '../../ui/dialog-confirm/dialog-confirm.component';
import { T } from '../../t.const';
import { selectAllTasks } from '../tasks/store/task.selectors';
import { TaskSharedActions } from '../../root-store/meta/task-shared.actions';

@Injectable({
  providedIn: 'root',
})
export class IssueProviderService {
  private _store = inject(Store);
  private _matDialog = inject(MatDialog);

  getCfgOnce$<T extends IssueProviderKey>(
    issueProviderId: string,
    issueProviderType: T,
  ): Observable<IssueProviderTypeMap<T>> {
    // throw new Error('Test err');

    if (!issueProviderId || !issueProviderType) {
      throw new Error('No issueProviderId or type given');
    }

    return this._store
      .select(
        selectIssueProviderById<IssueProviderTypeMap<T>>(
          issueProviderId,
          issueProviderType,
        ),
      )
      .pipe(first());
  }

  /**
   * Asks for confirmation, then deletes the provider and unlinks its tasks in
   * one action (one op, so other devices converge atomically). The tasks stay.
   * Resolves whether it was deleted.
   */
  async confirmAndDelete(issueProviderId: string): Promise<boolean> {
    const isConfirm = await firstValueFrom(
      this._matDialog
        .open(DialogConfirmComponent, {
          restoreFocus: true,
          data: {
            cancelTxt: T.G.CANCEL,
            okTxt: T.G.DELETE,
            message: T.F.ISSUE.DIALOG.DELETE_CONFIRM,
          },
        })
        .afterClosed(),
    );
    if (!isConfirm) {
      return false;
    }
    const allTasks = await firstValueFrom(this._store.select(selectAllTasks));
    const taskIdsToUnlink = allTasks
      .filter((task) => task.issueProviderId === issueProviderId)
      .map((task) => task.id);
    this._store.dispatch(
      TaskSharedActions.deleteIssueProvider({ issueProviderId, taskIdsToUnlink }),
    );
    return true;
  }
}

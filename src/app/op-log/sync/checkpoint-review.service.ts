import { Component, Injectable, inject } from '@angular/core';
import { JsonPipe } from '@angular/common';
import { MatButtonModule } from '@angular/material/button';
import { MAT_DIALOG_DATA, MatDialog, MatDialogModule } from '@angular/material/dialog';
import { Store } from '@ngrx/store';
import { TranslatePipe } from '@ngx-translate/core';
import { firstValueFrom } from 'rxjs';
import { deepEqual } from '@sp/sync-core';
import { SnackService } from '../../core/snack/snack.service';
import { T } from '../../t.const';
import { checkpointEntity } from '../capture/checkpoint-rebase-basis';
import type { CheckpointReviewItem } from '../core/checkpoint-rebase.types';
import { OperationLogStoreService } from '../persistence/operation-log-store.service';
import { CheckpointRebaseService } from './checkpoint-rebase.service';
import { OperationWriteFlushService } from './operation-write-flush.service';
import type { OperationSyncCapable } from '../sync-providers/provider.interface';

type CheckpointChoice = 'local' | 'server';

@Component({
  selector: 'dialog-checkpoint-review',
  imports: [JsonPipe, MatButtonModule, MatDialogModule, TranslatePipe],
  template: `
    <h1 mat-dialog-title>{{ keys.TITLE | translate }}</h1>
    <mat-dialog-content>
      <p>
        {{ item.label ?? (entityKey | translate) }} ·
        {{ item.edit?.field ?? (keys.MISSING_ENTITY | translate) }}
      </p>
      <dl>
        <dt>{{ keys.LOCAL | translate }}</dt>
        <dd>
          <pre>{{ (item.edit ? item.edit.after : item.pending.op.payload) | json }}</pre>
        </dd>
        @if (item.reason !== 'unverified') {
          <dt>{{ keys.SERVER | translate }}</dt>
          <dd>
            <pre>{{ item.remote | json }}</pre>
          </dd>
        }
      </dl>
    </mat-dialog-content>
    <mat-dialog-actions align="end">
      <button
        mat-button
        mat-dialog-close
      >
        {{ later | translate }}
      </button>
      @if (item.reason !== 'unverified') {
        <button
          mat-stroked-button
          [mat-dialog-close]="'server'"
        >
          {{ keys.USE_SERVER | translate }}
        </button>
      }
      @if (item.edit) {
        <button
          mat-stroked-button
          [mat-dialog-close]="'local'"
        >
          {{ keys.USE_LOCAL | translate }}
        </button>
      }
    </mat-dialog-actions>
  `,
  styles: ['pre { white-space: pre-wrap; overflow-wrap: anywhere; }'],
})
export class CheckpointReviewDialogComponent {
  readonly item = inject<CheckpointReviewItem>(MAT_DIALOG_DATA);
  readonly keys = T.F.SYNC.D_CHECKPOINT_REBASE;
  readonly later = T.G.CLOSE;
  readonly entityKey =
    (T.F.SYNC.D_SYNC_IMPORT_CONFLICT.ENTITY as Record<string, string>)[
      this.item.pending.op.entityType
    ] ?? this.item.pending.op.entityType;
}

@Injectable({ providedIn: 'root' })
export class CheckpointReviewService {
  private readonly opLog = inject(OperationLogStoreService);
  private readonly rebase = inject(CheckpointRebaseService);
  private readonly writeFlush = inject(OperationWriteFlushService);
  private readonly store = inject(Store);
  private readonly dialog = inject(MatDialog);
  private readonly snack = inject(SnackService);
  private lastOffered = '';
  private reviewing = false;

  async offer(provider: OperationSyncCapable): Promise<boolean> {
    const scope = await provider.getCheckpointScope?.();
    if (!scope) return false;
    const items = (await this.opLog.loadCheckpointReview()).filter(
      (item) => item.scope === scope,
    );
    const conflicts = items.filter(({ reason }) => reason !== 'unverified');
    const fingerprint = JSON.stringify(items.map(({ id }) => id));
    if (fingerprint !== this.lastOffered && !this.reviewing) {
      if (items.length && this.snack.hasPendingPersistentAction()) return true;
      this.lastOffered = fingerprint;
      if (conflicts.length) {
        this.snack.open({
          msg: T.F.SYNC.D_CHECKPOINT_REBASE.REVIEW_AVAILABLE,
          type: 'WARNING',
          actionStr: T.F.SYNC.D_CHECKPOINT_REBASE.REVIEW,
          actionFn: () => this.review(provider, scope),
          config: { duration: 0 },
        });
      } else if (items.length) {
        this.snack.open({
          msg: T.F.SYNC.D_CHECKPOINT_REBASE.NEEDS_EVIDENCE,
          type: 'WARNING',
          actionStr: T.F.SYNC.D_CHECKPOINT_REBASE.VIEW_SAVED,
          actionFn: () => this.review(provider, scope),
          config: { duration: 0 },
        });
      }
    }
    return items.length > 0;
  }

  private async review(provider: OperationSyncCapable, scope: string): Promise<void> {
    if (this.reviewing || (await provider.getCheckpointScope?.()) !== scope) return;
    this.reviewing = true;
    try {
      const items = (await this.opLog.loadCheckpointReview()).filter(
        (item) => item.scope === scope,
      );
      const activeConflicts = items.filter(({ reason }) => reason !== 'unverified');
      for (const item of activeConflicts.length ? activeConflicts : items) {
        const { op } = item.pending;
        const current = async (): Promise<Record<string, unknown> | null | undefined> =>
          op.entityId
            ? checkpointEntity(
                await firstValueFrom(this.store),
                op.entityType,
                op.entityId,
              )
            : undefined;
        const row = await current();
        const shown = item.edit ? row?.[item.edit.field] : row;
        const title = row?.['title'];
        const decision = await firstValueFrom(
          this.dialog
            .open<
              CheckpointReviewDialogComponent,
              CheckpointReviewItem,
              CheckpointChoice
            >(CheckpointReviewDialogComponent, { data: { ...item, remote: shown, ...(typeof title === 'string' ? { label: title } : {}) } })
            .afterClosed(),
        );
        if (item.reason === 'unverified') continue;
        if (!decision) break;
        const applied = await this.writeFlush.flushThenRunExclusive(async () => {
          if ((await provider.getCheckpointScope?.()) !== scope) return false;
          if (!(await this.opLog.loadCheckpointReview()).some(({ id }) => id === item.id))
            return true;
          if (decision === 'local') {
            const latest = await current();
            if (!item.edit || !latest || !deepEqual(latest[item.edit.field], shown))
              return false;
            if (!deepEqual(latest[item.edit.field], item.edit.after)) {
              await this.rebase.applyPatch(
                op,
                { [item.edit.field]: item.edit.after },
                latest,
                item.clock,
              );
            }
          }
          await this.opLog.removeCheckpointReview(item.id);
          return true;
        });
        if (!applied) break;
      }
    } finally {
      this.reviewing = false;
      this.lastOffered = '';
      await this.offer(provider);
    }
  }
}

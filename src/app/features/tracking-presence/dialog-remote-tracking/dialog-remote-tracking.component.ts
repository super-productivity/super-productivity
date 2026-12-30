import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { Store } from '@ngrx/store';
import { MatButton } from '@angular/material/button';
import {
  MatDialogActions,
  MatDialogContent,
  MatDialogRef,
  MatDialogTitle,
} from '@angular/material/dialog';
import { MatIcon } from '@angular/material/icon';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import { T } from '../../../t.const';
import { ShortTimePipe } from '../../../ui/pipes/short-time.pipe';
import { selectTaskEntities } from '../../tasks/store/task.selectors';
import { TaskService } from '../../tasks/task.service';
import { TrackingPresenceService } from '../tracking-presence.service';

/**
 * Opened from the play button while another device tracks, so a click there
 * says what it will do instead of silently starting some other task and
 * stopping the remote one. Continue is the initial focus: Enter keeps the old
 * one-press takeover.
 */
@Component({
  selector: 'dialog-remote-tracking',
  standalone: true,
  imports: [
    MatDialogTitle,
    MatDialogContent,
    MatDialogActions,
    MatButton,
    MatIcon,
    TranslatePipe,
    ShortTimePipe,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <h1 mat-dialog-title>
      <mat-icon class="dialog-header-icon">devices</mat-icon>
      <span>{{ T.F.TRACKING_PRESENCE.CHIP.TRACKING_ON | translate: { device } }}</span>
    </h1>
    <mat-dialog-content>
      <p>
        <strong>{{ taskTitle() }}</strong>
        ·
        {{
          T.F.TRACKING_PRESENCE.CHIP.SINCE
            | translate: { time: (sinceTs | shortTime) || '' }
        }}
      </p>
    </mat-dialog-content>
    <mat-dialog-actions align="end">
      <button
        mat-button
        type="button"
        (click)="close()"
      >
        {{ T.G.CANCEL | translate }}
      </button>
      @if (canStop()) {
        <button
          mat-button
          type="button"
          (click)="stopRemote()"
        >
          {{ T.F.TRACKING_PRESENCE.CHIP.STOP | translate: { device } }}
        </button>
      }
      @if (canContinueHere()) {
        <button
          mat-flat-button
          color="primary"
          type="button"
          cdkFocusInitial
          (click)="continueHere()"
        >
          {{ T.F.TRACKING_PRESENCE.D.CONTINUE_HERE | translate }}
        </button>
      }
    </mat-dialog-actions>
  `,
})
export class DialogRemoteTrackingComponent {
  readonly T = T;

  private _dialogRef = inject<MatDialogRef<DialogRemoteTrackingComponent>>(MatDialogRef);
  private _presenceService = inject(TrackingPresenceService);
  private _taskService = inject(TaskService);
  private _translateService = inject(TranslateService);
  private _taskEntities = inject(Store).selectSignal(selectTaskEntities);

  // Snapshot for display: the live view goes null the moment this device
  // starts, and the dialog must not blank out while closing.
  private _payload = this._presenceService.remoteSessionView()?.session.payload;
  readonly device = this._payload?.deviceLabel ?? '';
  readonly sinceTs = this._payload?.sinceTs ?? 0;

  /** Live: Stop is a promise only a connected, still-tracking device can keep. */
  readonly canStop = computed(
    () => !!this._presenceService.remoteSessionView()?.showStop,
  );

  readonly canContinueHere = computed(
    () => this._presenceService.remoteSessionView()?.session.payload.reason !== 'idle',
  );

  readonly taskTitle = computed(() => {
    const taskId =
      this._presenceService.remoteSessionView()?.session.payload.taskId ??
      this._payload?.taskId;
    return (
      (taskId && this._taskEntities()[taskId]?.title) ||
      this._translateService.instant(T.F.TRACKING_PRESENCE.CHIP.FALLBACK_TASK)
    );
  });

  /** Starting here makes this device the newer session, so the other one stops itself. */
  continueHere(): void {
    // This device started tracking meanwhile (shortcut, banner): nothing left
    // to take over, so don't switch away from what the user just started.
    const live = this._presenceService.remoteSessionView();
    if (!live) {
      this.close();
      return;
    }
    if (live.session.payload.reason === 'idle') {
      return;
    }
    // Live, not the snapshot: the other device may have switched tasks meanwhile.
    const taskId = live.session.payload.taskId;
    const task = taskId ? this._taskEntities()[taskId] : undefined;
    // Done here is fine: starting a done task reopens it, as the other device
    // did. Not synced here yet (ids-only payload): the play button's old start.
    if (task) {
      this._taskService.setCurrentId(task.id);
    } else {
      this._taskService.toggleStartTask();
    }
    this.close();
  }

  stopRemote(): void {
    this._presenceService.requestRemoteStop();
    this.close();
  }

  close(): void {
    this._dialogRef.close();
  }
}

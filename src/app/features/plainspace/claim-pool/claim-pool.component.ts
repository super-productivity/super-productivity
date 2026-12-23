import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  DOCUMENT,
  ElementRef,
  inject,
  Injector,
  input,
  OnChanges,
  output,
  signal,
  SimpleChanges,
  viewChild,
  viewChildren,
} from '@angular/core';
import { MatMenu, MatMenuModule } from '@angular/material/menu';
import { MatDialog } from '@angular/material/dialog';
import { AsyncPipe } from '@angular/common';
import { catchError, firstValueFrom, Observable, of } from 'rxjs';
import { DialogPromptComponent } from '../../../ui/dialog-prompt/dialog-prompt.component';
import { DIALOG_AUTO_FOCUS_TYPING } from '../../../util/dialog-auto-focus';
import { PLAINSPACE_MAX_TITLE_LENGTH } from '../../issue/providers/plainspace/plainspace-sync-adapter.service';
import { MatIcon } from '@angular/material/icon';
import { MatButton } from '@angular/material/button';
import { MatProgressSpinner } from '@angular/material/progress-spinner';
import { MatTooltip } from '@angular/material/tooltip';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import { T } from '../../../t.const';
import {
  PlainspaceSharedTask,
  PlainspaceTeamTaskEdit,
} from '../plainspace-shared-task.model';
import { PlainspaceClaimPoolService } from '../plainspace-claim-pool.service';
import { IssueProviderPlainspace } from '../../issue/issue.model';
import {
  PlainspaceApiService,
  PlainspaceMember,
} from '../../issue/providers/plainspace/plainspace-api.service';
import { MenuTouchFixDirective } from '../../tasks/task-context-menu/menu-touch-fix.directive';
import {
  DialogSelectDateTimeComponent,
  DialogSelectDateTimeData,
} from '../../tasks/dialog-select-date-time/dialog-select-date-time.component';
import { LocaleDatePipe } from '../../../ui/pipes/locale-date.pipe';
import { DateTimeFormatService } from '../../../core/date-time-format/date-time-format.service';

/**
 * Remote previews in the project task list. Only unassigned tasks offer Claim.
 * Personal task actions become available after a successful import.
 */
@Component({
  selector: 'plainspace-claim-pool',
  templateUrl: './claim-pool.component.html',
  styleUrls: ['./claim-pool.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    AsyncPipe,
    LocaleDatePipe,
    MenuTouchFixDirective,
    MatIcon,
    MatButton,
    MatMenuModule,
    MatProgressSpinner,
    MatTooltip,
    TranslatePipe,
  ],
})
export class PlainspaceClaimPoolComponent implements OnChanges {
  readonly T = T;
  readonly tasks = input<PlainspaceSharedTask[]>([]);
  readonly projectId = input<string>('');
  readonly canEditTeamTasks = input(false);
  readonly canAssignUnclaimedTasks = input(false);
  readonly canScheduleTeamTasks = input(false);
  readonly actionsMenu = viewChild<MatMenu>('actions');
  readonly saving = signal(false);
  readonly locale = inject(DateTimeFormatService).currentLocale;
  readonly claimed = output<string>();
  readonly focusList = output<void>();
  readonly openLocalCopy = output<string>();

  private readonly _claimButtons = viewChildren('claimButton', {
    read: ElementRef<HTMLButtonElement>,
  });
  private readonly _dialog = inject(MatDialog);
  private readonly _translate = inject(TranslateService);
  private readonly _document = inject(DOCUMENT);
  private readonly _host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly _injector = inject(Injector);

  private readonly _destroyRef = inject(DestroyRef);
  private _claimPoolService = inject(PlainspaceClaimPoolService);
  private readonly _api = inject(PlainspaceApiService);
  readonly assigningIds = signal<ReadonlySet<string>>(new Set());
  readonly memberPicker = signal<
    | {
        provider: IssueProviderPlainspace;
        members$: Observable<PlainspaceMember[] | 'unavailable'>;
      }
    | undefined
  >(undefined);

  ngOnChanges(changes: SimpleChanges<PlainspaceClaimPoolComponent>): void {
    if (!changes.tasks || changes.projectId) {
      return;
    }
    const focused = this._document.activeElement;
    const focusedRow = focused?.closest('.claim-task');
    if (!focused || !focusedRow || !this._host.nativeElement.contains(focusedRow)) {
      return;
    }
    const before = this._claimButtons();
    const index = before.findIndex((button) => focusedRow.contains(button.nativeElement));
    const projectId = this.projectId();

    // Read the old position before Angular reconciles the rows. A surviving
    // control or a user who moved focus while waiting needs no intervention.
    afterNextRender(
      () => {
        if (
          this.projectId() !== projectId ||
          focused.isConnected ||
          this._document.activeElement !== this._document.body
        ) {
          return;
        }
        const neighbors =
          index < 0
            ? before
            : [...before.slice(index + 1), ...before.slice(0, index).reverse()];
        const next =
          neighbors.find((button) => button.nativeElement.isConnected) ??
          this._claimButtons()[0];
        if (next) {
          next.nativeElement.focus();
        } else {
          this.focusList.emit();
        }
      },
      { injector: this._injector },
    );
  }

  memberInitial(name: string): string {
    return Array.from(name.trim())[0]?.toUpperCase() || '·';
  }

  async editTitle(origin: HTMLElement, task?: PlainspaceSharedTask): Promise<void> {
    if (!this.canEditTeamTasks() || this.saving() || task?.isMine) return;
    const provider = this._claimPoolService.providerForProject(this.projectId());
    if (!provider) return;

    const dialog = this._dialog.open<DialogPromptComponent, unknown, string>(
      DialogPromptComponent,
      {
        autoFocus: DIALOG_AUTO_FOCUS_TYPING,
        restoreFocus: origin,
        width: '400px',
        ariaLabel: task
          ? `${this._translate.instant(T.G.RENAME)} ${task.title}`
          : this._translate.instant(T.PLAINSPACE.ADD_UNASSIGNED_TASK),
        data: {
          placeholder: task ? T.G.TITLE : T.PLAINSPACE.ADD_UNASSIGNED_TASK,
          txtValue: task?.title,
          saveTxt: task ? T.G.SAVE : T.G.ADD,
          maxLength: PLAINSPACE_MAX_TITLE_LENGTH,
          requireNonBlank: true,
        },
      },
    );
    const title = await firstValueFrom(dialog.afterClosed());
    if (!title?.trim() || title === task?.title || this._destroyRef.destroyed) {
      return;
    }

    await this._save(
      provider,
      task ? { taskId: task.id, changes: { title } } : { title },
    );
  }

  async editSchedule(
    origin: HTMLElement,
    task: PlainspaceSharedTask,
    clear = false,
  ): Promise<void> {
    if (
      !this.canScheduleTeamTasks() ||
      this.saving() ||
      task.isMine ||
      (clear && (!task.scheduledAt || task.isRecurring))
    ) {
      return;
    }
    const provider = this._claimPoolService.providerForProject(this.projectId());
    if (!provider) return;

    let scheduledAt: string | null = null;
    if (!clear) {
      const currentTime = task.scheduledAt ? Date.parse(task.scheduledAt) : undefined;
      const dialog = this._dialog.open<
        DialogSelectDateTimeComponent,
        DialogSelectDateTimeData,
        number
      >(DialogSelectDateTimeComponent, {
        data: { dateTime: currentTime },
        restoreFocus: origin,
      });
      const time = await firstValueFrom(dialog.afterClosed());
      if (
        typeof time !== 'number' ||
        time === currentTime ||
        this._destroyRef.destroyed
      ) {
        return;
      }
      scheduledAt = new Date(time).toISOString();
    }

    await this._save(provider, { taskId: task.id, changes: { scheduledAt } });
  }

  loadMembers(): void {
    const provider = this._claimPoolService.providerForProject(this.projectId());
    this.memberPicker.set(
      provider && {
        provider,
        members$: this._api
          .getSpaceMembers$(provider)
          .pipe(catchError(() => of('unavailable' as const))),
      },
    );
  }

  async assignTask(
    task: PlainspaceSharedTask,
    recipient?: { provider: IssueProviderPlainspace; member: PlainspaceMember },
  ): Promise<void> {
    const projectId = this.projectId();
    if (!projectId || task.isMine || task.assignee || this.assigningIds().has(task.id)) {
      return;
    }
    this._setAssigning(task.id, true);
    try {
      if (recipient) {
        await this._claimPoolService.assignUnclaimedTask(
          projectId,
          recipient.provider,
          task.id,
          recipient.member,
        );
        return;
      }
      const taskId = await this._claimPoolService.claim(projectId, task.id);
      if (taskId && !this._destroyRef.destroyed && this.projectId() === projectId) {
        this.claimed.emit(taskId);
      }
    } finally {
      this._setAssigning(task.id, false);
    }
  }

  private _setAssigning(id: string, isAssigning: boolean): void {
    this.assigningIds.update((set) => {
      const next = new Set(set);
      if (isAssigning) {
        next.add(id);
      } else {
        next.delete(id);
      }
      return next;
    });
  }

  private async _save(
    provider: IssueProviderPlainspace,
    edit: PlainspaceTeamTaskEdit,
  ): Promise<void> {
    this.saving.set(true);
    try {
      await this._claimPoolService.saveTeamTask(this.projectId(), provider, edit);
    } finally {
      this.saving.set(false);
    }
  }
}

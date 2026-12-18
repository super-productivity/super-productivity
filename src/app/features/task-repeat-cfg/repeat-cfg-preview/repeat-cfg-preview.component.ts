import {
  ChangeDetectionStrategy,
  Component,
  computed,
  ElementRef,
  HostBinding,
  inject,
  input,
} from '@angular/core';
import { TaskRepeatCfg } from '../task-repeat-cfg.model';
import { MatDialog } from '@angular/material/dialog';
import { DialogEditTaskRepeatCfgComponent } from '../dialog-edit-task-repeat-cfg/dialog-edit-task-repeat-cfg.component';
import { getTaskRepeatInfoText } from '../../tasks/task-detail-panel/get-task-repeat-info-text.util';
import { T } from '../../../t.const';
import { TranslateService } from '@ngx-translate/core';
import { MatIcon } from '@angular/material/icon';
import { MatTooltip } from '@angular/material/tooltip';
import { TagListComponent } from '../../tag/tag-list/tag-list.component';
import { DateTimeFormatService } from '../../../core/date-time-format/date-time-format.service';
import { getNextCreatedOccurrence } from '../store/get-next-created-occurrence.util';
import { formatMonthDay } from '../../../util/format-month-day.util';
import { Log } from '../../../core/log';
import { GlobalTrackingIntervalService } from '../../../core/global-tracking-interval/global-tracking-interval.service';
import { isRepeatCfgPaused } from '../is-repeat-cfg-paused.util';
import { dateStrToUtcDate } from '../../../util/date-str-to-utc-date';
import { RepeatCfgContextMenuComponent } from '../repeat-cfg-context-menu/repeat-cfg-context-menu.component';

@Component({
  selector: 'repeat-cfg-preview',
  templateUrl: './repeat-cfg-preview.component.html',
  styleUrl: './repeat-cfg-preview.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MatIcon, MatTooltip, TagListComponent, RepeatCfgContextMenuComponent],
})
export class RepeatCfgPreviewComponent {
  private _matDialog = inject(MatDialog);
  private _translateService = inject(TranslateService);
  private _dateTimeFormatService = inject(DateTimeFormatService);
  private _globalTrackingIntervalService = inject(GlobalTrackingIntervalService);
  readonly hostEl: HTMLElement = inject(ElementRef).nativeElement;

  repeatCfg = input.required<TaskRepeatCfg>();

  // A series paused until a day runs again from that day without a write.
  isPausedToday = computed(() =>
    isRepeatCfgPaused(
      this.repeatCfg(),
      this._globalTrackingIntervalService.todayDateStr(),
    ),
  );

  @HostBinding('class.isPaused') get isPaused(): boolean {
    return this.isPausedToday();
  }

  T = T;

  nextDueTooltip = computed(() => {
    const cfg = this.repeatCfg();
    if (this.isPausedToday() && cfg.resumeOnDay) {
      return this._translateService.instant(T.F.TASK_REPEAT.RESUMES_ON, {
        date: formatMonthDay(
          dateStrToUtcDate(cfg.resumeOnDay),
          this._dateTimeFormatService.currentLocale(),
        ),
      });
    }
    try {
      const nextDate = getNextCreatedOccurrence(cfg, new Date());
      if (!nextDate) {
        return '';
      }
      const locale = this._dateTimeFormatService.currentLocale();
      const formatted = formatMonthDay(nextDate, locale);
      const nextLabel = this._translateService.instant(T.SCHEDULE.NEXT);
      return `${nextLabel} ${formatted}`;
    } catch (e) {
      Log.warn('Failed to compute next repeat occurrence', e);
      return '';
    }
  });

  repeatInfoText = computed(() => {
    const [key, params] = getTaskRepeatInfoText(
      this.repeatCfg(),
      this._dateTimeFormatService.currentLocale(),
      this._dateTimeFormatService,
      this._translateService,
    );
    return this._translateService.instant(key, params);
  });

  editTaskRepeatCfg(): void {
    this._matDialog.open(DialogEditTaskRepeatCfgComponent, {
      restoreFocus: false,
      data: { repeatCfg: this.repeatCfg() },
    });
  }
}

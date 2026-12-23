import { inject, Injectable } from '@angular/core';
import { createEffect } from '@ngrx/effects';
import { TranslateService } from '@ngx-translate/core';
import { tap } from 'rxjs/operators';
import { DroidLog } from '../../../core/log';
import { T } from '../../../t.const';
import { IS_ANDROID_WEB_VIEW_TOKEN } from '../../../util/is-android-web-view';
import { androidInterface } from '../android-interface';

/**
 * Hands the texts of reminder notifications to native, which shows them while
 * the WebView may be gone (#9344). Keys: ReminderNotificationTexts.kt.
 */
@Injectable()
export class AndroidReminderTextsEffects {
  private _translateService = inject(TranslateService);

  // The language is set once the settings are loaded, so this also fires on
  // every start, with the translations already there.
  syncReminderTextsToNative$ =
    inject(IS_ANDROID_WEB_VIEW_TOKEN) &&
    createEffect(
      () =>
        this._translateService.onLangChange.pipe(
          tap(() => {
            try {
              this._saveNatively(JSON.stringify(this._getTexts()));
            } catch (e) {
              DroidLog.err('Failed to set reminder notification texts', e);
            }
          }),
        ),
      { dispatch: false },
    );

  private _getTexts(): Record<string, string> {
    const t = (key: string, params?: Record<string, unknown>): string =>
      this._translateService.instant(key, params);
    const { SNOOZE, SNOOZE_FOR, DUE_TASK, DEADLINE_REMINDER, TASK_REMINDERS } =
      T.F.TASK.D_REMINDER_VIEW;
    return {
      task: t(T.F.TASK.ADDITIONAL_INFO.REMINDER),
      dueDate: t(DUE_TASK),
      deadline: t(DEADLINE_REMINDER),
      summary: t(TASK_REMINDERS),
      done: t(T.F.BOARDS.DEFAULT.DONE),
      snooze10m: t(SNOOZE_FOR, { m: 10 }),
      snooze: t(SNOOZE),
      oneHour: t(T.GLOBAL_RELATIVE_TIME.FUTURE.AN_HOUR),
      threeHours: t(T.GLOBAL_RELATIVE_TIME.FUTURE.HOURS, { count: 3 }),
      tomorrow: t(T.G.TOMORROW),
    };
  }

  // Seam for the spec: there is no bridge in a browser.
  private _saveNatively(json: string): void {
    // Optional chaining: old APKs don't have the method and stay English.
    androidInterface.setReminderNotificationTexts?.(json);
  }
}

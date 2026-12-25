import { TestBed } from '@angular/core/testing';
import { provideTranslateService, TranslateService } from '@ngx-translate/core';
import { Observable } from 'rxjs';
import de from '../../../../assets/i18n/de.json';
import en from '../../../../assets/i18n/en.json';
import { IS_ANDROID_WEB_VIEW_TOKEN } from '../../../util/is-android-web-view';
import { AndroidReminderTextsEffects } from './android-reminder-texts.effects';

describe('AndroidReminderTextsEffects', () => {
  const setup = (
    isAndroid: boolean,
  ): { effects: AndroidReminderTextsEffects; translate: TranslateService } => {
    TestBed.configureTestingModule({
      providers: [
        provideTranslateService(),
        AndroidReminderTextsEffects,
        { provide: IS_ANDROID_WEB_VIEW_TOKEN, useValue: isAndroid },
      ],
    });
    const translate = TestBed.inject(TranslateService);
    translate.setTranslation('en', en);
    translate.setTranslation('de', de);
    return { effects: TestBed.inject(AndroidReminderTextsEffects), translate };
  };

  it('sends the texts once per language, on start and on a change', () => {
    const { effects, translate } = setup(true);
    const save = spyOn(
      effects as unknown as { _saveNatively: (json: string) => void },
      '_saveNatively',
    );
    (effects.syncReminderTextsToNative$ as Observable<unknown>).subscribe();
    expect(save).not.toHaveBeenCalled();

    translate.use('en');
    expect(save).toHaveBeenCalledTimes(1);
    expect(JSON.parse(save.calls.mostRecent().args[0])).toEqual({
      task: 'Reminder',
      dueDate: 'Planned task reminder',
      deadline: 'Deadline Reminder',
      summary: 'Task Reminders',
      done: 'Done',
      snooze10m: 'Snooze 10m',
      snooze: 'Snooze',
      oneHour: 'in an hour',
      threeHours: 'in 3 hours',
      tomorrow: 'Tomorrow',
    });

    translate.use('de');
    expect(save).toHaveBeenCalledTimes(2);
    const german = JSON.parse(save.calls.mostRecent().args[0]);
    expect(german.snooze).toBe('Schlummern');
    expect(german.oneHour).toBe('in einer Stunde');
    expect(german.threeHours).toBe('in 3 Stunden');
    expect(german.tomorrow).toBe('Morgen');
    expect(german.done).toBe('Erledigt');
    expect(german.snooze10m).toContain('10');
  });

  it('does nothing outside the Android app', () => {
    expect(setup(false).effects.syncReminderTextsToNative$).toBe(false);
  });
});

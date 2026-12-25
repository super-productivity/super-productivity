import { Provider, WritableSignal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { T } from '../../../t.const';
import { CapacitorNativeTagPickerService } from '../../../core/platform/capacitor-native-tag-picker.service';
import { CapacitorPlatformService } from '../../../core/platform/capacitor-platform.service';
import { ShortSyntaxConfig } from '../../config/global-config.model';
import { Project } from '../../project/project.model';
import { createProject } from '../../project/project.test-helper';
import { ProjectService } from '../../project/project.service';
import { AddTaskBarPanelService } from './add-task-bar-panel.service';
import { AddTaskBarStateService } from './add-task-bar-state.service';
import { AddTaskBarChoice, REPEAT_SUGGESTIONS } from './add-task-bar.const';
import {
  ADD_TASK_BAR_TEST_NOW,
  provideAddTaskBar,
  TEST_PROJECTS,
  TEST_TAGS,
  typeInAddTaskBar,
} from './add-task-bar.test-helper';

const TODAY = '2026-10-02';
const TOMORROW = '2026-10-03';

describe('AddTaskBarPanelService', () => {
  let service: AddTaskBarPanelService;
  let stateService: AddTaskBarStateService;

  const setup = (
    shortSyntaxCfg?: Partial<ShortSyntaxConfig>,
    additionalProviders: Provider[] = [],
  ): void => {
    TestBed.configureTestingModule({
      providers: [...provideAddTaskBar(shortSyntaxCfg), ...additionalProviders],
    });
    service = TestBed.inject(AddTaskBarPanelService);
    stateService = TestBed.inject(AddTaskBarStateService);
  };
  const getChoices = (): AddTaskBarChoice[] => {
    const { grid = [], list = [] } = service.view() ?? {};
    return [...grid, ...list];
  };
  const getChoice = (id: string): AddTaskBarChoice =>
    getChoices().find((choice) => choice.id === id)!;
  /** Picks like the bar does, with the completed text typed. */
  const pick = async (choice: AddTaskBarChoice): Promise<void> => {
    const typed = service.pick(choice);
    if (typed) {
      expect(typed.caret).toBeLessThanOrEqual(typed.text.length);
      await typeInAddTaskBar(typed.text);
    }
  };

  beforeEach(() => {
    sessionStorage.clear();
    jasmine.clock().install().mockDate(ADD_TASK_BAR_TEST_NOW);
  });

  afterEach(() => jasmine.clock().uninstall());

  describe('opened with a button', () => {
    beforeEach(() => setup());

    it('opens, switches and closes', () => {
      expect(service.view()).toBeNull();

      service.toggle('due');
      expect(service.view()?.field).toBe('due');
      expect(service.isOpened()).toBeTrue();

      service.toggle('tags');
      expect(service.view()?.field).toBe('tags');

      service.toggle('tags');
      expect(service.view()).toBeNull();
    });

    it('sets a day, stays open for the time, then closes', async () => {
      service.toggle('due');

      await pick(getChoice(TOMORROW));
      expect(getChoice(TOMORROW).isSet).toBeTrue();
      await pick(getChoice('15:00'));

      expect(service.view()).toBeNull();
      expect(stateService.state()).toEqual(
        jasmine.objectContaining({ date: TOMORROW, time: '15:00' }),
      );
    });

    it('closes when the set day is picked again', async () => {
      stateService.updateDate(TOMORROW, '15:00');
      service.toggle('due');

      await pick(getChoice(TOMORROW));

      expect(service.view()).toBeNull();
      expect(stateService.state()).toEqual(
        jasmine.objectContaining({ date: TOMORROW, time: '15:00' }),
      );
    });

    it('stays open for more tags', async () => {
      service.toggle('tags');

      await pick(getChoice('CALLS'));
      await pick(getChoice('DEEP'));

      expect(service.view()?.field).toBe('tags');
      expect(stateService.state().tagIds).toEqual(['CALLS', 'DEEP']);
    });

    it('marks nothing, so Enter adds the task', () => {
      service.toggle('due');
      expect(service.markedChoice()).toBeNull();
    });

    it('offers to clear a set value, except for the project', () => {
      stateService.updateProjectId('WORK');
      service.toggle('project');
      expect(service.clearChoice()).toBeNull();

      service.toggle('due');
      expect(service.clearChoice()).toBeNull();
      stateService.updateDate(TOMORROW);
      service.pick(service.clearChoice()!);

      expect(stateService.state().date).toBeNull();
      expect(service.view()).toBeNull();
    });

    it('lists the fields without a button under "More"', () => {
      service.hiddenFields.set(['priority', 'repeat']);
      service.toggle('more');

      expect(getChoices().map(({ id }) => id)).toEqual(['priority', 'repeat']);
      service.pick(getChoice('repeat'));
      expect(service.view()?.field).toBe('repeat');
    });

    it('closes for typing', async () => {
      service.toggle('due');
      await typeInAddTaskBar('Anna');
      expect(service.view()).toBeNull();
    });
  });

  describe('native Android tag picker', () => {
    const nativePlatform = {
      isAndroid: () => true,
      isNative: true,
      isLegacyAndroidWebView: false,
    };

    it('applies the selected tags without opening the WebView panel', async () => {
      const nativeTagPicker = {
        show: jasmine.createSpy('show').and.resolveTo(['DEEP']),
      };
      setup(undefined, [
        { provide: CapacitorPlatformService, useValue: nativePlatform },
        { provide: CapacitorNativeTagPickerService, useValue: nativeTagPicker },
      ]);
      stateService.updateTagIds(['CALLS']);

      service.toggle('tags');
      expect(service.view()).toBeNull();
      await Promise.resolve();

      expect(nativeTagPicker.show).toHaveBeenCalledWith(
        jasmine.objectContaining({
          selectedTagIds: ['CALLS'],
          tags: jasmine.arrayContaining([
            jasmine.objectContaining({ id: 'CALLS', label: 'calls' }),
          ]),
        }),
      );
      expect(stateService.state().tagIds).toEqual(['DEEP']);
    });

    it('leaves the draft unchanged when the native picker is cancelled', async () => {
      const nativeTagPicker = {
        show: jasmine.createSpy('show').and.resolveTo(null),
      };
      setup(undefined, [
        { provide: CapacitorPlatformService, useValue: nativePlatform },
        { provide: CapacitorNativeTagPickerService, useValue: nativeTagPicker },
      ]);
      stateService.updateTagIds(['CALLS']);

      service.toggle('tags');
      await Promise.resolve();

      expect(stateService.state().tagIds).toEqual(['CALLS']);
      expect(service.view()).toBeNull();
    });

    it('falls back to the WebView panel if the native picker cannot open', async () => {
      const nativeTagPicker = {
        show: jasmine.createSpy('show').and.rejectWith(new Error('Unavailable')),
      };
      setup(undefined, [
        { provide: CapacitorPlatformService, useValue: nativePlatform },
        { provide: CapacitorNativeTagPickerService, useValue: nativeTagPicker },
      ]);

      service.toggle('tags');
      await Promise.resolve();
      await Promise.resolve();

      expect(service.view()?.field).toBe('tags');
    });
  });

  describe('example', () => {
    it('shows what to type for the opened field', () => {
      setup();
      service.toggle('due');
      expect(service.example()).toBe('@tomorrow 3pm');
      service.toggle('more');
      expect(service.example()).toBeNull();
    });

    it('is left out for syntax that is off', () => {
      setup({ isEnableDue: false, isEnableTag: false, isEnableProject: false });
      for (const field of ['due', 'tags', 'project', 'estimate', 'repeat'] as const) {
        service.toggle(field);
        expect(service.example()).withContext(field).toBeNull();
      }
    });
  });

  describe('typed date', () => {
    beforeEach(() => setup());

    it('offers the same days and times as the button', async () => {
      await typeInAddTaskBar('Anna @');
      const typedIds = getChoices().map(({ id }) => id);
      service.toggle('due');
      service.toggle('due');

      expect(getChoices().map(({ id }) => id)).toEqual(typedIds);
    });

    it('marks the day that a started word fits, and completes it', async () => {
      await typeInAddTaskBar('Anna @tom');
      expect(service.markedChoice()?.id).toBe(TOMORROW);
      expect(service.isDimmed(getChoice(TOMORROW))).toBeFalse();
      expect(service.isDimmed(getChoice(TODAY))).toBeTrue();

      expect(service.pick(service.markedChoice()!)).toEqual({
        text: 'Anna @tomorrow ',
        caret: 'Anna @tomorrow '.length,
      });
    });

    it('keeps what follows the value', () => {
      const text = 'Anna @tom about lunch';
      stateService.updateInputTxt(text);
      service.onTextInput(text, 'Anna @tom'.length);

      expect(service.pick(service.markedChoice()!)).toEqual({
        text: 'Anna @tomorrow about lunch',
        caret: 'Anna @tomorrow '.length,
      });
    });

    it('marks nothing once a day is typed in full, so Enter adds the task', async () => {
      await typeInAddTaskBar('Anna @tomorrow');
      expect(getChoice(TOMORROW).isSet).toBeTrue();
      expect(service.markedChoice()).toBeNull();
    });

    it('marks nothing either if the day could not be read', () => {
      const text = 'Anna @tomorrow';
      stateService.updateInputTxt(text);
      service.onTextInput(text, text.length);

      expect(getChoice(TOMORROW).isSet).toBeFalse();
      expect(service.markedChoice()).toBeNull();
    });

    it('goes on to the times after a day', async () => {
      await typeInAddTaskBar('Anna @tomorrow ');
      service.moveMark(1);
      expect(service.markedChoice()?.id).toBe('09:00');

      await typeInAddTaskBar('Anna @tomorrow 3');
      expect(service.markedChoice()?.id).toBe('15:00');
      service.moveMark(1);
      expect(service.markedChoice()?.id).toBe('03:00');
      service.moveMark(-1);

      await pick(service.markedChoice()!);
      expect(stateService.inputTxt()).toBe('Anna @tomorrow 3pm ');
      expect(stateService.state()).toEqual(
        jasmine.objectContaining({ date: TOMORROW, time: '15:00' }),
      );
      expect(service.view()).toBeNull();
    });

    it('takes a bare hour for the next one, not for one at night', async () => {
      await typeInAddTaskBar('Anna @3');
      expect(service.markedChoice()?.id).toBe('15:00');

      await pick(service.markedChoice()!);
      expect(stateService.state()).toEqual(
        jasmine.objectContaining({ date: TODAY, time: '15:00' }),
      );
    });

    it('replaces the day and keeps the time', async () => {
      await typeInAddTaskBar('Anna @tomorrow 3pm');

      await pick(getChoice(TODAY));

      expect(stateService.inputTxt()).toBe('Anna @today 3pm ');
    });

    it('offers only times for a recurrence', async () => {
      await typeInAddTaskBar('Anna @every f');
      expect(service.view()?.grid).toEqual([]);
      expect(service.markedChoice()?.typedAs).toBe('every friday');

      await pick(service.markedChoice()!);
      expect(service.view()?.grid.map(({ id }) => id)).toEqual([
        '12:00',
        '15:00',
        '18:00',
        '21:00',
        'OTHER_TIME',
      ]);
      await pick(getChoice('15:00'));
      expect(stateService.inputTxt()).toBe('Anna @every friday 3pm ');
      expect(stateService.state()).toEqual(
        jasmine.objectContaining({
          date: TODAY,
          time: '15:00',
          repeat: { type: 'PRESET', quickSetting: 'WEEKLY_CURRENT_WEEKDAY' },
        }),
      );
    });

    it('offers no recurrence for a deadline', async () => {
      await typeInAddTaskBar('Anna !every');
      expect(service.view()).toBeNull();
      await typeInAddTaskBar('Anna !tom');
      expect(service.markedChoice()?.id).toBe(TOMORROW);
    });

    it('closes when nothing fits, e.g. for a name', async () => {
      await typeInAddTaskBar('Mail @johanna');
      expect(service.view()).toBeNull();
    });

    it('takes a started date out of the title when the dialog sets another', async () => {
      await typeInAddTaskBar('Anna @tom');
      service.close();
      service.removeUnfinishedValue('due');
      expect(stateService.inputTxt()).toBe('Anna ');

      await typeInAddTaskBar('Anna @tomorrow');
      service.removeUnfinishedValue('due');
      expect(stateService.inputTxt()).toBe('Anna @tomorrow');
    });
  });

  // A pick only completes the text. If the parser does not understand it, the text
  // stays in the title and nothing is scheduled.
  describe('every choice for a typed date is parsed', () => {
    beforeEach(() => setup());

    const expectParsed = async (symbol: '@' | '!', typedAs: string): Promise<void> => {
      await typeInAddTaskBar(`Task ${symbol}${typedAs}`);
      const { cleanText, date, deadlineDate } = stateService.state();
      const day = symbol === '@' ? date : deadlineDate;
      expect(cleanText).withContext(typedAs).toBe('Task');
      expect(day && day >= TODAY)
        .withContext(`${typedAs} resolves to ${day}`)
        .toBeTrue();
    };

    for (const symbol of ['@', '!'] as const) {
      it(`after ${symbol}`, async () => {
        await typeInAddTaskBar(`Task ${symbol}`);
        for (const { id, dialog, typedAs } of getChoices()) {
          if (!dialog) {
            await expectParsed(symbol, typedAs!);
            const { date, time, deadlineDate, deadlineTime } = stateService.state();
            expect(symbol === '@' ? [date, time] : [deadlineDate, deadlineTime])
              .withContext(typedAs!)
              .toContain(id);
          }
        }
        for (const letter of 'abcdefghijklmnopqrstuvwxyz') {
          await typeInAddTaskBar(`Task ${symbol}${letter}`);
          for (const { typedAs } of service.view()?.list ?? []) {
            await expectParsed(symbol, typedAs!);
          }
        }
      });
    }

    it('including all recurrences', async () => {
      for (const phrase of REPEAT_SUGGESTIONS) {
        const start = phrase.slice(0, phrase.startsWith('every') ? 'every m'.length : 2);
        await typeInAddTaskBar(`Task @${start}`);
        expect(service.view()?.list.map(({ typedAs }) => typedAs)).toContain(phrase);
      }
    });
  });

  describe('typed project', () => {
    beforeEach(() => setup());

    it('completes the title, whatever it starts with', async () => {
      await typeInAddTaskBar('Anna +ope');
      expect(service.markedChoice()?.id).toBe('OPEN_SOURCE');
      await typeInAddTaskBar('Anna +sour');
      expect(service.markedChoice()?.id).toBe('OPEN_SOURCE');

      await pick(service.markedChoice()!);
      expect(stateService.inputTxt()).toBe('Anna +Open Source ');
      expect(stateService.state().projectId).toBe('OPEN_SOURCE');
      expect(service.view()).toBeNull();
    });

    it('marks nothing once the title is typed in full', async () => {
      await typeInAddTaskBar('Anna +work');
      expect(getChoice('WORK').isSet).toBeTrue();
      expect(service.markedChoice()).toBeNull();
    });

    it('completes the translated name of the Inbox, which is no title', async () => {
      await typeInAddTaskBar(`Anna +${T.G.INBOX_PROJECT_TITLE}`);
      await pick(service.markedChoice()!);
      expect(stateService.inputTxt()).toBe('Anna +Inbox ');
    });

    for (const title of ['Work', 'Work @home', 'Work 2h']) {
      it(`sets "${title}" directly, whose title does not stand for it`, async () => {
        const projects = TestBed.inject(ProjectService).listInTreeOrder;
        (projects as WritableSignal<Project[]>).set([
          ...TEST_PROJECTS,
          createProject({ id: 'OTHER', title }),
        ]);
        await typeInAddTaskBar('Anna +wor');

        expect(service.pick(getChoice('OTHER'))).toBeNull();
        expect(stateService.inputTxt()).toBe('Anna');
        expect(stateService.state().projectId).toBe('OTHER');
      });
    }
  });

  describe('typed tag', () => {
    beforeEach(() => setup());

    it('offers to make a new one', async () => {
      await typeInAddTaskBar('Anna #cal');
      expect(getChoices().map(({ id }) => id)).toEqual(['CALLS', 'NEW_TAG']);
      expect(service.markedChoice()?.id).toBe('CALLS');

      await pick(getChoice('NEW_TAG'));
      expect(stateService.inputTxt()).toBe('Anna #cal ');
      expect(stateService.state().newTagTitles).toEqual(['cal']);
    });

    it('marks nothing for a title without a match', async () => {
      await typeInAddTaskBar('Anna #groceries');
      expect(getChoices().map(({ id }) => id)).toEqual(['NEW_TAG']);
      expect(service.markedChoice()).toBeNull();
    });

    it('sets a tag directly if its title cannot be typed', async () => {
      await typeInAddTaskBar('Anna #c+');
      expect(service.markedChoice()?.id).toBe('CPP');

      expect(service.pick(service.markedChoice()!)).toBeNull();
      expect(stateService.inputTxt()).toBe('Anna ');
      expect(stateService.state().tagIds).toEqual([TEST_TAGS[2].id]);
    });
  });

  describe('close()', () => {
    beforeEach(() => setup());

    it('stays closed for the same value and opens for the next', async () => {
      await typeInAddTaskBar('Anna @tom');
      service.close();
      await typeInAddTaskBar('Anna @tomo');
      expect(service.view()).toBeNull();
      expect(service.markedChoice()).toBeNull();

      await typeInAddTaskBar('Anna @tomo #ca');
      expect(service.view()?.field).toBe('tags');
    });

    it('opens again for a value typed anew', async () => {
      await typeInAddTaskBar('Anna @tom');
      service.close();
      await typeInAddTaskBar('Anna ');
      await typeInAddTaskBar('Anna @');
      expect(service.view()?.field).toBe('due');
    });
  });

  describe('moveMark()', () => {
    beforeEach(() => setup());

    it('goes around, and starts at either end when nothing is marked', async () => {
      await typeInAddTaskBar('Anna @tomorrow');
      service.moveMark(-1);
      const last = service.markedChoice();
      expect(last?.id).toBe('18:00');
      service.moveMark(1);
      expect(service.markedChoice()?.id).toBe('09:00');
      service.moveMark(-1);
      expect(service.markedChoice()).toBe(last);
    });
  });
});

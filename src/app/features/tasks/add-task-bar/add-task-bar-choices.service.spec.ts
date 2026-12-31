import { TestBed } from '@angular/core/testing';
import { Store } from '@ngrx/store';
import { TranslateService } from '@ngx-translate/core';
import { WritableSignal } from '@angular/core';
import { DateService } from '../../../core/date/date.service';
import { DateTimeFormatService } from '../../../core/date-time-format/date-time-format.service';
import { INBOX_PROJECT } from '../../project/project.const';
import { Project } from '../../project/project.model';
import { ProjectService } from '../../project/project.service';
import { createProject } from '../../project/project.test-helper';
import { Section } from '../../section/section.model';
import { selectAllSections } from '../../section/store/section.selectors';
import { TaskReminderOptionId } from '../task.model';
import { AddTaskBarChoicesService } from './add-task-bar-choices.service';
import { AddTaskBarStateService } from './add-task-bar-state.service';
import { AddTaskBarChoice } from './add-task-bar.const';
import {
  ADD_TASK_BAR_TEST_NOW,
  provideAddTaskBar,
  TEST_SECTIONS,
  TEST_TAGS,
  typeInAddTaskBar,
} from './add-task-bar.test-helper';

const TODAY = '2026-10-02';
const TOMORROW = '2026-10-03';
const SUNDAY = '2026-10-04';

const M = 60 * 1000;

describe('AddTaskBarChoicesService', () => {
  let service: AddTaskBarChoicesService;
  let stateService: AddTaskBarStateService;

  const getLabels = (choices: AddTaskBarChoice[]): string[] =>
    choices.map(({ label }) => label);
  const getSet = (choices: AddTaskBarChoice[]): string[] =>
    choices.filter(({ isSet }) => isSet).map(({ id }) => id);
  const pick = (choices: AddTaskBarChoice[], id: string): void =>
    choices.find((choice) => choice.id === id)!.pick!();

  beforeEach(() => {
    sessionStorage.clear();
    jasmine.clock().install().mockDate(ADD_TASK_BAR_TEST_NOW);
    TestBed.configureTestingModule({ providers: provideAddTaskBar() });
    const translateService = TestBed.inject(TranslateService);
    translateService.setTranslation('en', {
      F: {
        TASK: {
          ADD_TASK_BAR: { TODAY: 'Today', TOMORROW: 'Tomorrow', OTHER_DAY: 'Other day' },
        },
        TASK_REPEAT: {
          F: {
            Q_CUSTOM: 'Custom',
            Q_DAILY: 'Every day',
            Q_EVERY_X_DAYS: 'Every {{count}} days',
            Q_EVERY_X_WEEKS: 'Every {{count}} weeks on {{weekdayStr}}',
          },
        },
      },
      G: { INBOX_PROJECT_TITLE: 'Posteingang' },
    });
    translateService.use('en');
    service = TestBed.inject(AddTaskBarChoicesService);
    stateService = TestBed.inject(AddTaskBarStateService);
  });

  afterEach(() => jasmine.clock().uninstall());

  describe('date labels', () => {
    it('names today, tomorrow and the days of the next week', () => {
      expect(service.getDayLabel(TODAY)).toBe('Today');
      expect(service.getDayLabel(TOMORROW)).toBe('Tomorrow');
      expect(service.getDayLabel(SUNDAY)).toBe('Sun 4');
      expect(service.getDayLabel('2026-10-08')).toBe('Thu 8');
      expect(service.getDayLabel('2026-10-09')).toBe('Oct 9');
      expect(service.getDayLabel('2026-10-01')).toBe('Oct 1');
    });

    it('counts from the logical day before the start of the next day', () => {
      jasmine.clock().mockDate(new Date(2026, 9, 3, 1, 0, 0));
      TestBed.inject(DateService).setStartOfNextDayDiff(4);

      expect(service.getDayLabel(TODAY)).toBe('Today');
      expect(service.getDayLabel(TOMORROW)).toBe('Tomorrow');
    });

    it('stays right on the days the clock changes', () => {
      jasmine.clock().mockDate(new Date(2026, 9, 24, 23, 30, 0));

      expect(service.getDayLabel('2026-10-25')).toBe('Tomorrow');
      expect(service.getDayLabel('2026-10-26')).toBe('Mon 26');
    });

    it('spells out names in the UI language under the ISO option (#8987)', () => {
      const formatService = TestBed.inject(DateTimeFormatService) as unknown as {
        currentLocale: WritableSignal<string>;
      };
      // The numeric locale is the sv sentinel then
      formatService.currentLocale.set('sv');

      expect(service.getDayLabel('2027-07-15')).toBe('Jul 15');
    });

    it('adds the time, which says enough for today', () => {
      expect(service.getDateLabel(TOMORROW, '15:30')).toBe('Tomorrow 3:30 PM');
      expect(service.getDateLabel(TODAY, '15:30')).toBe('3:30 PM');
      expect(service.getDateLabel(TODAY)).toBe('Today');
    });

    // #7802: a malformed time in the state crashed change detection
    it('copes with malformed times', () => {
      expect(service.getTimeLabel('13:30:00')).toBe('1:30 PM');
      expect(service.getTimeLabel('abc')).toBe('abc');
    });
  });

  describe('project', () => {
    const setProjects = (projects: Project[]): void =>
      (
        TestBed.inject(ProjectService) as unknown as {
          listInTreeOrder: WritableSignal<Project[]>;
        }
      ).listInTreeOrder.set(projects);

    it('translates the title of the inbox unless it was renamed', () => {
      expect(service.getProjectLabel(INBOX_PROJECT)).toBe('Posteingang');
      expect(service.getProjectLabel({ ...INBOX_PROJECT, title: 'My inbox' })).toBe(
        'My inbox',
      );
    });

    it('offers a project that is hidden from the menu (#8207)', () => {
      setProjects([createProject({ id: 'HIDDEN', title: 'H', isHiddenFromMenu: true })]);

      expect(service.getProjects().map(({ id }) => id)).toEqual(['HIDDEN']);
    });

    it('replaces a typed project', async () => {
      await typeInAddTaskBar('Fix it +Work now');
      expect(getSet(service.getProjects())).toEqual(['WORK']);

      pick(service.getProjects(), 'OPEN_SOURCE');
      await typeInAddTaskBar(stateService.inputTxt());

      expect(stateService.inputTxt()).toBe('Fix it now');
      expect(getSet(service.getProjects())).toEqual(['OPEN_SOURCE']);
    });
  });

  describe('sections', () => {
    it('offers those of the set project', async () => {
      expect(getLabels(service.getSections())).toEqual(['Home']);

      await typeInAddTaskBar('Anna +Work /design');
      expect(getLabels(service.getSections())).toEqual(['Design', 'Design Reviews']);
      expect(getSet(service.getSections())).toEqual(['DESIGN']);
    });

    it('leaves out those that their title does not stand for', () => {
      const section = (id: string, title: string): Section => ({
        ...TEST_SECTIONS[0],
        id,
        title,
      });
      const sections = TestBed.inject(Store).selectSignal(selectAllSections);
      (sections as unknown as WritableSignal<Section[]>).set([
        section('FIRST', 'Later'),
        // The short syntax finds the first of the two
        section('SECOND', 'later'),
        // "//" and "/ " are plain text
        section('SLASH', '/etc'),
        section('SPACE', ' Padded'),
        section('EMPTY', ''),
      ]);

      expect(service.getSections().map(({ id }) => id)).toEqual(['FIRST']);
    });
  });

  describe('days and times', () => {
    it('offers the next seven days, and the dialog for others', () => {
      const days = service.getDays('due');

      expect(getLabels(days)).toEqual([
        'Today',
        'Tomorrow',
        'Sun 4',
        'Mon 5',
        'Tue 6',
        'Wed 7',
        'Thu 8',
        'Other day',
      ]);
      expect(days.at(-1)?.dialog).toBe('due');
      expect(service.getDays('deadline').at(-1)?.dialog).toBe('deadline');
    });

    it('shows a day further away in place of "Other day"', () => {
      stateService.updateDate('2026-12-31');

      expect(service.getDays('due').at(-1)).toEqual(
        jasmine.objectContaining({ label: 'Dec 31', isSet: true, dialog: 'due' }),
      );
    });

    it('leaves out times that have passed', () => {
      const getIds = (): string[] => service.getTimes('due').map(({ id }) => id);

      expect(getIds()).toEqual(['09:00', '12:00', '15:00', '18:00', 'OTHER_TIME']);
      stateService.updateDate(TODAY);
      expect(getIds()).toEqual(['12:00', '15:00', '18:00', '21:00', 'OTHER_TIME']);
    });

    it('lists a set time between the others', () => {
      stateService.updateDate(TOMORROW, '14:15');
      const times = service.getTimes('due');

      expect(times.map(({ id }) => id)).toEqual([
        '09:00',
        '12:00',
        '14:15',
        '15:00',
        '18:00',
        'OTHER_TIME',
      ]);
      expect(getSet(times)).toEqual(['14:15']);
    });

    it('sets a day, then a time', () => {
      pick(service.getDays('due'), SUNDAY);
      expect(stateService.state()).toEqual(
        jasmine.objectContaining({ date: SUNDAY, time: null }),
      );

      pick(service.getTimes('due'), '15:00');
      expect(stateService.state()).toEqual(
        jasmine.objectContaining({ date: SUNDAY, time: '15:00' }),
      );
    });

    it('keeps time and reminder for another day', () => {
      stateService.updateDate(TOMORROW, '15:00');
      stateService.updateRemindOption(TaskReminderOptionId.m30);

      pick(service.getDays('due'), SUNDAY);

      expect(stateService.state()).toEqual(
        jasmine.objectContaining({
          date: SUNDAY,
          time: '15:00',
          remindOption: TaskReminderOptionId.m30,
        }),
      );
    });

    it('drops a time that has passed on the new day', () => {
      stateService.updateDate(TOMORROW, '09:00');

      pick(service.getDays('due'), TODAY);

      expect(stateService.state()).toEqual(
        jasmine.objectContaining({ date: TODAY, time: null, remindOption: null }),
      );
    });

    it('takes the next day a time comes when no day is set', () => {
      pick(service.getTimes('due'), '15:00');
      expect(stateService.state().date).toBe(TODAY);

      stateService.clearDate();
      pick(service.getTimes('due'), '09:00');
      expect(stateService.state()).toEqual(
        jasmine.objectContaining({ date: TOMORROW, time: '09:00' }),
      );
    });

    it('takes the set time off again', () => {
      stateService.updateDate(TOMORROW, '15:00');

      pick(service.getTimes('due'), '15:00');

      expect(stateService.state()).toEqual(
        jasmine.objectContaining({ date: TOMORROW, time: null }),
      );
    });

    it('sets a deadline without touching the date', () => {
      pick(service.getDays('deadline'), SUNDAY);
      pick(service.getTimes('deadline'), '15:00');

      expect(stateService.state()).toEqual(
        jasmine.objectContaining({
          date: null,
          deadlineDate: SUNDAY,
          deadlineTime: '15:00',
        }),
      );
    });
  });

  describe('tags', () => {
    it('adds and removes a tag', () => {
      pick(service.getTags(), 'CALLS');
      pick(service.getTags(), 'DEEP');
      expect(getSet(service.getTags())).toEqual(['CALLS', 'DEEP']);

      pick(service.getTags(), 'CALLS');
      expect(getSet(service.getTags())).toEqual(['DEEP']);
    });

    it('removes a tag that was both picked and typed', async () => {
      pick(service.getTags(), 'CALLS');
      await typeInAddTaskBar('Anna #calls today');

      service.removeTag(TEST_TAGS[0]);
      await typeInAddTaskBar(stateService.inputTxt());

      expect(stateService.inputTxt()).toBe('Anna today');
      expect(service.selectedTags()).toEqual([]);
    });
  });

  describe('estimate', () => {
    it('lists a typed estimate between the others', async () => {
      await typeInAddTaskBar('Anna 45m');

      expect(getLabels(service.getEstimates())).toEqual(
        jasmine.arrayWithExactContents([
          '5m',
          '10m',
          '15m',
          '30m',
          '45m',
          '1h',
          '2h',
          '3h',
          '4h',
          '8h',
        ]),
      );
      expect(getSet(service.getEstimates())).toEqual([`${45 * M}`]);
    });

    it('replaces a typed estimate and takes the set one off', async () => {
      await typeInAddTaskBar('Anna 45m');

      pick(service.getEstimates(), `${30 * M}`);
      expect(stateService.state().estimate).toBe(30 * M);
      expect(stateService.inputTxt()).toBe('Anna');

      pick(service.getEstimates(), `${30 * M}`);
      expect(stateService.state().estimate).toBeNull();
    });
  });

  describe('priority', () => {
    it('sets a level and takes it off again', () => {
      pick(service.getPriorities(), '3');
      expect(stateService.state().priority).toBe(3);
      expect(getSet(service.getPriorities())).toEqual(['3']);

      pick(service.getPriorities(), '3');
      expect(stateService.state().priority).toBeNull();
    });
  });

  describe('repeat', () => {
    it('labels an interval with its count', () => {
      stateService.updateRepeatSetting({
        type: 'INTERVAL',
        repeatCycle: 'DAILY',
        repeatEvery: 3,
      });

      expect(service.repeatLabel()).toBe('Every 3 days');
      expect(service.getRepeats()[0]).toEqual(
        jasmine.objectContaining({ label: 'Every 3 days', isSet: true }),
      );
    });

    it('names the weekday that a weekly interval recurs on', () => {
      stateService.updateDate(SUNDAY);
      stateService.updateRepeatSetting({
        type: 'INTERVAL',
        repeatCycle: 'WEEKLY',
        repeatEvery: 2,
      });

      expect(service.repeatLabel()).toBe('Every 2 weeks on Sunday');
    });

    it('sets a preset or the custom dialog, and takes it off again', () => {
      pick(service.getRepeats(), 'DAILY');
      expect(stateService.state().repeat).toEqual({
        type: 'PRESET',
        quickSetting: 'DAILY',
      });
      expect(service.repeatLabel()).toBe('Every day');

      pick(service.getRepeats(), 'CUSTOM');
      expect(stateService.state().repeat).toEqual({ type: 'DIALOG' });
      expect(service.repeatLabel()).toBe('Custom');

      pick(service.getRepeats(), 'CUSTOM');
      expect(stateService.state().repeat).toBeNull();
      expect(service.repeatLabel()).toBeNull();
    });
  });

  describe('clear()', () => {
    it('takes values out of the title too', async () => {
      await typeInAddTaskBar('Anna #calls @tomorrow 3pm !sunday 30m');
      expect(service.setFields()).toEqual([
        'project',
        'due',
        'tags',
        'estimate',
        'deadline',
      ]);

      service.clear('due');
      service.clear('tags');
      service.clear('estimate');
      service.clear('deadline');
      await typeInAddTaskBar(stateService.inputTxt());

      expect(stateService.inputTxt()).toBe('Anna');
      expect(service.setFields()).toEqual(['project']);
    });
  });

  describe('getExample()', () => {
    it('shows how to type what is set', () => {
      stateService.updateProjectId('OPEN_SOURCE');
      stateService.updateDate(SUNDAY, '15:30');
      stateService.updateEstimate(90 * M);
      stateService.updatePriority(2);
      stateService.updateTagIds(['DEEP']);

      expect(service.getExample('project')).toBe('+Open Source');
      expect(service.getExample('due')).toBe('@sunday 3:30pm');
      expect(service.getExample('estimate')).toBe('1h30m');
      expect(service.getExample('priority')).toBe('p2');
      expect(service.getExample('tags')).toBe('#deep work');
    });

    it('shows a likely value otherwise', () => {
      expect(service.getExample('due')).toBe('@tomorrow 3pm');
      expect(service.getExample('estimate')).toBe('30m');
      expect(service.getExample('priority')).toBe('p1');
      expect(service.getExample('repeat')).toBe('@every monday');
      expect(service.getExample('tags')).toBe('#calls');
    });
  });
});

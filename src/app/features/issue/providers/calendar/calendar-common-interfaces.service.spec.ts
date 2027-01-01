import { TestBed } from '@angular/core/testing';
import { CalendarCommonInterfacesService } from './calendar-common-interfaces.service';
import { CalendarIntegrationService } from '../../../calendar-integration/calendar-integration.service';
import { IssueProviderService } from '../../issue-provider.service';
import { HttpClientTestingModule } from '@angular/common/http/testing';
import { ICalIssueReduced } from './calendar.model';
import { getDbDateStr } from '../../../../util/get-db-date-str';
import { of } from 'rxjs';
import { Task } from '../../../tasks/task.model';
import { CalendarIntegrationEvent } from '../../../calendar-integration/calendar-integration.model';
import { IssueProviderCalendar } from '../../issue.model';
import { DEFAULT_CALENDAR_CFG } from './calendar.const';
import { RootState } from '../../../../root-store/root-state';
import { TaskSharedActions } from '../../../../root-store/meta/task-shared.actions';
import { createCombinedTaskSharedMetaReducer } from '../../../../root-store/meta/task-shared-meta-reducers/test-helpers';
import {
  createBaseState,
  createMockTask as createReducerTask,
} from '../../../../root-store/meta/task-shared-meta-reducers/test-utils';
import { TASK_FEATURE_NAME } from '../../../tasks/store/task.reducer';

describe('CalendarCommonInterfacesService', () => {
  let service: CalendarCommonInterfacesService;
  let calendarIntegrationServiceSpy: jasmine.SpyObj<CalendarIntegrationService>;
  let issueProviderServiceSpy: jasmine.SpyObj<IssueProviderService>;
  const createCalendarProvider = (
    overrides: Partial<IssueProviderCalendar> = {},
  ): IssueProviderCalendar => ({
    id: 'provider-1',
    issueProviderKey: 'ICAL',
    isEnabled: true,
    icalUrl: 'https://example.com/calendar.ics',
    checkUpdatesEvery: DEFAULT_CALENDAR_CFG.checkUpdatesEvery,
    showBannerBeforeThreshold: DEFAULT_CALENDAR_CFG.showBannerBeforeThreshold,
    isAutoImportForCurrentDay: DEFAULT_CALENDAR_CFG.isAutoImportForCurrentDay,
    isDisabledForWebApp: false,
    ...overrides,
  });

  beforeEach(() => {
    calendarIntegrationServiceSpy = jasmine.createSpyObj('CalendarIntegrationService', [
      'requestEventsForSchedule$',
    ]);
    issueProviderServiceSpy = jasmine.createSpyObj('IssueProviderService', [
      'getCfgOnce$',
    ]);

    TestBed.configureTestingModule({
      imports: [HttpClientTestingModule],
      providers: [
        CalendarCommonInterfacesService,
        {
          provide: CalendarIntegrationService,
          useValue: calendarIntegrationServiceSpy,
        },
        {
          provide: IssueProviderService,
          useValue: issueProviderServiceSpy,
        },
      ],
    });
    service = TestBed.inject(CalendarCommonInterfacesService);
  });

  describe('isEnabled', () => {
    it('should disable iCal providers marked as disabled for web app in browser tests', () => {
      expect(
        service.isEnabled(
          createCalendarProvider({
            isDisabledForWebApp: true,
          }),
        ),
      ).toBe(false);
    });

    it('should keep enabled iCal providers active when the platform disable flag is off', () => {
      expect(service.isEnabled(createCalendarProvider())).toBe(true);
    });
  });

  describe('getAddTaskData', () => {
    it('should use dueDay for all-day events', () => {
      const allDayEvent: ICalIssueReduced = {
        id: 'all-day-123',
        calProviderId: 'provider-1',
        title: 'All Day Task',
        description: 'Task description',
        start: new Date('2025-01-15T00:00:00Z').getTime(),
        duration: 0,
        isAllDay: true,
        issueProviderKey: 'ICAL',
      };

      const result = service.getAddTaskData(allDayEvent);

      expect(result.title).toBe('All Day Task');
      expect(result.dueDay).toBe(getDbDateStr(allDayEvent.start));
      expect(result.dueWithTime).toBeUndefined();
      expect(result.issueType).toBe('ICAL');
    });

    it('should use dueWithTime for timed events', () => {
      const timedEvent: ICalIssueReduced = {
        id: 'timed-123',
        calProviderId: 'provider-1',
        title: 'Timed Task',
        description: 'Task description',
        start: new Date('2025-01-15T14:30:00Z').getTime(),
        duration: 3600000, // 1 hour
        isAllDay: false,
        issueProviderKey: 'ICAL',
      };

      const result = service.getAddTaskData(timedEvent);

      expect(result.title).toBe('Timed Task');
      expect(result.dueWithTime).toBe(timedEvent.start);
      expect(result.dueDay).toBeUndefined();
      expect(result.timeEstimate).toBe(3600000);
    });

    it('should use dueWithTime when isAllDay is undefined', () => {
      const eventWithoutAllDayFlag: ICalIssueReduced = {
        id: 'event-123',
        calProviderId: 'provider-1',
        title: 'Regular Event',
        start: new Date('2025-01-15T10:00:00Z').getTime(),
        duration: 1800000, // 30 minutes
        issueProviderKey: 'ICAL',
      };

      const result = service.getAddTaskData(eventWithoutAllDayFlag);

      expect(result.dueWithTime).toBe(eventWithoutAllDayFlag.start);
      expect(result.dueDay).toBeUndefined();
    });

    it('should include common task properties for all-day events', () => {
      const allDayEvent: ICalIssueReduced = {
        id: 'all-day-456',
        calProviderId: 'provider-2',
        title: 'Meeting All Day',
        description: 'Important meeting',
        start: new Date('2025-02-20T00:00:00Z').getTime(),
        duration: 86400000, // 24 hours
        isAllDay: true,
        issueProviderKey: 'ICAL',
      };

      const result = service.getAddTaskData(allDayEvent);

      expect(result.issueId).toBe('all-day-456');
      expect(result.issueProviderId).toBe('provider-2');
      expect(result.issueType).toBe('ICAL');
      expect(result.notes).toBe('Important meeting');
      expect(result.timeEstimate).toBe(86400000);
      expect(result.issueWasUpdated).toBe(false);
      expect(result.issueLastUpdated).toBeDefined();
    });

    it('should handle empty description', () => {
      const eventWithoutDescription: ICalIssueReduced = {
        id: 'event-789',
        calProviderId: 'provider-1',
        title: 'No Description Event',
        start: new Date('2025-01-15T09:00:00Z').getTime(),
        duration: 3600000,
        isAllDay: true,
        issueProviderKey: 'ICAL',
      };

      const result = service.getAddTaskData(eventWithoutDescription);

      expect(result.notes).toBe('');
    });
    describe('getAddTaskDataForCfg (isImportEventStartAsDeadline)', () => {
      it('should map all-day events to deadlineDay', () => {
        const allDayEvent: ICalIssueReduced = {
          id: 'all-day-123',
          calProviderId: 'provider-1',
          title: 'All Day Task',
          description: 'Task description',
          start: new Date('2025-01-15T00:00:00Z').getTime(),
          duration: 0,
          isAllDay: true,
          issueProviderKey: 'ICAL',
        };

        const result = service.getAddTaskDataForCfg(
          allDayEvent,
          createCalendarProvider({ isImportEventStartAsDeadline: true }),
        );

        expect(result.deadlineDay).toBe(getDbDateStr(allDayEvent.start));
        expect(result.dueDay).toBeUndefined();
        expect(result.dueWithTime).toBeUndefined();
        expect(result.deadlineWithTime).toBeUndefined();
      });

      it('should map timed events to deadlineWithTime', () => {
        const timedEvent: ICalIssueReduced = {
          id: 'timed-123',
          calProviderId: 'provider-1',
          title: 'Timed Task',
          description: 'Task description',
          start: new Date('2025-01-15T14:30:00Z').getTime(),
          duration: 3600000,
          isAllDay: false,
          issueProviderKey: 'ICAL',
        };

        const result = service.getAddTaskDataForCfg(
          timedEvent,
          createCalendarProvider({ isImportEventStartAsDeadline: true }),
        );

        expect(result.deadlineWithTime).toBe(timedEvent.start);
        expect(result.deadlineDay).toBeUndefined();
        expect(result.dueDay).toBeUndefined();
        expect(result.dueWithTime).toBeUndefined();
      });

      it('should keep the default due mapping when the option is off', () => {
        const timedEvent: ICalIssueReduced = {
          id: 'timed-123',
          calProviderId: 'provider-1',
          title: 'Timed Task',
          start: new Date('2025-01-15T14:30:00Z').getTime(),
          duration: 3600000,
          isAllDay: false,
          issueProviderKey: 'ICAL',
        };

        const result = service.getAddTaskDataForCfg(timedEvent, createCalendarProvider());

        expect(result.dueWithTime).toBe(timedEvent.start);
        expect(result.deadlineWithTime).toBeUndefined();
      });
    });
  });

  describe('searchIssues', () => {
    it('should apply calendar regex filters', async () => {
      const mockCalendarCfg = {
        id: 'provider-1',
        isEnabled: true,
        icalUrl: 'https://example.com/calendar.ics',
        filterIncludeRegex: 'Meeting|Lunch',
        filterExcludeRegex: 'Lunch',
      };
      const calendarEvents: CalendarIntegrationEvent[] = [
        {
          id: 'meeting-event',
          calProviderId: 'provider-1',
          title: 'Team Meeting',
          start: new Date('2025-01-15T10:00:00Z').getTime(),
          duration: 3600000,
          issueProviderKey: 'ICAL',
        },
        {
          id: 'lunch-event',
          calProviderId: 'provider-1',
          title: 'Lunch',
          start: new Date('2025-01-15T12:00:00Z').getTime(),
          duration: 3600000,
          issueProviderKey: 'ICAL',
        },
        {
          id: 'focus-event',
          calProviderId: 'provider-1',
          title: 'Focus Block',
          start: new Date('2025-01-15T14:00:00Z').getTime(),
          duration: 3600000,
          issueProviderKey: 'ICAL',
        },
      ];
      issueProviderServiceSpy.getCfgOnce$.and.returnValue(of(mockCalendarCfg as any));
      calendarIntegrationServiceSpy.requestEventsForSchedule$.and.returnValue(
        of(calendarEvents),
      );

      const result = await service.searchIssues('', 'provider-1');

      expect(result.map((item) => item.title)).toEqual(['Team Meeting']);
      expect(result[0].issueData.id).toBe('meeting-event');
    });
  });

  describe('getFreshDataForIssueTask', () => {
    const mockCalendarCfg = {
      id: 'provider-1',
      isEnabled: true,
      icalUrl: 'https://example.com/calendar.ics',
    };

    const createMockTask = (overrides: Partial<Task> = {}): Task =>
      ({
        id: 'task-1',
        issueId: 'event-123',
        issueProviderId: 'provider-1',
        issueType: 'ICAL',
        title: 'Original Title',
        dueWithTime: new Date('2025-01-15T10:00:00Z').getTime(),
        timeEstimate: 3600000,
        ...overrides,
      }) as Task;

    const createMockCalendarEvent = (
      overrides: Partial<CalendarIntegrationEvent> = {},
    ): CalendarIntegrationEvent => ({
      id: 'event-123',
      calProviderId: 'provider-1',
      title: 'Original Title',
      start: new Date('2025-01-15T10:00:00Z').getTime(),
      duration: 3600000,
      issueProviderKey: 'ICAL',
      ...overrides,
    });

    it('should return null when task has no issueProviderId', async () => {
      const task = createMockTask({ issueProviderId: undefined });

      const result = await service.getFreshDataForIssueTask(task);

      expect(result).toBeNull();
    });

    it('should return null when task has no issueId', async () => {
      const task = createMockTask({ issueId: undefined });

      const result = await service.getFreshDataForIssueTask(task);

      expect(result).toBeNull();
    });

    it('should return null when provider config is not found', async () => {
      const task = createMockTask();
      issueProviderServiceSpy.getCfgOnce$.and.returnValue(of(null as any));

      const result = await service.getFreshDataForIssueTask(task);

      expect(result).toBeNull();
    });

    it('should return null when matching event is not found', async () => {
      const task = createMockTask();
      issueProviderServiceSpy.getCfgOnce$.and.returnValue(of(mockCalendarCfg as any));
      calendarIntegrationServiceSpy.requestEventsForSchedule$.and.returnValue(of([]));

      const result = await service.getFreshDataForIssueTask(task);

      expect(result).toBeNull();
    });

    it('should return null when event has no changes', async () => {
      const task = createMockTask();
      const calendarEvent = createMockCalendarEvent();
      issueProviderServiceSpy.getCfgOnce$.and.returnValue(of(mockCalendarCfg as any));
      calendarIntegrationServiceSpy.requestEventsForSchedule$.and.returnValue(
        of([calendarEvent]),
      );

      const result = await service.getFreshDataForIssueTask(task);

      expect(result).toBeNull();
    });

    it('does not include notes in a poll update for a rescheduled event', async () => {
      const task = createMockTask({ notes: 'Local meeting notes' });
      const calendarEvent = createMockCalendarEvent({
        start: new Date('2025-01-15T14:00:00Z').getTime(),
        description: 'Original feed description',
      });
      issueProviderServiceSpy.getCfgOnce$.and.returnValue(
        of(mockCalendarCfg as IssueProviderCalendar),
      );
      calendarIntegrationServiceSpy.requestEventsForSchedule$.and.returnValue(
        of([calendarEvent]),
      );

      const result = await service.getFreshDataForIssueTask(task);

      expect(result!.taskChanges.dueWithTime).toBe(calendarEvent.start);
      expect(Object.prototype.hasOwnProperty.call(result!.taskChanges, 'notes')).toBe(
        false,
      );
      expect(service.getAddTaskData(calendarEvent).notes).toBe(
        'Original feed description',
      );
    });

    it('should return taskChanges when event time changed', async () => {
      const task = createMockTask();
      const newStartTime = new Date('2025-01-15T14:00:00Z').getTime();
      const calendarEvent = createMockCalendarEvent({ start: newStartTime });
      issueProviderServiceSpy.getCfgOnce$.and.returnValue(of(mockCalendarCfg as any));
      calendarIntegrationServiceSpy.requestEventsForSchedule$.and.returnValue(
        of([calendarEvent]),
      );

      const result = await service.getFreshDataForIssueTask(task);

      expect(result).not.toBeNull();
      expect(result!.taskChanges.dueWithTime).toBe(newStartTime);
      expect(result!.taskChanges.issueWasUpdated).toBe(true);
      expect(result!.issueTitle).toBe('Original Title');
    });

    it('should return taskChanges when event title changed', async () => {
      const task = createMockTask();
      const calendarEvent = createMockCalendarEvent({ title: 'Updated Title' });
      issueProviderServiceSpy.getCfgOnce$.and.returnValue(of(mockCalendarCfg as any));
      calendarIntegrationServiceSpy.requestEventsForSchedule$.and.returnValue(
        of([calendarEvent]),
      );

      const result = await service.getFreshDataForIssueTask(task);

      expect(result).not.toBeNull();
      expect(result!.taskChanges.title).toBe('Updated Title');
      expect(result!.issueTitle).toBe('Updated Title');
    });

    it('should return taskChanges when event duration changed', async () => {
      const task = createMockTask();
      const newDuration = 7200000; // 2 hours
      const calendarEvent = createMockCalendarEvent({ duration: newDuration });
      issueProviderServiceSpy.getCfgOnce$.and.returnValue(of(mockCalendarCfg as any));
      calendarIntegrationServiceSpy.requestEventsForSchedule$.and.returnValue(
        of([calendarEvent]),
      );

      const result = await service.getFreshDataForIssueTask(task);

      expect(result).not.toBeNull();
      expect(result!.taskChanges.timeEstimate).toBe(newDuration);
    });

    it('should match event by legacy ID', async () => {
      const task = createMockTask({ issueId: 'legacy-event-id' });
      const calendarEvent = createMockCalendarEvent({
        id: 'new-event-id',
        legacyIds: ['legacy-event-id'],
        title: 'Updated Title',
      });
      issueProviderServiceSpy.getCfgOnce$.and.returnValue(of(mockCalendarCfg as any));
      calendarIntegrationServiceSpy.requestEventsForSchedule$.and.returnValue(
        of([calendarEvent]),
      );

      const result = await service.getFreshDataForIssueTask(task);

      expect(result).not.toBeNull();
      expect(result!.taskChanges.title).toBe('Updated Title');
    });

    it('should handle all-day event conversion correctly', async () => {
      const task = createMockTask({ dueWithTime: undefined, dueDay: '2025-01-15' });
      // Use midday (12:00) to ensure date is consistent across all timezones
      const eventStartTime = new Date('2025-01-16T12:00:00Z').getTime();
      const calendarEvent = createMockCalendarEvent({
        isAllDay: true,
        start: eventStartTime,
      });
      issueProviderServiceSpy.getCfgOnce$.and.returnValue(of(mockCalendarCfg as any));
      calendarIntegrationServiceSpy.requestEventsForSchedule$.and.returnValue(
        of([calendarEvent]),
      );

      const result = await service.getFreshDataForIssueTask(task);

      expect(result).not.toBeNull();
      expect(result!.taskChanges.dueDay).toBe(getDbDateStr(eventStartTime));
      expect(result!.taskChanges.dueWithTime).toBeUndefined();
    });
  });

  describe('getFreshDataForIssueTasks', () => {
    const mockCalendarCfg = {
      id: 'provider-1',
      isEnabled: true,
      icalUrl: 'https://example.com/calendar.ics',
    };

    it('should return empty array when no tasks have changes', async () => {
      const task = {
        id: 'task-1',
        issueId: 'event-123',
        issueProviderId: 'provider-1',
        issueType: 'ICAL',
        title: 'Same Title',
        dueWithTime: new Date('2025-01-15T10:00:00Z').getTime(),
        timeEstimate: 3600000,
      } as Task;

      const calendarEvent: CalendarIntegrationEvent = {
        id: 'event-123',
        calProviderId: 'provider-1',
        title: 'Same Title',
        start: new Date('2025-01-15T10:00:00Z').getTime(),
        duration: 3600000,
        issueProviderKey: 'ICAL',
      };

      issueProviderServiceSpy.getCfgOnce$.and.returnValue(of(mockCalendarCfg as any));
      calendarIntegrationServiceSpy.requestEventsForSchedule$.and.returnValue(
        of([calendarEvent]),
      );

      const result = await service.getFreshDataForIssueTasks([task]);

      expect(result).toEqual([]);
    });

    it('should return only tasks with changes', async () => {
      const task1 = {
        id: 'task-1',
        issueId: 'event-1',
        issueProviderId: 'provider-1',
        issueType: 'ICAL',
        title: 'Same Title',
        dueWithTime: new Date('2025-01-15T10:00:00Z').getTime(),
        timeEstimate: 3600000,
      } as Task;

      const task2 = {
        id: 'task-2',
        issueId: 'event-2',
        issueProviderId: 'provider-1',
        issueType: 'ICAL',
        title: 'Old Title',
        dueWithTime: new Date('2025-01-15T11:00:00Z').getTime(),
        timeEstimate: 3600000,
      } as Task;

      const calendarEvent1: CalendarIntegrationEvent = {
        id: 'event-1',
        calProviderId: 'provider-1',
        title: 'Same Title',
        start: new Date('2025-01-15T10:00:00Z').getTime(),
        duration: 3600000,
        issueProviderKey: 'ICAL',
      };

      const calendarEvent2: CalendarIntegrationEvent = {
        id: 'event-2',
        calProviderId: 'provider-1',
        title: 'New Title',
        start: new Date('2025-01-15T11:00:00Z').getTime(),
        duration: 3600000,
        issueProviderKey: 'ICAL',
      };

      issueProviderServiceSpy.getCfgOnce$.and.returnValue(of(mockCalendarCfg as any));
      calendarIntegrationServiceSpy.requestEventsForSchedule$.and.returnValue(
        of([calendarEvent1, calendarEvent2]),
      );

      const result = await service.getFreshDataForIssueTasks([task1, task2]);

      expect(result.length).toBe(1);
      expect(result[0].task.id).toBe('task-2');
      expect(result[0].taskChanges.title).toBe('New Title');
    });

    it('should batch tasks by provider to minimize calendar fetches', async () => {
      const mockCfgProvider1 = {
        id: 'provider-1',
        isEnabled: true,
        icalUrl: 'https://example.com/calendar1.ics',
      };
      const mockCfgProvider2 = {
        id: 'provider-2',
        isEnabled: true,
        icalUrl: 'https://example.com/calendar2.ics',
      };

      // Tasks from two different providers
      const task1 = {
        id: 'task-1',
        issueId: 'event-1',
        issueProviderId: 'provider-1',
        issueType: 'ICAL',
        title: 'Old Title 1',
        dueWithTime: new Date('2025-01-15T10:00:00Z').getTime(),
        timeEstimate: 3600000,
      } as Task;

      const task2 = {
        id: 'task-2',
        issueId: 'event-2',
        issueProviderId: 'provider-1',
        issueType: 'ICAL',
        title: 'Old Title 2',
        dueWithTime: new Date('2025-01-15T11:00:00Z').getTime(),
        timeEstimate: 3600000,
      } as Task;

      const task3 = {
        id: 'task-3',
        issueId: 'event-3',
        issueProviderId: 'provider-2',
        issueType: 'ICAL',
        title: 'Old Title 3',
        dueWithTime: new Date('2025-01-15T12:00:00Z').getTime(),
        timeEstimate: 3600000,
      } as Task;

      // Calendar events with updated titles
      const calendarEvent1: CalendarIntegrationEvent = {
        id: 'event-1',
        calProviderId: 'provider-1',
        title: 'New Title 1',
        start: new Date('2025-01-15T10:00:00Z').getTime(),
        duration: 3600000,
        issueProviderKey: 'ICAL',
      };

      const calendarEvent2: CalendarIntegrationEvent = {
        id: 'event-2',
        calProviderId: 'provider-1',
        title: 'New Title 2',
        start: new Date('2025-01-15T11:00:00Z').getTime(),
        duration: 3600000,
        issueProviderKey: 'ICAL',
      };

      const calendarEvent3: CalendarIntegrationEvent = {
        id: 'event-3',
        calProviderId: 'provider-2',
        title: 'New Title 3',
        start: new Date('2025-01-15T12:00:00Z').getTime(),
        duration: 3600000,
        issueProviderKey: 'ICAL',
      };

      // Setup spies to return different configs for different providers
      issueProviderServiceSpy.getCfgOnce$.and.callFake((providerId: string) => {
        if (providerId === 'provider-1') return of(mockCfgProvider1 as any);
        if (providerId === 'provider-2') return of(mockCfgProvider2 as any);
        return of(null as any);
      });

      // Setup calendar service to return events based on config
      calendarIntegrationServiceSpy.requestEventsForSchedule$.and.callFake((cfg: any) => {
        if (cfg.id === 'provider-1') return of([calendarEvent1, calendarEvent2]);
        if (cfg.id === 'provider-2') return of([calendarEvent3]);
        return of([]);
      });

      const result = await service.getFreshDataForIssueTasks([task1, task2, task3]);

      // Should return all 3 tasks with changes
      expect(result.length).toBe(3);

      // Verify batching: getCfgOnce$ should be called once per provider (not per task)
      expect(issueProviderServiceSpy.getCfgOnce$.calls.count()).toBe(2);

      // Verify batching: requestEventsForSchedule$ should be called once per provider
      expect(calendarIntegrationServiceSpy.requestEventsForSchedule$.calls.count()).toBe(
        2,
      );

      // Verify all tasks got their updates
      const task1Result = result.find((r) => r.task.id === 'task-1');
      const task2Result = result.find((r) => r.task.id === 'task-2');
      const task3Result = result.find((r) => r.task.id === 'task-3');

      expect(task1Result?.taskChanges.title).toBe('New Title 1');
      expect(task2Result?.taskChanges.title).toBe('New Title 2');
      expect(task3Result?.taskChanges.title).toBe('New Title 3');
    });

    it('should handle mixed scenarios: some providers fail, some succeed', async () => {
      const mockCfgProvider1 = {
        id: 'provider-1',
        isEnabled: true,
        icalUrl: 'https://example.com/calendar1.ics',
      };

      const task1 = {
        id: 'task-1',
        issueId: 'event-1',
        issueProviderId: 'provider-1',
        issueType: 'ICAL',
        title: 'Old Title',
        dueWithTime: new Date('2025-01-15T10:00:00Z').getTime(),
        timeEstimate: 3600000,
      } as Task;

      const task2 = {
        id: 'task-2',
        issueId: 'event-2',
        issueProviderId: 'provider-missing',
        issueType: 'ICAL',
        title: 'Old Title 2',
        dueWithTime: new Date('2025-01-15T11:00:00Z').getTime(),
        timeEstimate: 3600000,
      } as Task;

      const calendarEvent1: CalendarIntegrationEvent = {
        id: 'event-1',
        calProviderId: 'provider-1',
        title: 'New Title',
        start: new Date('2025-01-15T10:00:00Z').getTime(),
        duration: 3600000,
        issueProviderKey: 'ICAL',
      };

      issueProviderServiceSpy.getCfgOnce$.and.callFake((providerId: string) => {
        if (providerId === 'provider-1') return of(mockCfgProvider1 as any);
        return of(null as any); // Provider not found
      });

      calendarIntegrationServiceSpy.requestEventsForSchedule$.and.returnValue(
        of([calendarEvent1]),
      );

      const result = await service.getFreshDataForIssueTasks([task1, task2]);

      // Should only return the task from the working provider
      expect(result.length).toBe(1);
      expect(result[0].task.id).toBe('task-1');
      expect(result[0].taskChanges.title).toBe('New Title');
    });

    it('should skip tasks without issueProviderId or issueId', async () => {
      const taskWithoutProvider = {
        id: 'task-1',
        issueId: 'event-1',
        issueProviderId: undefined, // Missing provider
        issueType: 'ICAL',
        title: 'Task 1',
      } as Task;

      const taskWithoutIssueId = {
        id: 'task-2',
        issueId: undefined, // Missing issue ID
        issueProviderId: 'provider-1',
        issueType: 'ICAL',
        title: 'Task 2',
      } as Task;

      const result = await service.getFreshDataForIssueTasks([
        taskWithoutProvider,
        taskWithoutIssueId,
      ]);

      // Should return empty array since both tasks are invalid
      expect(result).toEqual([]);
      // Should not call any services
      expect(issueProviderServiceSpy.getCfgOnce$.calls.count()).toBe(0);
      expect(calendarIntegrationServiceSpy.requestEventsForSchedule$.calls.count()).toBe(
        0,
      );
    });

    it('should handle multiple changes in a single event', async () => {
      const task = {
        id: 'task-1',
        issueId: 'event-1',
        issueProviderId: 'provider-1',
        issueType: 'ICAL',
        title: 'Old Title',
        dueWithTime: new Date('2025-01-15T10:00:00Z').getTime(),
        timeEstimate: 3600000, // 1 hour
      } as Task;

      // Event with multiple changes: title, time, and duration
      const calendarEvent: CalendarIntegrationEvent = {
        id: 'event-1',
        calProviderId: 'provider-1',
        title: 'New Title',
        start: new Date('2025-01-16T14:00:00Z').getTime(), // Different day and time
        duration: 7200000, // 2 hours
        issueProviderKey: 'ICAL',
      };

      issueProviderServiceSpy.getCfgOnce$.and.returnValue(of(mockCalendarCfg as any));
      calendarIntegrationServiceSpy.requestEventsForSchedule$.and.returnValue(
        of([calendarEvent]),
      );

      const result = await service.getFreshDataForIssueTasks([task]);

      expect(result.length).toBe(1);
      expect(result[0].taskChanges.title).toBe('New Title');
      expect(result[0].taskChanges.dueWithTime).toBe(
        new Date('2025-01-16T14:00:00Z').getTime(),
      );
      expect(result[0].taskChanges.timeEstimate).toBe(7200000);
      expect(result[0].taskChanges.issueWasUpdated).toBe(true);
    });
    it('should update deadline fields on a poll', async () => {
      const task = {
        id: 'task-1',
        issueId: 'event-123',
        issueProviderId: 'provider-1',
        issueType: 'ICAL',
        title: 'Same Title',
        deadlineWithTime: new Date('2025-01-15T10:00:00Z').getTime(),
        timeEstimate: 3600000,
      } as Task;

      const calendarEvent: CalendarIntegrationEvent = {
        id: 'event-123',
        calProviderId: 'provider-1',
        title: 'Same Title',
        start: new Date('2025-01-15T14:00:00Z').getTime(),
        duration: 3600000,
        issueProviderKey: 'ICAL',
      };

      issueProviderServiceSpy.getCfgOnce$.and.returnValue(
        of({ ...mockCalendarCfg, isImportEventStartAsDeadline: true } as any),
      );
      calendarIntegrationServiceSpy.requestEventsForSchedule$.and.returnValue(
        of([calendarEvent]),
      );

      const result = await service.getFreshDataForIssueTasks([task]);

      expect(result.length).toBe(1);
      expect(result[0].taskChanges.deadlineWithTime).toBe(calendarEvent.start);
      expect(result[0].taskChanges.dueWithTime).toBeUndefined();
      expect(result[0].taskChanges.dueDay).toBeUndefined();
    });

    it('should not report changes for a matching deadline', async () => {
      const task = {
        id: 'task-1',
        issueId: 'event-123',
        issueProviderId: 'provider-1',
        issueType: 'ICAL',
        title: 'Same Title',
        deadlineWithTime: new Date('2025-01-15T10:00:00Z').getTime(),
        timeEstimate: 3600000,
      } as Task;

      const calendarEvent: CalendarIntegrationEvent = {
        id: 'event-123',
        calProviderId: 'provider-1',
        title: 'Same Title',
        start: new Date('2025-01-15T10:00:00Z').getTime(),
        duration: 3600000,
        issueProviderKey: 'ICAL',
      };

      issueProviderServiceSpy.getCfgOnce$.and.returnValue(
        of({ ...mockCalendarCfg, isImportEventStartAsDeadline: true } as any),
      );
      calendarIntegrationServiceSpy.requestEventsForSchedule$.and.returnValue(
        of([calendarEvent]),
      );

      const result = await service.getFreshDataForIssueTasks([task]);

      expect(result).toEqual([]);
    });
  });

  // Polls the same feed repeatedly through the real reducer. Actions pass through
  // JSON like ops do, so this is also what every other device replays.
  describe('repeated polls of an unchanged feed', () => {
    const HOUR = 3600000;
    const at = (localDateTime: string): number => new Date(localDateTime).getTime();

    const pollRepeatedly = async (
      due: Partial<Task>,
      eventOverrides: Partial<CalendarIntegrationEvent>,
    ): Promise<{ changes: Partial<Task>[]; task: Task }> => {
      const reducer = createCombinedTaskSharedMetaReducer((state) => state);
      const base = createBaseState();
      let state: RootState = {
        ...base,
        [TASK_FEATURE_NAME]: {
          ...base[TASK_FEATURE_NAME],
          ids: ['task-1'],
          entities: {
            ['task-1']: createReducerTask({
              id: 'task-1',
              title: 'Event',
              issueId: 'event-1',
              issueProviderId: 'provider-1',
              issueType: 'ICAL',
              timeEstimate: HOUR,
              ...due,
            }),
          },
        },
      };
      issueProviderServiceSpy.getCfgOnce$.and.returnValue(of(createCalendarProvider()));
      calendarIntegrationServiceSpy.requestEventsForSchedule$.and.returnValue(
        of([
          {
            id: 'event-1',
            calProviderId: 'provider-1',
            title: 'Event',
            start: at('2025-01-15T00:00'),
            duration: HOUR,
            issueProviderKey: 'ICAL',
            ...eventOverrides,
          },
        ]),
      );

      const getTask = (): Task => state[TASK_FEATURE_NAME].entities['task-1'] as Task;
      const changes: Partial<Task>[] = [];
      for (let poll = 0; poll < 4; poll++) {
        for (const { taskChanges } of await service.getFreshDataForIssueTasks([
          getTask(),
        ])) {
          changes.push(taskChanges);
          const action = TaskSharedActions.updateTask({
            task: { id: 'task-1', changes: taskChanges },
          });
          state = reducer(state, JSON.parse(JSON.stringify(action)));
        }
      }
      return { changes, task: getTask() };
    };

    it("keeps a time the user set on an all-day event's own day", async () => {
      const dueWithTime = at('2025-01-15T14:00');

      const { changes, task } = await pollRepeatedly({ dueWithTime }, { isAllDay: true });

      expect(changes).toEqual([]);
      expect(task.dueWithTime).toBe(dueWithTime);
    });

    it('keeps a time the user set on a later day of a multi-day event', async () => {
      const dueWithTime = at('2025-01-17T23:30');

      const { task } = await pollRepeatedly(
        { dueWithTime },
        { isAllDay: true, duration: 3 * 24 * HOUR },
      );

      expect(task.dueWithTime).toBe(dueWithTime);
      expect(task.dueDay).toBeFalsy();
    });

    it('moves a task with a time after the last day of a multi-day event once', async () => {
      const { changes, task } = await pollRepeatedly(
        { dueWithTime: at('2025-01-18T00:00') },
        { isAllDay: true, duration: 3 * 24 * HOUR },
      );

      expect(changes.length).toBe(1);
      expect(task.dueDay).toBe('2025-01-15');
      expect(task.dueWithTime).toBeNull();
    });

    it('treats a null dueWithTime as no time', async () => {
      const { changes } = await pollRepeatedly(
        { dueDay: '2025-01-15', dueWithTime: null },
        { isAllDay: true },
      );

      expect(changes).toEqual([]);
    });

    it('treats a null dueDay as no day', async () => {
      const start = at('2025-01-15T14:00');

      const { changes } = await pollRepeatedly(
        { dueDay: null, dueWithTime: start },
        { start },
      );

      expect(changes).toEqual([]);
    });

    it('moves a task with a time once when its all-day event moves to another day', async () => {
      const { changes, task } = await pollRepeatedly(
        { dueWithTime: at('2025-01-15T14:00') },
        { isAllDay: true, start: at('2025-01-16T00:00') },
      );

      expect(changes.length).toBe(1);
      expect(task.dueDay).toBe('2025-01-16');
      expect(task.dueWithTime).toBeNull();
    });

    it('moves a task without a time once, and does not write dueWithTime', async () => {
      const { changes, task } = await pollRepeatedly(
        { dueDay: '2025-01-15' },
        { isAllDay: true, start: at('2025-01-16T00:00') },
      );

      expect(changes.length).toBe(1);
      expect('dueWithTime' in changes[0]).toBeFalse();
      expect(task.dueDay).toBe('2025-01-16');
    });

    it('applies a timed event that became all-day once, keeping the time on the same day', async () => {
      const dueWithTime = at('2025-01-15T14:00');
      const ONE_DAY = 24 * HOUR;

      const { changes, task } = await pollRepeatedly(
        { dueWithTime },
        { isAllDay: true, duration: ONE_DAY },
      );

      expect(changes.length).toBe(1);
      expect(task.timeEstimate).toBe(ONE_DAY);
      expect(task.dueWithTime).toBe(dueWithTime);
      expect(task.dueDay).toBeFalsy();
    });

    it('applies a new title once without touching the time the user set', async () => {
      const dueWithTime = at('2025-01-15T14:00');

      const { changes, task } = await pollRepeatedly(
        { dueWithTime },
        { isAllDay: true, title: 'Renamed event' },
      );

      expect(changes.length).toBe(1);
      expect(task.title).toBe('Renamed event');
      expect(task.dueWithTime).toBe(dueWithTime);
      expect(task.dueDay).toBeFalsy();
    });

    it('applies an all-day event that became timed once', async () => {
      const start = at('2025-01-15T09:00');

      const { changes, task } = await pollRepeatedly({ dueDay: '2025-01-15' }, { start });

      expect(changes.length).toBe(1);
      expect(task.dueWithTime).toBe(start);
      expect(task.dueDay).toBeFalsy();
    });

    it('leaves a task alone that earlier polls gave both a day and a time', async () => {
      const dueWithTime = at('2025-01-15T14:00');

      const { changes } = await pollRepeatedly(
        { dueDay: '2025-01-15', dueWithTime },
        { isAllDay: true },
      );

      expect(changes).toEqual([]);
    });
  });

  describe('pollInterval', () => {
    it('should have a poll interval of 10 minutes', () => {
      expect(service.pollInterval).toBe(10 * 60 * 1000);
    });
  });
});

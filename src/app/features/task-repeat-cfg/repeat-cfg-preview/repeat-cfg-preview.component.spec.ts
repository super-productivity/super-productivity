import { Component, input, signal, WritableSignal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { MatDialog } from '@angular/material/dialog';
import { MAT_TOOLTIP_DEFAULT_OPTIONS } from '@angular/material/tooltip';
import { TranslateService } from '@ngx-translate/core';
import { DateTimeFormatService } from '../../../core/date-time-format/date-time-format.service';
import { GlobalTrackingIntervalService } from '../../../core/global-tracking-interval/global-tracking-interval.service';
import { DEFAULT_TASK_REPEAT_CFG, TaskRepeatCfg } from '../task-repeat-cfg.model';
import { RepeatCfgPreviewComponent } from './repeat-cfg-preview.component';
import { TagListComponent } from '../../tag/tag-list/tag-list.component';
import { RepeatCfgContextMenuComponent } from '../repeat-cfg-context-menu/repeat-cfg-context-menu.component';

@Component({ selector: 'tag-list', template: '' })
class TagListStubComponent {
  readonly task = input<unknown>();
}

@Component({ selector: 'repeat-cfg-context-menu', template: '' })
class RepeatCfgContextMenuStubComponent {
  readonly repeatCfg = input<unknown>();
  readonly triggerEl = input<unknown>();
  readonly targetDate = input<unknown>();
}

describe('RepeatCfgPreviewComponent', () => {
  let openDialog: jasmine.Spy;
  let todayDateStr: WritableSignal<string>;

  const createFixture = (
    changes: Partial<TaskRepeatCfg> = {},
    nextDay: string | null = null,
  ): ComponentFixture<RepeatCfgPreviewComponent> => {
    const fixture = TestBed.createComponent(RepeatCfgPreviewComponent);
    fixture.componentRef.setInput('repeatCfg', {
      ...DEFAULT_TASK_REPEAT_CFG,
      id: 'cfg',
      title: 'Daily',
      repeatCycle: 'DAILY',
      repeatEvery: 1,
      startDate: '2026-06-01',
      ...changes,
    });
    fixture.componentRef.setInput('nextDay', nextDay);
    fixture.detectChanges();
    return fixture;
  };

  const rowOf = (fixture: ComponentFixture<RepeatCfgPreviewComponent>): HTMLElement =>
    fixture.nativeElement.querySelector('div');

  const dateTextOf = (
    fixture: ComponentFixture<RepeatCfgPreviewComponent>,
  ): string | undefined =>
    fixture.nativeElement.querySelector('.date')?.textContent.replace(/\s+/g, ' ').trim();

  beforeEach(() => {
    openDialog = jasmine.createSpy('open');
    todayDateStr = signal('2026-12-31');
    TestBed.configureTestingModule({
      imports: [RepeatCfgPreviewComponent],
      providers: [
        { provide: MatDialog, useValue: { open: openDialog } },
        {
          provide: TranslateService,
          useValue: {
            instant: (key: string, params?: { date?: string }): string =>
              params?.date ? `${key} ${params.date}` : key,
          },
        },
        {
          provide: DateTimeFormatService,
          useValue: {
            currentLocale: (): string => 'en-US',
            monthDayLocale: (): string => 'en-US',
            textLocale: (): string => 'en-US',
          },
        },
        { provide: GlobalTrackingIntervalService, useValue: { todayDateStr } },
        // emulate a touch-only device so MatTooltip takes its touch path
        {
          provide: MAT_TOOLTIP_DEFAULT_OPTIONS,
          useValue: { detectHoverCapability: (): boolean => false },
        },
      ],
    }).overrideComponent(RepeatCfgPreviewComponent, {
      remove: { imports: [TagListComponent, RepeatCfgContextMenuComponent] },
      add: { imports: [TagListStubComponent, RepeatCfgContextMenuStubComponent] },
    });
  });

  it('does not block panning when a swipe starts on the row (#11100)', () => {
    expect(rowOf(createFixture()).style.touchAction).not.toBe('none');
  });

  it('shows the next day on the row', () => {
    const fixture = createFixture({}, '2099-06-10');
    expect(dateTextOf(fixture)).toBe('today 6/10/99');
    expect(fixture.componentInstance.tooltip()).toBe('SCHEDULE.NEXT 6/10/99');
  });

  it('shows no date when no next day can be named', () => {
    const fixture = createFixture();
    expect(dateTextOf(fixture)).toBeUndefined();
    expect(fixture.componentInstance.tooltip()).toBe('');
  });

  it('shows a paused series with its resume day, if it has one', () => {
    expect(dateTextOf(createFixture({ isPaused: true }))).toBe('pause');
    expect(dateTextOf(createFixture({ isPaused: true, resumeOnDay: '2099-06-20' }))).toBe(
      'pause 6/20/99',
    );
  });

  it('shows the resume day with its year in the tooltip', () => {
    const fixture = createFixture({ isPaused: true, resumeOnDay: '2099-06-20' });
    expect(fixture.componentInstance.tooltip()).toBe('F.TASK_REPEAT.RESUMES_ON 6/20/99');
  });

  it('drops the year from row and tooltip once that year has started', () => {
    const fixture = createFixture({}, '2027-01-10');
    expect(dateTextOf(fixture)).toBe('today 1/10/27');
    expect(fixture.componentInstance.tooltip()).toBe('SCHEDULE.NEXT 1/10/27');

    todayDateStr.set('2027-01-01');
    fixture.detectChanges();
    expect(dateTextOf(fixture)).toBe('today 1/10');
    expect(fixture.componentInstance.tooltip()).toBe('SCHEDULE.NEXT 1/10');
  });

  it('opens the dialog from the keyboard', () => {
    const row = rowOf(createFixture());
    expect(row.tabIndex).toBe(0);
    row.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    row.dispatchEvent(new KeyboardEvent('keydown', { key: ' ' }));
    expect(openDialog).toHaveBeenCalledTimes(2);
  });

  // so that both offer to finish, skip or separate the date shown on the row
  it('passes the next day to the dialog and the context menu', () => {
    const fixture = createFixture({}, '2099-06-10');
    fixture.componentInstance.editTaskRepeatCfg();
    expect(openDialog.calls.mostRecent().args[1].data.targetDate).toBe('2099-06-10');
    expect(
      fixture.debugElement
        .query(By.directive(RepeatCfgContextMenuStubComponent))
        .componentInstance.targetDate(),
    ).toBe('2099-06-10');
  });
});

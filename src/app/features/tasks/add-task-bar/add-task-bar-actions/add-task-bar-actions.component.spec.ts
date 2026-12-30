import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MatDialog, MatDialogRef } from '@angular/material/dialog';
import { TranslateService } from '@ngx-translate/core';
import { of } from 'rxjs';
import EN_TRANSLATIONS from '../../../../../assets/i18n/en.json';
import { ShortSyntaxConfig } from '../../../config/global-config.model';
import { DialogScheduleTaskComponent } from '../../../planner/dialog-schedule-task/dialog-schedule-task.component';
import { DialogDeadlineComponent } from '../../dialog-deadline/dialog-deadline.component';
import { TaskReminderOption, TaskReminderOptionId } from '../../task.model';
import { AddTaskBarPanelService } from '../add-task-bar-panel.service';
import { AddTaskBarStateService } from '../add-task-bar-state.service';
import {
  ADD_TASK_BAR_TEST_NOW,
  provideAddTaskBar,
  typeInAddTaskBar,
} from '../add-task-bar.test-helper';
import { AddTaskBarActionsComponent } from './add-task-bar-actions.component';

const TODAY = '2026-10-02';
const TOMORROW = '2026-10-03';

describe('AddTaskBarActionsComponent', () => {
  let fixture: ComponentFixture<AddTaskBarActionsComponent>;
  let component: AddTaskBarActionsComponent;
  let stateService: AddTaskBarStateService;
  let panel: AddTaskBarPanelService;
  let matDialog: jasmine.SpyObj<MatDialog>;
  let dialogRef: jasmine.SpyObj<MatDialogRef<unknown>>;
  let refocus: jasmine.Spy;

  const setup = (shortSyntaxCfg?: Partial<ShortSyntaxConfig>): void => {
    TestBed.configureTestingModule({
      imports: [AddTaskBarActionsComponent],
      providers: [
        ...provideAddTaskBar(shortSyntaxCfg),
        { provide: MatDialog, useValue: matDialog },
      ],
    });
    TestBed.inject(TranslateService).setTranslation('en', EN_TRANSLATIONS);
    TestBed.inject(TranslateService).use('en');
    stateService = TestBed.inject(AddTaskBarStateService);
    panel = TestBed.inject(AddTaskBarPanelService);

    fixture = TestBed.createComponent(AddTaskBarActionsComponent);
    fixture.nativeElement.style.width = '1200px';
    component = fixture.componentInstance;
    refocus = jasmine.createSpy('refocus');
    component.refocus.subscribe(refocus);
    fixture.detectChanges();
  };

  const getAll = (selector: string): HTMLElement[] =>
    Array.from(fixture.nativeElement.querySelectorAll(selector));
  const getBtn = (field: string): HTMLButtonElement | null =>
    fixture.nativeElement.querySelector(`[data-test="add-task-bar-${field}-btn"]`);
  const getTexts = (selector: string): string[] =>
    getAll(selector).map((el) => el.querySelector('.label')!.textContent!.trim());
  const getUnset = (): string[] =>
    getAll('.unset .action-btn').map((el) =>
      el.dataset['test']!.replace(/^add-task-bar-|-btn$/g, ''),
    );

  beforeEach(() => {
    sessionStorage.clear();
    jasmine.clock().install().mockDate(ADD_TASK_BAR_TEST_NOW);
    dialogRef = jasmine.createSpyObj('MatDialogRef', ['afterClosed']);
    dialogRef.afterClosed.and.returnValue(of(undefined));
    matDialog = jasmine.createSpyObj('MatDialog', ['open']);
    matDialog.open.and.returnValue(dialogRef);
  });

  afterEach(() => jasmine.clock().uninstall());

  describe('values and buttons', () => {
    beforeEach(() => setup());

    it('shows what is set first, then buttons for the rest', () => {
      stateService.updateProjectId('WORK');
      stateService.updateDate(TOMORROW, '15:00');
      stateService.updateTagIds(['DEEP']);
      stateService.updateNewTagTitles(['garden']);
      fixture.detectChanges();

      expect(getTexts('.set .action-btn')).toEqual([
        'Work',
        'Tomorrow 3:00 PM',
        'deep work',
        'garden',
      ]);
      expect(getAll('.new-tag').length).toBe(1);
      expect(getUnset()).toEqual(['estimate', 'priority', 'deadline', 'repeat']);
    });

    it('takes a value off again, also out of the title', async () => {
      await typeInAddTaskBar('Anna #calls #deep @tomorrow');
      fixture.detectChanges();
      const clearBtns = getAll('[data-test="add-task-bar-clear-tags-btn"]');
      expect(clearBtns.length).toBe(2);

      clearBtns[0].click();
      expect(stateService.inputTxt()).toBe('Anna #deep @tomorrow');
      getBtn('clear-due')!.click();
      expect(stateService.inputTxt()).toBe('Anna #deep');
      expect(stateService.state().date).toBeNull();
      expect(refocus).toHaveBeenCalledTimes(2);
    });

    it('has no button to clear the project', () => {
      stateService.updateProjectId('WORK');
      fixture.detectChanges();

      expect(getBtn('project')!.classList).toContain('has-value');
      expect(getBtn('clear-project')).toBeNull();
    });

    it('marks a deadline and shows the arrows of a priority', () => {
      stateService.updateDeadline(TODAY, '18:00');
      stateService.updatePriority(3);
      fixture.detectChanges();

      expect(getBtn('deadline')!.classList).toContain('deadline-chip');
      expect(getBtn('deadline')!.textContent).toContain('6:00 PM');
      expect(getBtn('priority')!.querySelector('task-priority-indicator')).not.toBeNull();
      getBtn('clear-priority')!.click();
      expect(stateService.state().priority).toBeNull();
    });

    it('leaves out what the caller hides, except for set tags and deadlines', () => {
      fixture.componentRef.setInput('isHideDueBtn', true);
      fixture.componentRef.setInput('isHideTagBtn', true);
      fixture.componentRef.setInput('isHideDeadlineBtn', true);
      stateService.updateDate(TODAY);
      fixture.detectChanges();
      expect(getTexts('.set .action-btn')).toEqual(['Inbox']);
      expect(getUnset()).toEqual(['estimate', 'priority', 'repeat']);

      stateService.updateTagIds(['CALLS']);
      stateService.updateDeadline(TODAY);
      fixture.detectChanges();
      expect(getTexts('.set .action-btn')).toEqual(['Inbox', 'calls', 'Today']);
    });

    it('shows that a closed note has text', () => {
      const noteClick = jasmine.createSpy('noteClick');
      component.noteClick.subscribe(noteClick);
      stateService.noteTxt.set('Ask about lunch');
      stateService.isNoteExpanded.set(true);
      fixture.detectChanges();
      expect(getTexts('.set .action-btn')).toEqual(['Inbox']);

      stateService.isNoteExpanded.set(false);
      fixture.detectChanges();
      expect(getTexts('.set .action-btn')).toEqual(['Inbox', 'Note']);
      getAll('.set .action-btn')[1].click();
      expect(noteClick).toHaveBeenCalledTimes(1);
    });
  });

  it('shows the symbols to type only while they work', () => {
    setup({ isEnableTag: false });
    expect(getBtn('due')!.querySelector('.symbol')!.textContent).toBe('@');
    expect(getBtn('tags')!.querySelector('.symbol')).toBeNull();
    expect(getBtn('tags')!.querySelector('mat-icon')).not.toBeNull();
  });

  describe('opening the panel', () => {
    let panelFocus: jasmine.Spy;

    beforeEach(() => {
      setup();
      panelFocus = jasmine.createSpy('panelFocus');
      component.panelFocus.subscribe(panelFocus);
    });

    it('toggles the choices of a field', () => {
      getBtn('due')!.dispatchEvent(new MouseEvent('click', { detail: 1 }));
      fixture.detectChanges();
      expect(panel.view()?.field).toBe('due');
      expect(getBtn('due')!.getAttribute('aria-expanded')).toBe('true');

      getBtn('due')!.dispatchEvent(new MouseEvent('click', { detail: 1 }));
      expect(panel.view()).toBeNull();
      expect(panelFocus).not.toHaveBeenCalled();
    });

    it('moves on to the choices when pressed with a key', () => {
      getBtn('due')!.dispatchEvent(new MouseEvent('click', { detail: 0 }));
      expect(panelFocus).toHaveBeenCalledTimes(1);

      getBtn('due')!.dispatchEvent(new MouseEvent('click', { detail: 0 }));
      expect(panelFocus).toHaveBeenCalledTimes(1);
    });

    it('leaves the focus in the title when pressed with a pointer', () => {
      const event = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
      getBtn('due')!.dispatchEvent(event);
      expect(event.defaultPrevented).toBeTrue();
    });
  });

  describe('fitting into the width', () => {
    const waitForResize = async (width: string): Promise<void> => {
      fixture.nativeElement.style.width = width;
      // Resize observers run after the layout of the next frame
      await new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      );
      fixture.detectChanges();
    };

    beforeEach(() => setup());

    it('moves buttons without room to "More"', async () => {
      expect(panel.hiddenFields()).toEqual([]);

      await waitForResize('260px');
      const hidden = panel.hiddenFields();
      expect(hidden.length).toBeGreaterThan(1);
      expect(getUnset().slice(-hidden.length)).toEqual(hidden);
      expect(getAll('.isCutOff').length).toBe(hidden.length);

      await waitForResize('1200px');
      expect(panel.hiddenFields()).toEqual([]);
    });

    it('checks again when a value takes up room', () => {
      fixture.nativeElement.style.width = '560px';
      fixture.detectChanges();
      stateService.updateNewTagTitles(['a new tag with a rather long title', 'another']);
      fixture.detectChanges();
      expect(panel.hiddenFields().length).toBeGreaterThan(1);
    });
  });

  describe('schedule dialog', () => {
    beforeEach(() => setup());

    const getData = (): Record<string, unknown> =>
      matDialog.open.calls.mostRecent().args[1]!.data as Record<string, unknown>;

    it('opens with the set date', () => {
      component.openScheduleDialog();
      expect(matDialog.open).toHaveBeenCalledWith(DialogScheduleTaskComponent, {
        data: { targetDay: undefined, targetTime: undefined, isSelectDueOnly: true },
      });

      stateService.updateDate(TOMORROW, '10:30');
      component.openScheduleDialog();
      expect(getData()).toEqual({
        targetDay: TOMORROW,
        targetTime: '10:30',
        isSelectDueOnly: true,
      });
    });

    // #11816: a repeat config holds at most 1h, so longer leads are not offered
    it('offers reminders up to 1 hour once a repeat is set', () => {
      stateService.updateRepeatSetting({ type: 'DIALOG' });
      component.openScheduleDialog();

      const options = getData()['reminderOptions'] as TaskReminderOption[];
      expect(options.map((o) => o.value)).toEqual([
        TaskReminderOptionId.DoNotRemind,
        TaskReminderOptionId.AtStart,
        TaskReminderOptionId.m5,
        TaskReminderOptionId.m10,
        TaskReminderOptionId.m15,
        TaskReminderOptionId.m30,
        TaskReminderOptionId.h1,
      ]);
    });

    it('sets the picked date, time and reminder instead of a typed one', async () => {
      await typeInAddTaskBar('Anna @tom');
      dialogRef.afterClosed.and.returnValue(
        of({
          date: new Date(2027, 2, 15, 0, 0, 0),
          time: '00:00',
          remindOption: TaskReminderOptionId.AtStart,
        }),
      );

      component.openScheduleDialog();

      expect(stateService.state()).toEqual(
        jasmine.objectContaining({
          date: '2027-03-15',
          time: '00:00',
          remindOption: TaskReminderOptionId.AtStart,
        }),
      );
      expect(stateService.inputTxt()).toBe('Anna');
      expect(refocus).toHaveBeenCalled();
    });

    it('changes nothing when cancelled', async () => {
      await typeInAddTaskBar('Anna @tom');
      stateService.updateDate(TOMORROW, '10:00');
      for (const result of [false, undefined, 'invalid', {}]) {
        dialogRef.afterClosed.and.returnValue(of(result));
        component.openScheduleDialog();
      }

      expect(stateService.state()).toEqual(
        jasmine.objectContaining({ date: TOMORROW, time: '10:00' }),
      );
      expect(stateService.inputTxt()).toBe('Anna @tom');
      expect(refocus).toHaveBeenCalledTimes(4);
    });

    it('tells while it is open, until the click that closed it is over', () => {
      const openChange = jasmine.createSpy('scheduleDialogOpenChange');
      component.scheduleDialogOpenChange.subscribe(openChange);

      component.openScheduleDialog();
      expect(openChange.calls.allArgs()).toEqual([[true]]);
      jasmine.clock().tick(1);
      expect(openChange.calls.allArgs()).toEqual([[true], [false]]);
    });
  });

  describe('deadline dialog', () => {
    beforeEach(() => setup());

    it('opens with the set deadline', () => {
      stateService.updateDeadline(TOMORROW, '09:15');
      stateService.updateDeadlineRemindOption(TaskReminderOptionId.m30);
      component.openDeadlineDialog();

      expect(matDialog.open).toHaveBeenCalledWith(DialogDeadlineComponent, {
        data: {
          targetDeadlineDay: TOMORROW,
          targetDeadlineTime: '09:15',
          targetDeadlineRemindOption: TaskReminderOptionId.m30,
          isSelectDeadlineOnly: true,
        },
      });
    });

    it('sets the picked deadline, or takes it off', () => {
      dialogRef.afterClosed.and.returnValue(of({ date: new Date(2027, 2, 15) }));
      component.openDeadlineDialog();
      expect(stateService.state().deadlineDate).toBe('2027-03-15');

      dialogRef.afterClosed.and.returnValue(of({ date: null }));
      component.openDeadlineDialog();
      expect(stateService.state().deadlineDate).toBeNull();
    });
  });
});

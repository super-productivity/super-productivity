import { NO_ERRORS_SCHEMA } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MatDialog } from '@angular/material/dialog';
import { provideTranslateService } from '@ngx-translate/core';
import { PlannerRepeatProjectionComponent } from './planner-repeat-projection.component';
import {
  DEFAULT_TASK_REPEAT_CFG,
  TaskRepeatCfg,
} from '../../task-repeat-cfg/task-repeat-cfg.model';
import { TagListComponent } from '../../tag/tag-list/tag-list.component';
import { RepeatCfgContextMenuComponent } from '../../task-repeat-cfg/repeat-cfg-context-menu/repeat-cfg-context-menu.component';
import { T } from '../../../t.const';
import { TaskRepeatCfgService } from '../../task-repeat-cfg/task-repeat-cfg.service';

describe('PlannerRepeatProjectionComponent', () => {
  let fixture: ComponentFixture<PlannerRepeatProjectionComponent>;
  let taskRepeatCfgService: jasmine.SpyObj<TaskRepeatCfgService>;

  const getTitle = (
    repeatCfg: Partial<TaskRepeatCfg>,
    dayDate = '2026-07-16',
  ): string => {
    fixture.componentRef.setInput('dayDate', dayDate);
    fixture.componentRef.setInput('repeatCfg', {
      ...DEFAULT_TASK_REPEAT_CFG,
      id: 'rc1',
      title: 'Water plants',
      ...repeatCfg,
    });
    fixture.detectChanges();
    return fixture.nativeElement.querySelector('div').title;
  };

  beforeEach(async () => {
    taskRepeatCfgService = jasmine.createSpyObj('TaskRepeatCfgService', [
      'completeTaskRepeatCfgInstance',
      'isInstanceCompletable',
    ]);
    taskRepeatCfgService.completeTaskRepeatCfgInstance.and.resolveTo();
    taskRepeatCfgService.isInstanceCompletable.and.returnValue(true);
    await TestBed.configureTestingModule({
      imports: [PlannerRepeatProjectionComponent],
      providers: [
        provideTranslateService(),
        { provide: MatDialog, useValue: { open: jasmine.createSpy('open') } },
        { provide: TaskRepeatCfgService, useValue: taskRepeatCfgService },
      ],
    })
      // The chip list and the context menu need the whole store; the hover
      // text does not.
      .overrideComponent(PlannerRepeatProjectionComponent, {
        remove: { imports: [TagListComponent, RepeatCfgContextMenuComponent] },
        add: { schemas: [NO_ERRORS_SCHEMA] },
      })
      .compileComponents();
    fixture = TestBed.createComponent(PlannerRepeatProjectionComponent);
  });

  // No translations are loaded, so instant() returns the key.
  it('says on hover that clicking edits the repeated task', () => {
    expect(getTitle({})).toBe(T.F.PLANNER.EDIT_REPEATED_TASK);
  });

  it('leaves the hint out for a series that is not completable', () => {
    taskRepeatCfgService.isInstanceCompletable.and.returnValue(false);
    expect(getTitle({ repeatFromCompletionDate: true })).toBe(
      T.F.PLANNER.EDIT_REPEATED_TASK,
    );
  });

  it('leaves the hint out for today, which cannot become a separate task', () => {
    taskRepeatCfgService.isInstanceCompletable.and.returnValue(false);
    expect(getTitle({}, '2026-07-15')).toBe(T.F.PLANNER.EDIT_REPEATED_TASK);
  });

  it('completes a future occurrence through the shared repeat-series action', async () => {
    getTitle({});
    const doneToggle = fixture.nativeElement.querySelector('done-toggle') as HTMLElement;

    expect(doneToggle).not.toBeNull();
    doneToggle.click();
    await fixture.whenStable();

    expect(taskRepeatCfgService.completeTaskRepeatCfgInstance).toHaveBeenCalledOnceWith(
      'rc1',
      '2026-07-16',
    );
  });

  it('keeps the recurring icon when the occurrence cannot be completed', () => {
    taskRepeatCfgService.isInstanceCompletable.and.returnValue(false);
    getTitle({ repeatFromCompletionDate: true });

    expect(fixture.nativeElement.querySelector('done-toggle')).toBeNull();
    expect(fixture.nativeElement.querySelector('mat-icon')?.textContent).toContain(
      'repeat',
    );
    expect(taskRepeatCfgService.completeTaskRepeatCfgInstance).not.toHaveBeenCalled();
  });
});

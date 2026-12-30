import { Component, ElementRef, signal, viewChild } from '@angular/core';
import { ComponentFixture, TestBed, fakeAsync, flush } from '@angular/core/testing';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { MatDialog } from '@angular/material/dialog';
import { provideTranslateService, TranslateService } from '@ngx-translate/core';
import { of } from 'rxjs';
import { RepeatCfgContextMenuComponent } from './repeat-cfg-context-menu.component';
import { TaskRepeatCfgService } from '../task-repeat-cfg.service';
import { TaskRepeatCfgWriteService } from '../task-repeat-cfg-write.service';
import { DateService } from '../../../core/date/date.service';
import { DEFAULT_TASK_REPEAT_CFG, TaskRepeatCfg } from '../task-repeat-cfg.model';
import { DialogEditTaskRepeatCfgComponent } from '../dialog-edit-task-repeat-cfg/dialog-edit-task-repeat-cfg.component';
import { DialogConfirmComponent } from '../../../ui/dialog-confirm/dialog-confirm.component';
import { DateTimeFormatService } from '../../../core/date-time-format/date-time-format.service';
import { ProjectService } from '../../project/project.service';
import { DEFAULT_PROJECT } from '../../project/project.const';
import { Project } from '../../project/project.model';
import { MenuTreeService } from '../../menu-tree/menu-tree.service';
import { TaskMoveToProjectService } from '../../tasks/task-move-to-project.service';

@Component({
  standalone: true,
  imports: [RepeatCfgContextMenuComponent],
  template: `
    <div #row>row</div>
    <repeat-cfg-context-menu
      [repeatCfg]="repeatCfg"
      [triggerEl]="row"
      [targetDate]="targetDate"
    ></repeat-cfg-context-menu>
  `,
})
class HostComponent {
  targetDate: string | undefined = undefined;
  readonly rowRef = viewChild.required<ElementRef<HTMLElement>>('row');
  repeatCfg: TaskRepeatCfg = {
    ...DEFAULT_TASK_REPEAT_CFG,
    id: 'cfg1',
    title: 'Water plants',
  } as TaskRepeatCfg;
}

const menuItemLabels = (): string[] =>
  Array.from(document.querySelectorAll('.mat-mdc-menu-panel [mat-menu-item]')).map(
    (el) => el.textContent?.trim() ?? '',
  );

const clickMenuItem = (label: string): void => {
  const item = Array.from(
    document.querySelectorAll<HTMLElement>('.mat-mdc-menu-panel [mat-menu-item]'),
  ).find((el) => el.textContent?.trim() === label);
  if (!item) {
    throw new Error(`No menu item "${label}" in: ${menuItemLabels().join(', ')}`);
  }
  item.click();
};

describe('RepeatCfgContextMenuComponent', () => {
  let fixture: ComponentFixture<HostComponent>;
  let matDialog: jasmine.SpyObj<MatDialog>;
  let repeatCfgService: jasmine.SpyObj<TaskRepeatCfgService>;
  let writeService: jasmine.SpyObj<TaskRepeatCfgWriteService>;
  let moveToProjectService: jasmine.SpyObj<TaskMoveToProjectService>;
  let projectsSignal: ReturnType<typeof signal<Project[]>>;

  const project = (id: string, title: string): Project => ({
    ...DEFAULT_PROJECT,
    id,
    title,
  });

  const openMenu = (): void => {
    fixture.componentInstance
      .rowRef()
      .nativeElement.dispatchEvent(
        new MouseEvent('contextmenu', { bubbles: true, cancelable: true }),
      );
    fixture.detectChanges();
  };

  const createHost = (cfg: Partial<TaskRepeatCfg> = {}, targetDate?: string): void => {
    fixture = TestBed.createComponent(HostComponent);
    fixture.componentInstance.targetDate = targetDate;
    fixture.componentInstance.repeatCfg = {
      ...fixture.componentInstance.repeatCfg,
      ...cfg,
    };
    fixture.detectChanges();
  };

  beforeEach(() => {
    matDialog = jasmine.createSpyObj('MatDialog', ['open']);
    repeatCfgService = jasmine.createSpyObj('TaskRepeatCfgService', [
      'deleteTaskRepeatCfgWithDialog',
      'deleteTaskRepeatCfgInstance',
      'detachTaskRepeatCfgInstance',
      'completeTaskRepeatCfgInstance',
      'isInstanceCompletable',
    ]);
    repeatCfgService.completeTaskRepeatCfgInstance.and.resolveTo();
    repeatCfgService.isInstanceCompletable.and.returnValue(true);
    repeatCfgService.detachTaskRepeatCfgInstance.and.resolveTo();
    writeService = jasmine.createSpyObj('TaskRepeatCfgWriteService', ['update']);
    writeService.update.and.resolveTo({ ok: true, value: undefined });
    moveToProjectService = jasmine.createSpyObj('TaskMoveToProjectService', [
      'moveRepeatCfgToProject',
    ]);
    moveToProjectService.moveRepeatCfgToProject.and.resolveTo(true);
    projectsSignal = signal<Project[]>([]);

    TestBed.configureTestingModule({
      imports: [HostComponent, NoopAnimationsModule],
      providers: [
        provideTranslateService(),
        { provide: MatDialog, useValue: matDialog },
        { provide: TaskRepeatCfgService, useValue: repeatCfgService },
        { provide: TaskRepeatCfgWriteService, useValue: writeService },
        { provide: ProjectService, useValue: { listInTreeOrder: projectsSignal } },
        {
          provide: MenuTreeService,
          useValue: { projectFolderMap: signal(new Map<string, string>()) },
        },
        { provide: TaskMoveToProjectService, useValue: moveToProjectService },
        {
          provide: DateService,
          useValue: {
            todayStr: () => '2026-12-18',
            getLogicalTodayDate: () => new Date(2026, 11, 18),
          },
        },
        {
          provide: DateTimeFormatService,
          useValue: { currentLocale: () => 'en-US', monthDayLocale: () => 'en-US' },
        },
      ],
    });
    const translate = TestBed.inject(TranslateService);
    translate.setTranslation('en', {
      F: {
        TASK_REPEAT: {
          F: {
            COMPLETE_FOR_DATE: 'Mark {{date}} done',
            SKIP_FOR_DATE: 'Skip for {{date}}',
            DETACH_FOR_DATE: 'Separate task for {{date}}',
          },
        },
      },
    });
    translate.use('en');
  });

  afterEach(() => {
    document.querySelectorAll('.cdk-overlay-container').forEach((el) => el.remove());
  });

  it('opens on right-click with edit, pause and delete for a running series', () => {
    createHost();
    openMenu();
    expect(menuItemLabels()).toEqual([
      'edit G.EDIT',
      'pause F.TASK_REPEAT.PAUSE',
      'delete_forever G.DELETE',
    ]);
  });

  it('offers resume instead of pause for a paused series', () => {
    createHost({ isPaused: true });
    openMenu();
    expect(menuItemLabels()).toContain('play_arrow F.TASK_REPEAT.RESUME');
    expect(menuItemLabels()).not.toContain('pause F.TASK_REPEAT.PAUSE');
  });

  it('offers pause for a series whose pause ended yesterday', () => {
    createHost({ isPaused: true, resumeOnDay: '2026-12-17' });
    openMenu();
    expect(menuItemLabels()).toContain('pause F.TASK_REPEAT.PAUSE');
  });

  it('pauses the series until resumed by hand', fakeAsync(() => {
    createHost();
    openMenu();
    clickMenuItem('pause F.TASK_REPEAT.PAUSE');
    flush();
    expect(writeService.update).toHaveBeenCalledOnceWith('cfg1', { isPaused: true });
  }));

  it('resumes a paused series', fakeAsync(() => {
    createHost({ isPaused: true, resumeOnDay: '2027-01-05' });
    openMenu();
    clickMenuItem('play_arrow F.TASK_REPEAT.RESUME');
    flush();
    expect(writeService.update).toHaveBeenCalledOnceWith('cfg1', { isPaused: false });
  }));

  it('asks before deleting the series', fakeAsync(() => {
    createHost();
    openMenu();
    clickMenuItem('delete_forever G.DELETE');
    flush();
    expect(repeatCfgService.deleteTaskRepeatCfgWithDialog).toHaveBeenCalledOnceWith(
      'cfg1',
    );
  }));

  it('opens the edit dialog for the series and day', fakeAsync(() => {
    createHost({}, '2026-12-20');
    openMenu();
    clickMenuItem('edit G.EDIT');
    flush();
    expect(matDialog.open).toHaveBeenCalledOnceWith(DialogEditTaskRepeatCfgComponent, {
      restoreFocus: false,
      data: {
        repeatCfg: fixture.componentInstance.repeatCfg,
        targetDate: '2026-12-20',
      },
    });
  }));

  describe('for a day of the series', () => {
    // Day actions first and set apart, so "Delete" can't be read as "this day".
    it('offers to finish, skip or separate a future day, above the series actions', () => {
      createHost({}, '2026-12-20');
      openMenu();
      expect(menuItemLabels()).toEqual([
        'check Mark 12/20 done',
        'event_busy Skip for 12/20',
        'call_split Separate task for 12/20',
        'edit G.EDIT',
        'pause F.TASK_REPEAT.PAUSE',
        'delete_forever G.DELETE',
      ]);
      // document order of items and dividers
      const entries = Array.from(
        document.querySelectorAll(
          '.mat-mdc-menu-panel [mat-menu-item], .mat-mdc-menu-panel mat-divider',
        ),
      ).map((el) => el.tagName.toLowerCase());
      expect(entries).toEqual([
        'button',
        'button',
        'button',
        'mat-divider',
        'button',
        'button',
        'button',
      ]);
    });

    it('names the year of a day outside the current one', () => {
      // A wall clock in another year than the app's today proves it isn't used.
      jasmine.clock().install();
      jasmine.clock().mockDate(new Date(2027, 0, 1, 2, 0));
      createHost({}, '2027-01-05');
      openMenu();
      jasmine.clock().uninstall();
      expect(menuItemLabels().slice(0, 3)).toEqual([
        'check Mark 1/5/27 done',
        'event_busy Skip for 1/5/27',
        'call_split Separate task for 1/5/27',
      ]);
    });

    it('offers none of them for today, which already has its task', () => {
      createHost({}, '2026-12-18');
      openMenu();
      expect(menuItemLabels()).toEqual([
        'edit G.EDIT',
        'pause F.TASK_REPEAT.PAUSE',
        'delete_forever G.DELETE',
      ]);
      expect(document.querySelector('.mat-mdc-menu-panel mat-divider')).toBeNull();
    });

    it('offers no separate task when repeating from the completion date', () => {
      createHost({ repeatFromCompletionDate: true }, '2026-12-20');
      openMenu();
      expect(menuItemLabels()).toContain('event_busy Skip for 12/20');
      expect(menuItemLabels()).not.toContain('call_split Separate task for 12/20');
    });

    it('finishes the day without asking', fakeAsync(() => {
      createHost({}, '2026-12-20');
      openMenu();
      clickMenuItem('check Mark 12/20 done');
      flush();
      expect(repeatCfgService.completeTaskRepeatCfgInstance).toHaveBeenCalledOnceWith(
        'cfg1',
        '2026-12-20',
      );
    }));

    it('does not offer to finish a day that cannot be finished early', () => {
      repeatCfgService.isInstanceCompletable.and.returnValue(false);
      createHost({}, '2026-12-20');
      openMenu();
      expect(menuItemLabels()).not.toContain('check Mark 12/20 done');
      expect(menuItemLabels()).toContain('event_busy Skip for 12/20');
    });

    it('skips the day after the user confirms', fakeAsync(() => {
      matDialog.open.and.returnValue({ afterClosed: () => of(true) } as never);
      createHost({}, '2026-12-20');
      openMenu();
      clickMenuItem('event_busy Skip for 12/20');
      flush();
      expect(matDialog.open).toHaveBeenCalledOnceWith(DialogConfirmComponent, {
        restoreFocus: false,
        data: {
          message: 'F.TASK_REPEAT.D_SKIP_INSTANCE.MSG',
          translateParams: { date: '12/20/2026' },
          okTxt: 'F.TASK_REPEAT.D_SKIP_INSTANCE.OK',
        },
      });
      expect(repeatCfgService.deleteTaskRepeatCfgInstance).toHaveBeenCalledOnceWith(
        'cfg1',
        '2026-12-20',
      );
    }));

    it('keeps the day when the user cancels the skip', fakeAsync(() => {
      matDialog.open.and.returnValue({ afterClosed: () => of(false) } as never);
      createHost({}, '2026-12-20');
      openMenu();
      clickMenuItem('event_busy Skip for 12/20');
      flush();
      expect(repeatCfgService.deleteTaskRepeatCfgInstance).not.toHaveBeenCalled();
    }));

    it('turns the day into a separate task', fakeAsync(() => {
      createHost({}, '2026-12-20');
      openMenu();
      clickMenuItem('call_split Separate task for 12/20');
      flush();
      expect(repeatCfgService.detachTaskRepeatCfgInstance).toHaveBeenCalledOnceWith(
        'cfg1',
        '2026-12-20',
      );
    }));
  });

  describe('move to project', () => {
    it('hides the move item when no other projects exist', () => {
      projectsSignal.set([project('p1', 'Inbox')]);
      createHost({ projectId: 'p1' });
      openMenu();
      expect(menuItemLabels()).toEqual([
        'edit G.EDIT',
        'pause F.TASK_REPEAT.PAUSE',
        'delete_forever G.DELETE',
      ]);
    });

    it('shows Move to project and lists only other projects when projectId is set', fakeAsync(() => {
      projectsSignal.set([project('p1', 'Inbox'), project('p2', 'Work')]);
      createHost({ projectId: 'p1' });
      openMenu();
      expect(menuItemLabels()).toContain('forward F.TASK.CMP.MOVE_TO_OTHER_PROJECT');

      clickMenuItem('forward F.TASK.CMP.MOVE_TO_OTHER_PROJECT');
      fixture.detectChanges();
      flush();
      const panels = document.querySelectorAll('.mat-mdc-menu-panel');
      const submenuItems = Array.from(
        panels[panels.length - 1].querySelectorAll('[mat-menu-item]'),
      ).map((el) => el.textContent?.trim() ?? '');
      expect(submenuItems).toEqual(['Work']);
    }));

    it('shows Add to a project and lists all projects when projectId is null', fakeAsync(() => {
      projectsSignal.set([project('p1', 'Inbox'), project('p2', 'Work')]);
      createHost({ projectId: null });
      openMenu();
      expect(menuItemLabels()).toContain('forward F.TASK.CMP.ADD_TO_PROJECT');

      clickMenuItem('forward F.TASK.CMP.ADD_TO_PROJECT');
      fixture.detectChanges();
      flush();
      const panels = document.querySelectorAll('.mat-mdc-menu-panel');
      const submenuItems = Array.from(
        panels[panels.length - 1].querySelectorAll('[mat-menu-item]'),
      ).map((el) => el.textContent?.trim() ?? '');
      expect(submenuItems).toEqual(['Inbox', 'Work']);
    }));

    it('moves the series when a target project is clicked', fakeAsync(() => {
      projectsSignal.set([project('p1', 'Inbox'), project('p2', 'Work')]);
      createHost({ projectId: 'p1' });
      openMenu();

      clickMenuItem('forward F.TASK.CMP.MOVE_TO_OTHER_PROJECT');
      fixture.detectChanges();
      flush();
      const panels = document.querySelectorAll('.mat-mdc-menu-panel');
      const workItem = Array.from(
        panels[panels.length - 1].querySelectorAll<HTMLElement>('[mat-menu-item]'),
      ).find((el) => el.textContent?.trim() === 'Work');
      expect(workItem).toBeDefined();
      workItem!.click();
      flush();

      expect(moveToProjectService.moveRepeatCfgToProject).toHaveBeenCalledOnceWith(
        'cfg1',
        'p2',
      );
    }));

    it('translates the default Inbox project title via ProjectTitlePipe', fakeAsync(() => {
      TestBed.inject(TranslateService).setTranslation(
        'en',
        { G: { INBOX_PROJECT_TITLE: 'Eingang' } },
        true,
      );
      projectsSignal.set([project('INBOX_PROJECT', 'Inbox'), project('p2', 'Work')]);
      createHost({ projectId: 'p2' });
      openMenu();

      clickMenuItem('forward F.TASK.CMP.MOVE_TO_OTHER_PROJECT');
      fixture.detectChanges();
      flush();
      const panels = document.querySelectorAll('.mat-mdc-menu-panel');
      const submenuItems = Array.from(
        panels[panels.length - 1].querySelectorAll('[mat-menu-item]'),
      ).map((el) => el.textContent?.trim() ?? '');
      expect(submenuItems).toEqual(['Eingang']);
    }));
  });
});

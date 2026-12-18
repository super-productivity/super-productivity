import { Component, ElementRef, viewChild } from '@angular/core';
import { ComponentFixture, TestBed, fakeAsync, flush } from '@angular/core/testing';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { MatDialog } from '@angular/material/dialog';
import { provideTranslateService } from '@ngx-translate/core';
import { RepeatCfgContextMenuComponent } from './repeat-cfg-context-menu.component';
import { TaskRepeatCfgService } from '../task-repeat-cfg.service';
import { TaskRepeatCfgWriteService } from '../task-repeat-cfg-write.service';
import { DateService } from '../../../core/date/date.service';
import { DEFAULT_TASK_REPEAT_CFG, TaskRepeatCfg } from '../task-repeat-cfg.model';
import { DialogEditTaskRepeatCfgComponent } from '../dialog-edit-task-repeat-cfg/dialog-edit-task-repeat-cfg.component';

@Component({
  standalone: true,
  imports: [RepeatCfgContextMenuComponent],
  template: `
    <div #row>row</div>
    <repeat-cfg-context-menu
      [repeatCfg]="repeatCfg"
      [triggerEl]="row"
      [targetDate]="'2026-12-20'"
    ></repeat-cfg-context-menu>
  `,
})
class HostComponent {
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

  const openMenu = (): void => {
    fixture.componentInstance
      .rowRef()
      .nativeElement.dispatchEvent(
        new MouseEvent('contextmenu', { bubbles: true, cancelable: true }),
      );
    fixture.detectChanges();
  };

  const createHost = (cfg: Partial<TaskRepeatCfg> = {}): void => {
    fixture = TestBed.createComponent(HostComponent);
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
    ]);
    writeService = jasmine.createSpyObj('TaskRepeatCfgWriteService', ['update']);
    writeService.update.and.resolveTo({ ok: true, value: undefined });

    TestBed.configureTestingModule({
      imports: [HostComponent, NoopAnimationsModule],
      providers: [
        provideTranslateService(),
        { provide: MatDialog, useValue: matDialog },
        { provide: TaskRepeatCfgService, useValue: repeatCfgService },
        { provide: TaskRepeatCfgWriteService, useValue: writeService },
        { provide: DateService, useValue: { todayStr: () => '2026-12-18' } },
      ],
    });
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
    createHost();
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
});

import { signal, WritableSignal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideTranslateService } from '@ngx-translate/core';
import { TaskHoverControlsComponent } from './task-hover-controls.component';
import { TaskComponent } from '../task.component';
import { GlobalConfigService } from '../../../config/global-config.service';
import { LanguageService } from '../../../../core/language/language.service';
import { DEFAULT_TASK, TaskWithSubTasks } from '../../task.model';

describe('TaskHoverControlsComponent', () => {
  let fixture: ComponentFixture<TaskHoverControlsComponent>;
  let isRtl: WritableSignal<boolean>;

  const panelIcon = (): string | undefined =>
    fixture.nativeElement.querySelector('mat-icon')?.textContent?.trim();

  beforeEach(async () => {
    isRtl = signal(false);
    await TestBed.configureTestingModule({
      imports: [TaskHoverControlsComponent],
      providers: [
        provideTranslateService(),
        { provide: TaskComponent, useValue: { kb: {} } },
        {
          provide: GlobalConfigService,
          useValue: { appFeatures: signal({ isTimeTrackingEnabled: false }) },
        },
        { provide: LanguageService, useValue: { isLangRTL: isRtl } },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(TaskHoverControlsComponent);
    fixture.componentRef.setInput('task', {
      ...DEFAULT_TASK,
      id: 'task-1',
      title: 'Test task',
      projectId: 'project-1',
      subTasks: [],
    } as TaskWithSubTasks);
    fixture.componentRef.setInput('isCurrent', false);
    fixture.componentRef.setInput('isSelected', false);
    fixture.componentRef.setInput('isShowAddToToday', false);
    fixture.componentRef.setInput('isShowRemoveFromToday', false);
    fixture.detectChanges();
  });

  it('shows the right panel icon in LTR', () => {
    expect(panelIcon()).toBe('right_panel_open');
  });

  it('shows the left panel icon in RTL', () => {
    isRtl.set(true);
    fixture.detectChanges();

    expect(panelIcon()).toBe('left_panel_open');
  });
});

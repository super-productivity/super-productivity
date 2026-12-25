import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { MockStore, provideMockStore } from '@ngrx/store/testing';
import { DEFAULT_GLOBAL_CONFIG } from '../config/default-global-config.const';
import { TasksConfig } from '../config/global-config.model';
import { GlobalConfigService } from '../config/global-config.service';
import { updateTaskUi } from './store/task.actions';
import { SubTaskVisibilityService } from './sub-task-visibility.service';
import { HideSubTasksMode } from './task.model';

describe('SubTaskVisibilityService', () => {
  let service: SubTaskVisibilityService;
  let store: MockStore;
  const tasksCfg = signal<TasksConfig | undefined>(undefined);

  const setCollapseOnStart = (isOn: boolean | undefined): void =>
    tasksCfg.set({ ...DEFAULT_GLOBAL_CONFIG.tasks, isCollapseSubTasksOnStart: isOn });

  const setUp = (): SubTaskVisibilityService => {
    TestBed.configureTestingModule({
      providers: [
        SubTaskVisibilityService,
        provideMockStore(),
        { provide: GlobalConfigService, useValue: { tasks: tasksCfg } },
      ],
    });
    store = TestBed.inject(MockStore);
    spyOn(store, 'dispatch');
    return TestBed.inject(SubTaskVisibilityService);
  };

  beforeEach(() => {
    setCollapseOnStart(undefined);
    service = setUp();
  });

  describe('with the setting off or missing', () => {
    it('uses the persisted mode', () => {
      expect(service.modeOf({ id: 'a', _hideSubTasksMode: undefined })).toBeUndefined();
      expect(
        service.modeOf({ id: 'a', _hideSubTasksMode: HideSubTasksMode.HideDone }),
      ).toBe(HideSubTasksMode.HideDone);
    });

    it('persists a change with updateTaskUi', () => {
      service.setMode('a', HideSubTasksMode.HideAll);

      expect(store.dispatch).toHaveBeenCalledOnceWith(
        updateTaskUi({
          task: { id: 'a', changes: { _hideSubTasksMode: HideSubTasksMode.HideAll } },
        }),
      );
    });
  });

  describe('with the setting on', () => {
    beforeEach(() => setCollapseOnStart(true));

    it('collapses every task, whatever was persisted', () => {
      expect(service.modeOf({ id: 'a', _hideSubTasksMode: undefined })).toBe(
        HideSubTasksMode.HideAll,
      );
      expect(
        service.modeOf({ id: 'b', _hideSubTasksMode: HideSubTasksMode.HideDone }),
      ).toBe(HideSubTasksMode.HideAll);
    });

    it('keeps a change in memory for this task only and writes no op', () => {
      service.setMode('a', undefined);
      service.setMode('b', HideSubTasksMode.HideDone);

      expect(
        service.modeOf({ id: 'a', _hideSubTasksMode: HideSubTasksMode.HideAll }),
      ).toBeUndefined();
      expect(service.modeOf({ id: 'b', _hideSubTasksMode: undefined })).toBe(
        HideSubTasksMode.HideDone,
      );
      expect(service.modeOf({ id: 'c', _hideSubTasksMode: undefined })).toBe(
        HideSubTasksMode.HideAll,
      );
      expect(store.dispatch).not.toHaveBeenCalled();
    });

    it('starts collapsed again in a new session', () => {
      service.setMode('a', undefined);

      TestBed.resetTestingModule();
      const nextSession = setUp();

      expect(nextSession.modeOf({ id: 'a', _hideSubTasksMode: undefined })).toBe(
        HideSubTasksMode.HideAll,
      );
    });

    it('brings back the persisted modes when turned off', () => {
      service.setMode('a', undefined);
      setCollapseOnStart(false);

      expect(
        service.modeOf({ id: 'a', _hideSubTasksMode: HideSubTasksMode.HideDone }),
      ).toBe(HideSubTasksMode.HideDone);
    });
  });
});

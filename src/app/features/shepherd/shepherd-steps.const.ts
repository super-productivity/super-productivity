import type Shepherd from 'shepherd.js';
type StepOptions = Shepherd.Step.StepOptions;
import { nextOnObs, twoWayObs } from './shepherd-helper';
import { LayoutService } from '../../core-ui/layout/layout.service';
import { TaskService } from '../tasks/task.service';
import { filter, switchMap } from 'rxjs/operators';
import { ofType } from '@ngrx/effects';
import { TaskSharedActions } from '../../root-store/meta/task-shared.actions';
import { GlobalConfigState } from '../config/global-config.model';
import { promiseTimeout } from '../../util/promise-timeout';
import { hideAddTaskBar } from '../../core-ui/layout/store/layout.actions';
import { KeyboardConfig } from '@sp/keyboard-config';
import { WorkContextService } from '../work-context/work-context.service';
import { ShepherdService } from './shepherd.service';
import { Observable } from 'rxjs';
import { Action } from '@ngrx/store';
import { TranslateService } from '@ngx-translate/core';
import { T } from '../../t.const';

const PRIMARY_CLASSES =
  'mdc-button mdc-button--unelevated mat-mdc-unelevated-button mat-primary mat-mdc-button-base';

export enum TourId {
  CreateTask = 'CreateTask',
  KeyboardNav = 'KeyboardNav',
}

export const SHEPHERD_STEPS = (
  shepherdService: ShepherdService,
  cfg: GlobalConfigState,
  actions$: Observable<Action>,
  layoutService: LayoutService,
  taskService: TaskService,
  workContextService: WorkContextService,
  translateService: TranslateService,
): Array<StepOptions> => {
  const KEY_COMBO = (action: keyof KeyboardConfig): string =>
    `<kbd>${cfg.keyboard[action]}</kbd>`;
  const t = (key: string, params?: Record<string, string>): string =>
    translateService.instant(key, params);
  // Menu paths use the labels the settings page shows in the same language
  const settingsPath = (...keys: string[]): string =>
    `<strong>${[T.MH.SETTINGS, ...keys].map((key) => t(key)).join(' / ')}</strong>`;
  const NEXT_BTN = {
    classes: PRIMARY_CLASSES,
    text: t(T.G.NEXT),
    type: 'next',
  };

  return [
    {
      id: TourId.CreateTask,
      title: t(T.F.TOUR.CREATE_TITLE),
      text: `<p>${t(T.F.TOUR.CREATE_TXT)}</p>`,
      buttons: [
        {
          classes: PRIMARY_CLASSES,
          text: t(T.F.TOUR.OPEN_ADD_TASK_BAR),
          action: () => {
            layoutService.showAddTaskBar();
            window.setTimeout(() => shepherdService.next());
          },
        },
      ],
    },
    {
      title: t(T.F.TOUR.CREATE_TITLE),
      text: [
        `${t(T.F.TOUR.CREATE_TRY)}<br><br>`,
        `<code>${t(T.F.TOUR.CREATE_TRY_EXAMPLE)} @tomorrow 30m</code><br><br>`,
        t(T.F.TOUR.CREATE_TRY_ENTER),
      ].join(''),
      attachTo: {
        element: 'add-task-bar',
        on: 'bottom',
      },
      beforeShowPromise: () => promiseTimeout(200),
      when: twoWayObs(
        {
          obs: actions$.pipe(ofType(TaskSharedActions.addTask)),
        },
        { obs: actions$.pipe(ofType(hideAddTaskBar)) },
        shepherdService,
      ),
    },
    {
      title: t(T.F.TOUR.CLOSE_BAR_TITLE),
      text: t(T.F.TOUR.CLOSE_BAR_TXT),
      attachTo: {
        element: 'add-task-bar',
        on: 'bottom',
      },
      beforeShowPromise: () => promiseTimeout(200),
      when: nextOnObs(actions$.pipe(ofType(hideAddTaskBar)), shepherdService),
    },
    {
      title: t(T.GCF.SHORT_SYNTAX.TITLE),
      text: [
        `<p>${t(T.F.TOUR.SYNTAX_RESULT)}</p>`,
        `<p>${t(T.F.TOUR.SYNTAX_ALSO)}</p>`,
        '<ul>',
        `<li>${t(T.F.TOUR.SYNTAX_TAG)}</li>`,
        `<li>${t(T.F.TOUR.SYNTAX_PROJECT)}</li>`,
        `<li>${t(T.F.TOUR.SYNTAX_PLAN)}</li>`,
        `<li>${t(T.F.TOUR.SYNTAX_DEADLINE)}</li>`,
        '</ul>',
      ].join(''),
      buttons: [NEXT_BTN],
    },
    {
      title: t(T.F.TOUR.SYNTAX_SETTINGS_TITLE),
      text: t(T.F.TOUR.SYNTAX_SETTINGS_TXT, {
        path: settingsPath(T.PS.TABS.TASKS, T.GCF.SHORT_SYNTAX.TITLE),
      }),
      buttons: [
        {
          text: t(T.F.TOUR.END),
          classes: PRIMARY_CLASSES,
          action: () => {
            shepherdService.complete();
          },
        },
      ],
    },
    {
      id: TourId.KeyboardNav,
      title: t(T.F.TOUR.KB_TITLE),
      text: t(T.F.TOUR.KB_INTRO, { path: settingsPath(T.GCF.KEYBOARD.TITLE) }),
      buttons: [NEXT_BTN],
    },
    {
      title: t(T.F.TOUR.KB_TITLE),
      text: t(T.F.TOUR.KB_ADD, { key: KEY_COMBO('addNewTask') }),
      when: nextOnObs(
        layoutService.isShowAddTaskBar$.pipe(filter((v) => v)),
        shepherdService,
      ),
    },
    {
      title: t(T.F.TOUR.KB_ENTER_TITLE),
      text: t(T.F.TOUR.KB_ENTER_TXT),
      attachTo: {
        element: 'add-task-bar',
        on: 'bottom',
      },
      beforeShowPromise: () => promiseTimeout(200),
      when: twoWayObs(
        {
          obs: actions$.pipe(
            ofType(TaskSharedActions.addTask),
            switchMap(() =>
              workContextService.mainListTasks$.pipe(
                filter((tasks) => tasks.length >= 4),
              ),
            ),
          ),
        },
        { obs: actions$.pipe(ofType(hideAddTaskBar)) },
        shepherdService,
      ),
    },
    {
      title: t(T.F.TOUR.CLOSE_BAR_TITLE),
      text: t(T.F.TOUR.CLOSE_BAR_TXT),
      attachTo: {
        element: 'add-task-bar',
        on: 'bottom',
      },
      beforeShowPromise: () => promiseTimeout(200),
      when: nextOnObs(
        actions$.pipe(ofType(hideAddTaskBar)),
        // delay because other hide should trigger first
        shepherdService,
      ),
    },
    {
      title: t(T.F.TOUR.KB_FOCUSED_TITLE),
      text: t(T.F.TOUR.KB_FOCUSED_TXT),
      when: {
        show: () => taskService.focusFirstTaskIfVisible(),
      },
      buttons: [NEXT_BTN],
    },
    {
      title: t(T.F.TOUR.KB_LOST_TITLE),
      text: t(T.F.TOUR.KB_LOST_TXT, { key: KEY_COMBO('goToWorkView') }),
      buttons: [NEXT_BTN],
    },
    {
      title: t(T.F.TOUR.KB_NAVIGATE_TITLE),
      text: t(T.F.TOUR.KB_NAVIGATE_TXT),
      when: {
        show: () => taskService.focusFirstTaskIfVisible(),
      },
      buttons: [NEXT_BTN],
      attachTo: {
        element: 'task-list',
        on: 'bottom',
      },
      highlightClass: '',
    },
    {
      title: t(T.F.TOUR.KB_MOVE_TITLE),
      text: t(T.F.TOUR.KB_MOVE_TXT, {
        up: KEY_COMBO('moveTaskUp'),
        down: KEY_COMBO('moveTaskDown'),
      }),
      when: {
        show: () => taskService.focusFirstTaskIfVisible(),
      },
      buttons: [NEXT_BTN],
      attachTo: {
        element: 'task-list',
        on: 'bottom',
      },
      highlightClass: '',
    },
    {
      title: t(T.F.TOUR.KB_EDIT_TITLE),
      text: t(T.F.TOUR.KB_EDIT_TXT),
      when: {
        show: () => taskService.focusFirstTaskIfVisible(),
      },
      buttons: [NEXT_BTN],
      attachTo: {
        element: 'task-list',
        on: 'bottom',
      },
      highlightClass: '',
    },
    {
      title: t(T.F.TOUR.KB_DETAILS_TITLE),
      text: t(T.F.TOUR.KB_DETAILS_TXT),
      when: {
        show: () => taskService.focusFirstTaskIfVisible(),
      },
      buttons: [NEXT_BTN],
      attachTo: {
        element: 'task-list',
        on: 'bottom',
      },
      highlightClass: '',
    },
    {
      title: t(T.F.TOUR.KB_MORE_TITLE),
      when: {
        show: () => taskService.focusFirstTaskIfVisible(),
      },
      text: [
        `<p>${t(T.F.TOUR.KB_MORE_TXT, {
          path: settingsPath(T.GCF.KEYBOARD.TITLE, T.GCF.KEYBOARD.TASK_SHORTCUTS),
        })}</p>`,
        '<ul>',
        `<li>${KEY_COMBO('taskSchedule')}: ${t(T.GCF.KEYBOARD.TASK_SCHEDULE)}</li>`,
        `<li>${KEY_COMBO('taskDelete')}: ${t(T.GCF.KEYBOARD.TASK_DELETE)}</li>`,
        `<li>${KEY_COMBO('taskToggleDone')}: ${t(T.GCF.KEYBOARD.TASK_TOGGLE_DONE)}</li>`,
        `<li>${KEY_COMBO('taskAddSubTask')}: ${t(T.GCF.KEYBOARD.TASK_ADD_SUB_TASK)}</li>`,
        `<li>${KEY_COMBO('taskAddAttachment')}: ${t(T.GCF.KEYBOARD.TASK_ADD_ATTACHMENT)}</li>`,
        `<li>${KEY_COMBO('togglePlay')}: ${t(T.GCF.KEYBOARD.TOGGLE_PLAY)}</li>`,
        '</ul>',
      ].join(''),
      buttons: [NEXT_BTN],
      attachTo: {
        element: 'task-list',
        on: 'bottom',
      },
      highlightClass: '',
    },
    {
      title: t(T.F.TOUR.KB_DONE_TITLE),
      text: t(T.F.TOUR.KB_DONE_TXT),
      buttons: [
        {
          text: t(T.F.TOUR.END),
          classes: PRIMARY_CLASSES,
          action: () => {
            shepherdService.complete();
          },
        },
      ],
    },
  ];
};

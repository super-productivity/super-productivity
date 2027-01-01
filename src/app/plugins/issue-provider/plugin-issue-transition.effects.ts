import { inject, Injectable } from '@angular/core';
import { MatDialog } from '@angular/material/dialog';
import { createEffect, ofType } from '@ngrx/effects';
import { Store } from '@ngrx/store';
import { EMPTY, firstValueFrom, from, Observable } from 'rxjs';
import { catchError, concatMap, filter, map, withLatestFrom } from 'rxjs/operators';
import type {
  IssueProviderPluginDefinition,
  PluginHttp,
  PluginIssueTransition,
  PluginIssueTransitions,
} from '@super-productivity/plugin-api';
import { TaskSharedActions } from '../../root-store/meta/task-shared.actions';
import { LOCAL_ACTIONS } from '../../util/local-actions.token';
import { setCurrentTask } from '../../features/tasks/store/task.actions';
import { selectCurrentTaskParentOrCurrent } from '../../features/tasks/store/task.selectors';
import { Task } from '../../features/tasks/task.model';
import { TaskService } from '../../features/tasks/task.service';
import { isWontDoTask } from '../../features/tasks/util/is-wont-do-task';
import { IssueProviderPluginType } from '../../features/issue/issue.model';
import { IssueService } from '../../features/issue/issue.service';
import { selectIssueProviderState } from '../../features/issue/store/issue-provider.selectors';
import { SnackService } from '../../core/snack/snack.service';
import { getErrorTxt } from '../../util/get-error-text';
import { truncate } from '../../util/truncate';
import { T } from '../../t.const';
import { PluginLog } from '../../core/log';
import { withPluginOAuthTokenKey } from '../oauth/plugin-oauth-token-key.util';
import {
  PluginIssueProviderRegistryService,
  toPluginSvgIcon,
} from './plugin-issue-provider-registry.service';
import { PluginHttpService } from './plugin-http.service';
import type { DialogPluginIssueTransitionData } from './dialog-plugin-issue-transition/dialog-plugin-issue-transition.component';

/** Well-known plugin config keys; see `IssueProviderPluginDefinition.transitions`. */
const PLUGIN_TRANSITION_CFG_KEYS = {
  start: 'transitionOnStart',
  done: 'transitionOnDone',
} as const;

type TransitionTrigger = keyof typeof PLUGIN_TRANSITION_CFG_KEYS;

interface TransitionCtx {
  definition: IssueProviderPluginDefinition;
  transitions: PluginIssueTransitions;
  pluginConfig: Record<string, unknown>;
  http: PluginHttp;
  providerName: string;
  icon: string | undefined;
}

/**
 * Moves the linked issue of a plugin issue provider when its task is started or
 * done, as configured by `transitionOnStart` / `transitionOnDone`. Mirrors the
 * built-in Jira transition handling (issue-transition-helper.ts).
 * Local actions only: a synced or replayed op must not move the issue again.
 */
@Injectable()
export class PluginIssueTransitionEffects {
  private readonly _actions$ = inject(LOCAL_ACTIONS);
  private readonly _store = inject(Store);
  private readonly _taskService = inject(TaskService);
  private readonly _issueService = inject(IssueService);
  private readonly _registry = inject(PluginIssueProviderRegistryService);
  private readonly _pluginHttp = inject(PluginHttpService);
  private readonly _snackService = inject(SnackService);
  private readonly _matDialog = inject(MatDialog);

  // a started subtask moves its parent's issue, like the built-in providers
  transitionOnStart$ = createEffect(
    () =>
      this._actions$.pipe(
        ofType(setCurrentTask),
        filter(({ id }) => !!id),
        withLatestFrom(this._store.select(selectCurrentTaskParentOrCurrent)),
        map(([, task]) => task),
        filter((task): task is Task => !!task),
        concatMap((task) => this._transition$(task, 'start')),
      ),
    { dispatch: false },
  );

  transitionOnDone$ = createEffect(
    () =>
      this._actions$.pipe(
        ofType(TaskSharedActions.updateTask),
        // A refresh that pulls a done state (`doneStates`, an `isDone` mapping)
        // marks `issueWasUpdated`: the issue moved remotely, so pushing a
        // transition back would overwrite that status (e.g. "Rejected").
        filter(
          ({ task }) =>
            task.changes.isDone === true && task.changes.issueWasUpdated !== true,
        ),
        concatMap(({ task }) => this._taskService.getByIdOnce$(String(task.id))),
        filter((task) => !!task && !isWontDoTask(task)),
        concatMap((task) => this._transition$(task, 'done')),
      ),
    { dispatch: false },
  );

  // never errors: a failed transition must not end the effect
  private _transition$(task: Task, trigger: TransitionTrigger): Observable<void> {
    return from(this._transition(task, trigger)).pipe(
      catchError((e) => {
        PluginLog.err('[PluginIssueTransition] transition failed', e);
        return EMPTY;
      }),
    );
  }

  private async _transition(task: Task, trigger: TransitionTrigger): Promise<void> {
    const { issueId, issueProviderId } = task;
    if (!issueId || !issueProviderId) {
      return;
    }
    const ctx = await this._getCtx(issueProviderId);
    const option = ctx?.pluginConfig[PLUGIN_TRANSITION_CFG_KEYS[trigger]];
    if (!ctx || typeof option !== 'string' || !option || option === 'DO_NOT') {
      return;
    }
    try {
      const transitionId =
        option === 'ALWAYS_ASK' ? await this._ask(task, issueId, ctx) : option;
      if (transitionId) {
        await this._runTransition(task, issueId, transitionId, trigger, ctx);
      }
    } catch (e) {
      this._snackService.open({
        type: 'ERROR',
        msg: T.F.ISSUE.S.ERR_GENERIC,
        translateParams: { issueProviderName: ctx.providerName, errTxt: getErrorTxt(e) },
      });
    }
  }

  private async _ask(
    task: Task,
    issueId: string,
    ctx: TransitionCtx,
  ): Promise<string | undefined> {
    const [issue, transitions] = await Promise.all([
      ctx.definition.getById(issueId, ctx.pluginConfig, ctx.http),
      ctx.transitions.getTransitions(issueId, ctx.pluginConfig, ctx.http),
    ]);
    const { DialogPluginIssueTransitionComponent } =
      await import('./dialog-plugin-issue-transition/dialog-plugin-issue-transition.component');
    const data: DialogPluginIssueTransitionData = {
      taskTitle: task.title,
      providerName: ctx.providerName,
      icon: ctx.icon,
      status: issue.state,
      assignee: issue.assignee,
      transitions,
    };
    const chosen: PluginIssueTransition | undefined = await firstValueFrom(
      this._matDialog
        .open(DialogPluginIssueTransitionComponent, { restoreFocus: true, data })
        .afterClosed(),
    );
    return chosen?.id;
  }

  private async _runTransition(
    task: Task,
    issueId: string,
    transitionId: string,
    trigger: TransitionTrigger,
    ctx: TransitionCtx,
  ): Promise<void> {
    const statusName = await ctx.transitions.transitionIssue(
      issueId,
      transitionId,
      ctx.pluginConfig,
      ctx.http,
      { trigger },
    );
    if (statusName === null) {
      // already in that status: nothing changed
      return;
    }
    this._snackService.open({
      type: 'SUCCESS',
      msg: T.F.ISSUE.S.TRANSITION_SUCCESS,
      translateParams: {
        providerName: ctx.providerName,
        issueKey: truncate(task.title),
        statusName,
      },
    });
    // re-read: after an `ALWAYS_ASK` dialog the snapshot can be minutes old
    const currentTask = await firstValueFrom(this._taskService.getByIdOnce$(task.id));
    if (currentTask) {
      await this._issueService.refreshIssueTask(currentTask, false, false);
    }
  }

  private async _getCtx(issueProviderId: string): Promise<TransitionCtx | undefined> {
    const { entities } = await firstValueFrom(
      this._store.select(selectIssueProviderState),
    );
    const cfg = entities[issueProviderId] as IssueProviderPluginType | undefined;
    if (!cfg?.isEnabled || !cfg.pluginId || !cfg.pluginConfig) {
      return undefined;
    }
    const provider = this._registry.getProvider(cfg.issueProviderKey);
    const transitions = provider?.definition.transitions;
    if (!provider || !transitions) {
      return undefined;
    }
    const pluginConfig = withPluginOAuthTokenKey(
      provider.pluginId,
      cfg.pluginConfig,
      cfg.id,
    );
    return {
      definition: provider.definition,
      transitions,
      pluginConfig,
      http: this._pluginHttp.createHttpHelper(
        () => provider.definition.getHeaders(pluginConfig),
        { allowPrivateNetwork: provider.allowPrivateNetwork },
      ),
      providerName: this._registry.getHumanReadableName(cfg.issueProviderKey),
      icon: toPluginSvgIcon(provider.icon, provider.pluginId),
    };
  }
}

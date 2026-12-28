import { Browser, Page } from '@playwright/test';
import {
  closeClient,
  createSimulatedClient,
  getSuperSyncConfig,
  SimulatedE2EClient,
  TestUser,
} from '../../../e2e/utils/supersync-helpers';

export type State = Record<string, any>;
type Args = Record<string, any>;
export const APP = process.env.APP_URL ?? 'http://127.0.0.1:4260';
/** PHONE_APP=http://127.0.0.1:4261: the phone still runs v20.4.0 (.tmp/web-v20.4.0). */
export const PHONE_APP = process.env.PHONE_APP ?? APP;
export const PASSWORD = 'e2e-default-encryption-pw';

/** Who takes part: a real browser, or the assistant through the trial. */
export interface Actor {
  name: string;
  do(tool: string, args: Args): Promise<any>;
  state(): Promise<State>;
  sync(): Promise<void>;
  close(): Promise<void>;
}

/**
 * Lets a page do by itself what the tools of the trial do: the same routes of the app's local
 * API and the same services, so that "one more device" and the assistant ask for the same.
 */
export const install = (page: Page): Promise<void> =>
  page.evaluate(() => {
    const w = window as any;
    const seen = new Set<any>();
    let root: any;
    const walk = (x: any): void => {
      if (!x || typeof x !== 'object' || seen.has(x)) return;
      seen.add(x);
      if (x.source === 'Environment Injector') root = x;
      for (const next of [x._lView?.[9], x.parentInjector, x.injector, x.parent])
        walk(next);
    };
    walk(w.ng.getInjector(document.querySelector('app-root')));
    const token = (name: string): any =>
      [...root.records.keys()].find((k: any) =>
        new RegExp(`^(_|InjectionToken )?${name}\\d*$`).test(k.name ?? String(k)),
      );
    const get = (name: string): any => root.get(token(name));
    const first = (o: any): any => {
      let value: any;
      o.subscribe((v: any) => (value = v)).unsubscribe();
      return value;
    };
    const ask = async (
      method: string,
      path: string,
      body?: any,
      query = {},
    ): Promise<any> => {
      for (const routes of get('LOCAL_REST_API_FEATURE_ROUTES')) {
        const r = await routes.handle({ requestId: 'x', method, path, body, query });
        if (!r) continue;
        if (r.body.error)
          throw new Error(`${r.body.error.code}: ${r.body.error.message}`);
        return r.body.data;
      }
      throw new Error(`No route ${path}`);
    };
    const each = async (list: any[], f: (x: any) => Promise<any>): Promise<any> => {
      const results = [];
      for (const x of list) results.push(await f(x));
      return { done: list.length, results };
    };
    const load = (ids: string[]): any[] =>
      ids.map((id) => {
        const t = first(get('TaskService').getByIdWithSubTaskData$(id));
        if (!t?.id) throw new Error(`TASK_NOT_FOUND: ${id}`);
        return t;
      });
    const byId = (id: string): string => `/tasks/${id}`;
    const tools: Record<string, (a: any) => Promise<any>> = {
      create_tasks: (a) =>
        each(a.tasks, (t) =>
          ask('POST', '/tasks', {
            isIgnoreShortSyntax: true,
            ...(t.parentId || 'dueWithTime' in t ? {} : { dueDay: null }),
            ...t,
          }),
        ),
      edit_tasks: (a) =>
        each(a.tasks, ({ id, ...c }) =>
          ask('PATCH', byId(id), { isIgnoreShortSyntax: true, ...c }),
        ),
      delete_tasks: async (a) => {
        const found = load(a.ids);
        if (found.length === 1) get('TaskService').remove(found[0]);
        else get('TaskService').removeMultipleTasks(a.ids);
      },
      archive_tasks: (a) =>
        get('TaskArchiveOrchestratorService').moveToArchive(load(a.ids)),
      restore_tasks: (a) => each(a.ids, (id) => ask('POST', `${byId(id)}/restore`)),
      track_time: ({ id, isSet, ...b }) =>
        ask(isSet ? 'PUT' : 'POST', `${byId(id)}/time`, {
          date: get('DateService').todayStr(),
          ...b,
        }),
      start: ({ id }) => ask('POST', '/task-control/current', { taskId: id ?? null }),
      change_project: async ({ id, isDelete, ...c }) => {
        const s = get('ProjectService');
        if (!id) return { id: s.add(c) };
        if (isDelete) await s.remove(s.list().find((p: any) => p.id === id));
        else s.update(id, c);
        return { id };
      },
      change_tag: async ({ id, isDelete, ...c }) => {
        const s = get('TagService');
        if (!id) return { id: s.addTag(c) };
        if (isDelete) s.deleteTag(id);
        else s.updateTag(id, c);
        return { id };
      },
      notes: ({ id, isDelete, ...b }) =>
        isDelete
          ? ask('DELETE', `/notes/${id}`)
          : id
            ? ask('PATCH', `/notes/${id}`, b)
            : ask('POST', '/notes', b),
      /** What an assistant's server must never open, in each place where a login can be. */
      put_logins: async ({ n }) => {
        const secret = `geheim-4711-${n}`;
        const send = (
          type: string,
          entityType: string,
          entityId: string,
          more: any,
        ): void =>
          get('Store').dispatch({
            type,
            ...more,
            meta: { isPersistent: true, entityType, entityId, opType: more.opType },
          });
        send('[IssueProvider/API] Add IssueProvider', 'ISSUE_PROVIDER', `cal${n}`, {
          opType: 'CRT',
          issueProvider: {
            id: `cal${n}`,
            isEnabled: false,
            issueProviderKey: 'ICAL',
            icalUrl: `https://calendar.invalid/${secret}.ics`,
            isAutoImportForCurrentDay: false,
            isReferenceCalendar: false,
            checkUpdatesEvery: 7_200_000,
            showBannerBeforeThreshold: null,
            isDisabledForWebApp: false,
            filterIncludeRegex: null,
            filterExcludeRegex: null,
            isAutoPoll: false,
            isAutoAddToBacklog: false,
            isIntegratedAddTaskBar: false,
            defaultProjectId: null,
            pinnedSearch: null,
          },
        });
        send('[Plugin] Upsert User Data', 'PLUGIN_USER_DATA', `p${n}`, {
          opType: 'UPD',
          pluginUserData: { id: `p${n}`, data: secret },
        });
        get('GlobalConfigService').updateSection('misc', { unsplashApiKey: secret });
      },
      start_day: () => get('AddTasksForTomorrowService').addAllDueToday(),
      /** As if the setting had been made some days ago. */
      age_repeating: async ({ id, day, task }) => {
        const service = get('TaskRepeatCfgService');
        service.updateTaskRepeatCfg(id, { startDate: day });
        get('TaskService').update(task, { created: new Date(day).getTime() });
        // A new start moves the last day, too, so that one comes afterwards.
        await new Promise((r) => setTimeout(r, 500));
        service.updateTaskRepeatCfg(id, {
          lastTaskCreationDay: day,
          lastTaskCreation: new Date(day).getTime(),
        });
      },
      repeating_tasks: ({ id, isDelete, settings }) =>
        isDelete
          ? ask('DELETE', `/task-repeat-cfgs/${id}`)
          : id
            ? ask('PATCH', `/task-repeat-cfgs/${id}`, settings)
            : ask('POST', '/task-repeat-cfgs', settings),
    };
    w.sp = {
      get,
      do: async (tool: string, a: any): Promise<any> => {
        const answer = await tools[tool](a);
        await new Promise((r) => setTimeout(r, 300));
        await w.__e2eTestHelpers.flushPendingWrites();
        return answer && JSON.parse(JSON.stringify(answer));
      },
      state: async () => {
        await w.__e2eTestHelpers.flushPendingWrites();
        return JSON.parse(
          JSON.stringify(await get('StateSnapshotService').getStateSnapshotAsync()),
        );
      },
      pending: async () => (await get('OperationLogStoreService').getUnsynced()).length,
    };
  });

export class Device implements Actor {
  private constructor(
    readonly name: string,
    readonly client: SimulatedE2EClient,
    private readonly _hasSync: boolean,
    readonly app: string,
  ) {}

  static async create(
    browser: Browser,
    name: string,
    user?: TestUser,
    app = APP,
  ): Promise<Device> {
    const client = await createSimulatedClient(browser, app, name, 'mcp', {
      serviceWorkers: 'block',
    });
    if (user) await client.sync.setupSuperSync(getSuperSyncConfig(user));
    await install(client.page);
    return new Device(name, client, !!user, app);
  }

  /** Again after a reload. */
  install(): Promise<void> {
    return install(this.page);
  }
  get page(): Page {
    return this.client.page;
  }
  do(tool: string, args: Args): Promise<any> {
    return this.page.evaluate(([t, a]) => (window as any).sp.do(t, a), [
      tool,
      args,
    ] as const);
  }
  state(): Promise<State> {
    return this.page.evaluate(() => (window as any).sp.state());
  }
  pending(): Promise<number> {
    return this.page.evaluate(() => (window as any).sp.pending());
  }
  async sync(): Promise<void> {
    if (this._hasSync) await this.client.sync.triggerSync();
  }
  offline(isOffline: boolean): Promise<void> {
    return this.client.context.setOffline(isOffline);
  }
  close(): Promise<void> {
    return closeClient(this.client);
  }
}

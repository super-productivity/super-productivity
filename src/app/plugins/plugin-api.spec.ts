import { PluginAPI } from './plugin-api';
import { PluginBaseCfg } from './plugin-api.model';
import { PluginBridgeService } from './plugin-bridge.service';
import { Log } from '../core/log';
import {
  BatchUpdateRequest,
  DialogCfg,
  DialogResult,
  NotifyCfg,
  PluginManifest,
  PluginAPI as PublicPluginAPI,
  Task,
} from '@super-productivity/plugin-api';

describe('PluginAPI', () => {
  let pluginAPI: PluginAPI;
  let showIndexHtmlAsViewSpy: jasmine.Spy;
  let reInitDataSpy: jasmine.Spy;
  let dispatchActionSpy: jasmine.Spy;
  let requestSpy: jasmine.Spy;
  let triggerSyncSpy: jasmine.Spy;
  let listSyncedDataKeysSpy: jasmine.Spy;
  let getSelectedTaskSpy: jasmine.Spy;
  let getFocusedTaskSpy: jasmine.Spy;
  let registerTaskContextMenuEntrySpy: jasmine.Spy;
  let getOAuthIdTokenSpy: jasmine.Spy;
  let registerTaskDetailBlockSpy: jasmine.Spy;
  let mockBridge: jasmine.SpyObj<{
    createBoundMethods: () => Record<string, unknown>;
    getAppState: () => Promise<unknown>;
    reInitData: () => Promise<void>;
    notify: () => Promise<void>;
    openDialog: (dialogCfg: DialogCfg) => Promise<DialogResult>;
    batchUpdateForProject: () => Promise<unknown>;
  }>;

  const baseCfg: PluginBaseCfg = {
    theme: 'light',
    appVersion: '1.0.0',
    platform: 'web',
    isDev: false,
  };

  beforeEach(() => {
    showIndexHtmlAsViewSpy = jasmine.createSpy('showIndexHtmlAsView');
    reInitDataSpy = jasmine.createSpy('reInitData').and.resolveTo();
    dispatchActionSpy = jasmine.createSpy('dispatchAction');
    requestSpy = jasmine.createSpy('request').and.resolveTo({ ok: true });
    triggerSyncSpy = jasmine.createSpy('triggerSync').and.resolveTo();
    listSyncedDataKeysSpy = jasmine
      .createSpy('listSyncedDataKeys')
      .and.resolveTo(['a:b']);
    getSelectedTaskSpy = jasmine
      .createSpy('getSelectedTask')
      .and.resolveTo({ id: 'selected-task', title: 'Selected Task' });
    getFocusedTaskSpy = jasmine
      .createSpy('getFocusedTask')
      .and.resolveTo({ id: 'focused-task', title: 'Focused Task' });
    registerTaskContextMenuEntrySpy = jasmine.createSpy('registerTaskContextMenuEntry');
    getOAuthIdTokenSpy = jasmine.createSpy('getOAuthIdToken').and.resolveTo('id-token');
    registerTaskDetailBlockSpy = jasmine.createSpy('registerTaskDetailBlock');

    mockBridge = jasmine.createSpyObj('PluginBridgeService', [
      'createBoundMethods',
      'getAppState',
      'reInitData',
      'notify',
      'openDialog',
      'batchUpdateForProject',
    ]);
    mockBridge.reInitData.and.callFake(reInitDataSpy);
    mockBridge.createBoundMethods.and.returnValue({
      showIndexHtmlAsView: showIndexHtmlAsViewSpy,
      dispatchAction: dispatchActionSpy,
      request: requestSpy,
      triggerSync: triggerSyncSpy,
      listSyncedDataKeys: listSyncedDataKeysSpy,
      getSelectedTask: getSelectedTaskSpy,
      getFocusedTask: getFocusedTaskSpy,
      persistDataSynced: jasmine.createSpy('persistDataSynced'),
      registerTaskContextMenuEntry: registerTaskContextMenuEntrySpy,
      getOAuthIdToken: getOAuthIdTokenSpy,
      registerTaskDetailBlock: registerTaskDetailBlockSpy,
      log: {
        critical: jasmine.createSpy(),
        err: jasmine.createSpy(),
        log: jasmine.createSpy(),
        info: jasmine.createSpy(),
        verbose: jasmine.createSpy(),
        debug: jasmine.createSpy(),
        error: jasmine.createSpy(),
        normal: jasmine.createSpy(),
        warn: jasmine.createSpy(),
      },
    });
    mockBridge.getAppState.and.resolveTo({
      tasks: {},
      projects: {},
      tags: {},
      notes: {},
      taskRepeatCfgs: {},
      simpleCounters: {},
      globalConfig: { theme: 'light' },
    });

    const mockI18nService = jasmine.createSpyObj('PluginI18nService', [
      'translate',
      'getCurrentLanguage',
    ]);

    pluginAPI = new PluginAPI(
      baseCfg,
      'test-plugin',
      mockBridge as unknown as PluginBridgeService,
      mockI18nService,
      {
        id: 'test-plugin',
        name: 'Test Plugin',
        manifestVersion: 1,
        version: '1.0.0',
        minSupVersion: '1.0.0',
        hooks: [],
        permissions: [],
      } as PluginManifest,
      undefined,
    );
  });

  it('exposes a public sync request that waits for the bound operation', async () => {
    let finish!: () => void;
    triggerSyncSpy.and.returnValue(new Promise<void>((resolve) => (finish = resolve)));
    const publicAPI: Pick<PublicPluginAPI, 'triggerSync'> = pluginAPI;
    const pending: Promise<void> = publicAPI.triggerSync();
    let settled = false;
    pending.then(() => (settled = true));
    await Promise.resolve();
    expect(settled).toBeFalse();
    expect(triggerSyncSpy).toHaveBeenCalledOnceWith();
    finish();
    expect(await pending).toBeUndefined();
  });

  it('forwards sync errors through the public API without retrying', async () => {
    triggerSyncSpy.and.rejectWith(new Error('sync unavailable'));
    const publicAPI: Pick<PublicPluginAPI, 'triggerSync'> = pluginAPI;
    await expectAsync(publicAPI.triggerSync()).toBeRejectedWithError('sync unavailable');
    expect(triggerSyncSpy).toHaveBeenCalledOnceWith();
  });

  it('forwards the key prefix to the bound API', async () => {
    expect(await pluginAPI.listSyncedDataKeys('a:')).toEqual(['a:b']);
    expect(listSyncedDataKeysSpy).toHaveBeenCalledOnceWith('a:');
  });

  it('lists all keys when the prefix is omitted', async () => {
    expect(await pluginAPI.listSyncedDataKeys()).toEqual(['a:b']);
    expect(listSyncedDataKeysSpy).toHaveBeenCalledOnceWith(undefined);
  });
  describe('getOAuthIdToken()', () => {
    it('delegates to the bound bridge method and returns the ID token', async () => {
      const publicAPI: Pick<PublicPluginAPI, 'getOAuthIdToken'> = pluginAPI;
      expect(await publicAPI.getOAuthIdToken()).toBe('id-token');
      expect(getOAuthIdTokenSpy).toHaveBeenCalledOnceWith(undefined);
    });

    it('forwards the token key', async () => {
      await pluginAPI.getOAuthIdToken('work');
      expect(getOAuthIdTokenSpy).toHaveBeenCalledOnceWith('work');
    });

    it('resolves to null when the grant has no ID token', async () => {
      getOAuthIdTokenSpy.and.resolveTo(null);
      expect(await pluginAPI.getOAuthIdToken()).toBeNull();
    });
  });

  describe('showIndexHtmlAsView()', () => {
    it('should delegate to the bridge method', () => {
      pluginAPI.showIndexHtmlAsView();
      expect(showIndexHtmlAsViewSpy).toHaveBeenCalledTimes(1);
    });
  });

  describe('registerTaskContextMenuEntry()', () => {
    it('delegates the entry registration to the bound bridge method', () => {
      const onClick = jasmine.createSpy('onClick');
      const cfg = { id: 'set-color', label: 'Set color', onClick };

      pluginAPI.registerTaskContextMenuEntry(cfg);

      expect(registerTaskContextMenuEntrySpy).toHaveBeenCalledOnceWith(cfg);
    });
  });

  it('delegates task detail block registration to the bound bridge method', () => {
    const cfg = { id: 'details', label: 'Task details' };

    pluginAPI.registerTaskDetailBlock(cfg);

    expect(registerTaskDetailBlockSpy).toHaveBeenCalledOnceWith(cfg);
  });

  describe('runtime API surface', () => {
    it('does not expose bridge internals as object properties', () => {
      expect(Object.getOwnPropertyNames(pluginAPI)).not.toContain('_pluginBridge');
      expect(Object.getOwnPropertyNames(pluginAPI)).not.toContain('_boundMethods');
      expect(
        (pluginAPI as unknown as { _pluginBridge?: unknown })._pluginBridge,
      ).toBeUndefined();
      expect(
        (pluginAPI as unknown as { _boundMethods?: unknown })._boundMethods,
      ).toBeUndefined();
    });
  });

  describe('dispatchAction()', () => {
    beforeEach(() => Log.clearLogHistory());
    afterEach(() => Log.clearLogHistory());

    it('does not write the action payload (user content) to the exportable log', () => {
      const SECRET_TITLE = 'Plugin-dispatched secret task title 13579';

      pluginAPI.dispatchAction({
        type: '[Task] Add Task',
        task: { id: 'abc', title: SECRET_TITLE },
      });

      expect(Log.exportLogHistory()).not.toContain(SECRET_TITLE);
    });

    it('still records the action type and plugin id for diagnostics', () => {
      pluginAPI.dispatchAction({ type: '[Task] Add Task' });

      const exported = Log.exportLogHistory();
      expect(exported).toContain('[Task] Add Task');
      expect(exported).toContain('test-plugin');
    });

    it('delegates the original action to the bridge unchanged', () => {
      const action = { type: '[Task] Add Task', task: { id: 'abc' } };

      pluginAPI.dispatchAction(action);

      expect(dispatchActionSpy).toHaveBeenCalledOnceWith(action);
    });
  });

  describe('openDialog()', () => {
    it('delegates to the bridge and returns the selected dialog result', async () => {
      const dialogCfg: DialogCfg = {
        htmlContent: '<p>Continue?</p>',
        buttons: [{ label: 'Continue' }],
      };
      mockBridge.openDialog.and.resolveTo('Continue');

      const result = await pluginAPI.openDialog(dialogCfg);

      expect(result).toBe('Continue');
      expect(mockBridge.openDialog).toHaveBeenCalledOnceWith(dialogCfg);
    });
  });

  describe('request()', () => {
    it('should delegate host HTTP requests to the bound bridge method', async () => {
      const options = {
        method: 'POST',
        headers: { Authorization: 'Bearer mock-token' },
        body: { ok: true },
      };

      const result = await pluginAPI.request<{ ok: boolean }>(
        'https://example.test/api',
        options,
      );

      expect(result).toEqual({ ok: true });
      expect(requestSpy).toHaveBeenCalledOnceWith('https://example.test/api', options);
    });
  });

  describe('does not leak user content to the exportable log (#7619)', () => {
    beforeEach(() => Log.clearLogHistory());
    afterEach(() => Log.clearLogHistory());

    it('persistDataSynced does not log the persisted data blob', async () => {
      const SECRET = 'persisted-secret-blob-24680';

      await pluginAPI.persistDataSynced(JSON.stringify({ token: SECRET }));

      expect(Log.exportLogHistory()).not.toContain(SECRET);
    });

    it('notify does not log the notification title/body', async () => {
      const SECRET = 'notify-secret-task-name-24680';

      await pluginAPI.notify({
        title: SECRET,
        body: SECRET,
      } as unknown as NotifyCfg);

      expect(Log.exportLogHistory()).not.toContain(SECRET);
    });

    it('openDialog does not log the dialog content', async () => {
      const SECRET = 'dialog-secret-html-24680';

      await pluginAPI.openDialog({ htmlContent: SECRET } as unknown as DialogCfg);

      expect(Log.exportLogHistory()).not.toContain(SECRET);
    });

    it('batchUpdateForProject does not log task titles/notes', async () => {
      const SECRET = 'batch-secret-title-24680';

      await pluginAPI.batchUpdateForProject({
        projectId: 'p1',
        operations: [{ type: 'create', tempId: 't1', data: { title: SECRET } }],
      } as unknown as BatchUpdateRequest);

      expect(Log.exportLogHistory()).not.toContain(SECRET);
    });
  });

  describe('reInitData()', () => {
    it('should delegate to the bridge method', async () => {
      await pluginAPI.reInitData();
      expect(reInitDataSpy).toHaveBeenCalledTimes(1);
    });
  });

  describe('getAppState()', () => {
    it('should delegate to the bridge method and return the snapshot', async () => {
      const appState = await pluginAPI.getAppState();

      expect(appState).toEqual({
        tasks: {},
        projects: {},
        tags: {},
        notes: {},
        taskRepeatCfgs: {},
        simpleCounters: {},
        globalConfig: { theme: 'light' },
      });
      expect(mockBridge.getAppState).toHaveBeenCalledTimes(1);
    });
  });

  describe('getTasks()', () => {
    it('should return a copy so a plugin cannot reorder the store array in place', async () => {
      const storeTasks = [{ id: 'a' }] as Task[];
      Object.assign(mockBridge, {
        getTasks: jasmine.createSpy('getTasks').and.resolveTo(storeTasks),
      });

      const tasks = await pluginAPI.getTasks();

      expect(tasks).toEqual(storeTasks);
      expect(tasks).not.toBe(storeTasks);
    });
  });

  describe('task selection readers', () => {
    it('should delegate selected task lookup to the bound bridge method', async () => {
      const selectedTask = await pluginAPI.getSelectedTask();

      expect(selectedTask?.id).toBe('selected-task');
      expect(selectedTask?.title).toBe('Selected Task');
      expect(getSelectedTaskSpy).toHaveBeenCalledTimes(1);
    });

    it('should delegate focused task lookup to the bound bridge method', async () => {
      const focusedTask = await pluginAPI.getFocusedTask();

      expect(focusedTask?.id).toBe('focused-task');
      expect(focusedTask?.title).toBe('Focused Task');
      expect(getFocusedTaskSpy).toHaveBeenCalledTimes(1);
    });
  });

  describe('lifecycle registration', () => {
    type LifecycleRegisters = NonNullable<ConstructorParameters<typeof PluginAPI>[5]>;

    const buildApiWithLifecycle = (lifecycle: LifecycleRegisters): PluginAPI => {
      const bridge = jasmine.createSpyObj('PluginBridgeService', ['createBoundMethods']);
      bridge.createBoundMethods.and.returnValue({
        log: jasmine.createSpyObj('log', ['log', 'err', 'info', 'warn', 'debug']),
      });
      const i18n = jasmine.createSpyObj('PluginI18nService', [
        'translate',
        'getCurrentLanguage',
      ]);
      return new PluginAPI(baseCfg, 'test-plugin-2', bridge, i18n, undefined, lifecycle);
    };

    it('should register an onReady callback via the lifecycle register', async () => {
      let registeredFn: (() => void | Promise<void>) | undefined;
      const api = buildApiWithLifecycle({ onReady: (fn) => (registeredFn = fn) });

      const readySpy = jasmine.createSpy('readyFn').and.resolveTo();
      api.onReady(readySpy);
      expect(registeredFn).toBeDefined();

      await registeredFn!();
      expect(readySpy).toHaveBeenCalledTimes(1);
    });

    it('should register an onUnload callback via the lifecycle register', async () => {
      let registeredFn: (() => void | Promise<void>) | undefined;
      const api = buildApiWithLifecycle({ onUnload: (fn) => (registeredFn = fn) });

      const unloadSpy = jasmine.createSpy('unloadFn').and.resolveTo();
      api.onUnload(unloadSpy);
      expect(registeredFn).toBeDefined();

      await registeredFn!();
      expect(unloadSpy).toHaveBeenCalledTimes(1);
    });

    it('should be a no-op when no lifecycle registers are provided', () => {
      // pluginAPI was constructed without lifecycle registers — should not throw
      expect(() => pluginAPI.onReady(() => {})).not.toThrow();
      expect(() => pluginAPI.onUnload(() => {})).not.toThrow();
    });
  });
});

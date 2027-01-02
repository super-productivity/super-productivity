import { ComponentFixture, TestBed } from '@angular/core/testing';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { provideTranslateService } from '@ngx-translate/core';
import { ActivatedRoute, Router } from '@angular/router';
import { EMPTY } from 'rxjs';
import { signal } from '@angular/core';
import { PluginIframeMessageType } from '@super-productivity/plugin-api';
import { PluginIndexComponent } from './plugin-index.component';
import { PLUGIN_IFRAME_SANDBOX } from '../../util/plugin-iframe.util';
import { PluginService } from '../../plugin.service';
import { PluginBridgeService } from '../../plugin-bridge.service';
import { PluginCleanupService } from '../../plugin-cleanup.service';
import { LayoutService } from '../../../core-ui/layout/layout.service';
import { GlobalThemeService } from '../../../core/theme/global-theme.service';
import { CustomThemeService } from '../../../core/theme/custom-theme.service';
import { ShortcutService } from '../../../core-ui/shortcut/shortcut.service';

const PLUGIN_ID = 'test-plugin';

describe('PluginIndexComponent', () => {
  let fixture: ComponentFixture<PluginIndexComponent>;
  let component: PluginIndexComponent;
  let pluginService: jasmine.SpyObj<PluginService>;
  let pluginBridge: jasmine.SpyObj<PluginBridgeService>;
  let shortcutService: jasmine.SpyObj<ShortcutService>;

  const setup = async (taskDetailContext?: {
    taskId: string;
    blockId: string;
  }): Promise<void> => {
    pluginService = jasmine.createSpyObj<PluginService>('PluginService', [
      'isInitialized',
      'initializePlugins',
      'getPluginIndexHtml',
      'getAllPlugins',
      'getBaseCfg',
      'getPluginIframeGeneration',
      'activatePlugin',
      'pluginStates',
    ]);
    pluginService.pluginStates.and.returnValue(new Map());
    pluginService.activatePlugin.and.resolveTo(null);
    pluginService.isInitialized.and.returnValue(true);
    pluginService.getPluginIndexHtml.and.returnValue(
      '<!doctype html><html><head></head><body><div id="root"></div></body></html>',
    );
    pluginService.getAllPlugins.and.resolveTo([
      { manifest: { id: PLUGIN_ID, iFrame: true }, error: null } as never,
    ]);
    pluginService.getBaseCfg.and.resolveTo({} as never);
    pluginService.getPluginIframeGeneration.and.returnValue(0);

    pluginBridge = jasmine.createSpyObj<PluginBridgeService>('PluginBridgeService', [
      'createBoundMethods',
      'sendMessageToPlugin',
    ]);
    pluginBridge.createBoundMethods.and.returnValue({} as never);
    pluginBridge.sendMessageToPlugin.and.resolveTo('translated');

    shortcutService = jasmine.createSpyObj<ShortcutService>('ShortcutService', [
      'handleKeyDown',
    ]);
    shortcutService.handleKeyDown.and.resolveTo();

    const cleanupService = jasmine.createSpyObj<PluginCleanupService>(
      'PluginCleanupService',
      ['registerIframe', 'cleanupPlugin'],
    );

    await TestBed.configureTestingModule({
      imports: [PluginIndexComponent, NoopAnimationsModule],
      providers: [
        provideTranslateService(),
        { provide: PluginService, useValue: pluginService },
        { provide: PluginBridgeService, useValue: pluginBridge },
        { provide: PluginCleanupService, useValue: cleanupService },
        { provide: LayoutService, useValue: { isPanelResizing: signal(false) } },
        { provide: GlobalThemeService, useValue: { isDarkTheme: signal(false) } },
        { provide: CustomThemeService, useValue: { appliedThemeVersion: signal(0) } },
        { provide: ShortcutService, useValue: shortcutService },
        { provide: ActivatedRoute, useValue: { paramMap: EMPTY } },
        { provide: Router, useValue: jasmine.createSpyObj('Router', ['navigate']) },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(PluginIndexComponent);
    component = fixture.componentInstance;
    // The side-panel container drives the component via this input.
    fixture.componentRef.setInput('directPluginId', PLUGIN_ID);
    fixture.componentRef.setInput('showFullUI', false);
    fixture.componentRef.setInput('useSidePanelConfig', true);
    if (taskDetailContext) {
      fixture.componentRef.setInput('taskDetailContext', taskDetailContext);
    }
    // contentWindow only exists for a connected iframe.
    document.body.appendChild(fixture.nativeElement);

    await component.ngOnInit();
    fixture.detectChanges();
  };

  afterEach(() => {
    fixture?.destroy();
    fixture?.nativeElement?.remove();
  });

  const getIframe = (): HTMLIFrameElement =>
    fixture.nativeElement.querySelector('iframe[data-plugin-iframe]');

  describe('app shortcuts inside the plugin iframe', () => {
    const pressInIframe = (
      init: KeyboardEventInit,
      onTarget?: HTMLElement,
    ): KeyboardEvent => {
      const win = getIframe().contentWindow!;
      const ev = new (win as unknown as typeof globalThis).KeyboardEvent('keydown', {
        bubbles: true,
        cancelable: true,
        ...init,
      });
      (onTarget ?? win.document.body).dispatchEvent(ev);
      return ev;
    };

    it('forwards modifier combos to the app shortcut handler once the iframe loads', async () => {
      await setup();
      component.onIframeLoad();

      const metaEv = pressInIframe({ key: ',', metaKey: true });
      const ctrlEv = pressInIframe({ key: 'p', ctrlKey: true });
      const altEv = pressInIframe({ key: 'n', altKey: true });

      expect(shortcutService.handleKeyDown.calls.allArgs()).toEqual([
        [metaEv],
        [ctrlEv],
        [altEv],
      ]);
    });

    it('keeps plain keys inside the plugin view', async () => {
      await setup();
      component.onIframeLoad();

      // Plain and Shift-only keys would otherwise act on the task selection.
      pressInIframe({ key: 'd' });
      pressInIframe({ key: 'Backspace' });
      pressInIframe({ key: 'T', shiftKey: true });

      expect(shortcutService.handleKeyDown).not.toHaveBeenCalled();
    });

    it('leaves combos the plugin handled itself', async () => {
      await setup();
      component.onIframeLoad();
      const doc = getIframe().contentWindow!.document;
      doc.addEventListener('keydown', (e) => e.preventDefault());

      pressInIframe({ key: 'p', ctrlKey: true });

      expect(shortcutService.handleKeyDown).not.toHaveBeenCalled();
    });
  });

  it('renders the plugin iframe after loading', async () => {
    await setup();
    expect(getIframe()).toBeTruthy();
    expect(component.isLoading()).toBe(false);
    expect(getIframe().srcdoc).not.toContain('"taskDetail":');
  });

  it('sets the task context on the embedded iframe', async () => {
    await setup({ taskId: 'task<1', blockId: 'summary' });
    const match = getIframe().srcdoc.match(/"taskDetail":(\{[^}]+\})/);
    expect(match?.[1]).toContain('\\u003c');
    expect(JSON.parse(match![1])).toEqual({ taskId: 'task<1', blockId: 'summary' });
  });

  it('applies PLUGIN_IFRAME_SANDBOX (including allow-downloads) to the iframe', async () => {
    await setup();
    const sandbox = getIframe().getAttribute('sandbox');
    expect(sandbox).toBe(PLUGIN_IFRAME_SANDBOX);
    expect(sandbox).toContain('allow-downloads');
  });

  // A theme switch between building srcdoc and its load hits about:blank, so
  // the load itself must re-copy the tokens.
  it('re-copies the theme tokens when the plugin iframe loads', async () => {
    await setup();
    const iframe = getIframe();
    const getThemeStyle = (): HTMLElement | null | undefined =>
      iframe.contentDocument?.getElementById('injected-theme-vars');
    const start = Date.now();
    while (!getThemeStyle() && Date.now() - start < 2000) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    getThemeStyle()!.textContent = 'stale';

    component.onIframeLoad();

    expect(getThemeStyle()!.textContent).toContain(':root');
  });

  // Enabling a plugin flips isEnabled before its assets are fetched; opening the
  // plugin in that window used to fail with "Plugin index.html not loaded".
  it('waits for an in-flight activation before reading index.html', async () => {
    const html = '<!doctype html><html><body></body></html>';
    await setup();
    pluginService.getPluginIndexHtml.and.returnValues(null, html);
    pluginService.pluginStates.and.returnValue(
      new Map([[PLUGIN_ID, { status: 'loading' } as never]]),
    );

    await component['_loadPluginIndex'](PLUGIN_ID);

    expect(pluginService.activatePlugin).toHaveBeenCalledWith(PLUGIN_ID);
    expect(component.error()).toBeNull();
    expect(component.isLoading()).toBe(false);
  });

  it('drops a load whose plugin was switched away from during the wait', async () => {
    await setup();
    pluginService.pluginStates.and.returnValue(
      new Map([['other-plugin', { status: 'loading' } as never]]),
    );
    pluginService.getPluginIndexHtml.and.returnValue(null);
    pluginService.activatePlugin.and.callFake(async () => {
      pluginService.getPluginIndexHtml.and.returnValue('<html>other</html>');
      return null;
    });

    await component['_loadPluginIndex']('other-plugin');

    expect(pluginService.activatePlugin).toHaveBeenCalledWith('other-plugin');
    expect(String(component.iframeSrcdoc())).not.toContain('<html>other</html>');
    expect(component.error()).toBeNull();
  });

  // ngOnDestroy has already removed the message listener by the time the wait
  // resumes; a listener added afterwards would never be removed.
  it('drops a load whose component was destroyed during the wait', async () => {
    await setup();
    pluginService.pluginStates.and.returnValue(
      new Map([[PLUGIN_ID, { status: 'loading' } as never]]),
    );
    pluginService.getPluginIndexHtml.and.returnValue(null);
    pluginService.activatePlugin.and.callFake(async () => {
      pluginService.getPluginIndexHtml.and.returnValue('<html>late</html>');
      fixture.destroy();
      return null;
    });
    const addListenerSpy = spyOn(window, 'addEventListener').and.callThrough();

    await component['_loadPluginIndex'](PLUGIN_ID);

    expect(addListenerSpy).not.toHaveBeenCalledWith('message', jasmine.any(Function));
    expect(String(component.iframeSrcdoc())).not.toContain('<html>late</html>');
  });

  it('still reports a missing index.html when the plugin is not loading', async () => {
    await setup();
    pluginService.getPluginIndexHtml.and.returnValue(null);

    await expectAsync(component['_loadPluginIndex'](PLUGIN_ID)).toBeRejectedWithError(
      'Plugin index.html not loaded',
    );
    expect(pluginService.activatePlugin).not.toHaveBeenCalled();
  });

  // Regression for #8394: with zoneless change detection the @ViewChild can be
  // assigned only AFTER the srcdoc iframe posts its first (tokenless)
  // PLUGIN_MESSAGE. The host must still attribute that message to the iframe via
  // the live DOM, or the message is dropped forever and the panel stays blank.
  it('handles a plugin message even when the @ViewChild iframeRef is not set', async () => {
    await setup();
    const iframe = getIframe();
    expect(iframe.contentWindow).toBeTruthy();

    // Stand in for the race: under zoneless CD the @ViewChild can still be
    // unassigned when the iframe posts its first message. Clearing it proves
    // message handling no longer depends on iframeRef (the old code read it
    // here and dropped the message); attribution comes from the live DOM.
    (component as unknown as { iframeRef?: unknown }).iframeRef = undefined;

    window.dispatchEvent(
      new MessageEvent('message', {
        source: iframe.contentWindow,
        data: {
          type: PluginIframeMessageType.MESSAGE,
          messageId: 'm1',
          message: { type: 'translate', payload: { key: 'HOME.TITLE' } },
        },
      }),
    );

    expect(pluginBridge.sendMessageToPlugin).toHaveBeenCalledWith(PLUGIN_ID, {
      type: 'translate',
      payload: { key: 'HOME.TITLE' },
    });
  });

  it('ignores messages whose source is not this plugin iframe', async () => {
    await setup();

    // A message from a foreign window (e.g. another plugin's iframe) must not be
    // answered with this plugin's bridge — isolation is preserved.
    window.dispatchEvent(
      new MessageEvent('message', {
        source: window,
        data: {
          type: PluginIframeMessageType.MESSAGE,
          messageId: 'm2',
          message: { type: 'translate', payload: { key: 'HOME.TITLE' } },
        },
      }),
    );

    expect(pluginBridge.sendMessageToPlugin).not.toHaveBeenCalled();
  });
});

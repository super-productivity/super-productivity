import { PluginBridgeService } from '../plugin-bridge.service';
import { PluginBaseCfg, PluginManifest } from '../plugin-api.model';
import { PluginHooks, PluginIframeMessageType } from '@super-productivity/plugin-api';
import { PluginLog } from '../../core/log';
import { PLUGIN_UI_KIT_CSS } from './plugin-ui-kit.css';
import { PluginBeforeCloseIframe } from './plugin-before-close-iframe';
import { PLUGIN_THEME_VAR_NAMES } from './plugin-theme-vars';
import {
  IGNORED_PROBES,
  PLUGIN_API_MEMBER_NAMES,
  PLUGIN_API_TYPES_URL,
  unknownPluginApiMemberMessage,
} from './unknown-plugin-api-member.util';

/**
 * Simplified plugin iframe utilities following KISS principles.
 * One way to do things, no complex options.
 */

export interface PluginIframeConfig {
  pluginId: string;
  manifest: PluginManifest;
  indexHtml: string;
  baseCfg: PluginBaseCfg;
  pluginBridge: PluginBridgeService;
  bridgeToken: string;
  bridgeGeneration: number;
  beforeClose?: PluginBeforeCloseIframe;
  boundMethods?: ReturnType<typeof PluginBridgeService.prototype.createBoundMethods>;
}

// `allow-same-origin` is required: without it the iframe runs on an opaque origin
// that does NOT paint when the host page is served over file:// (packaged desktop),
// blanking every plugin UI (#8467) — even though scripts run and the DOM builds.
//
// The trade-off is that a same-origin iframe can read `window.parent.ea` directly,
// bypassing the filtered postMessage bridge. That gap is accepted for now because it
// only affects explicitly-installed plugins and the same `window.ea` reach already
// exists via the background `plugin.js` runner (new Function in the host renderer);
// the most dangerous capability (nodeExecution) stays gated by main-process consent.
// The durable fix that restores opaque-origin isolation AND rendering is serving the
// renderer from a registered `app://` scheme instead of file:// (tracked separately).
export const PLUGIN_IFRAME_SANDBOX =
  'allow-scripts allow-same-origin allow-forms allow-popups allow-modals allow-downloads';

const ALLOWED_IFRAME_API_METHODS = new Set([
  'getTasks',
  'getArchivedTasks',
  'getCurrentContextTasks',
  'getSelectedTask',
  'getFocusedTask',
  'selectTask',
  'reInitData',
  'updateTask',
  'addTask',
  'deleteTask',
  'batchUpdateForProject',
  'reorderTasks',
  'getAllProjects',
  'addProject',
  'updateProject',
  'deleteProject',
  'getProjectTree',
  'moveProjectsToFolders',
  'getAllTags',
  'addTag',
  'updateTag',
  'addTaskRepeatCfg',
  'updateTaskRepeatCfg',
  'showSnack',
  'notify',
  'request',
  'startOAuthFlow',
  'clearOAuthToken',
  'translate',
  'formatDate',
  'getCurrentLanguage',
  'openDialog',
  'showIndexHtmlAsView',
  'showIndexHtmlInSidePanel',
  'showInWorkContext',
  'closeWorkContextView',
  'getActiveWorkContext',
  'getDayContext',
  'startTracking',
  'stopTracking',
  'openProject',
  'getAppState',
  'persistDataSynced',
  'loadPersistedData',
  'onBeforeAppClose',
  'triggerSync',
  'listSyncedDataKeys',
  'registerHook',
  'registerWorkContextHeaderButton',
  'executeNodeScript',
  'dispatchAction',
  'setCounter',
  'getCounter',
  'incrementCounter',
  'decrementCounter',
  'deleteCounter',
  'getAllCounters',
  'getAllSimpleCounters',
]);

const isTransparentCssValue = (value: string): boolean => {
  const normalized = value.trim().replace(/\s+/g, '').toLowerCase();
  if (!normalized || normalized === 'transparent') {
    return true;
  }
  if (/^#[\da-f]{3}0$/.test(normalized) || /^#[\da-f]{6}00$/.test(normalized)) {
    return true;
  }
  if (/^.+\/0(?:\.0+)?%?\)$/.test(normalized)) {
    return true;
  }
  return /^(?:rgba?|hsla?)\([^,]+,[^,]+,[^,]+,0(?:\.0+)?%?\)$/.test(normalized);
};

const getPluginSurfaceVar = (
  preferredSurface: string,
  fallbackSurface: string,
  baseSurface: string,
): string => {
  if (!isTransparentCssValue(preferredSurface)) {
    return preferredSurface;
  }
  return isTransparentCssValue(fallbackSurface) ? baseSurface : fallbackSurface;
};

const HAS_DIALOG_BUTTON_HANDLER = '__hasDialogButtonHandler';

const THEME_VARS_STYLE_ID = 'injected-theme-vars';

/** The host's theme tokens as a `:root` rule; see PLUGIN_THEME_VAR_NAMES. */
const createThemeVarsCss = (): string => {
  const isDarkTheme = document.body.classList.contains('isDarkTheme');
  // CSS variables are defined on body, not :root!
  const computedStyle = getComputedStyle(document.body);
  const getVar = (name: string): string => computedStyle.getPropertyValue(name).trim();
  const cardBg = getPluginSurfaceVar(
    getVar('--card-bg'),
    getVar('--bg-lighter'),
    getVar('--bg'),
  );
  const themeVars = PLUGIN_THEME_VAR_NAMES.map(
    (name) => `        ${name}: ${getVar(name)};`,
  ).join('\n');

  return `
      :root {
${themeVars}
        --card-bg: ${cardBg};
        --c-warn-contrast: ${getVar('--palette-warn-contrast-500')};
        --is-dark-theme: ${isDarkTheme ? '1' : '0'};
      }`;
};

const readCssRules = (sheet: CSSStyleSheet): CSSRule[] => {
  try {
    return Array.from(sheet.cssRules);
  } catch {
    // Cross-origin sheets refuse rule access; the app bundles its fonts, so
    // such a sheet holds none of them.
    return [];
  }
};

/**
 * The host's `@font-face` rules (bundled Open Sans, Material Symbols) with
 * absolute URLs. A srcdoc iframe shares no stylesheets with the host: without
 * these, plugin text falls back to a system font wherever the app ships its own
 * (e.g. Linux), and icon ligatures render as plain words.
 */
const createHostFontFaceCss = (): string =>
  Array.from(document.styleSheets)
    .flatMap((sheet) => {
      // `href` can be relative in some hosts; resolve it before using it as a base
      const baseUrl = new URL(sheet.href ?? document.baseURI, document.baseURI);
      return readCssRules(sheet)
        .filter((rule): rule is CSSFontFaceRule => rule instanceof CSSFontFaceRule)
        .map((rule) =>
          rule.cssText.replace(
            /url\((['"]?)([^'")]+)\1\)/g,
            (_match, _quote, url: string) => `url("${new URL(url, baseUrl).href}")`,
          ),
        );
    })
    .join('\n');

/**
 * Create CSS injection for plugins: host fonts, theme tokens and base styles.
 */
export const createPluginCssInjection = (): string => {
  return `
    <style id="injected-fonts">${createHostFontFaceCss()}</style>
    <style id="${THEME_VARS_STYLE_ID}">${createThemeVarsCss()}</style>
    <style id="injected-base">
      body {
        background: transparent;
        color: var(--text-color);
        font-family: var(--font-primary-stack);
      }

      /* Custom scrollbar styles for plugins */
      :root {
        scrollbar-color: var(--scrollbar-thumb) var(--scrollbar-track);
        scrollbar-width: thin;
      }

      ::-webkit-scrollbar {
        width: 4px;
        height: 4px;
      }

      /* Track */
      ::-webkit-scrollbar-track {
        background: var(--scrollbar-track);
        border-radius: 4px;
      }

      /* Handle */
      ::-webkit-scrollbar-thumb {
        background: var(--scrollbar-thumb);
        border-radius: 16px;
      }

      /* Handle on hover */
      ::-webkit-scrollbar-thumb:hover {
        background: var(--scrollbar-thumb-hover);
      }
    </style>
  `;
};

/**
 * Re-copy the host theme tokens into a rendered plugin iframe, so a theme
 * switch reaches open plugin views without reloading them (and their state).
 */
export const refreshPluginTheme = (iframe: HTMLIFrameElement): void => {
  const style = iframe.contentDocument?.getElementById(THEME_VARS_STYLE_ID);
  if (style) {
    style.textContent = createThemeVarsCss();
  }
};

/**
 * Create the plugin API script - simple and direct
 */
export const createPluginApiScript = (config: PluginIframeConfig): string => {
  return `
    <script>
      (function() {
        let callId = 0;
        const bridgeToken = ${JSON.stringify(config.bridgeToken)};
        const bridgeGeneration = ${JSON.stringify(config.bridgeGeneration)};
        const pendingCalls = new Map();
        const dialogButtonHandlers = new Map();
        const hookHandlers = new Map(); // Store hook handlers by hook type
        const workContextBtnHandlers = new Map(); // button label -> onClick
        let beforeCloseHandler = null;
        const beforeCloseCalls = new Map();
        function abortBeforeClose(requestId) {
          const pending = beforeCloseCalls.get(requestId);
          if (pending) {
            beforeCloseCalls.delete(requestId);
            clearTimeout(pending.timer);
            pending.controller.abort();
          }
        }

        // Handle responses from parent
        window.addEventListener('message', function(event) {
          // Accept messages only from the host (our parent window).
          // Without this check, any other iframe / sibling window could
          // spoof API responses, hook events, or work-context button
          // clicks. The host always posts via the iframe's contentWindow,
          // so event.source will be window.parent in the legitimate case.
          if (event.source !== window.parent) return;
          const data = event.data;
          if (data?.type === '${PluginIframeMessageType.BEFORE_CLOSE_ABORT}') {
            abortBeforeClose(data.requestId);
            return;
          }
          if (data?.type === '${PluginIframeMessageType.BEFORE_CLOSE}') {
            const handler = beforeCloseHandler;
            const controller = new AbortController();
            const timer = setTimeout(() => abortBeforeClose(data.requestId), Math.max(0, data.deadlineAt - Date.now()));
            beforeCloseCalls.set(data.requestId, { controller, timer });
            if (data.deadlineAt <= Date.now()) abortBeforeClose(data.requestId);
            Promise.resolve().then(() => {
              if (!handler) throw new Error('Before-close callback is not registered');
              if (!controller.signal.aborted) return handler({ deadlineAt: data.deadlineAt, signal: controller.signal });
            }).then(() => {
              if (!controller.signal.aborted) window.parent.postMessage({
                type: '${PluginIframeMessageType.BEFORE_CLOSE_RESULT}', bridgeToken, bridgeGeneration,
                requestId: data.requestId
              }, '*');
            }, (error) => {
              if (!controller.signal.aborted) window.parent.postMessage({
                type: '${PluginIframeMessageType.BEFORE_CLOSE_RESULT}', bridgeToken, bridgeGeneration,
                requestId: data.requestId, error: error instanceof Error ? error.message : 'Before-close callback failed'
              }, '*');
            }).finally(() => abortBeforeClose(data.requestId));
            return;
          }
          if (data?.type === '${PluginIframeMessageType.API_RESPONSE}' && data.callId) {
            const resolver = pendingCalls.get(data.callId);
            if (resolver) {
              pendingCalls.delete(data.callId);
              resolver.resolve(data.result);
            }
          } else if (data?.type === '${PluginIframeMessageType.API_ERROR}' && data.callId) {
            const resolver = pendingCalls.get(data.callId);
            if (resolver) {
              pendingCalls.delete(data.callId);
              resolver.reject(new Error(data.error));
            }
          } else if (data?.type === '${PluginIframeMessageType.DIALOG_BUTTON_CLICK}') {
            // Handle dialog button clicks
            const key = data.dialogCallId + ':' + data.buttonIndex;
            const handler = dialogButtonHandlers.get(key);
            if (handler) {
              Promise.resolve()
                .then(() => handler())
                .then((result) => {
                  window.parent.postMessage({
                    type: '${PluginIframeMessageType.DIALOG_BUTTON_RESPONSE}',
                    bridgeToken: bridgeToken,
                    bridgeGeneration: bridgeGeneration,
                    dialogCallId: data.dialogCallId,
                    buttonIndex: data.buttonIndex,
                    result: result
                  }, '*');
                })
                .catch((error) => {
                  window.parent.postMessage({
                    type: '${PluginIframeMessageType.DIALOG_BUTTON_RESPONSE}',
                    bridgeToken: bridgeToken,
                    bridgeGeneration: bridgeGeneration,
                    dialogCallId: data.dialogCallId,
                    buttonIndex: data.buttonIndex,
                    error: error instanceof Error ? error.message : 'Unknown dialog button error'
                  }, '*');
                });
            }
          } else if (data?.type === '${PluginIframeMessageType.WORK_CONTEXT_BTN_CLICK}') {
            const handler = workContextBtnHandlers.get(data.buttonHandlerId);
            if (handler) {
              try {
                handler(data.ctx);
              } catch (error) {
                console.error('Plugin work-context button handler error:', error);
              }
            }
          } else if (data?.type === '${PluginIframeMessageType.HOOK_EVENT}') {
            // Handle hook events
            const handlers = hookHandlers.get(data.hook);
            if (handlers && handlers.length > 0) {
              handlers.forEach(handler => {
                try {
                  handler(data.payload);
                } catch (error) {
                  // console, not PluginLog: this runs inside the iframe, where
                  // the host's PluginLog global does not exist.
                  console.error('Plugin hook handler error:', error);
                }
              });
            }
          }
        });

        // Simple API call function
        function callApi(method, args) {
          return new Promise((resolve, reject) => {
            const id = ++callId;
            pendingCalls.set(id, { resolve, reject });

            // Special handling for openDialog to store button handlers
            let processedArgs = args;
            if (method === 'openDialog' && args && args[0] && args[0].buttons) {
              processedArgs = [...args];
              processedArgs[0] = {
                ...args[0],
                buttons: args[0].buttons.map((button, index) => {
                  if (button.onClick) {
                    // Store the handler
                    const key = id + ':' + index;
                    dialogButtonHandlers.set(key, button.onClick);
                    // Remove onClick from serialized data
                    const { onClick, ...buttonWithoutHandler } = button;
                    return { ...buttonWithoutHandler, ${HAS_DIALOG_BUTTON_HANDLER}: true };
                  }
                  return button;
                })
              };
            }

            // Special handling for registerHook to store handlers locally
            if (method === 'registerHook' && args && args.length >= 2) {
              const [hook, handler] = args;
              if (typeof handler === 'function') {
                // Store handler locally
                if (!hookHandlers.has(hook)) {
                  hookHandlers.set(hook, []);
                }
                hookHandlers.get(hook).push(handler);

                // Pass a placeholder to parent - parent will send events back to us
                processedArgs = [hook, 'IFRAME_HANDLER'];
              } else {
                processedArgs = args;
              }
            }

            window.parent.postMessage({
              type: '${PluginIframeMessageType.API_CALL}',
              bridgeToken: bridgeToken,
              bridgeGeneration: bridgeGeneration,
              method: method,
              args: processedArgs || [],
              callId: id
            }, '*');

            // Timeout after 30 seconds; sign-in waits on the user, so it gets
            // the host's OAUTH_REDIRECT_TIMEOUT_MS (5 min, plugin-oauth.service) plus a margin.
            setTimeout(() => {
              if (pendingCalls.has(id)) {
                pendingCalls.delete(id);
                reject(new Error('API call timeout'));
              }
            }, method === 'startOAuthFlow' ? 330000 : 30000);
          });
        }

        function unsupportedIframeRegistration(method) {
          return () => Promise.reject(
            new Error(method + ' is only supported in plugin.js, not iframe index.html')
          );
        }

        // Create the PluginAPI object with all methods
        const pluginApi = {
          cfg: ${JSON.stringify(config.baseCfg).replace(/</g, '\\u003c')},

          // Add Hooks enum (kept in sync with PluginHooks via JSON.stringify
          // of the real source — no hand-edited mirror to drift).
          Hooks: ${JSON.stringify({ ...PluginHooks })},

          // Task methods
          getTasks: () => callApi('getTasks'),
          getArchivedTasks: () => callApi('getArchivedTasks'),
          getCurrentContextTasks: () => callApi('getCurrentContextTasks'),
          getSelectedTask: () => callApi('getSelectedTask'),
          getFocusedTask: () => callApi('getFocusedTask'),
          selectTask: (taskId) => callApi('selectTask', [taskId]),
          reInitData: () => callApi('reInitData'),
          updateTask: (taskId, updates, options) =>
            callApi('updateTask', options ? [taskId, updates, options] : [taskId, updates]),
          addTask: (taskData) => callApi('addTask', [taskData]),
          deleteTask: (taskId) => callApi('deleteTask', [taskId]),
          batchUpdateForProject: (request) => callApi('batchUpdateForProject', [request]),

          // Project methods
          getAllProjects: () => callApi('getAllProjects'),
          addProject: (projectData) => callApi('addProject', [projectData]),
          updateProject: (projectId, updates) => callApi('updateProject', [projectId, updates]),
          deleteProject: (projectId) => callApi('deleteProject', [projectId]),
          getProjectTree: () => callApi('getProjectTree'),
          moveProjectsToFolders: (moves) => callApi('moveProjectsToFolders', [moves]),

          // Tag methods
          getAllTags: () => callApi('getAllTags'),
          addTag: (tagData) => callApi('addTag', [tagData]),
          updateTag: (tagId, updates) => callApi('updateTag', [tagId, updates]),

          // Task repeat config methods
          addTaskRepeatCfg: (taskId, schedule) => callApi('addTaskRepeatCfg', [taskId, schedule]),
          updateTaskRepeatCfg: (repeatCfgId, updates) => callApi('updateTaskRepeatCfg', [repeatCfgId, updates]),

          // Task ordering
          reorderTasks: (taskIds, contextId, contextType) => callApi('reorderTasks', [taskIds, contextId, contextType]),

          // UI methods
          // A snack action's onClick cannot cross postMessage (DataCloneError would drop
          // the whole snack); show the message without the button instead.
          showSnack: (cfg) => {
            const { action, ...rest } = cfg || {};
            return callApi('showSnack', [rest]);
          },
          notify: (cfg) => callApi('notify', [cfg]),
          request: (url, options) => callApi('request', [url, options]),
          // published, unscoped OAuth API only — tokenKey is a host ↔ bundled
          // Google Calendar contract
          startOAuthFlow: (config) => callApi('startOAuthFlow', [config]),
          clearOAuthToken: () => callApi('clearOAuthToken'),
          openDialog: (cfg) => callApi('openDialog', [cfg]),
          showIndexHtmlAsView: () => callApi('showIndexHtmlAsView'),
          showIndexHtmlInSidePanel: () => callApi('showIndexHtmlInSidePanel'),
          showInWorkContext: () => callApi('showInWorkContext'),
          closeWorkContextView: () => callApi('closeWorkContextView'),
          getActiveWorkContext: () => callApi('getActiveWorkContext'),
          getDayContext: () => callApi('getDayContext'),
          startTracking: (taskId) => callApi('startTracking', [taskId]),
          stopTracking: () => callApi('stopTracking'),
          openProject: (projectId) => callApi('openProject', [projectId]),
          getAppState: () => callApi('getAppState'),

          // Persistence methods (optional second arg = key, forwarded by callApi)
          persistDataSynced: (data, key) => callApi('persistDataSynced', [data, key]),
          loadPersistedData: (key) => callApi('loadPersistedData', [key]),
          loadSyncedData: (key) => callApi('loadPersistedData', [key]), // Alias
          triggerSync: () => callApi('triggerSync'),
          listSyncedDataKeys: (prefix) => callApi('listSyncedDataKeys', [prefix]),

          onBeforeAppClose: (handler) => {
            if (handler !== null && typeof handler !== 'function') return Promise.reject(new Error('Expected a callback or null'));
            beforeCloseHandler = handler;
            return callApi('onBeforeAppClose', [handler === null ? null : 'IFRAME_HANDLER']).then((supported) => {
              if (!supported && beforeCloseHandler === handler) beforeCloseHandler = null;
              return supported;
            });
          },

          // Registration methods
          registerHook: (hook, handler) => callApi('registerHook', [hook, handler]),
          registerHeaderButton: unsupportedIframeRegistration('registerHeaderButton'),
          registerMenuEntry: unsupportedIframeRegistration('registerMenuEntry'),
          registerTaskContextMenuEntry: unsupportedIframeRegistration('registerTaskContextMenuEntry'),
          registerTaskDetailBlock: unsupportedIframeRegistration('registerTaskDetailBlock'),
          registerConfigHandler: unsupportedIframeRegistration('registerConfigHandler'),
          registerShortcut: unsupportedIframeRegistration('registerShortcut'),
          unregisterShortcut: unsupportedIframeRegistration('unregisterShortcut'),
          registerSidePanelButton: unsupportedIframeRegistration('registerSidePanelButton'),
          registerWorkContextHeaderButton: (cfg) => {
            // onClick is not structured-cloneable across postMessage; keep it
            // locally, keyed by the button's label, and send the rest of the
            // cfg. The host rebuilds onClick as a proxy and posts a
            // WORK_CONTEXT_BTN_CLICK back (carrying the label) on invocation.
            // Keying by label — which the host also dedups on — means
            // re-registering a button overwrites instead of leaking.
            workContextBtnHandlers.set(cfg.label, cfg.onClick);
            const { onClick, ...rest } = cfg;
            return callApi('registerWorkContextHeaderButton', [rest]);
          },

          // Node execution (if available)
          executeNodeScript: (request) => callApi('executeNodeScript', [request]),

          // Action dispatch
          dispatchAction: (action) => callApi('dispatchAction', [action]),

          // Simple counters
          setCounter: (id, value) => callApi('setCounter', [id, value]),
          getCounter: (id) => callApi('getCounter', [id]),
          incrementCounter: (id, incrementBy) => callApi('incrementCounter', [id, incrementBy]),
          decrementCounter: (id, decrementBy) => callApi('decrementCounter', [id, decrementBy]),
          deleteCounter: (id) => callApi('deleteCounter', [id]),
          getAllCounters: () => callApi('getAllCounters'),
          getAllSimpleCounters: () => callApi('getAllSimpleCounters'),

          // i18n
          translate: (key, params) => callApi('translate', [key, params]),
          formatDate: (date, format) => callApi('formatDate', [date, format]),
          getCurrentLanguage: () => callApi('getCurrentLanguage'),

          // Readiness signal for iframe plugins.
          //
          // NOTE — semantic difference from host-side onReady:
          // The host implementation pings the Electron IPC bridge with retry before
          // firing the callback (handles cold-boot races for nodeExecution plugins).
          // Here, we just fire on the next microtask. This is acceptable because:
          //   1. Iframe plugins are rendered on user navigation, long after host
          //      startup — the cold-boot window has already passed.
          //   2. executeNodeScript calls in iframe plugins proxy through the host
          //      via callApi(); the host applies its own ping logic per call site.
          // If iframe plugins ever auto-render at startup, route this through a
          // host-side RPC that calls PluginService._fireOnReady.
          onReady: (fn) => {
            queueMicrotask(() => {
              try {
                Promise.resolve(fn()).catch((err) => {
                  console.error('[Plugin] onReady callback error:', err);
                });
              } catch (err) {
                console.error('[Plugin] onReady callback error:', err);
              }
            });
          },

          // Teardown signal — no-op in iframes: the host unmounts the iframe on
          // unload, which takes its timers/listeners with it. Provided so plugin
          // code can call onUnload unconditionally on both execution paths.
          onUnload: (fn) => {},

          // Message handling
          onMessage: (handler) => {
            // Store the handler and set up message listener
            window.__pluginMessageHandler = handler;
            window.addEventListener('message', async (event) => {
              // Same origin-check rationale as the listener above —
              // accept only messages from our parent host.
              if (event.source !== window.parent) return;
              if (event.data?.type === '${PluginIframeMessageType.MESSAGE}' && window.__pluginMessageHandler) {
                try {
                  const result = await window.__pluginMessageHandler(event.data.message);
                  event.source?.postMessage({
                    type: '${PluginIframeMessageType.MESSAGE_RESPONSE}',
                    messageId: event.data.messageId,
                    result
                  }, '*');
                } catch (error) {
                  event.source?.postMessage({
                    type: '${PluginIframeMessageType.MESSAGE_ERROR}',
                    messageId: event.data.messageId,
                    error: error instanceof Error ? error.message : 'Unknown error'
                  }, '*');
                }
              }
            });
          }
        };

        // Name the real alternatives when plugin code reads a member the
        // iframe lacks (see unknown-plugin-api-member.util.ts); reads still
        // return undefined so feature detection keeps working.
        const unknownMemberMessage = (${unknownPluginApiMemberMessage.toString()});
        const knownMembers = ${JSON.stringify(PLUGIN_API_MEMBER_NAMES)};
        const ignoredProbes = ${JSON.stringify([...IGNORED_PROBES])};
        const warnedMembers = new Set();
        window.PluginAPI = new Proxy(pluginApi, {
          get: (target, prop) => {
            if (
              typeof prop === 'string' &&
              !(prop in target) &&
              !ignoredProbes.includes(prop) &&
              !warnedMembers.has(prop)
            ) {
              warnedMembers.add(prop);
              console.warn('[Plugin] ' + (knownMembers.includes(prop)
                ? 'PluginAPI.' + prop + ' is only available in plugin.js, not in iframe index.html.'
                : unknownMemberMessage(prop, knownMembers, '${PLUGIN_API_TYPES_URL}')));
            }
            return target[prop];
          },
        });

        // Notify parent that plugin is ready
        window.parent.postMessage({
          type: '${PluginIframeMessageType.READY}',
          bridgeToken: bridgeToken,
          bridgeGeneration: bridgeGeneration,
          pluginId: '${config.pluginId}'
        }, '*');
      })();
    </script>
  `;
};

/**
 * Build the full HTML document for a plugin UI iframe: the plugin's index.html
 * with the host CSS and the postMessage API bridge injected.
 *
 * The API script is injected at the START of <head>, before any plugin markup,
 * so `window.PluginAPI` exists synchronously for every plugin script —
 * including classic inline/blocking scripts that run at parse time. It was
 * previously appended before </body>, which left parse-time plugin code
 * without the API and pushed plugins into local-storage fallbacks that
 * silently bypass sync (#9526). The script only touches `window` /
 * `window.parent` (no DOM access), so running it before <body> exists is safe;
 * the host's only reaction to the (now earlier) READY message is a log line.
 *
 * Returned as a string for `iframe.srcdoc`, NOT a `blob:` URL: srcdoc is parsed
 * inline, so there is no blob URL lifecycle to track and revoke. The iframe is
 * same-origin with the host (see PLUGIN_IFRAME_SANDBOX — `allow-same-origin` is
 * required so it renders on packaged `file://` builds).
 */
export const buildPluginIframeHtml = (config: PluginIframeConfig): string => {
  const apiScript = createPluginApiScript(config);
  const cssInjection = createPluginCssInjection();
  const fullCssInjection =
    cssInjection + (config.manifest.uiKit !== false ? PLUGIN_UI_KIT_CSS : '');

  // CSS first (at start of head, so plugin styles come later and win by source
  // order), then the API script — both before any plugin content.
  const headInjection = fullCssInjection + apiScript;
  const html = config.indexHtml;
  const headMatch = html.match(/<head[^>]*>/i);

  if (headMatch) {
    const insertPos = headMatch.index! + headMatch[0].length;
    return html.slice(0, insertPos) + headInjection + html.slice(insertPos);
  }
  // No head tag: prepend — srcdoc fragments execute scripts in document order,
  // so the API script still runs before any plugin script.
  return headInjection + html;
};

/**
 * Handle plugin iframe messages - simple switch statement
 */
export const handlePluginMessage = async (
  event: MessageEvent,
  config: PluginIframeConfig,
): Promise<void> => {
  const { data } = event;

  if (!data || typeof data !== 'object') return;
  if (!isValidBridgeMessage(data, config)) return;

  // Ensure we have bound methods
  if (!config.boundMethods) {
    config.boundMethods = config.pluginBridge.createBoundMethods(
      config.pluginId,
      config.manifest,
    );
  }

  // Handle API calls
  if (data.type === PluginIframeMessageType.API_CALL && data.callId) {
    const { method, args = [], callId } = data;

    try {
      if (!ALLOWED_IFRAME_API_METHODS.has(method)) {
        throw new Error(`Unknown API method: ${method}`);
      }

      if (method === 'onBeforeAppClose') {
        const result =
          config.beforeClose?.register(event.source as Window, args[0]) ?? false;
        (event.source as Window)?.postMessage(
          { type: PluginIframeMessageType.API_RESPONSE, callId, result },
          '*',
        );
        return;
      }

      // For iframe plugins, we need to handle API calls differently
      // Some methods need special handling because the bridge methods have different signatures

      // registerWorkContextHeaderButton: the iframe keeps its onClick
      // locally, keyed by the button label; rebuild onClick here as a proxy
      // that posts WORK_CONTEXT_BTN_CLICK back into the iframe, where the
      // real handler is looked up by that same label.
      if (method === 'registerWorkContextHeaderButton' && args.length >= 1) {
        const rawCfg = args[0] as Record<string, unknown>;
        const handlerId = rawCfg.label;
        if (typeof handlerId !== 'string' || !handlerId) {
          throw new Error('registerWorkContextHeaderButton requires a string label');
        }
        const wrappedCfg = {
          ...rawCfg,
          onClick: (ctx: unknown): void => {
            (event.source as Window)?.postMessage(
              {
                type: PluginIframeMessageType.WORK_CONTEXT_BTN_CLICK,
                buttonHandlerId: handlerId,
                ctx,
              },
              '*',
            );
          },
        };
        const boundMethods = config.boundMethods as Record<string, unknown>;
        const fn = boundMethods.registerWorkContextHeaderButton as (
          c: unknown,
        ) => unknown;
        const result = await fn(wrappedCfg);
        event.source?.postMessage(
          {
            type: PluginIframeMessageType.API_RESPONSE,
            callId,
            result,
          },
          { targetOrigin: '*' },
        );
        return;
      }

      // For registerHook, we need to add the pluginId parameter when calling the bridge
      if (method === 'registerHook') {
        const bridge = config.pluginBridge as unknown as Record<
          string,
          (...args: unknown[]) => unknown
        >;
        // Special handling for registerHook - it needs pluginId as first parameter
        if (args.length >= 2) {
          const [hook, handlerPlaceholder] = args;
          PluginLog.log('Plugin iframe registerHook:', {
            // eslint-disable-next-line local-rules/no-user-content-in-logs -- grandfathered log baseline (2026-09), not yet triaged
            hook,
            // eslint-disable-next-line local-rules/no-user-content-in-logs -- grandfathered log baseline (2026-09), not yet triaged
            handlerPlaceholder,
            pluginId: config.pluginId,
          });

          let result;
          // If it's an iframe handler, create a proxy that sends events to iframe
          if (handlerPlaceholder === 'IFRAME_HANDLER') {
            const handler = (payload: unknown): void => {
              // Send hook event to iframe
              (event.source as Window)?.postMessage(
                {
                  type: PluginIframeMessageType.HOOK_EVENT,
                  hook: hook,
                  payload: payload,
                },
                '*' as const,
              );
            };
            result = await bridge.registerHook(config.pluginId, hook, handler);
          } else {
            throw new Error('Iframe registerHook calls must use IFRAME_HANDLER');
          }
          event.source?.postMessage(
            {
              type: PluginIframeMessageType.API_RESPONSE,
              callId,
              result,
            },
            { targetOrigin: '*' },
          );
          return;
        }
      }

      // Check if this method is available in bound methods
      const boundMethods = config.boundMethods as Record<string, unknown>;
      if (boundMethods && typeof boundMethods[method] === 'function') {
        // Use the bound method
        const result = await (boundMethods[method] as (...args: unknown[]) => unknown)(
          ...(args || []),
        );
        (event.source as Window)?.postMessage(
          {
            type: PluginIframeMessageType.API_RESPONSE,
            callId,
            result,
          },
          '*',
        );
        return;
      }

      // For other methods, call them on the bridge
      const bridge = config.pluginBridge as unknown as Record<
        string,
        (...args: unknown[]) => Promise<unknown>
      >;
      if (typeof bridge[method] !== 'function') {
        throw new Error(`Unknown API method: ${method}`);
      }

      // Special handling for openDialog with button handlers
      if (method === 'openDialog' && args.length >= 1) {
        // Special handling for dialog with button onClick handlers
        const dialogCfg = args[0];
        if (dialogCfg.buttons) {
          dialogCfg.buttons = dialogCfg.buttons.map(
            (button: Record<string, unknown>, index: number) => {
              if (button[HAS_DIALOG_BUTTON_HANDLER]) {
                const buttonCfg = { ...button };
                delete buttonCfg[HAS_DIALOG_BUTTON_HANDLER];
                // Replace function with a proxy that sends message back to iframe
                return {
                  ...buttonCfg,
                  onClick: async () => {
                    // Send message to iframe to execute the button handler
                    (event.source as Window)?.postMessage(
                      {
                        type: PluginIframeMessageType.DIALOG_BUTTON_CLICK,
                        buttonIndex: index,
                        dialogCallId: callId,
                      },
                      { targetOrigin: '*' },
                    );
                    // Wait for response
                    return new Promise((resolve, reject) => {
                      const handleResponse = (e: MessageEvent): void => {
                        if (
                          e.source === event.source &&
                          e.data?.bridgeToken === config.bridgeToken &&
                          e.data?.bridgeGeneration === config.bridgeGeneration &&
                          e.data?.type ===
                            PluginIframeMessageType.DIALOG_BUTTON_RESPONSE &&
                          e.data?.dialogCallId === callId &&
                          e.data?.buttonIndex === index
                        ) {
                          window.removeEventListener('message', handleResponse);
                          if (e.data.error) {
                            reject(new Error(e.data.error));
                          } else {
                            resolve(e.data.result);
                          }
                        }
                      };
                      window.addEventListener('message', handleResponse);
                    });
                  },
                };
              }
              return button;
            },
          );
        }
        const result = await bridge[method](dialogCfg);
        (event.source as Window)?.postMessage(
          {
            type: PluginIframeMessageType.API_RESPONSE,
            callId,
            result,
          },
          '*',
        );
      } else {
        // Normal method call
        const result = await bridge[method](...(args || []));
        (event.source as Window)?.postMessage(
          {
            type: PluginIframeMessageType.API_RESPONSE,
            callId,
            result,
          },
          '*',
        );
      }
    } catch (error) {
      (event.source as Window)?.postMessage(
        {
          type: PluginIframeMessageType.API_ERROR,
          callId,
          error: error instanceof Error ? error.message : 'Unknown error',
        },
        '*',
      );
    }
  }

  // Handle plugin message forwarding
  if (data.type === PluginIframeMessageType.MESSAGE && data.messageId) {
    try {
      // Forward the message to the plugin using the bridge
      const result = await config.pluginBridge.sendMessageToPlugin(
        config.pluginId,
        data.message,
      );

      // Send the response back to the iframe
      (event.source as Window)?.postMessage(
        {
          type: PluginIframeMessageType.MESSAGE_RESPONSE,
          messageId: data.messageId,
          result,
        },
        '*',
      );
    } catch (error) {
      (event.source as Window)?.postMessage(
        {
          type: PluginIframeMessageType.MESSAGE_ERROR,
          messageId: data.messageId,
          error: error instanceof Error ? error.message : 'Unknown error',
        },
        '*',
      );
    }
  }

  // Handle plugin ready
  if (data.type === PluginIframeMessageType.READY && data.pluginId === config.pluginId) {
    PluginLog.log(`Plugin ${config.pluginId} is ready`);
  }
};

const isValidBridgeMessage = (
  data: Record<string, unknown>,
  config: PluginIframeConfig,
): boolean => {
  const hostHandledTypes = new Set<unknown>([
    PluginIframeMessageType.API_CALL,
    PluginIframeMessageType.MESSAGE,
    PluginIframeMessageType.READY,
  ]);
  if (!hostHandledTypes.has(data.type)) {
    return true;
  }
  if (data.type === PluginIframeMessageType.MESSAGE) {
    // Legacy iframe UIs post raw plugin-to-plugin messages. PluginIndexComponent
    // source-checks the mounted iframe and verifies the current bridge generation
    // before calling into this handler.
    return true;
  }
  return (
    data.bridgeToken === config.bridgeToken &&
    data.bridgeGeneration === config.bridgeGeneration
  );
};

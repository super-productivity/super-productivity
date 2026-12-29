/* eslint-disable -- only for tests in Node */
/** The trial's engine in Node, with the app's own providers for files. */
import { LocalFileSyncElectron } from '../../../packages/sync-providers/src/local-file';
import { Dropbox } from '../../../packages/sync-providers/src/dropbox';
import { OneDrive } from '../../../packages/sync-providers/src/onedrive';
import { NextcloudProvider, Webdav } from '../../../packages/sync-providers/src/webdav';
import { FieldFiles } from '../../../src/app/field-sync/field-sync-files';
import { DEFECT } from '../../../src/app/field-sync/core/defect';
export * from '../review/device';
export { mergeRow, isAhead } from '../../../src/app/field-sync/core/kernel';
export { DEFECT };

const silent = () => undefined;
const logger: any = {
  log: silent,
  normal: silent,
  warn: silent,
  error: silent,
  critical: silent,
  err: silent,
  debug: silent,
  info: silent,
  verbose: silent,
};
const storeOf = (cfg: any): any => ({
  load: async () => cfg,
  setComplete: async (c: any) => void (cfg = c),
  updatePartial: async (c: any) => void (cfg = { ...cfg, ...c }),
});
const deps = (cfg: any, webFetch: typeof fetch): any => ({
  logger,
  platformInfo: { isNativePlatform: false, isAndroidWebView: false, isIosNative: false },
  webFetch: () => webFetch,
  nativeHttp: async () => Promise.reject(new Error('not here')),
  nativeHttpExecutor: async () => Promise.reject(new Error('not here')),
  credentialStore: storeOf(cfg),
});

export const makeProvider = (kind: string, o: any): any => {
  if (kind === 'webdav')
    return new Webdav(
      deps(
        {
          baseUrl: o.url,
          userName: o.user,
          password: o.password,
          syncFolderPath: o.folder,
        },
        o.fetch ?? fetch,
      ),
    );
  if (kind === 'nextcloud')
    return new NextcloudProvider(
      deps(
        {
          serverUrl: o.url,
          userName: o.user,
          password: o.password,
          syncFolderPath: o.folder,
        },
        o.fetch ?? fetch,
      ),
    );
  if (kind === 'dropbox')
    return new Dropbox(
      { appKey: 'test', basePath: '/' },
      deps({ accessToken: 'a', refreshToken: 'r' }, o.fetch),
    );
  if (kind === 'onedrive')
    return new OneDrive(
      {},
      {
        ...deps(
          {
            accessToken: 'a',
            refreshToken: 'r',
            clientId: 'c',
            tokenExpiresAt: Date.now() + 1e9,
            syncFolderPath: 'SP',
          },
          o.fetch,
        ),
        isElectron: false,
        addOAuthState: silent,
      },
    );
  if (kind === 'folder')
    return new LocalFileSyncElectron({
      logger,
      isElectron: true,
      fileAdapter: o.folder,
      credentialStore: storeOf({}),
      getMainSyncFolderPath: async () => '/',
      pickDirectory: async () => undefined,
    } as any);
  throw new Error(kind);
};

/** What `_exchange` gets from `FieldSyncFileAdapterService`. */
export const makeFiles = (engine: any, provider: any, key?: string): any => {
  const files = new FieldFiles({
    provider,
    isEncrypt: !!key,
    key,
    allRows: () => engine.allRows(),
  });
  return {
    files,
    askFiles: (q: any) => files.ask(q),
    noteSynced: silent,
    isOtherAccount: async () => false,
    setLastServerSeq: async () => undefined,
    getEncryptKey: async () => undefined,
  };
};

import { DestroyRef, inject, Injectable, InjectionToken } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { registerPlugin } from '@capacitor/core';
import { Store } from '@ngrx/store';
import { TranslateService } from '@ngx-translate/core';
import { concatMap, distinctUntilChanged, map, startWith, switchMap } from 'rxjs';
import { DataInitStateService } from '../../../core/data-init/data-init-state.service';
import { Log } from '../../../core/log';
import { SnackService } from '../../../core/snack/snack.service';
import { TaskSharedActions } from '../../../root-store/meta/task-shared.actions';
import { IS_IOS_NATIVE } from '../../../util/is-native-platform';
import { INBOX_PROJECT } from '../../project/project.const';
import { WorkContextType } from '../../work-context/work-context.model';
import { DEFAULT_TASK } from '../task.model';
import { T } from '../../../t.const';
import { iosInterface } from '../../ios/ios-interface';
import {
  CAPTURE_IMPORT_ERR,
  getCaptureImportErrorReason,
  NativeCaptureImporter,
  NativeCaptureSource,
} from '../native-capture/native-capture-importer.service';

interface IosShare {
  id: string;
  title: string;
  text: string;
}

export interface IosSharePlugin {
  getPending(): Promise<{ shares: IosShare[] }>;
  acknowledge(options: { id: string }): Promise<void>;
  setStrings(options: { strings: Record<string, string> }): Promise<void>;
}

export const IOS_SHARE = new InjectionToken<IosSharePlugin | null>('IOS_SHARE', {
  providedIn: 'root',
  factory: () => (IS_IOS_NATIVE ? registerPlugin<IosSharePlugin>('ShareInbox') : null),
});

const RECEIPTS_KEY = 'sp-ios-share-receipts';

/** The `F.IOS_SHARE` strings the share extension shows (`IMPORT_ERROR` is app-only). */
const EXTENSION_STRING_KEYS = [
  'SAVE',
  'DESTINATION',
  'NEXT_OPEN',
  'SAVE_ERROR',
  'INVALID',
] as const;

@Injectable({ providedIn: 'root' })
export class IosShareService {
  private _plugin = inject(IOS_SHARE);
  private _store = inject(Store);
  private _importer = inject(NativeCaptureImporter);
  private _destroyRef = inject(DestroyRef);
  private _snack = inject(SnackService);
  private _translate = inject(TranslateService);
  private _dataInitState = inject(DataInitStateService);

  start(): void {
    if (!this._plugin) {
      return;
    }
    this._handStringsToExtension(this._plugin);
    iosInterface.onResume$
      .pipe(
        startWith(null),
        concatMap(() =>
          this.importPending().catch((e: unknown) => {
            Log.err('iOS share import failed; pending captures retained', {
              reason: getCaptureImportErrorReason(e),
            });
            this._snack.open({ type: 'ERROR', msg: 'F.IOS_SHARE.IMPORT_ERROR' });
          }),
        ),
        takeUntilDestroyed(this._destroyRef),
      )
      .subscribe();
  }

  /**
   * The share extension cannot load the app's translations, so hand it its
   * strings in the app's language whenever that resolves or changes. A key
   * without a translation yet is left out, so the extension falls back to its
   * bundled English for it instead of showing the raw key.
   */
  private _handStringsToExtension(plugin: IosSharePlugin): void {
    const keys = EXTENSION_STRING_KEYS.map((key) => T.F.IOS_SHARE[key]);
    // Before the saved config loads, the language is the detected or fallback
    // one; handing that over would overwrite the user's choice from last time.
    this._dataInitState.isAllDataLoadedInitially$
      .pipe(
        switchMap(() => this._translate.stream(keys)),
        map((translated: Record<string, string>) => {
          const strings: Record<string, string> = {};
          for (const key of EXTENSION_STRING_KEYS) {
            const value = translated[T.F.IOS_SHARE[key]];
            if (value && value !== T.F.IOS_SHARE[key]) {
              strings[key] = value;
            }
          }
          return strings;
        }),
        distinctUntilChanged((a, b) => JSON.stringify(a) === JSON.stringify(b)),
        concatMap((strings) =>
          plugin.setStrings({ strings }).catch((e: unknown) => {
            Log.err('iOS share: could not hand strings to the extension', e);
          }),
        ),
        takeUntilDestroyed(this._destroyRef),
      )
      .subscribe();
  }

  /** Called serially at startup and on resume; the extension never writes app state. */
  async importPending(): Promise<void> {
    const plugin = this._plugin;
    if (!plugin) {
      return;
    }
    const source: NativeCaptureSource<IosShare> = {
      receiptsKey: RECEIPTS_KEY,
      getPending: async () => (await plugin.getPending()).shares,
      // The native extension enforces the same existing external-input limits.
      // Check again before a bridge payload becomes a synced task.
      isValid: (share) =>
        !!(share.title.trim() || share.text.trim()) && share.text.length <= 100_000,
      createTask: (share) => this._store.dispatch(addInboxTaskAction(share)),
      acknowledge: (id) => plugin.acknowledge({ id }),
    };
    const { invalid } = await this._importer.importPending(source);
    if (invalid > 0) {
      throw new Error(CAPTURE_IMPORT_ERR.INVALID_ENTRY);
    }
  }
}

const addInboxTaskAction = (
  share: IosShare,
): ReturnType<typeof TaskSharedActions.addTask> =>
  TaskSharedActions.addTask({
    task: {
      ...DEFAULT_TASK,
      id: share.id,
      title: (share.title.trim() || share.text.trim().split('\n')[0]).slice(0, 300),
      notes: share.text,
      projectId: INBOX_PROJECT.id,
      created: Date.now(),
    },
    workContextId: INBOX_PROJECT.id,
    workContextType: WorkContextType.PROJECT,
    isAddToBacklog: false,
    isAddToBottom: true,
    isIgnoreShortSyntax: true,
  });

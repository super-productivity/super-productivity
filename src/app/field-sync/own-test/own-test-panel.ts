import { Injector } from '@angular/core';
import { DB_SUFFIX } from '../is-field-sync.const';
import { FieldSyncEngineService } from '../field-sync-engine.service';
import { SyncWrapperService } from '../../imex/sync/sync-wrapper.service';
import { SyncProviderManager } from '../../op-log/sync-providers/provider-manager.service';
import { download } from '../../util/download';
import { DateService } from '../../core/date/date.service';
import { IS_IOS } from '../../util/is-ios';
import { IS_NATIVE_PLATFORM } from '../../util/is-native-platform';
import { deviceName, nameDevice, readOwnDiary } from './own-diary';
import { isQuiet, NOT_QUIET_KEY } from './own-test.const.on';

/**
 * The one thing on the screen that only the test app has: a small mark, and behind it the
 * button that saves the diary. It is no Angular component, so that nothing of the app has to
 * know it.
 */
export const showOwnTestPanel = (injector: Injector): void => {
  const mark = document.createElement('button');
  mark.textContent = 'TEST';
  mark.title = 'Field sync test: save the diary';
  mark.setAttribute('data-own-test', 'open');
  mark.style.cssText =
    'position:fixed;right:0;top:40%;z-index:99999;padding:6px 3px;border:0;' +
    'border-radius:6px 0 0 6px;background:#ed9564;color:#000;font:700 10px sans-serif;' +
    'writing-mode:vertical-rl;cursor:pointer;opacity:.75';
  mark.onclick = () => void open(injector);
  document.body.append(mark);
};

const el = <K extends keyof HTMLElementTagNameMap>(
  tag: K,
  text = '',
  css = '',
): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag);
  e.textContent = text;
  e.style.cssText = css;
  return e;
};

const open = async (injector: Injector): Promise<void> => {
  document.querySelector('[data-own-test=dialog]')?.remove();
  const engine = injector.get(FieldSyncEngineService);
  const dialog = el(
    'dialog',
    '',
    'width:min(92vw,420px);border:0;border-radius:12px;padding:20px;' +
      'background:#fff;color:#111;font:14px/1.45 sans-serif',
  );
  dialog.setAttribute('data-own-test', 'dialog');
  const wide =
    'display:block;width:100%;margin:12px 0 4px;padding:12px;border:0;' +
    'border-radius:8px;font:600 15px sans-serif;cursor:pointer;color:#000;background:';

  const day = (at?: number): string => (at ? new Date(at).toLocaleString() : 'never');
  const { startedAt, receivedUpTo } = engine.notebook?.head ?? {};
  const status = el(
    'p',
    `Diary since ${day(startedAt)}. Last sync: ${day(receivedUpTo)}. ` +
      `Not sent yet: ${engine.unsentCount}.`,
  );

  const label = el('label', 'Name of this device: ');
  const name = el('input', '', 'font:inherit;width:55%;color:#111;background:#eee');
  name.value = deviceName();
  name.onchange = () => nameDevice(name.value);
  label.append(name);

  const save = el('button', 'Save the diary', `${wide}#ed9564`);
  save.setAttribute('data-own-test', 'save');
  let ready: File | undefined;
  save.onclick = async () => {
    if (ready) {
      // Cancelling the menu keeps the file, so another tap opens it again.
      await navigator.share({ files: [ready] }).catch(() => undefined);
      return;
    }
    nameDevice(name.value);
    save.disabled = true;
    save.textContent = 'Syncing, then saving …';
    let note = '';
    // So that the files of all devices are about the same moment. It works without, too.
    try {
      if (injector.get(SyncProviderManager).getActiveProvider())
        await Promise.race([
          injector.get(SyncWrapperService).sync(true),
          new Promise((resolve) => setTimeout(resolve, 30_000)),
        ]);
    } catch {
      note = ' The sync before it failed.';
    }
    try {
      const diary = await readOwnDiary(injector);
      const file = `diary-${diary.device.name.replace(/[^\w-]+/g, '-')}-${injector.get(DateService).todayStr()}.json`;
      const text = JSON.stringify(diary);
      const shared = new File([text], file, { type: 'text/plain' });
      // An iPhone can't leave a download again in an app on the home screen, and it only opens
      // the menu for sharing right after a tap.
      if (IS_IOS && !IS_NATIVE_PLATFORM && navigator.canShare?.({ files: [shared] })) {
        ready = shared;
        save.textContent = 'Ready. Choose where to keep it';
      } else {
        await download(file, text);
        save.textContent = 'Saved. Save it again';
      }
      hint.textContent = `${file}: it has your task titles in it, so keep it to yourself.${note}`;
    } catch (e) {
      save.textContent = 'Save the diary';
      hint.textContent = `That did not work: ${(e as Error)?.message ?? e}`;
    }
    save.disabled = false;
  };
  const hint = el('p', '', 'font-size:12px;opacity:.8');

  const main = el('label', '', 'display:block;margin-top:14px');
  const box = el('input');
  box.type = 'checkbox';
  box.checked = !isQuiet();
  box.setAttribute('data-own-test', 'main');
  box.onchange = () => {
    localStorage.setItem(NOT_QUIET_KEY, String(box.checked));
    location.reload();
  };
  main.append(
    box,
    ' On this device I use this app instead of the normal one: show reminders, and use my ' +
      'issue providers and calendars. Close the normal app first.',
  );

  const close = el('button', 'Close', `${wide}#ddd`);
  close.onclick = () => dialog.close();
  dialog.onclose = () => dialog.remove();
  dialog.append(
    el('b', 'SP Field Test'),
    status,
    label,
    save,
    hint,
    main,
    el('p', `Data in this app only (…${DB_SUFFIX}).`, 'font-size:11px;opacity:.6'),
    close,
  );
  document.body.append(dialog);
  dialog.showModal();
};

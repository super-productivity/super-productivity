import { app } from 'electron';
import { execFile } from 'node:child_process';
import { access, readFile } from 'node:fs/promises';
import { constants } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import type { ElectronDistChannel } from './shared-with-frontend/get-dist-channel';

// electron-builder UUID.v5(appId, ELECTRON_BUILDER_NS_UUID), not a new installer
// identity. A contract test pins this to the builder's existing derivation.
export const NSIS_INSTALL_KEY = 'Software\\50dcac04-ae56-5b20-97aa-2c97dcd03d4b';
const execute = promisify(execFile);

export const registryInstallMatches = (output: string, executable: string): boolean => {
  const value = /^\s*InstallLocation\s+REG_SZ\s+(.+?)\s*$/im.exec(output)?.[1];
  return (
    !!value &&
    path.win32.resolve(value).toLowerCase() ===
      path.win32.dirname(path.win32.resolve(executable)).toLowerCase()
  );
};

/** Local-only provenance, never guessed from platform/channel alone. */
export const hasDesktopInstallOwnership = async (
  channel: ElectronDistChannel | null,
): Promise<boolean> => {
  if (!app.isPackaged || !['win-nsis', 'mac-dmg'].includes(channel ?? '')) return false;
  try {
    const metadata: unknown = JSON.parse(
      await readFile(path.join(app.getAppPath(), 'package.json'), 'utf8'),
    );
    // Release builds may set this only after the signed-upgrade acceptance gate.
    // Missing/old/unsigned/unvalidated build metadata remains manual-download.
    if (
      !metadata ||
      typeof metadata !== 'object' ||
      (metadata as Record<string, unknown>).desktopUpdateBuild !== 1
    )
      return false;
    const executable = app.getPath('exe');
    if (channel === 'win-nsis' && process.platform === 'win32') {
      const registry = path.join(
        process.env.SystemRoot ?? 'C:\\Windows',
        'System32',
        'reg.exe',
      );
      const query = async (hive: string): Promise<string> => {
        try {
          return (
            await execute(
              registry,
              [
                'query',
                `${hive}\\${NSIS_INSTALL_KEY}`,
                '/v',
                'InstallLocation',
                '/reg:64',
              ],
              { timeout: 5000, windowsHide: true },
            )
          ).stdout;
        } catch {
          return '';
        }
      };
      const [user, machine] = await Promise.all([query('HKCU'), query('HKLM')]);
      if (
        !registryInstallMatches(user, executable) ||
        registryInstallMatches(machine, executable)
      )
        return false;
      await access(path.dirname(executable), constants.W_OK);
      return true;
    }
    if (channel === 'mac-dmg' && process.platform === 'darwin') {
      const bundle = executable.split('/Contents/MacOS/')[0];
      if (
        !bundle.endsWith('.app') ||
        !app.isInApplicationsFolder() ||
        /\/(?:Volumes|AppTranslocation)\//.test(bundle)
      )
        return false;
      await Promise.all([
        access(bundle, constants.W_OK),
        access(path.dirname(bundle), constants.W_OK),
      ]);
      await execute('/usr/bin/codesign', ['--verify', '--deep', '--strict', bundle], {
        timeout: 15000,
      });
      return true;
    }
  } catch {
    /* Fail closed: ordinary task editing must not depend on updater readiness. */
  }
  return false;
};

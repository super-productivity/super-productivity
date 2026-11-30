import type { ElectronDistChannel } from './shared-with-frontend/get-dist-channel';
import type { DesktopUpdateCapability } from './shared-with-frontend/desktop-update.model';

/** Package managers retain ownership; only verified direct installs may self-update. */
export const getUpdateCapability = ({
  channel,
  isPackaged,
  isDisabledByPolicy,
  hasInstallOwnership = false,
}: {
  channel: ElectronDistChannel | null;
  isPackaged: boolean;
  isDisabledByPolicy: boolean;
  hasInstallOwnership?: boolean;
}): DesktopUpdateCapability => {
  if (isDisabledByPolicy) return 'disabled';
  if (!isPackaged) return 'unavailable';
  switch (channel) {
    case 'win-store':
    case 'mac-store':
    case 'linux-snap':
      return 'externally-managed';
    case 'linux-flatpak':
    case 'linux-native':
      return 'package-manager';
    case 'win-nsis':
    case 'mac-dmg':
      return hasInstallOwnership ? 'self-install' : 'manual-download';
    case 'win-portable':
    case 'linux-appimage':
      return 'manual-download';
    default:
      return 'unavailable';
  }
};

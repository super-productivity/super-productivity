import type { ElectronDistChannel } from './shared-with-frontend/get-dist-channel';
import type { DesktopUpdateCapability } from './shared-with-frontend/desktop-update.model';

/** Self-install is not yet enabled: signed upgrade and shutdown gates are pending. */
export const getUpdateCapability = ({
  channel,
  isPackaged,
  isDisabledByPolicy,
}: {
  channel: ElectronDistChannel | null;
  isPackaged: boolean;
  isDisabledByPolicy: boolean;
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
    case 'win-portable':
    case 'mac-dmg':
    case 'linux-appimage':
      return 'manual-download';
    default:
      return 'unavailable';
  }
};

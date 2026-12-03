import {
  canCheckDesktopUpdates,
  DesktopUpdateState,
} from '../../../../electron/shared-with-frontend/desktop-update.model';

/** Main is authoritative; unknown provenance never falls back to renderer HTTP. */
export const isUpdateCheckPossible = (state: DesktopUpdateState): boolean =>
  canCheckDesktopUpdates(state.capability);

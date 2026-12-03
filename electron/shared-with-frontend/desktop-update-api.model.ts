import { DesktopUpdateState } from './desktop-update.model';

/** One-shot preload capability, held only by trusted startup/services. */
export interface DesktopUpdateElectronApi {
  checkDesktopUpdates(): Promise<DesktopUpdateState>;
  setDesktopAutomaticUpdates(
    isEnabled: boolean,
    scope?: 'checks-and-downloads',
  ): Promise<DesktopUpdateState>;
  downloadDesktopUpdate(): Promise<DesktopUpdateState>;
  cancelDesktopUpdate(): Promise<DesktopUpdateState>;
  installDesktopUpdate(): Promise<DesktopUpdateState>;
  onDesktopUpdatePrepare(listener: (token: string) => void): () => void;
  commitDesktopUpdateShutdown(token: string): void;
  failDesktopUpdatePreparation(token: string): void;
}

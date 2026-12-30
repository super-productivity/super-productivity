const FLATPAK_APP_ID = 'com.super_productivity.SuperProductivity';

const isOwnFlatpakId = (flatpakId: string): boolean =>
  flatpakId === FLATPAK_APP_ID || flatpakId.startsWith(`${FLATPAK_APP_ID}.`);

/**
 * Resolves the Linux `.desktop` file id passed to `app.setDesktopName()`.
 * Flatpak exports the launcher under `${FLATPAK_ID}.desktop` (and Flathub
 * patches `package.json` `desktopName` to match), so pinning the upstream
 * `.deb`/`.rpm` desktop name inside Flatpak breaks D-Bus integrations such as
 * Unity Launcher progress/badge updates, Wayland `app_id` / X11 `WM_CLASS`,
 * and desktop notification hints.
 *
 * Ignores foreign `FLATPAK_ID` values (for example when launched from inside a
 * Flatpak IDE or terminal) and honors `APPIMAGE`/`SNAP` precedence, matching
 * `getDistChannel()` and `build/linux/snap-wrapper.sh`.
 */
export const resolveLinuxDesktopName = (
  defaultDesktopName: string,
  env: NodeJS.ProcessEnv = process.env,
): string => {
  if (env.APPIMAGE || env.SNAP) {
    return defaultDesktopName;
  }
  const flatpakId = env.FLATPAK_ID?.trim();
  return flatpakId && isOwnFlatpakId(flatpakId)
    ? `${flatpakId}.desktop`
    : defaultDesktopName;
};

---
title: Update the desktop app
type: how-to
domain: super-productivity
---

# Update the desktop app

Install a newer desktop version while keeping your tasks and tracked time.
Finish any text edit before starting.

> [!NOTE]
> Not released yet: device-local release checks ship in the first stable release after v20.2.0.
>
> In-app installation remains approval-gated; use the manual route when your build does not offer it.

## Check for a release

1. Open Settings.
2. Choose "Check for updates" in the footer.
3. Follow the update notice if a newer version is available.

If the check fails, try again later or use the manual route below.
If the action is absent, use your store or package manager, or the [download page](https://super-productivity.com/download/).
The available route depends on [installation ownership](../reference/desktop-updates.md#installation-ownership).

## Install through your existing method

For a store or package-managed installation, update through that store or package manager.
For a direct installation:

1. Download the new version from the download page opened by the notice.
2. Quit Super Productivity normally.
3. Install the new version using the same method and location as the existing installation.
4. Start Super Productivity.

Keep the app's data folder when replacing the app.

## Install from an approved in-app build

Use this route only when the app offers in-app download and restart actions.

1. Choose "Download" in the update notice if the update has not downloaded yet.
2. Wait for "Restart to update".
3. Choose "Restart to update" when you are ready to stop working.
4. Choose "Save and restart" in the confirmation dialog.

To postpone installation, dismiss the notice or cancel the confirmation.
To return to a downloaded update, choose "Check for updates" again.
To stop a download or cancel preparation, choose "Cancel" before native installation starts.

If "Update canceled" appears, resolve the save or close failure before retrying.
Check whether task tracking paused before continuing work.
If a preference save failed, retry that setting change before trying installation again.

If "The update could not finish" appears, choose "Restart app" to recover.
After relaunch, check the running version before trying again.
The installer could have finished during recovery.

## Choose background activity

1. Open Settings → Miscellaneous.
2. Enable or disable the update control shown for your installation.

Check the [control's permission scope](../reference/desktop-updates.md#settings) before enabling it.

## Verify the update

Open Settings after relaunch.
The version in the footer must match the release you installed, not the previous version.
Open your edited tasks and check their recorded time before continuing.

## Related

- [Desktop updates](../reference/desktop-updates.md) — permission, supported installations and administrator policy

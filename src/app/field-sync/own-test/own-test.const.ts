/**
 * The app for the 30 days of the self-test (tools/field-sync/OWN-TEST.md) runs beside a
 * person's normal app. Off in every other build: only `--configuration …,ownTest` replaces
 * this file.
 */
export const IS_OWN_TEST = false;
/**
 * While the normal app does it, this one shows no reminders and leaves issue providers and
 * calendars alone. Otherwise a comment would be sent twice.
 */
export const isQuiet = (): boolean => false;

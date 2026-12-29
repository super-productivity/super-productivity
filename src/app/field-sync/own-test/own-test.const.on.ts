/** Replaces `own-test.const.ts` in the app of the self-test. */
export const IS_OWN_TEST = true;

export const NOT_QUIET_KEY = 'OWN_TEST_IS_MAIN_APP';
const isMainApp = globalThis.localStorage?.getItem(NOT_QUIET_KEY) === 'true';
/** Set on each device in the test's own dialog, and read once per start. */
export const isQuiet = (): boolean => !isMainApp;

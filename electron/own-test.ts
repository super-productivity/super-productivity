import { app } from 'electron';

/**
 * The desktop app of the field sync self-test (tools/field-sync/OWN-TEST.md). It is packaged
 * under a name of its own, which also gives it its own data folder and single-instance lock.
 * Whatever a computer only has once stays with the normal app: links that open it, its port,
 * its shortcuts, its start at login and its updates.
 */
export const OWN_TEST_NAME = 'SP Field Test';
export const OWN_TEST_DESKTOP_NAME = 'sp-field-test.desktop';

// Read once: the normal app changes its name while it starts.
const name = app?.getName?.();
export const IS_OWN_TEST_APP = name === OWN_TEST_NAME;

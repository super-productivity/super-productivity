import path from 'path';
import field from './playwright.field-sync.config';

/** Tests of the app for the field sync self-test (tools/field-sync/OWN-TEST.md). */
export default { ...field, testDir: path.join(__dirname, 'own-test') };

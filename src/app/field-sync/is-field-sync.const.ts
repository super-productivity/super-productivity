/**
 * The trial of field sync (docs/plans/2026-12-26-field-sync-trial.md). Off in every normal
 * build: only `--configuration …,fieldSync` replaces this file and `field-sync.providers.ts`,
 * and nothing else imports the engine.
 */
export const IS_FIELD_SYNC = false;
/** The trial of the simpler log (`src/app/simple-sync`), off as well. */
export const IS_SIMPLE_SYNC = false;
/** The trial keeps its data apart from the app's own. */
export const DB_SUFFIX = '';
export const FIELD_DB_NAME = 'SUP_FIELD_2';

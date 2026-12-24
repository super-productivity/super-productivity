'use strict';

/**
 * An action that changes synced data but lacks `meta.isPersistent` works until
 * the next restart: no operation is written, so the change is neither saved nor
 * synced, and nothing warns (#8296, a plugin's counters vanished this way).
 *
 * This check reads every `*.actions.ts` and lists the actions that a reducer
 * handles without that mark. Each has to stand below with the reason why it
 * needs no saving. A new one fails until it is marked or explained.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { readdirSync, readFileSync } = require('node:fs');
const { join, relative } = require('node:path');
const ts = require('typescript');

const APP = join(__dirname, '..', 'src', 'app');

/** Their reducers hold state that is never saved. */
const UNSAVED_STATE_FILES = [
  'core-ui/layout/store/layout.actions.ts',
  'features/focus-mode/store/focus-mode.actions.ts',
  'features/idle/store/idle.actions.ts',
  'features/work-context/store/work-context.actions.ts',
  'op-log/apply/bulk-hydration.action.ts',
  'root-store/app-state/app-state.actions.ts',
  'root-store/meta/all-data-was-loaded.actions.ts',
  'root-store/meta/load-all-data.action.ts',
];

const LOCAL_ONLY = 'the field it writes belongs to this device';
const SAVED_BY_OTHER = 'shows the change at once, another action saves it';

const NOT_SAVED = {
  increaseSimpleCounterCounterToday: SAVED_BY_OTHER,
  decreaseSimpleCounterCounterToday: SAVED_BY_OTHER,
  tickSimpleCounterLocal: SAVED_BY_OTHER,
  addTimeSpent: SAVED_BY_OTHER,
  updateWholeState: SAVED_BY_OTHER,
  toggleSimpleCounterCounter: LOCAL_ONLY,
  turnOffAllSimpleCounterCounters: LOCAL_ONLY,
  setSimpleCounterCounterOff: LOCAL_ONLY,
  setSimpleCounterCounterOn: LOCAL_ONLY,
  setCurrentTask: LOCAL_ONLY,
  unsetCurrentTask: LOCAL_ONLY,
  setSelectedTask: LOCAL_ONLY,
  toggleStart: LOCAL_ONLY,
  cleanupOldAndUndefinedPlannerTasks: 'every device derives it from its tasks',
  localRemoveOverdueFromToday: 'every device derives it from the date',
  upsertTaskRepeatCfg: 'the copy of a project adds the mark itself',
  removeTagsForAllTasks: 'unused namesake of the saved one in TaskSharedActions',
};

/** Leftovers. Mark one before you dispatch it. */
const NEVER_DISPATCHED = [
  'loadIssueProviders',
  'upsertIssueProvider',
  'addIssueProviders',
  'upsertIssueProviders',
  'updateIssueProviders',
  'clearIssueProviders',
  'updatePlannerDialogLastShown',
  'loadProjects',
  'addProjects',
];

const read = (file) => readFileSync(file, 'utf8');
const files = readdirSync(APP, { recursive: true })
  .filter((f) => f.endsWith('.ts') && !f.endsWith('.spec.ts'))
  .map((f) => join(APP, f));

/** `'Add IssueProvider'` in an action group is `addIssueProvider` in code. */
const toCreatorName = (event) => {
  const [first, ...rest] = event.trim().split(/\s+/);
  const upper = rest.map((word) => word[0].toUpperCase() + word.slice(1));
  return first[0].toLowerCase() + first.slice(1) + upper.join('');
};

const isMarked = (node) =>
  ts.isPropertyAssignment(node) &&
  node.name.getText() === 'isPersistent' &&
  node.initializer.kind === ts.SyntaxKind.TrueKeyword
    ? true
    : !!ts.forEachChild(node, (child) => isMarked(child) || undefined);

/** Names of the action creators in `source` and whether each is marked. */
const readCreators = (source) => {
  const creators = [];
  const visit = (node) => {
    if (ts.isCallExpression(node)) {
      const callee = node.expression.getText();
      if (callee === 'createAction' && ts.isVariableDeclaration(node.parent)) {
        creators.push({ name: node.parent.name.getText(), isSaved: isMarked(node) });
      }
      if (callee === 'createActionGroup') {
        const events = node.arguments[0].properties.find(
          (p) => p.name.getText() === 'events',
        );
        for (const event of events.initializer.properties) {
          const name = ts.isStringLiteral(event.name)
            ? event.name.text
            : event.name.getText();
          creators.push({ name: toCreatorName(name), isSaved: isMarked(event) });
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile('actions.ts', source, ts.ScriptTarget.Latest, true));
  return creators;
};

const mentions = (source, name) => new RegExp(`\\b${name}\\b`).test(source);

test('reads marked and unmarked actions, single and in groups', () => {
  const source = `
    export const one = createAction('[X] One', props<{ id: string }>());
    export const two = createAction('[X] Two', (p: { id: string }) => ({
      ...p, meta: { isPersistent: true } satisfies Meta }));
    export const Group = createActionGroup({ source: 'X', events: {
      'Do This': emptyProps(),
      doThat: (p: { id: string }) => ({ ...p, meta: { isPersistent: true } }),
    } });`;
  assert.deepEqual(readCreators(source), [
    { name: 'one', isSaved: false },
    { name: 'two', isSaved: true },
    { name: 'doThis', isSaved: false },
    { name: 'doThat', isSaved: true },
  ]);
});

test('every action that changes synced data is saved or explained', () => {
  const actionFiles = files.filter((f) => /\.actions?\.ts$/.test(f));
  const creators = actionFiles
    .filter((f) => !UNSAVED_STATE_FILES.includes(relative(APP, f).replace(/\\/g, '/')))
    .flatMap((f) => readCreators(read(f)));
  assert.ok(creators.filter((c) => c.isSaved).length > 100, 'found the marked actions');

  const reducers = files.filter((f) => /reducer/.test(f)).map(read);
  const unmarked = creators
    .filter((c) => !c.isSaved && reducers.some((source) => mentions(source, c.name)))
    .map((c) => c.name);

  const explained = [...Object.keys(NOT_SAVED), ...NEVER_DISPATCHED];
  const unexplained = [...new Set(unmarked)].filter((name) => !explained.includes(name));
  assert.deepEqual(unexplained, [], 'mark with isPersistent, or explain in NOT_SAVED');

  const outdated = explained.filter((name) => !unmarked.includes(name));
  assert.deepEqual(outdated, [], 'remove from the lists above');

  const callers = files.filter((f) => !/\.actions?\.ts$|reducer/.test(f)).map(read);
  const dispatched = NEVER_DISPATCHED.filter((name) =>
    callers.some((source) => mentions(source, name)),
  );
  assert.deepEqual(dispatched, [], 'now used: mark with isPersistent');
});

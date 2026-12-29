// Puts planted faults into a second checkout, each behind a switch that is off at first.
//   git worktree add --detach ../faulty && (cd ../faulty && npm ci)
//   node tools/field-sync/faults/plant.mjs ../faulty first-review.mjs [more.mjs …]
//   cd ../faulty && npm run plugins:build && npm run env
//   npx ng build --configuration fieldSyncFaults --output-path .tmp/bench/faults
// One build then holds all of them. `serve.mjs` switches some of them on for one address. The
// server learns from the first request of an account which ones are on for that account, so
// one server is enough. This checkout, its engine and the normal build are never changed.
import { copyFileSync, readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const [target, ...lists] = process.argv.slice(2);
const root = resolve(target);
const HERE = dirname(fileURLToPath(import.meta.url));
if (root === resolve(HERE, '../../..'))
  throw new Error('Not into the checkout of this tool: make a worktree');

const PLUMBING = [
  {
    file: 'src/app/field-sync/core/defect.ts',
    old: '/** Faults that a test plants, to prove that it can fail. Never set in the app. */',
    new: `const G = globalThis as {
  __faults?: string;
  process?: { env?: Record<string, string | undefined> };
};
/** Whether this planted fault is on, see tools/field-sync/faults. */
export const planted = (id: string): boolean => plantedAll().split(/[,;]/).includes(id);
/** From the address, from the environment in Node, or from a test tool's own switch. */
export const plantedAll = (): string =>
  (DEFECT.is as string | undefined) ?? G.__faults ?? G.process?.env?.['FAULTS'] ?? '';

/** Faults that a test plants, to prove that it can fail. Never set in the app. */`,
  },
  {
    file: 'src/app/field-sync/field-sync-transport.ts',
    old: "import { pack, unpack } from './core/pack';",
    new: "import { pack, unpack } from './core/pack';\nimport { planted, plantedAll } from './core/defect';\nvoid planted;",
  },
  {
    file: 'src/app/field-sync/field-sync-transport.ts',
    old: '    clientId,\n    ...(life ? { life } : {}),',
    new: '    clientId,\n    ...(plantedAll() ? { faults: plantedAll() } : {}),\n    ...(life ? { life } : {}),',
  },
  {
    file: 'packages/super-sync-server/src/field-sync/planted.ts',
    create: `import { AsyncLocalStorage } from 'node:async_hooks';

const scope = new AsyncLocalStorage<string[]>();
const byUser = new Map<number, string[]>();
export const planted = (id: string): boolean =>
  (scope.getStore() ?? (process.env.FAULTS ?? '').split(',')).includes(id);
export const noteFaults = (userId: number, body: unknown): void => {
  const { faults } = (body ?? {}) as { faults?: string };
  if (typeof faults === 'string') byUser.set(userId, faults.split(','));
};
export const withFaultsOf = <T>(userId: number, run: () => T): T =>
  scope.run(byUser.get(userId) ?? (process.env.FAULTS ?? '').split(','), run);
`,
  },
  {
    file: 'packages/super-sync-server/src/field-sync/field-sync.store.ts',
    old: "import { prisma } from '../db';",
    new: "import { prisma } from '../db';\nimport { planted } from './planted';\nvoid planted;",
  },
  {
    file: 'packages/super-sync-server/src/field-sync/field-sync.routes.ts',
    old: "} from './field-sync.store';",
    new: "} from './field-sync.store';\nimport { noteFaults, planted, withFaultsOf } from './planted';\nvoid planted;",
  },
  {
    file: 'packages/super-sync-server/src/field-sync/field-sync.routes.ts',
    old: '  if (reply.statusCode === 200) await clearFieldAccount(getAuthUser(req).userId);',
    new: `  const { userId } = getAuthUser(req);
  if (reply.statusCode === 200)
    await withFaultsOf(userId, () => clearFieldAccount(userId));`,
  },
  {
    file: 'packages/super-sync-server/src/field-sync/field-sync.routes.ts',
    old: '      const request = RequestSchema.safeParse(body);',
    new: '      noteFaults(userId, body);\n      const request = withFaultsOf(userId, () => RequestSchema.safeParse(body));',
  },
  {
    file: 'packages/super-sync-server/src/field-sync/field-sync.routes.ts',
    old: '        const answer = await exchangeFieldRows(userId, exchange);\n        if (answer.landed?.length)',
    new: `        const answer = await withFaultsOf(userId, () =>
          exchangeFieldRows(userId, exchange),
        );
        if (answer.landed?.length)`,
  },
];

const apply = ({ file, old, new: text, create, imports }, from) => {
  const path = join(root, file);
  if (create !== undefined) return writeFileSync(path, create);
  let code = readFileSync(path, 'utf8');
  if (code.split(old).length !== 2)
    throw new Error(`${from}: not exactly once in ${file}: ${old.slice(0, 90)}`);
  // A function: "$" in the new text means nothing special.
  code = code.replace(old, () => text);
  // `planted` may be there already, together with others from the same file.
  const isThere = (line) =>
    code.includes(line) ||
    new RegExp(
      `import \\{[^}]*\\bplanted\\b[^}]*\\} from ${/'[^']*'/.exec(line)?.[0]}`,
    ).test(code);
  for (const line of imports ?? []) if (!isThere(line)) code = `${line}\n${code}`;
  writeFileSync(path, code);
};
const FOLDERS = [
  'src/app',
  'packages/super-sync-server/src',
  'packages/super-sync-server/prisma',
];
execFileSync('git', ['checkout', '--', ...FOLDERS], { cwd: root });
// The referee's days need their hook in the build, see tools/referee/build.sh.
for (const [from, to] of [
  ['app-hook.ts', 'referee.ts'],
  ['bench.providers.ts', 'bench.providers.ts'],
])
  copyFileSync(
    join(HERE, '../../referee', from),
    join(root, 'src/app/field-sync/bench', to),
  );
// One service more, for checks/by-itself.mjs.
const hook = join(root, 'src/app/field-sync/bench/referee.ts');
writeFileSync(
  hook,
  `import { PluginIssueProviderAdapterService } from '../../plugins/issue-provider/plugin-issue-provider-adapter.service';\n${readFileSync(hook, 'utf8').replace('const SERVICES = {', 'const SERVICES = {\n  pluginIssues: PluginIssueProviderAdapterService,')}`,
);
for (const edit of PLUMBING) apply(edit, 'plumbing');
// A build of its own: quick code, but with the page helpers that today's tests use.
const configFile = join(root, 'angular.json');
const config = JSON.parse(readFileSync(configFile, 'utf8'));
const builds = config.projects.sp2.architect.build.configurations;
builds.fieldSyncFaults = {
  fileReplacements: builds.fieldSyncBench.fileReplacements.filter(
    ({ replace }) => !replace.includes('environments'),
  ),
  optimization: {
    scripts: true,
    styles: { minify: true, inlineCritical: false },
    fonts: false,
  },
  sourceMap: false,
  outputHashing: 'all',
};
writeFileSync(configFile, JSON.stringify(config, null, 2));
let n = 0;
for (const list of lists) {
  const { FAULTS } = await import(join(HERE, list));
  for (const { id, edits } of FAULTS)
    for (const edit of edits ?? []) {
      apply(edit, id);
      n++;
    }
}
console.log(`${n} edits in ${root}`);

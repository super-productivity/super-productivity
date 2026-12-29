// The 11 faults of the first review (docs/plans/2026-12-26-field-sync-trial-review.md), put
// back where 414b4889 repaired them. The numbers are the review's. The old archive marks are
// not put back as a whole: each plant breaks only what the fault broke.
const F = 'src/app/field-sync/';
const S = 'packages/super-sync-server/src/field-sync/';
const DEFECT = "import { planted } from './core/defect';";
export const FAULTS = [
  {
    id: 'r01',
    what: 'Subtasks of a restored task vanish on a device after its next start',
    loses: true,
    edits: [
      {
        file: F + 'field-sync-rows.ts',
        imports: [DEFECT],
        old: "      const store = this._isAtRest(id) ? 'archive' : 'live';",
        new: `      const stays =
        planted('r01') && this._resting.has(id) && !!parentRowOf(id, rows.get(id));
      const store = this._isAtRest(id) || stays ? 'archive' : 'live';`,
      },
    ],
  },
  {
    id: 'r02',
    what: 'Two tasks put into each other stop the sync, and the app may not start',
    loses: true,
    edits: [
      {
        file: F + 'core/project.ts',
        old: '      goesWith(`task:${parentId}`, parent, itsProject) &&',
        new: `      (planted('r02')
        ? isGoneTask(\`task:\${parentId}\`, parent)
        : goesWith(\`task:\${parentId}\`, parent, itsProject)) &&`,
      },
      {
        file: F + 'core/project.ts',
        old: "import { DEFECT } from './defect';",
        new: "import { DEFECT, planted } from './defect';",
      },
    ],
  },
  {
    id: 'r03',
    what: 'A subtask added while its parent was archived elsewhere can never be archived',
    loses: false,
    edits: [
      {
        file: F + 'core/project.ts',
        old: '  const isInArchive = (id: string): boolean => isArchived(tasks.get(id)!);',
        new: `  const isInArchive = (id: string): boolean => {
    const mine = tasks.get(id)!;
    const over = tasks.get((read(mine, 'parentId') as string) ?? '');
    if (planted('r03') && over && !read(over, 'parentId'))
      return isArchived(over) && read(mine, 'archived') === read(mine, 'parentId');
    return isArchived(mine);
  };`,
      },
      {
        file: F + 'core/capture.ts',
        old: "    if (!row || !read(row, 'parentId')) return;",
        new: "    if (!row || !read(row, 'parentId') || planted('r03')) return;",
      },
      {
        file: F + 'core/capture.ts',
        old: "import { DEFECT } from './defect';",
        new: "import { DEFECT, planted } from './defect';",
      },
    ],
  },
  {
    id: 'r04',
    what: 'After fieldSync.check(), restoring a task stops the engine until the next start',
    loses: true,
    edits: [
      {
        file: F + 'field-sync-rows.ts',
        old: '  /** Lets go of everything that can stay on disk. */',
        new: `  readonly misplaced = new Set<string>();
  /** The first version marked rows as "on disk" that were in the other store. */
  mayRest(id: string): void {
    if (!this._isAtRest(id)) return;
    this._resting.add(id);
    if (parentRowOf(id, this.store.rows.get(id))) this.misplaced.add(id);
  }

  /** Lets go of everything that can stay on disk. */`,
      },
      {
        file: F + 'field-sync-rows.ts',
        old: '      const missing = next.filter((id) => this._onDisk.has(id));',
        new: '      const missing = next.filter((id) => this._onDisk.has(id) && !this.misplaced.has(id));',
      },
      {
        file: F + 'field-sync-engine.service.ts',
        old: '      return differences(now, this._project(now, root));\n    } finally {\n      this._isSyncing = false;',
        new: `      return differences(now, this._project(now, root));
    } finally {
      this._isSyncing = false;
      if (planted('r04'))
        for (const id of this._rows.store.rows.keys()) this._rows.mayRest(id);`,
      },
      {
        file: F + 'field-sync-engine.service.ts',
        old: "import { DEFECT } from './core/defect';",
        new: "import { DEFECT, planted } from './core/defect';",
      },
    ],
  },
  {
    id: 'r05',
    what: 'Replacing an account of more than 1,000 rows goes in steps: discarded tasks come back (5), and a password change that breaks off locks others out (6)',
    loses: true,
    edits: [
      {
        file: F + 'core/kernel.ts',
        old: '  if (isReplacing) {\n    const all',
        new: "  if (isReplacing && planted('r05')) store.join('');\n  else if (isReplacing) {\n    const all",
      },
      {
        file: F + 'core/kernel.ts',
        old: '  let isPulling = store.life === undefined || (isReplacing && !store.cursor);',
        new: "  let isPulling =\n    !(isReplacing && planted('r05')) &&\n    (store.life === undefined || (isReplacing && !store.cursor));",
      },
      {
        file: F + 'core/kernel.ts',
        old: "import { DEFECT } from './defect';",
        new: "import { DEFECT, planted } from './defect';",
      },
      {
        file: F + 'field-sync-op-log-sync.service.ts',
        imports: [DEFECT],
        old: '    let head = 0;\n',
        new: "    let head = 0;\n    let isReplaceAll = !!replaceWith && planted('r05');\n",
      },
      {
        file: F + 'field-sync-op-log-sync.service.ts',
        old: '        nextLife,\n',
        new: '        nextLife,\n        isReplaceAll,\n',
      },
      {
        file: F + 'field-sync-op-log-sync.service.ts',
        old: '          head = newest;\n',
        new: '          head = newest;\n          isReplaceAll = false;\n',
      },
      {
        file: F + 'field-sync-transport.ts',
        old: '  nextLife?: string;',
        new: '  nextLife?: string;\n  isReplaceAll?: boolean;',
      },
      {
        file: F + 'field-sync-transport.ts',
        old: '{ provider, clientId, key, nextLife, onUndecryptable, onAnswer }: AskOptions',
        new: '{ provider, clientId, key, nextLife, isReplaceAll, onUndecryptable, onAnswer }: AskOptions',
      },
      {
        file: F + 'field-sync-transport.ts',
        old: '    ...(replaces ? { replaces',
        new: '    ...(isReplaceAll ? { isReplaceAll } : {}),\n    ...(replaces ? { replaces',
      },
      {
        file: S + 'field-sync.routes.ts',
        old: '  replaces: z\n',
        new: '  isReplaceAll: z.boolean().optional(),\n  replaces: z\n',
      },
      {
        file: S + 'field-sync.store.ts',
        old: '  replaces?: { life: string; from: number; isLast: boolean };\n}',
        new: '  replaces?: { life: string; from: number; isLast: boolean };\n  isReplaceAll?: boolean;\n}',
      },
      {
        file: S + 'field-sync.store.ts',
        old: '      if (replaces && replaces.life !== life) {',
        new: `      if (request.isReplaceAll) {
        await tx.$executeRaw\`DELETE FROM field_rows WHERE user_id = \${userId}\`;
        await tx.$executeRaw\`DELETE FROM field_marks WHERE user_id = \${userId}\`;
        life = token();
        bytes = 0;
        await write();
      } else if (replaces && replaces.life !== life) {`,
      },
      {
        file: S + 'field-sync.store.ts',
        old: '        replaces && landed\n',
        new: '        (replaces && landed) || request.isReplaceAll\n',
      },
    ],
  },
  {
    id: 'r07',
    what: 'The start of a habit to avoid is lost, so the streak stays at 0',
    loses: true,
    edits: [
      {
        file: F + 'core/capture.ts',
        old: "          typeOf(id) === 'habit' &&\n          name in counters &&",
        new: "          !planted('r07') &&\n          typeOf(id) === 'habit' &&\n          name in counters &&",
      },
      {
        file: F + 'core/flatten.ts',
        old: "    else if (n || type === 'habit')",
        new: "    else if (n || (type === 'habit' && !planted('r07')))",
      },
      {
        file: F + 'core/flatten.ts',
        old: "import { DEFECT } from './defect';",
        new: "import { DEFECT, planted } from './defect';",
      },
    ],
  },
  {
    id: 'r08',
    what: 'Taps on the habits page count only once if both devices tap',
    loses: true,
    edits: [
      {
        file: F + 'meaning-of-actions.ts',
        imports: [DEFECT],
        old: "&& !a['increaseBy'])",
        new: "&& (planted('r08') || !a['increaseBy']))",
      },
    ],
  },
  {
    id: 'r09',
    what: 'After a second tab, a device can start with an old state',
    loses: false,
    edits: [
      {
        file: F + 'field-sync-engine.service.ts',
        old: '      await onlyOne();',
        new: "      if (!planted('r09')) await onlyOne();",
      },
    ],
  },
  {
    id: 'r10',
    what: 'Editing the work times of an earlier day deletes its break time',
    loses: true,
    edits: [
      {
        file: F + 'core/capture.ts',
        old: "      if (!before && !force && typeOf(id) === 'tt' && !(name in counters)) continue;",
        new: "      if (\n        !planted('r10') &&\n        !before &&\n        !force &&\n        typeOf(id) === 'tt' &&\n        !(name in counters)\n      )\n        continue;",
      },
      {
        file: F + 'field-sync-engine.service.ts',
        old: "        if (id.slice(id.lastIndexOf(':') + 1) < today) this._rows.toArchive.add(id);",
        new: "        if (!planted('r10') && id.slice(id.lastIndexOf(':') + 1) < today)\n          this._rows.toArchive.add(id);",
      },
    ],
  },
  {
    id: 'r11',
    what: 'An archived task keeps the time of a subtask that was moved out elsewhere',
    loses: false,
    edits: [
      {
        file: F + 'field-sync-engine.service.ts',
        old: '          for (const row of [before.get(id), store.rows.get(id)]) {',
        new: "          for (const row of planted('r11')\n            ? [store.rows.get(id)]\n            : [before.get(id), store.rows.get(id)]) {",
      },
    ],
  },
];

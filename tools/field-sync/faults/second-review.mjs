// Faults of the second review (`referee-faults.md` on claude/sync-referee, "From reading C's
// code") that 4069266ef3 repaired, put back. The other 11 of its 15 are not repaired, so they
// need no switch: every build has them.
const F = 'src/app/field-sync/';
export const FAULTS = [
  {
    id: 's01',
    what: 'A task that is deleted while its timer runs on the other device comes back',
    loses: false,
    edits: [
      {
        file: F + 'core/capture.ts',
        old: '    if (isSilent) {\n      // A timer goes on',
        new: "    if (isSilent && !planted('s01')) {\n      // A timer goes on",
      },
    ],
  },
  {
    id: 's02',
    what: 'A series that counts from the day it is done goes back to the old rhythm, if its task is ticked elsewhere',
    loses: true,
    edits: [
      {
        file: 'src/app/features/task-repeat-cfg/store/task-repeat-cfg.effects.ts',
        old: '      mergeMap((actions) => actions.map(markAutomatic)),',
        new: "      mergeMap((actions) =>\n        planted('s02') ? actions : actions.map(markAutomatic),\n      ),",
        imports: ["import { planted } from '../../../field-sync/core/defect';"],
      },
    ],
  },
  {
    id: 's03',
    what: "Rounding the same task's time up on two devices adds the rounding twice",
    loses: false,
    edits: [
      {
        file: F + 'meaning-of-actions.ts',
        old: '  if (type === roundTimeSpentForDay.type)',
        new: "  if (type === roundTimeSpentForDay.type && !planted('s03'))",
      },
    ],
  },
  {
    id: 's04',
    what: 'A subtask that had left its archived task and is put back under it vanishes from view',
    loses: true,
    edits: [
      {
        file: F + 'core/capture.ts',
        old: "      if (changed['parentId'] && !cells['archived'] && row",
        new: "      if (!planted('s04') && changed['parentId'] && !cells['archived'] && row",
      },
    ],
  },
  {
    id: 's05',
    what: 'The seconds of a running timer are lost if the app is closed during a sync',
    loses: true,
    edits: [
      {
        file: F + 'field-sync-engine.service.ts',
        old: '    this._noteSilent();\n    await this.flush();',
        new: "    if (!planted('s05')) this._noteSilent();\n    await this.flush();",
      },
    ],
  },
];

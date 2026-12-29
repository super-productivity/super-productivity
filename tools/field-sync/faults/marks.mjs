// All marks for what the app does by itself are ignored: every scene of checks/by-itself.mjs
// has to notice, or it plays nothing.
const UTIL = 'src/app/util/automatic-action.ts';
export const FAULTS = [
  {
    id: 'marks',
    what: 'Whatever the app does by itself beats what people did elsewhere',
    loses: true,
    edits: [
      {
        file: UTIL,
        imports: ["import { planted } from '../field-sync/core/defect';"],
        old: '  depth > 0 || automaticActions.has(action);',
        new: "  !planted('marks') && (depth > 0 || automaticActions.has(action));",
      },
      {
        file: 'src/app/field-sync/meaning-of-actions.ts',
        old: '    isAutomaticDayPlanAction(action) ||',
        new: "    (!planted('marks') && isAutomaticDayPlanAction(action)) ||",
      },
    ],
  },
];

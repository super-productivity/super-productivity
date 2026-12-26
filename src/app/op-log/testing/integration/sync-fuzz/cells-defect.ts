/** Deliberate defects, to prove that the oracles can fail on the prototype. */
export const DEFECT: {
  is?:
    | 'wholeRow'
    | 'totalTime'
    | 'noVersionCheck'
    | 'noOrder'
    // Earlier versions of a rule, to show what they break:
    | 'dayStamp'
    | 'dayChange'
    | 'rawArchive'
    | 'ownFlag'
    | 'ownEstimate'
    // The rules that the other data types and the subtasks needed:
    | 'oneDue'
    | 'parentTime'
    | 'ownProject'
    | 'realDefaults'
    | 'deleteEach'
    | 'newestSession'
    | 'syncUnknown'
    | 'plainBacklog'
    | 'clearPointers'
    | 'allMeant'
    | 'subtract'
    | 'moveTime'
    | 'wholeSettings'
    | 'oneMark'
    | 'twoPlaces'
    | 'viewCounts'
    | 'folderLoop'
    // Whole entries, the newer one wins: done fairly, unlike 'wholeRow', which also
    // overwrites a row with the few cells the app wrote by itself.
    | 'entryWins'
    /** The same, but tracked time, counts and places in lists still merge one by one. */
    | 'entryButSums'
    // A library in place of the kernel's merge, see cells-library.ts.
    | 'tinybase'
    | 'loro';
} = {};
let parsed: [string | undefined, ReadonlySet<string>] = [undefined, new Set()];
/** Several rules can be off at once: 'oneDue&plainBacklog'. */
export const isOff = (name: NonNullable<typeof DEFECT.is>): boolean => {
  if (parsed[0] !== DEFECT.is)
    parsed = [DEFECT.is, new Set((DEFECT.is ?? '').split('&'))];
  return parsed[1].has(name);
};
/** On: a command names the cells it writes. Off: only what differs between two states is a write. */
export const NAMED_WRITES = { on: true };

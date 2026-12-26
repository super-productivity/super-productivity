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
    | 'folderLoop';
} = {};
/** On: a command names the cells it writes. Off: only what differs between two states is a write. */
export const NAMED_WRITES = { on: true };

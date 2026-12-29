/** Faults that a test plants, to prove that it can fail. Never set in the app. */
export const DEFECT: {
  is?:
    | 'wholeRow'
    | 'totalTime'
    | 'noVersionCheck'
    | 'noOrder'
    // Earlier versions of a rule, to show what they break:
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
    | 'archiveRevives'
    | 'folderLoop'
    // Over files: nobody looks whether his rows are still there, or whether a file is whole.
    | 'noSecondLook'
    | 'noChecksum';
} = {};

import { createFeature, createReducer, on } from '@ngrx/store';
import { BoardsActions } from './boards.actions';
import { BoardCfg, BoardPanelCfg } from '../boards.model';
import { DEFAULT_BOARDS } from '../boards.const';
import { loadAllData } from '../../../root-store/meta/load-all-data.action';
import { nanoid } from 'nanoid';
import { sanitizePanelCfg } from '../boards.util';
import { IN_PROGRESS_TAG } from '../../tag/tag.const';

const sanitizeBoard = (board: BoardCfg): BoardCfg => ({
  ...board,
  panels: (board.panels || []).map(sanitizePanelCfg),
});

/**
 * A panel's manual order belongs to `updatePanelCfgTaskIds` (#11388). An
 * `updateBoard` only echoes the order its device last saw, and it declares the
 * board while a reorder declares the panel: the two never conflict, so they
 * arrive in either order. Keeping the stored order of the panels the board
 * already has makes them commute; a panel the update adds brings its own.
 * Released receivers still apply the update's order, which is why the editor
 * sends the current one (`getViewUpdates`).
 */
const keepStoredTaskIds = (
  panels: BoardPanelCfg[],
  stored: BoardCfg,
): BoardPanelCfg[] => {
  const storedTaskIds = new Map((stored.panels || []).map((p) => [p.id, p.taskIds]));
  return panels.map((panel) => {
    const taskIds = storedTaskIds.get(panel.id);
    return taskIds ? { ...panel, taskIds } : panel;
  });
};

const sanitizeBoardsState = (state: BoardsState): BoardsState => ({
  ...state,
  boardCfgs: state.boardCfgs.map(sanitizeBoard),
});

// #7666: corrupted IndexedDB payloads were leaving `boardCfgs` or a board's
// `panels` undefined. The crash happened inside the synchronous dispatch and
// surfaced via RxJS reportUnhandledError, bypassing Angular's ErrorHandler —
// so the app appeared "frozen" with no alert. Coerce arrays before any helper
// runs so the load path can never throw on shape.
// #12899: a view deleted here and edited elsewhere could come back as only an id,
// which fails every validation. Later loads and edits may have added empty panels
// or a title. It is dropped on load, not in dataRepair: a REPAIR is a full state
// that other devices adopt, so it would take the intact view from them.
const isBrokenRecreatedBoard = (board: BoardCfg): boolean =>
  (board?.title === undefined || board?.cols === undefined) && !board?.panels?.length;

const normalizeLoadedBoardsState = (state: BoardsState): BoardsState => {
  const boardCfgs = Array.isArray(state?.boardCfgs) ? state.boardCfgs : [];
  return {
    ...state,
    boardCfgs: boardCfgs
      .filter((board) => !isBrokenRecreatedBoard(board))
      .map((board) => ({
        ...board,
        panels: Array.isArray(board?.panels) ? board.panels : [],
      })),
  };
};

export const BOARDS_FEATURE_NAME = 'boards';

export interface BoardsState {
  boardCfgs: BoardCfg[];
}

export const initialBoardsState: BoardsState = {
  boardCfgs: DEFAULT_BOARDS,
};

/**
 * Fix for #7498: the default Kanban DONE column shipped with an IN_PROGRESS_TAG
 * exclusion that hid completed tasks still carrying the tag. We narrowly patch
 * only the default DONE panel (matched by board+panel id).
 * Idempotent: re-running is a no-op.
 *
 * NOTE (#8723): this deliberately no longer reverts the Eisenhower quadrants'
 * `taskDoneState` from UnDone → All. Because it runs on every `loadAllData`, it
 * could not tell the old buggy default apart from a user's intentional "Not
 * Completed" choice, so that choice reset to "All" on every restart. New
 * installs are already covered by the relaxed `All` default in DEFAULT_BOARDS.
 * The remaining Kanban branch has the same every-load / can't-tell-intent shape,
 * so it is kept ONLY because re-excluding IN_PROGRESS_TAG from a Done-filtered
 * column is not a plausible deliberate choice (unlike UnDone on Eisenhower) —
 * not because "everyone is already migrated" (that reason is symmetric and would
 * apply to Eisenhower too). Don't remove it via that misleading symmetry.
 */
export const fixBuggyDefaultBoardFilters = (boardsState: BoardsState): BoardsState => {
  let changed = false;

  const boardCfgs = boardsState.boardCfgs.map((board) => {
    let boardChanged = false;

    const panels = board.panels.map((panel) => {
      // Kanban DONE column: drop the IN_PROGRESS_TAG exclusion so a completed
      // task that still carries the tag actually lands here. Same latent
      // #8723-class risk as the removed Eisenhower branch (a user who re-adds
      // this exclusion gets it stripped on reload) — accepted, see the note above.
      if (
        board.id === 'KANBAN_DEFAULT' &&
        panel.id === 'DONE' &&
        panel.excludedTagIds?.includes(IN_PROGRESS_TAG.id)
      ) {
        boardChanged = true;
        return {
          ...panel,
          excludedTagIds: panel.excludedTagIds.filter((id) => id !== IN_PROGRESS_TAG.id),
        };
      }

      return panel;
    });

    if (boardChanged) {
      changed = true;
      return { ...board, panels };
    }
    return board;
  });

  return changed ? { ...boardsState, boardCfgs } : boardsState;
};

/**
 * Fix for #6983: Replace duplicate panel IDs across boards with unique ones.
 * Boards duplicated before the fix in 99d9fac reused panel IDs from the original,
 * causing updatePanelCfgTaskIds to always match the first board's panel.
 */
export const deduplicatePanelIds = (boardsState: BoardsState): BoardsState => {
  const seenIds = new Set<string>();
  let changed = false;

  const boardCfgs = boardsState.boardCfgs.map((board) => {
    let boardChanged = false;
    const panels = board.panels.map((panel) => {
      if (seenIds.has(panel.id)) {
        changed = true;
        boardChanged = true;
        return { ...panel, id: nanoid() };
      }
      seenIds.add(panel.id);
      return panel;
    });
    return boardChanged ? { ...board, panels } : board;
  });

  return changed ? { ...boardsState, boardCfgs } : boardsState;
};

export const boardsReducer = createReducer(
  initialBoardsState,
  // META ACTIONS
  // ------------
  on(loadAllData, (state, { appDataComplete }) =>
    appDataComplete.boards
      ? sanitizeBoardsState(
          fixBuggyDefaultBoardFilters(
            deduplicatePanelIds(normalizeLoadedBoardsState(appDataComplete.boards)),
          ),
        )
      : state,
  ),

  on(BoardsActions.addBoard, (state, { board }) => {
    return {
      ...state,
      boardCfgs: [...state.boardCfgs, sanitizeBoard(board)],
    };
  }),

  on(BoardsActions.updateBoard, (state, { id, updates }) => ({
    ...state,
    boardCfgs: state.boardCfgs.map((cfg) => {
      if (cfg.id !== id) {
        return cfg;
      }
      return updates.panels
        ? {
            ...cfg,
            ...updates,
            panels: keepStoredTaskIds(updates.panels.map(sanitizePanelCfg), cfg),
          }
        : { ...cfg, ...updates };
    }),
  })),

  on(BoardsActions.removeBoard, (state, { id }) => {
    return {
      ...state,
      boardCfgs: state.boardCfgs.filter((cfg) => cfg.id !== id),
    };
  }),

  // on(BoardsActions.updatePanelCfg, (state, { panelCfg: panelCfgUpdate }) => {
  //   let panelCfgToUpdate;
  //   const boardCfg = state.boardCfgs.find((cfg) => {
  //     panelCfgToUpdate = cfg.panels.find((panel) => panel.id === panelCfgUpdate.id);
  //     return !!panelCfgToUpdate;
  //   });
  //
  //   if (boardCfg && panelCfgToUpdate) {
  //     return {
  //       ...state,
  //       boardCfgs: state.boardCfgs.map((boardCfgInner) => {
  //         if (boardCfgInner.id === boardCfg.id) {
  //           return {
  //             ...boardCfgInner,
  //             panels: boardCfgInner.panels.map((panel) => {
  //               if (panel.id === panelCfgUpdate.id) {
  //                 return {
  //                   ...panel,
  //                   ...panelCfgUpdate,
  //                 };
  //               }
  //               return panel;
  //             }),
  //           };
  //         }
  //         return boardCfgInner;
  //       }),
  //     };
  //   }
  //
  //   return state;
  // }),

  on(BoardsActions.sortBoards, (state, { ids }) => {
    const byId = new Map(state.boardCfgs.map((b) => [b.id, b]));
    const ordered = ids.map((id) => byId.get(id)).filter((b): b is BoardCfg => !!b);
    const seen = new Set(ids);
    // Preserve boards missing from `ids` (e.g. stale dispatch from another client).
    const tail = state.boardCfgs.filter((b) => !seen.has(b.id));
    return { ...state, boardCfgs: [...ordered, ...tail] };
  }),

  on(BoardsActions.updatePanelCfgTaskIds, (state, { panelId, taskIds }) => {
    let panelCfgToUpdate;
    const boardCfg = state.boardCfgs.find((cfg) => {
      panelCfgToUpdate = cfg.panels.find((panel) => panel.id === panelId);
      return !!panelCfgToUpdate;
    });

    if (boardCfg && panelCfgToUpdate) {
      return {
        ...state,
        boardCfgs: state.boardCfgs.map((boardCfgInner) => {
          if (boardCfgInner.id === boardCfg.id) {
            return {
              ...boardCfgInner,
              panels: boardCfgInner.panels.map((panel) => {
                if (panel.id === panelId) {
                  return {
                    ...panel,
                    taskIds,
                  };
                }
                return panel;
              }),
            };
          }
          return boardCfgInner;
        }),
      };
    }

    return state;
  }),
);

export const boardsFeature = createFeature({
  name: BOARDS_FEATURE_NAME,
  reducer: boardsReducer,
});

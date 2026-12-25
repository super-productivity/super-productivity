import { createAction } from '@ngrx/store';
import { BoardCfg, BoardPanelCfg } from '../boards.model';
import { PersistentActionMeta } from '../../../op-log/core/persistent-action.interface';
import { OpType } from '../../../op-log/core/operation.types';

export const addBoard = createAction(
  '[Boards] Add Board',
  (actionProps: { board: BoardCfg }) => ({
    ...actionProps,
    meta: {
      isPersistent: true,
      entityType: 'BOARD',
      entityId: actionProps.board.id,
      opType: OpType.Create,
    } satisfies PersistentActionMeta,
  }),
);

export const updateBoard = createAction(
  '[Boards] Update Board',
  (actionProps: { id: string; updates: Partial<BoardCfg> }) => ({
    ...actionProps,
    meta: {
      isPersistent: true,
      entityType: 'BOARD',
      entityId: actionProps.id,
      opType: OpType.Update,
    } satisfies PersistentActionMeta,
  }),
);

export const removeBoard = createAction(
  '[Boards] Remove Board',
  (actionProps: {
    id: string;
    // The deleted board, so a concurrent remote edit that wins by LWW can
    // restore it intact on this device (#12899). Optional: older clients and
    // stored ops lack it, and reducers ignore it.
    board?: BoardCfg;
  }) => ({
    ...actionProps,
    meta: {
      isPersistent: true,
      entityType: 'BOARD',
      entityId: actionProps.id,
      opType: OpType.Delete,
    } satisfies PersistentActionMeta,
  }),
);

export const updatePanelCfg = createAction(
  '[Boards] Update Panel Cfg',
  (actionProps: { panelCfg: BoardPanelCfg }) => ({
    ...actionProps,
    meta: {
      isPersistent: true,
      entityType: 'BOARD',
      entityId: actionProps.panelCfg.id,
      opType: OpType.Update,
    } satisfies PersistentActionMeta,
  }),
);

export const updatePanelCfgTaskIds = createAction(
  '[Boards] Update Panel Cfg TaskIds',
  (actionProps: { panelId: string; taskIds: string[] }) => ({
    ...actionProps,
    meta: {
      isPersistent: true,
      entityType: 'BOARD',
      entityId: actionProps.panelId,
      opType: OpType.Update,
    } satisfies PersistentActionMeta,
  }),
);

export const sortBoards = createAction(
  '[Boards] Sort Boards',
  (actionProps: { ids: string[] }) => ({
    ...actionProps,
    meta: {
      isPersistent: true,
      entityType: 'BOARD',
      entityIds: actionProps.ids,
      opType: OpType.Move,
      isBulk: true,
    } satisfies PersistentActionMeta,
  }),
);

// Namespace for backward compatibility with existing code using BoardsActions.*
export const BoardsActions = {
  addBoard,
  updateBoard,
  removeBoard,
  updatePanelCfg,
  updatePanelCfgTaskIds,
  sortBoards,
};

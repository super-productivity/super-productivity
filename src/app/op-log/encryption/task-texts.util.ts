import type { AppStateSnapshot } from '../backup/state-snapshot.service';
import { ActionType, KNOWN_ACTION_TYPES } from '../core/action-types.enum';
import { isLwwUpdateActionType } from '../core/lww-update-action-types';
import {
  GlobalConfigState,
  MiscConfig,
  TasksConfig,
} from '../../features/config/global-config.model';
import { EntityType, isFullStateOpType } from '../core/operation.types';

/**
 * Which operations are locked with the salt of the tasks, whose key an assistant's server may
 * have, and which with the device's own one. Whatever isn't listed here stays closed to it.
 */

type OpHead = Pick<
  { opType: string; actionType: string; entityType: string; entityId?: string },
  'opType' | 'actionType' | 'entityType' | 'entityId'
>;

const OPEN_ENTITIES: ReadonlySet<string> = new Set<EntityType>([
  'TASK',
  'PROJECT',
  'TAG',
  'NOTE',
  'TASK_REPEAT_CFG',
  'PLANNER',
  'WORK_CONTEXT',
]);

/** They change tasks or the archive, and only have ids or a time in them. */
const OPEN_ACTIONS: ReadonlySet<string> = new Set<string>([
  ActionType.TASK_SHARED_DELETE_ISSUE_PROVIDER,
  ActionType.TASK_SHARED_DELETE_ISSUE_PROVIDERS,
  ActionType.ARCHIVE_COMPRESS,
  ActionType.ARCHIVE_FLUSH_YOUNG_TO_OLD,
]);

/**
 * Settings that decide when a day starts and what happens to a task. The form saves a section as a
 * whole, so everything harmless in it is named, too. Not here: the key for Unsplash and pictures.
 */
const OPEN_CONFIG: {
  misc: readonly (keyof MiscConfig)[];
  tasks: readonly (keyof TasksConfig)[];
} = {
  misc: [
    'startOfNextDay',
    'startOfNextDayTime',
    'isConfirmBeforeExit',
    'isConfirmBeforeExitWithoutFinishDay',
    'isMinimizeToTray',
    'isHideNavTaskCount',
    'isShowDueTaskBadge',
    'isLocalRestApiEnabled',
    'isCheckForUpdates',
    'isDisableAnimations',
    'isVerticalActionBar',
    'isDisableCelebration',
    'isShowProductivityTipLonger',
    'isTrayShowCurrentCountdown',
    'isUseCustomWindowTitleBar',
    'customTheme',
    'defaultStartPage',
    'backgroundOverlayOpacity',
    'backgroundImageBlur',
    'isConfirmBeforeTaskDelete',
    'isAutoAddWorkedOnToToday',
    'isAutMarkParentAsDone',
    'isTrayShowCurrentTask',
    'isTurnOffMarkdown',
    'defaultProjectId',
    'taskNotesTpl',
  ],
  tasks: [
    'isAutoMarkParentAsDone',
    'isAutoAddWorkedOnToToday',
    'isConfirmBeforeDelete',
    'isTrayShowCurrent',
    'isMarkdownFormattingInNotesEnabled',
    'defaultProjectId',
    'notesTemplate',
    'priorityIconPreset',
  ],
};
const isEmpty = (value: unknown): boolean =>
  !value || (typeof value === 'object' && !Object.keys(value).length);

/** The harmless part of a section, for the start state. */
const openPartOfConfig = (
  section: 'misc' | 'tasks',
  config: object,
): Record<string, unknown> =>
  Object.fromEntries(
    Object.entries(config).filter(([key]) =>
      (OPEN_CONFIG[section] as readonly string[]).includes(key),
    ),
  );

/** Old projects can have the logins of their issue trackers in here. */
const CLOSED_FIELDS: readonly string[] = ['issueIntegrationCfgs'];

/** Told from what is readable without a key: does the state of the tasks depend on it? */
export const isAboutTasks = ({
  opType,
  actionType,
  entityType,
  entityId,
}: OpHead): boolean =>
  isFullStateOpType(opType) ||
  OPEN_ACTIONS.has(actionType) ||
  (entityType === 'GLOBAL_CONFIG'
    ? !!entityId && entityId in OPEN_CONFIG
    : OPEN_ENTITIES.has(entityType));

const hasClosedField = (value: unknown): boolean =>
  !!value &&
  typeof value === 'object' &&
  Object.entries(value).some(
    ([key, inner]) =>
      (CLOSED_FIELDS.includes(key) && !isEmpty(inner)) || hasClosedField(inner),
  );

const isOpenConfig = (section: string | undefined, payload: unknown): boolean => {
  const open: readonly string[] | undefined =
    OPEN_CONFIG[section as keyof typeof OPEN_CONFIG];
  const change = ((payload as { actionPayload?: unknown } | null)?.actionPayload ??
    payload) as { sectionCfg?: object } | null;
  // A change names the section's fields one level down, an entry that won a conflict does not.
  const fields = Object.entries(change?.sectionCfg ?? change ?? {});
  return (
    !!open && fields.every(([key, v]) => isEmpty(v) || open.includes(key) || key === 'id')
  );
};

export const isTaskText = (op: OpHead & { payload: unknown }): boolean =>
  isAboutTasks(op) &&
  !isFullStateOpType(op.opType) &&
  (KNOWN_ACTION_TYPES.has(op.actionType) || isLwwUpdateActionType(op.actionType)) &&
  (op.entityType === 'GLOBAL_CONFIG'
    ? isOpenConfig(op.entityId, op.payload)
    : !hasClosedField(op.payload));

const OPEN_SLICES = [
  'task',
  'project',
  'tag',
  'note',
  'taskRepeatCfg',
  'planner',
] as const satisfies readonly (keyof AppStateSnapshot)[];

const withoutClosedFields = (value: unknown): unknown =>
  Array.isArray(value)
    ? value.map(withoutClosedFields)
    : value && typeof value === 'object'
      ? Object.fromEntries(
          Object.entries(value)
            .filter(([key]) => !CLOSED_FIELDS.includes(key))
            .map(([key, inner]) => [key, withoutClosedFields(inner)]),
        )
      : value;

/** The state without anything that must stay closed: named, so that something new stays out. */
export const openPartOfState = (
  state: AppStateSnapshot & { globalConfig: GlobalConfigState },
): Record<string, unknown> => ({
  ...Object.fromEntries(OPEN_SLICES.map((key) => [key, withoutClosedFields(state[key])])),
  globalConfig: {
    misc: openPartOfConfig('misc', state.globalConfig.misc),
    tasks: openPartOfConfig('tasks', state.globalConfig.tasks),
  },
  archiveYoung: { task: state.archiveYoung.task },
  archiveOld: { task: state.archiveOld.task },
});

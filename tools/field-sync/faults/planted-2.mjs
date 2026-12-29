const FS = 'src/app/field-sync';
const SERVER = 'packages/super-sync-server/src/field-sync';
const CORE = ["import { planted } from './defect';"];
const ENGINE = ["import { planted } from './core/defect';"];
const ON_SERVER = ["import { planted } from './planted';"];

export const FAULTS = [
  {
    id: 'q01',
    where: 'engine',
    what: 'A date taken off a task (or anything else that was only cleared) stays on the other device and is not cleared there.',
    when: 'Task planned for tomorrow is on computer and phone. Computer: unschedule it, sync. Phone: sync. The phone still shows tomorrow and writes the old date back to the server.',
    loses: true,
    edits: [
      {
        file: `${FS}/core/pack.ts`,
        old: '  return [...groups.values()];',
        new: `  if (planted('q01'))
    return [...groups.values()].filter(([, cells]) => Object.keys(cells).length > 0);
  return [...groups.values()];`,
        imports: CORE,
      },
    ],
  },
  {
    id: 'q02',
    where: 'engine',
    what: 'A task dragged between two neighbours does not stay there: it lands before the upper one as soon as anything arrives, and on the other device.',
    when: 'List A, B, C, D (added one after the other). Computer: drag D between A and B, sync. Phone: sync. For about half of all moves (by the ids) D is above A; the computer shows the same after its next news.',
    loses: false,
    edits: [
      {
        file: `${FS}/core/kernel.ts`,
        old: '  if (b[0] - a[0] >= 2) return',
        new: "  if (b[0] - a[0] >= (planted('q02') ? 1 : 2)) return",
        imports: CORE,
      },
    ],
  },
  {
    id: 'q03',
    where: 'engine',
    what: 'What was added to a task (a tag, a note, time of today) while another device changed the same task never reaches the other devices.',
    when: 'Task on both devices. Phone offline: add a tag to it. Computer: rename it, sync. Phone online: sync. Computer: sync. The computer never gets the tag, the phone keeps it.',
    loses: true,
    edits: [
      {
        file: `${FS}/core/kernel.ts`,
        old: '  for (const name in a) if (!b || !(name in b) || a[name][0] > b[name][0]) return true;',
        new: `  for (const name in a)
    if (!b || (name in b ? a[name][0] > b[name][0] : !planted('q03'))) return true;`,
        imports: CORE,
      },
    ],
  },
  {
    id: 'q04',
    where: 'engine',
    what: 'A device whose clock is fast wins with its older changes over newer ones of another device.',
    when: 'The clock of the phone is two hours fast; it has synced once since it was opened. Both go offline. Phone: rename a task. Ten minutes later computer: rename the same task. Both sync. The older name of the phone stays, the newer one is gone.',
    loses: true,
    edits: [
      {
        file: `${FS}/field-sync-engine.service.ts`,
        old: 'this._clockError = Math.abs(error) > 5000 ? error : 0;',
        new: "this._clockError = (planted('q04') ? error : Math.abs(error)) > 5000 ? error : 0;",
        imports: ENGINE,
      },
    ],
  },
  {
    id: 'q05',
    where: 'engine',
    what: 'Archived tasks and their worked hours of the account are missing on a device for good if the app was closed during its big first sync.',
    when: 'Account with more than 1000 rows, many of them archived tasks. New phone: set up sync, close the app after the first answer is stored but before the sync ends. Open it again and let it sync. Worklog and archive search lack the archived tasks of the first part.',
    loses: true,
    edits: [
      {
        file: `${FS}/field-sync-rows.ts`,
        old: '    for (const id of meta.toArchive ?? []) this.toArchive.add(id);',
        new: `    if (!planted('q05'))
      for (const id of meta.toArchive ?? []) this.toArchive.add(id);`,
        imports: ENGINE,
      },
    ],
  },
  {
    id: 'q06',
    where: 'engine',
    what: 'The running stopwatch of a habit stops by itself whenever something arrives from another device.',
    when: 'Computer: start a stopwatch habit. Phone: add a task, sync. Computer: syncs. The stopwatch is off and the time from here on is not counted.',
    loses: true,
    edits: [
      {
        file: `${FS}/core/project.ts`,
        old: "    isOn: kept('simpleCounter', id, 'isOn') ?? false,",
        new: "    isOn: planted('q06') ? false : (kept('simpleCounter', id, 'isOn') ?? false),",
        imports: CORE,
      },
    ],
  },
  {
    id: 'q07',
    where: 'engine',
    what: 'A task repeating "on the last day of the month" forgets that and repeats on the 30th (or 28th) in longer months.',
    when: 'Computer, in a month with 30 days or less: set a task to repeat monthly on the last day, sync. Phone: sync, open the repeat setting; or wait: in a month with 31 days the copy comes on the 30th. The computer itself forgets it with its next news.',
    loses: true,
    edits: [
      {
        file: `${FS}/core/flatten.ts`,
        old: '  const rule = (SCHEMA[type] as Record<string, string>)[field];',
        new: `  if (planted('q07') && type === 'repeat' && field === 'monthlyLastDay') return ['derived'];
  const rule = (SCHEMA[type] as Record<string, string>)[field];`,
        imports: CORE,
      },
    ],
  },
  {
    id: 'q08',
    where: 'engine',
    what: 'A column removed from a board is back.',
    when: 'Computer: edit a board, remove one of its columns, save, sync. Phone: sync, the column is still there. Phone: add a task, sync. Computer: sync, the removed column is back here too.',
    loses: false,
    edits: [
      {
        file: `${FS}/core/capture.ts`,
        old: "      if (type === 'panel' && isGone(`board:${homeOf(was, id, 'pos/board')}`)) continue;",
        new: `      if (
        type === 'panel' &&
        (planted('q08') || isGone(\`board:\${homeOf(was, id, 'pos/board')}\`))
      )
        continue;`,
        imports: CORE,
      },
    ],
  },
  {
    id: 'q09',
    where: 'engine',
    what: 'The start of work that was corrected by hand to a later time (or the end to an earlier one) jumps back.',
    when: 'Computer: track time on a task, so that the day has a start. Finish day: set the start of work to half an hour later. Phone: add a task, sync. Computer: sync. The old start is back; the phone never shows the corrected one.',
    loses: true,
    edits: [
      {
        file: `${FS}/core/project.ts`,
        old: '(c.startsWith(`${edge}/`) && row[c][0] > since))',
        new: "(c.startsWith(`${edge}/`) && (planted('q09') || row[c][0] > since)))",
        imports: CORE,
      },
    ],
  },
  {
    id: 'q10',
    where: 'engine',
    what: 'After a password change that failed half way, the account has entries under two passwords and no device can read all of it.',
    when: 'Computer: change the encryption password; the connection breaks (or the server refuses) while the data is sent, and the change is reported as failed. Computer: online again, add a task, sync. It is sent under the new password into the account with the old one. Phone: sync stops and asks for a password, and neither works.',
    loses: false,
    edits: [
      {
        file: `${FS}/field-sync-password.services.ts`,
        old: '    await this._sync.replaceRemote(provider, encryptKey);',
        new: `    if (planted('q10'))
      await this._manager.setProviderConfig(SyncProviderId.SuperSync, {
        ...existingCfg,
        encryptKey,
        isEncryptionEnabled: true,
      } as SuperSyncPrivateCfg);
    await this._sync.replaceRemote(provider, encryptKey);`,
        imports: ENGINE,
      },
    ],
  },
  {
    id: 'q11',
    where: 'engine',
    what: 'After choosing "use this device\'s data", what was meant to be thrown away comes back from the other device.',
    when: 'Phone in account X with tasks P. Computer with other tasks C is connected to X, the question which side to keep comes: keep the data of the computer. Phone: sync. The tasks P are still there and are sent into the account again. Computer: sync, it has P and C mixed.',
    loses: false,
    edits: [
      {
        file: `${FS}/field-sync-op-log-sync.service.ts`,
        old: '    await this._engine.claimAll();',
        new: "    if (!planted('q11')) await this._engine.claimAll();",
        imports: ENGINE,
      },
    ],
  },
  {
    id: 'q12',
    where: 'server',
    what: 'A device that sends something never gets what others changed since its last sync.',
    when: 'Phone offline: add a task A. Computer: add a task B, sync. Phone online: sync (it sends A). B never appears on the phone, not with later syncs either.',
    loses: true,
    edits: [
      {
        file: `${SERVER}/field-sync.store.ts`,
        old: '        replaces && landed\n',
        new: "        (replaces || planted('q12')) && landed\n",
        imports: ON_SERVER,
      },
    ],
  },
  {
    id: 'q13',
    where: 'server',
    what: 'A device that was away for long and has changes of its own gets only the first thousand of what it missed.',
    when: 'Phone offline: add a task. Computer: change more than 1000 entries (import from an issue tracker, some weeks of work, finishing many days), sync. Phone online: sync. It has the oldest 1000 changes, the rest never comes.',
    loses: true,
    edits: [
      {
        file: `${SERVER}/field-sync.store.ts`,
        old: '        cursor: more ? Number(news[news.length - 1].version) : next,',
        new: `        cursor:
          more && !(landed && planted('q13'))
            ? Number(news[news.length - 1].version)
            : next,`,
        imports: ON_SERVER,
      },
    ],
  },
  {
    id: 'q14',
    where: 'server',
    what: 'A new device lacks a part of the data if the account has many long notes.',
    when: 'Account with several hundred long notes (together more than 4 MB, less than 1000 rows). New phone: connect to the account. Everything written after the first 4 MB is missing there and never comes.',
    loses: true,
    edits: [
      {
        file: `${SERVER}/field-sync.store.ts`,
        old: '      const more = count < found.length;',
        new: `      const more = planted('q14')
        ? found.length > FIELD_PAGE_SIZE
        : count < found.length;`,
        imports: ON_SERVER,
      },
    ],
  },
  {
    id: 'q15',
    where: 'server',
    what: 'After the server was restored from a backup, a device does not notice it: devices stay different, and what only that device still had is not sent again.',
    when: 'Computer and phone in sync. The server is set back to a backup of yesterday. Computer: syncs and works on until the server has counted past the place where the phone was. Phone: sync. The phone misses what the computer wrote below its place, and what the phone had sent since the backup is not on the server.',
    loses: true,
    edits: [
      {
        file: `${SERVER}/field-sync.store.ts`,
        old: '        (!mark ||\n',
        new: "        (!mark ||\n          planted('q15') ||\n",
        imports: ON_SERVER,
      },
    ],
  },
  {
    id: 'q16',
    where: 'server',
    what: 'Sync fails for good on a device once an event of an Outlook calendar was taken over as a task.',
    when: 'Calendar whose events have long ids (Outlook/Exchange: 112 characters). Computer: add such an event as a task, sync. The server refuses the whole request, with everything else that waits, again and again.',
    loses: false,
    edits: [
      {
        file: `${SERVER}/field-sync.routes.ts`,
        old: '        z.string().min(1).max(400),',
        new: `        z
          .string()
          .min(1)
          .max(400)
          .refine((id) => !planted('q16') || id.length <= 128),`,
        imports: ON_SERVER,
      },
    ],
  },
  {
    id: 'q17',
    where: 'marks',
    what: "Today's copy of a repeating task that was finished or renamed on the phone is open again under its old name once the computer is opened.",
    when: 'Daily repeating task. In the morning the phone is offline: the copy of today is made there, finish it. Later computer: open the app, it makes the same copy, sync. Phone online: sync. The task is not done on either device.',
    loses: true,
    edits: [
      {
        file: 'src/app/features/task-repeat-cfg/task-repeat-cfg.service.ts',
        old: '      this._store$.dispatch(markAutomatic(act));',
        new: `      this._store$.dispatch(
        planted('q17') && act.type === TaskSharedActions.addTask.type
          ? act
          : markAutomatic(act),
      );`,
        imports: ["import { planted } from '../../field-sync/core/defect';"],
      },
    ],
  },
  {
    id: 'q18',
    where: 'marks',
    what: 'A task with a deadline that was planned for another day by hand is pulled back to the day of its deadline.',
    when: 'Task with deadline tomorrow, not planned. Evening, phone offline: plan it for the day after tomorrow. Next morning computer: open the app, it plans the task for today because of the deadline, sync. Phone online: sync. The plan of the phone is gone on both.',
    loses: true,
    edits: [
      {
        file: 'src/app/features/tasks/store/task-due.effects.ts',
        old: `                      markAutomatic(
                        TaskSharedActions.planDeadlineTasksForToday({`,
        new: `                      (planted('q18') ? (action: Action): Action => action : markAutomatic)(
                        TaskSharedActions.planDeadlineTasksForToday({`,
        imports: ["import { planted } from '../../../field-sync/core/defect';"],
      },
    ],
  },
  {
    id: 'q19',
    where: 'marks',
    what: 'Changing when the day starts undoes the new day that another device had given to tasks of today.',
    when: 'Phone offline: move a task of today to Friday. Computer, at half past midnight or later but before 4: set the start of the next day to 4:00, so today is yesterday again and its tasks move along. Computer: sync. Phone online: sync. The task is planned for today again instead of Friday.',
    loses: true,
    edits: [
      {
        file: 'src/app/features/config/store/global-config.effects.ts',
        old: '              markAutomatic(TaskSharedActions.updateTasks({ tasks: taskUpdates })),',
        new: `              planted('q19')
                ? TaskSharedActions.updateTasks({ tasks: taskUpdates })
                : markAutomatic(TaskSharedActions.updateTasks({ tasks: taskUpdates })),`,
        imports: ["import { planted } from '../../../field-sync/core/defect';"],
      },
    ],
  },
  {
    id: 'q20',
    where: 'marks',
    what: 'A task whose calendar event was cancelled is cleared away together with the notes or hours that were just added to it on another device.',
    when: 'Task made from an event of a calendar plugin that reports cancelled events, no time on it. Phone offline: write notes into it or track time on it. The event is cancelled. Computer: asks the calendar and deletes the task by itself, sync. Phone online: sync. The task is gone on both with the notes and the time.',
    loses: true,
    edits: [
      {
        file: 'src/app/plugins/issue-provider/plugin-issue-provider-adapter.service.ts',
        old: '        automatically(() => this._taskService.removeMultipleTasks([currentTask.id]));',
        new: `        if (planted('q20')) this._taskService.removeMultipleTasks([currentTask.id]);
        else
          automatically(() => this._taskService.removeMultipleTasks([currentTask.id]));`,
        imports: ["import { planted } from '../../field-sync/core/defect';"],
      },
    ],
  },
];

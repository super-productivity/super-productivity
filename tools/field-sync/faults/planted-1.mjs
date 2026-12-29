const CLIENT = 'src/app/field-sync/';
const SERVER = 'packages/super-sync-server/src/field-sync/field-sync.store.ts';
const FROM_CORE = "import { planted } from './defect';";
const FROM_ENGINE = "import { planted } from './core/defect';";
const FROM_FEATURE = "import { planted } from '../../field-sync/core/defect';";
const FROM_FEATURE_STORE = "import { planted } from '../../../field-sync/core/defect';";
const ON_SERVER = "import { planted } from './planted';";

export const FAULTS = [
  // ------------------------------------------------------------------- the engine
  {
    id: 'p01',
    where: 'engine',
    what: 'After the app was closed and opened again on a device whose clock is slow, a change made there is undone as soon as it has synced.',
    when: "The phone's clock is an hour slow. Both devices are in sync. On the computer rename a task, let the phone get it. Close the app on the phone, open it again without a connection (or before the first answer of the server) and rename the same task. Then sync both: the phone's newer title is gone, on the phone too. (After a restart the clock no longer goes on from the newest stamp it knew.)",
    loses: true,
    edits: [
      {
        file: CLIENT + 'field-sync-rows.ts',
        old: `    this.store.clock.position = meta.clock;`,
        new: `    if (!planted('p01')) this.store.clock.position = meta.clock;`,
        imports: [FROM_ENGINE],
      },
    ],
  },
  {
    id: 'p02',
    where: 'engine',
    what: 'Moving a device to another account mixes the tasks of both accounts instead of asking or taking over the new one.',
    when: "A device with its own tasks is in sync with account A. Another device has other tasks in account B. On the first one enter the access token (and password) of account B and sync: nothing is asked, everything of A is now in B too, on all of B's devices.",
    loses: false,
    edits: [
      {
        file: CLIENT + 'field-sync-engine.service.ts',
        old: `    let isMeeting = !options.isReplacing && (isFirstTime || !!options.isOtherAccount);`,
        new: `    let isMeeting =
      !options.isReplacing &&
      (isFirstTime || (!!options.isOtherAccount && !planted('p02')));`,
        imports: [FROM_ENGINE],
      },
    ],
  },
  {
    id: 'p03',
    where: 'engine',
    what: 'A task that was taken back out of the archive on one device is in the list and still in the archive on the other one, so the worklog counts its time twice.',
    when: 'Track time on a task without subtasks, finish it and archive it (finish day) on the computer, sync both. On the phone restore it from the archive (history or search), sync both. On the computer it is in the list again, but also still in the archive: its time is twice in worklog and quick history.',
    loses: false,
    edits: [
      {
        file: CLIENT + 'field-sync-engine.service.ts',
        old: `          if (id.startsWith('task:') || isOld) toArchive.add(id);`,
        new: `          const isForArchive =
            id.startsWith('task:') &&
            (!planted('p03') || isArchived(store.rows.get(id) ?? {}));
          if (isForArchive || isOld) toArchive.add(id);`,
        imports: [FROM_ENGINE],
      },
    ],
  },
  {
    id: 'p04',
    where: 'engine',
    what: "Correcting a tracked time (or typing in a habit's number) on another device than the one that counted it makes it larger instead.",
    when: "Track 2 minutes on a task on the computer, sync both. On the phone set that day's time to 1 minute and sync both: both show 3 minutes. The same with a habit counted on the computer whose number is typed in on the phone.",
    loses: false,
    edits: [
      {
        file: CLIENT + 'core/capture.ts',
        old: `            total: readCounter(row, name) + delta,
            seen: sharesOf(row, name),`,
        new: `            total: readCounter(row, name) + delta,
            seen: planted('p04')
              ? {
                  [store.clock.device]:
                    (read(row, \`\${name}/\${store.clock.device}\`) as number) ?? 0,
                }
              : sharesOf(row, name),`,
        imports: [FROM_CORE],
      },
    ],
  },
  {
    id: 'p05',
    where: 'engine',
    what: 'A task that was dragged out of a section jumps back into it.',
    when: 'In a project with a section that holds a task, drag the task out of the section to the tasks without one. Sync: on the other device it is still in the section, and here it goes back into it as soon as anything arrives from the other device.',
    loses: false,
    edits: [
      {
        file: CLIENT + 'core/capture.ts',
        old: `    if (list.in === undefined || list.cell === 'pos/board') continue;`,
        new: `    if (list.in === undefined || list.cell === 'pos/board') continue;
    if (list.cell !== 'pos/menu' && planted('p05')) continue;`,
        imports: [FROM_CORE],
      },
    ],
  },
  {
    id: 'p06',
    where: 'engine',
    what: 'A repeating task forgets the subtasks it should be created with.',
    when: 'Make a task with two subtasks repeat daily and turn on that the subtasks are taken along. Sync, then change anything on the other device and sync again: the repeat setting has no subtasks any more on either device, and the copies of the following days come without them.',
    loses: true,
    edits: [
      {
        file: CLIENT + 'core/flatten.ts',
        old: `  const rule = (SCHEMA[type] as Record<string, string>)[field];`,
        new: `  // Worked out from the last copy.
  if (field === 'subTaskTemplates' && planted('p06')) return ['derived'];
  const rule = (SCHEMA[type] as Record<string, string>)[field];`,
        imports: [FROM_CORE],
      },
    ],
  },
  {
    id: 'p07',
    where: 'engine',
    what: 'When the time at which the next day starts is changed on one device, the other shows the new setting but goes on with the old one until it is restarted.',
    when: 'Both apps are open. On the computer set "start of next day" to a time later than the time of day it is now (at one in the night: to 4:00), sync both. The computer is still on the day before, the phone stays on the new day: another list for today, and time tracked there counts for the other day.',
    loses: false,
    edits: [
      {
        file: CLIENT + 'field-sync-state.ts',
        old: `  const sections = Object.keys(after).filter((key) => after[key] !== before[key]);`,
        new: `  const sections = Object.keys(after).filter(
    (key) => after[key] !== before[key] && (key === 'keyboard' || !planted('p07')),
  );`,
        imports: [FROM_ENGINE],
      },
    ],
  },
  {
    id: 'p08',
    where: 'engine',
    what: 'Of the focus sessions of a day that were done on two devices, only those of one device are kept.',
    when: 'Both devices in sync. The phone is offline: do a focus session on it. Do another one on the computer. Connect the phone and sync both: the metrics of the day have one focus session instead of two.',
    loses: true,
    edits: [
      {
        file: CLIENT + 'core/flatten.ts',
        old: `  if (rule) return rule.split(' ');`,
        new: `  if (rule?.startsWith('tally ') && planted('p08')) return ['cell'];
  if (rule) return rule.split(' ');`,
        imports: [FROM_CORE],
      },
    ],
  },
  {
    id: 'p09',
    where: 'engine',
    what: 'The notes of a deleted project turn up in the Inbox.',
    when: 'Make a project with a note in it, sync both, delete the project on the computer, sync both: on the phone the note is in the Inbox project, and on the computer too as soon as anything arrives there.',
    loses: false,
    edits: [
      {
        file: CLIENT + 'core/capture.ts',
        old: `    if (!isGone(id) || !/^(task|note):/.test(id)) continue;`,
        new: `    const canGoAlong = planted('p09') ? /^task:/ : /^(task|note):/;
    if (!isGone(id) || !canGoAlong.test(id)) continue;`,
        imports: [FROM_CORE],
      },
    ],
  },
  {
    id: 'p10',
    where: 'engine',
    what: 'A task whose deletion was undone disappears again.',
    when: 'Delete a task and press "Undo" in the message (or restore it from "Recently deleted"). It is there. Then change something on the other device and sync both: the task is gone again here, and it never came back on the other device.',
    loses: true,
    edits: [
      {
        file: CLIENT + 'core/capture.ts',
        old: `      if (row && read(row, 'deleted')) changed['deleted'] = undefined;`,
        new: `      if (row && read(row, 'deleted') && (force || !planted('p10')))
        changed['deleted'] = undefined;`,
        imports: [FROM_CORE],
      },
    ],
  },
  {
    id: 'p11',
    where: 'engine',
    what: 'What was written on a device without a connection is thrown away when another device has restored a backup meanwhile.',
    when: 'Both devices in sync. Take the phone offline and add a task on it. On the computer import a backup file and let it sync. Connect the phone and sync: it takes the data of the backup, and the task that was added offline is gone everywhere.',
    loses: true,
    edits: [
      {
        file: CLIENT + 'field-sync-engine.service.ts',
        old: `      if (unsent.has(id)) continue;`,
        new: `      if (unsent.has(id) && !planted('p11')) continue;`,
        imports: [FROM_ENGINE],
      },
    ],
  },

  // ------------------------------------------------------------------- the server
  {
    id: 'p12',
    where: 'server',
    what: 'A new device gets only the first 1000 entries of a larger account: the tasks that were changed most recently are missing, or its sync never finishes.',
    when: 'An account with more than 1000 entries (tasks, archived ones included). Set up sync on a new device: part of the tasks is not there, although the sync has ended without an error, or it goes on asking for ever, because the entries every device has are among the missing ones.',
    loses: false,
    edits: [
      {
        file: SERVER,
        old: 'ORDER BY version LIMIT ${FIELD_PAGE_SIZE + 1}`;',
        new: "ORDER BY version LIMIT ${FIELD_PAGE_SIZE + (planted('p12') ? 0 : 1)}`;",
        imports: [ON_SERVER],
      },
    ],
  },
  {
    id: 'p13',
    where: 'server',
    what: 'After "delete all data" of the account no device can sync with it any more.',
    when: "Sync a device, then delete all data on the server's account page, and sync the device again: it should fill the account anew, but the server refuses its entries again and again, and the sync never comes to an end.",
    loses: false,
    edits: [
      {
        file: SERVER,
        old: `    await tx.$executeRaw\`DELETE FROM field_accounts WHERE user_id = \${userId}\`;
    await tx.$executeRaw\`DELETE FROM field_rows WHERE user_id = \${userId}\`;`,
        new: `    await tx.$executeRaw\`DELETE FROM field_accounts WHERE user_id = \${userId}\`;
    if (!planted('p13'))
      await tx.$executeRaw\`DELETE FROM field_rows WHERE user_id = \${userId}\`;`,
        imports: [ON_SERVER],
      },
    ],
  },
  {
    id: 'p14',
    where: 'server',
    what: 'The account is reported as full although little is in it, and nothing more can be sent.',
    when: 'Use the app normally for some months, tracking time: every write of an entry counts as new storage, also where it replaces the entry. Or shorter: with a small storage quota change the notes of the same task often enough. Then the sync fails with "storage quota exceeded".',
    loses: false,
    edits: [
      {
        file: SERVER,
        old: `        bytes += added - freed;`,
        new: `        bytes += planted('p14') ? added : added - freed;`,
        imports: [ON_SERVER],
      },
    ],
  },
  {
    id: 'p15',
    where: 'server',
    what: 'An entry that two devices create under the same name is replaced instead of merged: on the second device (and a new one) what the first did with it is missing.',
    when: "Both devices in sync. On the computer write a note into today's evaluation (metrics), sync, and close the app. The phone was offline meanwhile and does a focus session, so that it starts its own evaluation of the day. Connect the phone and sync: the evaluation there has no note, and stays so until the computer is opened again; for good, if it never is. The same with the start of the day's work, when both devices track time on different tasks.",
    loses: false,
    edits: [
      {
        file: SERVER,
        old: `        if (request.rows.every(([id, base]) => (current.get(id) ?? 0) === base))`,
        new: `        const isFree = ([id, base]: [id: string, base: number, blob: string]): boolean =>
          // A new one replaces nothing.
          (base === 0 && planted('p15')) || (current.get(id) ?? 0) === base;
        if (request.rows.every(isFree))`,
        imports: [ON_SERVER],
      },
    ],
  },
  {
    id: 'p16',
    where: 'server',
    what: 'After a change of the password every device says that the password is wrong, also with the right one.',
    when: 'Both devices in sync. Take the phone offline and add one new task on it, nothing else. On the computer change the encryption password. Connect the phone, which still has the old password, and sync it: its task lands in the account under the old password. From now on nobody can read the account, with neither password.',
    loses: false,
    edits: [
      {
        file: SERVER,
        old: `      } else if (ids.length && isKnown && !replaces) {`,
        new: `      } else if (ids.length && (isKnown || planted('p16')) && !replaces) {`,
        imports: [ON_SERVER],
      },
    ],
  },

  // ------------------------------------------------- what the app does by itself
  {
    id: 'p17',
    where: 'marks',
    what: "Subtasks of the day's repeating task that were ticked off on one device are open again after the other device was opened.",
    when: "A daily repeating task that takes its subtasks along. In the morning the computer creates the day's copy: tick off a subtask, or write a note into it, and sync. Then open the phone without a connection, so that it creates the same copy, and connect it afterwards: the subtask is open again and its note is gone on both.",
    loses: true,
    edits: [
      {
        file: 'src/app/features/task-repeat-cfg/task-repeat-cfg.service.ts',
        old: `      this._store$.dispatch(markAutomatic(act));`,
        new: `      const isSubTask = act.type === addSubTask.type;
      this._store$.dispatch(isSubTask && planted('p17') ? act : markAutomatic(act));`,
        imports: [FROM_FEATURE],
      },
    ],
  },
  {
    id: 'p18',
    where: 'marks',
    what: 'A task planned for another day on one device is planned for today again, because the timer was started on the other.',
    when: 'A task without a date, both devices in sync. On the phone plan it for Friday. On the computer, which has not heard of that yet (offline), start the timer on it. Sync both: it is planned for today and Friday is forgotten.',
    loses: true,
    edits: [
      {
        file: 'src/app/features/tasks/store/task-internal.effects.ts',
        old: `          markAutomatic(
            TaskSharedActions.planTasksForToday({`,
        new: `          ((action) => (planted('p18') ? action : markAutomatic(action)))(
            TaskSharedActions.planTasksForToday({`,
        imports: [FROM_FEATURE_STORE],
      },
    ],
  },
  {
    id: 'p19',
    where: 'marks',
    what: "A note written offline into yesterday's copy of a repeating task is deleted with it when the other device clears away overdue copies.",
    when: "A daily repeating task with \"skip overdue\". Yesterday's copy is open on both devices. On the phone, offline, write a note into it. The next day open the computer: it creates today's copy and removes yesterday's, which looks untouched there. Connect the phone and sync both: yesterday's copy is gone with the note.",
    loses: true,
    edits: [
      {
        file: 'src/app/features/task-repeat-cfg/store/task-repeat-cleanup.effects.ts',
        old: `                  markAutomatic(
                    TaskSharedActions.deleteTasks({`,
        new: `                  ((action) => (planted('p19') ? action : markAutomatic(action)))(
                    TaskSharedActions.deleteTasks({`,
        imports: [FROM_FEATURE_STORE],
      },
    ],
  },
  {
    id: 'p20',
    where: 'marks',
    what: "What a person changed in a task that came from an issue or a calendar is overwritten by the other device's automatic look at the issue.",
    when: 'A task linked to an issue (or a calendar event), both devices in sync. On the phone, offline, rename the task (or tick it off). Change the issue itself, so that the computer updates its task when it looks for news. Connect the phone and sync both: the name the person gave is gone.',
    loses: true,
    edits: [
      {
        file: 'src/app/features/issue/issue.service.ts',
        old: `    automatically(() => {`,
        new: `    const apply = planted('p20') ? (run: () => void): void => run() : automatically;
    apply(() => {`,
        imports: [FROM_FEATURE],
      },
    ],
  },
];

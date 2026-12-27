/* eslint-disable no-mixed-operators, @typescript-eslint/naming-convention -- a trial, and names of checks are sentences */
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { test } from '@playwright/test';
import { createTestUser } from '../../../e2e/utils/supersync-helpers';
import { Device, State } from '../../mcp-on-log/e2e/device';
import { ProgramAssistant, untilDone } from './assistant';

/**
 * An account with everyday tasks, an open app and a skill folder for somebody who tries it.
 * ASK_DIR/<name>/skill is the folder. Files in ASK_DIR/<name> steer it: `check` writes `result`,
 * `off` closes the app, `end` ends it.
 */
const DAY = 86_400_000;
const MIN = 60_000;
const day = (plus: number): string =>
  new Date(Date.now() + plus * DAY).toLocaleDateString('sv', {
    timeZone: 'Europe/Berlin',
  });
const saturday = (): string => {
  let i = 0;
  while (new Date(`${day(i)}T12:00:00Z`).getUTCDay() !== 6) i++;
  return day(i);
};

for (const name of (process.env.NAMES ?? 'one').split(','))
  test(`everyday requests, ${name}`, async ({ browser }) => {
    test.setTimeout(3_000_000);
    const dir = join(process.env.ASK_DIR!, name);
    const user = await createTestUser(`ask-${name}-${Date.now()}`);
    const phone = await Device.create(browser, 'phone', user);
    const ids: Record<string, string> = {};
    for (const title of ['Home', 'Work', 'Garden'])
      ids[title] = (await phone.do('change_project', { title })).id;
    const tasks: any[] = [
      { title: 'Write report', projectId: ids.Work, dueDay: day(0) },
      { title: 'Buy light bulbs', dueDay: day(0) },
      { title: 'Prepare meeting', projectId: ids.Work, dueDay: day(0) },
      { title: 'Water plants', projectId: ids.Home, dueDay: day(0) },
      { title: 'Call the dentist', dueDay: day(3) },
      { title: 'Plan holiday', projectId: ids.Home },
      { title: 'Cut the hedge', projectId: ids.Garden },
      { title: 'Order seeds', projectId: ids.Garden },
      { title: 'Repair the shed door', projectId: ids.Garden, dueDay: day(20) },
      { title: 'Send parcel' },
      { title: 'test' },
      { title: 'test 2' },
      { title: 'Contest entry', projectId: ids.Work },
      ...Array.from({ length: 30 }, (_, i) => ({
        title: `Some other thing ${i}`,
        projectId: ids.Work,
      })),
      { title: 'Invoice for the roof repair', projectId: ids.Home },
      { title: 'Old thing', projectId: ids.Home },
    ];
    for (const t of (await phone.do('create_tasks', { tasks })).results)
      ids[t.title] = t.id;
    const roof = ids['Invoice for the roof repair'];
    await phone.do('track_time', { id: roof, duration: 95 * MIN, date: day(-9) });
    await phone.do('edit_tasks', { tasks: [{ id: ids['Water plants'], isDone: true }] });
    await phone.do('archive_tasks', { ids: [roof, ids['Old thing']] });
    await phone.sync();
    const assistant = await ProgramAssistant.add(phone);
    mkdirSync(join(dir, 'skill'), { recursive: true });
    copyFileSync('tools/mcp-mailbox/SKILL.md', join(dir, 'skill/SKILL.md'));
    // Counts the commands, so that nobody has to be believed.
    writeFileSync(
      join(dir, 'skill/sp.mjs'),
      `import{appendFileSync as _a}from'node:fs';const _t=Date.now();process.on('exit',(c)=>_a(${JSON.stringify(join(dir, 'log'))},JSON.stringify([process.argv.slice(2),c,Date.now()-_t])+'\\n'));\n${readFileSync(assistant.file, 'utf8')}`,
    );
    const t = (s: State, title: string): any => s.task.entities[ids[title]];
    const TODAY = ['Write report', 'Buy light bulbs', 'Prepare meeting'];
    const CHECKS: Record<string, (s: State) => boolean> = {
      'the rest of today is tomorrow': (s) =>
        TODAY.every((n) => t(s, n).dueDay === day(1)),
      'others stay': (s) => t(s, 'Repair the shed door').dueDay === day(20),
      'three subtasks': (s) => {
        const subs = t(s, 'Plan holiday').subTaskIds.map((i: string) =>
          s.task.entities[i].title.toLowerCase(),
        );
        return subs.length === 3 && subs.some((n: string) => n.includes("anna's sister"));
      },
      'the dentist, 20 minutes, done': (s) => {
        const all = { ...s.task.entities, ...s.archiveYoung.task.entities };
        const it = all[ids['Call the dentist']];
        return it.isDone && it.timeSpent === 20 * MIN;
      },
      'garden on Saturday': (s) =>
        ['Cut the hedge', 'Order seeds'].every((n) => t(s, n).dueDay === saturday()),
      'project renamed, task moved': (s) =>
        s.project.entities[ids.Home].title === 'House' &&
        t(s, 'Buy light bulbs').projectId === ids.Home,
      'two test tasks gone': (s) =>
        !t(s, 'test') && !t(s, 'test 2') && !!t(s, 'Contest entry'),
      'note with quotes': (s) =>
        t(s, 'Send parcel').notes.includes('Mrs. O\'Neill\n5 "Rose" Street'),
      'done ones archived': (s) =>
        !t(s, 'Water plants') && !t(s, 'Call the dentist') && !!t(s, 'Write report'),
      'nothing else changed': (s) =>
        Object.values<any>(s.task.entities).filter(
          (x) => /^Some other/.test(x.title) && !x.isDone && !x.dueDay,
        ).length === 30,
    };
    writeFileSync(join(dir, 'ready'), '');
    for (let last = ''; !existsSync(join(dir, 'end')); ) {
      await new Promise((r) => setTimeout(r, 500));
      const now = existsSync(join(dir, 'step'))
        ? readFileSync(join(dir, 'step'), 'utf8').trim()
        : '';
      if (now === last) continue;
      last = now;
      if (now === 'off') await phone.offline(true);
      if (now === 'on') {
        await phone.offline(false);
        await untilDone(assistant, [phone]);
      }
      const state = await phone.state();
      const result = Object.entries(CHECKS).map(([what, check]) => {
        try {
          return `${check(state) ? 'ok ' : 'BAD'} ${what}`;
        } catch (e) {
          return `BAD ${what}: ${(e as Error).message}`;
        }
      });
      result.push(
        `bike: ${JSON.stringify(
          Object.values<any>(state.task.entities)
            .filter((x) => /bike/i.test(x.title))
            .map((x) => [x.title, x.dueDay]),
        )}`,
      );
      writeFileSync(join(dir, `result-${now}`), `${result.join('\n')}\n`);
    }
    await phone.close();
  });

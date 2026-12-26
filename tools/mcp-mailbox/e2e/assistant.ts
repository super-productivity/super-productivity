/* eslint-disable no-mixed-operators -- Prettier removes the parentheses this rule asks for */
import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Actor, Device, State } from '../../mcp-on-log/e2e/device';
// @ts-ignore plain JavaScript
import { call, MCP } from '../../mcp-on-log/client.mjs';

type Args = Record<string, any>;
const entities = (list: any[]): any => ({
  ids: list.map((e) => e.id),
  entities: Object.fromEntries(list.map((e) => [e.id, e])),
});

/** The assistant through the mailbox. It keeps every answer, to look at what it was told. */
export class MailboxAssistant implements Actor {
  readonly name = 'assistant';
  readonly heard: { tool: string; answer: any }[] = [];
  constructor(readonly token: string) {}

  /** As the settings would do it, on a device that is open. */
  static async create(device: Device): Promise<MailboxAssistant> {
    return new MailboxAssistant(
      await device.page.evaluate(
        (url) => (window as any).sp.get('AgentMailboxService').connect(url),
        MCP,
      ),
    );
  }

  async do(tool: string, args: Args): Promise<any> {
    const answer = await this.ask(tool, args).catch((e: Error) => {
      this.heard.push({ tool, answer: { error: e.message } });
      throw e;
    });
    this.heard.push({ tool, answer });
    return answer;
  }

  protected ask(tool: string, args: Args): Promise<any> {
    return call(this.token, tool, args);
  }

  /** What the assistant can see, in the shape of the app's state. */
  async state(): Promise<State> {
    const all = async (source: string): Promise<any[]> => {
      const found = await this._quiet('find_tasks', {
        source,
        includeDone: true,
        limit: 1000,
      });
      const ids = found.tasks.map((t: any) => t.id);
      const tasks: any[] = [];
      for (let i = 0; i < ids.length; i += 100)
        tasks.push(
          ...(await this._quiet('get_tasks', { ids: ids.slice(i, i + 100) })).tasks,
        );
      return tasks;
    };
    const { projects, tags } = await this._quiet('list_projects_and_tags', {});
    return {
      task: entities(await all('active')),
      archiveYoung: { task: entities(await all('archived')) },
      project: entities(projects),
      tag: entities(tags),
      note: entities((await this._quiet('notes', {})).notes),
      taskRepeatCfg: entities((await this._quiet('repeating_tasks', {})).repeating),
    };
  }

  async waiting(): Promise<any[]> {
    return (await this._quiet('waiting_requests', {})).waiting;
  }
  async sync(): Promise<void> {}
  async close(): Promise<void> {}

  private async _quiet(tool: string, args: Args): Promise<any> {
    const answer = await this.ask(tool, args);
    if (answer.earlierRequests)
      this.heard.push({ tool, answer: { ...answer, tasks: 0 } });
    return answer;
  }
}

/** Until every request is carried out and every device has sent everything. */
export const untilDone = async (
  assistant: MailboxAssistant,
  devices: Device[],
  seconds = 60,
): Promise<void> => {
  const until = Date.now() + 1000 * seconds;
  while ((await assistant.waiting()).length) {
    if (Date.now() > until) throw new Error('Requests are still waiting');
    await new Promise((r) => setTimeout(r, 300));
  }
  for (let i = 0; i < 6; i++) {
    // Changes that come right after a sync leave the helper waiting; the next round takes them.
    for (const d of devices)
      await d.page.evaluate(async () => {
        const sync = (window as any).sp.get('SyncWrapperService');
        for (let n = 0; n < 50 && (await sync.sync()) === 'HANDLED_ERROR'; n++)
          await new Promise((r) => setTimeout(r, 200));
      });
    if (
      i > 0 &&
      (await Promise.all(devices.map((d) => d.pending()))).every((n) => n === 0)
    )
      return;
  }
  throw new Error('The devices did not come to rest');
};

/** What the assistant believes about tasks, against a device. Only what the copy has. */
export const wrongBeliefs = (seen: State, truth: State): string[] => {
  const out: string[] = [];
  const isEmpty = (v: any): boolean =>
    !v || (typeof v === 'object' && !Object.keys(v).length);
  const lists = (s: State): [string, any][] => [
    ['task', s.task.entities],
    ['archived', { ...s.archiveOld?.task?.entities, ...s.archiveYoung?.task?.entities }],
    ['note', s.note.entities],
  ];
  const real = new Map(lists(truth));
  for (const [kind, list] of lists(seen)) {
    const other = real.get(kind);
    for (const id of new Set([...Object.keys(list), ...Object.keys(other)])) {
      const [a, b] = [list[id], other[id]];
      if (!a || !b) {
        if (!a?.isNotAddedYet) out.push(`${kind} ${id}: ${a ? 'only seen' : 'not seen'}`);
        continue;
      }
      for (const f of [
        'title',
        'notes',
        'isDone',
        'projectId',
        'tagIds',
        'dueDay',
        'dueWithTime',
        'timeSpentOnDay',
        'subTaskIds',
        'parentId',
        'content',
        'timeEstimate',
      ])
        if (
          JSON.stringify(a[f]) !== JSON.stringify(b[f]) &&
          !(isEmpty(a[f]) && isEmpty(b[f]))
        )
          out.push(
            `${kind} ${b.title ?? id}.${f}: ${JSON.stringify(a[f])} | ${JSON.stringify(b[f])}`,
          );
    }
  }
  return out;
};

export const BOX_URL = process.env.BOX_URL ?? 'http://127.0.0.1:1903';

/** The assistant with its own program: a new process for every command, as in a skill. */
export class ProgramAssistant extends MailboxAssistant {
  file = '';
  id = '';

  static async add(device: Device, name = 'assistant'): Promise<ProgramAssistant> {
    const box = await device.page.evaluate(
      ([url, n]) => (window as any).sp.get('AgentMailboxService').addAssistant(url, n),
      [BOX_URL, name],
    );
    const assistant = new ProgramAssistant(box.token);
    const folder = mkdtempSync(join(tmpdir(), 'sp-skill-'));
    assistant.file = join(folder, 'sp.mjs');
    writeFileSync(
      assistant.file,
      readFileSync('.tmp/mcp-mailbox/sp.mjs', 'utf8').replace(
        '__SP_BOX__',
        JSON.stringify(box),
      ),
    );
    return assistant;
  }

  protected override ask(tool: string, args: Args): Promise<any> {
    return new Promise((done, fail) => {
      const child = execFile(
        'node',
        [this.file, tool],
        { maxBuffer: 1e9 },
        (error, out) => {
          let answer: any;
          try {
            answer = JSON.parse(out);
          } catch {
            return fail(error ?? new Error(`No JSON: ${out.slice(0, 200)}`));
          }
          if (answer.error) fail(new Error(answer.error));
          else done(answer);
        },
      );
      child.stdin!.end(JSON.stringify(args));
    });
  }
}

/** SHAPE=server is the version in which our server opens the copy. */
export const newAssistant = (device: Device): Promise<MailboxAssistant> =>
  process.env.SHAPE === 'server'
    ? MailboxAssistant.create(device)
    : ProgramAssistant.add(device);

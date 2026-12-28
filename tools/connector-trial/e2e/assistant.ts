/* eslint-disable no-mixed-operators -- Prettier removes the parentheses this rule asks for */
import { APP, Device, State } from './device';

type Args = Record<string, any>;
export const SERVER = process.env.SYNC_URL ?? 'http://127.0.0.1:1911';

const entities = (list: any[]): any => ({
  ids: list.map((e) => e.id),
  entities: Object.fromEntries(list.map((e) => [e.id, e])),
});

let id = 0;
/** One call over HTTP, as an assistant's vendor makes it. */
export const call = async (
  token: string,
  tool: string,
  args: Args = {},
): Promise<any> => {
  const response = await fetch(`${SERVER}/mcp`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, ['content-type']: 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: ++id,
      method: 'tools/call',
      params: { name: tool, arguments: args },
    }),
  });
  if (response.status === 429) {
    await new Promise((r) => setTimeout(r, 5000));
    return call(token, tool, args);
  }
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const { result, error } = await response.json();
  if (error) throw new Error(error.message);
  if (result.isError) throw new Error(result.content[0].text);
  return result.structuredContent;
};

/** An assistant with a connection that was made in the app. It keeps every answer. */
export class Assistant {
  readonly name = 'assistant';
  readonly heard: { tool: string; answer: any }[] = [];
  constructor(readonly token: string) {}

  /** As the settings do it, on a device that is open. */
  static async add(device: Device, access: string | null = 'change'): Promise<Assistant> {
    const token = await device.page.evaluate(
      async (a) =>
        (await (window as any).sp.get('AgentCaptureService').createToken('Test', a))
          .token,
      access,
    );
    return new Assistant(token);
  }

  /** The same connection in a new chat: it knows nothing of the one before. */
  newChat(): Assistant {
    return new Assistant(this.token);
  }

  async do(tool: string, args: Args): Promise<any> {
    try {
      const answer = await call(this.token, tool, args);
      this.heard.push({ tool, answer: { ...answer, tasks: undefined } });
      return answer;
    } catch (e) {
      this.heard.push({ tool, answer: { error: (e as Error).message } });
      throw e;
    }
  }

  /** What the assistant can see, in the shape of the app's state. */
  async state(): Promise<State> {
    const all = async (source: string): Promise<any[]> => {
      const ids = (
        await this.do('find_tasks', { source, includeDone: true, limit: 1000 })
      ).tasks.map((t: any) => t.id);
      const tasks: any[] = [];
      for (let i = 0; i < ids.length; i += 100)
        tasks.push(...(await this.do('get_tasks', { ids: ids.slice(i, i + 100) })).tasks);
      return tasks;
    };
    const { projects, tags } = await this.do('list_projects_and_tags', {});
    return {
      task: entities(await all('active')),
      archiveYoung: { task: entities(await all('archived')) },
      project: entities(projects),
      tag: entities(tags),
      note: entities((await this.do('notes', {})).notes),
      taskRepeatCfg: entities((await this.do('repeating_tasks', {})).repeating),
    };
  }

  async waiting(): Promise<any[]> {
    return (await this.do('waiting_changes', {})).waiting;
  }
}

export const shut = async (d: Device): Promise<void> =>
  void (await d.page.goto('about:blank'));
export const open = async (d: Device): Promise<void> => {
  await d.page.goto(`${APP}/`);
  await d.page.waitForFunction(() => !!(window as any).__e2eTestHelpers);
  await d.install();
  await d.page.waitForFunction(
    () => !!(window as any).sp.get('SyncProviderManager').getActiveProvider(),
  );
};
export const leaveCopy = (d: Device): Promise<void> =>
  d.page.evaluate(() => (window as any).sp.get('AssistantConnectorService').sendCopy());

/** Until every change is carried out and every device has sent everything. */
export const untilDone = async (
  assistant: Assistant,
  devices: Device[],
  seconds = 60,
): Promise<void> => {
  const until = Date.now() + 1000 * seconds;
  while ((await assistant.waiting()).length) {
    if (Date.now() > until) throw new Error('Changes are still waiting');
    await new Promise((r) => setTimeout(r, 500));
  }
  for (let i = 0; i < 6; i++) {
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

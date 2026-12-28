import { Device, State } from './device';

type Args = Record<string, any>;
const SYNC = process.env.SYNC_URL ?? 'http://127.0.0.1:1911';
/** SHAPE=copy plays the connector with the copy, whose app and server are on another branch. */
export const IS_COPY = process.env.SHAPE === 'copy';
/** This shape has the assistant's server beside the sync server, on the port + 100. */
export const SERVER = IS_COPY
  ? SYNC
  : SYNC.replace(/\d+$/, (port) => String(+port + 100));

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
  static async add(device: Device): Promise<Assistant> {
    const token = await device.page.evaluate(
      async ([url, isCopy]) => {
        const { get } = (window as any).sp;
        return isCopy
          ? (await get('AgentCaptureService').createToken('Test', 'change')).token
          : get('AssistantLinkService').connect(url);
      },
      [SERVER, IS_COPY] as const,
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
}

export const shut = async (d: Device): Promise<void> =>
  void (await d.page.goto('about:blank'));
export const open = async (d: Device): Promise<void> => {
  await d.page.goto(`${d.app}/`);
  await d.page.waitForFunction(() => !!(window as any).__e2eTestHelpers);
  await d.install();
  await d.page.waitForFunction(
    () => !!(window as any).sp.get('SyncProviderManager').getActiveProvider(),
  );
};
/** Until every device has everything. The assistant's changes are in the log already. */
export const untilDone = async (
  devices: Device[],
  assistant?: Assistant,
): Promise<void> => {
  if (IS_COPY && assistant)
    for (let i = 0; (await assistant.do('waiting_changes', {})).waiting.length; i++) {
      if (i > 120) throw new Error('Changes are still waiting');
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

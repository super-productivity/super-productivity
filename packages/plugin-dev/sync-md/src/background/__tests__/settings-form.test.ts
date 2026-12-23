/**
 * The plugin the way the app runs it: the background script, and the settings form in an
 * iframe. The app passes messages between them on, see plugin-iframe.util.ts there.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { PluginIframeMessageType } from '@super-productivity/plugin-api';
import { FakeSp, PROJECT_ID } from './fake-sp';

const FORM = fs.readFileSync(path.join(__dirname, '../../ui/index.html'), 'utf8');
const CONFIG_KEY = 'sync-md-config';

let sp: FakeSp;
let dir: string;
let notePath: string;
let form: HTMLIFrameElement;

const readNote = (): string => fs.readFileSync(notePath, 'utf8');

const answerForm = async ({ data }: MessageEvent): Promise<void> => {
  if (data.type !== PluginIframeMessageType.MESSAGE) return;
  const { messageId } = data;
  const reply = (message: object): void =>
    form.contentWindow!.postMessage({ messageId, ...message }, '*');
  try {
    const result = await sp.onMessage!(data.message);
    reply({ type: PluginIframeMessageType.MESSAGE_RESPONSE, result });
  } catch (error) {
    reply({
      type: PluginIframeMessageType.MESSAGE_ERROR,
      error: (error as Error).message,
    });
  }
};

/** In small steps, because messages between the windows take real time. */
const wait = async (ms: number): Promise<void> => {
  for (let step = 0; step < 20; step++) await jest.advanceTimersByTimeAsync(ms / 20);
};

const startPlugin = async (): Promise<void> => {
  await jest.isolateModulesAsync(async () => {
    await import('../background');
  });
  await wait(4000);
};

const openForm = async (): Promise<void> => {
  form = document.body.appendChild(document.createElement('iframe'));
  (form.contentWindow as unknown as { PluginAPI: unknown }).PluginAPI = sp.api;
  form.contentDocument!.open();
  form.contentDocument!.write(FORM);
  form.contentDocument!.close();
  await wait(1000);
};
const field = <T extends HTMLElement = HTMLInputElement>(id: string): T =>
  form.contentDocument!.getElementById(id) as T;
const click = async (id: string): Promise<void> => {
  field(id).click();
  await wait(4000);
};
const tickInApp = async (id: string): Promise<void> => {
  sp.change(id, { isDone: true });
  sp.notifyPlugin();
  await wait(4000);
};
const saveConfig = (config: object): void =>
  localStorage.setItem(
    CONFIG_KEY,
    JSON.stringify({ filePath: notePath, projectId: PROJECT_ID, ...config }),
  );

beforeEach(() => {
  jest.useFakeTimers();
  jest.spyOn(console, 'log').mockImplementation(() => undefined);
  localStorage.clear();
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sync-md-'));
  notePath = path.join(dir, 'Note.md');
  sp = new FakeSp((script, args) =>
    new Function('require', 'args', script)(require, args),
  );
  sp.add({ id: 'a', title: 'Call Anna' });
  sp.add({ id: 'b', title: 'Buy paint' });
  (global as unknown as { PluginAPI: unknown }).PluginAPI = sp.api;
  window.addEventListener('message', answerForm);
});

afterEach(() => {
  window.removeEventListener('message', answerForm);
  form?.remove();
  jest.clearAllTimers();
  jest.useRealTimers();
  jest.restoreAllMocks();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('starting the app', () => {
  it('syncs with the saved settings', async () => {
    saveConfig({});
    fs.writeFileSync(notePath, '');

    await startPlugin();

    expect(readNote()).toBe('- [ ] <!--a--> Call Anna\n- [ ] <!--b--> Buy paint');
  });

  it('does nothing when syncing was stopped', async () => {
    saveConfig({ enabled: false });

    await startPlugin();
    await tickInApp('a');

    expect(fs.existsSync(notePath)).toBe(false);
  });
});

describe('the settings form', () => {
  it('shows the saved settings', async () => {
    saveConfig({});
    await startPlugin();

    await openForm();

    expect(field('filePath').value).toBe(notePath);
    expect(field('projectId').value).toBe(PROJECT_ID);
    expect(field('stopBtn').disabled).toBe(false);
  });

  it('starts syncing', async () => {
    await startPlugin();
    await openForm();
    expect(field('stopBtn').disabled).toBe(true);

    field('filePath').value = notePath;
    field('projectId').value = PROJECT_ID;
    await click('saveBtn');

    expect(readNote()).toBe('- [ ] <!--a--> Call Anna\n- [ ] <!--b--> Buy paint');
    expect(field('stopBtn').disabled).toBe(false);
  });

  it('stops syncing and goes on from there when it is started again', async () => {
    saveConfig({});
    fs.writeFileSync(notePath, '');
    await startPlugin();
    await openForm();

    await click('stopBtn');
    await tickInApp('a');

    expect(readNote()).toBe('- [ ] <!--a--> Call Anna\n- [ ] <!--b--> Buy paint');
    expect(field('stopBtn').disabled).toBe(true);
    expect(field('filePath').value).toBe(notePath);
    expect(JSON.parse(localStorage.getItem(CONFIG_KEY)!).enabled).toBe(false);

    fs.writeFileSync(notePath, readNote().replace('- [ ] <!--b-->', '- [x] <!--b-->'));
    await click('saveBtn');

    expect(sp.outline()).toEqual(['x Call Anna', 'x Buy paint']);
    expect(readNote()).toBe('- [x] <!--a--> Call Anna\n- [x] <!--b--> Buy paint');
  });

  it('creates a missing note again when the settings are saved', async () => {
    saveConfig({});
    fs.writeFileSync(notePath, '');
    await startPlugin();
    fs.rmSync(notePath);
    await openForm();

    await click('saveBtn');

    expect(readNote()).toBe('- [ ] <!--a--> Call Anna\n- [ ] <!--b--> Buy paint');
  });

  it.each(['Note.md', '~/Note.md', '"C:\\Notes\\Note.md"'])(
    'does not save the incomplete path %s',
    async (filePath) => {
      jest.spyOn(console, 'error').mockImplementation(() => undefined);
      // It would create the file in the current folder.
      sp.api.executeNodeScript.mockRejectedValue(new Error('not expected'));
      await startPlugin();
      await openForm();
      field('filePath').value = filePath;
      field('projectId').value = PROJECT_ID;

      await click('saveBtn');

      expect(field('status').textContent).toContain('Enter the full path');
      expect(localStorage.getItem(CONFIG_KEY)).toBeNull();
      expect(sp.api.executeNodeScript).not.toHaveBeenCalled();
    },
  );

  it('says why the settings could not be saved', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    await startPlugin();
    await openForm();
    field('filePath').value = `${notePath}\0`;
    field('projectId').value = PROJECT_ID;

    await click('saveBtn');

    expect(field('status').textContent).toMatch(/must be a string.*without null bytes/);
    expect(field('saveBtn').disabled).toBe(false);
  });
});

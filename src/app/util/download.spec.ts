import { Capacitor } from '@capacitor/core';
import { download } from './download';

describe('download', () => {
  let downloadedBlob: Blob;
  let downloadedName: string;

  beforeEach(() => {
    spyOn(Capacitor, 'isNativePlatform').and.returnValue(false);
    spyOn(URL, 'createObjectURL').and.callFake((blob: Blob | MediaSource) => {
      downloadedBlob = blob as Blob;
      return 'blob:download-test';
    });
    spyOn(URL, 'revokeObjectURL');
    spyOn(HTMLAnchorElement.prototype, 'click').and.callFake(function (
      this: HTMLAnchorElement,
    ): void {
      downloadedName = this.download;
    });
  });

  it('preserves UTF-8 HTML and the file name', async () => {
    const html = '<p>Задача 📝</p>';
    await download('report.html', html);
    expect(downloadedName).toBe('report.html');
    expect(await downloadedBlob.text()).toBe(html);
    expect(downloadedBlob.type).toBe('text/html;charset=utf-8');
  });

  it('preserves backup JSON as UTF-8 text', async () => {
    const backup = JSON.stringify({ title: 'Задача', notes: '📁' });
    await download('backup.json', backup);
    expect(downloadedName).toBe('backup.json');
    expect(await downloadedBlob.text()).toBe(backup);
    expect(downloadedBlob.type).toBe('application/json');
  });

  it('decodes an explicit PDF data URL without corrupting binary bytes', async () => {
    const bytes = new Uint8Array([37, 80, 68, 70, 45, 0, 128, 255]);
    const data = 'data:application/pdf;base64,' + btoa(String.fromCharCode(...bytes));
    await download('report.pdf', data);
    expect(downloadedName).toBe('report.pdf');
    expect(downloadedBlob.type).toBe('application/pdf');
    expect(new Uint8Array(await downloadedBlob.arrayBuffer())).toEqual(bytes);
  });

  it('keeps a PDF data URL as text when the destination is a text file', async () => {
    const text = 'data:application/pdf;base64,JVBERg==';
    await download('example.txt', text);
    expect(await downloadedBlob.text()).toBe(text);
  });

  it('rejects invalid PDF base64 before starting a download', async () => {
    await expectAsync(
      download('report.pdf', 'data:application/pdf;base64,%%%'),
    ).toBeRejected();
    expect(URL.createObjectURL).not.toHaveBeenCalled();
  });
});

describe('download with the mobile file picker', () => {
  const nativeWindow = window as Window & { androidBridge?: object };
  const bridge = Capacitor as typeof Capacitor & {
    PluginHeaders?: { name: string; methods: { name: string; rtype: string }[] }[];
    nativePromise?: (
      plugin: string,
      method: string,
      options: { filename: string; mimeType: string; base64Data: string },
    ) => Promise<{ saved: boolean }>;
  };
  let originalAndroidBridge: typeof nativeWindow.androidBridge;
  let originalHeaders: typeof bridge.PluginHeaders;
  let originalNativePromise: typeof bridge.nativePromise;
  let nativeSave: jasmine.Spy;

  beforeEach(() => {
    originalAndroidBridge = nativeWindow.androidBridge;
    originalHeaders = bridge.PluginHeaders;
    originalNativePromise = bridge.nativePromise;
    nativeWindow.androidBridge = {};
    bridge.PluginHeaders = [
      { name: 'FileExport', methods: [{ name: 'save', rtype: 'promise' }] },
    ];
    nativeSave = jasmine.createSpy('FileExport.save').and.resolveTo({ saved: true });
    bridge.nativePromise = nativeSave;
    spyOn(URL, 'createObjectURL');
  });

  afterEach(() => {
    nativeWindow.androidBridge = originalAndroidBridge;
    bridge.PluginHeaders = originalHeaders;
    bridge.nativePromise = originalNativePromise;
  });

  it('passes UTF-8 HTML and JSON backups to the same native picker', async () => {
    const files = [
      ['report.html', 'text/html', '<p>Задача 📝</p>'],
      ['backup.json', 'application/json', JSON.stringify({ title: 'Задача 📁' })],
    ];
    for (const [filename, mimeType, content] of files) {
      expect(await download(filename, content)).toEqual({ wasCanceled: false });
      const [plugin, method, options] = nativeSave.calls.mostRecent().args;
      expect(plugin).toBe('FileExport');
      expect(method).toBe('save');
      expect(options.filename).toBe(filename);
      expect(options.mimeType).toBe(mimeType);
      const bytes = Uint8Array.from(atob(options.base64Data), (c) => c.charCodeAt(0));
      expect(new TextDecoder().decode(bytes)).toBe(content);
    }
    expect(URL.createObjectURL).not.toHaveBeenCalled();
  });

  it('passes the original PDF bytes to the native picker', async () => {
    const data = 'data:application/pdf;base64,JVBERi0AgP8=';
    expect(await download('report.pdf', data)).toEqual({ wasCanceled: false });
    expect(nativeSave).toHaveBeenCalledOnceWith('FileExport', 'save', {
      filename: 'report.pdf',
      mimeType: 'application/pdf',
      base64Data: 'JVBERi0AgP8=',
    });
  });

  it('reports cancellation without starting another download', async () => {
    nativeSave.and.resolveTo({ saved: false });
    expect(await download('backup.json', '{}')).toEqual({ wasCanceled: true });
    expect(nativeSave).toHaveBeenCalledTimes(1);
    expect(URL.createObjectURL).not.toHaveBeenCalled();
  });

  it('propagates a native write failure so the user can retry', async () => {
    nativeSave.and.rejectWith(new Error('Could not write the file'));
    await expectAsync(download('report.html', '<p>test</p>')).toBeRejectedWithError(
      'Could not write the file',
    );
    expect(nativeSave).toHaveBeenCalledTimes(1);
    expect(URL.createObjectURL).not.toHaveBeenCalled();
  });
});

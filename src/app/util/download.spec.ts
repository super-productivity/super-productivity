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

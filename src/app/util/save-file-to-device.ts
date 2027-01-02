import { Capacitor, registerPlugin } from '@capacitor/core';

interface FileExportPlugin {
  save(options: {
    filename: string;
    mimeType: string;
    base64Data: string;
  }): Promise<{ saved: boolean }>;
}

let fileExport: FileExportPlugin | undefined;

export const saveFileToDevice = async (
  filename: string,
  file: Blob,
): Promise<'saved' | 'cancelled' | 'unsupported'> => {
  if (!Capacitor.isNativePlatform() || !Capacitor.isPluginAvailable('FileExport')) {
    return 'unsupported';
  }

  if (
    typeof filename !== 'string' ||
    !filename.trim() ||
    filename === '.' ||
    filename === '..' ||
    /[\\/:]/u.test(filename) ||
    filename.includes('\0') ||
    !(file instanceof Blob)
  ) {
    throw new TypeError('Expected a file name and a Blob');
  }

  // Capacitor messages carry JSON. Encode the original bytes for transport.
  const base64Data = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = reader.result as string;
      resolve(dataUrl.slice(dataUrl.indexOf(',') + 1));
    };
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });

  fileExport ??= registerPlugin<FileExportPlugin>('FileExport');
  const result = await fileExport.save({
    filename,
    mimeType: file.type.split(';', 1)[0] || 'application/octet-stream',
    base64Data,
  });
  return result.saved ? 'saved' : 'cancelled';
};

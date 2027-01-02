import { Directory, Encoding, Filesystem, WriteFileResult } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';
import { Capacitor } from '@capacitor/core';
import { IS_ANDROID_WEB_VIEW } from './is-android-web-view';
import { saveFileToDevice } from './save-file-to-device';
import { Log } from '../core/log';
// Type definitions for window.ea are in ../core/window-ea.d.ts

const isRunningInSnap = (): boolean => {
  return !!window.ea?.isSnap?.();
};

const PDF_DATA_URL_PREFIX = 'data:application/pdf;base64,';

const getTextMimeType = (filename: string): string => {
  switch (filename.split('.').pop()?.toLowerCase()) {
    case 'html':
    case 'htm':
      return 'text/html;charset=utf-8';
    case 'json':
      return 'application/json';
    case 'csv':
      return 'text/csv;charset=utf-8';
    default:
      return 'text/plain;charset=utf-8';
  }
};

export const download = async (
  filename: string,
  stringData: string,
): Promise<{ isSnap?: boolean; path?: string; wasCanceled?: boolean }> => {
  // The plugin API takes strings. Only an explicit PDF data URL with a PDF
  // filename represents binary data; ordinary strings remain UTF-8.
  const pdfData =
    filename.toLowerCase().endsWith('.pdf') && stringData.startsWith(PDF_DATA_URL_PREFIX)
      ? stringData.slice(PDF_DATA_URL_PREFIX.length)
      : undefined;
  const pdfBytes =
    pdfData === undefined
      ? undefined
      : Uint8Array.from(atob(pdfData), (char) => char.charCodeAt(0));
  const blob = new Blob([pdfBytes ?? stringData], {
    type: pdfBytes ? 'application/pdf' : getTextMimeType(filename),
  });

  if (Capacitor.isNativePlatform() || IS_ANDROID_WEB_VIEW) {
    const saved = await saveFileToDevice(filename, blob);
    if (saved !== 'unsupported') {
      return { wasCanceled: saved === 'cancelled' };
    }

    // Older native shells still use their existing Filesystem + Share flow.
    const content = {
      data: pdfData ?? stringData,
      encoding: pdfData === undefined ? Encoding.UTF8 : undefined,
    };
    try {
      const fileResult = await Filesystem.writeFile({
        path: filename,
        ...content,
        directory: Directory.Cache,
        recursive: true,
      });

      // writeFile does not reliably populate `uri` on every Android device/version;
      // resolve it explicitly so the share sheet gets a valid file reference,
      // otherwise the recipient (mail/file manager) receives a 0-byte file.
      const uri =
        fileResult.uri ??
        (await Filesystem.getUri({ directory: Directory.Cache, path: filename })).uri;

      try {
        await Share.share({
          title: filename,
          files: [uri],
        });
      } catch (shareError: any) {
        const isCanceled =
          shareError === 'Share canceled' ||
          shareError?.message === 'Share canceled' ||
          shareError?.name === 'AbortError';
        if (isCanceled) {
          return { wasCanceled: true };
        } else {
          throw shareError;
        }
      }
    } catch (e) {
      Log.error(e);
      // Share failed: fall back to a real on-disk save and report where it landed.
      const fallback = await saveFileInDocuments(filename, content);
      return { wasCanceled: false, path: fallback.uri };
    }
    return { wasCanceled: false };
  } else if (isRunningInSnap() && window.ea?.saveFileDialog) {
    // Use native dialog for snap to avoid AppArmor permission issues
    const result = await window.ea.saveFileDialog(filename, pdfBytes ?? stringData);
    if (result.success && result.path) {
      Log.log('File saved via native dialog', {
        isSnap: true,
        hasPath: true,
      });
      return { isSnap: true, path: result.path };
    }
    return { isSnap: true };
  } else {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    return {};
  }
};

/**
 * Saves file content in the app's Documents directory.
 * @param fileName The desired name for the file (e.g., 'my-data.txt', 'report.json').
 * @param content The UTF-8 text or base64-encoded binary content to save.
 */
const saveFileInDocuments = async (
  fileName: string,
  content: { data: string; encoding?: Encoding },
): Promise<WriteFileResult> => {
  const r = await Filesystem.writeFile({
    path: fileName,
    ...content,
    directory: Directory.Documents,
    recursive: true,
  });
  Log.log('File saved via Capacitor filesystem fallback', {
    directory: Directory.Documents,
    hasUri: !!r.uri,
  });
  return r;
};

// interestingly this can't live in the logs.ts or it leads to weird "window" not found errors
export const downloadLogs = async (): Promise<void> => {
  await download('SP-logs.json', Log.exportLogHistory());
};

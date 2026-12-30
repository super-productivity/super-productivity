import { openDB } from 'idb';
import { nanoid } from 'nanoid';

/**
 * Background photos uploaded on web and mobile stay on this device. Only the
 * `image:<id>` reference is written to the (synced) theme, the same shape the
 * Electron image cache uses, so a theme edit never re-sends the photo.
 * Another device that gets the reference finds nothing and shows no photo.
 */
const DB_NAME = 'sp-device-images';
const DB_VERSION = 1;
const STORE_NAME = 'images';

/** Longest side after downscaling: sharp on 1440p screens, ~1 MB as JPEG. */
export const MAX_DEVICE_IMAGE_SIDE = 2560;
const JPEG_QUALITY = 0.85;

// Opened per call instead of cached: images are read only when a background
// changes, and a held connection would block other tabs' version upgrades.
const _openDb = (): ReturnType<typeof openDB> =>
  openDB(DB_NAME, DB_VERSION, {
    upgrade: (db) => {
      db.createObjectStore(STORE_NAME);
    },
  });

/**
 * Decode an image file and re-encode it as a JPEG data URL whose longest side
 * is at most `maxSide`. Phone photos are several MB; this keeps them small
 * enough to store and to paint as a background.
 */
export const downscaleImageToDataUrl = async (
  file: Blob,
  maxSide: number = MAX_DEVICE_IMAGE_SIDE,
): Promise<string> => {
  const bitmap = await createImageBitmap(file);
  try {
    const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Canvas 2D context unavailable');
    }
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/jpeg', JPEG_QUALITY);
  } finally {
    bitmap.close();
  }
};

/**
 * Downscale `file`, store it on this device and return its `image:<id>`
 * reference. Rejects when the file is not a decodable image.
 */
// shortcut: replaced or removed photos are never deleted (same as the Electron
// cache) — sweep ids no theme references on start-up if storage use matters.
export const saveDeviceImage = async (file: Blob): Promise<string> => {
  const dataUrl = await downscaleImageToDataUrl(file);
  const id = nanoid();
  const db = await _openDb();
  try {
    await db.put(STORE_NAME, dataUrl, id);
  } finally {
    db.close();
  }
  return `image:${id}`;
};

/** The stored data URL for `id`, or null when this device doesn't have it. */
export const getDeviceImage = async (id: string): Promise<string | null> => {
  const db = await _openDb();
  try {
    const value: unknown = await db.get(STORE_NAME, id);
    return typeof value === 'string' ? value : null;
  } finally {
    db.close();
  }
};

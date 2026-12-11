import {
  downscaleImageToDataUrl,
  getDeviceImage,
  saveDeviceImage,
} from './device-image-store';

const makePng = (width: number, height: number): Promise<Blob> => {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#3f51b5';
  ctx.fillRect(0, 0, width, height);
  return new Promise((resolve) => canvas.toBlob((b) => resolve(b!), 'image/png'));
};

const decodeSize = async (dataUrl: string): Promise<[number, number]> => {
  const bitmap = await createImageBitmap(await (await fetch(dataUrl)).blob());
  const size: [number, number] = [bitmap.width, bitmap.height];
  bitmap.close();
  return size;
};

describe('device-image-store', () => {
  it('shrinks the longest side to the limit and keeps the aspect ratio', async () => {
    const dataUrl = await downscaleImageToDataUrl(await makePng(400, 100), 200);

    expect(dataUrl.startsWith('data:image/jpeg')).toBe(true);
    expect(await decodeSize(dataUrl)).toEqual([200, 50]);
  });

  it('never enlarges a small image', async () => {
    const dataUrl = await downscaleImageToDataUrl(await makePng(40, 30), 200);

    expect(await decodeSize(dataUrl)).toEqual([40, 30]);
  });

  it('stores an upload and returns it by its image:<id> reference', async () => {
    const ref = await saveDeviceImage(await makePng(20, 10));

    expect(ref).toMatch(/^image:.+/);
    const stored = await getDeviceImage(ref.substring('image:'.length));
    expect(stored?.startsWith('data:image/jpeg')).toBe(true);
  });

  it('returns null for an id this device does not have', async () => {
    expect(await getDeviceImage('from-another-device')).toBeNull();
  });

  it('rejects a file that is not an image', async () => {
    await expectAsync(
      saveDeviceImage(new Blob(['not an image'], { type: 'text/plain' })),
    ).toBeRejected();
  });
});

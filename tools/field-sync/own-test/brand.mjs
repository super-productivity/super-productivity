// Gives a built app the name and the icon colour of the test app, so that nobody takes it for
// the normal one. Without any package: red and blue change places in every picture.
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { deflateSync, inflateSync } from 'node:zlib';

export const NAME = 'SP Field Test';

const CRC = Array.from({ length: 256 }, (_, n) => {
  for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
  return n >>> 0;
});
const crcOf = (data) => {
  let c = 0xffffffff;
  for (const byte of data) c = CRC[(c ^ byte) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const swap = (data, from, size, to = data.length) => {
  for (let i = from; i + 2 < to; i += size)
    [data[i], data[i + 2]] = [data[i + 2], data[i]];
};

/** The rows of a PNG are packed per colour, so the bytes can change places as they are. */
export const swapColours = (png) => {
  if (png.readUInt32BE(0) !== 0x89504e47) throw new Error('This is not a PNG');
  const chunks = [];
  for (let at = 8; at < png.length; ) {
    const length = png.readUInt32BE(at);
    chunks.push({
      type: png.toString('latin1', at + 4, at + 8),
      data: Buffer.from(png.subarray(at + 8, at + 8 + length)),
    });
    at += 12 + length;
  }
  const head = chunks[0].data;
  const [width, height, bits, kind, , , isInterlaced] = [
    head.readUInt32BE(0),
    head.readUInt32BE(4),
    ...head.subarray(8),
  ];
  const palette = chunks.find(({ type }) => type === 'PLTE');
  if (kind === 3) swap(palette.data, 0, 3);
  else if (kind === 2 || kind === 6) {
    if (bits !== 8 || isInterlaced) throw new Error('Only plain PNGs with 8 bits');
    const size = kind === 6 ? 4 : 3;
    const pixels = inflateSync(
      Buffer.concat(chunks.filter(({ type }) => type === 'IDAT').map(({ data }) => data)),
    );
    const row = 1 + width * size;
    for (let y = 0; y < height; y++) swap(pixels, y * row + 1, size, (y + 1) * row);
    const first = chunks.findIndex(({ type }) => type === 'IDAT');
    chunks[first].data = deflateSync(pixels, { level: 9 });
    for (let i = chunks.length - 1; i > first; i--)
      if (chunks[i].type === 'IDAT') chunks.splice(i, 1);
  } // Grey stays grey.
  return Buffer.concat([
    png.subarray(0, 8),
    ...chunks.map(({ type, data }) => {
      const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
      const out = Buffer.alloc(body.length + 8);
      out.writeUInt32BE(data.length, 0);
      body.copy(out, 4);
      out.writeUInt32BE(crcOf(body), body.length + 4);
      return out;
    }),
  ]);
};

/** An icon file with one PNG in it, which every system reads since 2007. */
export const icoOf = (png, size) => {
  const head = Buffer.alloc(22);
  head.writeUInt16LE(1, 2);
  head.writeUInt16LE(1, 4);
  head[6] = head[7] = size % 256;
  head.writeUInt16LE(1, 10);
  head.writeUInt16LE(32, 12);
  head.writeUInt32LE(png.length, 14);
  head.writeUInt32LE(22, 18);
  return Buffer.concat([head, png]);
};

export const swapFolder = (dir) => {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) swapFolder(path);
    else if (name.endsWith('.png')) writeFileSync(path, swapColours(readFileSync(path)));
  }
};

/** Name and icons of a built web app. Its service worker has to be told afterwards. */
export const brandWeb = (dir) => {
  const change = (file, by) => {
    const path = join(dir, file);
    const before = readFileSync(path, 'utf8');
    const after = by(before);
    if (after === before) throw new Error(`Nothing to rename in ${file}`);
    writeFileSync(path, after);
  };
  change('index.html', (s) =>
    s.replace(/<title>[^<]*<\/title>/, `<title>${NAME}</title>`),
  );
  change('manifest.json', (s) => {
    const manifest = JSON.parse(s);
    Object.assign(manifest, { name: NAME, short_name: NAME, theme_color: '#ed9564' });
    return JSON.stringify(manifest, null, 2);
  });
  const icons = join(dir, 'assets/icons');
  for (const name of readdirSync(icons))
    if (name.endsWith('.png')) {
      const path = join(icons, name);
      writeFileSync(path, swapColours(readFileSync(path)));
    }
  if (existsSync(join(dir, 'favicon.ico')))
    writeFileSync(
      join(dir, 'favicon.ico'),
      icoOf(readFileSync(join(icons, 'favicon-32x32.png')), 32),
    );
};

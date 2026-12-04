import {mkdir, writeFile} from 'node:fs/promises';
import {deflateSync, crc32} from 'node:zlib';

const root = new URL('../examples/', import.meta.url);
const chunk = (type, data) => {
  const body = Buffer.concat([Buffer.from(type), data]);
  const head = Buffer.alloc(4);
  const tail = Buffer.alloc(4);
  head.writeUInt32BE(data.length);
  tail.writeUInt32BE(crc32(body));
  return Buffer.concat([head, body, tail]);
};

function png(width, height, pixel) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 6;
  const stride = width * 4 + 1;
  const raster = Buffer.alloc(height * stride);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) raster.set(pixel(x, y), y * stride + 1 + x * 4);
  }
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header),
    chunk('IDAT', deflateSync(raster)), chunk('IEND', Buffer.alloc(0))]);
}

function illustration(width, height, shifted = false) {
  return png(width, height, (x, y) => {
    const u = x / width, v = y / height;
    const disk = ((u - (shifted ? .65 : .28)) * 1.3) ** 2 + (v - .31) ** 2 < .014;
    if (disk) return [250, 208, 119, 255];
    const landscape = .54 + Math.sin(u * 8) * .1 + Math.cos(u * 17) * .032;
    if (v > landscape + .1) return [30, 62, 66, 255];
    if (v > landscape) return [66, 116, 121, 255];
    return [115 + Math.floor(v * 55), 175 + Math.floor(v * 40), 188, 255];
  });
}

const font = {
  N: ['10001','11001','10101','10011','10001'], E: ['11111','10000','11110','10000','11111'],
  W: ['10001','10001','10101','11011','10001'], D: ['11110','10001','10001','10001','11110'],
  A: ['01110','10001','11111','10001','10001'], Y: ['10001','01010','00100','00100','00100'],
  T: ['11111','00100','00100','00100','00100'], R: ['11110','10001','11110','10100','10010'],
  I: ['11111','00100','00100','00100','11111'], L: ['10000','10000','10000','10000','11111']
};

function caption(width, height, full) {
  const label = full ? 'NEW DAY' : 'TRAIL';
  return png(width, height, (x, y) => {
    const top = full ? Math.round(height * .68) : 8;
    const left = Math.round(width * .13);
    const right = width - left;
    const boxHeight = full ? Math.round(height * .16) : height - 16;
    if (x < left || x >= right || y < top || y >= top + boxHeight) return [0, 0, 0, 0];
    const scale = Math.max(1, Math.floor((right - left - 10) / (label.length * 7)));
    const startX = Math.round((width - label.length * 6 * scale) / 2);
    const startY = top + Math.round((boxHeight - 5 * scale) / 2);
    const col = Math.floor((x - startX) / scale), row = Math.floor((y - startY) / scale);
    const glyph = font[label[Math.floor(col / 6)]];
    if (glyph?.[row]?.[col % 6] === '1' && col >= 0) return [246, 247, 230, 255];
    return full ? [14, 67, 55, 244] : [115, 58, 40, 244];
  });
}

const assets = {
  'originals/page-a.png': illustration(480, 640),
  'originals/page-b.png': illustration(640, 400, true),
  'library-primary/nested/sample/caption-a.png': caption(720, 960, true),
  'library-fallback/sample/caption-b.png': caption(420, 130, false)
};
for (const [name, bytes] of Object.entries(assets)) {
  const dest = new URL(name, root);
  await mkdir(new URL('.', dest), {recursive: true});
  await writeFile(dest, bytes);
}

